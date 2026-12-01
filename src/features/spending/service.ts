import "server-only";
import type { PlaidEnvironment, PrismaClient } from "@/generated/prisma/client";
import { payeeKey } from "@/features/payments/payee";
import { isKnownDetailed } from "./categories";
import { effectiveCategory, type Categorized } from "./classify";

/**
 * Re-categorizing: the person's choice for one transaction, and optionally
 * "always use this for this payee". Only the household's own transactions in
 * the active Plaid environment can be changed.
 */

export type CategoryErrorCode = "transaction_not_found" | "unknown_category";

export class CategoryInputError extends Error {
  readonly code: CategoryErrorCode;
  constructor(code: CategoryErrorCode) {
    super(`Category change refused (${code})`);
    this.name = "CategoryInputError";
    this.code = code;
  }
}

export type CategoryChange = {
  /** A detailed code to use, or null to go back to Plaid's category. */
  detailed: string | null;
  /** Also set (or, with null, remove) the rule for every transaction from this payee. */
  rememberPayee: boolean;
};

type Scope = { environment: PlaidEnvironment };

function findTransaction(db: PrismaClient, householdId: string, transactionId: string, scope: Scope) {
  return db.transaction.findFirst({
    where: { id: transactionId, removedAt: null, account: { householdId, plaidItem: { environment: scope.environment } } },
    select: {
      id: true,
      merchantName: true,
      description: true,
      categoryPrimary: true,
      categoryDetailed: true,
      categoryOverride: true,
    },
  });
}

export async function setCategory(
  db: PrismaClient,
  householdId: string,
  transactionId: string,
  change: CategoryChange,
  scope: Scope,
): Promise<void> {
  if (change.detailed !== null && !isKnownDetailed(change.detailed)) throw new CategoryInputError("unknown_category");
  const transaction = await findTransaction(db, householdId, transactionId, scope);
  if (!transaction) throw new CategoryInputError("transaction_not_found");
  const key = payeeKey(transaction.merchantName, transaction.description);

  await db.$transaction(async (tx) => {
    await tx.transaction.update({ where: { id: transaction.id }, data: { categoryOverride: change.detailed } });
    if (!change.rememberPayee) return;
    if (change.detailed === null) {
      await tx.categoryRule.deleteMany({ where: { householdId, payeeKey: key } });
    } else {
      await tx.categoryRule.upsert({
        where: { householdId_payeeKey: { householdId, payeeKey: key } },
        create: { householdId, payeeKey: key, detailed: change.detailed },
        update: { detailed: change.detailed },
      });
    }
  });
}

export type TransactionCategory = {
  category: Categorized;
  /** Plaid's own category, shown when something else is in use. */
  plaidDetailed: string | null;
  plaidPrimary: string | null;
  /** The detailed code this payee's rule uses, when there is one. */
  payeeRule: string | null;
};

/** The category a transaction is in now, and why, for its page. */
export async function loadTransactionCategory(
  db: PrismaClient,
  householdId: string,
  transactionId: string,
  scope: Scope,
): Promise<TransactionCategory | null> {
  const transaction = await findTransaction(db, householdId, transactionId, scope);
  if (!transaction) return null;
  const key = payeeKey(transaction.merchantName, transaction.description);
  const rule = await db.categoryRule.findUnique({ where: { householdId_payeeKey: { householdId, payeeKey: key } }, select: { detailed: true } });
  const rules = new Map(rule ? [[key, rule.detailed]] : []);
  return {
    category: effectiveCategory(transaction, rules),
    plaidDetailed: transaction.categoryDetailed,
    plaidPrimary: transaction.categoryPrimary,
    payeeRule: rule?.detailed ?? null,
  };
}
