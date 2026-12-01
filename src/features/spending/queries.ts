import "server-only";
import type { PlaidEnvironment, PrismaClient } from "@/generated/prisma/client";
import { toIsoDate, type IsoDate } from "@/lib/calendar-date";
import { toCents } from "@/lib/cents";
import { monthEnd, monthStart, trendMonths, type SpendingQuery } from "./period";
import { buildReport, type SpendingReport } from "./report";

/**
 * Household-scoped reads for the Spending page. Only transactions of accounts
 * from connections in the active Plaid environment (so Sandbox and live data
 * are never mixed), never removed ones. Private accounts store none; they are
 * listed so the page can say they are not included.
 */

export type SpendAccount = { id: string; name: string; mask: string | null; type: string; subtype: string | null };

export async function loadCategoryRules(db: PrismaClient, householdId: string): Promise<Map<string, string>> {
  const rules = await db.categoryRule.findMany({ where: { householdId }, select: { payeeKey: true, detailed: true } });
  return new Map(rules.map((r) => [r.payeeKey, r.detailed] as const));
}

export async function loadSpending(
  db: PrismaClient,
  householdId: string,
  environment: PlaidEnvironment,
  query: SpendingQuery,
  today: IsoDate,
): Promise<{ report: SpendingReport; query: SpendingQuery; accounts: SpendAccount[]; privateAccounts: SpendAccount[] }> {
  const linked = { householdId, plaidItem: { environment } };
  const accountSelect = { id: true, name: true, mask: true, type: true, subtype: true } as const;
  const accountOrder = [{ plaidItem: { createdAt: "asc" as const } }, { name: "asc" as const }];
  const [accounts, privateAccounts, rules] = await Promise.all([
    db.account.findMany({
      where: { ...linked, transactionsPrivate: false, transactions: { some: { removedAt: null } } },
      select: accountSelect,
      orderBy: accountOrder,
    }),
    db.account.findMany({ where: { ...linked, transactionsPrivate: true }, select: accountSelect, orderBy: accountOrder }),
    loadCategoryRules(db, householdId),
  ]);

  // An account not in the list (another household's, or gone) shows the whole household instead.
  const scoped = query.accountId && accounts.some((a) => a.id === query.accountId) ? query : { ...query, accountId: null };
  const from = monthStart(trendMonths(scoped.month)[0]);
  const rows = await db.transaction.findMany({
    where: {
      removedAt: null,
      account: linked,
      date: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${monthEnd(scoped.month)}T00:00:00.000Z`) },
      ...(scoped.accountId ? { accountId: scoped.accountId } : {}),
    },
    select: {
      id: true,
      accountId: true,
      date: true,
      amount: true,
      pending: true,
      merchantName: true,
      description: true,
      categoryPrimary: true,
      categoryDetailed: true,
      categoryOverride: true,
    },
  });

  const report = buildReport(
    rows.map((r) => ({ ...r, date: toIsoDate(r.date), amount: toCents(r.amount.toFixed(2)) })),
    rules,
    scoped,
    today,
  );
  return { report, query: scoped, accounts, privateAccounts };
}
