import { describe, expect, it } from "vitest";
import { amountBins, amountStats, paymentDistribution, DISTRIBUTION_DAYS } from "@/features/payments/distribution";
import { paymentTotals, TYPICAL_OF, type LayerPayment } from "@/features/payments/layer";
import { rule, version } from "./helpers/forecast-fixtures";

// Every figure is made up.
const total = (date: string, cents: bigint) => ({ date, cents });

describe("amountStats", () => {
  it("counts, and gives the middle, the average, the range and the typical spread", () => {
    expect(amountStats([5800n, 6600n, 6250n, 6400n])).toEqual({
      count: 4,
      median: 6325n,
      mean: 6263n, // 25050 / 4 = 6262.5, half up
      low: 5800n,
      high: 6600n,
      spread: 294n, // population standard deviation 294.48…, to the nearest cent
    });
  });

  it("takes the middle one of an odd count, and has no spread when every amount is the same", () => {
    expect(amountStats([3000n, 1000n, 2000n])).toMatchObject({ median: 2000n, mean: 2000n, spread: 816n });
    expect(amountStats([4500n, 4500n, 4500n])).toMatchObject({ median: 4500n, mean: 4500n, low: 4500n, high: 4500n, spread: 0n });
  });

  it("rounds the middle of an even count half up, like the estimate", () => {
    expect(amountStats([1001n, 1002n]).median).toBe(1002n);
  });
});

describe("amountBins", () => {
  const values = (...cents: bigint[]) => cents.map((c, i) => ({ cents: c, recent: i % 2 === 0 }));

  it("uses a round whole-dollar width with edges on its multiples, and keeps empty bins", () => {
    // $58 to $66: $8 / 8 = $1 a bin.
    const bins = amountBins(values(5800n, 6600n, 6250n, 6400n));
    expect(bins.map((b) => [b.from, b.to])).toEqual([
      [5800n, 5900n],
      [5900n, 6000n],
      [6000n, 6100n],
      [6100n, 6200n],
      [6200n, 6300n],
      [6300n, 6400n],
      [6400n, 6500n],
      [6500n, 6600n],
      [6600n, 6700n],
    ]);
    expect(bins.map((b) => b.recent + b.older)).toEqual([1, 0, 0, 0, 1, 0, 1, 0, 1]);
  });

  it("splits each bin between the estimate's payments and older ones", () => {
    const bins = amountBins([
      { cents: 4010n, recent: true },
      { cents: 4090n, recent: false },
      { cents: 9000n, recent: true },
    ]);
    // $49.90 / 8 is about $6.24: the next round width is $10.
    expect(bins[0]).toEqual({ from: 4000n, to: 5000n, recent: 1, older: 1 });
    expect(bins.at(-1)).toEqual({ from: 9000n, to: 10000n, recent: 1, older: 0 });
    expect(bins).toHaveLength(6);
  });

  it("scales the width across powers of ten", () => {
    const wide = amountBins(values(12000n, 210000n));
    expect(wide[1].to - wide[1].from).toBe(50000n); // $1,980 / 8 = $247.50 → $500
    expect(wide[0].from).toBe(0n);
    const narrow = amountBins(values(1000n, 1150n));
    expect(narrow[0].to - narrow[0].from).toBe(100n); // never under a dollar
    expect(narrow).toHaveLength(2);
  });

  it("gives one bin when every amount is the same, and none for no amounts", () => {
    expect(amountBins(values(4500n, 4500n, 4500n))).toEqual([{ from: 4500n, to: 4500n, recent: 2, older: 1 }]);
    expect(amountBins([])).toEqual([]);
  });
});

describe("paymentDistribution", () => {
  const today = "2026-12-01";

  it("shows the past year's totals plus the estimate's last six, marking those six", () => {
    const totals = [
      total("2025-06-01", 1000n), // too old, and not among the last six
      total("2025-11-15", 1100n), // too old, but among the last six
      total("2026-01-01", 1200n),
      total("2026-02-01", 1300n),
      total("2026-03-01", 1400n),
      total("2026-04-01", 1500n),
      total("2026-05-01", 1600n),
    ];
    expect(DISTRIBUTION_DAYS).toBe(365);
    const shown = paymentDistribution(totals, today);
    expect(shown.amounts.map((a) => [a.cents, a.recent])).toEqual([
      [1100n, true],
      [1200n, true],
      [1300n, true],
      [1400n, true],
      [1500n, true],
      [1600n, true],
    ]);
    expect(shown.amounts.filter((a) => a.recent)).toHaveLength(TYPICAL_OF);
  });

  it("keeps older payments within the year, unmarked", () => {
    const totals = Array.from({ length: 8 }, (_, i) => total(`2026-0${i + 1}-10`, BigInt(1000 + i * 100)));
    const shown = paymentDistribution(totals, today);
    expect(shown.amounts.map((a) => a.recent)).toEqual([false, false, true, true, true, true, true, true]);
    expect(shown.stats?.count).toBe(8);
    expect(shown.bins.reduce((n, b) => n + b.older, 0)).toBe(2);
  });

  it("gives amounts but no stats or bins below three payments, and nothing for none", () => {
    const two = paymentDistribution([total("2026-10-01", 5000n), total("2026-11-01", 5500n)], today);
    expect(two.amounts).toHaveLength(2);
    expect(two.stats).toBeNull();
    expect(two.bins).toEqual([]);
    expect(paymentDistribution([], today)).toEqual({ amounts: [], stats: null, bins: [] });
  });

  it("reads the same totals as the estimate: a split rule counts only payments that reach every account", () => {
    const split = rule({
      versions: [
        version({
          amount: "100",
          allocations: [
            { accountId: "a", mode: "FIXED", value: "60" },
            { accountId: "b", mode: "REMAINDER", value: null },
          ],
        }),
      ],
    });
    const pay = (scheduledOn: string, accountId: string, cents: bigint): LayerPayment => ({ ruleId: "r1", scheduledOn, accountId, date: scheduledOn, cents });
    const payments = [
      pay("2026-11-01", "a", 6000n),
      pay("2026-11-01", "b", 4200n),
      pay("2026-12-01", "a", 6000n), // the other half has not arrived
    ];
    const shown = paymentDistribution(paymentTotals(split, payments), today);
    expect(shown.amounts.map((a) => a.cents)).toEqual([10200n]);
  });
});
