import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createAuth } from "@/lib/auth/auth";
import { OIDC_PROVIDER_ID, normalizeLogin } from "@/lib/auth/provider";
import {
  UserSetupError,
  addMember,
  createHouseholdWithOwner,
  linkLogin,
  listPeople,
  renameUser,
  setPassword,
  unlinkLogin,
} from "../scripts/lib/users.mjs";
import { createTestClient, truncateAll } from "./helpers/test-db";

const { ownerUrl, appUrl } = inject("testDatabase");
const BASE_URL = "http://localhost:3000";
const PASSWORD = "correct horse battery staple";

let owner: PrismaClient; // seeds and truncates
let app: PrismaClient; // what the command would use

beforeAll(() => {
  owner = createTestClient(ownerUrl);
  app = createTestClient(appUrl);
});
afterAll(async () => {
  await owner.$disconnect();
  await app.$disconnect();
});
beforeEach(() => truncateAll(owner));

async function seed() {
  const { householdId } = await createHouseholdWithOwner(owner, {
    householdName: "Test",
    name: "Owner",
    email: "owner@example.test",
    password: PASSWORD,
  });
  const { userId } = await addMember(owner, {
    householdId,
    name: "Partner",
    email: "partner@example.test",
    password: PASSWORD,
  });
  return { householdId, partnerId: userId };
}

describe("normalizeLogin", () => {
  it("trims and lower-cases, and rejects things that are not name@domain", () => {
    expect(normalizeLogin(" Partner@Example.test ")).toBe("partner@example.test");
    expect(() => normalizeLogin("partner")).toThrow("A Tailscale login looks like name@domain");
    expect(() => normalizeLogin("a b@c")).toThrow();
  });
});

describe("adding people without a password", () => {
  it("creates no credential row and lists hasPassword false", async () => {
    const { householdId } = await seed();
    const { userId } = await addMember(app, {
      householdId,
      name: "Guest",
      email: "guest@example.test",
      password: null,
    });
    expect(await owner.authAccount.count({ where: { userId } })).toBe(0);
    const people = await listPeople(app, householdId);
    expect(people.find((p) => p.userId === userId)).toMatchObject({ hasPassword: false, login: null, role: "MEMBER" });
  });

  it("still applies the password policy when one is given", async () => {
    const { householdId } = await seed();
    await expect(
      addMember(app, { householdId, name: "G", email: "g@example.test", password: "short" }),
    ).rejects.toBeInstanceOf(UserSetupError);
  });
});

describe("linkLogin", () => {
  it("stores the normalised login under the oidc provider", async () => {
    const { partnerId } = await seed();
    await linkLogin(app, { email: "partner@example.test", login: " Partner@Example.test " });
    const rows = await owner.authAccount.findMany({ where: { userId: partnerId, providerId: OIDC_PROVIDER_ID } });
    expect(rows).toHaveLength(1);
    expect(rows[0].accountId).toBe("partner@example.test");
  });

  it("refuses a login already linked to someone else, changing nothing", async () => {
    const { partnerId } = await seed();
    await linkLogin(app, { email: "owner@example.test", login: "shared@example.test" });
    await expect(
      linkLogin(app, { email: "partner@example.test", login: "Shared@example.test" }),
    ).rejects.toThrow("That Tailscale login is already linked to another person");
    expect(await owner.authAccount.count({ where: { userId: partnerId, providerId: OIDC_PROVIDER_ID } })).toBe(0);
    expect(await owner.authAccount.count({ where: { providerId: OIDC_PROVIDER_ID } })).toBe(1);
  });

  it("replaces the user's existing link when relinked", async () => {
    const { partnerId } = await seed();
    await linkLogin(app, { email: "partner@example.test", login: "old@example.test" });
    await linkLogin(app, { email: "partner@example.test", login: "new@example.test" });
    const rows = await owner.authAccount.findMany({ where: { userId: partnerId, providerId: OIDC_PROVIDER_ID } });
    expect(rows.map((r) => r.accountId)).toEqual(["new@example.test"]);
  });

  it("ends the person's sessions when relinking replaces the login, and keeps them otherwise", async () => {
    const { partnerId } = await seed();
    await linkLogin(app, { email: "partner@example.test", login: "old@example.test" });
    await owner.session.createMany({
      data: [
        { userId: partnerId, token: "r1", expiresAt: new Date(Date.now() + 3_600_000) },
        { userId: partnerId, token: "r2", expiresAt: new Date(Date.now() + 3_600_000) },
      ],
    });

    const same = await linkLogin(app, { email: "partner@example.test", login: "Old@Example.test" });
    expect(same).toEqual({ sessionsRevoked: 0 });
    expect(await owner.session.count({ where: { userId: partnerId } })).toBe(2);

    const changed = await linkLogin(app, { email: "partner@example.test", login: "new@example.test" });
    expect(changed).toEqual({ sessionsRevoked: 2 });
    expect(await owner.session.count({ where: { userId: partnerId } })).toBe(0);
  });

  it("revokes nothing on a first link", async () => {
    const { partnerId } = await seed();
    await owner.session.create({ data: { userId: partnerId, token: "f1", expiresAt: new Date(Date.now() + 3_600_000) } });
    expect(await linkLogin(app, { email: "partner@example.test", login: "first@example.test" })).toEqual({
      sessionsRevoked: 0,
    });
    expect(await owner.session.count({ where: { userId: partnerId } })).toBe(1);
  });

  it("refuses an unknown person", async () => {
    await seed();
    await expect(linkLogin(app, { email: "nobody@example.test", login: "x@example.test" })).rejects.toBeInstanceOf(
      UserSetupError,
    );
  });
});

describe("unlinkLogin", () => {
  it("refuses when the person has no password, leaving the link", async () => {
    const { householdId } = await seed();
    const { userId } = await addMember(app, { householdId, name: "G", email: "g@example.test" });
    await linkLogin(app, { email: "g@example.test", login: "g@example.test" });
    await expect(unlinkLogin(app, { email: "g@example.test" })).rejects.toThrow(
      "has no password; set one first so they can still sign in",
    );
    expect(await owner.authAccount.count({ where: { userId, providerId: OIDC_PROVIDER_ID } })).toBe(1);
  });

  it("refuses when the person has no Tailscale login linked, revoking nothing", async () => {
    const { partnerId } = await seed();
    await owner.session.create({ data: { userId: partnerId, token: "t1", expiresAt: new Date(Date.now() + 3_600_000) } });
    await expect(unlinkLogin(app, { email: "partner@example.test" })).rejects.toThrow(
      "partner@example.test has no Tailscale login linked",
    );
    expect(await owner.session.count({ where: { userId: partnerId } })).toBe(1);
  });

  it("removes the link and ends every session of that person", async () => {
    const { partnerId } = await seed();
    await linkLogin(app, { email: "partner@example.test", login: "partner@example.test" });
    const expiresAt = new Date(Date.now() + 3_600_000);
    await owner.session.createMany({
      data: [
        { userId: partnerId, token: "t1", expiresAt },
        { userId: partnerId, token: "t2", expiresAt },
      ],
    });
    const result = await unlinkLogin(app, { email: "partner@example.test" });
    expect(result).toEqual({ sessionsRevoked: 2 });
    expect(await owner.authAccount.count({ where: { userId: partnerId, providerId: OIDC_PROVIDER_ID } })).toBe(0);
    expect(await owner.session.count({ where: { userId: partnerId } })).toBe(0);
  });
});

describe("renameUser", () => {
  it("changes the name and lower-cases a new email", async () => {
    const { partnerId } = await seed();
    await renameUser(app, { email: "partner@example.test", name: " Pat ", newEmail: "Pat@Example.test" });
    const user = await owner.user.findUniqueOrThrow({ where: { id: partnerId } });
    expect(user).toMatchObject({ name: "Pat", email: "pat@example.test" });
  });

  it("refuses an email another person already has", async () => {
    await seed();
    await expect(
      renameUser(app, { email: "partner@example.test", newEmail: "owner@example.test" }),
    ).rejects.toBeInstanceOf(UserSetupError);
  });
});

describe("setPassword", () => {
  it("lets the person sign in with the new password", async () => {
    const { householdId } = await seed();
    await addMember(app, { householdId, name: "G", email: "g@example.test" });
    await setPassword(app, { email: "g@example.test", password: "another long passphrase" });
    const auth = createAuth({ db: app, secret: "test-secret-".padEnd(48, "s"), baseURL: BASE_URL });
    const response = await auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({ email: "g@example.test", password: "another long passphrase" }),
      }),
    );
    expect(response.status).toBe(200);
  });

  it("replaces an existing password and enforces the policy", async () => {
    await seed();
    await expect(setPassword(app, { email: "partner@example.test", password: "short" })).rejects.toBeInstanceOf(
      UserSetupError,
    );
    await setPassword(app, { email: "partner@example.test", password: "a brand new passphrase" });
    expect(
      await owner.authAccount.count({ where: { providerId: "credential", user: { email: "partner@example.test" } } }),
    ).toBe(1);
  });
});

describe("listPeople", () => {
  it("returns role, hasPassword and login, in membership order, for one household only", async () => {
    const { householdId } = await seed();
    await linkLogin(app, { email: "partner@example.test", login: "partner@example.test" });
    await createHouseholdWithOwner(owner, {
      householdName: "Other",
      name: "Stranger",
      email: "stranger@example.test",
      password: PASSWORD,
    });
    const people = await listPeople(app, householdId);
    expect(people.map((p) => [p.email, p.role, p.hasPassword, p.login])).toEqual([
      ["owner@example.test", "OWNER", true, null],
      ["partner@example.test", "MEMBER", true, "partner@example.test"],
    ]);
  });
});
