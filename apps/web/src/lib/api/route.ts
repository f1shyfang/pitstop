import "server-only";
import { randomUUID } from "node:crypto";
import type { ApiFailure, ApiSuccess, ErrorCode } from "./contracts";
import { IdentityError } from "./errors";
export function guardMutation(request: Request): void {
  const origin = process.env.APP_ORIGIN;
  if (
    !origin ||
    request.headers.get("origin") !== origin ||
    request.headers.get("sec-fetch-site") !== "same-origin"
  )
    throw new IdentityError("FORBIDDEN", "Request origin is not allowed.");
  const type = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== "application/json")
    throw new IdentityError("VALIDATION_ERROR", "Use application/json.", 415);
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > 16_384)
    throw new IdentityError("VALIDATION_ERROR", "Request is too large.", 413);
}
export function identityRoute<T>(
  handler: (request: Request) => Promise<T>,
): (request: Request) => Promise<Response> {
  return async (request) => {
    const requestId = randomUUID();
    try {
      const result: ApiSuccess<T> = {
        data: await handler(request),
        meta: { requestId },
      };
      return Response.json(result, {
        headers: {
          "Cache-Control": "private, no-store",
          Vary: "Cookie",
          "X-Request-Id": requestId,
        },
      });
    } catch (error) {
      const known = error instanceof IdentityError ? error : undefined;
      const code: ErrorCode = known?.code ?? "INTERNAL_ERROR";
      const body: ApiFailure = {
        error: {
          code,
          message: known?.message ?? "The request could not be completed.",
          requestId,
          ...(known?.fields ? { fields: known.fields } : {}),
        },
      };
      if (!known)
        console.error("Identity request failed", {
          requestId,
          errorClass: error instanceof Error ? error.name : "unknown",
        });
      return Response.json(body, {
        status: known?.status ?? 500,
        headers: {
          "Cache-Control": "private, no-store",
          Vary: "Cookie",
          "X-Request-Id": requestId,
        },
      });
    }
  };
}
