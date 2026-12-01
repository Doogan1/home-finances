"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { TAXONOMY } from "@/features/spending/categories";
import { postJson } from "../post-json";

/**
 * Puts a transaction in another category, optionally every transaction from
 * its payee too; or goes back to Plaid's category.
 */
export function CategoryForm({
  transactionId,
  payee,
  current,
  canReset,
}: {
  transactionId: string;
  payee: string;
  /** The detailed code in use now, if any. */
  current: string | null;
  /** True when the person's choice or a payee rule is in use. */
  canReset: boolean;
}) {
  const router = useRouter();
  const [detailed, setDetailed] = useState(current ?? "");
  const [rememberPayee, setRememberPayee] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save(choice: string | null) {
    setSaving(true);
    setError(null);
    const result = await postJson(`/api/transactions/${transactionId}/category`, { detailed: choice, rememberPayee });
    setSaving(false);
    if (!result.ok) return setError(result.message);
    router.refresh();
  }

  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        if (detailed) void save(detailed);
      }}
    >
      <label>
        Category
        <select value={detailed} onChange={(event) => setDetailed(event.target.value)} required>
          {!current && <option value="">Choose a category…</option>}
          {TAXONOMY.map((group) => (
            <optgroup key={group.primary} label={group.label}>
              {group.details.map((d) => (
                <option key={d.code} value={d.code}>
                  {d.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      <label className="checkbox">
        <input type="checkbox" checked={rememberPayee} onChange={(event) => setRememberPayee(event.target.checked)} /> Always use this for{" "}
        {payee}
      </label>
      <p className="actions">
        <button type="submit" disabled={saving || !detailed}>
          Save category
        </button>
        {canReset && (
          <button type="button" disabled={saving} onClick={() => void save(null)}>
            Use Plaid&apos;s category
          </button>
        )}
        {error && (
          <span role="alert" className="form-error">
            {error}
          </span>
        )}
      </p>
    </form>
  );
}
