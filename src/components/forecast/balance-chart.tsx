"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CHART_SIZE, chartGeometry, linesGeometry, type ChartDay } from "@/features/forecast/chart";
import {
  RANGES,
  ZOOM_STEP,
  clampView,
  dayAt,
  matchingRange,
  panView,
  rangeView,
  viewHolding,
  zoomView,
  type ChartView,
} from "@/features/forecast/chart-view";
import { formatIsoDate } from "@/features/rules/summary";
import type { IsoDate } from "@/lib/calendar-date";
import { compactMoney, money } from "./money";

/**
 * The balance chart: real balances before today (when known), then the
 * forecast, for one account or for several on one scale. Drawn in the browser
 * so it can be zoomed and moved; the page sends plain numbers (whole cents) and
 * the geometry is the same tested code the server used to run.
 *
 * One finger (or the mouse) reads a day. Two fingers pinch to zoom and slide to
 * move; so do the buttons, Ctrl+scroll, and + and - on the keyboard.
 */

export type ChartSeries = {
  id: string;
  name: string;
  /** End-of-day balances in whole cents, one per day; null where nothing is known. */
  closings: readonly (number | null)[];
  /** The balance below which the account warns, in whole cents. */
  cushion: number | null;
};

export type BalanceChartProps = {
  /** What the chart is of: an account's name, or "All accounts". */
  name: string;
  dates: readonly IsoDate[];
  /** The index of the first forecast day (today, or the day after the latest balance). */
  firstForecast: number;
  /** The index of today, where the keyboard starts. */
  today: number;
  /** One account, or several (then `total` is drawn too). */
  series: readonly ChartSeries[];
  total?: readonly (number | null)[];
  /** What moves each day, already worded; shown when one account is charted. */
  notes?: readonly (readonly string[])[];
  /** Said under the chart before its dates, such as the lowest point. */
  caption: string;
};

const monthLabel = (date: string) =>
  new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
const cents = (value: number) => BigInt(value);
const EDGE = CHART_SIZE.padding / CHART_SIZE.width;
const TOTAL = "total";
/** Lines beyond the sixth reuse the colours with a dash. */
const COLOURS = 6;
const KEY_STEPS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, PageUp: -7, PageDown: 7 };

type Drawn = {
  ticks: { y: number; cents: bigint }[];
  months: { x: number; date: IsoDate }[];
  todayX: number | null;
  zeroY: number;
  /** For each day in view: its x, and the y of each line shown (by key). */
  points: { x: number; ys: Map<string, number> }[];
  body: React.ReactNode;
};

export function BalanceChart({ name, dates, firstForecast, today, series, total, notes, caption }: BalanceChartProps) {
  const days = dates.length;
  // The page gives each chart its own key, so a different account starts afresh; the clamps cover a chart whose days change under it.
  const [rawView, setView] = useState<ChartView>(() => rangeView(today, RANGES[0].days, days));
  const [rawPicked, setPicked] = useState<number | null>(null);
  const view = clampView(rawView, days);
  const picked = rawPicked === null ? null : Math.min(rawPicked, days - 1);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const surface = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, number>());
  const gesture = useRef<{ view: ChartView; distance: number; middle: number } | null>(null);
  const several = series.length > 1;
  const { width, height } = CHART_SIZE;
  const end = view.start + view.span;

  const lines = useMemo(() => {
    const accounts = series.map((s, i) => ({ key: s.id, name: s.name, values: s.closings, tone: `chart-s${(i % COLOURS) + 1}${i >= COLOURS ? " chart-dashed" : ""}` }));
    return several && total ? [...accounts, { key: TOTAL, name: "Total", values: total, tone: "chart-total" }] : accounts;
  }, [series, several, total]);
  const shown = useMemo(() => lines.filter((line) => !hidden.has(line.key)), [lines, hidden]);

  const drawn = useMemo<Drawn>(() => {
    const inView = dates.slice(view.start, end);
    if (!several) {
      const only = series[0];
      const chartDays: ChartDay[] = inView.map((date, i) => {
        const closing = only.closings[view.start + i] ?? 0;
        return {
          date,
          closing: cents(closing),
          belowZero: closing < 0,
          belowCushion: only.cushion !== null && closing < only.cushion,
          past: view.start + i < firstForecast,
        };
      });
      const g = chartGeometry(chartDays, only.cushion === null ? null : cents(only.cushion));
      return {
        ticks: g.ticks,
        months: g.months,
        todayX: g.todayX,
        zeroY: g.zeroY,
        points: g.points.map((p) => ({ x: p.x, ys: new Map([[only.id, p.y]]) })),
        body: (
          <>
            {g.area !== "" && <path d={g.area} className="chart-area" />}
            {g.bands.map((band) => (
              <rect key={band.x} x={band.x} y={0} width={band.width} height={height} className={band.kind === "below_zero" ? "chart-band-zero" : "chart-band-cushion"} />
            ))}
            {g.cushionY !== null && <line x1={0} x2={width} y1={g.cushionY} y2={g.cushionY} className="chart-cushion" />}
            {g.pastPath !== null && <path d={g.pastPath} className="chart-line chart-line-past" />}
            {g.path !== "" && <path d={g.path} className="chart-line" />}
          </>
        ),
      };
    }
    const g = linesGeometry(
      inView,
      shown.map((line) => ({ key: line.key, values: line.values.slice(view.start, end).map((v) => (v === null ? null : cents(v))) })),
      firstForecast - view.start,
    );
    return {
      ticks: g.ticks,
      months: g.months,
      todayX: g.todayX,
      zeroY: g.zeroY,
      points: g.points.map((p) => ({ x: p.x, ys: new Map(shown.flatMap((line, i) => (p.ys[i] === null ? [] : [[line.key, p.ys[i] as number] as const]))) })),
      body: g.paths.map((path, i) => <path key={path.key} d={path.d} className={`chart-line ${shown[i].tone}`} />),
    };
  }, [dates, view.start, end, several, series, shown, firstForecast, height, width]);

  // Ctrl+scroll (and a trackpad pinch, which arrives the same way) zooms; a sideways scroll moves along.
  useEffect(() => {
    const node = surface.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY);
      if (!event.ctrlKey && !sideways) return;
      event.preventDefault();
      const box = node.getBoundingClientRect();
      const anchor = box.width === 0 ? 0.5 : Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
      setView((current) =>
        event.ctrlKey ? zoomView(current, Math.exp(-event.deltaY * 0.01), anchor, days) : panView(current, (event.deltaX / Math.max(box.width, 1)) * current.span, days),
      );
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [days]);

  const fractionOf = (clientX: number, node: HTMLElement) => {
    const box = node.getBoundingClientRect();
    return box.width === 0 ? 0 : (clientX - box.left) / box.width;
  };

  function twoFingers(node: HTMLElement) {
    const [a, b] = [...pointers.current.values()].map((x) => fractionOf(x, node));
    return { distance: Math.max(Math.abs(a - b), 0.02), middle: (a + b) / 2 };
  }

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    pointers.current.set(event.pointerId, event.clientX);
    if (pointers.current.size === 2) gesture.current = { view, ...twoFingers(event.currentTarget) };
    else if (pointers.current.size === 1) setPicked(dayAt(view, fractionOf(event.clientX, event.currentTarget), EDGE));
  }

  function onPointerMove(event: React.PointerEvent<HTMLDivElement>) {
    const held = pointers.current.has(event.pointerId);
    if (held) pointers.current.set(event.pointerId, event.clientX);
    const started = gesture.current;
    if (started && pointers.current.size === 2) {
      // Pinch about the point between the fingers, then slide with it.
      const now = twoFingers(event.currentTarget);
      const zoomed = zoomView(started.view, now.distance / started.distance, started.middle, days);
      setView(panView(zoomed, (started.middle - now.middle) * zoomed.span, days));
      return;
    }
    if (pointers.current.size <= 1 && (held || event.pointerType === "mouse")) {
      setPicked(dayAt(view, fractionOf(event.clientX, event.currentTarget), EDGE));
    }
  }

  function onPointerEnd(event: React.PointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    if (pointers.current.size < 2) gesture.current = null;
  }

  function choose(index: number) {
    const next = Math.min(days - 1, Math.max(0, index));
    setPicked(next);
    setView((current) => viewHolding(current, next, days));
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === "+" || event.key === "=") setView((current) => zoomView(current, ZOOM_STEP, 0.5, days));
    else if (event.key === "-" || event.key === "_") setView((current) => zoomView(current, 1 / ZOOM_STEP, 0.5, days));
    else if (event.key === "Home") choose(0);
    else if (event.key === "End") choose(days - 1);
    else if (event.key in KEY_STEPS) choose(picked === null ? today : picked + KEY_STEPS[event.key]);
    else return;
    event.preventDefault();
  }

  const across = (x: number) => (x / width) * 100;
  const down = (y: number) => (y / height) * 100;
  const balanceOn = (key: string, index: number) => lines.find((line) => line.key === key)?.values[index] ?? null;
  const visible = picked !== null && picked >= view.start && picked < end ? drawn.points[picked - view.start] : null;
  const range = matchingRange(view, today, days);
  const first = formatIsoDate(dates[view.start]);
  const last = formatIsoDate(dates[end - 1]);
  const pickedText =
    picked === null
      ? "No day chosen"
      : `${formatIsoDate(dates[picked])}: ${shown
          .flatMap((line) => {
            const value = balanceOn(line.key, picked);
            return value === null ? [] : [several ? `${line.name} ${money(cents(value))}` : money(cents(value))];
          })
          .join(", ")}`;

  return (
    <figure className="chart">
      <div className="chart-controls">
        <div className="pills" role="group" aria-label="How far ahead">
          {RANGES.map((choice) => (
            <button
              key={choice.days}
              type="button"
              className="pill"
              aria-pressed={range?.days === choice.days}
              onClick={() => setView(rangeView(today, choice.days, days))}
            >
              {choice.label}
            </button>
          ))}
        </div>
        <div className="chart-zoom" role="group" aria-label="Zoom and move">
          <button type="button" aria-label="Earlier" disabled={view.start === 0} onClick={() => setView((v) => panView(v, -v.span / 4, days))}>
            ‹
          </button>
          <button type="button" aria-label="Zoom out" disabled={view.span === days} onClick={() => setView((v) => zoomView(v, 1 / ZOOM_STEP, 0.5, days))}>
            −
          </button>
          <button type="button" aria-label="Zoom in" disabled={zoomView(view, ZOOM_STEP, 0.5, days).span === view.span} onClick={() => setView((v) => zoomView(v, ZOOM_STEP, 0.5, days))}>
            +
          </button>
          <button type="button" aria-label="Later" disabled={end === days} onClick={() => setView((v) => panView(v, v.span / 4, days))}>
            ›
          </button>
        </div>
      </div>
      <div className="chart-frame">
        <div className="chart-axis" aria-hidden="true">
          {drawn.ticks.map((tick) => (
            <span key={String(tick.cents)} style={{ top: `${down(tick.y)}%` }}>
              {compactMoney(tick.cents)}
            </span>
          ))}
        </div>
        <div className={drawn.months.length > 6 ? "chart-plot chart-months-many" : "chart-plot"}>
          <div className="chart-canvas">
            <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={`${name}: end-of-day balance, ${first} to ${last}`}>
              {drawn.ticks.map((tick) => (
                <line key={String(tick.cents)} x1={0} x2={width} y1={tick.y} y2={tick.y} className="chart-grid" />
              ))}
              {drawn.months.map((month) => (
                <line key={month.date} x1={month.x} x2={month.x} y1={0} y2={height} className="chart-month" />
              ))}
              <line x1={0} x2={width} y1={drawn.zeroY} y2={drawn.zeroY} className="chart-zero" />
              {drawn.todayX !== null && <line x1={drawn.todayX} x2={drawn.todayX} y1={0} y2={height} className="chart-today" />}
              {drawn.body}
            </svg>
            {visible && (
              <>
                <span className="chart-cursor" style={{ left: `${across(visible.x)}%` }} aria-hidden="true" />
                {shown.map((line) => {
                  const y = visible.ys.get(line.key);
                  return y === undefined ? null : (
                    <span key={line.key} className={`chart-dot ${several ? line.tone : ""}`} style={{ left: `${across(visible.x)}%`, top: `${down(y)}%` }} aria-hidden="true" />
                  );
                })}
              </>
            )}
            <div
              ref={surface}
              className="chart-pick"
              role="slider"
              tabIndex={0}
              aria-label="Day"
              aria-valuemin={0}
              aria-valuemax={days - 1}
              aria-valuenow={picked ?? today}
              aria-valuetext={pickedText}
              onKeyDown={onKeyDown}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerEnd}
              onPointerCancel={onPointerEnd}
            />
          </div>
          <p className="chart-readout">
            {picked === null ? (
              <span className="muted">Tap or drag on the chart to see a day. Pinch, or use the buttons, to zoom.</span>
            ) : (
              <>
                <strong>{formatIsoDate(dates[picked])}</strong>{" "}
                {shown.map((line) => {
                  const value = balanceOn(line.key, picked);
                  if (value === null) return null;
                  return (
                    <span key={line.key} className="chart-readout-balance">
                      {several && <span className="chart-readout-name">{line.name} </span>}
                      {money(cents(value))}{" "}
                    </span>
                  );
                })}
                {picked < firstForecast && <span className="muted"> · actual</span>}
                {!several && (notes?.[picked]?.length ?? 0) > 0 && <span className="muted"> · {notes?.[picked].join(" · ")}</span>}
              </>
            )}
          </p>
          {drawn.months.map((month) => (
            <span key={month.date} className="chart-label" style={{ left: `${across(month.x)}%` }} aria-hidden="true">
              {monthLabel(month.date)}
            </span>
          ))}
        </div>
      </div>
      {several && (
        <ul className="chart-legend" aria-label="Lines">
          {lines.map((line) => (
            <li key={line.key}>
              <button
                type="button"
                aria-pressed={!hidden.has(line.key)}
                onClick={() =>
                  setHidden((current) => {
                    const next = new Set(current);
                    if (!next.delete(line.key)) next.add(line.key);
                    return next;
                  })
                }
              >
                <span className={`chart-swatch ${line.tone}`} aria-hidden="true" />
                {line.name}
              </button>
            </li>
          ))}
        </ul>
      )}
      <figcaption>
        {caption} · {first} to {last}
        {drawn.todayX !== null && <> · {several ? "left of the dashed line is what happened" : "grey is what happened, green from the dashed line is the forecast"}</>}
      </figcaption>
    </figure>
  );
}
