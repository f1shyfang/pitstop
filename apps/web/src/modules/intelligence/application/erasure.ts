import "server-only";
import { createHash, createHmac } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import { IntelligenceError } from "../domain/errors";

export const ERASURE_PROTOCOL = "intelligence-erasure-v1" as const;
export type ErasureKey = Readonly<{ id: string; secret: string }>;
export type ErasureKeyring = Readonly<{
  active: ErasureKey;
  keys: readonly ErasureKey[];
}>;
export type ErasureContent = Readonly<{
  provider: string | null;
  providerVersion: string | null;
  externalId: string | null;
  excerpt: string | null;
  referenceUrl: string | null;
  payload: Readonly<Record<string, unknown>> | null;
  windowStart?: string | null;
  windowEnd?: string | null;
  limitations?: string | null;
}>;
export type ErasureToken = Readonly<{
  keyId: string;
  kind: "external_id" | "source_url" | "excerpt" | "content";
  provider: string;
  providerVersion: string;
  digest: string;
}>;
export interface IntelligenceErasurePort<Tx> {
  requireContentAvailable(tx: Tx, workspaceId: string): Promise<void>;
  suppressedContentIndices(
    tx: Tx,
    workspaceId: string,
    content: readonly ErasureContent[],
  ): Promise<ReadonlySet<number>>;
  recordEvidenceErasure(
    tx: Tx,
    workspaceId: string,
    input: Readonly<{ evidenceId: string; expectedVersion: number }>,
  ): Promise<Readonly<{ coverageId: string }>>;
}
const secretSchema = z
  .string()
  .min(43)
  .max(342)
  .regex(/^[A-Za-z0-9_-]+$/u)
  .refine((value) => {
    const bytes = Buffer.from(value, "base64url");
    return (
      bytes.length >= 32 &&
      bytes.length <= 256 &&
      bytes.toString("base64url") === value
    );
  });
const ringSchema = z.strictObject({
  active: secretSchema,
  retained: z.array(secretSchema).max(31),
});
export function parseErasureKeyring(
  encoded: string | undefined,
): ErasureKeyring {
  try {
    if (
      typeof encoded !== "string" ||
      Buffer.byteLength(encoded, "utf8") > 16384
    )
      throw Error();
    const parsed = ringSchema.parse(JSON.parse(encoded));
    const secrets = [parsed.active, ...parsed.retained];
    if (new Set(secrets).size !== secrets.length) throw Error();
    const keys = secrets.map((secret) =>
      Object.freeze({
        secret,
        id: createHash("sha256")
          .update("slowlane:intelligence-erasure:key-id:v1\0")
          .update(Buffer.from(secret, "base64url"))
          .digest("hex"),
      }),
    );
    return Object.freeze({ active: keys[0], keys: Object.freeze(keys) });
  } catch {
    throw new IntelligenceError("unavailable", "erasure_keyring_unavailable");
  }
}
function normalizedUrl(raw: string): string {
  const url = new URL(raw);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password
  )
    throw new IntelligenceError("unavailable", "erasure_identity_unavailable");
  url.hash = "";
  return url.toString();
}
export function erasureTokens(
  workspaceId: string,
  content: ErasureContent,
  key: ErasureKey,
): readonly ErasureToken[] {
  const tokens: ErasureToken[] = [];
  function add(
    kind: ErasureToken["kind"],
    value: unknown,
    provider = "",
    providerVersion = "",
  ) {
    const digest = createHmac("sha256", Buffer.from(key.secret, "base64url"))
      .update(
        canonicalJson({
          protocol: ERASURE_PROTOCOL,
          workspaceId: workspaceId.toLowerCase(),
          kind,
          provider,
          value,
        }),
      )
      .digest("hex");
    tokens.push({ keyId: key.id, kind, provider, providerVersion, digest });
  }
  if (content.provider && content.externalId)
    add(
      "external_id",
      content.externalId,
      content.provider,
      content.providerVersion ?? "",
    );
  if (content.referenceUrl)
    add("source_url", normalizedUrl(content.referenceUrl));
  const excerpt = content.excerpt?.slice(0, 10000) ?? "";
  if (excerpt.trim()) {
    add("excerpt", excerpt);
    add("content", { excerpt, payload: content.payload ?? null });
    // Keep both original suppression identities even when the period changes.
    // A common limitation or date alone is never an erased-content match.
    if (content.windowStart || content.windowEnd || content.limitations)
      add("content", {
        excerpt,
        payload: content.payload ?? null,
        windowStart: content.windowStart ?? null,
        windowEnd: content.windowEnd ?? null,
        limitations: content.limitations ?? null,
      });
  }
  return tokens;
}
