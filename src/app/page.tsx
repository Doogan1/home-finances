import { Suspense } from "react";
import { AccountPicker } from "@/components/forecast/account-picker";
import { NeedsTimeZone, NoForecastAccount } from "@/components/forecast/forecast-notices";
import { NeedsAttention } from "@/components/forecast/needs-attention";
import { HomeChart } from "@/components/forecast/home-chart";
import { money } from "@/components/forecast/money";
import { NextDays } from "@/components/forecast/next-days";
import { needsAttention, upcoming } from "@/features/forecast/attention";
import { rateDiffers } from "@/features/forecast/interest";
import { loadInterestChecks } from "@/features/forecast/interest-queries";
import { chooseSeries, loadHouseholdForecast } from "@/features/forecast/page-data";
import { loadPaymentAttention } from "@/features/payments/page-data";
import { bankProblems, describeBankProblem } from "@/features/plaid/attention";
import { getPlaidEnvironment } from "@/features/plaid/environment";
import { listSyncStatus } from "@/features/plaid/queries";
import { requireHouseholdOrRedirect } from "@/lib/auth/household";
import { getDb } from "@/lib/db";

type SearchParams = Promise<{ account?: string }>;

/** The `account` value that asks for every account on one chart. */
const ALL = "all";

// The page itself is static; everything that depends on who is asking streams
// in behind Suspense (reading the session cookie is request-time work, which
// Cache Components does not allow in the prerendered shell).
export default function Home({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main>
      <h1>Home Finances</h1>
      <Suspense fallback={<p className="muted">Loading…</p>}>
        <Household searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Household({ searchParams }: { searchParams: SearchParams }) {
  // Re-verified on the server on every request. The proxy's cookie check is
  // only a shortcut for anonymous visitors.
  const { userId, householdId } = await requireHouseholdOrRedirect();
  const { account } = await searchParams;

  const db = getDb();
  const [household, user] = await Promise.all([
    db.household.findUniqueOrThrow({ where: { id: householdId }, select: { name: true } }),
    db.user.findUniqueOrThrow({ where: { id: userId }, select: { name: true, email: true } }),
  ]);

  return (
    <>
      <Overview householdId={householdId} chosen={account} />
      <p className="page-foot">
        Signed in as <strong>{user.name}</strong> ({user.email}) · household <strong>{household.name}</strong>
      </p>
    </>
  );
}

async function Overview({ householdId, chosen }: { householdId: string; chosen: string | undefined }) {
  const data = await loadHouseholdForecast(householdId);
  if (!data.ready) return <NeedsTimeZone />;
  const selected = chooseSeries(data.charted, chosen);
  // "All accounts" needs more than one to add up.
  const all = chosen === ALL && data.charted.length > 1;
  const payments = await loadPaymentAttention(householdId, data.today);
  const differ = payments.differ.map((d) => ({
    ruleId: d.ruleId,
    ruleName: d.ruleName,
    planned: money(d.planned),
    typical: money(d.typical.cents),
    count: d.typical.count,
  }));
  // Interest at a rate whose latest credit says the rate is something else.
  const rates = (await loadInterestChecks(getDb(), householdId, data)).flatMap((check) => {
    const row = check.rows[0];
    return row && rateDiffers(row) && row.inferred !== null && row.stated !== null
      ? [{ ruleId: check.ruleId, ruleName: check.ruleName, inferred: row.inferred.toFixed(2), stated: row.stated }]
      : [];
  });
  // Banks waiting for a sign-in, or not synced by the server for over a day. Read from the database only.
  const now = new Date();
  const connections = await listSyncStatus(getDb(), householdId, getPlaidEnvironment());
  const banks = bankProblems(
    connections.map((c) => ({ ...c, lastRunFailed: c.syncRuns[0]?.status === "FAILED" })),
    now,
  ).map((problem) => ({
    connectionId: problem.connectionId,
    text: describeBankProblem(problem, now),
    signIn: problem.kind === "sign_in",
  }));

  return (
    <>
      <section aria-labelledby="forecast-heading" className="panel">
        <h2 id="forecast-heading" className="sr-only">
          Forecast
        </h2>
        {selected === null ? (
          <NoForecastAccount />
        ) : (
          <>
            <AccountPicker
              charted={data.charted}
              selected={all ? null : selected}
              hrefFor={(id) => `/?account=${id}`}
              allHref={`/?account=${ALL}`}
            />
            <HomeChart householdId={householdId} data={data} selected={all ? "all" : selected} />
          </>
        )}
      </section>
      <div className="split">
        <section aria-labelledby="attention-heading" className="panel">
          <h2 id="attention-heading">Needs attention</h2>
          <NeedsAttention
            attention={needsAttention(data.forecast, data.input)}
            questions={payments.questions}
            differ={differ}
            rates={rates}
            banks={banks}
          />
        </section>
        <section aria-labelledby="next-heading" className="panel">
          <h2 id="next-heading">Next 7 days</h2>
          <NextDays items={upcoming(data.forecast, data.input)} />
        </section>
      </div>
    </>
  );
}
