import type { PrismaClient } from "@/generated/prisma/client";
import { CREDENTIAL_PROVIDER_ID, OIDC_PROVIDER_ID } from "@/lib/auth/provider";

/**
 * The people in one household and how each signs in. No "server-only" import:
 * the `users` command uses this too. Takes the household id as a parameter and
 * puts it in the query, like the other data helpers.
 */
export type Person = {
  userId: string;
  name: string;
  email: string;
  role: "OWNER" | "MEMBER";
  hasPassword: boolean;
  /** The linked Tailscale login, or null. */
  login: string | null;
};

export async function listPeople(db: PrismaClient, householdId: string): Promise<Person[]> {
  const memberships = await db.membership.findMany({
    where: { householdId },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: {
      role: true,
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          // Counted in the database, so the password hash is never loaded.
          _count: {
            select: { authAccounts: { where: { providerId: CREDENTIAL_PROVIDER_ID, password: { not: null } } } },
          },
          authAccounts: { where: { providerId: OIDC_PROVIDER_ID }, select: { accountId: true }, take: 1 },
        },
      },
    },
  });
  return memberships.map(({ role, user }) => ({
    userId: user.id,
    name: user.name,
    email: user.email,
    role,
    hasPassword: user._count.authAccounts > 0,
    login: user.authAccounts[0]?.accountId ?? null,
  }));
}
