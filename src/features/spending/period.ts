import { z } from "zod";
import { addDays, type IsoDate } from "@/lib/calendar-date";
import { primaryOf } from "./categories";

/**
 * The Spending page's months, its comparison with the month before, and its
 * address (`?month=&account=&category=&detail=`). Pure.
 */

/** "YYYY-MM". */
export type Month = string;

const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;
const CODE = /^[A-Z][A-Z_]{1,79}$/;

export function monthOf(date: IsoDate): Month {
  return date.slice(0, 7);
}

export function addMonths(month: Month, n: number): Month {
  const [year, m] = month.split("-").map(Number);
  const index = year * 12 + (m - 1) + n;
  return `${String(Math.floor(index / 12)).padStart(4, "0")}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function monthStart(month: Month): IsoDate {
  return `${month}-01`;
}

export function monthEnd(month: Month): IsoDate {
  return addDays(monthStart(addMonths(month, 1)), -1);
}

const dayOfMonth = (date: IsoDate) => Number(date.slice(8, 10));

/**
 * What a month is compared with: the whole month before, or, for the month
 * that is still going on, the month before's first days up to today's day of
 * the month (so a month half gone is not compared with a whole one).
 */
export function comparisonWindow(month: Month, today: IsoDate): { from: IsoDate; to: IsoDate; sameDays: boolean } {
  const previous = addMonths(month, -1);
  const from = monthStart(previous);
  const end = monthEnd(previous);
  if (monthOf(today) !== month) return { from, to: end, sameDays: false };
  const days = Math.min(dayOfMonth(today), dayOfMonth(end));
  return { from, to: addDays(from, days - 1), sameDays: true };
}

/** The `count` months ending with `month`, oldest first. */
export function trendMonths(month: Month, count = 6): Month[] {
  return Array.from({ length: count }, (_, i) => addMonths(month, i - count + 1));
}

export function monthLabel(month: Month, style: "long" | "short" = "long"): string {
  return new Intl.DateTimeFormat("en-US", { month: style, ...(style === "long" ? { year: "numeric" } : {}), timeZone: "UTC" }).format(
    new Date(`${monthStart(month)}T00:00:00Z`),
  );
}

export type SpendingQuery = { month: Month; accountId: string | null; category: string | null; detail: string | null };

type Params = Record<string, string | string[] | undefined>;
const one = (value: string | string[] | undefined) => (typeof value === "string" ? value : undefined);

/** Reads the address; anything not understood falls back to the default (this month, all accounts). */
export function parseSpendingQuery(params: Params, today: IsoDate): SpendingQuery {
  const current = monthOf(today);
  const rawMonth = one(params.month);
  const month = rawMonth && MONTH.test(rawMonth) && rawMonth <= current && rawMonth >= "2000-01" ? rawMonth : current;
  const rawAccount = one(params.account);
  const accountId = rawAccount && z.uuid().safeParse(rawAccount).success ? rawAccount : null;
  const rawCategory = one(params.category);
  const category = rawCategory && CODE.test(rawCategory) ? rawCategory : null;
  const rawDetail = one(params.detail);
  const detail = category && rawDetail && CODE.test(rawDetail) && primaryOf(rawDetail) === category ? rawDetail : null;
  return { month, accountId, category, detail };
}

/** The address of the page with some of its settings changed; defaults are left out. */
export function spendingHref(query: SpendingQuery, change: Partial<SpendingQuery>, today: IsoDate): string {
  const next = { ...query, ...change };
  // A different category never keeps the old one's detail.
  if (change.category !== undefined && change.category !== query.category && change.detail === undefined) next.detail = null;
  const params = new URLSearchParams();
  if (next.month !== monthOf(today)) params.set("month", next.month);
  if (next.accountId) params.set("account", next.accountId);
  if (next.category) params.set("category", next.category);
  if (next.category && next.detail) params.set("detail", next.detail);
  const search = params.toString();
  return search ? `/spending?${search}` : "/spending";
}
