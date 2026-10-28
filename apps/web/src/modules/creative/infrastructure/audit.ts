import "server-only";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";

const registrationKey = Symbol.for(
  "slowlane.creative.audit-actions.registered",
);
type AuditGlobal = typeof globalThis & {
  [registrationKey]?: WeakSet<typeof registerAuditActions>;
};

const actions = {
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

function registerActionsOnce(registerer: typeof registerAuditActions): void {
  const state = globalThis as AuditGlobal;
  const registered =
    state[registrationKey] ?? new WeakSet<typeof registerAuditActions>();
  if (registered.has(registerer)) return;
  registerer("creative", actions);
  registered.add(registerer);
  state[registrationKey] = registered;
}

export function registerCreativeAuditActions(): void {
  registerActionsOnce(registerAuditActions);
}

/** Test seam for a shared audit registry reloaded while Creative composition stays cached. */
export function registerCreativeAuditActionsForTests(
  registerer: typeof registerAuditActions,
): void {
  registerActionsOnce(registerer);
}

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
  // Next can retain this Creative composition while reloading lib/audit. Its
  // process-local registry must receive the actions before each append.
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
