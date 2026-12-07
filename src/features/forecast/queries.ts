import "server-only";
import type { PlaidEnvironment, Prisma, PrismaClient } from "@/generated/prisma/client";
import { layerPayments } from "@/features/payments/layer";
import { claimedShares, loadMatchState, QUESTION_DAYS, toLayerPayment } from "@/features/payments/queries";
import { addDays, type IsoDate } from "@/lib/calendar-date";
import { FORECAST_DAYS, type ForecastInput } from "./engine";
import { latestSnapshots, type SnapshotRow } from "./snapshots";

/**
 * Everything the forecast reads for one household: the accounts the Accounts
 * page shows (hand-entered, and those from connections in the active Plaid
 * environment), each one's latest balance, the rules that are not archived,
 * and their per-date edits with matched bank payments laid over them (a paid
 * date is Paid, for the real amount, on the real day). A rule whose amount
 * varies carries what its payments typically were, and a bill that pays a card
 * the amounts its posted statements gave. The engine itself never
 * touches the database.
 */
export async function loadForecastInput(
  db: PrismaClient | Prisma.TransactionClient,
  householdId: string,
  options: { environment: PlaidEnvironment; timeZone: string; today: IsoDate; days?: number },
): Promise<ForecastInput> {
  const visible = { householdId, OR: [{ plaidItemId: null }, { plaidItem: { environment: options.environment } }] };
  const snapshot = { accountId: true, asOfDate: true, observedAt: true, current: true } as const;
  const [accounts, typed, fromBank, matching] = await Promise.all([
    db.account.findMany({
      where: visible,
      select: {
        id: true,
        name: true,
        type: true,
        subtype: true,
        includeInForecast: true,
        cushion: true,
        archivedAt: true,
        active: true,
        plaidItemId: true,
        transactionsPrivate: true,
      },
      orderBy: { name: "asc" },
    }),
    // The latest of each kind per account; latestSnapshots compares the two.
    // Hand-entered balances go by the date they were true, bank ones by when
    // they were observed. A balance that was not reported is never a zero.
    db.balanceSnapshot.findMany({
      where: { account: visible, source: "MANUAL", current: { not: null } },
      distinct: ["accountId"],
      orderBy: [{ accountId: "asc" }, { asOfDate: "desc" }, { observedAt: "desc" }],
      select: snapshot,
    }),
    db.balanceSnapshot.findMany({
      where: { account: visible, source: { not: "MANUAL" }, current: { not: null } },
      distinct: ["accountId"],
      orderBy: [{ accountId: "asc" }, { observedAt: "desc" }],
      select: snapshot,
    }),
    // The rules as matching sees them, their edits, payments, and what posted transactions are proposed for.
    loadMatchState(db, householdId, { environment: options.environment, today: options.today, since: addDays(options.today, -QUESTION_DAYS) }),
  ]);
  const forecastRules = matching.rules.map(({ id, name, kind, versions, typical, statements: filled, rate, autopay }) => ({
    id,
    name,
    kind,
    versions,
    ...(typical ? { typical } : {}),
    ...(filled ? { statements: filled } : {}),
    ...(rate ? { rate } : {}),
    ...(autopay ? { autopay } : {}),
  }));
  const overrides = layerPayments(
    forecastRules,
    matching.overrides.map(({ ruleId, scheduledOn, status, confirmedAmount, movedTo }) => ({ ruleId, scheduledOn, status, confirmedAmount, movedTo })),
    matching.payments.map(toLayerPayment),
  );

  const rows: SnapshotRow[] = [...typed, ...fromBank].flatMap((row) =>
    row.current === null
      ? []
      : [{ accountId: row.accountId, asOfDate: row.asOfDate, observedAt: row.observedAt, current: row.current.toFixed() }],
  );
  return {
    today: options.today,
    days: options.days ?? FORECAST_DAYS,
    accounts: accounts.map((a) => ({
      id: a.id,
      name: a.name,
      type: a.type,
      subtype: a.subtype,
      includeInForecast: a.includeInForecast,
      cushion: a.cushion?.toFixed() ?? null,
      archived: a.archivedAt !== null,
      active: a.active,
      // The bank reports its transactions: connected, not balance-only, still reported.
      bankFed: a.plaidItemId !== null && !a.transactionsPrivate && a.active,
    })),
    snapshots: latestSnapshots(rows, options.timeZone),
    rules: forecastRules,
    overrides,
    claimed: claimedShares(matching),
  };
}
