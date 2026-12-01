import { ruleOccurrences } from "@/features/rules/recurrence";
import type { StoredVersion } from "@/features/rules/versions";
import { addDays, type IsoDate } from "@/lib/calendar-date";
import type { Cents } from "@/lib/cents";
import type { PastDay } from "./past";

/**
 * Savings interest, the way the bank describes it: a daily rate of the annual
 * interest rate ÷ 365 (even in leap years) applied each day to the closing
 * balance plus the interest accrued so far, credited on the rule's dates.
 * Accrual is kept in micro-cents so a period's days round once, at the credit.
 *
 * A credit on date D covers the days from the rule's previous date P (included)
 * up to D (excluded): P's closing balance already holds P's credit, so interest
 * compounds from one credit to the next. Pure.
 */

export const MICRO = 1_000_000n;
const RATE_SCALE = 10_000n;
const PERCENT = /^(\d{1,2})(?:\.(\d{1,4}))?$/;
/** Longer than the longest gap a schedule can have (24 months). */
const LOOK_BACK_DAYS = 800;

/** "3.15" → 31500 (ten-thousandths of a percent). */
export function scaledRate(percent: string): bigint {
  const match = PERCENT.exec(percent.trim());
  if (!match) throw new RangeError(`Not a rate: ${percent}`);
  return BigInt(match[1]) * RATE_SCALE + BigInt((match[2] ?? "").padEnd(4, "0"));
}

/** One day's interest added to `accrued` (micro-cents). A negative balance earns nothing; fractions of a micro-cent are dropped. */
export function accrueDay(accrued: bigint, closing: Cents, scaled: bigint): bigint {
  const base = (closing > 0n ? closing : 0n) * MICRO + accrued;
  return accrued + (base * scaled) / (100n * RATE_SCALE * 365n);
}

/** What has accrued, rounded half up to the cent. */
export function creditCents(accrued: bigint): Cents {
  return (accrued + MICRO / 2n) / MICRO;
}

/** The yearly yield of daily compounding at `ratePercent`, to two decimals. Display only, never stored. */
export function apyPercent(ratePercent: string): string {
  return ((Math.pow(1 + Number(ratePercent) / 100 / 365, 365) - 1) * 100).toFixed(2);
}

/** The rate of the version covering `date`; null when none covers it or it has no rate. */
export function rateOn(versions: readonly StoredVersion[], date: IsoDate): string | null {
  const version = versions.find((v) => v.effectiveFrom <= date && (v.effectiveTo === null || v.effectiveTo >= date));
  return version?.ratePercent ?? null;
}

/** The latest date the rule produced before `date`, or null when there is none. */
export function previousScheduled(versions: readonly StoredVersion[], date: IsoDate): IsoDate | null {
  return ruleOccurrences(versions, addDays(date, -LOOK_BACK_DAYS), addDays(date, -1)).at(-1)?.date ?? null;
}

/** What a daily rate (a fraction) compounds to over these closing balances, in cents. */
function simulate(closings: readonly Cents[], daily: number): number {
  let accrued = 0;
  for (const closing of closings) accrued += (Math.max(Number(closing), 0) + accrued) * daily;
  return accrued;
}

/**
 * The annual rate (percent) that, compounded daily over these closing balances,
 * gives `credit`. Fixed-point iteration from the simple ratio: the accrual is
 * almost linear in the rate, so a few rounds settle it. A display figure (float),
 * never money. Null with nothing to go on.
 */
export function inferRate(credit: Cents, closings: readonly Cents[]): number | null {
  const sum = closings.reduce((total, c) => total + (c > 0n ? Number(c) : 0), 0);
  if (closings.length === 0 || sum <= 0 || credit <= 0n) return null;
  let daily = Number(credit) / sum;
  for (let round = 0; round < 5; round++) daily *= Number(credit) / simulate(closings, daily);
  return daily * 365 * 100;
}

/** One matched credit of a Rate income: its due date and what arrived. */
export type InterestCredit = { scheduledOn: IsoDate; cents: Cents };

export type InterestRow = {
  scheduledOn: IsoDate;
  /** The period's first day (the previous due date) and last day (the day before this one). */
  from: IsoDate;
  to: IsoDate;
  cents: Cents;
  /** The average closing balance over the period; null without a known balance for every day. */
  average: Cents | null;
  /** The annual rate (percent) the credit works out to; null without enough history. */
  inferred: number | null;
  /** The rate in force on the due date. */
  stated: string | null;
};

/**
 * Each credit's period, average balance and inferred rate, newest first (at most
 * `limit`). A day's balance counts when it was saved or worked out from the
 * bank's transactions; one only carried from an earlier day does not.
 */
export function interestRows(
  versions: readonly StoredVersion[],
  credits: readonly InterestCredit[],
  days: readonly PastDay[],
  limit = 12,
): InterestRow[] {
  const byDate = new Map(days.map((d) => [d.date, d]));
  return [...credits]
    .sort((a, b) => b.scheduledOn.localeCompare(a.scheduledOn))
    .slice(0, limit)
    .flatMap((credit) => {
      const from = previousScheduled(versions, credit.scheduledOn);
      if (from === null) return [];
      const to = addDays(credit.scheduledOn, -1);
      let closings: Cents[] = [];
      for (let date = from; date <= to; date = addDays(date, 1)) {
        const day = byDate.get(date);
        if (!day || day.from === "carried") {
          closings = [];
          break;
        }
        closings.push(day.closing);
      }
      const known = closings.length > 0;
      return [
        {
          scheduledOn: credit.scheduledOn,
          from,
          to,
          cents: credit.cents,
          average: known ? closings.reduce((sum, c) => sum + c, 0n) / BigInt(closings.length) : null,
          inferred: known ? inferRate(credit.cents, closings) : null,
          stated: rateOn(versions, credit.scheduledOn),
        },
      ];
    });
}

/** How far (percentage points) the latest credit may stray from the stated rate before Home asks. */
export const RATE_GAP = 0.1;

/** True when this credit works out to a rate more than RATE_GAP away from the stated one. */
export function rateDiffers(row: InterestRow | undefined): boolean {
  return !!row && row.inferred !== null && row.stated !== null && Math.abs(row.inferred - Number(row.stated)) > RATE_GAP;
}
