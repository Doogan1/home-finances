"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "../post-json";

/**
 * Autopay or manual, for a bill: pressed means the bank pays it by itself and
 * Home never lists it as due; not pressed means it is paid by hand, and Home
 * lists it from two weeks before it is due until it is paid.
 */
export function PayModeToggle({ ruleId, ruleName, autopay }: { ruleId: string; ruleName: string; autopay: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function toggle() {
    setSaving(true);
    setError(null);
    const result = await postJson(`/api/rules/${ruleId}/update`, { payMode: autopay ? "MANUAL" : "AUTOPAY" });
    setSaving(false);
    if (!result.ok) return setError(result.message);
    router.refresh();
  }

  return (
    <span className="actions">
      <button type="button" className="toggle" aria-pressed={autopay} aria-label={`${ruleName} is paid by autopay`} disabled={saving} onClick={toggle}>
        {autopay ? "Autopay" : "Manual"}
      </button>
      {error && (
        <span role="alert" className="form-error">
          {error}
        </span>
      )}
    </span>
  );
}
