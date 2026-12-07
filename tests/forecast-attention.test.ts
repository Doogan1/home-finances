import { describe, expect, it } from "vitest";
import { attentionCount, needsAttention, upcoming } from "@/features/forecast/attention";
import { buildForecast, type ForecastInput } from "@/features/forecast/engine";
import type { ForecastRule } from "@/features/forecast/occurrences";
import { ACCOUNTS, MORTGAGE, PAYCHECK, STREAMING, TODAY, account, edit, forecastInput, rule, snapshot, version } from "./helpers/forecast-fixtures";

const attentionFor = (input: ForecastInput) => needsAttention(buildForecast(input), input);
const upcomingFor = (input: ForecastInput) => upcoming(buildForecast(input), input);

describe("needsAttention", () => {
  it("lists accounts with no balance", () => {
    const attention = attentionFor(forecastInput({ snapshots: new Map([["spend", snapshot("spend", TODAY, "2000")]]) }));
    expect(attention.needsBalance).toEqual([ACCOUNTS[1]]);
  });

  it("lists balances more than 7 days old", () => {
    const old = attentionFor(
      forecastInput({ snapshots: new Map([["spend", snapshot("spend", TODAY, "2000")], ["savings", snapshot("savings", "2026-11-06", "500")]]) }),
    );
    expect(old.stale).toEqual([{ account: ACCOUNTS[1], date: "2026-11-06", days: 8 }]);

    const recent = attentionFor(
      forecastInput({ snapshots: new Map([["spend", snapshot("spend", TODAY, "2000")], ["savings", snapshot("savings", "2026-11-07", "500")]]) }),
    );
    expect(recent.stale).toEqual([]);
  });

  it("lists accounts that go below their cushion or below zero, with the lowest point", () => {
    expect(attentionFor(forecastInput()).low).toEqual([]);

    const attention = attentionFor(
      forecastInput({
        overrides: [
          edit({ ruleId: "pay", scheduledOn: "2026-11-27", status: "SKIPPED" }),
          edit({ ruleId: "mort", scheduledOn: "2026-12-01", confirmedAmount: "3000" }),
        ],
      }),
    );
    expect(attention.low).toHaveLength(1);
    expect(attention.low[0]).toMatchObject({
      account: ACCOUNTS[0],
      lowest: { date: "2026-12-01", cents: -30000n },
      firstBelowCushion: "2026-12-01",
      firstBelowZero: "2026-12-01",
      daysBelowZero: 3,
    });
  });

  const once = (id: string, date: string, patch: Partial<ForecastRule> = {}) =>
    rule({
      id,
      name: `Bill ${date}`,
      versions: [version({ id: `${id}v`, effectiveFrom: "2026-09-01", amount: "10", recurrence: "ONCE", anchorDate: date, dayOfMonth: null })],
      ...patch,
    });
  const bankFed = [account("spend", { name: "Ally Spend", cushion: "1500", bankFed: true }), ...ACCOUNTS.slice(1)];

  it("lists manual bills due in the next 14 days that move cash and are still open, and overdue ones", () => {
    // Nov 27 is the last day of the 14; the Dec 1 mortgage is past them, and the Nov 15 streaming bill is on a card.
    const water = once("water", "2026-11-27");
    const late = once("late", "2026-11-28");
    const overdue = once("over", "2026-11-03");
    const attention = attentionFor(forecastInput({ rules: [PAYCHECK, MORTGAGE, STREAMING, water, late, overdue] }));
    expect(attention.dueManual.map((d) => [d.occurrence.ruleName, d.occurrence.date, d.overdue, d.cents])).toEqual([
      ["Bill 2026-11-03", "2026-11-03", true, 1000n],
      ["Bill 2026-11-27", "2026-11-27", false, 1000n],
    ]);
    // An overdue manual bill is not also asked about as "Did it clear?".
    expect(attention.didItClear.map((q) => q.occurrence.ruleName)).not.toContain("Bill 2026-11-03");

    const settled = attentionFor(
      forecastInput({
        rules: [water, overdue],
        overrides: [edit({ ruleId: "water", scheduledOn: "2026-11-27", status: "PAID" }), edit({ ruleId: "over", scheduledOn: "2026-11-03", status: "SKIPPED" })],
      }),
    );
    expect(settled.dueManual).toEqual([]);
  });

  it("marks a due bill as an estimate only when its amount follows its payments", () => {
    const water = once("water", "2026-11-20");
    const varying = { ...once("gas", "2026-11-21"), typical: { amount: "12", from: TODAY } };
    const attention = attentionFor(forecastInput({ rules: [water, varying] }));
    expect(attention.dueManual.map((d) => [d.occurrence.ruleName, d.estimated, d.cents])).toEqual([
      ["Bill 2026-11-20", false, 1000n],
      ["Bill 2026-11-21", true, 1200n],
    ]);
  });

  it("never lists autopay bills or income as due", () => {
    const attention = attentionFor(forecastInput({ rules: [PAYCHECK, once("water", "2026-11-20", { autopay: true })] }));
    expect(attention.dueManual).toEqual([]);
  });

  it("leaves a manual bill to its 'Is this it?' question while one is waiting", () => {
    const attention = attentionFor(forecastInput({ rules: [once("water", "2026-11-12")], claimed: new Set(["water|2026-11-12|spend"]) }));
    expect(attention.dueManual).toEqual([]);
  });

  it("says no payment was found on a bank-fed account 3 days after an autopay bill or income was due", () => {
    const rules = [PAYCHECK, once("a", "2026-11-11", { autopay: true }), once("b", "2026-11-12", { autopay: true }), once("m", "2026-11-11")];
    const attention = attentionFor(forecastInput({ accounts: bankFed, rules }));
    // Nov 12 and the Nov 13 paycheck are within the 3 days; the manual bill is listed as overdue instead.
    expect(attention.noPayment.map((q) => [q.occurrence.ruleName, q.occurrence.date, q.account.name, q.cents])).toEqual([
      ["Paycheck", "2026-11-06", "Ally Spend", 70000n],
      ["Bill 2026-11-11", "2026-11-11", "Ally Spend", -1000n],
    ]);
    expect(attention.dueManual.map((d) => d.occurrence.ruleName)).toEqual(["Bill 2026-11-11"]);
    // Bank-fed accounts are never asked "Did it clear?"; Ally Savings (not bank-fed) still is.
    expect(attention.didItClear.map((q) => [q.occurrence.date, q.account.name])).toEqual([["2026-11-06", "Ally Savings"]]);
  });

  it("does not say no payment was found while a transaction waits on an 'Is this it?' answer", () => {
    const attention = attentionFor(forecastInput({ accounts: bankFed, claimed: new Set(["pay|2026-11-06|spend"]) }));
    expect(attention.noPayment).toEqual([]);
    // Answering the question settles the whole paycheck, so Ally Savings is not asked about it either.
    expect(attention.didItClear).toEqual([]);
  });

  it("asks 'Did it clear?' per account, for open occurrences on or up to 45 days before its balance date", () => {
    // Ally Spend's balance is from Nov 14, so Sep 30 is the earliest date asked about; Sep 29 is too old.
    const attention = attentionFor(
      forecastInput({ rules: [PAYCHECK, MORTGAGE, STREAMING, once("a", "2026-09-29", { autopay: true }), once("b", "2026-09-30", { autopay: true })] }),
    );
    expect(attention.didItClear.map((q) => [q.occurrence.date, q.account.name, q.cents])).toEqual([
      ["2026-09-30", "Ally Spend", -1000n],
      ["2026-11-06", "Ally Savings", 30000n],
      ["2026-11-06", "Ally Spend", 70000n],
      ["2026-11-13", "Ally Spend", 70000n],
    ]);
    expect(attention.didItClear[1].snapshotDate).toBe("2026-11-10");

    const answered = attentionFor(
      forecastInput({
        overrides: [
          edit({ ruleId: "pay", scheduledOn: "2026-11-06", status: "SKIPPED" }),
          edit({ ruleId: "pay", scheduledOn: "2026-11-13", status: "PAID" }),
        ],
      }),
    );
    expect(answered.didItClear).toEqual([]);
  });

  it("lists per-date edits whose date the rule no longer produces", () => {
    const attention = attentionFor(forecastInput({ overrides: [edit({ ruleId: "mort", scheduledOn: "2026-11-15" })] }));
    expect(attention.orphanEdits).toEqual([{ ruleId: "mort", ruleName: "Mortgage", scheduledOn: "2026-11-15" }]);
  });

  it("counts every item", () => {
    // Three "Did it clear?" questions and one manual bill due.
    expect(attentionCount(attentionFor(forecastInput({ rules: [PAYCHECK, MORTGAGE, once("w", "2026-11-20")] })))).toBe(4);
  });
});

describe("upcoming", () => {
  it("lists the next 7 days' occurrences that move cash, with each account's share", () => {
    const items = upcomingFor(forecastInput());
    expect(items.map((i) => [i.occurrence.ruleName, i.occurrence.date, i.shares.map((s) => [s.account.name, s.cents])])).toEqual([
      [
        "Paycheck",
        "2026-11-20",
        [
          ["Ally Spend", 70000n],
          ["Ally Savings", 30000n],
        ],
      ],
    ]);
  });

  it("does not treat a share landing in a loan account as cash", () => {
    const loan = account("loan", { type: "loan", subtype: "mortgage" });
    const toLoan = rule({
      id: "loanpay",
      name: "Loan payment",
      versions: [version({ id: "lv", anchorDate: "2026-11-15", dayOfMonth: 15, allocations: [{ accountId: "loan", mode: "REMAINDER", value: null }] })],
    });
    const input = forecastInput({ accounts: [...ACCOUNTS, loan], rules: [toLoan] });
    expect(upcomingFor(input)).toEqual([]);
    expect(attentionFor(input).dueManual).toEqual([]);
  });

  it("includes cash accounts left out of the forecast, and leaves out Skipped occurrences", () => {
    const accounts = [ACCOUNTS[0], { ...ACCOUNTS[1], includeInForecast: false }, ACCOUNTS[2]];
    expect(upcomingFor(forecastInput({ accounts }))[0].shares.map((s) => s.account.name)).toEqual(["Ally Spend", "Ally Savings"]);

    expect(upcomingFor(forecastInput({ overrides: [edit({ ruleId: "pay", scheduledOn: "2026-11-20", status: "SKIPPED" })] }))).toEqual([]);
  });
});
