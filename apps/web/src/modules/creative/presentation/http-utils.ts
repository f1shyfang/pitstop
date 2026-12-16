import { IdentityError } from "@/lib/api/errors";
import { BillingError } from "@/modules/billing/domain/contracts";

// Ten sets of 100 versioned UUIDs, plus a 10k-character prompt that the
// draft can also store as a script. Allow for JSON escaping in both copies.
export const MEDIA_SELECTION_MAX_BYTES = 224_000;

export class BoundedBodyError extends Error {
  constructor() {
    super("Request body is too large.");
    this.name = "BoundedBodyError";
  }
}

export async function readBoundedJson(
  request: Request,
  maxBytes = 64_000,
): Promise<unknown> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > maxBytes) throw new BoundedBodyError();
  if (!request.body) throw new SyntaxError("Missing JSON body.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new BoundedBodyError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
}

export async function readBoundedBytes(
  request: Request,
  maxBytes: number,
): Promise<Uint8Array> {
  const header = request.headers.get("content-length");
  if (header !== null && (!/^\d+$/.test(header) || Number(header) > maxBytes))
    throw new BoundedBodyError();
  if (!request.body) throw new SyntaxError("Missing binary body.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new BoundedBodyError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export function successResponse(data: unknown, status = 200) {
  return Response.json(
    { data, meta: { requestId: crypto.randomUUID() } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export function errorResponse(code: string, message: string, status: number) {
  return Response.json(
    { error: { code, message, requestId: crypto.randomUUID() } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}
export function sharedIdentityErrorResponse(
  error: unknown,
): Response | undefined {
  if (!(error instanceof IdentityError)) return undefined;
  return Response.json(
    {
      error: {
        code: error.code,
        message: error.message,
        requestId: crypto.randomUUID(),
        ...(error.fields ? { fields: error.fields } : {}),
      },
    },
    {
      status: error.status,
      headers: { "Cache-Control": "no-store", Vary: "Cookie" },
    },
  );
}

export function sharedBillingErrorResponse(
  error: unknown,
): Response | undefined {
  if (!(error instanceof BillingError)) return undefined;
  const status =
    error.code === "UNAUTHENTICATED"
      ? 401
      : error.code === "FORBIDDEN"
        ? 403
        : error.code === "INVALID_INPUT"
          ? 400
          : error.code === "CONFIGURATION_UNAVAILABLE"
            ? 503
            : 409;
  return errorResponse(error.code, error.message, status);
}
