import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import type { KeyringPort } from "../application/ports";

export type PublicationSecretBinding = Readonly<{
  workspaceId: string;
  operationId: string;
  provider: "youtube";
  snapshotDigest: string;
}>;
function sessionUrl(raw: string): string {
  const url = new URL(raw);
  if (
    url.protocol !== "https:" ||
    !["www.googleapis.com", "upload.youtube.com"].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    !url.pathname.startsWith("/upload/")
  )
    throw new Error("publication_session_invalid");
  return url.toString();
}
async function bytes(keyring: KeyringPort, keyId: string) {
  if (!/^[A-Za-z0-9._-]{1,64}$/u.test(keyId))
    throw new Error("publication_key_unavailable");
  const key = await keyring.getKey(keyId);
  if (key?.byteLength !== 32) throw new Error("publication_key_unavailable");
  return key;
}
function aad(binding: PublicationSecretBinding, keyId: string) {
  return Buffer.from(
    canonicalJson({
      protocol: "pilot-publication-session-v1",
      ...binding,
      keyId,
    }),
    "utf8",
  );
}
export async function sealPublicationSession(
  keyring: KeyringPort,
  keyId: string,
  binding: PublicationSecretBinding,
  url: string,
) {
  const nonce = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", await bytes(keyring, keyId), nonce);
  cipher.setAAD(aad(binding, keyId));
  const encrypted = Buffer.concat([
    cipher.update(sessionUrl(url), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([nonce, cipher.getAuthTag(), encrypted]);
}
export async function openPublicationSession(
  keyring: KeyringPort,
  keyId: string,
  binding: PublicationSecretBinding,
  sealed: Uint8Array,
) {
  if (sealed.byteLength < 29 || sealed.byteLength > 16384)
    throw new Error("publication_session_invalid");
  const data = Buffer.from(sealed),
    decipher = createDecipheriv(
      "aes-256-gcm",
      await bytes(keyring, keyId),
      data.subarray(0, 12),
    );
  decipher.setAAD(aad(binding, keyId));
  decipher.setAuthTag(data.subarray(12, 28));
  return sessionUrl(
    Buffer.concat([
      decipher.update(data.subarray(28)),
      decipher.final(),
    ]).toString("utf8"),
  );
}
