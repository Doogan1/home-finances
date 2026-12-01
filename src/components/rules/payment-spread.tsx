import { compactMoney, money } from "@/components/forecast/money";
import { DISTRIBUTION_DAYS, type AmountBin, type Distribution } from "@/features/payments/distribution";
import { TYPICAL_OF } from "@/features/payments/layer";
import { formatIsoDate } from "@/features/rules/summary";
import type { Cents } from "@/lib/cents";

/**
 * For a rule whose amount varies: how its real payments spread out. A
 * histogram (the estimate's last six in the accent colour, earlier ones grey,
 * a dashed line at the estimate) beside plain statistics. Drawn on the server:
 * nothing here moves.
 */

/** Each bar is this wide in the drawing, with a gap of GAP inside it. */
const BAR = 10;
const GAP = 1.5;
const HEIGHT = 100;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function binLabel(bin: AmountBin): string {
  return bin.from === bin.to ? money(bin.from) : `${compactMoney(bin.from)} to ${compactMoney(bin.to)}`;
}

function binTitle(bin: AmountBin): string {
  const count = bin.recent + bin.older;
  const used = bin.recent > 0 ? ` (${bin.recent} used by the estimate)` : "";
  return `${binLabel(bin)}: ${plural(count, "payment")}${used}`;
}

/** Where `cents` falls across the bins, as a fraction of the width. */
function across(bins: readonly AmountBin[], cents: Cents): number {
  const from = bins[0].from;
  const to = bins[bins.length - 1].to;
  if (to === from) return 0.5;
  const fraction = Number(cents - from) / Number(to - from);
  return Math.min(1, Math.max(0, fraction));
}

export function PaymentSpread({ distribution, estimate }: { distribution: Distribution; estimate: Cents | null }) {
  const { amounts, stats, bins } = distribution;
  if (amounts.length === 0) return null;
  if (!stats) {
    return (
      <p className="muted">
        So far: {amounts.map((a, i) => (
          <span key={i}>
            {i > 0 && (i === amounts.length - 1 ? " and " : ", ")}
            {money(a.cents)} on {formatIsoDate(a.date)}
          </span>
        ))}
        .
      </p>
    );
  }

  const tallest = Math.max(...bins.map((b) => b.recent + b.older));
  const width = bins.length * BAR;
  const y = (count: number) => (count / tallest) * (HEIGHT - 4);
  const marker = estimate === null ? null : across(bins, estimate);
  const older = amounts.some((a) => !a.recent);
  const summary =
    `Histogram of ${plural(stats.count, "payment")} from ${money(stats.low)} to ${money(stats.high)}` +
    (estimate === null ? "." : `; the estimate, ${money(estimate)}, is marked.`);

  return (
    <figure className="spread" aria-labelledby="spread-heading">
      <div className="spread-chart">
        <h3 id="spread-heading">Its payments over the past year</h3>
        <div className="spread-plot">
          <svg viewBox={`0 0 ${width} ${HEIGHT}`} preserveAspectRatio="none" role="img" aria-label={summary}>
            <line className="spread-base" x1={0} x2={width} y1={HEIGHT} y2={HEIGHT} vectorEffect="non-scaling-stroke" />
            {bins.map((bin, index) => {
              const x = index * BAR + GAP / 2;
              const recent = y(bin.recent);
              const all = y(bin.recent + bin.older);
              return (
                <g key={`${bin.from}`}>
                  <title>{binTitle(bin)}</title>
                  {bin.recent > 0 && <rect className="spread-recent" x={x} width={BAR - GAP} y={HEIGHT - recent} height={recent} />}
                  {bin.older > 0 && <rect className="spread-older" x={x} width={BAR - GAP} y={HEIGHT - all} height={all - recent} />}
                </g>
              );
            })}
            {marker !== null && (
              <line className="spread-marker" x1={marker * width} x2={marker * width} y1={0} y2={HEIGHT} vectorEffect="non-scaling-stroke" />
            )}
          </svg>
          {bins.map((bin, index) => {
            const count = bin.recent + bin.older;
            if (count === 0) return null;
            return (
              <span
                key={`${bin.from}`}
                className="spread-count"
                aria-hidden="true"
                style={{ left: `${((index + 0.5) / bins.length) * 100}%`, bottom: `${(y(count) / HEIGHT) * 100}%` }}
              >
                {count}
              </span>
            );
          })}
        </div>
        <div className="spread-axis" aria-hidden="true">
          {bins[0].from === bins[bins.length - 1].to ? (
            <span className="spread-axis-only">{money(bins[0].from)}</span>
          ) : (
            <>
              <span>{compactMoney(bins[0].from)}</span>
              <span>{compactMoney(bins[bins.length - 1].to)}</span>
            </>
          )}
        </div>
        <figcaption>
          <ul className="spread-legend">
            <li>
              <span className="spread-key spread-key-recent" /> Last {Math.min(TYPICAL_OF, amounts.length)}, which the estimate uses
            </li>
            {older && (
              <li>
                <span className="spread-key spread-key-older" /> Earlier, up to {DISTRIBUTION_DAYS} days back
              </li>
            )}
            {estimate !== null && (
              <li>
                <span className="spread-key spread-key-marker" /> Estimate {money(estimate)}
              </li>
            )}
          </ul>
        </figcaption>
      </div>
      <dl className="spread-stats" aria-label="Payment statistics">
        <div>
          <dt>Payments</dt>
          <dd>{stats.count}</dd>
        </div>
        <div>
          <dt>Median</dt>
          <dd>{money(stats.median)}</dd>
        </div>
        <div>
          <dt>Average</dt>
          <dd>{money(stats.mean)}</dd>
        </div>
        <div>
          <dt>Typical spread</dt>
          <dd>±{money(stats.spread)}</dd>
        </div>
        <div>
          <dt>Lowest</dt>
          <dd>{money(stats.low)}</dd>
        </div>
        <div>
          <dt>Highest</dt>
          <dd>{money(stats.high)}</dd>
        </div>
      </dl>
    </figure>
  );
}
