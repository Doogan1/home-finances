/**
 * Which connected banks Home should call out. Pure, so tests and pages share it.
 *
 * The server syncs every bank every four hours (home-finances-sync.timer), so a
 * bank that has not synced for a whole day has missed several runs: either the
 * bank keeps failing, or the timer is not running. A bank waiting for a sign-in
 * is called out straight away, because nothing fixes it but the person.
 */

import { describeAge } from "./format";

export const SYNC_OVERDUE_MS = 24 * 60 * 60_000;

export type BankConnectionState = {
  id: string;
  institutionName: string | null;
  status: "PENDING" | "ACTIVE" | "LOGIN_REQUIRED" | "ERROR" | "DISCONNECTED";
  createdAt: Date;
  lastSuccessfulSyncAt: Date | null;
  /** Whether the most recent sync run ended in failure. */
  lastRunFailed: boolean;
};

export type BankProblem = {
  connectionId: string;
  institutionName: string | null;
  /** sign_in: reconnect needed; failing: recent tries failed; not_synced: no sync has run lately. */
  kind: "sign_in" | "failing" | "not_synced";
  lastSuccessfulSyncAt: Date | null;
};

export function bankProblems(connections: readonly BankConnectionState[], now: Date): BankProblem[] {
  return connections.flatMap((c): BankProblem[] => {
    if (c.status === "DISCONNECTED") return [];
    const problem = (kind: BankProblem["kind"]): BankProblem[] => [
      { connectionId: c.id, institutionName: c.institutionName, kind, lastSuccessfulSyncAt: c.lastSuccessfulSyncAt },
    ];
    if (c.status === "LOGIN_REQUIRED") return problem("sign_in");
    // A bank that never synced is measured from when it was linked.
    const since = c.lastSuccessfulSyncAt ?? c.createdAt;
    if (now.getTime() - since.getTime() <= SYNC_OVERDUE_MS) return [];
    return problem(c.lastRunFailed ? "failing" : "not_synced");
  });
}

/** One sentence for Home; the page adds the link to act on it. */
export function describeBankProblem(problem: BankProblem, now: Date): string {
  const name = problem.institutionName ?? "A bank connection";
  if (problem.kind === "sign_in") return `${name} needs you to sign in again before it can sync.`;
  if (!problem.lastSuccessfulSyncAt) {
    return problem.kind === "failing"
      ? `${name} has never synced; the tries so far failed.`
      : `${name} has never synced. Is the server's sync timer running?`;
  }
  const last = `${name} last synced ${describeAge(problem.lastSuccessfulSyncAt, now)}`;
  return problem.kind === "failing" ? `${last}; the tries since then failed.` : `${last}. Is the server's sync timer running?`;
}
