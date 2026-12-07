"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { postJson } from "../post-json";

type Mark = { status: "PAID" | "SKIPPED"; label: string };

/** "I paid it" / "Skip it" on Home: sets only that date's status, keeping the rest of its edit. */
export function MarkButtons({ ruleId, scheduledOn, marks }: { ruleId: string; scheduledOn: string; marks: readonly Mark[] }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function mark(status: Mark["status"]) {
    setSaving(true);
    setError(null);
    const result = await postJson(`/api/rules/${ruleId}/occurrences/${scheduledOn}/mark`, { status });
    setSaving(false);
    if (!result.ok) return setError(result.message);
    router.refresh();
  }

  return (
    <span className="actions">
      {marks.map((m) => (
        <button key={m.status} type="button" disabled={saving} onClick={() => mark(m.status)}>
          {m.label}
        </button>
      ))}
      {error && (
        <span role="alert" className="form-error">
          {error}
        </span>
      )}
    </span>
  );
}
