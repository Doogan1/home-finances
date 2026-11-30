"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "../post-json";

/** Switches a card-payment bill between paying the statement balance and paying the minimum. */
export function StatementAmountForm({ ruleId, choice }: { ruleId: string; choice: "BALANCE" | "MINIMUM" }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const next = choice === "BALANCE" ? "MINIMUM" : "BALANCE";

  async function change() {
    setSaving(true);
    setError(null);
    const result = await postJson(`/api/rules/${ruleId}/update`, { statementAmount: next });
    setSaving(false);
    if (!result.ok) return setError(result.message);
    router.refresh();
  }

  return (
    <p className="actions">
      <button type="button" onClick={change} disabled={saving}>
        {next === "MINIMUM" ? "Pay the minimum instead" : "Pay the statement balance instead"}
      </button>
      {error && (
        <span role="alert" className="form-error">
          {error}
        </span>
      )}
    </p>
  );
}
