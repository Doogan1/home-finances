import { describe, expect, it } from "vitest";
import { bankProblems, describeBankProblem, SYNC_OVERDUE_MS, type BankConnectionState } from "@/features/plaid/attention";

// Which banks Home calls out: one waiting for a sign-in, or one whose
// transactions and balances have not synced for over a day. Pure; synthetic data.

const now = new Date("2026-12-07T12:00:00Z");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000);

function bank(overrides: Partial<BankConnectionState> = {}): BankConnectionState {
  return {
    id: "c1",
    institutionName: "First Platypus Bank",
    status: "ACTIVE",
    createdAt: hoursAgo(24 * 30),
    lastSuccessfulSyncAt: hoursAgo(3),
    lastRunFailed: false,
    ...overrides,
  };
}

describe("bankProblems", () => {
  it("is quiet when every bank synced recently", () => {
    expect(bankProblems([bank(), bank({ id: "c2", lastSuccessfulSyncAt: hoursAgo(23) })], now)).toEqual([]);
  });

  it("calls out a bank that needs a sign-in, however recently it synced", () => {
    expect(bankProblems([bank({ status: "LOGIN_REQUIRED" })], now)).toEqual([
      { connectionId: "c1", institutionName: "First Platypus Bank", kind: "sign_in", lastSuccessfulSyncAt: hoursAgo(3) },
    ]);
  });

  it("calls out a bank that has not synced for over a day, saying whether the last try failed", () => {
    const stale = hoursAgo(SYNC_OVERDUE_MS / 3_600_000 + 1);
    expect(bankProblems([bank({ lastSuccessfulSyncAt: stale, lastRunFailed: true })], now)).toEqual([
      { connectionId: "c1", institutionName: "First Platypus Bank", kind: "failing", lastSuccessfulSyncAt: stale },
    ]);
    expect(bankProblems([bank({ lastSuccessfulSyncAt: stale })], now)).toEqual([
      { connectionId: "c1", institutionName: "First Platypus Bank", kind: "not_synced", lastSuccessfulSyncAt: stale },
    ]);
  });

  it("gives a newly linked bank a day before calling it out for never syncing", () => {
    expect(bankProblems([bank({ lastSuccessfulSyncAt: null, createdAt: hoursAgo(2) })], now)).toEqual([]);
    expect(bankProblems([bank({ lastSuccessfulSyncAt: null, createdAt: hoursAgo(30) })], now)).toEqual([
      expect.objectContaining({ kind: "not_synced", lastSuccessfulSyncAt: null }),
    ]);
  });

  it("ignores disconnected banks", () => {
    expect(bankProblems([bank({ status: "DISCONNECTED", lastSuccessfulSyncAt: hoursAgo(500) })], now)).toEqual([]);
  });
});

describe("describeBankProblem", () => {
  it("says what is wrong, in plain words", () => {
    const base = { connectionId: "c1", institutionName: "First Platypus Bank" };
    expect(describeBankProblem({ ...base, kind: "sign_in", lastSuccessfulSyncAt: hoursAgo(3) }, now)).toBe(
      "First Platypus Bank needs you to sign in again before it can sync.",
    );
    expect(describeBankProblem({ ...base, kind: "failing", lastSuccessfulSyncAt: hoursAgo(50) }, now)).toBe(
      "First Platypus Bank last synced 2 d ago; the tries since then failed.",
    );
    expect(describeBankProblem({ ...base, kind: "not_synced", lastSuccessfulSyncAt: hoursAgo(50) }, now)).toBe(
      "First Platypus Bank last synced 2 d ago. Is the server's sync timer running?",
    );
    expect(describeBankProblem({ ...base, institutionName: null, kind: "not_synced", lastSuccessfulSyncAt: null }, now)).toBe(
      "A bank connection has never synced. Is the server's sync timer running?",
    );
  });
});
