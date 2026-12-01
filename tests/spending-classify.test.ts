import { describe, expect, it } from "vitest";
import { TAXONOMY, UNCATEGORIZED, detailedLabel, isKnownDetailed, primaryLabel, primaryOf } from "@/features/spending/categories";
import { classify, effectiveCategory, type CategoryFields } from "@/features/spending/classify";

// Made-up payees only.

describe("taxonomy", () => {
  it("prefixes every detailed code with its group, and no code repeats", () => {
    const codes = TAXONOMY.flatMap((g) => g.details.map((d) => d.code));
    expect(new Set(codes).size).toBe(codes.length);
    for (const group of TAXONOMY) for (const d of group.details) expect(d.code.startsWith(`${group.primary}_`)).toBe(true);
    expect(TAXONOMY.map((g) => g.primary)).toContain("FOOD_AND_DRINK");
  });

  it("finds a code's group, including groups whose names contain underscores", () => {
    expect(primaryOf("FOOD_AND_DRINK_GROCERIES")).toBe("FOOD_AND_DRINK");
    expect(primaryOf("LOAN_PAYMENTS_CREDIT_CARD_PAYMENT")).toBe("LOAN_PAYMENTS");
    expect(primaryOf("TRANSFER_OUT_ACCOUNT_TRANSFER")).toBe("TRANSFER_OUT");
    expect(primaryOf("FOOD_AND_DRINK_SOMETHING_NEW")).toBe("FOOD_AND_DRINK");
    expect(primaryOf("NOT_A_GROUP_AT_ALL")).toBeNull();
  });

  it("labels known codes, and still labels codes it has never seen", () => {
    expect(primaryLabel("FOOD_AND_DRINK")).toBe("Food and drink");
    expect(detailedLabel("FOOD_AND_DRINK_GROCERIES")).toBe("Groceries");
    expect(detailedLabel("FOOD_AND_DRINK_RESTAURANT")).toBe("Restaurants");
    expect(primaryLabel(UNCATEGORIZED)).toBe("Uncategorized");
    expect(primaryLabel("BRAND_NEW_GROUP")).toBe("Brand new group");
    expect(detailedLabel("FOOD_AND_DRINK_SOMETHING_NEW")).toBe("Something new");
    expect(isKnownDetailed("FOOD_AND_DRINK_GROCERIES")).toBe(true);
    expect(isKnownDetailed("FOOD_AND_DRINK_SOMETHING_NEW")).toBe(false);
  });
});

const tx = (over: Partial<CategoryFields> = {}): CategoryFields => ({
  categoryOverride: null,
  categoryPrimary: "FOOD_AND_DRINK",
  categoryDetailed: "FOOD_AND_DRINK_GROCERIES",
  merchantName: "Corner Market",
  description: "CORNER MARKET 0042",
  ...over,
});

describe("effectiveCategory", () => {
  const rules = new Map([["corner market", "GENERAL_MERCHANDISE_SUPERSTORES"]]);

  it("uses the person's choice, then their payee rule, then Plaid's", () => {
    expect(effectiveCategory(tx({ categoryOverride: "TRANSPORTATION_GAS" }), rules)).toEqual({
      primary: "TRANSPORTATION",
      detailed: "TRANSPORTATION_GAS",
      source: "override",
    });
    expect(effectiveCategory(tx(), rules)).toEqual({ primary: "GENERAL_MERCHANDISE", detailed: "GENERAL_MERCHANDISE_SUPERSTORES", source: "rule" });
    expect(effectiveCategory(tx(), new Map())).toEqual({ primary: "FOOD_AND_DRINK", detailed: "FOOD_AND_DRINK_GROCERIES", source: "plaid" });
  });

  it("matches a rule on the description when there is no merchant name", () => {
    const fromDescription = new Map([["corner market", "MEDICAL_OTHER_MEDICAL"]]);
    expect(effectiveCategory(tx({ merchantName: null }), fromDescription).source).toBe("rule");
  });

  it("works out a missing group from the code, and falls back to Uncategorized", () => {
    expect(effectiveCategory(tx({ categoryPrimary: null }), new Map()).primary).toBe("FOOD_AND_DRINK");
    expect(effectiveCategory(tx({ categoryPrimary: null, categoryDetailed: null }), new Map())).toEqual({
      primary: UNCATEGORIZED,
      detailed: null,
      source: "none",
    });
  });
});

describe("classify", () => {
  const cat = (detailed: string) => effectiveCategory(tx({ categoryPrimary: null, categoryDetailed: detailed }), new Map());

  it("counts money out as spending and money in as a refund", () => {
    expect(classify(4250n, cat("FOOD_AND_DRINK_GROCERIES"))).toBe("spend");
    expect(classify(-1200n, cat("FOOD_AND_DRINK_GROCERIES"))).toBe("refund");
    expect(classify(0n, cat("FOOD_AND_DRINK_GROCERIES"))).toBe("excluded");
  });

  it("leaves out transfers, income, loans received and card payments, both ways", () => {
    for (const code of [
      "TRANSFER_OUT_ACCOUNT_TRANSFER",
      "TRANSFER_IN_SAVINGS",
      "INCOME_SALARY",
      "LOAN_DISBURSEMENTS_PERSONAL",
      "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT",
    ]) {
      expect(classify(10000n, cat(code))).toBe("excluded");
      expect(classify(-10000n, cat(code))).toBe("excluded");
    }
  });

  it("counts loan payments other than a card's, and fees", () => {
    expect(classify(150000n, cat("LOAN_PAYMENTS_MORTGAGE_PAYMENT"))).toBe("spend");
    expect(classify(3500n, cat("BANK_FEES_LATE_FEES"))).toBe("spend");
  });

  it("follows the person's choice: a transfer they call Restaurants counts", () => {
    const transfer = tx({ categoryPrimary: "TRANSFER_OUT", categoryDetailed: "TRANSFER_OUT_TRANSFER_OUT_FROM_APPS" });
    expect(classify(4000n, effectiveCategory(transfer, new Map()))).toBe("excluded");
    expect(classify(4000n, effectiveCategory({ ...transfer, categoryOverride: "FOOD_AND_DRINK_RESTAURANT" }, new Map()))).toBe("spend");
  });

  it("counts an uncategorized purchase", () => {
    expect(classify(999n, effectiveCategory(tx({ categoryPrimary: null, categoryDetailed: null }), new Map()))).toBe("spend");
  });
});
