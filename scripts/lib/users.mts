import { z } from "zod";
import type { PrismaClient } from "@/generated/prisma/client";
import { PasswordPolicyError, assertPasswordPolicy, hashPassword } from "@/lib/auth/password";
import { CREDENTIAL_PROVIDER_ID, OIDC_PROVIDER_ID, normalizeLogin } from "@/lib/auth/provider";

export { listPeople, type Person } from "@/lib/data/people";

/**
 * Creating users is deliberately a command-line operation, not a web feature
 * (registration is closed). These functions are the only way accounts come into
 * existence; they take an explicit database client and household so nothing
 * here can be mistaken for, or reused as, a web authorization path.
 *
 * Better Auth stores a password login as a User plus an AuthAccount row with
 * providerId "credential" and the hash in `password`; we write exactly that.
 */

export class UserSetupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserSetupError";
  }
}

export type NewPerson = { name: string; email: string; password: string };

const personSchema = z.object({
  name: z.string().trim().min(1, "A name is required").max(100),
  email: z.email("A valid email address is required").max(254).transform((e) => e.toLowerCase()),
});

function checkPassword(password: string): void {
  try {
    assertPasswordPolicy(password);
  } catch (error) {
    if (error instanceof PasswordPolicyError) throw new UserSetupError(error.message);
    throw error;
  }
}

function validate(person: { name: string; email: string; password?: string | null }): { name: string; email: string } {
  const parsed = personSchema.safeParse({ name: person.name, email: person.email });
  if (!parsed.success) {
    throw new UserSetupError(parsed.error.issues.map((issue) => issue.message).join("; "));
  }
  if (person.password != null) checkPassword(person.password);
  return parsed.data;
}

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

async function createUser(tx: Tx, person: { name: string; email: string }, passwordHash: string | null) {
  const existing = await tx.user.findUnique({ where: { email: person.email }, select: { id: true } });
  if (existing) throw new UserSetupError("A user with that email already exists");

  const user = await tx.user.create({ data: { name: person.name, email: person.email } });
  // Someone who signs in through Tailscale only has no credential row.
  if (passwordHash) {
    await tx.authAccount.create({
      data: { userId: user.id, accountId: user.id, providerId: CREDENTIAL_PROVIDER_ID, password: passwordHash },
    });
  }
  return user;
}

export async function createHouseholdWithOwner(
  db: PrismaClient,
  input: NewPerson & { householdName: string },
): Promise<{ userId: string; householdId: string }> {
  const person = validate(input);
  const householdName = input.householdName.trim();
  if (!householdName) throw new UserSetupError("A household name is required");
  const passwordHash = await hashPassword(input.password);

  return db.$transaction(async (tx) => {
    const household = await tx.household.create({ data: { name: householdName } });
    const user = await createUser(tx, person, passwordHash);
    await tx.membership.create({
      data: { userId: user.id, householdId: household.id, role: "OWNER" },
    });
    return { userId: user.id, householdId: household.id };
  });
}

export async function addMember(
  db: PrismaClient,
  input: Omit<NewPerson, "password"> & { householdId: string; password?: string | null },
): Promise<{ userId: string; householdId: string }> {
  const person = validate(input);
  const passwordHash = input.password != null ? await hashPassword(input.password) : null;

  return db.$transaction(async (tx) => {
    const household = await tx.household.findUnique({
      where: { id: input.householdId },
      select: { id: true },
    });
    if (!household) throw new UserSetupError("That household does not exist");
    const user = await createUser(tx, person, passwordHash);
    await tx.membership.create({
      data: { userId: user.id, householdId: household.id, role: "MEMBER" },
    });
    return { userId: user.id, householdId: household.id };
  });
}

/**
 * Explicit household lookup for CLI use. Succeeds only when there is exactly
 * one household, so a command can never silently pick the wrong one.
 */
export async function findSoleHousehold(db: PrismaClient): Promise<{ id: string; name: string }> {
  const households = await db.household.findMany({ select: { id: true, name: true }, take: 2 });
  if (households.length === 0) {
    throw new UserSetupError("No household exists yet. Run `users init` first");
  }
  if (households.length > 1) {
    throw new UserSetupError("More than one household exists; this command only supports a single household");
  }
  return households[0];
}

export async function householdCount(db: PrismaClient): Promise<number> {
  return db.household.count();
}

// The functions below look people up by email alone: they are for the single-household
// `users` command and do no household check.
function lookupEmail(email: string): string {
  return email.trim().toLowerCase();
}

async function requireUser(tx: Tx, email: string): Promise<{ id: string; email: string }> {
  const user = await tx.user.findUnique({ where: { email: lookupEmail(email) }, select: { id: true, email: true } });
  if (!user) throw new UserSetupError(`No one has the email ${lookupEmail(email)}`);
  return user;
}

function loginOrThrow(login: string): string {
  try {
    return normalizeLogin(login);
  } catch (error) {
    throw new UserSetupError(error instanceof Error ? error.message : "That is not a valid Tailscale login");
  }
}

export async function renameUser(
  db: PrismaClient,
  input: { email: string; name?: string; newEmail?: string },
): Promise<void> {
  if (input.name === undefined && input.newEmail === undefined) {
    throw new UserSetupError("Give a new name, a new email, or both");
  }
  const parsed = personSchema.partial().safeParse({ name: input.name, email: input.newEmail });
  if (!parsed.success) {
    throw new UserSetupError(parsed.error.issues.map((issue) => issue.message).join("; "));
  }
  await db.$transaction(async (tx) => {
    const user = await requireUser(tx, input.email);
    const newEmail = parsed.data.email;
    if (newEmail && newEmail !== user.email) {
      const taken = await tx.user.findUnique({ where: { email: newEmail }, select: { id: true } });
      if (taken) throw new UserSetupError("A user with that email already exists");
    }
    await tx.user.update({ where: { id: user.id }, data: { name: parsed.data.name, email: newEmail } });
  });
}

export async function linkLogin(
  db: PrismaClient,
  input: { email: string; login: string },
): Promise<{ sessionsRevoked: number }> {
  const login = loginOrThrow(input.login);
  return db.$transaction(async (tx) => {
    const user = await requireUser(tx, input.email);
    const holder = await tx.authAccount.findUnique({
      where: { providerId_accountId: { providerId: OIDC_PROVIDER_ID, accountId: login } },
      select: { userId: true },
    });
    if (holder && holder.userId !== user.id) {
      throw new UserSetupError("That Tailscale login is already linked to another person");
    }
    const previous = await tx.authAccount.findFirst({
      where: { userId: user.id, providerId: OIDC_PROVIDER_ID },
      select: { accountId: true },
    });
    // One login per person: linking again replaces the old one.
    await tx.authAccount.deleteMany({ where: { userId: user.id, providerId: OIDC_PROVIDER_ID } });
    await tx.authAccount.create({
      data: { userId: user.id, providerId: OIDC_PROVIDER_ID, accountId: login },
    });
    // Sessions started under a different login should not outlive it.
    if (!previous || previous.accountId === login) return { sessionsRevoked: 0 };
    const { count } = await tx.session.deleteMany({ where: { userId: user.id } });
    return { sessionsRevoked: count };
  });
}

export async function unlinkLogin(db: PrismaClient, input: { email: string }): Promise<{ sessionsRevoked: number }> {
  return db.$transaction(async (tx) => {
    const user = await requireUser(tx, input.email);
    const credential = await tx.authAccount.findFirst({
      where: { userId: user.id, providerId: CREDENTIAL_PROVIDER_ID, password: { not: null } },
      select: { id: true },
    });
    // Without a password, unlinking would leave no way to sign in at all.
    if (!credential) {
      throw new UserSetupError(`${user.email} has no password; set one first so they can still sign in`);
    }
    const { count: removed } = await tx.authAccount.deleteMany({
      where: { userId: user.id, providerId: OIDC_PROVIDER_ID },
    });
    if (removed === 0) throw new UserSetupError(`${user.email} has no Tailscale login linked`);
    // Sessions started through Tailscale should not outlive the link.
    const { count } = await tx.session.deleteMany({ where: { userId: user.id } });
    return { sessionsRevoked: count };
  });
}

export async function setPassword(db: PrismaClient, input: { email: string; password: string }): Promise<void> {
  checkPassword(input.password);
  const passwordHash = await hashPassword(input.password);
  await db.$transaction(async (tx) => {
    const user = await requireUser(tx, input.email);
    const existing = await tx.authAccount.findFirst({
      where: { userId: user.id, providerId: CREDENTIAL_PROVIDER_ID },
      select: { id: true },
    });
    if (existing) {
      await tx.authAccount.update({ where: { id: existing.id }, data: { password: passwordHash } });
    } else {
      await tx.authAccount.create({
        data: { userId: user.id, accountId: user.id, providerId: CREDENTIAL_PROVIDER_ID, password: passwordHash },
      });
    }
  });
}
