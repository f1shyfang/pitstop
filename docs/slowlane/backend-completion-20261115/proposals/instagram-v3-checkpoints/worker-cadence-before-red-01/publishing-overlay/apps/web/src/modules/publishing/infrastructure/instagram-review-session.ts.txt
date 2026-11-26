import "server-only";
import { createHmac } from "node:crypto";
import { IdentityError } from "@/lib/api/errors";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import { publishingKeyringFromEnvironment } from "./secrets";
export async function deriveInstagramReviewSession(
  current: WorkspaceContext,
  retainedKeyId?: string,
) {
  const keyId = retainedKeyId ?? process.env.PUBLISHING_KEYRING_ACTIVE_ID;
  const key = keyId
    ? await publishingKeyringFromEnvironment()?.getKey(keyId)
    : null;
  if (!keyId || key?.byteLength !== 32 || !current.actor.sessionId)
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "The original Instagram review session key is unavailable.",
    );
  const hmac = (protocol: string, facts: Readonly<Record<string, unknown>>) =>
    createHmac("sha256", key)
      .update(
        canonicalJson({
          protocol,
          workspaceId: current.workspaceId,
          actorId: current.actor.userId,
          sessionId: current.actor.sessionId,
          ...facts,
        }),
      )
      .digest("hex");
  return Object.freeze({
    keyId,
    hash: hmac("publishing-instagram-review-session-v1", {}),
    command: (facts: Readonly<Record<string, unknown>>) =>
      hmac("publishing-instagram-review-command-v1", facts),
  });
}
