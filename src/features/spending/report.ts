import type { IsoDate } from "@/lib/calendar-date";
import type { Cents } from "@/lib/cents";
import { detailedLabel, primaryLabel } from "./categories";
import { classify, effectiveCategory, type Categorized, type CategoryFields } from "./classify";
import { comparisonWindow, monthEnd, monthStart, trendMonths, type Month, type SpendingQuery } from "./period";

/**
 * The Spending page's figures for one month, from the transactions of the
 * months around it. Pure: the rows come from queries.ts.
 *
 * A category's figure is what was spent in it minus what came back (refunds),
 * so it can be below zero in a month with more returns than purchases.
 */

export type SpendRow = CategoryFields & {
  id: string;
  accountId: string;
  date: IsoDate;
  /** Plaid's sign: positive is money out. */
  amount: Cents;
  pending: boolean;
};

export type AccountTotal = { accountId: string; total: Cents };
export type Slice = { key: string; label: string; total: Cents; previous: Cents; byAccount: AccountTotal[] };
export type ReportTransaction = SpendRow & { category: Categorized };

export type SpendingReport = {
  total: Cents;
  previousTotal: Cents;
  /** Money back in spending categories this month, as a positive figure. */
  refunds: Cents;
  /** True when the comparison is with the same first days of the month before. */
  sameDays: boolean;
  pendingCount: number;
  uncategorizedCount: number;
  /** Every counted transaction this month (in the chosen account), for "nothing yet" messages. */
  countedCount: number;
  /** Primary groups, largest first. */
  groups: Slice[];
  /** The chosen group's categories, largest first; empty without a chosen group. */
  details: Slice[];
  /** The chosen group (or category)'s transactions this month, newest first. */
  transactions: ReportTransaction[];
  /** Six months ending with this one: the total, or the chosen group's (or category's). */
  trend: { month: Month; total: Cents }[];
};

const NO_DETAIL = "NONE";

type Counted = SpendRow & { category: Categorized };

export function buildReport(
  rows: readonly SpendRow[],
  rules: ReadonlyMap<string, string>,
  query: SpendingQuery,
  today: IsoDate,
): SpendingReport {
  const counted: Counted[] = [];
  for (const row of rows) {
    if (query.accountId && row.accountId !== query.accountId) continue;
    const category = effectiveCategory(row, rules);
    if (classify(row.amount, category) === "excluded") continue;
    counted.push({ ...row, category });
  }

  const from = monthStart(query.month);
  const to = monthEnd(query.month);
  const window = comparisonWindow(query.month, today);
  const inMonth = counted.filter((r) => r.date >= from && r.date <= to);
  const inPrevious = counted.filter((r) => r.date >= window.from && r.date <= window.to);

  const inGroup = (r: Counted) => r.category.primary === query.category;
  const detailKey = (r: Counted) => r.category.detailed ?? NO_DETAIL;
  const chosen = (r: Counted) => (query.category ? inGroup(r) && (!query.detail || detailKey(r) === query.detail) : true);

  const trend = trendMonths(query.month).map((month) => {
    const start = monthStart(month);
    const end = monthEnd(month);
    return { month, total: sum(counted.filter((r) => r.date >= start && r.date <= end && chosen(r))) };
  });

  return {
    total: sum(inMonth),
    previousTotal: sum(inPrevious),
    refunds: -sum(inMonth.filter((r) => r.amount < 0n)),
    sameDays: window.sameDays,
    pendingCount: inMonth.filter((r) => r.pending).length,
    uncategorizedCount: inMonth.filter((r) => r.category.source === "none").length,
    countedCount: inMonth.length,
    groups: slices(inMonth, inPrevious, (r) => r.category.primary, primaryLabel),
    details: query.category
      ? slices(inMonth.filter(inGroup), inPrevious.filter(inGroup), detailKey, (key) => (key === NO_DETAIL ? "Not specified" : detailedLabel(key)))
      : [],
    transactions: query.category
      ? inMonth.filter(chosen).sort((a, b) => (a.date === b.date ? 0 : a.date < b.date ? 1 : -1))
      : [],
    trend,
  };
}

function sum(rows: readonly { amount: Cents }[]): Cents {
  return rows.reduce((total, r) => total + r.amount, 0n);
}

function slices(month: readonly Counted[], previous: readonly Counted[], keyOf: (r: Counted) => string, labelOf: (key: string) => string): Slice[] {
  const keys = new Set([...month.map(keyOf), ...previous.map(keyOf)]);
  return [...keys]
    .map((key) => {
      const rows = month.filter((r) => keyOf(r) === key);
      const accounts = new Map<string, Cents>();
      for (const r of rows) accounts.set(r.accountId, (accounts.get(r.accountId) ?? 0n) + r.amount);
      return {
        key,
        label: labelOf(key),
        total: sum(rows),
        previous: sum(previous.filter((r) => keyOf(r) === key)),
        byAccount: [...accounts].map(([accountId, total]) => ({ accountId, total })).sort((a, b) => compareDesc(a.total, b.total)),
      };
    })
    .sort((a, b) => compareDesc(a.total, b.total) || compareDesc(a.previous, b.previous) || a.label.localeCompare(b.label));
}

const compareDesc = (a: Cents, b: Cents) => (a === b ? 0 : a > b ? -1 : 1);
