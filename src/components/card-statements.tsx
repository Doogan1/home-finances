"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { PlaidLinkButton } from "./plaid-link";
import { postJson } from "./plaid-api";

/**
 * Card statements (Plaid Liabilities) for one connection with a credit card.
 * Off until the person turns them on, because Plaid charges a monthly fee per
 * connection from the first statement fetched. Turning on opens Link in update
 * mode so the bank can allow it; nothing is linked again.
 */
export function CardStatements({
  connectionId,
  wanted,
  checkedAt,
  errorCode,
  plaidConfigured,
}: {
  connectionId: string;
  wanted: boolean;
  /** Already formatted for display, or null when never fetched. */
  checkedAt: string | null;
  errorCode: string | null;
  plaidConfigured: boolean;
}) {
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function stop() {
    setWorking(true);
    setError(null);
    const result = await postJson<unknown>(`/api/plaid/connections/${connectionId}/statements/stop`, {});
    setWorking(false);
    if (!result.ok) return setError(result.message);
    setConfirming(false);
    router.refresh();
  }

  const ask = plaidConfigured && (
    <PlaidLinkButton
      startUrl={`/api/plaid/connections/${connectionId}/statements`}
      label="Get card statements"
      doneText="Card statements on."
    />
  );

  return (
    <div className="card-statements">
      <h3>Card statements</h3>
      {wanted ? (
        <>
          <p>
            On: the card payment uses the posted statement.{" "}
            <span className="muted">{checkedAt ? `Checked ${checkedAt}.` : "Not fetched yet; the next sync fetches them."}</span>
          </p>
          {errorCode === "consent_required" && <p className="notice notice-warn">The bank needs your OK first.</p>}
          {errorCode !== null && errorCode !== "consent_required" && (
            <p className="notice notice-warn">The last fetch failed; the next sync tries again.</p>
          )}
          {errorCode === "consent_required" && ask}
          {confirming ? (
            <div className="confirm">
              <p>
                Stop fetching statements? Card payments go back to their estimates. Plaid&apos;s fee for this connection only
                ends when it is disconnected.
              </p>
              <button type="button" disabled={working} onClick={stop}>
                {working ? "Stopping…" : "Yes, stop"}
              </button>{" "}
              <button type="button" disabled={working} onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => setConfirming(true)}>
              Stop statements…
            </button>
          )}
        </>
      ) : (
        <>
          {errorCode === "not_supported" ? (
            <p className="muted">This bank doesn&apos;t provide card statements through Plaid.</p>
          ) : (
            <p className="muted">
              Off. Turn on to use each posted statement for the card payment instead of an estimate. The bank asks for your
              OK; Plaid then charges a monthly fee for this connection.
            </p>
          )}
          {ask}
        </>
      )}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
    </div>
  );
}
