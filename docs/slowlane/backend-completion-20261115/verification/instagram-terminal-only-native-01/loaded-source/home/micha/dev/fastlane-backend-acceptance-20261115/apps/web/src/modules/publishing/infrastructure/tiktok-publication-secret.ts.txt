import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import type { KeyringPort } from "../application/ports";
export type TikTokSecretBinding = Readonly<{
  workspaceId: string;
  operationId: string;
  snapshotDigest: string;
}>;
const locator = z.strictObject({
  protocol: z.literal("tiktok_direct_pull_v1"),
  publishId: z.string().min(1).max(64),
  sourceTokenDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  sourceExpiresAtMs: z.number().int().safe(),
});
async function keyBytes(keyring: KeyringPort, keyId: string) {
  if (!/^[A-Za-z0-9._-]{1,64}$/u.test(keyId))
    throw new Error("tiktok_original_key_unavailable");
  const key = await keyring.getKey(keyId);
  if (key?.byteLength !== 32)
    throw new Error("tiktok_original_key_unavailable");
  return key;
}
function aad(binding: TikTokSecretBinding, keyId: string) {
  return Buffer.from(
    canonicalJson({
      protocol: "pilot-publication-session-v2",
      provider: "tiktok",
      ...binding,
      keyId,
    }),
    "utf8",
  );
}
export async function sealTikTokPublicationLocator(
  keyring: KeyringPort,
  keyId: string,
  binding: TikTokSecretBinding,
  input: {
    publishId: string;
    sourceTokenDigest: string;
    sourceExpiresAtMs: number;
  },
) {
  const value = locator.parse({ protocol: "tiktok_direct_pull_v1", ...input }),
    nonce = randomBytes(12),
    cipher = createCipheriv(
      "aes-256-gcm",
      await keyBytes(keyring, keyId),
      nonce,
    );
  cipher.setAAD(aad(binding, keyId));
  const body = Buffer.concat([
    cipher.update(canonicalJson(value), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
}
export async function openTikTokPublicationLocator(
  keyring: KeyringPort,
  keyId: string,
  binding: TikTokSecretBinding,
  sealed: Uint8Array,
) {
  if (sealed.byteLength < 29 || sealed.byteLength > 16384)
    throw new Error("tiktok_original_locator_unavailable");
  const data = Buffer.from(sealed),
    decipher = createDecipheriv(
      "aes-256-gcm",
      await keyBytes(keyring, keyId),
      data.subarray(0, 12),
    );
  decipher.setAAD(aad(binding, keyId));
  decipher.setAuthTag(data.subarray(12, 28));
  const value = locator.parse(
    JSON.parse(
      Buffer.concat([
        decipher.update(data.subarray(28)),
        decipher.final(),
      ]).toString("utf8"),
    ),
  );
  return {
    publishId: value.publishId,
    sourceTokenDigest: value.sourceTokenDigest,
    sourceExpiresAtMs: value.sourceExpiresAtMs,
  };
}
