import "server-only";
import type { z } from "zod";
import { IdentityError } from "./errors";

const DEFAULT_JSON_BYTES = 16_384;
export async function readJson<T>(
  request: Request,
  schema: z.ZodType<T>,
  options: { maxBytes?: number } = {},
): Promise<T> {
  const maxBytes = options.maxBytes ?? DEFAULT_JSON_BYTES;
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < 1 ||
    maxBytes > DEFAULT_JSON_BYTES
  )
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
  const declaredLength = Number(request.headers.get("content-length") ?? 0);
  if (declaredLength > maxBytes)
    throw new IdentityError("VALIDATION_ERROR", "Request is too large.", 413);
  if (!request.body)
    throw new IdentityError("VALIDATION_ERROR", "Invalid JSON.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new IdentityError("VALIDATION_ERROR", "Request is too large.", 413);
    }
    chunks.push(value);
  }
  const raw = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    raw.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    throw new IdentityError("VALIDATION_ERROR", "Invalid JSON.");
  }
  const result = schema.safeParse(value);
  if (!result.success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Check the highlighted fields.",
      400,
      Object.fromEntries(
        result.error.issues
          .slice(0, 20)
          .map((issue) => [issue.path.join(".") || "body", issue.message]),
      ),
    );
  return result.data;
}
