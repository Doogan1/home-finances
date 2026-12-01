import { scaleTicks } from "@/features/forecast/chart";
import type { Cents } from "@/lib/cents";

/**
 * Where to draw the Spending page's donut and trend columns. Coordinates are
 * ordinary numbers (drawing, not money); figures stay whole cents. Pure.
 */

export type DonutInput = { key: string; label: string; total: Cents };
export type DonutSlice = DonutInput & {
  path: string;
  share: number;
  /** 1 to 6: the --series-N colour; 0: Other, drawn neutral. */
  color: number;
};
export type DonutSize = { radius: number; inner: number };

export const DONUT_SIZE: DonutSize = { radius: 80, inner: 52 };
export const DONUT_SLICES = 6;
export const OTHER_KEY = "OTHER_GROUPS";

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * The largest six groups with money spent, then everything else as Other.
 * Groups at or below zero (more refunds than spending) are left out: a share
 * of a whole has no room for them. Drawn clockwise from the top in a square of
 * side 2 × radius.
 */
export function donutSlices(groups: readonly DonutInput[], size: DonutSize = DONUT_SIZE): DonutSlice[] {
  const positive = [...groups].filter((g) => g.total > 0n).sort((a, b) => (a.total === b.total ? 0 : a.total > b.total ? -1 : 1));
  const top = positive.slice(0, DONUT_SLICES);
  const rest = positive.slice(DONUT_SLICES);
  const parts: (DonutInput & { color: number })[] = top.map((g, i) => ({ ...g, color: i + 1 }));
  if (rest.length > 0) parts.push({ key: OTHER_KEY, label: "Other", total: rest.reduce((t, g) => t + g.total, 0n), color: 0 });
  const whole = parts.reduce((t, g) => t + g.total, 0n);
  if (whole === 0n) return [];

  let start = 0;
  return parts.map((part) => {
    const share = Number(part.total) / Number(whole);
    const end = start + share;
    const path = annulus(start, end, size);
    start = end;
    return { ...part, share, path };
  });
}

/** A ring segment between two fractions of a turn; a whole turn is drawn as two halves. */
function annulus(from: number, to: number, { radius, inner }: DonutSize): string {
  if (to - from >= 0.9999) return `${annulus(0, 0.5, { radius, inner })} ${annulus(0.5, 1, { radius, inner })}`;
  const point = (r: number, turn: number) => {
    const angle = turn * 2 * Math.PI;
    return `${round(radius + r * Math.sin(angle))} ${round(radius - r * Math.cos(angle))}`;
  };
  const large = to - from > 0.5 ? 1 : 0;
  return [
    `M${point(radius, from)}`,
    `A${radius} ${radius} 0 ${large} 1 ${point(radius, to)}`,
    `L${point(inner, to)}`,
    `A${inner} ${inner} 0 ${large} 0 ${point(inner, from)}`,
    "Z",
  ].join(" ");
}

export type ColumnsSize = { width: number; height: number; padding: number };
export const COLUMNS_SIZE: ColumnsSize = { width: 600, height: 160, padding: 8 };

export type TrendGeometry = {
  columns: { month: string; total: Cents; x: number; y: number; width: number; height: number }[];
  ticks: { y: number; cents: Cents }[];
  baseY: number;
};

/** One column per month from zero; a month at or below zero has no height. */
export function trendColumns(points: readonly { month: string; total: Cents }[], size: ColumnsSize = COLUMNS_SIZE): TrendGeometry {
  const top = points.reduce((max, p) => (p.total > max ? p.total : max), 0n);
  const high = top > 0n ? top : 100n;
  const plot = size.height - 2 * size.padding;
  const baseY = size.height - size.padding;
  const y = (cents: Cents) => round(baseY - (Number(cents) / Number(high)) * plot);
  const slot = (size.width - 2 * size.padding) / Math.max(points.length, 1);
  const width = round(slot * 0.62);
  return {
    columns: points.map((p, i) => {
      const height = p.total > 0n ? round(baseY - y(p.total)) : 0;
      return { month: p.month, total: p.total, x: round(size.padding + i * slot + (slot - width) / 2), y: round(baseY - height), width, height };
    }),
    ticks: scaleTicks(0n, high).map((cents) => ({ y: y(cents), cents })),
    baseY,
  };
}
