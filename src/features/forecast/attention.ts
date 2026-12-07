import { addDays, daysBetween, type IsoDate } from "@/lib/calendar-date";
import type { Cents } from "@/lib/cents";
import {
  CLEAR_LOOKBACK_DAYS,
  claimKey,
  isCashAccount,
  isOpenOccurrence,
  type AccountSeries,
  type Forecast,
  type ForecastAccount,
  type ForecastInput,
  type Lowest,
} from "./engine";
import { orphanEdits, type ComputedOccurrence, type OrphanEdit } from "./occurrences";

/** What Home calls out, and what is coming up, from a built forecast. Pure. */

/** A manual bill is listed from this many days before it is due (today counts as one). */
export const DUE_DAYS = 14;
/** On a bank-fed account, how many days past its date an occurrence may go unmatched before Home says so. */
export const NO_PAYMENT_GRACE_DAYS = 3;
export const STALE_AFTER_DAYS = 7;
export const UPCOMING_DAYS = 7;

export type CashShare = { account: ForecastAccount; cents: Cents };
export type StaleBalance = { account: ForecastAccount; date: IsoDate; days: number };
export type LowBalance = {
  account: ForecastAccount;
  lowest: Lowest;
  firstBelowCushion: IsoDate | null;
  firstBelowZero: IsoDate | null;
  daysBelowCushion: number;
  daysBelowZero: number;
};
export type ClearQuestion = { occurrence: ComputedOccurrence; account: ForecastAccount; snapshotDate: IsoDate; cents: Cents };
/** A manual bill to pay: due within DUE_DAYS, or past due. `cents` is unsigned: what moves out of cash. */
export type DueBill = {
  occurrence: ComputedOccurrence;
  cents: Cents;
  accounts: ForecastAccount[];
  overdue: boolean;
  /** The amount is what the bill's recent payments typically were, not a fixed or confirmed one. */
  estimated: boolean;
};
/** No transaction has shown up for an occurrence on a bank-fed account. `cents` is that account's share, signed. */
export type MissingPayment = { occurrence: ComputedOccurrence; account: ForecastAccount; cents: Cents };
export type Attention = {
  needsBalance: ForecastAccount[];
  stale: StaleBalance[];
  low: LowBalance[];
  dueManual: DueBill[];
  noPayment: MissingPayment[];
  didItClear: ClearQuestion[];
  orphanEdits: OrphanEdit[];
};
export type UpcomingItem = { occurrence: ComputedOccurrence; shares: CashShare[] };

const signed = (occurrence: ComputedOccurrence, cents: Cents) => (occurrence.kind === "INCOME" ? cents : -cents);
const isOpen = isOpenOccurrence;
const charted = (forecast: Forecast) => forecast.accounts.filter((a): a is AccountSeries => a.kind === "forecast");
const accountsById = (input: ForecastInput) => new Map(input.accounts.map((a) => [a.id, a]));

/** The shares of an occurrence that land in cash (depository) accounts, signed. */
export function cashShares(occurrence: ComputedOccurrence, byId: ReadonlyMap<string, ForecastAccount>): CashShare[] {
  return occurrence.shares.flatMap((share) => {
    const account = byId.get(share.accountId);
    if (!account || !isCashAccount(account) || share.cents === 0n) return [];
    return [{ account, cents: signed(occurrence, share.cents) }];
  });
}

function lowBalance(series: AccountSeries): LowBalance[] {
  const belowCushion = series.days.filter((d) => d.belowCushion);
  const belowZero = series.days.filter((d) => d.belowZero);
  if (belowCushion.length === 0 && belowZero.length === 0) return [];
  return [
    {
      account: series.account,
      lowest: series.lowest,
      firstBelowCushion: belowCushion[0]?.date ?? null,
      firstBelowZero: belowZero[0]?.date ?? null,
      daysBelowCushion: belowCushion.length,
      daysBelowZero: belowZero.length,
    },
  ];
}

const byDateAndName = (a: { occurrence: ComputedOccurrence; account?: ForecastAccount }, b: { occurrence: ComputedOccurrence; account?: ForecastAccount }) =>
  a.occurrence.date.localeCompare(b.occurrence.date) ||
  (a.account && b.account ? a.account.name.localeCompare(b.account.name) : 0) ||
  a.occurrence.ruleName.localeCompare(b.occurrence.ruleName);

/**
 * Hand-entered and balance-only accounts: open occurrences dated on or before
 * the account's balance (within 45 days), did the balance include them? A
 * bank-fed account is never asked; its transactions answer.
 */
function clearQuestions(series: AccountSeries, occurrences: readonly ComputedOccurrence[]): ClearQuestion[] {
  if (series.account.bankFed) return [];
  const from = addDays(series.snapshot.date, -CLEAR_LOOKBACK_DAYS);
  return occurrences.flatMap((occurrence) => {
    if (!isOpen(occurrence) || occurrence.date < from || occurrence.date > series.snapshot.date) return [];
    const share = occurrence.shares.find((s) => s.accountId === series.account.id && s.cents !== 0n);
    if (!share) return [];
    return [{ occurrence, account: series.account, snapshotDate: series.snapshot.date, cents: signed(occurrence, share.cents) }];
  });
}

/** Bank-fed accounts: open occurrences more than the grace days old (within 45 days of the balance) that no transaction has paid. */
function missingPayments(series: AccountSeries, occurrences: readonly ComputedOccurrence[], today: IsoDate): MissingPayment[] {
  if (!series.account.bankFed) return [];
  const from = addDays(series.snapshot.date, -CLEAR_LOOKBACK_DAYS);
  const until = addDays(today, -NO_PAYMENT_GRACE_DAYS);
  return occurrences.flatMap((occurrence) => {
    if (!isOpen(occurrence) || occurrence.date < from || occurrence.date > until) return [];
    const share = occurrence.shares.find((s) => s.accountId === series.account.id && s.cents !== 0n);
    return share ? [{ occurrence, account: series.account, cents: signed(occurrence, share.cents) }] : [];
  });
}

/**
 * What Home calls out. Each occurrence appears at most once: one a posted
 * transaction is proposed for is left to that "Is this it?" question; a
 * manual bill is listed as due (or overdue) until it is paid; otherwise a
 * bank-fed account says when nothing has shown up, and any other account
 * asks "Did it clear?".
 */
export function needsAttention(forecast: Forecast, input: ForecastInput): Attention {
  const byId = accountsById(input);
  const autopay = new Set(input.rules.filter((r) => r.autopay).map((r) => r.id));
  const varies = new Set(input.rules.filter((r) => r.typical).map((r) => r.id));
  const claimed = input.claimed ?? new Set<string>();
  const asked = (o: ComputedOccurrence) => o.shares.some((s) => claimed.has(claimKey(o.ruleId, o.scheduledOn, s.accountId)));
  const manual = (o: ComputedOccurrence) => o.kind === "BILL" && !autopay.has(o.ruleId);
  const open = forecast.occurrences.filter((o) => isOpen(o) && !asked(o));
  const dueFrom = addDays(forecast.today, -CLEAR_LOOKBACK_DAYS);
  const dueEnd = addDays(forecast.today, DUE_DAYS - 1);
  const others = open.filter((o) => !manual(o));
  return {
    needsBalance: forecast.accounts.filter((a) => a.kind === "needs_balance").map((a) => a.account),
    stale: charted(forecast).flatMap((series) => {
      const days = daysBetween(series.snapshot.date, forecast.today);
      return days > STALE_AFTER_DAYS ? [{ account: series.account, date: series.snapshot.date, days }] : [];
    }),
    low: charted(forecast).flatMap(lowBalance),
    dueManual: open
      .flatMap((o): DueBill[] => {
        if (!manual(o) || o.date < dueFrom || o.date > dueEnd) return [];
        const shares = cashShares(o, byId);
        if (shares.length === 0) return [];
        const cents = shares.reduce((total, s) => total - s.cents, 0n);
        const estimated = o.estimate && varies.has(o.ruleId) && o.statementDate === undefined;
        return [{ occurrence: o, cents, accounts: shares.map((s) => s.account), overdue: o.date < forecast.today, estimated }];
      })
      .sort(byDateAndName),
    noPayment: charted(forecast)
      .flatMap((series) => missingPayments(series, others, forecast.today))
      .sort(byDateAndName),
    didItClear: charted(forecast)
      .flatMap((series) => clearQuestions(series, others))
      .sort(byDateAndName),
    orphanEdits: orphanEdits(input.rules, input.overrides),
  };
}

export function attentionCount(attention: Attention): number {
  return (
    attention.needsBalance.length +
    attention.stale.length +
    attention.low.length +
    attention.dueManual.length +
    attention.noPayment.length +
    attention.didItClear.length +
    attention.orphanEdits.length
  );
}

/** Today and the next `days - 1` days: every occurrence that moves cash, except Skipped ones. */
export function upcoming(forecast: Forecast, input: ForecastInput, days: number = UPCOMING_DAYS): UpcomingItem[] {
  const byId = accountsById(input);
  const end = addDays(forecast.today, days - 1);
  return forecast.occurrences.flatMap((occurrence) => {
    if (occurrence.status === "SKIPPED" || occurrence.date < forecast.today || occurrence.date > end) return [];
    const shares = cashShares(occurrence, byId);
    return shares.length > 0 ? [{ occurrence, shares }] : [];
  });
}
