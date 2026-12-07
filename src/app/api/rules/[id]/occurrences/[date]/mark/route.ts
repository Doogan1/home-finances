import { occurrenceTarget, ruleErrorResponse, type OccurrenceContext } from "@/features/rules/http";
import { markOccurrenceInput } from "@/features/rules/input";
import { markOccurrence } from "@/features/rules/occurrence-edits";
import { authorizeMutation } from "@/lib/auth/household";
import { getDb } from "@/lib/db";
import { badRequest, jsonNoStore, readJson } from "@/lib/http";

// Marks one occurrence Paid or Skipped from Home, keeping the rest of its edit.
export async function POST(request: Request, context: OccurrenceContext) {
  const authorization = await authorizeMutation(request);
  if (!authorization.ok) return authorization.response;

  const target = await occurrenceTarget(context);
  if (target instanceof Response) return target;
  const body = await readJson(request, markOccurrenceInput);
  if (!body) return badRequest();
  const { householdId, userId } = authorization.context;
  try {
    await markOccurrence(getDb(), householdId, userId, target.ruleId, target.scheduledOn, body);
    return jsonNoStore({ ok: true });
  } catch (error) {
    return ruleErrorResponse(error, "occurrences.mark");
  }
}
