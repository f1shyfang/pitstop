import "server-only";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";

const actions = {
  "custom_attachment.created": {
    targetType: "creative_custom_attachment",
    metadata: {},
  },
  "distribution_revision.created": {
    targetType: "distribution_revision",
    metadata: {
      protocol: { kind: "enum", values: ["creative_generated_content_v1"] },
    },
  },
  created: { targetType: "creative", metadata: {} },
  title_updated: { targetType: "creative", metadata: {} },
  archived: { targetType: "creative", metadata: {} },
  "variant.created": { targetType: "variant", metadata: {} },
  "script.revised": { targetType: "script", metadata: {} },
  "annotation.revised": { targetType: "annotation", metadata: {} },
  "quote.created": { targetType: "quote", metadata: {} },
  "job.approved": { targetType: "job", metadata: {} },
  "job.cancelled": { targetType: "job", metadata: {} },
  "job.failed": { targetType: "job", metadata: {} },
  "job.reserved": { targetType: "job", metadata: {} },
  "job.reserve_started": { targetType: "job", metadata: {} },
  "job.reconciling": { targetType: "job", metadata: {} },
  "job.submission_started": { targetType: "job", metadata: {} },
  "job.output_verified": { targetType: "job", metadata: {} },
  "job.output_materializing": { targetType: "job", metadata: {} },
  "job.output_quota_reserved": { targetType: "job", metadata: {} },
  "job.output_quota_settled": { targetType: "job", metadata: {} },
  "job.output_quarantined": { targetType: "job", metadata: {} },
  "job.settled": { targetType: "job", metadata: {} },
  "media.upload.begin": { targetType: "media", metadata: {} },
  "media.upload.finalize": { targetType: "media", metadata: {} },
  "media.upload.reject": { targetType: "media", metadata: {} },
  "media.generated": { targetType: "media", metadata: {} },
  "media.quota_terminal": {
    targetType: "media",
    metadata: {
      operation_id: { kind: "uuid" },
      evidence_id: { kind: "uuid" },
      initiator_id: { kind: "uuid" },
      outcome: { kind: "enum", values: ["committed", "released", "deleted"] },
    },
  },
  "set.create": { targetType: "media_set", metadata: {} },
  "set.update": { targetType: "media_set", metadata: {} },
  "set.archive": { targetType: "media_set", metadata: {} },
  "persona.create": { targetType: "persona", metadata: {} },
  "persona.update": { targetType: "persona", metadata: {} },
  "persona.base_review": { targetType: "persona", metadata: {} },
  "persona.archive": { targetType: "persona", metadata: {} },
} as const;

export function registerCreativeAuditActions(): void {
  registerAuditActions("creative", actions);
}

registerCreativeAuditActions();

export type CreativeAuditEvent = {
  workspaceId: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
};

export async function appendCreativeAudit(
  tx: AppTx,
  event: CreativeAuditEvent,
) {
  registerCreativeAuditActions();
  await appendAudit(tx, {
    workspaceId: event.workspaceId as WorkspaceId,
    actorUserId: event.actorId as UserId,
    actorKind: "user",
    action: `creative.${event.action}`,
    targetType: event.targetType,
    targetId: event.targetId,
    metadata: event.metadata ?? {},
  });
}
