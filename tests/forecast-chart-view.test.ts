import { describe, expect, it } from "vitest";
import { linesGeometry } from "@/features/forecast/chart";
import { clampView, dayAt, matchingRange, panView, rangeView, viewHolding, zoomView } from "@/features/forecast/chart-view";

// 30 past days and 365 ahead: 395 days, today at index 30.
const TOTAL = 395;
const TODAY = 30;

describe("the chart's view", () => {
  it("opens on the known past plus three months, and the quick choices reach further", () => {
    expect(rangeView(TODAY, 90, TOTAL)).toEqual({ start: 0, span: 120 });
    expect(rangeView(TODAY, 365, TOTAL)).toEqual({ start: 0, span: 395 });
    expect(matchingRange({ start: 0, span: 212 }, TODAY, TOTAL)?.label).toBe("6 months");
    expect(matchingRange({ start: 5, span: 212 }, TODAY, TOTAL)).toBeNull();
  });

  it("never leaves the chart or zooms closer than two weeks", () => {
    expect(clampView({ start: -10, span: 5 }, TOTAL)).toEqual({ start: 0, span: 14 });
    expect(clampView({ start: 390, span: 1000 }, TOTAL)).toEqual({ start: 0, span: 395 });
    expect(clampView({ start: 390, span: 60 }, TOTAL)).toEqual({ start: 335, span: 60 });
    // A chart shorter than two weeks shows all of itself.
    expect(clampView({ start: 3, span: 2 }, 9)).toEqual({ start: 0, span: 9 });
  });

  it("zooms about the day under the pointer", () => {
    // Day 60 is half way across a 120-day view; after zooming in it still is.
    expect(zoomView({ start: 0, span: 120 }, 2, 0.5, TOTAL)).toEqual({ start: 30, span: 60 });
    expect(zoomView({ start: 30, span: 60 }, 0.5, 0.5, TOTAL)).toEqual({ start: 0, span: 120 });
    // Anchored at the left edge, the first day stays put.
    expect(zoomView({ start: 100, span: 90 }, 1.5, 0, TOTAL)).toEqual({ start: 100, span: 60 });
    // Zooming out at the end of the chart stops at its last day.
    expect(zoomView({ start: 335, span: 60 }, 0.25, 0.5, TOTAL)).toEqual({ start: 155, span: 240 });
  });

  it("moves along without changing how much is shown, stopping at either end", () => {
    expect(panView({ start: 0, span: 120 }, 30, TOTAL)).toEqual({ start: 30, span: 120 });
    expect(panView({ start: 0, span: 120 }, -30, TOTAL)).toEqual({ start: 0, span: 120 });
    expect(panView({ start: 250, span: 120 }, 90, TOTAL)).toEqual({ start: 275, span: 120 });
  });

  it("follows a chosen day that is out of view, and finds the day under a point", () => {
    const view = { start: 30, span: 60 };
    expect(viewHolding(view, 45, TOTAL)).toBe(view);
    expect(viewHolding(view, 10, TOTAL)).toEqual({ start: 10, span: 60 });
    expect(viewHolding(view, 90, TOTAL)).toEqual({ start: 31, span: 60 });
    expect(dayAt(view, 0, 0.0125)).toBe(30);
    expect(dayAt(view, 0.5, 0.0125)).toBe(60);
    expect(dayAt(view, 1, 0.0125)).toBe(89);
  });
});

describe("linesGeometry", () => {
  const SMALL = { width: 308, height: 108, padding: 4 };
  const dates = ["2026-11-29", "2026-11-30", "2026-12-01"];

  it("draws each line as steps on one scale that includes zero, with gaps where nothing is known", () => {
    const geometry = linesGeometry(
      dates,
      [
        { key: "spend", values: [10000n, 5000n, 20000n] },
        { key: "savings", values: [null, 15000n, null] },
      ],
      1,
      SMALL,
    );
    // $0 to $200 across 100 pixels; each day is 100 wide.
    expect(geometry.paths).toEqual([
      { key: "spend", d: "M4 54 H104 V79 H204 V4 H304" },
      { key: "savings", d: "M104 29 H204" },
    ]);
    expect(geometry).toMatchObject({ zeroY: 104, todayX: 104, months: [{ x: 204, date: "2026-12-01" }] });
    expect(geometry.points[1]).toEqual({ x: 154, ys: [79, 29] });
    expect(geometry.points[0].ys).toEqual([54, null]);
    expect(geometry.ticks.map((t) => t.cents)).toEqual([0n, 5000n, 10000n, 15000n, 20000n]);
  });

  it("fits the scale to the lines it is given, and copes with none", () => {
    const one = linesGeometry(dates, [{ key: "debt", values: [-5000n, -5000n, -10000n] }], 0, SMALL);
    expect(one).toMatchObject({ zeroY: 4, todayX: null });
    expect(one.paths[0].d).toBe("M4 54 H104 V54 H204 V104 H304");
    expect(linesGeometry(dates, [], 0, SMALL)).toMatchObject({ paths: [], zeroY: 104 });
  });
});
