import "server-only";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { z } from "zod";
import type { PilotConnectionProvider } from "@/modules/billing/application/pilot-publishing-connection-contract";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import type { KeyringPort } from "../application/ports";
import { PublishingError } from "../domain/errors";

export type PilotStartResponseBinding = Readonly<{
  workspaceId: string;
  actorId: string;
  flowId: string;
  provider: PilotConnectionProvider;
  sessionHash: string;
}>;
const responseSchema = z.strictObject({
  authorizationUrl: z.string().url().max(12_000),
  expiresAt: z.string().datetime(),
  flowId: z.uuid(),
  revision: z.literal("1"),
});
export type PilotStartResponse = z.infer<typeof responseSchema>;
const origins: Record<PilotConnectionProvider, string> = {
  tiktok: "https://www.tiktok.com",
  instagram: "https://www.facebook.com",
  youtube: "https://accounts.google.com",
  linkedin: "https://www.linkedin.com",
};
function unavailable(): never {
  throw new PublishingError(
    "PROVIDER_UNAVAILABLE",
    "The original OAuth response cannot be decrypted with the retained credential key.",
  );
}
async function key(keyring: KeyringPort, keyId: string) {
  if (!/^[A-Za-z0-9._-]{1,64}$/u.test(keyId)) return unavailable();
  const value = await keyring.getKey(keyId);
  if (value?.byteLength !== 32) return unavailable();
  return Buffer.from(value);
}
function checkedResponse(
  binding: PilotStartResponseBinding,
  response: unknown,
) {
  const parsed = responseSchema.safeParse(response);
  if (!parsed.success || parsed.data.flowId !== binding.flowId)
    return unavailable();
  const url = new URL(parsed.data.authorizationUrl);
  if (
    url.origin !== origins[binding.provider] ||
    url.username ||
    url.password ||
    url.hash
  )
    return unavailable();
  return parsed.data;
}
function aad(binding: PilotStartResponseBinding, keyId: string) {
  return Buffer.from(
    canonicalJson({
      protocol: "pilot-publishing-start-response-v1",
      ...binding,
      keyId,
    }),
    "utf8",
  );
}
export async function sealPilotStartResponse(
  keyring: KeyringPort,
  keyId: string,
  binding: PilotStartResponseBinding,
  response: PilotStartResponse,
): Promise<Buffer> {
  const bytes = await key(keyring, keyId);
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", bytes, nonce);
  cipher.setAAD(aad(binding, keyId));
  const plaintext = Buffer.from(
    JSON.stringify(checkedResponse(binding, response)),
    "utf8",
  );
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]);
}
export async function openPilotStartResponse(
  keyring: KeyringPort,
  keyId: string,
  binding: PilotStartResponseBinding,
  sealed: Uint8Array,
): Promise<PilotStartResponse> {
  if (sealed.byteLength < 29 || sealed.byteLength > 65_536)
    return unavailable();
  const bytes = Buffer.from(sealed);
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      await key(keyring, keyId),
      bytes.subarray(0, 12),
    );
    decipher.setAAD(aad(binding, keyId));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const plaintext = Buffer.concat([
      decipher.update(bytes.subarray(28)),
      decipher.final(),
    ]);
    return checkedResponse(binding, JSON.parse(plaintext.toString("utf8")));
  } catch {
    return unavailable();
  }
}

/** Content-free canonical fingerprints identify an observed local provider
 * outcome and persisted proof. They are not provider billing/delivery receipts. */
export function pilotOAuthFingerprint(value: unknown): string {
  return createHash("sha256")
    .update(canonicalJson(value), "utf8")
    .digest("hex");
}
