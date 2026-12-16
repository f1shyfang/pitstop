import "server-only";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { IdentityError } from "@/lib/api/errors";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import type { KeyringPort } from "@/modules/publishing/application/ports";
import {
  PROVIDER_FETCH_PATH,
  type ProviderFetchClaims,
  providerFetchClaimsSchema,
} from "../application/provider-fetch-contract";

declare const authority: unique symbol;
export type ProviderFetchAuthority = Readonly<{ [authority]: true }>;
type Held = {
  claims: ProviderFetchClaims;
  tokenDigest: string;
  active: boolean;
};
const handles = new WeakMap<object, Held>();
function unavailable(): never {
  throw new IdentityError(
    "UNAUTHENTICATED",
    "Provider media authorization is unavailable.",
  );
}
function aad(keyId: string) {
  return Buffer.from(
    canonicalJson({
      protocol: "creative-provider-fetch-token-v1",
      path: PROVIDER_FETCH_PATH,
      keyId,
    }),
    "utf8",
  );
}
async function keyBytes(keyring: KeyringPort, keyId: string) {
  if (!/^[A-Za-z0-9._-]{1,64}$/u.test(keyId)) return unavailable();
  const key = await keyring.getKey(keyId);
  if (key?.byteLength !== 32) return unavailable();
  return key;
}
export async function sealProviderFetchToken(
  keyring: KeyringPort,
  keyId: string,
  raw: ProviderFetchClaims,
) {
  const claims = providerFetchClaimsSchema.parse(raw),
    nonce = randomBytes(12),
    cipher = createCipheriv(
      "aes-256-gcm",
      await keyBytes(keyring, keyId),
      nonce,
    );
  cipher.setAAD(aad(keyId));
  const encrypted = Buffer.concat([
      cipher.update(canonicalJson(claims), "utf8"),
      cipher.final(),
    ]),
    token = `${Buffer.from(keyId, "utf8").toString("base64url")}.${Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64url")}`;
  return Object.freeze({
    token,
    tokenDigest: createHash("sha256").update(token).digest("hex"),
    url: `${claims.origin}${PROVIDER_FETCH_PATH}?t=${encodeURIComponent(token)}`,
    expiresAtMs: claims.expiresAtMs,
  });
}
export async function authorizeProviderFetchToken(
  keyring: KeyringPort,
  token: string,
  origin: string,
): Promise<ProviderFetchAuthority> {
  try {
    if (token.length > 8192) return unavailable();
    const [keySegment, payload, extra] = token.split(".");
    const keyId = keySegment
      ? Buffer.from(keySegment, "base64url").toString("utf8")
      : "";
    if (
      !keyId ||
      Buffer.from(keyId, "utf8").toString("base64url") !== keySegment ||
      !payload ||
      extra ||
      !/^[A-Za-z0-9_-]+$/u.test(payload)
    )
      return unavailable();
    const data = Buffer.from(payload, "base64url");
    if (
      data.byteLength < 29 ||
      data.byteLength > 6144 ||
      data.toString("base64url") !== payload
    )
      return unavailable();
    const decipher = createDecipheriv(
      "aes-256-gcm",
      await keyBytes(keyring, keyId),
      data.subarray(0, 12),
    );
    decipher.setAAD(aad(keyId));
    decipher.setAuthTag(data.subarray(12, 28));
    const claims = providerFetchClaimsSchema.parse(
      JSON.parse(
        Buffer.concat([
          decipher.update(data.subarray(28)),
          decipher.final(),
        ]).toString("utf8"),
      ),
    );
    if (
      claims.origin !== origin ||
      claims.issuedAtMs > Date.now() + 1000 ||
      claims.expiresAtMs <= Date.now()
    )
      return unavailable();
    const handle = Object.freeze({}) as ProviderFetchAuthority;
    handles.set(handle, {
      claims: Object.freeze(claims),
      tokenDigest: createHash("sha256").update(token).digest("hex"),
      active: true,
    });
    return handle;
  } catch {
    return unavailable();
  }
}
export function readProviderFetchAuthority(handle: ProviderFetchAuthority) {
  const held = handles.get(handle);
  if (!held?.active || held.claims.expiresAtMs <= Date.now())
    return unavailable();
  return { claims: held.claims, tokenDigest: held.tokenDigest };
}
export function closeProviderFetchAuthority(handle: ProviderFetchAuthority) {
  const held = handles.get(handle);
  if (held) held.active = false;
}
