import "server-only";
import type { PlaidEnvironment, Prisma, PrismaClient } from "@/generated/prisma/client";
import { AccountInputError } from "./manual";

/**
 * Keeping an account's transactions private: the account keeps its balances
 * (they come from the bank's account list, not from transactions) and stays in
 * the forecast, but its transactions are not kept. The household shares one
 * sign-in, so private means hidden from everyone.
 *
 * - On: the flag is set and the transactions already saved are deleted, with
 *   their matched payments and "No" answers (database cascades). From then on
 *   sync drops the account's transactions (src/features/plaid/sync.ts).
 * - Off: the flag is cleared and the connection's sync cursor is reset, so the
 *   next sync reads the whole history again and brings them back. Saving is an
 *   idempotent upsert, so the connection's other accounts get no duplicates.
 *
 * One transaction that locks the connection row first. A sync's commit takes
 * the same lock before it reads the flags, so a sync committing after this
 * sees the new setting. Turning it off also bumps the cursor version, so a sync
 * already reading pages from the old cursor fails its commit instead of saving.
 * Everything is filtered by the household from the session; an account from
 * another household or Plaid environment is "not found".
 */

export type PrivacyResult = { transactionsPrivate: boolean; deletedTransactions: number; deletedPayments: number };
export type PrivacyPreview = { transactions: number; payments: number };

type Reader = PrismaClient | Prisma.TransactionClient;

async function findLinkedAccount(db: Reader, householdId: string, accountId: string, environment: PlaidEnvironment) {
  const account = await db.account.findFirst({
    where: { id: accountId, householdId },
    select: { id: true, plaidItemId: true, transactionsPrivate: true, plaidItem: { select: { environment: true } } },
  });
  if (!account) throw new AccountInputError("account_not_found");
  if (account.plaidItemId === null || account.plaidItem === null) throw new AccountInputError("not_plaid");
  if (account.plaidItem.environment !== environment) throw new AccountInputError("account_not_found");
  return { id: account.id, plaidItemId: account.plaidItemId, transactionsPrivate: account.transactionsPrivate };
}

/**
 * What turning privacy on would delete, per account, for the confirmations on
 * the Connections page: saved transactions and those matched to a bill. Only
 * the household's accounts in the active Plaid environment are counted.
 */
export async function countSavedTransactions(
  db: PrismaClient,
  householdId: string,
  options: { environment: PlaidEnvironment },
): Promise<Map<string, PrivacyPreview>> {
  const where = { account: { householdId, plaidItem: { environment: options.environment } } };
  const [all, matched] = await Promise.all([
    db.transaction.groupBy({ by: ["accountId"], where, _count: { _all: true } }),
    db.transaction.groupBy({ by: ["accountId"], where: { ...where, payment: { isNot: null } }, _count: { _all: true } }),
  ]);
  const counts = new Map<string, PrivacyPreview>();
  for (const row of all) counts.set(row.accountId, { transactions: row._count._all, payments: 0 });
  for (const row of matched) {
    const entry = counts.get(row.accountId);
    if (entry) entry.payments = row._count._all;
  }
  return counts;
}

export async function setTransactionsPrivate(
  db: PrismaClient,
  householdId: string,
  accountId: string,
  makePrivate: boolean,
  options: { environment: PlaidEnvironment },
): Promise<PrivacyResult> {
  return db.$transaction(async (tx) => {
    const found = await findLinkedAccount(tx, householdId, accountId, options.environment);
    await tx.$queryRaw`
      select id from "PlaidItem"
      where id = ${found.plaidItemId}::uuid and "householdId" = ${householdId}::uuid
      for update`;
    // Re-read under the lock: an attach or a history delete may have moved it.
    const account = await findLinkedAccount(tx, householdId, accountId, options.environment);
    if (account.plaidItemId !== found.plaidItemId) throw new AccountInputError("account_not_found");

    if (account.transactionsPrivate === makePrivate) {
      return { transactionsPrivate: makePrivate, deletedTransactions: 0, deletedPayments: 0 };
    }

    if (makePrivate) {
      const deletedPayments = await tx.payment.count({ where: { householdId, transaction: { accountId: account.id } } });
      await tx.account.update({ where: { id: account.id }, data: { transactionsPrivate: true } });
      // Payments and "No" answers go with their transactions (ON DELETE CASCADE).
      const deleted = await tx.transaction.deleteMany({ where: { accountId: account.id } });
      return { transactionsPrivate: true, deletedTransactions: deleted.count, deletedPayments };
    }

    await tx.account.update({ where: { id: account.id }, data: { transactionsPrivate: false } });
    await tx.plaidItem.update({
      where: { id: account.plaidItemId },
      data: { syncCursor: null, syncCursorVersion: { increment: 1 } },
    });
    return { transactionsPrivate: false, deletedTransactions: 0, deletedPayments: 0 };
  });
}
