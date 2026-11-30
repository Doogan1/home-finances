import { getLinkDeps } from "@/features/plaid/deps";
import { badRequest, connectionIdFrom, jsonNoStore, plaidErrorResponse, readJson } from "@/features/plaid/http";
import { stopStatements } from "@/features/plaid/statements";
import { PlaidFlowError } from "@/features/plaid/types";
import { authorizeMutation } from "@/lib/auth/household";
import { z } from "zod";

const bodySchema = z.strictObject({});

// Stops fetching card statements for one of this household's connections. Saved
// statements stay, and Plaid's monthly fee only ends when the connection is
// removed (Disconnect).
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const authorization = await authorizeMutation(request);
  if (!authorization.ok) return authorization.response;

  const id = await connectionIdFrom(context);
  if (!id) return plaidErrorResponse(new PlaidFlowError("connection_not_found"), "statements-stop");
  if (!(await readJson(request, bodySchema))) return badRequest();

  try {
    await stopStatements(getLinkDeps(), authorization.context.householdId, id);
    return jsonNoStore({ statementsWanted: false });
  } catch (error) {
    return plaidErrorResponse(error, "statements-stop");
  }
}
