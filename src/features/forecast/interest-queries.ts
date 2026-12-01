import "server-only";
import type { PrismaClient } from "@/generated/prisma/client";
import { listPayments } from "@/features/payments/queries";
import { getPlaidEnvironment } from "@/features/plaid/environment";
import { latestVersion } from "@/features/rules/summary";
import { daysBetween, type IsoDate } from "@/lib/calendar-date";
import { interestRows, previousScheduled, type InterestCredit, type InterestRow } from "./interest";
import type { HouseholdForecast } from "./page-data";
import { loadAccountPast } from "./past-queries";

/**
 * For each Rate income: its matched credits, the balances of the days each one
 * covers (rebuilt the way the past views rebuild them), and the rate each works
 * out to. For the rule page and Home. Reads only, within the session's household.
 */

export type InterestCheck = { ruleId: string; ruleName: string; accountId: string; rows: InterestRow[] };

const CREDITS_SHOWN = 12;

export async function loadInterestChecks(
  db: PrismaClient,
  householdId: string,
  data: Extract<HouseholdForecast, { ready: true }>,
  ruleId?: string,
): Promise<InterestCheck[]> {
  const rules = data.input.rules.filter((r) => r.rate && (ruleId === undefined || r.id === ruleId));
  if (rules.length === 0) return [];
  const environment = getPlaidEnvironment();
  const payments = await listPayments(db, householdId, { environment }, ruleId);

  const checks = rules.map(async (rule): Promise<InterestCheck | null> => {
    const accountId = latestVersion(rule.versions).allocations[0]?.accountId;
    const series = data.charted.find((s) => s.account.id === accountId);
    if (!accountId || !series) return null;

    // One credit per due date: what arrived for it, in that account.
    const totals = new Map<IsoDate, bigint>();
    for (const p of payments) {
      if (p.ruleId !== rule.id || p.scheduledOn === null || p.accountId !== accountId) continue;
      totals.set(p.scheduledOn, (totals.get(p.scheduledOn) ?? 0n) + p.cents);
    }
    const credits: InterestCredit[] = [...totals]
      .map(([scheduledOn, cents]) => ({ scheduledOn, cents }))
      .sort((a, b) => b.scheduledOn.localeCompare(a.scheduledOn))
      .slice(0, CREDITS_SHOWN);
    if (credits.length === 0) return { ruleId: rule.id, ruleName: rule.name, accountId, rows: [] };

    const starts = credits.map((c) => previousScheduled(rule.versions, c.scheduledOn)).filter((d): d is IsoDate => d !== null);
    const earliest = starts.reduce((min, d) => (d < min ? d : min), series.days[0].date);
    const days = await loadAccountPast(db, householdId, series, { environment, timeZone: data.timeZone, days: daysBetween(earliest, series.days[0].date) + 1 });
    return { ruleId: rule.id, ruleName: rule.name, accountId, rows: interestRows(rule.versions, credits, days, CREDITS_SHOWN) };
  });
  return (await Promise.all(checks)).filter((c): c is InterestCheck => c !== null);
}
