import { transactionTarget, type TransactionContext } from "@/features/payments/http";
import { getPlaidEnvironment } from "@/features/plaid/environment";
import { categoryChangeInput, categoryErrorResponse } from "@/features/spending/http";
import { setCategory } from "@/features/spending/service";
import { authorizeMutation } from "@/lib/auth/household";
import { getDb } from "@/lib/db";
import { badRequest, jsonNoStore, readJson } from "@/lib/http";

// The person puts this transaction in another category (or back in Plaid's),
// and optionally every transaction from its payee too.
export async function POST(request: Request, context: TransactionContext) {
  const authorization = await authorizeMutation(request);
  if (!authorization.ok) return authorization.response;

  const transactionId = await transactionTarget(context);
  if (transactionId instanceof Response) return transactionId;
  const body = await readJson(request, categoryChangeInput);
  if (!body) return badRequest();
  try {
    await setCategory(getDb(), authorization.context.householdId, transactionId, body, { environment: getPlaidEnvironment() });
    return jsonNoStore({ ok: true });
  } catch (error) {
    return categoryErrorResponse(error);
  }
}
