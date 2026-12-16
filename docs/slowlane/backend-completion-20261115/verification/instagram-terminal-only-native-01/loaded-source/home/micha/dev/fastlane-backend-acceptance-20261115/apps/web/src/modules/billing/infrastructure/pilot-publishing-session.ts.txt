import "server-only";
import { createHmac } from "node:crypto";
import { IdentityError } from "@/lib/api/errors";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { publishingKeyringFromEnvironment } from "@/modules/publishing/infrastructure/secrets";
import type { PilotConnectionStart } from "../application/pilot-publishing-connection-contract";
import { canonicalJson } from "../domain/pilot-policy";

type Command = Pick<PilotConnectionStart, "mode" | "provider"> & {
  connectionId?: string;
  expectedAccountRevision?: string;
};
async function keyed(
  current: WorkspaceContext,
  protocol: string,
  extra: Record<string, unknown>,
  selected?: string,
) {
  const keyId = selected ?? process.env.PUBLISHING_KEYRING_ACTIVE_ID;
  const key = keyId
    ? await publishingKeyringFromEnvironment()?.getKey(keyId)
    : null;
  if (!keyId || !key || key.byteLength !== 32 || !current.actor.sessionId)
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "The original Publishing session key is unavailable.",
    );
  return Object.freeze({
    keyId,
    hash: createHmac("sha256", key)
      .update(
        canonicalJson({
          protocol,
          workspaceId: current.workspaceId,
          actorId: current.actor.userId,
          sessionId: current.actor.sessionId,
          ...extra,
        }),
      )
      .digest("hex"),
  });
}
export function derivePilotPublishingSessionBinding(
  current: WorkspaceContext,
  keyId?: string,
) {
  return keyed(current, "pilot-publishing-session-v1", {}, keyId);
}
export function derivePilotPublishingCommandDigest(
  current: WorkspaceContext,
  command: Command,
  keyId?: string,
) {
  return keyed(
    current,
    "pilot-publishing-command-v1",
    {
      provider: command.provider,
      mode: command.mode,
      connectionId: command.mode === "connect" ? null : command.connectionId,
      expectedAccountRevision:
        command.mode === "connect" ? null : command.expectedAccountRevision,
    },
    keyId,
  );
}
export function derivePilotPublishingDisconnectDigest(
  current: WorkspaceContext,
  command: { connectionId: string; expectedAccountRevision: string },
  keyId?: string,
) {
  return keyed(
    current,
    "pilot-publishing-disconnect-v1",
    {
      connectionId: command.connectionId,
      expectedAccountRevision: command.expectedAccountRevision,
    },
    keyId,
  );
}
