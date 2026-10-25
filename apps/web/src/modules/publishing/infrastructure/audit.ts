import "server-only";
import { z } from "zod";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";

export const publishingAuditActions = [
  "publishing.connection.changed",
  "publishing.policy.changed",
  "publishing.labels.changed",
  "publishing.placement.changed",
  "publishing.attempt.observed",
  "publishing.maintenance.adopted",
  "publishing.credential.accessed",
  "publishing.platform.requested",
] as const;
export type PublishingAuditAction = (typeof publishingAuditActions)[number];

let registered = false;
export function ensurePublishingAuditActionsRegistered(): void {
  if (registered) return;
  registerAuditActions("publishing", {
    "connection.changed": { targetType: "account", metadata: { state: { kind: "enum", values: ["connected", "reconnect_required", "disabled"] } } },
    "policy.changed": { targetType: "policy", metadata: { enabled: { kind: "boolean" } } },
    "labels.changed": { targetType: "labels", metadata: { changed: { kind: "boolean" } } },
    "placement.changed": { targetType: "placement", metadata: { state: { kind: "enum", values: ["draft", "scheduled", "blocked", "failed", "published"] } } },
    "attempt.observed": { targetType: "attempt", metadata: { result: { kind: "enum", values: ["processing", "inbox", "public", "failed", "unknown"] } } },
    "maintenance.adopted": { targetType: "maintenance", metadata: {} },
    "credential.accessed": { targetType: "credential", metadata: { purpose: { kind: "enum", values: ["performance_metrics"] } } },
    "platform.requested": { targetType: "platform_request", metadata: { platform: { kind: "enum", values: ["tiktok", "instagram", "youtube", "linkedin", "other"] } } },
  });
  registered = true;
}

const safeMetadata = z.record(z.string(), z.unknown());
export type PublishingAuditMetadata = z.infer<typeof safeMetadata>;

export async function appendPublishingAudit(tx: AppTx, input: {
  workspaceId: WorkspaceId;
  actorUserId: UserId | null;
  actorKind: "user" | "system";
  action: PublishingAuditAction;
  targetType: "account" | "policy" | "labels" | "placement" | "attempt" | "maintenance" | "credential" | "platform_request";
  targetId: string;
  metadata: PublishingAuditMetadata;
}): Promise<void> {
  const metadata = safeMetadata.parse(input.metadata);
  await appendAudit(tx, { ...input, metadata });
}
