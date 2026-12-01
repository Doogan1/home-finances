import { money } from "@/components/forecast/money";
import { apyPercent, type InterestRow } from "@/features/forecast/interest";
import { formatIsoDate } from "@/features/rules/summary";

/** A rate as the page shows it: two decimals and a percent sign. */
const percent = (value: number) => `${value.toFixed(2)}%`;

function difference(row: InterestRow): string {
  if (row.inferred === null || row.stated === null) return "";
  const gap = row.inferred - Number(row.stated);
  const text = Math.abs(gap).toFixed(2);
  return text === "0.00" ? "0.00 pts" : `${gap < 0 ? "−" : "+"}${text} pts`;
}

/**
 * For an income that earns interest at a rate: the stated rate and its APY, and
 * the rate each matched credit works out to on the balances of the days it
 * covers, so a change of rate at the bank shows up here.
 */
export function InterestRatePanel({ stated, rows, accountName }: { stated: string | null; rows: readonly InterestRow[] | null; accountName: string }) {
  const latest = rows?.[0];
  return (
    <section aria-labelledby="interest-heading">
      <h2 id="interest-heading">Interest rate</h2>
      <p>
        {stated ? (
          <>
            <strong>
              {stated}% · {apyPercent(stated)}% APY
            </strong>{" "}
            on {accountName}&apos;s balance, each day&apos;s balance earning the rate ÷ 365.
          </>
        ) : (
          <>No rate yet.</>
        )}{" "}
        {latest?.inferred != null && <>Last credit: {percent(latest.inferred)}.</>}
      </p>
      {rows === null ? (
        <p className="muted">The account has no forecast, so its credits can&apos;t be checked.</p>
      ) : rows.length === 0 ? (
        <p className="muted">No interest credits matched yet.</p>
      ) : (
        <div className="panel panel-flush">
          <table className="table stack" aria-label="Interest credits">
            <thead>
              <tr>
                <th>Period</th>
                <th className="num">Interest</th>
                <th className="num">Average balance</th>
                <th className="num">Works out to</th>
                <th className="num">Difference</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.scheduledOn}>
                  <td className="c-main">
                    {formatIsoDate(row.from)} – {formatIsoDate(row.to)}
                  </td>
                  <td className="num c-amt">{money(row.cents)}</td>
                  {row.inferred === null || row.average === null ? (
                    <td className="c-sub muted" colSpan={3}>
                      Not enough balance history
                    </td>
                  ) : (
                    <>
                      <td className="num c-sub">{money(row.average)}</td>
                      <td className="num c-side">{percent(row.inferred)}</td>
                      <td className="num c-note">{difference(row)}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
