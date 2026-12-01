import Link from "next/link";
import { compactMoney, money } from "@/components/forecast/money";
import { DONUT_SIZE, trendColumns, type DonutSlice } from "@/features/spending/chart";
import { monthLabel, type Month } from "@/features/spending/period";
import type { AccountTotal, Slice } from "@/features/spending/report";
import type { Cents } from "@/lib/cents";

/**
 * The Spending page's pictures, drawn on the server (nothing here moves):
 * the donut of shares, the ranked bars split by account, and the six-month
 * columns. Each picture also says its figures in text for screen readers.
 *
 * Colours: a category keeps one hue (`--series-N`, from its place in the
 * donut; past six, neutral). Accounts are told apart by shades of that hue, in
 * the same order everywhere, so the two never compete.
 */

export type AccountShade = { id: string; label: string; shade: number };

// Light enough apart to tell, dark enough that a lone account's bar still reads.
const SHADES = [1, 0.6, 0.4, 0.28];
export const shadeFor = (index: number) => SHADES[Math.min(index, SHADES.length - 1)];

export const seriesClass = (color: number) => (color > 0 ? `spend-c${color}` : "spend-c0");

/** Whole dollars, for the donut's middle: "$1,595". */
export const wholeDollars = (cents: Cents) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Number(cents) / 100);

const percent = (share: number) => `${Math.round(share * 100)}%`;

export function SpendingDonut({ slices, total, caption }: { slices: readonly DonutSlice[]; total: Cents; caption: string }) {
  if (slices.length === 0) return null;
  const side = DONUT_SIZE.radius * 2;
  return (
    <figure className="spend-donut" aria-label={caption}>
      <div className="spend-donut-ring">
        <svg viewBox={`0 0 ${side} ${side}`} role="img" aria-label={slices.map((s) => `${s.label} ${percent(s.share)}`).join(", ")}>
          {slices.map((s) => (
            <path key={s.key} d={s.path} className={seriesClass(s.color)} />
          ))}
        </svg>
        <p className="spend-donut-total" aria-hidden="true">
          <span>{wholeDollars(total)}</span>
        </p>
      </div>
      <figcaption>
        <ul className="spend-legend">
          {slices.map((s) => (
            <li key={s.key}>
              <span className={`spend-dot ${seriesClass(s.color)}`} aria-hidden="true" />
              {s.label} <span className="muted">{percent(s.share)}</span>
            </li>
          ))}
        </ul>
      </figcaption>
    </figure>
  );
}

/** How a figure moved since the month before: up (more spent) is the warning colour. */
export function Change({ total, previous }: { total: Cents; previous: Cents }) {
  if (previous === total) return <span className="spend-change muted">no change</span>;
  if (previous <= 0n) return <span className="spend-change muted">new</span>;
  const diff = total - previous;
  const pct = Math.round((Math.abs(Number(diff)) / Number(previous)) * 100);
  return diff > 0n ? (
    <span className="spend-change spend-up" title={`${money(previous)} before`}>
      ▲ {pct}%<span className="sr-only"> more</span>
    </span>
  ) : (
    <span className="spend-change spend-down" title={`${money(previous)} before`}>
      ▼ {pct}%<span className="sr-only"> less</span>
    </span>
  );
}

function SplitBar({ byAccount, total, widest, color, shades }: { byAccount: readonly AccountTotal[]; total: Cents; widest: Cents; color: number; shades: ReadonlyMap<string, AccountShade> }) {
  const width = total > 0n && widest > 0n ? (Number(total) / Number(widest)) * 100 : 0;
  const positive = byAccount.filter((a) => a.total > 0n);
  const sum = positive.reduce((t, a) => t + a.total, 0n);
  // Bars list accounts in their fixed order, so shades line up from row to row.
  const ordered = [...positive].sort((a, b) => (shades.get(a.accountId)?.shade ?? 0) > (shades.get(b.accountId)?.shade ?? 0) ? -1 : 1);
  return (
    <span className="spend-bar" aria-hidden="true">
      <span className={`spend-bar-fill ${seriesClass(color)}`} style={{ width: `${width}%` }}>
        {ordered.map((a) => (
          <span
            key={a.accountId}
            className="spend-seg"
            style={{ width: `${(Number(a.total) / Number(sum)) * 100}%`, opacity: shades.get(a.accountId)?.shade ?? 1 }}
          />
        ))}
      </span>
    </span>
  );
}

export function CategoryList({
  label,
  rows,
  colors,
  hrefFor,
  shades,
  split,
}: {
  label: string;
  rows: readonly Slice[];
  colors: ReadonlyMap<string, number>;
  hrefFor: (key: string) => string | null;
  shades: ReadonlyMap<string, AccountShade>;
  /** Say each row's per-account amounts (the all-accounts view). */
  split: boolean;
}) {
  const widest = rows.reduce((max, r) => (r.total > max ? r.total : max), 0n);
  return (
    <ol className="spend-list" aria-label={label}>
      {rows.map((row) => {
        const href = hrefFor(row.key);
        const color = colors.get(row.key) ?? 0;
        return (
          <li key={row.key} className="spend-row">
            <span className="spend-name">
              <span className={`spend-dot ${seriesClass(color)}`} aria-hidden="true" />
              {href ? <Link href={href}>{row.label}</Link> : row.label}
            </span>
            <span className="spend-amount">{money(row.total)}</span>
            <Change total={row.total} previous={row.previous} />
            <SplitBar byAccount={row.byAccount} total={row.total} widest={widest} color={color} shades={shades} />
            {split && row.byAccount.length > 0 && (
              <span className="spend-accounts">
                {row.byAccount.map((a, i) => (
                  <span key={a.accountId}>
                    {i > 0 && " · "}
                    {shades.get(a.accountId)?.label ?? "Account"} {money(a.total)}
                  </span>
                ))}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function AccountLegend({ shades }: { shades: readonly AccountShade[] }) {
  if (shades.length < 2) return null;
  return (
    <ul className="spend-legend spend-legend-accounts" aria-label="Accounts in the bars">
      {shades.map((s) => (
        <li key={s.id}>
          <span className="spend-swatch" style={{ opacity: s.shade }} aria-hidden="true" />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

export function SpendingTrend({ points, caption, current }: { points: readonly { month: Month; total: Cents }[]; caption: string; current: Month }) {
  const geometry = trendColumns(points);
  const { width, height } = { width: 600, height: 160 };
  return (
    <figure className="spend-trend" aria-label={caption}>
      <div className="spend-trend-plot">
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" role="img" aria-label={points.map((p) => `${monthLabel(p.month)} ${money(p.total)}`).join(", ")}>
          {geometry.ticks.map((t) => (
            <line key={String(t.cents)} x1={0} x2={width} y1={t.y} y2={t.y} className="spend-gridline" />
          ))}
          {geometry.columns.map((c) => (
            <rect key={c.month} x={c.x} y={c.y} width={c.width} height={c.height} rx={3} className={c.month === current ? "spend-col spend-col-now" : "spend-col"} />
          ))}
        </svg>
        {geometry.ticks.map((t) => (
          <span key={String(t.cents)} className="spend-tick" style={{ top: `${(t.y / height) * 100}%` }} aria-hidden="true">
            {compactMoney(t.cents)}
          </span>
        ))}
      </div>
      <ol className="spend-trend-labels" aria-hidden="true">
        {geometry.columns.map((c) => (
          <li key={c.month}>
            <span>{monthLabel(c.month, "short")}</span>
            <span className="muted">{compactMoney(c.total)}</span>
          </li>
        ))}
      </ol>
    </figure>
  );
}
