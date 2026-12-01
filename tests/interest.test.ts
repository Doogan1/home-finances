import { describe, expect, it } from "vitest";
import {
  MICRO,
  accrueDay,
  apyPercent,
  creditCents,
  inferRate,
  interestRows,
  previousScheduled,
  rateDiffers,
  rateOn,
  scaledRate,
  type InterestRow,
} from "@/features/forecast/interest";
import type { PastDay } from "@/features/forecast/past";
import { addDays } from "@/lib/calendar-date";
import { version } from "./helpers/forecast-fixtures";

// Every figure here is made up.

/** Accrue a run of closings the engine's way, in micro-cents. */
const accrueAll = (closings: readonly bigint[], percent: string) => closings.reduce((a, c) => accrueDay(a, c, scaledRate(percent)), 0n);

describe("interest arithmetic", () => {
  it("scales a percentage to ten-thousandths", () => {
    expect(scaledRate("2.5")).toBe(25000n);
    expect(scaledRate("4.1234")).toBe(41234n);
    expect(() => scaledRate("4.12345")).toThrow(RangeError);
  });

  it("accrues rate ÷ 365 a day on the balance plus what has accrued", () => {
    // $10,000.00 at 3.65% for one day is exactly $1.00.
    expect(accrueDay(0n, 1_000_000n, scaledRate("3.65"))).toBe(100n * MICRO);
    // The second day also earns on the first day's dollar: 1,000,100 cents × 0.0001 = 100.01 cents.
    expect(accrueDay(100n * MICRO, 1_000_000n, scaledRate("3.65"))).toBe(200_010_000n);
  });

  it("earns nothing on a negative balance", () => {
    expect(accrueDay(0n, -50_000n, scaledRate("3.65"))).toBe(0n);
  });

  it("rounds a credit half up to the cent", () => {
    expect(creditCents(1_499_999n)).toBe(1n);
    expect(creditCents(1_500_000n)).toBe(2n);
  });

  it("works out the APY from the rate", () => {
    expect(apyPercent("3.65")).toBe("3.72");
    expect(apyPercent("2")).toBe("2.02");
  });

  it("finds the rate in force on a day, and the scheduled date before a day", () => {
    const versions = [
      version({ id: "a", effectiveFrom: "2026-01-01", effectiveTo: "2026-05-31", anchorDate: "2026-01-05", dayOfMonth: 5, ratePercent: "2" }),
      version({ id: "b", effectiveFrom: "2026-06-01", effectiveTo: null, anchorDate: "2026-06-05", dayOfMonth: 5, ratePercent: "2.5" }),
    ];
    expect(rateOn(versions, "2026-05-31")).toBe("2");
    expect(rateOn(versions, "2026-06-01")).toBe("2.5");
    expect(rateOn(versions, "2025-12-31")).toBeNull();
    expect(previousScheduled(versions, "2026-06-05")).toBe("2026-05-05");
    expect(previousScheduled(versions, "2026-06-06")).toBe("2026-06-05");
    expect(previousScheduled(versions, "2026-01-05")).toBeNull();
  });

  it("infers the rate that produced a credit (round trip)", () => {
    const closings = Array.from({ length: 30 }, (_, i) => 800_000n + BigInt(i) * 1_000n);
    const credit = creditCents(accrueAll(closings, "4.2"));
    expect(inferRate(credit, closings)).toBeCloseTo(4.2, 2);
  });

  it("infers nothing from no days, no balance or no credit", () => {
    expect(inferRate(500n, [])).toBeNull();
    expect(inferRate(500n, [0n, -10n])).toBeNull();
    expect(inferRate(0n, [100n])).toBeNull();
  });
});

describe("interestRows", () => {
  const versions = [
    version({
      id: "v",
      effectiveFrom: "2026-01-03",
      anchorDate: "2026-01-03",
      dayOfMonth: 3,
      ratePercent: "3.65",
      allocations: [{ accountId: "savings", mode: "REMAINDER", value: null }],
    }),
  ];
  const day = (date: string, closing: bigint, from: PastDay["from"] = "worked"): PastDay => ({ date, closing, from, transactions: [] });
  // Oct 3 .. Nov 2: the 31 days the Nov 3 credit covers, all at $10,000.
  const period = Array.from({ length: 31 }, (_, i) => day(addDays("2026-10-03", i), 1_000_000n));
  const earned = creditCents(accrueAll(Array<bigint>(31).fill(1_000_000n), "3.65"));

  it("works out each credit's period, average and rate", () => {
    const [row] = interestRows(versions, [{ scheduledOn: "2026-11-03", cents: earned }], period);
    expect(row).toMatchObject({ scheduledOn: "2026-11-03", from: "2026-10-03", to: "2026-11-02", cents: earned, average: 1_000_000n, stated: "3.65" });
    expect(row.inferred).toBeCloseTo(3.65, 2);
  });

  it("gives no rate when a day is missing or only carried", () => {
    expect(interestRows(versions, [{ scheduledOn: "2026-11-03", cents: earned }], period.slice(1))[0]).toMatchObject({ inferred: null, average: null });
    const carried = period.map((d, i) => (i === 5 ? { ...d, from: "carried" as const } : d));
    expect(interestRows(versions, [{ scheduledOn: "2026-11-03", cents: earned }], carried)[0]).toMatchObject({ inferred: null, average: null });
  });

  it("lists the newest first, at most the limit, and skips a credit with no earlier date", () => {
    const credits = [
      { scheduledOn: "2026-01-03", cents: 1n },
      { scheduledOn: "2026-10-03", cents: 2n },
      { scheduledOn: "2026-11-03", cents: 3n },
    ];
    expect(interestRows(versions, credits, period).map((r) => r.scheduledOn)).toEqual(["2026-11-03", "2026-10-03"]);
    expect(interestRows(versions, credits, period, 1)).toHaveLength(1);
  });

  it("flags the latest credit only when it is more than 0.10 points off", () => {
    const row = (inferred: number | null): InterestRow => ({
      scheduledOn: "2026-11-03",
      from: "2026-10-03",
      to: "2026-11-02",
      cents: 1n,
      average: 1n,
      inferred,
      stated: "3.65",
    });
    expect(rateDiffers(row(3.5))).toBe(true);
    expect(rateDiffers(row(3.8))).toBe(true);
    expect(rateDiffers(row(3.6))).toBe(false);
    expect(rateDiffers(row(null))).toBe(false);
    expect(rateDiffers(undefined)).toBe(false);
  });
});
