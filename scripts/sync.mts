import { runMatchingQuietly } from "@/features/payments/service";
import { getLinkDeps } from "@/features/plaid/deps";
import { getPlaidEnvironment } from "@/features/plaid/environment";
import { syncAllConnections, syncConnection, type ConnectionSync, type ScheduledResult } from "@/features/plaid/sync-all";
import { PlaidFlowError, PlaidNotConfiguredError } from "@/features/plaid/types";
import { getDb } from "@/lib/db";
import { UserSetupError, findSoleHousehold } from "./lib/users.mjs";

/**
 * Syncs banks from the command line (transactions, then balances and card
 * statements), using exactly the same service as the "Sync now" button
 * (leasing, retries, all-or-nothing commit). It is not rate limited the way
 * the button is. The scheduled server run is `--all`
 * (deploy/server/systemd/home-finances-sync.timer, through `hf sync`).
 *
 *   docker compose exec app npm run sync                 -> list connections
 *   docker compose exec app npm run sync -- <id>         -> sync one connection
 *   docker compose exec app npm run sync -- --all        -> sync every connected bank
 *
 * `--all` skips a bank that needs a sign-in or is already syncing, and exits
 * non-zero only when a bank actually failed.
 *
 * This is an operator tool, not a web path: it resolves the household with an
 * explicit lookup (it works only when there is exactly one) and never goes
 * through a web session.
 */

const MESSAGES: Record<string, string> = {
  connection_not_found: "That connection was not found (or is disconnected).",
  reconnect_required: "The bank needs you to sign in again. Reconnect it in the app first.",
  sync_in_progress: "A sync is already running for that connection.",
  token_unreadable: "The stored connection key can no longer be read. Reconnect the bank in the app.",
};

function describe(sync: ConnectionSync): string {
  const counts = `${sync.added} added, ${sync.modified} modified, ${sync.removed} removed`;
  if (sync.status === "FAILED") return `FAILED (${sync.errorCode}); nothing was changed`;
  const extras = [
    sync.balances === "saved" ? "balances updated" : sync.balances === "failed" ? "balances NOT updated" : null,
    sync.statements.status === "saved" ? `card statements read (${sync.statements.count})` : null,
    sync.statements.status === "failed" ? `card statements not read (${sync.statements.errorCode})` : null,
  ].filter(Boolean);
  const tail = extras.length > 0 ? `; ${extras.join(", ")}` : "";
  if (sync.providerStatus === "NOT_READY") return `OK, but Plaid has no transactions for this bank yet (${counts})${tail}`;
  return `OK: ${counts}${tail}`;
}

function describeScheduled(result: ScheduledResult): string {
  switch (result.outcome) {
    case "sign_in_needed":
      return "skipped: the bank needs you to sign in again (Reconnect in the app)";
    case "busy":
      return "skipped: another sync is running for it";
    default:
      return result.sync ? describe(result.sync) : `FAILED (${result.errorCode ?? "unexpected_error"})`;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const all = args.includes("--all");
  const ids = args.filter((a) => !a.startsWith("--"));
  if (args.some((a) => a.startsWith("--") && a !== "--all") || ids.length > 1) {
    throw new UserSetupError("Usage: sync [<connection id> | --all]");
  }

  const db = getDb();
  try {
    const household = await findSoleHousehold(db);
    const connections = await db.plaidItem.findMany({
      where: { householdId: household.id, environment: getPlaidEnvironment(), status: { not: "DISCONNECTED" } },
      orderBy: { createdAt: "asc" },
      select: { id: true, institutionName: true, status: true, lastSuccessfulSyncAt: true },
    });

    if (!all && ids.length === 0) {
      if (connections.length === 0) console.log("No connected banks.");
      for (const c of connections) {
        const last = c.lastSuccessfulSyncAt ? c.lastSuccessfulSyncAt.toISOString() : "never";
        console.log(`${c.id}  ${c.status.padEnd(14)} last synced: ${last.padEnd(24)} ${c.institutionName ?? "(unnamed)"}`);
      }
      return;
    }

    const deps = getLinkDeps();
    if (all) {
      const run = await syncAllConnections(deps, household.id);
      for (const result of run.results) console.log(`${result.institutionName ?? result.connectionId}: ${describeScheduled(result)}`);
      if (run.matched > 0) console.log(`Matched ${run.matched} ${run.matched === 1 ? "payment" : "payments"} to bills and income.`);
      if (run.failed) process.exitCode = 1;
      return;
    }

    const target = connections.find((c) => c.id === ids[0]);
    if (!target) throw new UserSetupError("No such connection. Run without arguments to list them.");
    const label = target.institutionName ?? target.id;
    let anyFailed = false;
    try {
      const sync = await syncConnection(deps, household.id, target.id);
      console.log(`${label}: ${describe(sync)}`);
      if (sync.status === "FAILED") anyFailed = true;
    } catch (error) {
      anyFailed = true;
      const known = error instanceof PlaidFlowError ? MESSAGES[error.code] : undefined;
      console.log(`${label}: ${known ?? "could not start the sync"}`);
    }
    const { linked } = await runMatchingQuietly(db, household.id, { environment: getPlaidEnvironment() });
    if (linked > 0) console.log(`Matched ${linked} ${linked === 1 ? "payment" : "payments"} to bills and income.`);
    if (anyFailed) process.exitCode = 1;
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  // Deliberately terse: SDK errors embed the request, including credentials.
  if (error instanceof UserSetupError) console.error(`Error: ${error.message}`);
  else if (error instanceof PlaidNotConfiguredError) console.error("Error: Plaid credentials are not configured.");
  else console.error("Error: the request failed. Check the Plaid credentials and that the database is running.");
  process.exitCode = 1;
});
