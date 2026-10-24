import "server-only";
import type { AppTx } from "@/lib/db";
import { identityAuditEvents } from "@/lib/db/schema";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";

const allowed = new Set([
  "identity.workspace.created",
  "identity.workspace.renamed",
  "identity.invitation.created",
  "identity.invitation.revoked",
  "identity.invitation.accepted",
  "identity.invitation.delivery",
  "identity.member.removed",
  "identity.member.left",
  "identity.ownership.transferred",
  "identity.preferences.updated",
]);
export type AuditInput = {
  workspaceId: WorkspaceId;
  actorUserId: UserId | null;
  actorKind: "user" | "system";
  action: string;
  targetType: string;
  targetId: string;
  metadata: Record<string, unknown>;
};
export async function appendAudit(tx: AppTx, event: AuditInput): Promise<void> {
  if (
    !allowed.has(event.action) ||
    (event.actorKind === "system" && event.actorUserId !== null)
  )
    throw new Error("Unregistered audit event");
  const serialized = JSON.stringify(event.metadata);
  if (
    serialized.length > 2048 ||
    /token|secret|password|email|providerpayload/i.test(serialized)
  )
    throw new Error("Unsafe audit metadata");
  await tx
    .insert(identityAuditEvents)
    .values({
      workspaceId: event.workspaceId,
      actorUserId: event.actorUserId,
      actorKind: event.actorKind,
      action: event.action,
      targetType: event.targetType,
      targetId: event.targetId,
      metadata: event.metadata,
    });
}
