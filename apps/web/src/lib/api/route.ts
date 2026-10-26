import "server-only";
import { randomUUID } from "node:crypto";
import type { ApiFailure, ApiSuccess, ErrorCode } from "./contracts";
import { IdentityError } from "./errors";

const MAX_BINARY_MUTATION_BYTES = 4 * 1024 * 1024;
const DEFAULT_JSON_MUTATION_BYTES = 16_384;
type BinaryMutationOptions = { contentType: string; maxBytes: number };
export type MutationOptions = { maxBytes?: number };
function guardOrigin(request: Request): void {
  const origin = process.env.APP_ORIGIN;
  if (
    !origin ||
    request.headers.get("origin") !== origin ||
    request.headers.get("sec-fetch-site") !== "same-origin"
  )
    throw new IdentityError("FORBIDDEN", "Request origin is not allowed.");
}
export function guardMutation(
  request: Request,
  options: MutationOptions = {},
): void {
  guardOrigin(request);
  const maxBytes = options.maxBytes ?? DEFAULT_JSON_MUTATION_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Invalid request body size limit.",
    );
  const type = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== "application/json")
    throw new IdentityError("VALIDATION_ERROR", "Use application/json.", 415);
  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > maxBytes)
    throw new IdentityError("VALIDATION_ERROR", "Request is too large.", 413);
}
export function guardBinaryMutation(
  request: Request,
  options: BinaryMutationOptions,
): void {
  guardOrigin(request);
  if (
    !Number.isSafeInteger(options.maxBytes) ||
    options.maxBytes < 1 ||
    options.maxBytes > MAX_BINARY_MUTATION_BYTES
  )
    throw new IdentityError("VALIDATION_ERROR", "Invalid binary size limit.");
  const type = request.headers
    .get("content-type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (type !== options.contentType.toLowerCase())
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Unsupported binary content type.",
      415,
    );
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > options.maxBytes)
    throw new IdentityError("VALIDATION_ERROR", "Request is too large.", 413);
  if (!request.body)
    throw new IdentityError("VALIDATION_ERROR", "Request body is required.");
}
export async function readBinaryBody(
  request: Request,
  options: BinaryMutationOptions,
): Promise<Uint8Array> {
  guardBinaryMutation(request, options);
  const reader = request.body?.getReader();
  if (!reader)
    throw new IdentityError("VALIDATION_ERROR", "Request body is required.");
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > options.maxBytes) {
      await reader.cancel();
      throw new IdentityError("VALIDATION_ERROR", "Request is too large.", 413);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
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

