import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { parseIsoDate } from "@/lib/calendar-date";
import { plaidItemTokenContext, TokenCryptoError } from "@/lib/crypto/tokens";
import { PlaidFlowError, PlaidProviderError, type LinkDeps, type ProviderLiabilities } from "./types";

/**
 * Card statements from Plaid Liabilities, for the connections where the person
 * turned them on. Liabilities is a monthly fee per connection that starts with
 * the first successful call, so nothing here calls Plaid for a connection that
 * has not opted in.
 *
 *   createReconnectAttempt(.., { requestStatements }) in lifecycle.ts -> update
 *                         mode asking the bank to allow Liabilities (the
 *                         person's click); completing it turns statements on
 *   refreshStatements  -> /liabilities/get, saving each attached card's latest
 *                         statement; after a sync and right after turning on
 *   stopStatements     -> no more calls (Plaid's fee ends only when the
 *                         connection is removed)
 */

/** The bank has not allowed Liabilities yet: "Get card statements" asks again. */
export const STATEMENTS_CONSENT_REQUIRED = "consent_required";
/** The connection has no card Plaid covers, or the bank does not offer it: the app stops asking. */
export const STATEMENTS_NOT_SUPPORTED = "not_supported";

export type StatementsResult =
  | { status: "skipped" }
  | { status: "saved"; count: number }
  | { status: "failed"; errorCode: string };

const clock = (deps: LinkDeps) => (deps.now ?? (() => new Date()))();

async function findConnection(deps: LinkDeps, householdId: string, connectionId: string) {
  const { db, environment } = deps;
  const item = await db.plaidItem.findFirst({ where: { id: connectionId, householdId, environment } });
  if (!item || !item.accessTokenCiphertext || item.status === "DISCONNECTED") throw new PlaidFlowError("connection_not_found");
  return { ...item, accessTokenCiphertext: item.accessTokenCiphertext };
}

function readToken(deps: LinkDeps, item: { environment: "SANDBOX" | "PRODUCTION"; plaidItemId: string; accessTokenCiphertext: string }) {
  try {
    return deps.tokens.decrypt(item.accessTokenCiphertext, plaidItemTokenContext(item.environment, item.plaidItemId));
  } catch (error) {
    if (error instanceof TokenCryptoError) throw new PlaidFlowError("token_unreadable");
    throw error;
  }
}

/** Stops asking Plaid for this connection's statements. Saved statements stay. */
export async function stopStatements(deps: LinkDeps, householdId: string, connectionId: string): Promise<void> {
  const item = await findConnection(deps, householdId, connectionId);
  await deps.db.plaidItem.update({ where: { id: item.id }, data: { statementsWanted: false, statementsErrorCode: null } });
}

/**
 * Reads the connection's card statements and saves them, one row per card and
 * statement date. Never throws for a Plaid error: the result says what
 * happened, so a sync that ran is never failed by its statements.
 */
export async function refreshStatements(deps: LinkDeps, householdId: string, connectionId: string): Promise<StatementsResult> {
  const { db } = deps;
  const now = clock(deps);
  const item = await db.plaidItem.findFirst({ where: { id: connectionId, householdId, environment: deps.environment } });
  if (!item?.statementsWanted || !item.accessTokenCiphertext || item.status !== "ACTIVE") return { status: "skipped" };

  let fetched: ProviderLiabilities;
  try {
    fetched = await deps.plaid.getLiabilities(readToken(deps, { ...item, accessTokenCiphertext: item.accessTokenCiphertext }));
  } catch (error) {
    if (!(error instanceof PlaidProviderError)) throw error;
    const errorCode =
      error.kind === "consent_required" ? STATEMENTS_CONSENT_REQUIRED : error.kind === "no_liabilities" ? STATEMENTS_NOT_SUPPORTED : (error.code ?? error.kind);
    await db.plaidItem.update({
      where: { id: item.id },
      data: {
        statementsErrorCode: errorCode,
        // A bank with no card data will not have it next time either.
        ...(errorCode === STATEMENTS_NOT_SUPPORTED ? { statementsWanted: false } : {}),
        // As for every other call: only "sign in again" changes what the person must do.
        ...(error.kind === "login_required" ? { status: "LOGIN_REQUIRED", lastErrorCode: errorCode, lastErrorAt: now } : {}),
      },
    });
    return { status: "failed", errorCode };
  }

  // Only the hand-entered cards a bank account was attached to: they are the ones bills pay.
  const accounts = await db.account.findMany({
    where: { plaidItemId: item.id, attachedAt: { not: null }, type: "credit" },
    select: { id: true, externalAccountId: true },
  });
  const byExternal = new Map(accounts.map((a) => [a.externalAccountId, a.id]));
  const rows = fetched.cards.flatMap((card) => {
    const accountId = byExternal.get(card.externalAccountId);
    const statementDate = card.statementDate === null ? null : parseIsoDate(card.statementDate);
    if (!accountId || statementDate === null || card.statementBalance === null) return [];
    const dueDate = card.dueDate === null ? null : parseIsoDate(card.dueDate);
    return [{ accountId, statementDate, dueDate, card: { ...card, statementBalance: card.statementBalance } }];
  });

  await db.$transaction(async (tx) => {
    for (const { accountId, statementDate, dueDate, card } of rows) {
      const data = {
        balance: new Prisma.Decimal(card.statementBalance),
        minimum: card.minimumPayment === null ? null : new Prisma.Decimal(card.minimumPayment),
        dueDate,
        currency: card.currency,
        observedAt: now,
      };
      await tx.cardStatement.upsert({
        where: { accountId_statementDate: { accountId, statementDate } },
        create: { accountId, statementDate, ...data },
        update: data,
      });
    }
    await tx.plaidItem.update({ where: { id: item.id }, data: { statementsCheckedAt: now, statementsErrorCode: null } });
  });
  return { status: "saved", count: rows.length };
}

/** For the sync paths: refresh statements without ever letting them fail the sync. */
export async function refreshStatementsQuietly(deps: LinkDeps, householdId: string, connectionId: string): Promise<StatementsResult> {
  try {
    return await refreshStatements(deps, householdId, connectionId);
  } catch {
    return { status: "failed", errorCode: "unexpected_error" };
  }
}
