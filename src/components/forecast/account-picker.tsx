import Link from "next/link";
import type { AccountSeries } from "@/features/forecast/engine";

/**
 * One forecast account at a time: the chosen one in bold, the others as links.
 * Hidden with only one. Where a page can show them together, `allHref` adds
 * "All accounts" (chosen when `selected` is null).
 */
export function AccountPicker({
  charted,
  selected,
  hrefFor,
  allHref,
}: {
  charted: readonly AccountSeries[];
  selected: AccountSeries | null;
  hrefFor: (accountId: string) => string;
  allHref?: string;
}) {
  if (charted.length < 2) return null;
  return (
    <nav aria-label="Accounts in the forecast" className="pills">
      {charted.map((a) =>
        a === selected ? (
          <strong key={a.account.id} className="pill" aria-current="true">
            {a.account.name}
          </strong>
        ) : (
          <Link key={a.account.id} className="pill" href={hrefFor(a.account.id)}>
            {a.account.name}
          </Link>
        ),
      )}
      {allHref !== undefined &&
        (selected === null ? (
          <strong className="pill" aria-current="true">
            All accounts
          </strong>
        ) : (
          <Link className="pill" href={allHref}>
            All accounts
          </Link>
        ))}
    </nav>
  );
}
