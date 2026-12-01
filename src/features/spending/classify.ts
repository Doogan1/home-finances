import { payeeKey } from "@/features/payments/payee";
import type { Cents } from "@/lib/cents";
import { UNCATEGORIZED, primaryOf } from "./categories";

/**
 * Which category a transaction is in, and whether it counts as spending. Pure.
 *
 * The person's choice for the one transaction wins, then their rule for its
 * payee, then Plaid's category; with none of those it is Uncategorized.
 */

export type CategorySource = "override" | "rule" | "plaid" | "none";
export type Categorized = { primary: string; detailed: string | null; source: CategorySource };

export type CategoryFields = {
  categoryOverride: string | null;
  categoryPrimary: string | null;
  categoryDetailed: string | null;
  merchantName: string | null;
  description: string;
};

/** `rules` maps a payeeKey() to a detailed code. */
export function effectiveCategory(t: CategoryFields, rules: ReadonlyMap<string, string>): Categorized {
  if (t.categoryOverride) return chosen(t.categoryOverride, "override");
  const rule = rules.size > 0 ? rules.get(payeeKey(t.merchantName, t.description)) : undefined;
  if (rule) return chosen(rule, "rule");
  if (t.categoryDetailed) {
    return { primary: t.categoryPrimary ?? primaryOf(t.categoryDetailed) ?? UNCATEGORIZED, detailed: t.categoryDetailed, source: "plaid" };
  }
  if (t.categoryPrimary) return { primary: t.categoryPrimary, detailed: null, source: "plaid" };
  return { primary: UNCATEGORIZED, detailed: null, source: "none" };
}

function chosen(detailed: string, source: CategorySource): Categorized {
  return { primary: primaryOf(detailed) ?? UNCATEGORIZED, detailed, source };
}

/**
 * Money that only moves between the household's own accounts, or arrives as
 * income or a loan: never spending, in either direction. A card payment is
 * left out on both sides (checking and card), because the card's purchases
 * are what is counted.
 */
export const EXCLUDED_PRIMARY: ReadonlySet<string> = new Set(["INCOME", "TRANSFER_IN", "TRANSFER_OUT", "LOAN_DISBURSEMENTS"]);
export const EXCLUDED_DETAILED: ReadonlySet<string> = new Set(["LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"]);

export type Flow = "spend" | "refund" | "excluded";

/** Plaid's sign: positive is money out (spending), negative is money in (a refund of that category). */
export function classify(amount: Cents, category: Categorized): Flow {
  if (amount === 0n) return "excluded";
  if (EXCLUDED_PRIMARY.has(category.primary)) return "excluded";
  if (category.detailed && EXCLUDED_DETAILED.has(category.detailed)) return "excluded";
  return amount > 0n ? "spend" : "refund";
}
