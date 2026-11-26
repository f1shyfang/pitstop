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
    "connection.changed": {
      targetType: "account",
      metadata: {
        state: {
          kind: "enum",
          values: ["connected", "reconnect_required", "disabled"],
        },
      },
    },
    "policy.changed": {
      targetType: "policy",
      metadata: { enabled: { kind: "boolean" } },
    },
    "labels.changed": {
      targetType: "labels",
      metadata: { changed: { kind: "boolean" } },
    },
    "placement.changed": {
      targetType: "placement",
      metadata: {
        state: {
          kind: "enum",
          values: [
            "draft",
            "scheduled",
            "blocked",
            "failed",
            "published",
            "cancelled",
          ],
        },
      },
    },
    "attempt.observed": {
      targetType: "attempt",
      metadata: {
        result: {
          kind: "enum",
          values: ["processing", "inbox", "public", "failed", "unknown"],
        },
      },
    },
    "maintenance.adopted": { targetType: "maintenance", metadata: {} },
    "credential.accessed": {
      targetType: "credential",
      metadata: {
        purpose: {
          kind: "enum",
          values: ["publishing", "advertising", "performance"],
        },
        operation: {
          kind: "enum",
          values: ["read", "store", "rotate", "replace", "revoke"],
        },
      },
    },
    "platform.requested": {
      targetType: "platform_request",
      metadata: {
        platform: {
          kind: "enum",
          values: ["tiktok", "instagram", "youtube", "linkedin", "other"],
        },
      },
    },
  });
  registered = true;
}

export const publishingAuditMetadataSchemas = {
  "publishing.connection.changed": z
    .object({ state: z.enum(["connected", "reconnect_required", "disabled"]) })
    .strict(),
  "publishing.policy.changed": z.object({ enabled: z.boolean() }).strict(),
  "publishing.labels.changed": z.object({ changed: z.boolean() }).strict(),
  "publishing.placement.changed": z
    .object({
      state: z.enum([
        "draft",
        "scheduled",
        "blocked",
        "failed",
        "published",
        "cancelled",
      ]),
    })
    .strict(),
  "publishing.attempt.observed": z
    .object({
      result: z.enum(["processing", "inbox", "public", "failed", "unknown"]),
    })
    .strict(),
  "publishing.maintenance.adopted": z.object({}).strict(),
  "publishing.credential.accessed": z
    .object({
      purpose: z.enum(["publishing", "advertising", "performance"]),
      operation: z.enum(["read", "store", "rotate", "replace", "revoke"]),
    })
    .strict(),
  "publishing.platform.requested": z
    .object({
      platform: z.enum(["tiktok", "instagram", "youtube", "linkedin", "other"]),
    })
    .strict(),
} as const;
export type PublishingAuditMetadata = z.infer<
  (typeof publishingAuditMetadataSchemas)[PublishingAuditAction]
>;
type PublishingAuditInput = {
  [Action in PublishingAuditAction]: Readonly<{
    workspaceId: WorkspaceId;
    actorUserId: UserId | null;
    actorKind: "user" | "system";
    action: Action;
    targetType:
      | "account"
      | "policy"
      | "labels"
      | "placement"
      | "attempt"
      | "maintenance"
      | "credential"
      | "platform_request";
    targetId: string;
    metadata: z.infer<(typeof publishingAuditMetadataSchemas)[Action]>;
  }>;
}[PublishingAuditAction];

export async function appendPublishingAudit(
  tx: AppTx,
  input: PublishingAuditInput,
): Promise<void> {
  const metadata = publishingAuditMetadataSchemas[input.action].parse(
    input.metadata,
  );
  await appendAudit(tx, { ...input, metadata });
}
