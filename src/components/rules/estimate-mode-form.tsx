"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import type { RuleKind } from "@/features/rules/versions";
import { postJson } from "../post-json";
import { RateField } from "./rate-field";

type Mode = "FIXED" | "VARIES" | "RATE";

/**
 * Switches a bill or income between a fixed amount and one that follows its
 * real payments; an income can also earn interest at a rate on its account's
 * balance (savings interest), which needs the rate.
 */
export function EstimateModeForm({ ruleId, kind, mode, ratePercent = null }: { ruleId: string; kind: RuleKind; mode: Mode; ratePercent?: string | null }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [rateOpen, setRateOpen] = useState(false);
  const [rate, setRate] = useState(ratePercent ?? "");
  const next = mode === "FIXED" ? "VARIES" : "FIXED";

  async function change(body: { estimateMode: Mode; ratePercent?: string }) {
    setSaving(true);
    setError(null);
    const result = await postJson(`/api/rules/${ruleId}/update`, body);
    setSaving(false);
    if (!result.ok) return setError(result.message);
    setRateOpen(false);
    router.refresh();
  }

  const alert = error && (
    <span role="alert" className="form-error">
      {error}
    </span>
  );

  if (rateOpen) {
    return (
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          void change({ estimateMode: "RATE", ratePercent: rate });
        }}
      >
        <p className="muted">Each day&apos;s balance earns the rate ÷ 365, added up and paid on this income&apos;s dates.</p>
        <RateField value={rate} onChange={setRate} />
        {alert}
        <div className="actions">
          <button type="submit" disabled={saving}>
            Use this rate
          </button>
          <button type="button" onClick={() => setRateOpen(false)}>
            Cancel
          </button>
        </div>
      </form>
    );
  }

  return (
    <p className="actions">
      <button type="button" onClick={() => change({ estimateMode: next })} disabled={saving}>
        {next === "VARIES" ? "Let the amount vary" : "Keep the amount fixed"}
      </button>
      {kind === "INCOME" && mode !== "RATE" && (
        <button type="button" onClick={() => setRateOpen(true)} disabled={saving}>
          Earns interest at a rate
        </button>
      )}
      {alert}
    </p>
  );
}
