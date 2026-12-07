import "server-only";
import { runMatchingQuietly } from "@/features/payments/service";
import { refreshItemAccounts } from "./accounts";
import { refreshStatementsQuietly, type StatementsResult } from "./statements";
import { syncItem } from "./sync";
import { PlaidFlowError, type SyncDeps, type SyncOptions, type SyncSummary } from "./types";

/**
 * Bringing one bank up to date is three Plaid calls in a row: new transactions
 * (/transactions/sync), then balances (/accounts/get), then card statements
 * where the person turned them on (/liabilities/get). All three are covered by
 * the Transactions and Liabilities subscriptions; nothing here uses Plaid's
 * per-call products (/accounts/balance/get, /transactions/refresh).
 *
 * The "Sync now" button and the scheduled server run both go through
 * syncConnection, so they cannot drift apart. syncItem's lease keeps the two
 * from syncing the same bank at once.
 */

export type BalancesOutcome = "saved" | "failed" | "skipped";
export type ConnectionSync = SyncSummary & { balances: BalancesOutcome; statements: StatementsResult };

export async function syncConnection(
  deps: SyncDeps,
  householdId: string,
  connectionId: string,
  options: SyncOptions = {},
): Promise<ConnectionSync> {
  const summary = await syncItem(deps, householdId, connectionId, options);
  // A bank that could not give us its transactions is not asked again for
  // balances in the same breath; the next run tries both.
  if (summary.status !== "SUCCEEDED") return { ...summary, balances: "skipped", statements: { status: "skipped" } };

  let balances: BalancesOutcome;
  try {
    const refreshed = await refreshItemAccounts(deps, householdId, connectionId);
    balances = refreshed.errorCode === null ? "saved" : "failed";
  } catch {
    balances = "failed";
  }
  const statements = await refreshStatementsQuietly(deps, householdId, connectionId);
  return { ...summary, balances, statements };
}

export type ScheduledOutcome =
  /** Transactions synced (balances and statements reported separately). */
  | "synced"
  /** The bank needs the person to sign in again; Plaid is not called for it. */
  | "sign_in_needed"
  /** Another sync (the button, or an earlier run) is working on it right now. */
  | "busy"
  | "failed";

export type ScheduledResult = {
  connectionId: string;
  institutionName: string | null;
  outcome: ScheduledOutcome;
  /** Set when Plaid was called. */
  sync: ConnectionSync | null;
  /** A safe code for a failure that happened before any run started. */
  errorCode: string | null;
};

export type ScheduledRun = { results: ScheduledResult[]; matched: number; failed: boolean };

/**
 * Syncs every connected bank of a household, one after another: the scheduled
 * server run and `npm run sync -- --all`. A bank waiting for a sign-in or busy
 * with another sync is skipped, not counted as a failure: the first is shown in
 * the app, and the second is already being done. Not throttled like the button.
 */
export async function syncAllConnections(deps: SyncDeps, householdId: string): Promise<ScheduledRun> {
  const connections = await deps.db.plaidItem.findMany({
    where: { householdId, environment: deps.environment, status: { not: "DISCONNECTED" } },
    orderBy: { createdAt: "asc" },
    select: { id: true, institutionName: true, status: true },
  });

  const results: ScheduledResult[] = [];
  for (const connection of connections) {
    const base = { connectionId: connection.id, institutionName: connection.institutionName };
    if (connection.status === "LOGIN_REQUIRED") {
      results.push({ ...base, outcome: "sign_in_needed", sync: null, errorCode: null });
      continue;
    }
    try {
      const sync = await syncConnection(deps, householdId, connection.id);
      let outcome: ScheduledOutcome = sync.status === "SUCCEEDED" ? "synced" : "failed";
      if (outcome === "failed") {
        const now = await deps.db.plaidItem.findUnique({ where: { id: connection.id }, select: { status: true } });
        if (now?.status === "LOGIN_REQUIRED") outcome = "sign_in_needed";
      }
      results.push({ ...base, outcome, sync, errorCode: sync.errorCode });
    } catch (error) {
      const code = error instanceof PlaidFlowError ? error.code : "unexpected_error";
      const outcome: ScheduledOutcome =
        code === "sync_in_progress" ? "busy" : code === "reconnect_required" ? "sign_in_needed" : "failed";
      results.push({ ...base, outcome, sync: null, errorCode: outcome === "failed" ? code : null });
    }
  }

  // New transactions may be payments of bills whose payee is already known.
  const { linked } = await runMatchingQuietly(deps.db, householdId, { environment: deps.environment });
  return { results, matched: linked, failed: results.some((r) => r.outcome === "failed") };
}
