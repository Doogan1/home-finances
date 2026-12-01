import "server-only";
import { z } from "zod";
import { jsonNoStore } from "@/lib/http";
import { CategoryInputError, type CategoryErrorCode } from "./service";

/** The request body, statuses and fixed messages for the category route. */

export const categoryChangeInput = z.strictObject({
  detailed: z.string().regex(/^[A-Z][A-Z_]{1,79}$/).nullable(),
  rememberPayee: z.boolean(),
});

const STATUS: Record<CategoryErrorCode, number> = { transaction_not_found: 404, unknown_category: 400 };

export const CATEGORY_MESSAGES: Record<CategoryErrorCode, string> = {
  transaction_not_found: "That transaction was not found.",
  unknown_category: "That category is not one the app knows. Reload and choose again.",
};

export function categoryErrorResponse(error: unknown): Response {
  if (error instanceof CategoryInputError) {
    return jsonNoStore({ error: error.code, message: CATEGORY_MESSAGES[error.code] }, STATUS[error.code]);
  }
  console.error("[spending] transactions.category failed unexpectedly", { name: error instanceof Error ? error.name : typeof error });
  return jsonNoStore({ error: "internal_error", message: "Something went wrong." }, 500);
}
