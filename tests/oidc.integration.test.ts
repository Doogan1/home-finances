import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { signInMessage } from "@/app/login/sign-in-messages";
import { createAuth, type Auth } from "@/lib/auth/auth";
import { startAutoSignIn } from "@/lib/auth/auto-sign-in";
import { resolveHousehold } from "@/lib/auth/household";
import { MANUAL_SIGNIN_COOKIE, OIDC_PROVIDER_ID } from "@/lib/auth/provider";
import { addMember, createHouseholdWithOwner, linkLogin } from "../scripts/lib/users.mjs";
import { startFakeIssuer, type FakeIssuer } from "./helpers/fake-oidc";
import { createTestClient, truncateAll } from "./helpers/test-db";

// Sign-in through an OIDC issuer (Tailscale's tsidp in production, a local fake
// here). Only people whose login was linked with `users link` may sign in: the
// link key is the lower-cased login (the ID token's `email`), never the
// numeric `sub`, and nobody is created or implicitly linked by email.

const { ownerUrl, appUrl } = inject("testDatabase");
const BASE_URL = "http://localhost:3000";
const SECRET = "test-secret-".padEnd(48, "s");
const PASSWORD = "correct horse battery staple";

let owner: PrismaClient;
let app: PrismaClient;
let issuer: FakeIssuer;
let auth: Auth;

beforeAll(async () => {
  owner = createTestClient(ownerUrl);
  app = createTestClient(appUrl);
  issuer = await startFakeIssuer();
});
afterAll(async () => {
  await issuer.close();
  await owner.$disconnect();
  await app.$disconnect();
});
beforeEach(async () => {
  await truncateAll(owner);
  auth = createAuth({
    db: app,
    secret: SECRET,
    baseURL: BASE_URL,
    oidc: {
      issuer: issuer.issuer,
      clientId: issuer.clientId,
      clientSecret: issuer.clientSecret,
      providerName: "Tailscale",
    },
  });
});

/** Cookie request-header value from a response's Set-Cookie headers. */
function cookieHeader(response: Response): string {
  return response.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => !c.endsWith("="))
    .join("; ");
}

function startSignIn(target: Auth): Promise<Response> {
  return target.handler(
    new Request(`${BASE_URL}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE_URL },
      body: JSON.stringify({ provider: OIDC_PROVIDER_ID, callbackURL: "/", errorCallbackURL: "/login" }),
    }),
  );
}

function postAuth(path: string, body: unknown, cookie = ""): Promise<Response> {
  return auth.handler(
    new Request(`${BASE_URL}/api/auth${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE_URL, ...(cookie ? { cookie } : {}) },
      body: JSON.stringify(body),
    }),
  );
}

/** Follows an authorize URL through the fake issuer and back into the app's callback. */
async function completeAtIssuer(started: Response, login: string | null, cookie = "") {
  expect(started.status).toBe(200);
  const { url } = (await started.json()) as { url: string };
  expect(url.startsWith(`${issuer.issuer}/authorize`)).toBe(true);
  issuer.setNextLogin(login);
  const cookies = [cookie, cookieHeader(started)].filter(Boolean).join("; ");

  const authorized = await fetch(url, { redirect: "manual" });
  expect(authorized.status).toBe(302);
  const callback = authorized.headers.get("location")!;
  expect(callback.startsWith(`${BASE_URL}/api/auth/callback/${OIDC_PROVIDER_ID}?`)).toBe(true);

  const response = await auth.handler(new Request(callback, { headers: { cookie: cookies } }));
  return { response, cookie: cookieHeader(response) };
}

/** Drives the redirect flow like a browser would, returning the app's final callback response. */
async function signInWithIssuer(login: string | null): Promise<{ response: Response; cookie: string }> {
  return completeAtIssuer(await startSignIn(auth), login);
}

async function seed() {
  const { householdId, userId: ownerId } = await createHouseholdWithOwner(owner, {
    householdName: "Test",
    name: "Owner",
    email: "owner@example.test",
    password: PASSWORD,
  });
  const { userId: partnerId } = await addMember(owner, {
    householdId,
    name: "Partner",
    email: "partner@example.test",
    password: null,
  });
  return { householdId, ownerId, partnerId };
}

function expectErrorRedirect(response: Response): string {
  expect(response.status).toBe(302);
  const location = response.headers.get("location") ?? "";
  expect(location).toMatch(/^\/login\?error=/);
  expect(response.headers.getSetCookie().join("\n")).not.toContain("session_token=");
  return new URL(location, BASE_URL).searchParams.get("error") ?? "";
}

describe("signing in through the OIDC issuer", () => {
  it("signs a linked person in, matching the login rather than their email", async () => {
    const { householdId, partnerId } = await seed();
    // The login differs from the app email on purpose: only the link counts.
    await linkLogin(owner, { email: "partner@example.test", login: "partner.tailnet@example.test" });

    const { response, cookie } = await signInWithIssuer("partner.tailnet@example.test");

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/");
    expect(cookie).toContain("session_token=");
    const context = await resolveHousehold({ auth, db: app }, new Headers({ cookie }));
    expect(context).toMatchObject({ userId: partnerId, householdId, role: "MEMBER" });

    // Still one link, keyed by the login; the user's email is untouched and
    // provider tokens are stored encrypted.
    const links = await owner.authAccount.findMany({ where: { providerId: OIDC_PROVIDER_ID } });
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ userId: partnerId, accountId: "partner.tailnet@example.test" });
    expect(links[0].accessToken).toBeTruthy();
    expect(links[0].accessToken).not.toMatch(/^[0-9a-f]{32}$/);
    expect((await owner.user.findUniqueOrThrow({ where: { id: partnerId } })).email).toBe("partner@example.test");
  });

  it("matches the login case-insensitively", async () => {
    const { partnerId } = await seed();
    await linkLogin(owner, { email: "partner@example.test", login: "partner@example.test" });

    const { response, cookie } = await signInWithIssuer("Partner@Example.test");

    expect(response.headers.get("location")).toBe("/");
    const context = await resolveHousehold({ auth, db: app }, new Headers({ cookie }));
    expect(context?.userId).toBe(partnerId);
  });

  // tsidp turns GitHub and passkey logins into an address under its own host:
  // user@github becomes user@github.<tsidp host>. The link is the console login.
  it.each(["github", "passkey"])("matches a %s login that tsidp suffixed with its own host", async (kind) => {
    const { partnerId } = await seed();
    await linkLogin(owner, { email: "partner@example.test", login: `Partner@${kind}` });

    const host = new URL(issuer.issuer).hostname;
    const { response, cookie } = await signInWithIssuer(`Partner@${kind}.${host}`);

    expect(response.headers.get("location")).toBe("/");
    const context = await resolveHousehold({ auth, db: app }, new Headers({ cookie }));
    expect(context?.userId).toBe(partnerId);
  });

  it("does not strip a suffix naming any host other than the issuer's", async () => {
    await seed();
    await linkLogin(owner, { email: "partner@example.test", login: "partner@github" });

    expectErrorRedirect((await signInWithIssuer("partner@github.idp.elsewhere.ts.net")).response);
    expectErrorRedirect((await signInWithIssuer("partner@example.test.127.0.0.1")).response);
    expect(await owner.session.count()).toBe(0);
  });

  it("does not link an unlinked login to a person just because the email matches", async () => {
    await seed();
    // Verified on both sides, so only the no-implicit-linking rule stands in the way.
    await owner.user.updateMany({ data: { emailVerified: true } });
    const accountsBefore = await owner.authAccount.count();

    const { response } = await signInWithIssuer("partner@example.test");

    expect(expectErrorRedirect(response)).toBe("account_not_linked");
    expect(signInMessage("account_not_linked", "Tailscale")).toMatch(/isn't set up/);
    expect(await owner.session.count()).toBe(0);
    expect(await owner.authAccount.count()).toBe(accountsBefore);
  });

  it("does not create anyone for an unknown login", async () => {
    await seed();
    const usersBefore = await owner.user.count();

    const { response } = await signInWithIssuer("stranger@example.test");

    expect(expectErrorRedirect(response)).toBe("signup_disabled");
    expect(signInMessage("signup_disabled", "Tailscale")).toMatch(/isn't set up/);
    expect(await owner.user.count()).toBe(usersBefore);
    expect(await owner.session.count()).toBe(0);
  });

  it("never matches a link stored under the numeric subject", async () => {
    const { partnerId } = await seed();
    // What the default `profile.sub` key would have looked for.
    await owner.authAccount.create({
      data: { userId: partnerId, providerId: OIDC_PROVIDER_ID, accountId: issuer.subjectFor("stranger@example.test") },
    });

    const { response } = await signInWithIssuer("stranger@example.test");

    // Not linked under the login, so it reads as "not set up" on the login page.
    expect(signInMessage(expectErrorRedirect(response), "Tailscale")).toMatch(/isn't set up/);
    expect(await owner.session.count()).toBe(0);
  });

  it("refuses an ID token whose signature does not verify", async () => {
    await seed();
    await linkLogin(owner, { email: "partner@example.test", login: "partner@example.test" });
    issuer.tamperNextToken();

    const { response } = await signInWithIssuer("partner@example.test");

    expectErrorRedirect(response);
    expect(await owner.session.count()).toBe(0);
  });

  it("refuses a token without a usable login", async () => {
    await seed();
    await linkLogin(owner, { email: "partner@example.test", login: "partner@example.test" });

    expectErrorRedirect((await signInWithIssuer(null)).response);
    // An email claim that is not name@domain gives an empty subject.
    expectErrorRedirect((await signInWithIssuer("partner")).response);
    expect(await owner.session.count()).toBe(0);
  });
});

describe("ID token claims", () => {
  const now = () => Math.floor(Date.now() / 1000);
  const cases: [string, () => Record<string, unknown>][] = [
    ["from another issuer", () => ({ iss: "http://127.0.0.1:1" })],
    ["for another client", () => ({ aud: "someone-else" })],
    ["that has expired", () => ({ iat: now() - 900, exp: now() - 600 })],
  ];

  it.each(cases)("refuses a token %s", async (_label, claims) => {
    await seed();
    await linkLogin(owner, { email: "partner@example.test", login: "partner@example.test" });
    issuer.overrideNextClaims(claims());

    const { response } = await signInWithIssuer("partner@example.test");

    expectErrorRedirect(response);
    expect(await owner.session.count()).toBe(0);
  });
});

describe("links are made only by the owner", () => {
  async function passwordSession(): Promise<string> {
    const response = await postAuth("/sign-in/email", { email: "owner@example.test", password: PASSWORD });
    expect(response.status).toBe(200);
    return cookieHeader(response);
  }

  async function oidcLinks() {
    return owner.authAccount.count({ where: { providerId: OIDC_PROVIDER_ID } });
  }

  it("does not let a signed-in person link their own login through the redirect flow", async () => {
    await seed();
    const cookie = await passwordSession();

    const started = await postAuth(
      "/link-social",
      { provider: OIDC_PROVIDER_ID, callbackURL: "/", errorCallbackURL: "/login" },
      cookie,
    );
    // Same email as the account, verified: only the linking rule stands in the way.
    const { response } = await completeAtIssuer(started, "owner@example.test", cookie);

    expectErrorRedirect(response);
    expect(await oidcLinks()).toBe(0);
  });

  it("refuses an ID token posted to link-social", async () => {
    await seed();
    const cookie = await passwordSession();

    const response = await postAuth(
      "/link-social",
      { provider: OIDC_PROVIDER_ID, idToken: { token: issuer.mintIdToken("owner@example.test") } },
      cookie,
    );

    expect(response.status).toBe(400);
    expect(await oidcLinks()).toBe(0);
  });

  it("refuses an ID token posted to sign-in, even a valid one for a linked person", async () => {
    await seed();
    await linkLogin(owner, { email: "partner@example.test", login: "partner@example.test" });

    const response = await postAuth("/sign-in/social", {
      provider: OIDC_PROVIDER_ID,
      idToken: { token: issuer.mintIdToken("partner@example.test") },
    });

    expect(response.status).toBe(400);
    expect(response.headers.getSetCookie().join("\n")).not.toContain("session_token=");
    expect(await owner.session.count()).toBe(0);
  });
});

describe("without OIDC configured", () => {
  it("has no OIDC provider to sign in with", async () => {
    const plain = createAuth({ db: app, secret: SECRET, baseURL: BASE_URL });

    const response = await startSignIn(plain);

    expect(response.ok).toBe(false);
  });
});

/** The Set-Cookie header for one cookie name, or undefined. */
function setCookieFor(response: Response, name: string): string | undefined {
  return response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
}

function autoSignIn(target: Auth | null, query: string, cookie = "", fetchSite?: string): Promise<Response> {
  const headers: Record<string, string> = {};
  if (cookie) headers.cookie = cookie;
  if (fetchSite) headers["sec-fetch-site"] = fetchSite;
  return startAutoSignIn(
    { auth: target, appUrl: BASE_URL },
    new Request(`${BASE_URL}/api/sign-in/auto${query}`, { headers }),
  );
}

describe("automatic sign-in", () => {
  it("redirects to the issuer with Better Auth's state cookie, and lands back on the page", async () => {
    const { partnerId } = await seed();
    await linkLogin(owner, { email: "partner@example.test", login: "partner@example.test" });

    const started = await autoSignIn(auth, `?next=${encodeURIComponent("/bills?month=2026-12")}`);

    expect(started.status).toBe(302);
    expect(started.headers.get("cache-control")).toBe("no-store");
    const authorize = started.headers.get("location")!;
    expect(authorize.startsWith(`${issuer.issuer}/authorize?`)).toBe(true);
    expect(started.headers.getSetCookie().join("\n")).toMatch(/state=/);

    issuer.setNextLogin("partner@example.test");
    const authorized = await fetch(authorize, { redirect: "manual" });
    const callback = await auth.handler(
      new Request(authorized.headers.get("location")!, { headers: { cookie: cookieHeader(started) } }),
    );

    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/bills?month=2026-12");
    const context = await resolveHousehold({ auth, db: app }, new Headers({ cookie: cookieHeader(callback) }));
    expect(context?.userId).toBe(partnerId);
  });

  it.each(["//evil.example", "https://evil.example/", "/\\evil.example"])("never returns to %s", async (next) => {
    const started = await autoSignIn(auth, `?next=${encodeURIComponent(next)}`);

    expect(started.status).toBe(302);
    // The callback target travels in Better Auth's state; drive it to the end.
    await seed();
    await linkLogin(owner, { email: "partner@example.test", login: "partner@example.test" });
    issuer.setNextLogin("partner@example.test");
    const authorized = await fetch(started.headers.get("location")!, { redirect: "manual" });
    const callback = await auth.handler(
      new Request(authorized.headers.get("location")!, { headers: { cookie: cookieHeader(started) } }),
    );
    expect(callback.headers.get("location")).toBe("/");
  });

  it.each(["same-origin", "none"])(
    "clears the signed-out marker and starts sign-in on a retry from %s",
    async (fetchSite) => {
      const retry = await autoSignIn(auth, "?next=/&retry=1", `${MANUAL_SIGNIN_COOKIE}=1`, fetchSite);

      expect(retry.status).toBe(302);
      expect(retry.headers.get("location")!.startsWith(`${issuer.issuer}/authorize?`)).toBe(true);
      expect(setCookieFor(retry, MANUAL_SIGNIN_COOKIE)).toMatch(/Max-Age=0/i);
    },
  );

  it("does not start sign-in for a signed-out browser that did not ask to retry", async () => {
    const plain = await autoSignIn(auth, "?next=/", `${MANUAL_SIGNIN_COOKIE}=1`, "same-origin");

    expect(plain.status).toBe(302);
    expect(plain.headers.get("location")).toBe(`${BASE_URL}/login`);
    expect(setCookieFor(plain, MANUAL_SIGNIN_COOKIE)).toBeUndefined();
  });

  // A link on another site must not undo signing out: it could sign the
  // browser's tailnet user back in behind their back (login CSRF).
  it.each([["cross-site"], ["same-site"], [undefined]])(
    "ignores a retry arriving %s, leaving a signed-out browser signed out",
    async (fetchSite) => {
      const retry = await autoSignIn(auth, "?next=/&retry=1", `${MANUAL_SIGNIN_COOKIE}=1`, fetchSite);

      expect(retry.status).toBe(302);
      expect(retry.headers.get("location")).toBe(`${BASE_URL}/login`);
      expect(setCookieFor(retry, MANUAL_SIGNIN_COOKIE)).toBeUndefined();
      expect(retry.headers.getSetCookie().join("\n")).not.toMatch(/state=/);
    },
  );

  it("treats a cross-site retry like a plain visit when the browser is not signed out", async () => {
    const retry = await autoSignIn(auth, "?next=/&retry=1", "", "cross-site");

    expect(retry.status).toBe(302);
    expect(retry.headers.get("location")!.startsWith(`${issuer.issuer}/authorize?`)).toBe(true);
    expect(setCookieFor(retry, MANUAL_SIGNIN_COOKIE)).toBeUndefined();
  });

  it("sends the visitor to the login page when the issuer cannot be reached", async () => {
    const unreachable = createAuth({
      db: app,
      secret: SECRET,
      baseURL: BASE_URL,
      oidc: { issuer: "http://127.0.0.1:1", clientId: "x", clientSecret: "y", providerName: "Tailscale" },
    });

    const response = await autoSignIn(unreachable, "?next=/bills");

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${BASE_URL}/login?error=unavailable`);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("sends the visitor to the login page when OIDC is not configured", async () => {
    const response = await autoSignIn(null, "?next=/bills");

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${BASE_URL}/login`);
  });
});

describe("signing out", () => {
  async function passwordSession(): Promise<string> {
    const response = await postAuth("/sign-in/email", { email: "owner@example.test", password: PASSWORD });
    expect(response.status).toBe(200);
    return cookieHeader(response);
  }

  it("marks the browser so it is not signed straight back in", async () => {
    await seed();

    const response = await postAuth("/sign-out", {}, await passwordSession());

    expect(response.status).toBe(200);
    const marker = setCookieFor(response, MANUAL_SIGNIN_COOKIE) ?? "";
    expect(marker).toMatch(new RegExp(`^${MANUAL_SIGNIN_COOKIE}=1;`));
    expect(marker).toMatch(/HttpOnly/i);
    expect(marker).toMatch(/SameSite=Lax/i);
    expect(marker).toMatch(/Path=\//);
    expect(marker).toMatch(/Max-Age=2592000/);
  });

  it("sets no marker when OIDC is not configured", async () => {
    await seed();
    const plain = createAuth({ db: app, secret: SECRET, baseURL: BASE_URL });
    const signIn = await plain.handler(
      new Request(`${BASE_URL}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL },
        body: JSON.stringify({ email: "owner@example.test", password: PASSWORD }),
      }),
    );
    expect(signIn.status).toBe(200);

    const response = await plain.handler(
      new Request(`${BASE_URL}/api/auth/sign-out`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: BASE_URL, cookie: cookieHeader(signIn) },
        body: "{}",
      }),
    );

    expect(response.status).toBe(200);
    expect(setCookieFor(response, MANUAL_SIGNIN_COOKIE)).toBeUndefined();
  });

  it("does not mark the browser when the sign-out is refused", async () => {
    await seed();
    const cookie = await passwordSession();

    const response = await auth.handler(
      new Request(`${BASE_URL}/api/auth/sign-out`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: "https://evil.example", cookie },
        body: "{}",
      }),
    );

    expect(response.ok).toBe(false);
    expect(setCookieFor(response, MANUAL_SIGNIN_COOKIE)).toBeUndefined();
  });

  it("is undone by a successful sign-in through the issuer, not by a failed one", async () => {
    await seed();
    await linkLogin(owner, { email: "partner@example.test", login: "partner@example.test" });
    const marker = `${MANUAL_SIGNIN_COOKIE}=1`;

    const failed = await completeAtIssuer(await startSignIn(auth), "stranger@example.test", marker);
    expectErrorRedirect(failed.response);
    expect(setCookieFor(failed.response, MANUAL_SIGNIN_COOKIE)).toBeUndefined();

    const succeeded = await completeAtIssuer(await startSignIn(auth), "partner@example.test", marker);
    expect(succeeded.cookie).toContain("session_token=");
    expect(setCookieFor(succeeded.response, MANUAL_SIGNIN_COOKIE)).toMatch(/Max-Age=0/i);
  });
});
