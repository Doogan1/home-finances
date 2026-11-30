import type { RuleStatement } from "@/features/forecast/occurrences";
import { ruleOccurrences } from "@/features/rules/recurrence";
import { splitAmount, SplitError } from "@/features/rules/splits";
import type { StoredVersion } from "@/features/rules/versions";
import { addDays, type IsoDate } from "@/lib/calendar-date";
import { fromCents, toCents, type Cents } from "@/lib/cents";

/**
 * Which date of a card-payment bill a posted card statement fills in, and with
 * what. Pure: the queries read statements, this decides.
 */

/** A payment may be scheduled a little after the due date and still be that cycle's. */
export const DUE_GRACE_DAYS = 7;
/** With no due date, a statement covers the bill's first date in this many days. */
export const NO_DUE_WINDOW_DAYS = 35;

export type StatementAmountChoice = "BALANCE" | "MINIMUM";

/** One stored statement, amounts already rounded to whole cents (positive = owed). */
export type CardStatementInput = {
  statementDate: IsoDate;
  balance: string;
  minimum: string | null;
  dueDate: IsoDate | null;
};

/** The last day a statement can fill. */
export const statementWindowEnd = (s: CardStatementInput): IsoDate =>
  s.dueDate !== null && s.dueDate >= s.statementDate ? addDays(s.dueDate, DUE_GRACE_DAYS) : addDays(s.statementDate, NO_DUE_WINDOW_DAYS);

function divides(cents: Cents, version: StoredVersion): boolean {
  try {
    splitAmount(cents, version.allocations);
    return true;
  } catch (error) {
    if (error instanceof SplitError) return false;
    throw error;
  }
}

/**
 * For each statement of the card a bill pays: the bill's first date on or after
 * the statement date and within its window, and the amount it takes (the
 * balance or the minimum, as the bill chose; a credit balance is nothing to
 * pay). A statement with no minimum when the minimum was chosen, or whose
 * amount the bill's split cannot divide, fills nothing. When two statements
 * reach the same date, the later statement wins.
 */
export function statementAmounts(
  versions: readonly StoredVersion[],
  statements: readonly CardStatementInput[],
  choice: StatementAmountChoice,
): RuleStatement[] {
  const byDate = new Map<IsoDate, RuleStatement>();
  for (const statement of [...statements].sort((a, b) => a.statementDate.localeCompare(b.statementDate))) {
    const figure = choice === "MINIMUM" ? statement.minimum : statement.balance;
    if (figure === null) continue;
    const owed = toCents(figure);
    const cents = owed < 0n ? 0n : owed;
    const first = ruleOccurrences(versions, statement.statementDate, statementWindowEnd(statement))[0];
    if (!first || !divides(cents, first.version)) continue;
    byDate.set(first.date, { scheduledOn: first.date, amount: fromCents(cents), statementDate: statement.statementDate });
  }
  return [...byDate.values()].sort((a, b) => a.scheduledOn.localeCompare(b.scheduledOn));
}
