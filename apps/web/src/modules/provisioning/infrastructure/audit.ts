import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";

registerAuditActions("provisioning", {
  "order.created": { targetType: "provisioning_order", metadata: {} },
  "order.cancel_requested": {
    targetType: "provisioning_order",
    metadata: { dispatched: { kind: "boolean" } },
  },
  "assignment.activated": {
    targetType: "provisioning_assignment",
    metadata: {},
  },
  "assignment.released": {
    targetType: "provisioning_assignment",
    metadata: {},
  },
  "payment.cancellation_confirmed": {
    targetType: "provisioning_order",
    metadata: { outcome: { kind: "enum", values: ["failed", "refunded"] } },
  },
  "payment.capture_confirmed": {
    targetType: "provisioning_order",
    metadata: {},
  },
  "payment.checkout_pending": {
    targetType: "provisioning_order",
    metadata: {},
  },
  "payment.reservation_rejected": {
    targetType: "provisioning_order",
    metadata: {},
  },
  "supplier.outcome": {
    targetType: "provisioning_order",
    metadata: {
      outcome: {
        kind: "enum",
        values: ["accepted", "rejected", "cancelled", "delivered"],
      },
    },
  },
  "operation.outcome_unknown": {
    targetType: "provisioning_operation",
    metadata: {},
  },
});

export function appendProvisioningAudit(input: {
  tx: AppTx;
  workspaceId: string;
  actorUserId: string | null;
  action: string;
  targetType: string;
  targetId: string;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  return appendAudit(input.tx, {
    workspaceId: input.workspaceId as WorkspaceId,
    actorUserId: input.actorUserId as UserId | null,
    actorKind: input.actorUserId ? "user" : "system",
    action: `provisioning.${input.action}`,
    targetType: input.targetType,
    targetId: input.targetId,
    metadata: input.metadata ?? {},
  });
}
