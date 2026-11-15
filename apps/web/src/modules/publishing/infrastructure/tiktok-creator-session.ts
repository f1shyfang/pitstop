import "server-only";
import { createHmac } from "node:crypto";
import { IdentityError } from "@/lib/api/errors";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import { publishingKeyringFromEnvironment } from "./secrets";
/** Independently callable by Publishing and the genuine Billing admission
 * factory. Actual current Actor session and retained key are required. */
export async function deriveTikTokCreatorSessionBinding(
  current: WorkspaceContext,
  retainedKeyId?: string,
) {
  const keyId = retainedKeyId ?? process.env.PUBLISHING_KEYRING_ACTIVE_ID,
    key = keyId
      ? await publishingKeyringFromEnvironment()?.getKey(keyId)
      : null;
  if (!keyId || key?.byteLength !== 32 || !current.actor.sessionId)
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "The original TikTok review session key is unavailable.",
    );
  return {
    keyId,
    hash: createHmac("sha256", key)
      .update(
        canonicalJson({
          protocol: "publishing-tiktok-creator-session-v1",
          workspaceId: current.workspaceId,
          actorId: current.actor.userId,
          sessionId: current.actor.sessionId,
        }),
      )
      .digest("hex"),
  };
}
