import { z } from "zod";
export const PROVIDER_FETCH_PATH = "/api/creative/provider-media";
export const PROVIDER_FETCH_MAX_BYTES = 52_428_800;
export const PROVIDER_FETCH_MAX_TTL_MS = 15 * 60_000;
export const PROVIDER_FETCH_REQUEST_CAP_MS = 25_000;
const sha = z.string().regex(/^[a-f0-9]{64}$/u);
export const providerFetchClaimsSchema = z
  .strictObject({
    protocol: z.literal("creative_provider_fetch_v1"),
    provider: z.literal("tiktok_direct"),
    workspaceId: z.uuid(),
    operationId: z.uuid(),
    phaseId: z.uuid(),
    jobId: z.uuid(),
    jobFence: z.string().regex(/^[1-9][0-9]{0,15}$/u),
    placementId: z.uuid(),
    placementRevision: z.number().int().positive(),
    mediaId: z.uuid(),
    assetVersion: z.string().regex(/^[1-9][0-9]{0,9}$/u),
    objectVersionDigest: sha,
    checksumSha256: sha,
    byteSize: z.number().int().positive().max(PROVIDER_FETCH_MAX_BYTES),
    issuedAtMs: z.number().int().safe(),
    expiresAtMs: z.number().int().safe(),
    origin: z.url(),
    urlPropertyRevision: sha,
  })
  .superRefine((value, ctx) => {
    const origin = new URL(value.origin);
    if (
      origin.protocol !== "https:" ||
      origin.origin !== value.origin ||
      origin.username ||
      origin.password ||
      value.issuedAtMs < 0 ||
      value.expiresAtMs <= value.issuedAtMs ||
      value.expiresAtMs - value.issuedAtMs > PROVIDER_FETCH_MAX_TTL_MS
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Provider fetch must bind an exact HTTPS origin and bounded original lifetime.",
      });
  });
export type ProviderFetchClaims = z.infer<typeof providerFetchClaimsSchema>;
export function providerFetchRange(
  header: string | null,
  bytes: number,
): { start: number; endExclusive: number; partial: boolean } {
  if (
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    bytes > PROVIDER_FETCH_MAX_BYTES
  )
    throw new RangeError("provider_fetch_size_invalid");
  if (header === null) return { start: 0, endExclusive: bytes, partial: false };
  const parsed = /^bytes=(0|[1-9][0-9]{0,8})-(0|[1-9][0-9]{0,8})?$/u.exec(
    header,
  );
  if (!parsed) throw new RangeError("provider_fetch_range_invalid");
  const start = Number(parsed[1]),
    end = parsed[2] === undefined ? bytes - 1 : Number(parsed[2]);
  if (start >= bytes || end < start || end >= bytes)
    throw new RangeError("provider_fetch_range_invalid");
  return { start, endExclusive: end + 1, partial: true };
}
