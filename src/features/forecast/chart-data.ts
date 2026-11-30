import type { IsoDate } from "@/lib/calendar-date";
import type { Cents } from "@/lib/cents";
import type { AccountSeries } from "./engine";
import type { PastDay } from "./past";

/**
 * What the balance chart is given: a run of dates and, for each account, its
 * end-of-day balance on each (the known past, then the forecast). Pure.
 * Balances are whole cents as plain numbers, because they cross to the browser
 * for drawing; no arithmetic is done on them there beyond comparing.
 */

export type ChartAccount = { series: AccountSeries; past: readonly PastDay[] };
export type ChartLineData = { id: string; name: string; closings: (number | null)[]; cushion: number | null };
export type ChartData = {
  dates: IsoDate[];
  /** The index of the first day that is forecast for every account. */
  firstForecast: number;
  /** The index of today. */
  today: number;
  lines: ChartLineData[];
  /** Every account added up, on the days all of them are known. */
  total: (number | null)[];
};

const firstDate = (account: ChartAccount) => account.past[0]?.date ?? account.series.days[0].date;

/**
 * The accounts side by side on one run of dates, from the earliest day any of
 * them is known to the end of the forecast (they all end on the same day).
 */
export function chartData(accounts: readonly ChartAccount[], today: IsoDate): ChartData {
  if (accounts.length === 0) throw new RangeError("A chart needs at least one account");
  const start = accounts.map(firstDate).reduce((min, date) => (date < min ? date : min));
  const dates = [...new Set(accounts.flatMap((a) => [...a.past.map((d) => d.date), ...a.series.days.map((d) => d.date)]))]
    .filter((date) => date >= start)
    .sort();
  const index = new Map(dates.map((date, i) => [date, i]));

  const lines = accounts.map(({ series, past }) => {
    const closings: (number | null)[] = dates.map(() => null);
    const put = (date: IsoDate, closing: Cents) => {
      const at = index.get(date);
      if (at !== undefined) closings[at] = Number(closing);
    };
    for (const day of past) put(day.date, day.closing);
    for (const day of series.days) put(day.date, day.closing);
    return { id: series.account.id, name: series.account.name, closings, cushion: series.cushion === null ? null : Number(series.cushion) };
  });

  const forecastFrom = accounts.map((a) => a.series.days[0].date).reduce((min, date) => (date < min ? date : min));
  return {
    dates,
    firstForecast: index.get(forecastFrom) ?? 0,
    today: index.get(today) ?? 0,
    lines,
    total: dates.map((_, i) => lines.reduce<number | null>((sum, line) => (sum === null || line.closings[i] === null ? null : sum + (line.closings[i] as number)), 0)),
  };
}

export type TotalStats = { today: number | null; lowest: { date: IsoDate; cents: number } | null };

/** The total today, and its lowest point from today through the next `days - 1` days. */
export function totalStats(data: ChartData, days: number): TotalStats {
  let lowest: TotalStats["lowest"] = null;
  for (let i = data.today; i < Math.min(data.dates.length, data.today + days); i++) {
    const value = data.total[i];
    if (value !== null && (lowest === null || value < lowest.cents)) lowest = { date: data.dates[i], cents: value };
  }
  return { today: data.total[data.today] ?? null, lowest };
}
