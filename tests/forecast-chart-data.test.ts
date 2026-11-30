import { describe, expect, it } from "vitest";
import { chartData, totalStats } from "@/features/forecast/chart-data";
import { buildForecast, type AccountSeries } from "@/features/forecast/engine";
import type { PastDay } from "@/features/forecast/past";
import { forecastInput, TODAY } from "./helpers/forecast-fixtures";

// The fixture household on Nov 14, 2026. Every figure is made up.
const series = (id: string, days = 5): AccountSeries => {
  const found = buildForecast({ ...forecastInput(), days }).accounts.find((a): a is AccountSeries => a.kind === "forecast" && a.account.id === id);
  if (!found) throw new Error(`no series for ${id}`);
  return found;
};
const past = (date: string, closing: bigint): PastDay => ({ date, closing, from: "saved", transactions: [] });

describe("chartData", () => {
  it("puts one account's known past before its forecast", () => {
    const spend = series("spend");
    const data = chartData([{ series: spend, past: [past("2026-11-12", 150000n), past("2026-11-13", 160000n)] }], TODAY);
    expect(data.dates.slice(0, 3)).toEqual(["2026-11-12", "2026-11-13", spend.days[0].date]);
    expect(data.lines[0].closings.slice(0, 3)).toEqual([150000, 160000, Number(spend.days[0].closing)]);
    expect(data).toMatchObject({ firstForecast: 2, today: data.dates.indexOf(TODAY) });
    expect(data.lines[0]).toMatchObject({ id: "spend", cushion: spend.cushion === null ? null : Number(spend.cushion) });
    expect(data.total).toEqual(data.lines[0].closings);
  });

  it("lines accounts up on one run of dates, with a total only where all are known", () => {
    const spend = series("spend");
    const savings = series("savings");
    // Savings' balance is from Nov 10, so its forecast starts on the 11th; Spend is first known on the 12th.
    const data = chartData(
      [
        { series: spend, past: [past("2026-11-12", 150000n), past("2026-11-13", 160000n)] },
        { series: savings, past: [] },
      ],
      TODAY,
    );
    expect(data.dates[0]).toBe("2026-11-11");
    expect(data.firstForecast).toBe(0);
    expect(data.lines.map((l) => l.closings[0])).toEqual([null, 50000]);
    expect(data.total.slice(0, 2)).toEqual([null, 200000]);
    const at = data.dates.indexOf(TODAY);
    expect(data.total[at]).toBe((data.lines[0].closings[at] as number) + (data.lines[1].closings[at] as number));
    expect(data.dates[data.dates.length - 1]).toBe(spend.days[spend.days.length - 1].date);
  });

  it("refuses to chart nothing", () => {
    expect(() => chartData([], TODAY)).toThrow(RangeError);
  });
});

describe("totalStats", () => {
  it("gives today's total and its lowest point within the days asked for", () => {
    const data = chartData([{ series: series("spend", 120), past: [past("2026-11-13", -999999n)] }], TODAY);
    const closings = data.lines[0].closings as number[];
    const window = closings.slice(data.today, data.today + 30);
    const stats = totalStats(data, 30);
    expect(stats.today).toBe(closings[data.today]);
    // The past day's huge negative is before today, so it never counts.
    expect(stats.lowest?.cents).toBe(Math.min(...window));
    expect(totalStats(data, 120).lowest?.cents).toBe(Math.min(...closings.slice(data.today)));
  });
});
