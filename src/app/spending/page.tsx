import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { money } from "@/components/forecast/money";
import {
  AccountLegend,
  CategoryList,
  Change,
  SpendingDonut,
  SpendingTrend,
  shadeFor,
  type AccountShade,
} from "@/components/spending/spending-charts";
import { getPlaidEnvironment } from "@/features/plaid/environment";
import { maskAccount } from "@/features/plaid/format";
import { formatIsoDate } from "@/features/rules/summary";
import { detailedLabel, primaryLabel } from "@/features/spending/categories";
import { donutSlices } from "@/features/spending/chart";
import { addMonths, monthLabel, monthOf, parseSpendingQuery, spendingHref, type SpendingQuery } from "@/features/spending/period";
import { loadSpending, type SpendAccount } from "@/features/spending/queries";
import { requireHouseholdOrRedirect } from "@/lib/auth/household";
import { todayIn } from "@/lib/calendar-date";
import { getDb } from "@/lib/db";

export const metadata: Metadata = { title: "Spending · Home Finances" };

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function SpendingPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main>
      <h1>Spending</h1>
      <Suspense fallback={<p className="muted">Loading…</p>}>
        <Spending searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

const accountName = (a: SpendAccount) => `${a.name}${a.mask ? ` ${maskAccount(a.mask)}` : ""}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

async function Spending({ searchParams }: { searchParams: SearchParams }) {
  const { householdId } = await requireHouseholdOrRedirect();
  const db = getDb();
  const { timeZone } = await db.household.findUniqueOrThrow({ where: { id: householdId }, select: { timeZone: true } });
  const today = todayIn(timeZone ?? "UTC");
  const asked = parseSpendingQuery(await searchParams, today);
  const { report, query, accounts, privateAccounts } = await loadSpending(db, householdId, getPlaidEnvironment(), asked, today);
  const href = (change: Partial<SpendingQuery>) => spendingHref(query, change, today);

  if (accounts.length === 0) {
    return (
      <section className="notice">
        <p>
          Spending is worked out from your connected banks&apos; transactions, and none are saved yet.{" "}
          <Link href="/connections">Connect a bank</Link>, then sync on <Link href="/transactions">Transactions</Link>.
        </p>
        {privateAccounts.length > 0 && <PrivateNote accounts={privateAccounts} />}
      </section>
    );
  }

  // Shades go only to the accounts with spending in view, in the accounts' fixed order.
  const inView = new Set(report.groups.flatMap((g) => g.byAccount.map((a) => a.accountId)));
  const shades: AccountShade[] = accounts
    .filter((a) => inView.has(a.id))
    .map((a, i) => ({ id: a.id, label: accountName(a), shade: shadeFor(i) }));
  const shadeMap = new Map(accounts.map((a) => [a.id, shades.find((s) => s.id === a.id) ?? { id: a.id, label: accountName(a), shade: 1 }] as const));
  const allAccounts = query.accountId === null;
  const chosenAccount = accounts.find((a) => a.id === query.accountId) ?? null;

  // The donut and the list show the groups, or the chosen group's categories.
  const group = query.category ? report.groups.find((g) => g.key === query.category) : undefined;
  const rows = query.category ? report.details : report.groups;
  const slices = donutSlices(rows);
  const colors = new Map(slices.map((s) => [s.key, s.color] as const));
  const shownTotal = query.category ? (group?.total ?? 0n) : report.total;
  const detail = query.detail ? report.details.find((d) => d.key === query.detail) : undefined;
  const focus = detail ?? group;
  const focusLabel = detail ? detail.label : group ? group.label : query.category ? primaryLabel(query.category) : "All spending";
  const previousLabel = report.sameDays ? `${monthLabel(addMonths(query.month, -1))}, same days` : monthLabel(addMonths(query.month, -1));
  const allUncategorized = report.countedCount > 0 && report.uncategorizedCount === report.countedCount;

  return (
    <>
      <div className="page-head spend-head">
        <nav className="spend-months" aria-label="Month">
          <Link className="pill" href={href({ month: addMonths(query.month, -1) })} aria-label="Previous month">
            ‹
          </Link>
          <strong className="spend-month">{monthLabel(query.month)}</strong>
          {query.month < monthOf(today) ? (
            <Link className="pill" href={href({ month: addMonths(query.month, 1) })} aria-label="Next month">
              ›
            </Link>
          ) : (
            <span className="pill spend-off" aria-hidden="true">
              ›
            </span>
          )}
        </nav>
      </div>

      <nav className="pills spend-accounts-nav" aria-label="Accounts">
        {allAccounts ? (
          <strong className="pill" aria-current="true">
            All accounts
          </strong>
        ) : (
          <Link className="pill" href={href({ accountId: null })}>
            All accounts
          </Link>
        )}
        {accounts.map((a) =>
          a.id === query.accountId ? (
            <strong key={a.id} className="pill" aria-current="true">
              {accountName(a)}
            </strong>
          ) : (
            <Link key={a.id} className="pill" href={href({ accountId: a.id })}>
              {accountName(a)}
            </Link>
          ),
        )}
        {privateAccounts.map((a) => (
          <span key={a.id} className="pill spend-off" title="Private: balance only, so its spending is not included">
            {accountName(a)} · balance only
          </span>
        ))}
      </nav>

      {allUncategorized && (
        <p className="notice">
          These transactions have no categories yet. Categories arrive with the next sync (nightly, or <strong>Sync now</strong> on{" "}
          <Link href="/transactions">Transactions</Link>).
        </p>
      )}

      <section className="spend-top" aria-label="Totals">
        <dl className="stats">
          <div className="stat-lead">
            <dt>{chosenAccount ? `Spent on ${accountName(chosenAccount)}` : "Spent"}</dt>
            <dd>{money(report.total)}</dd>
          </div>
          <div>
            <dt>vs {previousLabel}</dt>
            <dd>
              {money(report.previousTotal)} <Change total={report.total} previous={report.previousTotal} />
            </dd>
          </div>
          <div>
            <dt>Refunds</dt>
            <dd>{money(report.refunds)}</dd>
          </div>
        </dl>
        <p className="muted spend-note">
          Card payments, transfers between accounts and income are left out.
          {report.pendingCount > 0 && ` Includes ${plural(report.pendingCount, "pending transaction")}.`}
        </p>
      </section>

      {query.category && (
        <nav className="spend-crumbs" aria-label="Category">
          <Link href={href({ category: null })}>All categories</Link>
          <span aria-hidden="true"> › </span>
          {detail ? <Link href={href({ detail: null })}>{primaryLabel(query.category)}</Link> : <strong>{primaryLabel(query.category)}</strong>}
          {detail && (
            <>
              <span aria-hidden="true"> › </span>
              <strong>{detail.label}</strong>
            </>
          )}
        </nav>
      )}

      {rows.length === 0 ? (
        <p className="muted">Nothing was spent {query.category ? `on ${primaryLabel(query.category)} ` : ""}in {monthLabel(query.month)}.</p>
      ) : (
        <div className="spend-grid">
          <SpendingDonut slices={slices} total={shownTotal} caption={query.category ? `${primaryLabel(query.category)} by category` : "Spending by category"} />
          <section className="spend-categories" aria-labelledby="spend-categories-heading">
            <h2 id="spend-categories-heading">{query.category ? primaryLabel(query.category) : "By category"}</h2>
            {allAccounts && <AccountLegend shades={shades} />}
            <CategoryList
              label="Categories"
              rows={rows}
              colors={colors}
              shades={shadeMap}
              split={allAccounts && accounts.length > 1}
              hrefFor={(key) => {
                // A group opens its categories; a category opens its transactions ("Not specified" has no page of its own).
                if (!query.category) return href({ category: key });
                return key.startsWith(`${query.category}_`) && key !== query.detail ? href({ detail: key }) : null;
              }}
            />
          </section>
        </div>
      )}

      {focus && allAccounts && (
        <section aria-labelledby="by-account-heading">
          <h2 id="by-account-heading">{focusLabel} by account</h2>
          <div className="panel panel-flush">
            <table className="table" aria-label={`${focusLabel} by account`}>
              <thead>
                <tr>
                  <th>Account</th>
                  <th className="num">{monthLabel(query.month)}</th>
                </tr>
              </thead>
              <tbody>
                {focus.byAccount.map((a) => (
                  <tr key={a.accountId}>
                    <td>
                      <Link href={href({ accountId: a.accountId })}>{shadeMap.get(a.accountId)?.label ?? "Account"}</Link>
                    </td>
                    <td className="num">{money(a.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {query.category && report.transactions.length > 0 && (
        <section aria-labelledby="spend-transactions-heading">
          <h2 id="spend-transactions-heading">
            {focusLabel} in {monthLabel(query.month)}
          </h2>
          <div className="panel panel-flush">
            <table className="table stack" aria-label="Transactions">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Payee</th>
                  <th>Category</th>
                  <th>Account</th>
                  <th className="num">Amount</th>
                </tr>
              </thead>
              <tbody>
                {report.transactions.map((t) => (
                  <tr key={t.id}>
                    <td className="c-sub">{formatIsoDate(t.date)}</td>
                    <td className="c-main">
                      <Link href={`/transactions/${t.id}`}>{t.merchantName ?? t.description}</Link>
                      {t.pending && <span className="chip chip-warn">Pending</span>}
                    </td>
                    <td className="c-note">{t.category.detailed ? detailedLabel(t.category.detailed) : "Not specified"}</td>
                    <td className="c-sub2">{shadeMap.get(t.accountId)?.label ?? "Account"}</td>
                    <td className={t.amount < 0n ? "num c-amt money-in" : "num c-amt"}>
                      {t.amount < 0n ? `${money(-t.amount)} back` : money(t.amount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted">Open a transaction to put it in another category, or every transaction from its payee.</p>
        </section>
      )}

      <section aria-labelledby="spend-trend-heading">
        <h2 id="spend-trend-heading">{focusLabel}, last six months</h2>
        <SpendingTrend points={report.trend} current={query.month} caption={`${focusLabel}, last six months`} />
        {query.month === monthOf(today) && <p className="muted spend-note">{monthLabel(query.month)} so far.</p>}
      </section>

      {privateAccounts.length > 0 && <PrivateNote accounts={privateAccounts} />}
    </>
  );
}

function PrivateNote({ accounts }: { accounts: readonly SpendAccount[] }) {
  return (
    <p className="muted spend-note">
      Not included: {accounts.map(accountName).join(", ")} (private: balance only, so no transactions are kept).
    </p>
  );
}
