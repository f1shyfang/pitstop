import "server-only";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import type { WorkspaceId } from "@/modules/identity/domain/ids";

registerAuditActions("advertising", {
  "campaign.created": {
    targetType: "campaign",
    metadata: { unattached: { kind: "boolean" } },
  },
  "campaign.updated": {
    targetType: "campaign",
    metadata: {
      fields: {
        kind: "fields",
        values: ["account", "budget", "name", "objective", "schedule"],
      },
    },
  },
  "campaign.archived": { targetType: "campaign", metadata: {} },
  "adset.created": { targetType: "ad_set", metadata: {} },
  "adset.updated": { targetType: "ad_set", metadata: {} },
  "adset.archived": { targetType: "ad_set", metadata: {} },
  "ad.created": { targetType: "ad", metadata: {} },
  "ad.updated": { targetType: "ad", metadata: {} },
  "ad.archived": { targetType: "ad", metadata: {} },
  "review.created": { targetType: "review", metadata: {} },
  "operation.enqueued": {
    targetType: "operation",
    metadata: { kind: { kind: "enum", values: ["create_paused", "activate"] } },
  },
  "activation.reviewed": { targetType: "campaign", metadata: {} },
  "activation.confirmed": { targetType: "campaign", metadata: {} },
  "connection.updated": { targetType: "connection", metadata: {} },
  "account.selected": { targetType: "account", metadata: {} },
  "oauth.started": { targetType: "workspace", metadata: {} },
  "oauth.completed": { targetType: "connection", metadata: {} },
});

export async function recordAdvertisingAudit(
  tx: AppTx,
  input: {
    actor: Actor;
    workspaceId: WorkspaceId;
    action: string;
    targetType: string;
    targetId: string;
    metadata: Record<string, unknown>;
  },
) {
  await appendAudit(tx, {
    workspaceId: input.workspaceId,
    actorUserId: input.actor.userId,
    actorKind: "user",
    action: `advertising.${input.action}`,
    targetType: input.targetType,
    targetId: input.targetId,
    metadata: input.metadata,
  });
}
