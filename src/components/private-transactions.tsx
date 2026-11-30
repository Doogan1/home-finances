"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "./post-json";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * "Keep transactions private" on one account from a connected bank. Private
 * means balance only: the balance still comes from the bank and still feeds the
 * forecast, but transactions are not saved. Both directions explain what will
 * happen, and nothing is sent until the person confirms.
 */
export function PrivateTransactions({
  account,
  isPrivate,
  saved,
}: {
  account: { id: string; label: string };
  isPrivate: boolean;
  saved: { transactions: number; payments: number };
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setWorking(true);
    setError(null);
    const result = await postJson<unknown>(`/api/accounts/${account.id}/privacy`, { private: !isPrivate });
    setWorking(false);
    if (!result.ok) return setError(result.message);
    setConfirming(false);
    router.refresh();
  }

  const lost =
    saved.transactions === 0
      ? "No transactions are saved for it yet."
      : `The ${plural(saved.transactions, "transaction", "transactions")} already saved for it will be deleted` +
        (saved.payments > 0 ? `, and ${plural(saved.payments, "bill payment", "bill payments")} matched to them will be unmatched.` : ".");

  return (
    <div>
      {confirming ? (
        <div className="confirm">
          {isPrivate ? (
            <p>
              <strong>Show transactions for {account.label} again?</strong> The next sync downloads its past transactions
              from the bank again, and new ones are saved from then on. Everyone who signs in will see them.
            </p>
          ) : (
            <>
              <p>
                <strong>Keep transactions for {account.label} private?</strong> Its balance still comes from the bank and
                still counts in the forecast, but its transactions are no longer saved or shown to anyone. Bills paid
                from it can&apos;t be matched to their payments.
              </p>
              <p className="muted">{lost}</p>
            </>
          )}
          <button type="button" disabled={working} onClick={save}>
            {working ? "Saving…" : isPrivate ? "Yes, show them" : "Yes, keep private"}
          </button>{" "}
          <button type="button" disabled={working} onClick={() => setConfirming(false)}>
            Cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          aria-label={isPrivate ? `Show transactions for ${account.label}` : `Keep transactions for ${account.label} private`}
          onClick={() => {
            setError(null);
            setConfirming(true);
          }}
        >
          {isPrivate ? "Show transactions again…" : "Keep transactions private…"}
        </button>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </div>
  );
}
