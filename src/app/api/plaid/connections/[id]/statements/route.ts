import { getLinkDeps } from "@/features/plaid/deps";
import { connectionIdFrom, jsonNoStore, plaidErrorResponse } from "@/features/plaid/http";
import { createReconnectAttempt } from "@/features/plaid/lifecycle";
import { PlaidFlowError } from "@/features/plaid/types";
import { authorizeMutation } from "@/lib/auth/household";

// Card statements (Plaid Liabilities) for one of this household's connections.
//
// POST starts Plaid Link in update mode asking the bank to allow card
// statements; the browser finishes it through the exchange route like a
// reconnect, and that turns statements on. Consenting costs nothing; Plaid's
// monthly fee for the connection starts with the first statement fetched.
//
// Stopping is POST .../statements/stop.
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const authorization = await authorizeMutation(request);
  if (!authorization.ok) return authorization.response;
  const { householdId, sessionId } = authorization.context;

  const id = await connectionIdFrom(context);
  if (!id) return plaidErrorResponse(new PlaidFlowError("connection_not_found"), "statements");

  try {
    return jsonNoStore(await createReconnectAttempt(getLinkDeps(), householdId, sessionId, id, { requestStatements: true }));
  } catch (error) {
    return plaidErrorResponse(error, "statements");
  }
}
