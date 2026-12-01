import { describe, expect, it } from "vitest";
import { buildForecast, type Forecast, type ForecastInput } from "@/features/forecast/engine";
import { accrueDay, creditCents, scaledRate } from "@/features/forecast/interest";
import type { ForecastRule } from "@/features/forecast/occurrences";
import { TODAY, account, edit, forecastInput, rule, snapshot, version } from "./helpers/forecast-fixtures";

// Made-up: 3.65% (a round $1 a day on $10,000), credited on the 3rd, into "savings".
const intoSavings = [{ accountId: "savings", mode: "REMAINDER" as const, value: null }];
const INTEREST = rule({
  id: "int",
  name: "Savings interest",
  kind: "INCOME",
  rate: true,
  versions: [
    version({ id: "iv", amount: "25", effectiveFrom: "2026-01-03", anchorDate: "2026-01-03", dayOfMonth: 3, ratePercent: "3.65", allocations: intoSavings }),
  ],
});
const accounts = [account("savings", { subtype: "savings" })];
const input = (patch: Partial<ForecastInput> = {}) =>
  forecastInput({ accounts, rules: [INTEREST], snapshots: new Map([["savings", snapshot("savings", TODAY, "10000")]]), ...patch });
const credit = (f: Forecast, scheduledOn: string) => f.occurrences.find((o) => o.ruleId === "int" && o.scheduledOn === scheduledOn);
/** Days of interest on a flat balance, compounding, rounded once. */
const flat = (days: number, cents: bigint, percent = "3.65") => {
  let accrued = 0n;
  for (let i = 0; i < days; i++) accrued = accrueDay(accrued, cents, scaledRate(percent));
  return creditCents(accrued);
};

describe("Rate income in the forecast", () => {
  it("credits a flat balance's interest, counting from the last date at the starting balance", () => {
    const f = buildForecast(input());
    // Nov 3 → Dec 3 is 30 days, every one at $10,000 (Nov 3..13 before the forecast starts).
    const dec = credit(f, "2026-12-03");
    expect(dec?.amount).toBe(flat(30, 1_000_000n));
    expect(dec).toMatchObject({ estimate: true, ratePercent: "3.65", shares: [{ accountId: "savings", cents: flat(30, 1_000_000n) }] });
  });

  it("compounds: the next month earns on the credited balance", () => {
    const f = buildForecast(input());
    const dec = credit(f, "2026-12-03")!.amount;
    // Dec 3's closing includes Dec 3's credit; Dec 3 → Jan 3 is 31 days.
    expect(credit(f, "2027-01-03")?.amount).toBe(flat(31, 1_000_000n + dec));
  });

  it("uses the projected balance, including other income", () => {
    const deposit = rule({
      id: "dep",
      name: "Deposit",
      kind: "INCOME",
      versions: [
        version({ id: "dv", amount: "10000", recurrence: "ONCE", effectiveFrom: "2026-11-23", anchorDate: "2026-11-23", dayOfMonth: null, allocations: intoSavings }),
      ],
    });
    const f = buildForecast(input({ rules: [INTEREST, deposit] }));
    // Nov 3..22 (20 days) at $10,000, then Nov 23..Dec 2 (10 days) at $20,000, compounding throughout.
    let accrued = 0n;
    for (let i = 0; i < 20; i++) accrued = accrueDay(accrued, 1_000_000n, scaledRate("3.65"));
    for (let i = 0; i < 10; i++) accrued = accrueDay(accrued, 2_000_000n, scaledRate("3.65"));
    expect(credit(f, "2026-12-03")?.amount).toBe(creditCents(accrued));
  });

  it("lets a confirmed amount win, and starts the count again after it", () => {
    const f = buildForecast(input({ overrides: [edit({ ruleId: "int", scheduledOn: "2026-12-03", status: "CONFIRMED", confirmedAmount: "30" })] }));
    expect(credit(f, "2026-12-03")).toMatchObject({ amount: 3000n, estimate: false });
    expect(credit(f, "2026-12-03")?.ratePercent).toBeUndefined();
    expect(credit(f, "2027-01-03")?.amount).toBe(flat(31, 1_003_000n));
  });

  it("carries a skipped credit's interest into the next one", () => {
    const f = buildForecast(input({ overrides: [edit({ ruleId: "int", scheduledOn: "2026-12-03", status: "SKIPPED" })] }));
    expect(credit(f, "2027-01-03")?.amount).toBe(flat(61, 1_000_000n));
  });

  it("uses the rate of the version in force each day", () => {
    const changed: ForecastRule = {
      ...INTEREST,
      versions: [
        { ...INTEREST.versions[0], effectiveTo: "2026-11-30" },
        version({ id: "iv2", amount: "25", effectiveFrom: "2026-12-01", anchorDate: "2026-12-03", dayOfMonth: 3, ratePercent: "7.3", allocations: intoSavings }),
      ],
    };
    const f = buildForecast(input({ rules: [changed] }));
    let accrued = 0n;
    for (let i = 0; i < 28; i++) accrued = accrueDay(accrued, 1_000_000n, scaledRate("3.65"));
    for (let i = 0; i < 2; i++) accrued = accrueDay(accrued, 1_000_000n, scaledRate("7.3"));
    expect(credit(f, "2026-12-03")).toMatchObject({ amount: creditCents(accrued), ratePercent: "7.3" });
  });

  it("keeps the typical amount when the account has no balance", () => {
    const f = buildForecast(input({ snapshots: new Map() }));
    expect(credit(f, "2026-12-03")).toMatchObject({ amount: 2500n, estimate: true });
    expect(credit(f, "2026-12-03")?.ratePercent).toBeUndefined();
  });

  it("puts the same worked-out credit in the day's items and balance", () => {
    const f = buildForecast(input());
    const series = f.accounts[0];
    if (series.kind !== "forecast") throw new Error("no series");
    const day = series.days.find((d) => d.date === "2026-12-03");
    const amount = credit(f, "2026-12-03")!.amount;
    expect(day?.items.map((i) => i.cents)).toEqual([amount]);
    expect(day?.items[0].occurrence).toBe(credit(f, "2026-12-03"));
    expect(day?.closing).toBe(1_000_000n + amount);
  });

  it("leaves a rule that is not Rate alone", () => {
    const fixed = { ...INTEREST, rate: undefined };
    const f = buildForecast(input({ rules: [fixed] }));
    expect(credit(f, "2026-12-03")).toMatchObject({ amount: 2500n });
  });
});
