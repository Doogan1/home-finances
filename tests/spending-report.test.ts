import { describe, expect, it } from "vitest";
import { buildReport, type SpendRow } from "@/features/spending/report";
import type { SpendingQuery } from "@/features/spending/period";

// A made-up household: two cards and a checking account, November and October.
const CARD_A = "card-a";
const CARD_B = "card-b";
const CHECKING = "checking";
let n = 0;
const row = (accountId: string, date: string, dollars: string, detailed: string | null, over: Partial<SpendRow> = {}): SpendRow => ({
  id: `t${++n}`,
  accountId,
  date,
  amount: BigInt(Math.round(Number(dollars) * 100)),
  pending: false,
  categoryOverride: null,
  categoryPrimary: null,
  categoryDetailed: detailed,
  merchantName: `Payee ${n}`,
  description: `PAYEE ${n}`,
  ...over,
});

const rows: SpendRow[] = [
  row(CARD_A, "2026-11-03", "100.00", "FOOD_AND_DRINK_GROCERIES"),
  row(CARD_B, "2026-11-05", "60.00", "FOOD_AND_DRINK_GROCERIES"),
  row(CARD_A, "2026-11-07", "-15.00", "FOOD_AND_DRINK_GROCERIES"), // a return
  row(CARD_B, "2026-11-09", "40.00", "FOOD_AND_DRINK_RESTAURANT", { pending: true }),
  row(CARD_A, "2026-11-12", "200.00", "GENERAL_MERCHANDISE_SUPERSTORES"),
  row(CHECKING, "2026-11-14", "300.00", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"), // paying card A
  row(CARD_A, "2026-11-14", "-300.00", "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT"), // card A receiving it
  row(CHECKING, "2026-11-15", "500.00", "TRANSFER_OUT_SAVINGS"),
  row(CHECKING, "2026-11-15", "-2000.00", "INCOME_SALARY"),
  row(CHECKING, "2026-11-20", "1200.00", "LOAN_PAYMENTS_MORTGAGE_PAYMENT"),
  row(CARD_B, "2026-11-21", "9.99", null), // not categorized yet
  row(CARD_A, "2026-10-04", "80.00", "FOOD_AND_DRINK_GROCERIES"),
  row(CARD_A, "2026-10-25", "70.00", "FOOD_AND_DRINK_GROCERIES"),
  row(CARD_B, "2026-09-10", "50.00", "FOOD_AND_DRINK_RESTAURANT"),
];

const query = (over: Partial<SpendingQuery> = {}): SpendingQuery => ({ month: "2026-11", accountId: null, category: null, detail: null, ...over });
const AFTER = "2026-12-01"; // November is finished
const cents = (dollars: string) => BigInt(Math.round(Number(dollars) * 100));

describe("buildReport", () => {
  it("adds up the month's spending, less refunds, leaving out card payments, transfers and income", () => {
    const report = buildReport(rows, new Map(), query(), AFTER);
    // 100 + 60 - 15 + 40 + 200 + 1200 + 9.99
    expect(report.total).toBe(cents("1594.99"));
    expect(report.refunds).toBe(cents("15.00"));
    expect(report.previousTotal).toBe(cents("150.00"));
    expect(report.sameDays).toBe(false);
    expect(report.pendingCount).toBe(1);
    expect(report.uncategorizedCount).toBe(1);
    expect(report.countedCount).toBe(7);
  });

  it("ranks groups, splits each by account and keeps last month's figure", () => {
    const { groups } = buildReport(rows, new Map(), query(), AFTER);
    expect(groups.map((g) => [g.label, g.total])).toEqual([
      ["Loan payments", cents("1200.00")],
      ["Shopping", cents("200.00")],
      ["Food and drink", cents("185.00")],
      ["Uncategorized", cents("9.99")],
    ]);
    const food = groups.find((g) => g.key === "FOOD_AND_DRINK");
    expect(food?.previous).toBe(cents("150.00"));
    expect(food?.byAccount).toEqual([
      { accountId: CARD_B, total: cents("100.00") },
      { accountId: CARD_A, total: cents("85.00") },
    ]);
  });

  it("drills into a group: its categories per account, its transactions and its trend", () => {
    const report = buildReport(rows, new Map(), query({ category: "FOOD_AND_DRINK" }), AFTER);
    expect(report.details.map((d) => [d.label, d.total, d.previous])).toEqual([
      ["Groceries", cents("145.00"), cents("150.00")],
      ["Restaurants", cents("40.00"), 0n],
    ]);
    expect(report.details[0].byAccount).toEqual([
      { accountId: CARD_A, total: cents("85.00") },
      { accountId: CARD_B, total: cents("60.00") },
    ]);
    expect(report.transactions.map((t) => t.date)).toEqual(["2026-11-09", "2026-11-07", "2026-11-05", "2026-11-03"]);
    expect(report.trend).toEqual([
      { month: "2026-06", total: 0n },
      { month: "2026-07", total: 0n },
      { month: "2026-08", total: 0n },
      { month: "2026-09", total: cents("50.00") },
      { month: "2026-10", total: cents("150.00") },
      { month: "2026-11", total: cents("185.00") },
    ]);
    expect(report.total).toBe(cents("1594.99")); // the page's totals stay whole
  });

  it("narrows to one category's transactions", () => {
    const report = buildReport(rows, new Map(), query({ category: "FOOD_AND_DRINK", detail: "FOOD_AND_DRINK_GROCERIES" }), AFTER);
    expect(report.transactions).toHaveLength(3);
    expect(report.trend.at(-1)?.total).toBe(cents("145.00"));
  });

  it("shows one account alone", () => {
    const report = buildReport(rows, new Map(), query({ accountId: CARD_A }), AFTER);
    // 100 - 15 + 200; card A's payment credit is not a refund
    expect(report.total).toBe(cents("285.00"));
    expect(report.refunds).toBe(cents("15.00"));
    expect(report.groups.every((g) => g.byAccount.every((a) => a.accountId === CARD_A))).toBe(true);
  });

  it("compares the month so far with the same days of the month before", () => {
    const report = buildReport(rows, new Map(), query(), "2026-11-10");
    expect(report.sameDays).toBe(true);
    expect(report.previousTotal).toBe(cents("80.00")); // only October 1-10
  });

  it("applies payee rules and the person's choices", () => {
    const changed = rows.map((r) =>
      r.date === "2026-11-12"
        ? { ...r, categoryOverride: "FOOD_AND_DRINK_GROCERIES" }
        : r.date === "2026-11-05"
          ? { ...r, merchantName: "Sky Air" }
          : r,
    );
    const rules = new Map([["sky air", "TRAVEL_FLIGHTS"]]);
    const report = buildReport(changed, rules, query({ category: "FOOD_AND_DRINK" }), AFTER);
    // 100 - 15 + 200 (moved in by hand); the 60 at Sky Air went to Travel by the rule
    expect(report.details[0]).toMatchObject({ key: "FOOD_AND_DRINK_GROCERIES", total: cents("285.00") });
    expect(buildReport(changed, rules, query(), AFTER).groups.find((g) => g.key === "TRAVEL")?.total).toBe(cents("60.00"));
  });
});
