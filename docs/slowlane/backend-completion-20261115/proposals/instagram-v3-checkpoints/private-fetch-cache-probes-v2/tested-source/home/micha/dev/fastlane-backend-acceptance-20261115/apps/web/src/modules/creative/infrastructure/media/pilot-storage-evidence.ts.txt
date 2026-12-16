import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { appendAudit } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import { assertServiceCapability } from "@/lib/jobs/service";
import type {
  PilotStorageDeleted,
  PilotStorageEvidenceBinding,
  PilotStorageIntent,
  PilotStorageLocator,
} from "@/modules/billing/application/pilot-storage-quota";
import type { WorkspaceId } from "@/modules/identity/domain/ids";
import { registerCreativeAuditActions } from "../audit";
import { mediaDeleteBindingSha256 } from "./media-quota-evidence";

function rows<T>(value: unknown): T[] {
  return Array.isArray(value) ? value : ((value as { rows?: T[] }).rows ?? []);
}
function fail(): never {
  throw new Error("Persisted Creative pilot storage evidence is unavailable.");
}
type Media = {
  id: string;
  workspace_id: string;
  created_by: string;
  declared_bytes: string;
  object_key: string;
  reservation_id: string | null;
  quota_ledger_family: "legacy" | "pilot" | null;
  context: string;
  status: string;
  upload_state: string;
  quota_state: string;
  byte_size: string | null;
  storage_version: string | null;
  multipart_upload_id: string | null;
  mime: string | null;
  checksum_sha256: string | null;
  version: number;
};
export function creativeStorageBindingHash(row: {
  workspaceId: string;
  mediaId: string;
  actorId: string;
  declaredBytes: string;
  objectKey: string;
}) {
  return createHash("sha256")
    .update(
      [
        row.workspaceId,
        row.mediaId,
        row.actorId,
        row.declaredBytes,
        row.objectKey,
      ].join("\n"),
    )
    .digest("hex");
}
function intent(row: Media): PilotStorageIntent {
  if (
    row.object_key !==
      `creative/private/${row.workspace_id}/uploads/${row.id}` ||
    row.context === "generated_output" ||
    !/^[1-9][0-9]*$/.test(row.declared_bytes)
  )
    fail();
  return {
    workspaceId: row.workspace_id,
    mediaId: row.id,
    actorId: row.created_by,
    declaredBytes: row.declared_bytes,
    reservationId: row.reservation_id,
    quotaLedgerFamily: row.quota_ledger_family,
    status: row.status,
    uploadState: row.upload_state,
    quotaState: row.quota_state,
    bindingHash: creativeStorageBindingHash({
      workspaceId: row.workspace_id,
      mediaId: row.id,
      actorId: row.created_by,
      declaredBytes: row.declared_bytes,
      objectKey: row.object_key,
    }),
  };
}
async function lock(tx: AppTx, locator: PilotStorageLocator): Promise<Media> {
  const [row] = rows<Media>(
    await tx.execute(
      sql`SELECT id,workspace_id,created_by,declared_bytes::text,object_key,reservation_id,quota_ledger_family,context,status,upload_state,quota_state,byte_size::text,storage_version,multipart_upload_id,mime,checksum_sha256,version FROM creative_media WHERE workspace_id=${locator.workspaceId} AND id=${locator.mediaId} FOR UPDATE`,
    ),
  );
  if (!row) fail();
  intent(row);
  return row;
}
export function createCreativePilotStorageEvidenceBinding(): PilotStorageEvidenceBinding {
  const deletions = new WeakMap<
    object,
    { deadline: string | Date; actorId: string; bindingHash: string }
  >();
  return {
    async lockIntent(tx, locator) {
      const row = await lock(tx, locator);
      return intent(row);
    },
    async lockVerified(tx, locator) {
      const row = await lock(tx, locator);
      if (
        row.byte_size !== row.declared_bytes ||
        !row.storage_version ||
        !row.mime ||
        !row.checksum_sha256 ||
        !/^[0-9a-f]{64}$/.test(row.checksum_sha256) ||
        !(
          (row.status === "validating" &&
            row.quota_state === "commit_pending" &&
            row.upload_state === "quota_commit_pending") ||
          (row.status === "ready" &&
            row.quota_state === "committed" &&
            row.upload_state === "complete")
        )
      )
        fail();
      return {
        ...intent(row),
        actualBytes: row.byte_size,
        objectVersion: row.storage_version,
        checksumSha256: row.checksum_sha256,
        evidenceId: `${row.id}:${row.version}`,
      };
    },
    async fenceCaptureRecovery(tx, capability, locator) {
      assertServiceCapability(capability, "creative.jobs.run");
      const live = rows(
        await tx.execute(
          sql`UPDATE creative_media SET updated_at=clock_timestamp() WHERE workspace_id=${locator.workspaceId} AND id=${locator.mediaId} AND quota_ledger_family='pilot' AND reservation_id IS NOT NULL AND status='validating' AND upload_state='quota_commit_pending' AND quota_state='commit_pending' AND recovery_lease_token=${locator.leaseToken} AND recovery_fence=${locator.fenceVersion} AND recovery_lease_until>clock_timestamp() AND byte_size=declared_bytes AND storage_version IS NOT NULL AND mime IS NOT NULL AND checksum_sha256 IS NOT NULL RETURNING id`,
        ),
      );
      if (live.length !== 1) fail();
    },
    async attachReservation(tx, facts, reservationId) {
      const selected = rows(
        await tx.execute(
          sql`UPDATE creative_media SET quota_ledger_family='pilot',reservation_id=${reservationId} WHERE workspace_id=${facts.workspaceId} AND id=${facts.mediaId} AND created_by=${facts.actorId} AND declared_bytes=${facts.declaredBytes}::bigint AND (quota_ledger_family IS NULL OR quota_ledger_family='pilot') AND (reservation_id IS NULL OR reservation_id=${reservationId}) RETURNING id`,
        ),
      );
      if (selected.length !== 1) fail();
    },
    async lockDeleted(tx, locator, capability) {
      assertServiceCapability(capability, "creative.jobs.run");
      const row = await lock(tx, locator);
      await tx.execute(
        sql`SELECT id FROM creative_media_effects WHERE workspace_id=${locator.workspaceId} AND id=${locator.effectId} AND media_id=${locator.mediaId} FOR UPDATE`,
      );
      const [receipt] = rows<{
        id: string;
        actor_id: string;
        reservation_key: string;
        object_key: string;
        object_version: string | null;
        multipart_upload_id: string | null;
        provider_request_id: string;
        command_binding_sha256: string;
        recovery_lease_until: Date | string;
      }>(
        await tx.execute(
          sql`SELECT e.* FROM creative_media_effects e JOIN creative_media m ON m.workspace_id=e.workspace_id AND m.id=e.media_id WHERE e.workspace_id=${locator.workspaceId} AND e.media_id=${locator.mediaId} AND e.id=${locator.effectId} AND e.effect_kind='delete' AND e.outcome='deleted' AND e.provider_request_id IS NOT NULL AND e.recovery_lease_token=${locator.leaseToken} AND e.recovery_fence=${locator.fenceVersion} AND m.recovery_lease_token=e.recovery_lease_token AND m.recovery_fence=e.recovery_fence AND m.recovery_lease_until=e.recovery_lease_until AND e.recovery_lease_until>clock_timestamp()`,
        ),
      );
      if (
        !receipt ||
        row.status !== "rejected" ||
        row.upload_state !== "cleanup_pending" ||
        receipt.actor_id !== row.created_by ||
        receipt.reservation_key !== `creative:upload:${row.id}` ||
        receipt.object_key !== row.object_key ||
        receipt.object_version !== row.storage_version ||
        receipt.multipart_upload_id !== row.multipart_upload_id ||
        receipt.command_binding_sha256 !==
          mediaDeleteBindingSha256({
            workspaceId: row.workspace_id,
            uploadId: row.id,
            actorId: row.created_by,
            reservationKey: receipt.reservation_key,
            objectKey: row.object_key,
            objectVersion: row.storage_version,
            multipartUploadId: row.multipart_upload_id,
          })
      )
        fail();
      const facts: PilotStorageDeleted = {
        ...intent(row),
        ...locator,
        evidenceId: receipt.id,
        providerRequestId: receipt.provider_request_id,
        objectKey: row.object_key,
        objectVersion: row.storage_version,
        multipartUploadId: row.multipart_upload_id,
      };
      deletions.set(facts, {
        deadline: receipt.recovery_lease_until,
        actorId: row.created_by,
        bindingHash: receipt.command_binding_sha256,
      });
      return facts;
    },
    async auditAndFenceDeleted(tx, facts, capability) {
      assertServiceCapability(capability, "creative.jobs.run");
      const verified = deletions.get(facts);
      if (!verified) fail();
      registerCreativeAuditActions();
      const priorAudit = rows(
        await tx.execute(
          sql`SELECT id FROM identity_audit_events WHERE workspace_id=${facts.workspaceId} AND actor_user_id IS NULL AND actor_kind='system' AND action='creative.media.quota_terminal' AND target_type='media' AND target_id=${facts.mediaId} AND metadata->>'operation_id'=${facts.effectId} AND metadata->>'evidence_id'=${facts.evidenceId} AND metadata->>'initiator_id'=${facts.actorId} AND metadata->>'outcome'='deleted' LIMIT 1`,
        ),
      );
      if (priorAudit.length === 0)
        await appendAudit(tx, {
          workspaceId: facts.workspaceId as WorkspaceId,
          actorUserId: null,
          actorKind: "system",
          action: "creative.media.quota_terminal",
          targetType: "media",
          targetId: facts.mediaId,
          metadata: {
            operation_id: facts.effectId,
            evidence_id: facts.evidenceId,
            initiator_id: facts.actorId,
            outcome: "deleted",
          },
        });
      const checked = rows(
        await tx.execute(
          sql`UPDATE creative_media m SET updated_at=clock_timestamp() WHERE m.workspace_id=${facts.workspaceId} AND m.id=${facts.mediaId} AND m.created_by=${verified.actorId} AND m.reservation_id=${facts.reservationId} AND m.quota_ledger_family='pilot' AND m.recovery_lease_token=${facts.leaseToken} AND m.recovery_fence=${facts.fenceVersion} AND m.recovery_lease_until=${verified.deadline}::timestamptz AND m.recovery_lease_until>clock_timestamp() AND EXISTS (SELECT 1 FROM creative_media_effects e WHERE e.workspace_id=m.workspace_id AND e.media_id=m.id AND e.id=${facts.effectId} AND e.effect_kind='delete' AND e.outcome='deleted' AND e.actor_id=m.created_by AND e.reservation_key=${`creative:upload:${facts.mediaId}`} AND e.command_binding_sha256=${verified.bindingHash} AND e.provider_request_id=${facts.providerRequestId} AND e.object_key=m.object_key AND e.object_version IS NOT DISTINCT FROM m.storage_version AND e.multipart_upload_id IS NOT DISTINCT FROM m.multipart_upload_id AND e.recovery_lease_token=m.recovery_lease_token AND e.recovery_fence=m.recovery_fence AND e.recovery_lease_until=m.recovery_lease_until AND e.recovery_lease_until>clock_timestamp()) RETURNING id`,
        ),
      );
      if (checked.length !== 1) fail();
    },
  };
}
