import "server-only";
import { createHash } from "node:crypto";
import { sql as drizzleSql } from "drizzle-orm";
import { appendAudit } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import type { BillingTransaction } from "@/modules/billing/application/credit-ledger";
import type {
  MediaQuotaEvidencePort,
  VerifiedUploadFacts,
} from "@/modules/billing/application/media-quota";
import type { WorkspaceId } from "@/modules/identity/domain/ids";
import { registerCreativeAuditActions } from "../audit";

export const MEDIA_DELETE_AUTHORITY = "private_object_delete_receipt_v1";
const DELETE_AUTHORITY = MEDIA_DELETE_AUTHORITY;

export function mediaDeleteBindingSha256(input: {
  workspaceId: string;
  uploadId: string;
  actorId: string;
  reservationKey: string;
  objectKey: string;
  objectVersion: string | null;
  multipartUploadId?: string | null;
}) {
  const binding = JSON.stringify({
    action: "delete",
    workspaceId: input.workspaceId,
    uploadId: input.uploadId,
    actorId: input.actorId,
    reservationKey: input.reservationKey,
    objectKey: input.objectKey,
    objectVersion: input.objectVersion,
    multipartUploadId: input.multipartUploadId ?? null,
  });
  return createHash("sha256").update(binding).digest("hex");
}

function rows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  const returnedRows = (result as { rows?: T[] } | null)?.rows;
  if (Array.isArray(returnedRows)) return returnedRows;
  return Array.from(result as Iterable<T>);
}

/** Verifies only persisted, fenced private object deletion receipts. It never accepts caller-asserted evidence. */
export function createCreativeMediaQuotaEvidencePort(): MediaQuotaEvidencePort {
  return {
    async verifyAndAuditTerminalUpload(
      tx: BillingTransaction,
      facts: VerifiedUploadFacts,
    ) {
      if (
        !["deleted", "released"].includes(facts.outcome) ||
        facts.authority !== DELETE_AUTHORITY
      ) {
        throw new Error(
          "Creative media terminal evidence is not an approved deletion receipt.",
        );
      }
      const executor = tx as BillingTransaction & AppTx;
      const result = await executor.execute(drizzleSql`
        SELECT e.id AS operation_id,e.workspace_id,e.media_id,e.actor_id,e.effect_kind,e.reservation_key,
          e.object_key,e.object_version,e.multipart_upload_id,e.provider_request_id,e.command_binding_sha256,e.outcome AS effect_outcome,
          e.recovery_lease_token,e.recovery_fence,e.recovery_lease_until AS effect_lease_until,
          m.created_by,m.storage_version,m.object_key AS media_object_key,m.byte_size::text AS byte_size,
          m.reservation_id,m.status,m.upload_state,m.recovery_lease_token AS media_lease_token,
          m.recovery_fence AS media_fence,m.recovery_lease_until,
          q.account_id
        FROM creative_media_effects e
        JOIN creative_media m ON m.workspace_id=e.workspace_id AND m.id=e.media_id
        JOIN billing_media_quota_reservations q ON q.workspace_id=e.workspace_id AND q.id::text=m.reservation_id
        WHERE e.id=${facts.operationId} AND e.workspace_id=${facts.workspaceId}
          AND e.reservation_key=${facts.reservationKey} AND e.effect_kind='delete'
          AND e.outcome='deleted' AND e.provider_request_id=${facts.providerRequestId}
          AND e.recovery_lease_token=${facts.leaseToken} AND e.recovery_fence=${facts.fenceVersion}
          AND e.object_key=m.object_key AND e.object_version IS NOT DISTINCT FROM m.storage_version
          AND m.created_by=${facts.initiatorUserId} AND m.reservation_id IS NOT NULL
          AND m.status='rejected' AND m.upload_state='cleanup_pending'
          AND m.recovery_lease_token=${facts.leaseToken} AND m.recovery_fence=${facts.fenceVersion}
          AND m.recovery_lease_until > clock_timestamp()
          AND e.recovery_lease_until=m.recovery_lease_until AND e.recovery_lease_until>clock_timestamp()
          AND q.actor_id=${facts.actorId} AND q.reservation_key=${facts.reservationKey}
          AND q.upload_id=${facts.reservationKey} AND q.requested_bytes=m.declared_bytes
        FOR UPDATE OF e,m
      `);
      const [row] = rows<{
        operation_id: string;
        workspace_id: string;
        media_id: string;
        actor_id: string;
        reservation_key: string;
        object_key: string;
        object_version: string | null;
        effect_lease_until: Date | string;
        multipart_upload_id: string | null;
        provider_request_id: string;
        command_binding_sha256: string;
        effect_outcome: string;
        recovery_lease_token: string;
        recovery_fence: number;
        created_by: string;
        storage_version: string | null;
        media_object_key: string;
        byte_size: string;
        reservation_id: string;
        status: string;
        upload_state: string;
        media_lease_token: string;
        media_fence: number;
        recovery_lease_until: Date | string;
        account_id: string;
      }>(result);
      if (
        !row ||
        row.operation_id !== facts.operationId ||
        row.actor_id !== facts.actorId ||
        row.created_by !== facts.initiatorUserId ||
        row.workspace_id !== facts.workspaceId ||
        row.reservation_key !== facts.uploadId ||
        facts.uploadId !== facts.reservationKey ||
        row.effect_outcome !== "deleted" ||
        row.provider_request_id !== facts.providerRequestId ||
        row.recovery_lease_token !== facts.leaseToken ||
        row.media_lease_token !== facts.leaseToken ||
        Number(row.recovery_fence) !== facts.fenceVersion ||
        Number(row.media_fence) !== facts.fenceVersion ||
        row.object_key !== row.media_object_key ||
        row.object_key !==
          `creative/private/${row.workspace_id}/uploads/${row.media_id}` ||
        row.object_version !== row.storage_version ||
        row.status !== "rejected" ||
        row.upload_state !== "cleanup_pending" ||
        row.command_binding_sha256 !==
          mediaDeleteBindingSha256({
            workspaceId: row.workspace_id,
            uploadId: row.media_id,
            actorId: row.actor_id,
            reservationKey: row.reservation_key,
            objectKey: row.object_key,
            objectVersion: row.object_version,
            multipartUploadId: row.multipart_upload_id,
          }) ||
        (facts.outcome === "deleted" &&
          (facts.actualBytes === undefined ||
            row.byte_size === null ||
            BigInt(facts.actualBytes) !== BigInt(row.byte_size))) ||
        (facts.outcome === "released" && facts.actualBytes !== undefined)
      ) {
        throw new Error(
          "Creative media deletion receipt does not match its durable upload binding.",
        );
      }
      const leaseUntil = new Date(row.recovery_lease_until).getTime();
      if (!Number.isFinite(leaseUntil) || leaseUntil <= Date.now())
        throw new Error("Creative media deletion lease has expired.");

      const auditQuery = () =>
        executor.execute(drizzleSql`
        SELECT id FROM identity_audit_events
         WHERE workspace_id=${facts.workspaceId} AND actor_user_id IS NULL AND actor_kind='system'
           AND action='creative.media.quota_terminal' AND target_type='media' AND target_id=${row.media_id}
           AND metadata->>'operation_id'=${facts.operationId} AND metadata->>'evidence_id'=${facts.evidenceId}
           AND metadata->>'initiator_id'=${facts.initiatorUserId} AND metadata->>'outcome'=${facts.outcome}
         ORDER BY created_at DESC,id DESC LIMIT 1
      `);
      let auditId = rows<{ id: string }>(await auditQuery())[0]?.id;
      const audit = {
        workspaceId: facts.workspaceId as WorkspaceId,
        actorUserId: null,
        actorKind: "system" as const,
        action: "creative.media.quota_terminal",
        targetType: "media",
        targetId: row.media_id,
        metadata: {
          operation_id: facts.operationId,
          evidence_id: facts.evidenceId,
          initiator_id: facts.initiatorUserId,
          outcome: facts.outcome,
        },
      };
      if (!auditId) {
        registerCreativeAuditActions();
        await appendAudit(executor, audit);
        auditId = rows<{ id: string }>(await auditQuery())[0]?.id;
      }
      if (!auditId)
        throw new Error("Creative media terminal audit was not persisted.");

      return {
        operationId: row.operation_id,
        workspaceId: row.workspace_id,
        initiatorUserId: row.created_by,
        uploadId: row.reservation_key,
        accountId: row.account_id,
        providerRequestId: row.provider_request_id,
        leaseToken: row.recovery_lease_token,
        fenceVersion: Number(row.recovery_fence),
        evidenceId: facts.evidenceId,
        authority: DELETE_AUTHORITY,
        outcome: facts.outcome,
        actualBytes: facts.outcome === "released" ? null : row.byte_size,
        auditId,
      };
    },
  };
}

/** Called only inside recovery withEffect, using its already locked upload. */
export async function verifyCreativeMediaRecoveryScope(
  tx: AppTx,
  capability: import("@/lib/jobs/service").ServiceCapability,
  claim: import("@/modules/billing/infrastructure/consumer-runtime").MediaRecoveryQuotaClaim,
) {
  const { assertServiceCapability } = await import("@/lib/jobs/service");
  assertServiceCapability(capability, "creative.jobs.run");
  const [row] = rows<{
    declared_bytes: string;
    object_key: string;
    reservation_id: string | null;
  }>(
    await tx.execute(drizzleSql`
    SELECT declared_bytes::text,object_key,reservation_id FROM creative_media
    WHERE workspace_id=${claim.workspaceId} AND id=${claim.uploadId} AND created_by=${claim.actorId}
      AND recovery_lease_token=${claim.leaseToken} AND recovery_fence=${claim.fence}
      AND recovery_lease_until>clock_timestamp()
  `),
  );
  if (
    !row ||
    row.object_key !==
      `creative/private/${claim.workspaceId}/uploads/${claim.uploadId}` ||
    row.reservation_id !== claim.reservationId ||
    claim.reservationKey !== `creative:upload:${claim.uploadId}`
  )
    throw new Error("Media recovery scope does not match its live upload.");
  return { declaredBytes: row.declared_bytes };
}
