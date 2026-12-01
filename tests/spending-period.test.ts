import { describe, expect, it } from "vitest";
import {
  addMonths,
  comparisonWindow,
  monthEnd,
  monthLabel,
  monthOf,
  parseSpendingQuery,
  spendingHref,
  trendMonths,
} from "@/features/spending/period";

const ID = "6f1c2f4e-2b7a-4c1e-9d55-0a1b2c3d4e5f";

describe("months", () => {
  it("steps across years and knows each month's last day", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-11", -11)).toBe("2025-12");
    expect(monthEnd("2028-02")).toBe("2028-02-29");
    expect(monthEnd("2026-02")).toBe("2026-02-28");
    expect(monthEnd("2026-12")).toBe("2026-12-31");
    expect(monthOf("2026-11-30")).toBe("2026-11");
    expect(monthLabel("2026-11")).toBe("November 2026");
    expect(monthLabel("2026-11", "short")).toBe("Nov");
  });

  it("lists six months ending with the chosen one, oldest first", () => {
    expect(trendMonths("2026-02")).toEqual(["2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02"]);
  });
});

describe("comparisonWindow", () => {
  it("compares a finished month with the whole month before", () => {
    expect(comparisonWindow("2026-10", "2026-12-01")).toEqual({ from: "2026-09-01", to: "2026-09-30", sameDays: false });
  });

  it("compares the month so far with the same days of the month before", () => {
    expect(comparisonWindow("2026-12", "2026-12-01")).toEqual({ from: "2026-11-01", to: "2026-11-01", sameDays: true });
    expect(comparisonWindow("2026-11", "2026-11-17")).toEqual({ from: "2026-10-01", to: "2026-10-17", sameDays: true });
  });

  it("stops at the end of a shorter month before", () => {
    expect(comparisonWindow("2026-03", "2026-03-31")).toEqual({ from: "2026-02-01", to: "2026-02-28", sameDays: true });
  });
});

describe("parseSpendingQuery", () => {
  const today = "2026-12-01";

  it("defaults to this month and all accounts", () => {
    expect(parseSpendingQuery({}, today)).toEqual({ month: "2026-12", accountId: null, category: null, detail: null });
  });

  it("reads a past month, an account, a group and one of its categories", () => {
    expect(parseSpendingQuery({ month: "2026-10", account: ID, category: "FOOD_AND_DRINK", detail: "FOOD_AND_DRINK_GROCERIES" }, today)).toEqual({
      month: "2026-10",
      accountId: ID,
      category: "FOOD_AND_DRINK",
      detail: "FOOD_AND_DRINK_GROCERIES",
    });
  });

  it("ignores what it does not understand", () => {
    expect(
      parseSpendingQuery({ month: "2027-01", account: "not-an-id", category: "food; drop", detail: "TRAVEL_FLIGHTS" }, today),
    ).toEqual({ month: "2026-12", accountId: null, category: null, detail: null });
    expect(parseSpendingQuery({ category: "FOOD_AND_DRINK", detail: "TRAVEL_FLIGHTS" }, today).detail).toBeNull();
    expect(parseSpendingQuery({ month: ["2026-10", "2026-09"] }, today).month).toBe("2026-12");
    expect(parseSpendingQuery({ month: "2026-13" }, today).month).toBe("2026-12");
  });
});

describe("spendingHref", () => {
  const today = "2026-12-01";
  const query = { month: "2026-10", accountId: ID, category: "FOOD_AND_DRINK", detail: "FOOD_AND_DRINK_GROCERIES" };

  it("keeps the other settings and leaves defaults out", () => {
    expect(spendingHref(query, { month: "2026-12" }, today)).toBe(
      `/spending?account=${ID}&category=FOOD_AND_DRINK&detail=FOOD_AND_DRINK_GROCERIES`,
    );
    expect(spendingHref(query, { accountId: null, category: null }, today)).toBe("/spending?month=2026-10");
  });

  it("drops the detail when the group changes", () => {
    expect(spendingHref(query, { category: "TRAVEL" }, today)).toBe(`/spending?month=2026-10&account=${ID}&category=TRAVEL`);
  });
});
