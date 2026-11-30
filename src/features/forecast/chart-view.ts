/**
 * Which stretch of the chart's days is in view, and how zooming and moving
 * change it. A view is a first day (an index into the chart's days) and a
 * number of days. Pure: the chart component only applies these.
 */

export type ChartView = { start: number; span: number };

/** How far ahead the chart's own forecast runs. Home's warnings keep the forecast's 90 days. */
export const CHART_DAYS = 365;
/** The closest the chart zooms in. */
export const MIN_SPAN = 14;
/** One press of a zoom button; a move button shifts a quarter of the view. */
export const ZOOM_STEP = 1.5;

export type RangeChoice = { label: string; days: number };
/** The quick choices: this many days ahead of today (whatever past is known comes with them). */
export const RANGES: readonly RangeChoice[] = [
  { label: "3 months", days: 90 },
  { label: "6 months", days: 182 },
  { label: "1 year", days: CHART_DAYS },
];

/** A whole-day view that fits inside `total` days and is never narrower than MIN_SPAN (or the whole chart, if that is shorter). */
export function clampView(view: ChartView, total: number): ChartView {
  const span = Math.round(Math.min(total, Math.max(Math.min(MIN_SPAN, total), view.span)));
  const start = Math.round(Math.min(total - span, Math.max(0, view.start)));
  return { start, span };
}

/** Everything from the chart's first day (the known past) to `days` days from today. */
export function rangeView(todayIndex: number, days: number, total: number): ChartView {
  return clampView({ start: 0, span: todayIndex + days }, total);
}

/** The quick choice the view matches exactly, if any. */
export function matchingRange(view: ChartView, todayIndex: number, total: number): RangeChoice | null {
  return RANGES.find((r) => {
    const range = rangeView(todayIndex, r.days, total);
    return range.start === view.start && range.span === view.span;
  }) ?? null;
}

/**
 * Zoom by `factor` (above 1 zooms in), keeping the day under `anchor` (0 at the
 * view's left edge, 1 at its right) where it is.
 */
export function zoomView(view: ChartView, factor: number, anchor: number, total: number): ChartView {
  const span = clampView({ start: 0, span: view.span / factor }, total).span;
  const held = view.start + anchor * view.span;
  return clampView({ start: held - anchor * span, span }, total);
}

/** Move by `days` (positive is later). */
export function panView(view: ChartView, days: number, total: number): ChartView {
  return clampView({ start: view.start + days, span: view.span }, total);
}

/** The view shifted just enough to hold day `index`. */
export function viewHolding(view: ChartView, index: number, total: number): ChartView {
  if (index < view.start) return clampView({ start: index, span: view.span }, total);
  if (index >= view.start + view.span) return clampView({ start: index - view.span + 1, span: view.span }, total);
  return view;
}

/** The day under a point `fraction` of the way across a plot whose side padding is `edge` of its width. */
export function dayAt(view: ChartView, fraction: number, edge: number): number {
  const across = (fraction - edge) / (1 - 2 * edge);
  return view.start + Math.min(view.span - 1, Math.max(0, Math.floor(across * view.span)));
}
