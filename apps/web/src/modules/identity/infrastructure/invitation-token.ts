import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { IdentityError } from "@/lib/api/errors";

type KeyRing = { activeId: string; keys: Record<string, string> };
function keyRing(): KeyRing {
  try {
    const keys = JSON.parse(
      process.env.INVITATION_SIGNING_KEYS ?? "{}",
    ) as Record<string, string>;
    const activeId = process.env.INVITATION_ACTIVE_KEY_ID ?? "";
    if (
      !activeId ||
      !keys[activeId] ||
      Object.values(keys).some(
        (key) => Buffer.from(key, "base64url").length < 32,
      )
    )
      throw new Error();
    return { activeId, keys };
  } catch {
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Invitation signing is not configured.",
    );
  }
}
export function createInvitationToken(id: string) {
  const ring = keyRing(),
    nonce = randomBytes(24).toString("base64url");
  const secret = createHmac(
    "sha256",
    Buffer.from(ring.keys[ring.activeId], "base64url"),
  )
    .update(`slowlane-invite-v1|${id}|${nonce}`)
    .digest("base64url");
  const token = `v1.${ring.activeId}.${id}.${secret}`;
  return {
    keyId: ring.activeId,
    nonce,
    token,
    tokenHash: createHash("sha256").update(token).digest("hex"),
  };
}
export function verifyInvitationToken(
  token: string,
  id: string,
  keyId: string,
  nonce: string,
  storedHash: string,
): boolean {
  if (token.length > 512 || !/^[\x21-\x7e]+$/.test(token)) return false;
  const ring = keyRing();
  const key = ring.keys[keyId];
  if (!key) return false;
  const parts = token.split(".");
  if (
    parts.length !== 4 ||
    parts[0] !== "v1" ||
    parts[1] !== keyId ||
    parts[2] !== id
  )
    return false;
  const expected = createHmac("sha256", Buffer.from(key, "base64url"))
    .update(`slowlane-invite-v1|${id}|${nonce}`)
    .digest("base64url");
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const a = Buffer.from(expected),
    b = Buffer.from(parts[3]);
  const c = Buffer.from(storedHash),
    d = Buffer.from(tokenHash);
  return (
    a.length === b.length &&
    c.length === d.length &&
    timingSafeEqual(a, b) &&
    timingSafeEqual(c, d)
  );
}
export function invitationTokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}
export function reconstructInvitationToken(
  id: string,
  keyId: string,
  nonce: string,
): string {
  const ring = keyRing();
  const key = ring.keys[keyId];
  if (!key)
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Invitation signing key is unavailable.",
    );
  const secret = createHmac("sha256", Buffer.from(key, "base64url"))
    .update(`slowlane-invite-v1|${id}|${nonce}`)
    .digest("base64url");
  return `v1.${keyId}.${id}.${secret}`;
}
