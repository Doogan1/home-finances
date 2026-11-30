import { describe, expect, it } from "vitest";
import { occurrenceAt, occurrencesBetween } from "@/features/forecast/occurrences";
import { layerPayments } from "@/features/payments/layer";
import { statementAmounts, type CardStatementInput } from "@/features/payments/statements";
import { edit, rule, version } from "./helpers/forecast-fixtures";

// Every figure is made up. The card payment is monthly on the 20th from Nov 20, 2026.
const cardPayment = version({ anchorDate: "2026-11-20", effectiveFrom: "2026-11-20", dayOfMonth: 20, amount: "300" });
const statement = (patch: Partial<CardStatementInput> = {}): CardStatementInput => ({
  statementDate: "2026-11-10",
  balance: "412.50",
  minimum: "35.00",
  dueDate: "2026-12-05",
  ...patch,
});

describe("statementAmounts", () => {
  it("fills the bill's first date on or after the statement date with the statement balance", () => {
    expect(statementAmounts([cardPayment], [statement()], "BALANCE")).toEqual([
      { scheduledOn: "2026-11-20", amount: "412.50", statementDate: "2026-11-10" },
    ]);
  });

  it("uses the minimum when the bill pays the minimum, and fills nothing when the bank gave none", () => {
    expect(statementAmounts([cardPayment], [statement()], "MINIMUM")[0].amount).toBe("35.00");
    expect(statementAmounts([cardPayment], [statement({ minimum: null })], "MINIMUM")).toEqual([]);
  });

  it("reaches up to seven days past the due date, and no further", () => {
    // Statement on Dec 12: the next payment date is Dec 20.
    expect(statementAmounts([cardPayment], [statement({ statementDate: "2026-12-12", dueDate: "2026-12-13" })], "BALANCE")).toEqual([
      { scheduledOn: "2026-12-20", amount: "412.50", statementDate: "2026-12-12" },
    ]);
    expect(statementAmounts([cardPayment], [statement({ statementDate: "2026-12-12", dueDate: "2026-12-12" })], "BALANCE")).toEqual([]);
  });

  it("without a due date, covers the 35 days after the statement", () => {
    expect(statementAmounts([cardPayment], [statement({ dueDate: null })], "BALANCE")[0].scheduledOn).toBe("2026-11-20");
    expect(statementAmounts([cardPayment], [statement({ statementDate: "2026-10-01", dueDate: null })], "BALANCE")).toEqual([]);
  });

  it("treats a credit balance as nothing to pay", () => {
    expect(statementAmounts([cardPayment], [statement({ balance: "-20.00" })], "BALANCE")[0].amount).toBe("0.00");
  });

  it("gives each statement its own date, and the later statement wins a shared one", () => {
    const result = statementAmounts(
      [cardPayment],
      [statement({ statementDate: "2026-12-10", balance: "500.00", dueDate: "2027-01-05" }), statement(), statement({ statementDate: "2026-11-12", balance: "420.00" })],
      "BALANCE",
    );
    expect(result).toEqual([
      { scheduledOn: "2026-11-20", amount: "420.00", statementDate: "2026-11-12" },
      { scheduledOn: "2026-12-20", amount: "500.00", statementDate: "2026-12-10" },
    ]);
  });

  it("fills nothing when the bill's split cannot divide the amount", () => {
    const fixedSplit = version({
      ...cardPayment,
      allocations: [
        { accountId: "spend", mode: "FIXED", value: "250" },
        { accountId: "savings", mode: "FIXED", value: "50" },
      ],
    });
    expect(statementAmounts([fixedSplit], [statement()], "BALANCE")).toEqual([]);
  });
});

describe("a statement in the forecast", () => {
  const card = rule({ id: "r1", name: "Card", versions: [cardPayment], statements: statementAmounts([cardPayment], [statement()], "BALANCE") });

  it("replaces the estimate on its date only, and says which statement it came from", () => {
    const [nov, dec] = occurrencesBetween([card], [], "2026-11-01", "2026-12-31");
    expect(nov).toMatchObject({ scheduledOn: "2026-11-20", amount: 41250n, estimate: false, statementDate: "2026-11-10" });
    expect(dec).toMatchObject({ scheduledOn: "2026-12-20", amount: 30000n, estimate: true });
    expect(dec).not.toHaveProperty("statementDate");
  });

  it("wins over the typical amount of a bill that varies", () => {
    const varies = { ...card, typical: { amount: "280", from: "2026-11-14" } };
    expect(occurrenceAt(varies, [], "2026-11-20")?.amount).toBe(41250n);
    expect(occurrenceAt(varies, [], "2026-12-20")?.amount).toBe(28000n);
  });

  it("gives way to an amount the person confirmed", () => {
    const result = occurrenceAt(card, [edit({ scheduledOn: "2026-11-20", confirmedAmount: "400" })], "2026-11-20");
    expect(result).toMatchObject({ amount: 40000n, estimate: false });
    expect(result).not.toHaveProperty("statementDate");
  });

  it("gives way to the matched payment", () => {
    const overrides = layerPayments([card], [], [{ ruleId: "r1", scheduledOn: "2026-11-20", accountId: "spend", date: "2026-11-19", cents: 41000n }]);
    expect(occurrenceAt(card, overrides, "2026-11-20")).toMatchObject({ amount: 41000n, status: "PAID", date: "2026-11-19" });
  });
});
