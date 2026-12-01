"use client";

import { apyPercent } from "@/features/forecast/interest";

const RATE = /^\d{1,2}(\.\d{1,4})?$/;

/** The APY a typed rate gives, or null while the text is not a rate the server would take. */
export function apyFor(text: string): string | null {
  const value = text.trim();
  return RATE.test(value) && Number(value) > 0 && Number(value) <= 25 ? apyPercent(value) : null;
}

/** "Interest rate %": what the bank calls the interest rate (not the APY), with the APY it gives. */
export function RateField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const apy = apyFor(value);
  return (
    <label>
      Interest rate % <span className="muted">(the bank&apos;s interest rate, not the APY)</span>
      <input name="ratePercent" inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} required />
      {apy && <span className="muted">≈ {apy}% APY</span>}
    </label>
  );
}
