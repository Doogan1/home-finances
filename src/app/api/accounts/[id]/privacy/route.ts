import { z } from "zod";
import { accountErrorResponse, accountNotFound } from "@/features/accounts/http";
import { privacyInput } from "@/features/accounts/input";
import { setTransactionsPrivate } from "@/features/accounts/privacy";
import { getPlaidEnvironment } from "@/features/plaid/environment";
import { authorizeMutation } from "@/lib/auth/household";
import { getDb } from "@/lib/db";
import { badRequest, jsonNoStore, readJson } from "@/lib/http";

// Keeps the transactions of the bank account in the URL private (balance only), or shows them again.
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const authorization = await authorizeMutation(request);
  if (!authorization.ok) return authorization.response;

  const id = z.uuid().safeParse((await context.params).id);
  if (!id.success) return accountNotFound();
  const body = await readJson(request, privacyInput);
  if (!body) return badRequest();
  try {
    const result = await setTransactionsPrivate(getDb(), authorization.context.householdId, id.data, body.private, {
      environment: getPlaidEnvironment(),
    });
    return jsonNoStore({ ok: true, ...result });
  } catch (error) {
    return accountErrorResponse(error, "accounts.privacy");
  }
}
