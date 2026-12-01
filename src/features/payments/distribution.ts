import { addDays, type IsoDate } from "@/lib/calendar-date";
import type { Cents } from "@/lib/cents";
import { TYPICAL_NEEDS, TYPICAL_OF, type PaymentTotal } from "./layer";

/**
 * How a varying rule's payments spread out, for its own page: the totals the
 * estimate reads (paymentTotals), from the past year plus the last six the
 * estimate uses, with plain statistics and histogram bins. Exact: whole cents
 * throughout, rounded half up. Pure.
 */

export const DISTRIBUTION_DAYS = 365;

export type DistributionAmount = PaymentTotal & { /** One of the last six, which the estimate uses. */ recent: boolean };
export type AmountStats = {
  count: number;
  median: Cents;
  mean: Cents;
  low: Cents;
  high: Cents;
  /** How far a payment typically is from the average: the (population) standard deviation, to the nearest cent. */
  spread: Cents;
};
/** Payments from `from` up to (not including) `to`; with one amount only, from equals to and holds them all. */
export type AmountBin = { from: Cents; to: Cents; recent: number; older: number };
export type Distribution = {
  /** Oldest first. */
  amounts: DistributionAmount[];
  /** Null below the estimate's own minimum of three payments. */
  stats: AmountStats | null;
  bins: AmountBin[];
};

const ascending = (a: Cents, b: Cents) => (a < b ? -1 : a > b ? 1 : 0);
/** Half up, for non-negative numerators. */
const divide = (numerator: Cents, denominator: Cents) => (2n * numerator + denominator) / (2n * denominator);

/** The nearest whole number to the square root of a non-negative integer. */
function nearestRoot(value: Cents): Cents {
  if (value < 2n) return value;
  let root = BigInt(Math.floor(Math.sqrt(Number(value))));
  while (root * root > value) root -= 1n;
  while ((root + 1n) * (root + 1n) <= value) root += 1n;
  // (root + ½)² = root² + root + ¼, so round up once the remainder passes root.
  return value - root * root > root ? root + 1n : root;
}

export function amountStats(cents: readonly Cents[]): AmountStats {
  const sorted = [...cents].sort(ascending);
  const n = BigInt(sorted.length);
  const sum = sorted.reduce((total, c) => total + c, 0n);
  const squares = sorted.reduce((total, c) => total + c * c, 0n);
  const middle = sorted.length >> 1;
  return {
    count: sorted.length,
    median: sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle] + 1n) / 2n,
    mean: divide(sum, n),
    low: sorted[0],
    high: sorted[sorted.length - 1],
    // Variance = (n·Σx² − (Σx)²) / n², rounded to a whole cent² before the root.
    spread: nearestRoot(divide(n * squares - sum * sum, n * n)),
  };
}

const STEPS = [1n, 2n, 5n];
/** About this many bars: the width is the first round step at or above range / BARS. */
const BARS = 8n;

/** The smallest of $1, $2, $5, $10, $20, $50, … that is at least `raw` cents. */
function roundWidth(raw: Cents): Cents {
  for (let power = 100n; ; power *= 10n) {
    const step = STEPS.map((s) => s * power).find((width) => width >= raw);
    if (step) return step;
  }
}

/** Histogram bins of a round whole-dollar width, edges on its multiples, empty ones kept. */
export function amountBins(values: readonly { cents: Cents; recent: boolean }[]): AmountBin[] {
  if (values.length === 0) return [];
  const sorted = values.map((v) => v.cents).sort(ascending);
  const low = sorted[0];
  const high = sorted[sorted.length - 1];
  const count = (inside: (c: Cents) => boolean) => ({
    recent: values.filter((v) => v.recent && inside(v.cents)).length,
    older: values.filter((v) => !v.recent && inside(v.cents)).length,
  });
  if (low === high) return [{ from: low, to: high, ...count(() => true) }];
  const width = roundWidth((high - low + BARS - 1n) / BARS);
  const first = low / width;
  const last = high / width;
  const bins: AmountBin[] = [];
  for (let index = first; index <= last; index++) {
    const from = index * width;
    const to = from + width;
    bins.push({ from, to, ...count((c) => c >= from && c < to) });
  }
  return bins;
}

export function paymentDistribution(totals: readonly PaymentTotal[], today: IsoDate): Distribution {
  const since = addDays(today, -DISTRIBUTION_DAYS);
  const firstRecent = totals.length - TYPICAL_OF;
  const amounts = totals.flatMap((total, index) => {
    const recent = index >= firstRecent;
    return recent || total.date >= since ? [{ ...total, recent }] : [];
  });
  if (amounts.length < TYPICAL_NEEDS) return { amounts, stats: null, bins: [] };
  return { amounts, stats: amountStats(amounts.map((a) => a.cents)), bins: amountBins(amounts) };
}
