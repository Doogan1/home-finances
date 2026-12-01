import type { OccurrenceStatus } from "@/features/forecast/occurrences";
import { formatIsoDate } from "@/features/rules/summary";

export const STATUS_LABELS: Record<OccurrenceStatus, string> = { PLANNED: "Planned", CONFIRMED: "Confirmed", PAID: "Paid", SKIPPED: "Skipped" };

/** Nothing for Planned (the usual case); a chip for the rest. */
export function StatusChip({ status }: { status: OccurrenceStatus }) {
  return status === "PLANNED" ? null : <span className="chip chip-muted">{STATUS_LABELS[status]}</span>;
}

/** The hover text for an amount: where it came from when it is not a confirmed one. */
export function amountTitle(occurrence: { estimate: boolean; statementDate?: string; ratePercent?: string }): string | undefined {
  if (occurrence.estimate && occurrence.ratePercent) return `Estimate: interest at ${occurrence.ratePercent}% on the projected balance`;
  if (occurrence.estimate) return "Estimate";
  if (occurrence.statementDate) return `From the card statement of ${formatIsoDate(occurrence.statementDate)}`;
  return undefined;
}
