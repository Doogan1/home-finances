import { addDays, type IsoDate } from "@/lib/calendar-date";
import { toCents, type Cents } from "@/lib/cents";
import { accrueDay, creditCents, previousScheduled, rateOn, scaledRate } from "./interest";
import { occurrencesBetween, type ComputedOccurrence, type ForecastOverride, type ForecastRule } from "./occurrences";
import type { LatestSnapshot } from "./snapshots";

/**
 * The cash-flow forecast: each cash account's end-of-day balance from its
 * latest balance to the end of the window. A pure function of its input (no
 * database, no clock), so every screen that shows a balance shows the same one.
 *
 * - An account starts from its latest balance, true at the end of that date.
 * - An occurrence counts for an account when its effective date is after that
 *   account's balance date and it is not Skipped. Paid ones count too: Paid
 *   means the money has left, and the balance predates it.
 * - Income adds each account's share; a bill subtracts it. Items on one day net out.
 * - Only depository accounts are forecast, so a bill paid from a card or a loan moves no cash.
 * - Rate income (savings interest) is worked out while walking the days: each
 *   day's closing balance earns the rate ÷ 365, compounding, and a credit date
 *   takes what has accrued (see interest.ts). Days between the last credit and
 *   the account's first forecast day count at its starting balance. An amount
 *   confirmed or paid wins, and the count starts again after it.
 */

export const FORECAST_DAYS = 90;
/** "Did it clear?" looks this far back from an account's latest balance. */
export const CLEAR_LOOKBACK_DAYS = 45;

export type ForecastAccount = {
  id: string;
  name: string;
  type: string;
  subtype: string | null;
  includeInForecast: boolean;
  cushion: string | null;
  archived: boolean;
  /** False once the bank stops reporting the account. Always true for hand-entered ones. */
  active: boolean;
  /**
   * True when the bank reports this account's transactions (a connected
   * account that is not balance-only): what has and has not been paid is
   * known from them, so nothing open is taken to be in its balance.
   */
  bankFed?: boolean;
};

export type ForecastInput = {
  today: IsoDate;
  days: number;
  accounts: readonly ForecastAccount[];
  /** Each account's latest balance, by account id. */
  snapshots: ReadonlyMap<string, LatestSnapshot>;
  /** Rules that are not archived. */
  rules: readonly ForecastRule[];
  overrides: readonly ForecastOverride[];
  /**
   * Occurrence shares a posted transaction is proposed for ("Is this it?"),
   * as claimKey(ruleId, scheduledOn, accountId): that money is in the balance.
   */
  claimed?: ReadonlySet<string>;
};

/** The key of one account's share of an occurrence in ForecastInput.claimed. */
export const claimKey = (ruleId: string, scheduledOn: IsoDate, accountId: string) => `${ruleId}|${scheduledOn}|${accountId}`;

/** Planned or Confirmed: neither paid nor skipped. */
export const isOpenOccurrence = (occurrence: Pick<ComputedOccurrence, "status">) => occurrence.status === "PLANNED" || occurrence.status === "CONFIRMED";

export type ForecastItem = { occurrence: ComputedOccurrence; cents: Cents };
export type ForecastDay = {
  date: IsoDate;
  opening: Cents;
  items: ForecastItem[];
  closing: Cents;
  belowZero: boolean;
  belowCushion: boolean;
};
export type Lowest = { date: IsoDate; cents: Cents };
export type NeedsBalance = { kind: "needs_balance"; account: ForecastAccount };
export type AccountSeries = {
  kind: "forecast";
  account: ForecastAccount;
  snapshot: LatestSnapshot;
  cushion: Cents | null;
  days: ForecastDay[];
  lowest: Lowest;
};
export type AccountForecast = NeedsBalance | AccountSeries;
export type Forecast = { today: IsoDate; end: IsoDate; accounts: AccountForecast[]; occurrences: ComputedOccurrence[] };

/** Only depository (cash) accounts hold money the household can spend. Cards, loans and investments are never cash. */
export function isCashAccount(account: Pick<ForecastAccount, "type">): boolean {
  return account.type === "depository";
}

/** A cash account that is switched on, not archived and still reported by its bank. */
export function isForecastAccount(account: ForecastAccount): boolean {
  return isCashAccount(account) && account.includeInForecast && !account.archived && account.active;
}

const rank = (account: ForecastAccount) => (account.cushion !== null ? 0 : account.subtype === "checking" ? 1 : 2);

/** Accounts with a cushion first (the one the household watches), then checking, then by name. */
export function compareAccounts(a: ForecastAccount, b: ForecastAccount): number {
  return rank(a) - rank(b) || a.name.localeCompare(b.name);
}

const occurrenceKey = (o: Pick<ComputedOccurrence, "ruleId" | "scheduledOn">) => `${o.ruleId}|${o.scheduledOn}`;

/** One account's days, and the Rate occurrences whose amounts were worked out on the way. */
function accountSeries(
  account: ForecastAccount,
  snapshot: LatestSnapshot,
  occurrences: readonly ComputedOccurrence[],
  rules: readonly ForecastRule[],
  today: IsoDate,
  end: IsoDate,
  claimed: ReadonlySet<string>,
): { series: AccountSeries; patched: Map<string, ComputedOccurrence> } {
  const cushion = account.cushion === null ? null : toCents(account.cushion);
  const dayAfter = addDays(snapshot.date, 1);
  const lookback = addDays(snapshot.date, -CLEAR_LOOKBACK_DAYS);
  // Interest at a rate is worked out from the balance as the days are walked, never carried.
  const rated = new Set(rules.filter((r) => r.rate).map((r) => r.id));
  const byDate = new Map<IsoDate, ForecastItem[]>();
  for (const occurrence of occurrences) {
    if (occurrence.status === "SKIPPED" || occurrence.date > end) continue;
    // On or before the balance: in it, unless the bank's transactions say it has not happened yet.
    const before = occurrence.date <= snapshot.date;
    const unpaid = account.bankFed && isOpenOccurrence(occurrence) && occurrence.date >= lookback && !rated.has(occurrence.ruleId);
    if (before && !unpaid) continue;
    const date = before ? dayAfter : occurrence.date;
    if (date > end) continue;
    for (const share of occurrence.shares) {
      if (share.accountId !== account.id || share.cents === 0n) continue;
      if (before && claimed.has(claimKey(occurrence.ruleId, occurrence.scheduledOn, account.id))) continue;
      const cents = occurrence.kind === "INCOME" ? share.cents : -share.cents;
      byDate.set(date, [...(byDate.get(date) ?? []), { occurrence, cents }]);
    }
  }

  const start = dayAfter < today ? dayAfter : today;
  const days: ForecastDay[] = [];
  let balance = toCents(snapshot.balance);
  let lowest: Lowest | null = null;

  // Rate income into this account: interest accrues as the days are walked.
  const patched = new Map<string, ComputedOccurrence>();
  const accruals = rules
    .filter((r) => r.rate && r.versions.some((v) => v.allocations.length === 1 && v.allocations[0].accountId === account.id))
    .map((rule) => ({ rule, accrued: 0n }));
  const accrue = (date: IsoDate, closing: Cents) => {
    for (const a of accruals) {
      const rate = rateOn(a.rule.versions, date);
      if (rate !== null) a.accrued = accrueDay(a.accrued, closing, scaledRate(rate));
    }
  };
  // The days since the last credit, before the forecast begins, at the starting balance.
  for (const a of accruals) {
    const from = previousScheduled(a.rule.versions, start);
    for (let date = from ?? start; date < start; date = addDays(date, 1)) accrue(date, balance);
  }
  const credited = (item: ForecastItem, date: IsoDate): ForecastItem => {
    const a = accruals.find((x) => x.rule.id === item.occurrence.ruleId);
    if (!a) return item;
    const amount = creditCents(a.accrued);
    a.accrued = 0n;
    if (!item.occurrence.estimate) return item;
    const rate = rateOn(a.rule.versions, item.occurrence.scheduledOn) ?? rateOn(a.rule.versions, date);
    const occurrence: ComputedOccurrence = {
      ...item.occurrence,
      amount,
      shares: [{ accountId: account.id, cents: amount }],
      ...(rate !== null ? { ratePercent: rate } : {}),
    };
    patched.set(occurrenceKey(occurrence), occurrence);
    return { occurrence, cents: amount };
  };

  for (let date = start; date <= end; date = addDays(date, 1)) {
    const items = (byDate.get(date) ?? []).map((item) => credited(item, date));
    const opening = balance;
    balance = items.reduce((sum, item) => sum + item.cents, opening);
    accrue(date, balance);
    days.push({
      date,
      opening,
      items,
      closing: balance,
      belowZero: balance < 0n,
      belowCushion: cushion !== null && balance < cushion,
    });
    if (lowest === null || balance < lowest.cents) lowest = { date, cents: balance };
  }
  // The window always includes today, so there is at least one day.
  if (lowest === null) throw new RangeError("A forecast needs at least one day");
  return { series: { kind: "forecast", account, snapshot, cushion, days, lowest }, patched };
}

export function buildForecast(input: ForecastInput): Forecast {
  const end = addDays(input.today, input.days - 1);
  const accounts = input.accounts.filter(isForecastAccount).sort(compareAccounts);
  // Far enough back for every account's "Did it clear?" questions.
  const earliest = accounts.reduce((min, a) => {
    const date = input.snapshots.get(a.id)?.date;
    return date !== undefined && date < min ? date : min;
  }, input.today);
  const occurrences = occurrencesBetween(input.rules, input.overrides, addDays(earliest, -CLEAR_LOOKBACK_DAYS), end);
  const patched = new Map<string, ComputedOccurrence>();
  const forecasts = accounts.map((account): AccountForecast => {
    const snapshot = input.snapshots.get(account.id);
    if (!snapshot) return { kind: "needs_balance", account };
    const built = accountSeries(account, snapshot, occurrences, input.rules, input.today, end, input.claimed ?? new Set());
    for (const [key, occurrence] of built.patched) patched.set(key, occurrence);
    return built.series;
  });
  return {
    today: input.today,
    end,
    occurrences: occurrences.map((o) => patched.get(occurrenceKey(o)) ?? o),
    accounts: forecasts,
  };
}
