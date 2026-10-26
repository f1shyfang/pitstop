import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { registerAuditActions } from "@/lib/audit";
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
  "publishing.connection.capacity_settled",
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
          values: ["draft", "scheduled", "blocked", "failed", "published"],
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
    "connection.capacity_settled": {
      targetType: "oauth_operation",
      metadata: {
        action: {
          kind: "enum",
          values: ["attached", "definite_failure", "deleted"],
        },
        provider_result: { kind: "uuid" },
        connection_version: { kind: "integer", min: 1, max: 2147483647 },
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
      state: z.enum(["draft", "scheduled", "blocked", "failed", "published"]),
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
  "publishing.connection.capacity_settled": z
    .object({
      action: z.enum(["attached", "definite_failure", "deleted"]),
      provider_result: z.string().uuid(),
      connection_version: z.number().int().positive(),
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
      | "platform_request"
      | "oauth_operation";
    targetId: string;
    metadata: z.infer<(typeof publishingAuditMetadataSchemas)[Action]>;
  }>;
}[PublishingAuditAction];

export async function appendPublishingAudit(
  tx: { execute(query: ReturnType<typeof sql>): Promise<unknown> },
  input: PublishingAuditInput,
): Promise<string> {
  const metadata = publishingAuditMetadataSchemas[input.action].parse(
    input.metadata,
  );
  const serialized = JSON.stringify(metadata);
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  if (
    !uuid.test(input.workspaceId) ||
    (input.actorUserId !== null && !uuid.test(input.actorUserId)) ||
    (input.actorKind === "system") !== (input.actorUserId === null) ||
    input.targetId.length < 1 ||
    input.targetId.length > 120 ||
    [...input.targetId].some((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code < 32 || code === 127;
    }) ||
    Buffer.byteLength(serialized, "utf8") > 2048
  )
    throw new Error("Invalid publishing audit event");
  const result = await tx.execute(sql`
    insert into identity_audit_events
      (workspace_id,actor_user_id,actor_kind,action,target_type,target_id,metadata)
    values(
      ${input.workspaceId},${input.actorUserId},${input.actorKind},
      ${input.action},${input.targetType},${input.targetId},${JSON.stringify(metadata)}::jsonb
    )
    returning id`);
  const rows = Array.isArray(result)
    ? (result as { id: string }[])
    : ((result as { rows?: { id: string }[] }).rows ?? []);
  const row = rows[0];
  if (!row?.id) throw new Error("Publishing audit event was not persisted");
  return row.id;
}
