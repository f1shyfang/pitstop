import type { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { readJson } from "@/lib/api/validation";
import { IntelligenceError } from "../domain/errors";

const noStore = {
  "Cache-Control": "private, no-store",
  Vary: "Cookie, Origin",
};
export function success<T>(data: T, requestId: string, status = 200) {
  return Response.json(
    { data, meta: { requestId } },
    { status, headers: noStore },
  );
}
export function failure(
  code: string,
  message: string,
  requestId: string,
  status: number,
  fields?: Record<string, string>,
) {
  return Response.json(
    { error: { code, message, requestId, ...(fields ? { fields } : {}) } },
    { status, headers: noStore },
  );
}
export async function strictJson<T>(
  request: Request,
  schema: z.ZodType<T>,
  _maxBytes = 16 * 1024,
): Promise<T> {
  return readJson(request, schema);
}
export function toFailure(error: unknown, requestId: string) {
  if (error instanceof IdentityError)
    return failure(
      error.code,
      error.message,
      requestId,
      error.status,
      error.fields,
    );
  if (!(error instanceof IntelligenceError))
    return failure("INTERNAL_ERROR", "Request failed.", requestId, 500);
  if (error.code === "not_found")
    return failure("NOT_FOUND", "Not found.", requestId, 404);
  if (error.code === "conflict")
    return failure(
      "CONFLICT",
      "The record changed. Refresh and try again.",
      requestId,
      409,
      error.reason === "idempotency_receipt_redacted"
        ? { receipt: "redacted" }
        : error.reason === "content_retention_due"
          ? { content: "expired" }
          : undefined,
    );
  if (error.code === "validation")
    return failure(
      "VALIDATION_ERROR",
      "Invalid request.",
      requestId,
      error.reason === "body_too_large" ? 413 : 422,
    );
  return failure(
    "PROVIDER_UNAVAILABLE",
    "Intelligence is temporarily unavailable.",
    requestId,
    503,
    error.reason === "insight_history_key_unavailable" ||
      error.reason === "manual_history_key_unavailable"
      ? { history: "key_unavailable" }
      : undefined,
  );
}
