import { createHash } from "node:crypto";
import { z } from "zod";
import { invalidRequest } from "../domain/errors";
import { provisioningPlatforms } from "../domain/model";

const uuid = z.string().uuid();
const key = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/);
const object = z.object;

export const listOffersSchema = object({
  platform: z.enum(provisioningPlatforms).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(256).optional(),
}).strict();

export const listOrdersSchema = object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  cursor: z.string().max(256).optional(),
}).strict();

export const createOrderSchema = object({
  offerId: uuid,
  offerVersion: z.number().int().positive(),
  quotedPriceMinor: z.number().int().nonnegative().max(100_000_000),
  currency: z.string().regex(/^[A-Z]{3}$/),
  quantity: z.literal(1),
}).strict();

export const versionedCommandSchema = object({
  expectedVersion: z.number().int().positive(),
}).strict();

export function parseOrThrow<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw invalidRequest("Request fields are invalid");
  return result.data;
}

export function requireIdempotencyKey(request: Request): string {
  const value = request.headers.get("idempotency-key");
  const result = key.safeParse(value);
  if (!result.success)
    throw invalidRequest("A valid Idempotency-Key header is required");
  return result.data;
}

export async function readBoundedJson(request: Request): Promise<unknown> {
  const length = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(length) && length > 16 * 1024)
    throw invalidRequest("Request body is too large");
  const body = await request.text();
  if (new TextEncoder().encode(body).byteLength > 16 * 1024)
    throw invalidRequest("Request body is too large");
  try {
    return JSON.parse(body) as unknown;
  } catch {
    throw invalidRequest("Request body must be valid JSON");
  }
}

export function canonicalRequestHash(action: string, body: unknown): string {
  const canonical = stableStringify({ action, body });
  return createHash("sha256").update(canonical).digest("hex");
}

export function stableOperationId(scope: string): string {
  const bytes = createHash("sha256").update(scope).digest().subarray(0, 16);
  bytes[6] = (bytes.readUInt8(6) & 0x0f) | 0x50;
  bytes[8] = (bytes.readUInt8(8) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function parseResourceId(value: string): string {
  const result = uuid.safeParse(value);
  if (!result.success) throw invalidRequest("Resource id must be a UUID");
  return result.data;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([a], [b]) => a.localeCompare(b),
    );
    return `{${entries.map(([keyName, child]) => `${JSON.stringify(keyName)}:${stableStringify(child)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}
