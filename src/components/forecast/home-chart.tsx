import { chartData, totalStats } from "@/features/forecast/chart-data";
import { CHART_DAYS } from "@/features/forecast/chart-view";
import { buildForecast, FORECAST_DAYS, type AccountSeries } from "@/features/forecast/engine";
import { loadPast, type HouseholdForecast } from "@/features/forecast/page-data";
import type { PastDay } from "@/features/forecast/past";
import { PAST_CHART_DAYS } from "@/features/forecast/past-queries";
import { formatIsoDate } from "@/features/rules/summary";
import { BalanceChart } from "./balance-chart";
import { ForecastStats } from "./forecast-stats";
import { money, signedMoney } from "./money";

type Ready = Extract<HouseholdForecast, { ready: true }>;

/** A past day tells the chart's read-out what really moved: up to three transactions, by bill name when matched. */
const NOTES_SHOWN = 3;
function pastNotes(day: PastDay): string[] {
  const notes = day.transactions.slice(0, NOTES_SHOWN).map((t) => `${t.ruleName ?? t.payee} ${signedMoney(t.cents)}`);
  if (day.transactions.length > NOTES_SHOWN) notes.push(`${day.transactions.length - NOTES_SHOWN} more`);
  return notes;
}

/**
 * Home's chart and the figures above it, for one account or for all of them.
 * The chart runs a year ahead on its own forecast (same inputs, longer window);
 * the figures, like the rest of Home, keep the forecast's 90 days.
 */
export async function HomeChart({ householdId, data, selected }: { householdId: string; data: Ready; selected: AccountSeries | "all" }) {
  const long = buildForecast({ ...data.input, days: CHART_DAYS }).accounts.filter((a): a is AccountSeries => a.kind === "forecast");
  const wanted = selected === "all" ? long : long.filter((a) => a.account.id === selected.account.id);
  const accounts = await Promise.all(
    wanted.map(async (series) => ({ series, past: await loadPast(householdId, data, series, PAST_CHART_DAYS) })),
  );
  const chart = chartData(accounts, data.today);

  if (selected === "all") {
    const stats = totalStats(chart, FORECAST_DAYS);
    return (
      <>
        <dl className="stats">
          {stats.today !== null && (
            <div className="stat-lead">
              <dt>All accounts, end of today</dt>
              <dd>{money(BigInt(stats.today))}</dd>
            </div>
          )}
          {stats.lowest && (
            <div className={stats.lowest.cents < 0 ? "stat-negative" : undefined}>
              <dt>Lowest total, {formatIsoDate(stats.lowest.date)}</dt>
              <dd>{money(BigInt(stats.lowest.cents))}</dd>
            </div>
          )}
        </dl>
        <BalanceChart
          key="all"
          name="All accounts"
          dates={chart.dates}
          firstForecast={chart.firstForecast}
          today={chart.today}
          series={chart.lines}
          total={chart.total}
          caption={stats.lowest ? `Lowest total ${money(BigInt(stats.lowest.cents))} on ${formatIsoDate(stats.lowest.date)}` : "All accounts"}
        />
      </>
    );
  }

  const [{ series, past }] = accounts;
  const notes = [
    ...past.map(pastNotes),
    ...series.days.map((day) => day.items.map((item) => `${item.occurrence.ruleName} ${signedMoney(item.cents)}`)),
  ];
  const { lowest, cushion } = selected;
  return (
    <>
      <ForecastStats series={selected} today={data.today} />
      <BalanceChart
        key={selected.account.id}
        name={selected.account.name}
        dates={chart.dates}
        firstForecast={chart.firstForecast}
        today={chart.today}
        series={chart.lines}
        notes={notes}
        caption={`Lowest ${money(lowest.cents)} on ${formatIsoDate(lowest.date)}${cushion !== null ? ` · cushion ${money(cushion)}` : ""}`}
      />
    </>
  );
}
