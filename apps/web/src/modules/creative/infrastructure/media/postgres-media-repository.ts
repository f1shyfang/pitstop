import type {
  MediaInspection,
  MediaUploadRepository,
  RecoverableMediaUpload,
  UploadContext,
} from "../../application/media-service";
import { messageMediaCandidate } from "./message-source";

export interface MediaSqlTx {
  unsafe<T extends Record<string, unknown>>(
    query: string,
    values?: readonly unknown[],
  ): Promise<T[]>;
}

/** Query adapter bound to the AppTx owned by Identity's workspace callback. */
export type MediaSql = MediaSqlTx;

type MediaRow = {
  workspace_id: string;
  created_by?: string;
  id: string;
  object_key: string;
  context: string;
  upload_state: string;
  quota_state: string;
  multipart_state: string;
  multipart_upload_id: string | null;
  upload_token_hash: string | null;
  part_size: number;
  expected_parts: number;
  declared_bytes: number | string;
  reservation_id: string | null;
  storage_version: string | null;
  expires_at: Date | string;
  status: "staging" | "validating" | "ready" | "rejected" | "archived";
  version: number;
  byte_size: number | string | null;
  mime: string | null;
  checksum_sha256: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
};

function toUpload(row: MediaRow) {
  return {
    id: row.id,
    actorId: row.created_by,
    objectKey: row.object_key,
    context:
      row.context as import("../../application/media-service").UploadContext,
    declaredBytes: Number(row.declared_bytes),
    reservationId: row.reservation_id,
    uploadTokenHash: row.upload_token_hash ?? undefined,
    multipartUploadId: row.multipart_upload_id ?? undefined,
    multipartState: row.multipart_state,
    partSize: row.part_size,
    expectedParts: row.expected_parts,
    reservationKey: `creative:upload:${row.id}`,
    uploadState: row.upload_state,
    quotaState: row.quota_state,
    storageVersion: row.storage_version ?? undefined,
    expiresAt: new Date(row.expires_at),
    status: row.status,
    version: Number(row.version),
    byteSize: row.byte_size === null ? undefined : Number(row.byte_size),
    mime: row.mime ?? undefined,
    checksumSha256: row.checksum_sha256 ?? undefined,
    width: row.width ?? undefined,
    height: row.height ?? undefined,
    durationMs: row.duration_ms ?? undefined,
  };
}

const SELECT_UPLOAD = `SELECT id, created_by, object_key, context, declared_bytes, reservation_id, storage_version, expires_at,
  status, upload_state, quota_state, multipart_state, multipart_upload_id, upload_token_hash, part_size, expected_parts,
  version, byte_size, mime, checksum_sha256, width, height, duration_ms
  FROM creative_media WHERE workspace_id = $1 AND id = $2`;

/** Raw SQL adapter keeps every lookup scoped by the Identity supplied workspace. */
export function createPostgresMediaUploadRepository(
  sql: MediaSql,
): MediaUploadRepository {
  return {
    async createIntent(input) {
      await sql.unsafe(
        `INSERT INTO creative_media
          (workspace_id, created_by, id, object_key, context, declared_bytes, expires_at, status, upload_state, quota_state)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'staging', 'initializing', 'reserve_pending')`,
        [
          input.workspaceId,
          input.actorId,
          input.uploadId,
          input.objectKey,
          input.context,
          input.declaredBytes,
          input.expiresAt,
        ],
      );
    },

    async createIntentOnce(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `INSERT INTO creative_media
          (workspace_id, created_by, id, object_key, context, declared_bytes, expires_at, status, upload_state, quota_state)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'staging', 'initializing', 'reserve_pending')
         ON CONFLICT (workspace_id, id) DO NOTHING
         RETURNING id`,
        [
          input.workspaceId,
          input.actorId,
          input.uploadId,
          input.objectKey,
          input.context,
          input.declaredBytes,
          input.expiresAt,
        ],
      );
      return rows.length === 1;
    },

    async claimResume(input) {
      const [locked] = await sql.unsafe<{ id: string }>(
        `SELECT id FROM creative_media
          WHERE workspace_id = $1 AND id = $2
          FOR UPDATE`,
        [input.workspaceId, input.uploadId],
      );
      if (!locked) return null;
      const rows = await sql.unsafe<{ recovery_fence: number }>(
        `UPDATE creative_media
            SET recovery_lease_token = $4, recovery_lease_until = $5,
                recovery_fence = recovery_fence + 1, version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status = 'staging'
            AND upload_state = 'multipart_uploading' AND multipart_state = 'uploading'
            AND quota_state = 'reserved' AND reservation_id IS NOT NULL
            AND upload_token_hash = $3 AND multipart_upload_id IS NOT NULL
            AND expires_at > clock_timestamp() AND $5::timestamptz > clock_timestamp()
            AND recovery_fence >= 0 AND recovery_fence < 2147483647
            AND (recovery_lease_token IS NULL OR recovery_lease_until <= clock_timestamp())
          RETURNING recovery_fence`,
        [
          input.workspaceId,
          input.uploadId,
          input.expectedUploadTokenHash,
          input.leaseToken,
          input.leaseUntil,
        ],
      );
      return rows[0]
        ? {
            token: input.leaseToken,
            fence: Number(rows[0].recovery_fence),
            leaseUntil: input.leaseUntil,
          }
        : null;
    },

    async persistResume(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media
            SET upload_token_hash = $7, multipart_upload_id = $8, part_size = $9,
                expected_parts = $10, version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status = 'staging'
            AND upload_state = 'multipart_uploading' AND multipart_state = 'uploading'
            AND upload_token_hash = $6 AND multipart_upload_id = $8
            AND recovery_lease_token = $3 AND recovery_fence = $4
            AND recovery_lease_until = $5 AND recovery_lease_until > clock_timestamp()
            AND expires_at > clock_timestamp()
          RETURNING id`,
        [
          input.workspaceId,
          input.uploadId,
          input.lease.token,
          input.lease.fence,
          input.lease.leaseUntil,
          input.expectedUploadTokenHash,
          input.uploadTokenHash,
          input.multipartUploadId,
          input.partSize,
          input.expectedParts,
        ],
      );
      if (rows.length !== 1)
        throw new Error("Media upload session changed while resuming.");
    },

    async assertCleanupLease(input) {
      const [locked] = await sql.unsafe<{ id: string }>(
        `SELECT id FROM creative_media
          WHERE workspace_id = $1 AND id = $2
          FOR UPDATE`,
        [input.workspaceId, input.uploadId],
      );
      if (!locked) throw new Error("Media cleanup lease is no longer valid.");
      const rows = await sql.unsafe<{ id: string }>(
        `SELECT id FROM creative_media
          WHERE workspace_id = $1 AND id = $2 AND status = 'rejected'
            AND upload_state = 'cleanup_pending'
            AND recovery_lease_token = $3 AND recovery_fence = $4
            AND recovery_lease_until = $5 AND recovery_lease_until > clock_timestamp()`,
        [
          input.workspaceId,
          input.uploadId,
          input.lease.token,
          input.lease.fence,
          input.lease.leaseUntil,
        ],
      );
      if (rows.length !== 1)
        throw new Error("Media cleanup lease is no longer valid.");
    },

    async assertFinalizeLease(input) {
      const [locked] = await sql.unsafe<{ id: string }>(
        `SELECT id FROM creative_media
          WHERE workspace_id = $1 AND id = $2
          FOR UPDATE`,
        [input.workspaceId, input.uploadId],
      );
      if (!locked) throw new Error("Media upload lease is no longer valid.");
      const rows = await sql.unsafe<{ id: string }>(
        `SELECT id FROM creative_media
          WHERE workspace_id = $1 AND id = $2 AND status = 'validating'
            AND recovery_lease_token = $3 AND recovery_fence = $4
            AND recovery_lease_until = $5 AND recovery_lease_until > clock_timestamp()`,
        [
          input.workspaceId,
          input.uploadId,
          input.lease.token,
          input.lease.fence,
          input.lease.leaseUntil,
        ],
      );
      if (rows.length !== 1)
        throw new Error("Media upload lease is no longer valid.");
    },

    async markReserved(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET reservation_id = $3, quota_state = 'reserved', updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND upload_state = 'initializing' AND quota_state = 'reserve_pending'
          RETURNING id`,
        [input.workspaceId, input.uploadId, input.reservationId],
      );
      if (rows.length !== 1)
        throw new Error("Media intent changed while reserving quota.");
    },

    async markMultipartCreating(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET upload_state = 'multipart_creating', multipart_state = 'create_pending', updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND quota_state = 'reserved' AND upload_state = 'initializing' RETURNING id`,
        [input.workspaceId, input.uploadId],
      );
      if (rows.length !== 1)
        throw new Error("Media intent changed before multipart creation.");
    },

    async markUploadStaging(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET upload_state = 'multipart_uploading', multipart_state = 'uploading', upload_token_hash = $3,
            multipart_upload_id = $4, part_size = $5, expected_parts = $6, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND quota_state = 'reserved' AND upload_state = 'multipart_creating' RETURNING id`,
        [
          input.workspaceId,
          input.uploadId,
          input.uploadTokenHash,
          input.multipartUploadId,
          input.partSize,
          input.expectedParts,
        ],
      );
      if (rows.length !== 1)
        throw new Error(
          "Media intent changed while creating its upload session.",
        );
    },

    async createStaging(input) {
      await sql.unsafe(
        `INSERT INTO creative_media
          (workspace_id, created_by, id, object_key, context, declared_bytes, reservation_id, expires_at, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'staging')`,
        [
          input.workspaceId,
          input.actorId,
          input.uploadId,
          input.objectKey,
          input.context,
          input.declaredBytes,
          input.reservationId,
          input.expiresAt,
        ],
      );
    },

    async getStaging(input) {
      const [row] = await sql.unsafe<MediaRow>(SELECT_UPLOAD, [
        input.workspaceId,
        input.uploadId,
      ]);
      return row ? toUpload(row) : null;
    },

    async getReadyForAccess(input) {
      const [row] = await sql.unsafe<{
        id: string;
        object_key: string;
        context: string;
        version: number;
        storage_version: string | null;
        byte_size: number | string | null;
        mime: string | null;
      }>(
        `SELECT id, object_key, context, version, storage_version, byte_size, mime
           FROM creative_media
          WHERE workspace_id = $1 AND id = $2 AND version = $3 AND status = 'ready' AND upload_state = 'complete'
          FOR SHARE`,
        [input.workspaceId, input.uploadId, input.expectedVersion],
      );
      return row?.storage_version && row.byte_size !== null && row.mime
        ? {
            id: row.id,
            objectKey: row.object_key,
            context: row.context as UploadContext,
            status: "ready" as const,
            version: Number(row.version),
            storageVersion: row.storage_version,
            byteSize: Number(row.byte_size),
            mime: row.mime,
          }
        : null;
    },

    async claimFinalize(input) {
      const [locked] = await sql.unsafe<{ id: string }>(
        `SELECT id FROM creative_media
          WHERE workspace_id = $1 AND id = $2
          FOR UPDATE`,
        [input.workspaceId, input.uploadId],
      );
      if (!locked) return null;
      const rows = await sql.unsafe<{ recovery_fence: number }>(
        `UPDATE creative_media SET status = 'validating', upload_state = 'multipart_completing',
            multipart_state = 'complete_pending', recovery_lease_token=$4,
            recovery_lease_until=$5, recovery_fence=recovery_fence+1,
            version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status = 'staging'
            AND upload_state = 'multipart_uploading' AND multipart_state = 'uploading'
            AND quota_state = 'reserved' AND reservation_id IS NOT NULL
            AND upload_token_hash = $3 AND expires_at > clock_timestamp()
            AND $5::timestamptz > clock_timestamp()
            AND recovery_fence >= 0 AND recovery_fence < 2147483647
            AND (recovery_lease_token IS NULL OR recovery_lease_until <= clock_timestamp())
          RETURNING recovery_fence`,
        [
          input.workspaceId,
          input.uploadId,
          input.uploadTokenHash,
          input.leaseToken,
          input.leaseUntil,
        ],
      );
      return rows[0]
        ? {
            token: input.leaseToken,
            fence: Number(rows[0].recovery_fence),
            leaseUntil: input.leaseUntil,
          }
        : null;
    },

    async releaseFinalizeClaim(input) {
      await sql.unsafe(
        `UPDATE creative_media SET recovery_lease_token=NULL,recovery_lease_until=NULL,updated_at=now()
          WHERE workspace_id=$1 AND id=$2 AND recovery_lease_token=$3 AND recovery_fence=$4`,
        [
          input.workspaceId,
          input.uploadId,
          input.lease.token,
          input.lease.fence,
        ],
      );
    },

    async markReady(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET status = 'ready', upload_state = 'complete', quota_state = 'committed', byte_size = $3, mime = $4, storage_version = $9,
            checksum_sha256 = $5, width = $6, height = $7, duration_ms = $8,
            version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status = 'validating'
            AND ($10::uuid IS NULL OR (recovery_lease_token=$10 AND recovery_fence=$11 AND recovery_lease_until>clock_timestamp()))
          RETURNING id`,
        [
          input.workspaceId,
          input.uploadId,
          input.byteSize,
          input.mime,
          input.checksumSha256,
          input.width ?? null,
          input.height ?? null,
          input.durationMs ?? null,
          input.storageVersion,
          input.lease?.token ?? null,
          input.lease?.fence ?? null,
        ],
      );
      if (rows.length !== 1)
        throw new Error("Media verification state changed before commit.");
    },

    async recordVerified(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET upload_state = 'quota_commit_pending', multipart_state = 'complete', quota_state = 'commit_pending', byte_size = $3,
            mime = $4, checksum_sha256 = $5, width = $6, height = $7, duration_ms = $8, storage_version = $9,
            updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status = 'validating'
            AND ($10::uuid IS NULL OR (recovery_lease_token=$10 AND recovery_fence=$11 AND recovery_lease_until>clock_timestamp()))
          RETURNING id`,
        [
          input.workspaceId,
          input.uploadId,
          input.byteSize,
          input.mime,
          input.checksumSha256,
          input.width ?? null,
          input.height ?? null,
          input.durationMs ?? null,
          input.storageVersion,
          input.lease?.token ?? null,
          input.lease?.fence ?? null,
        ],
      );
      if (rows.length !== 1)
        throw new Error(
          "Media verification intent changed before quota commit.",
        );
    },

    async markCleanupPending(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET status = 'rejected', upload_state = 'cleanup_pending',
            multipart_state = 'abort_pending',
            quota_state = CASE
              WHEN quota_state IN ('committed', 'deleted') THEN quota_state
              WHEN reservation_id IS NULL THEN 'reserve_pending'
              ELSE 'release_pending'
            END,
            storage_version = COALESCE($3, storage_version),
            version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status IN ('staging', 'validating')
            AND ($4::uuid IS NULL OR (recovery_lease_token=$4 AND recovery_fence=$5 AND recovery_lease_until>clock_timestamp()))
          RETURNING id`,
        [
          input.workspaceId,
          input.uploadId,
          input.storageVersion ?? null,
          input.lease?.token ?? null,
          input.lease?.fence ?? null,
        ],
      );
      if (rows.length !== 1)
        throw new Error("Media cleanup state changed before cleanup began.");
    },

    async markQuotaState(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET quota_state = CASE
            WHEN quota_state IN ('committed', 'deleted') AND $3 <> 'deleted'
              THEN quota_state
            ELSE $3
          END, updated_at = now()
          WHERE workspace_id = $1 AND id = $2
            AND ($4::uuid IS NULL OR (recovery_lease_token=$4 AND recovery_fence=$5 AND recovery_lease_until>clock_timestamp()))
          RETURNING id`,
        [
          input.workspaceId,
          input.uploadId,
          input.state,
          input.lease?.token ?? null,
          input.lease?.fence ?? null,
        ],
      );
      if (rows.length !== 1)
        throw new Error("Media quota projection changed during cleanup.");
    },

    async finishCleanup(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET upload_state = 'complete', multipart_state = 'aborted',
            quota_state = CASE
              WHEN quota_state IN ('committed', 'deleted') AND $3 <> 'deleted'
                THEN quota_state
              ELSE $3
            END,
            updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status = 'rejected'
            AND upload_state = 'cleanup_pending'
            AND ($4::uuid IS NULL OR (recovery_lease_token=$4 AND recovery_fence=$5 AND recovery_lease_until>clock_timestamp()))
          RETURNING id`,
        [
          input.workspaceId,
          input.uploadId,
          input.state,
          input.lease?.token ?? null,
          input.lease?.fence ?? null,
        ],
      );
      if (rows.length !== 1)
        throw new Error("Media cleanup state changed before completion.");
    },

    async recordEffectIntent(input) {
      const [row] = await sql.unsafe<{
        id: string;
        outcome: "intent" | "unknown" | "deleted";
        provider_request_id: string | null;
      }>(
        `INSERT INTO creative_media_effects
          (workspace_id,media_id,actor_id,effect_kind,reservation_key,object_key,object_version,multipart_upload_id,command_binding_sha256,
           outcome,recovery_lease_token,recovery_lease_until,recovery_fence)
         SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,'intent',$10,$11,$12
          WHERE EXISTS (SELECT 1 FROM creative_media WHERE workspace_id=$1 AND id=$2 AND created_by=$3
            AND recovery_lease_token=$10 AND recovery_fence=$12 AND recovery_lease_until>clock_timestamp())
         ON CONFLICT (workspace_id,media_id,effect_kind) DO UPDATE SET
           recovery_lease_token=EXCLUDED.recovery_lease_token,recovery_lease_until=EXCLUDED.recovery_lease_until,
           recovery_fence=EXCLUDED.recovery_fence,updated_at=now()
         WHERE creative_media_effects.reservation_key=EXCLUDED.reservation_key
           AND creative_media_effects.object_key=EXCLUDED.object_key
           AND creative_media_effects.object_version IS NOT DISTINCT FROM EXCLUDED.object_version
           AND creative_media_effects.multipart_upload_id IS NOT DISTINCT FROM EXCLUDED.multipart_upload_id
           AND creative_media_effects.command_binding_sha256=EXCLUDED.command_binding_sha256
           AND creative_media_effects.outcome IN ('intent','unknown','deleted')
         RETURNING id,outcome,provider_request_id`,
        [
          input.workspaceId,
          input.uploadId,
          input.actorId,
          input.effectKind,
          input.reservationKey,
          input.objectKey,
          input.objectVersion,
          input.multipartUploadId ?? null,
          input.commandBindingSha256,
          input.lease.token,
          input.lease.leaseUntil,
          input.lease.fence,
        ],
      );
      if (!row)
        throw new Error("Media delete effect binding or lease changed.");
      return {
        id: row.id,
        outcome: row.outcome,
        providerRequestId: row.provider_request_id ?? undefined,
      };
    },

    async recordEffectReceipt(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media_effects e SET provider_request_id=COALESCE(e.provider_request_id,$10),outcome=$11,confirmed_at=now(),updated_at=now()
          FROM creative_media m
         WHERE e.workspace_id=$1 AND e.media_id=$2 AND e.actor_id=$3 AND e.effect_kind=$4
           AND e.reservation_key=$5 AND e.object_key=$6 AND e.object_version IS NOT DISTINCT FROM $7::text
           AND e.multipart_upload_id IS NOT DISTINCT FROM $8 AND e.command_binding_sha256=$9
           AND e.recovery_lease_token=$12 AND e.recovery_lease_until=$13::timestamptz AND e.recovery_fence=$14 AND e.recovery_lease_until>clock_timestamp()
           AND m.workspace_id=e.workspace_id AND m.id=e.media_id AND m.created_by=$3
           AND m.recovery_lease_token=$12 AND m.recovery_lease_until=$13::timestamptz AND m.recovery_fence=$14 AND m.recovery_lease_until>clock_timestamp()
           AND (e.outcome IN ('intent','unknown') OR (e.outcome='deleted' AND e.provider_request_id=$10))
         RETURNING e.id`,
        [
          input.workspaceId,
          input.uploadId,
          input.actorId,
          input.effectKind,
          input.reservationKey,
          input.objectKey,
          input.objectVersion,
          input.multipartUploadId ?? null,
          input.commandBindingSha256,
          input.providerRequestId,
          input.outcome,
          input.lease.token,
          input.lease.leaseUntil,
          input.lease.fence,
        ],
      );
      if (!rows.length)
        throw new Error(
          "Media delete receipt could not be fenced to its intent.",
        );
    },

    async registerVerifiedOutput(input) {
      const rows = await sql.unsafe<{
        id: string;
        version: number;
        status: "ready";
        context: "generated_output";
      }>(
        `INSERT INTO creative_media
          (workspace_id, created_by, id, object_key, storage_version, source_job_id, reservation_id, context,
           declared_bytes, byte_size, mime, checksum_sha256, width, height, duration_ms, status, upload_state,
           multipart_state, quota_state, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'generated_output', $8, $8, $9, $10, $11, $12, $13,
                 'ready', 'complete', 'complete', 'committed', now() + interval '100 years')
         ON CONFLICT (workspace_id, id) DO UPDATE SET updated_at = now()
           WHERE creative_media.status = 'ready' AND creative_media.context = 'generated_output'
             AND creative_media.object_key = EXCLUDED.object_key AND creative_media.storage_version = EXCLUDED.storage_version
             AND creative_media.source_job_id = EXCLUDED.source_job_id AND creative_media.reservation_id = EXCLUDED.reservation_id
             AND creative_media.byte_size = EXCLUDED.byte_size AND creative_media.mime = EXCLUDED.mime
             AND creative_media.checksum_sha256 = EXCLUDED.checksum_sha256
         RETURNING id, version, status, context`,
        [
          input.workspaceId,
          input.actorId,
          input.assetId,
          input.objectKey,
          input.objectVersion,
          input.sourceJobId,
          input.reservationId,
          input.bytes,
          input.mime,
          input.checksumSha256,
          input.width ?? null,
          input.height ?? null,
          input.durationMs ?? null,
        ],
      );
      if (rows.length !== 1)
        throw new Error(
          "Generated media idempotency key conflicts with different persisted bytes.",
        );
      return {
        ...rows[0],
        version: Number(rows[0].version),
        context: "generated_output",
        status: "ready",
      };
    },

    async listRecoverable(input) {
      const rows = await sql.unsafe<{
        workspace_id: string;
        created_by: string;
        id: string;
        object_key: string;
        context: UploadContext;
        declared_bytes: number | string;
        reservation_id: string | null;
        reservation_key: string;
        quota_state: string;
        upload_state: string;
        multipart_state: string;
        multipart_upload_id: string | null;
        part_size: number;
        expected_parts: number;
        status: string;
        expires_at: Date | string;
        storage_version: string | null;
        byte_size: number | string | null;
        mime: MediaInspection["mime"] | null;
        checksum_sha256: string | null;
        width: number | null;
        height: number | null;
        duration_ms: number | null;
      }>(
        `SELECT m.workspace_id, m.created_by, m.id, m.object_key, m.context, m.declared_bytes, m.reservation_id,
                ('creative:upload:' || m.id::text) AS reservation_key, m.quota_state, m.upload_state,
                m.multipart_state, m.multipart_upload_id, m.part_size, m.expected_parts, m.status,
                m.expires_at, m.storage_version, m.byte_size, m.mime, m.checksum_sha256, m.width,
                m.height, m.duration_ms
           FROM creative_media m
          WHERE m.upload_state <> 'complete'
            AND m.status IN ('staging','validating','rejected')
            AND m.object_key = 'creative/private/' || m.workspace_id::text || '/uploads/' || m.id::text
            AND EXISTS (SELECT 1 FROM identity_workspaces w WHERE w.id=m.workspace_id)
            AND m.recovery_fence >= 0 AND m.recovery_fence < 9007199254740991
            AND (m.recovery_lease_token IS NULL OR m.recovery_lease_until <= clock_timestamp())
            AND (m.upload_state IN ('multipart_completing','quota_commit_pending','cleanup_pending')
                 OR m.expires_at <= clock_timestamp())
          ORDER BY m.updated_at ASC, m.id ASC LIMIT $1`,
        [input.limit],
      );
      return rows.map(
        (row): RecoverableMediaUpload => ({
          workspaceId: row.workspace_id,
          actorId: row.created_by,
          id: row.id,
          objectKey: row.object_key,
          reservationId: row.reservation_id,
          context: row.context,
          declaredBytes: Number(row.declared_bytes),
          reservationKey: row.reservation_key,
          quotaState: row.quota_state,
          uploadState: row.upload_state,
          multipartState: row.multipart_state,
          multipartUploadId: row.multipart_upload_id ?? undefined,
          partSize: row.part_size,
          expectedParts: row.expected_parts,
          status: row.status,
          expiresAt: new Date(row.expires_at),
          storageVersion: row.storage_version ?? undefined,
          byteSize: row.byte_size === null ? undefined : Number(row.byte_size),
          mime: row.mime ?? undefined,
          checksumSha256: row.checksum_sha256 ?? undefined,
          width: row.width ?? undefined,
          height: row.height ?? undefined,
          durationMs: row.duration_ms ?? undefined,
        }),
      );
    },

    async markRejected(input) {
      await sql.unsafe(
        `UPDATE creative_media SET status = 'rejected', version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status IN ('staging', 'validating')`,
        [input.workspaceId, input.uploadId],
      );
    },

    async listReady(input) {
      const rows = await sql.unsafe<{
        id: string;
        context: string;
        byte_size: number | string | null;
        mime: string | null;
        checksum_sha256: string | null;
        width: number | null;
        height: number | null;
        duration_ms: number | null;
        version: number;
        created_at: string;
      }>(
        `SELECT id, context, byte_size, mime, checksum_sha256, width, height, duration_ms, version,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
           FROM creative_media m
          WHERE workspace_id = $1 AND status = 'ready'
            ${input.forMessage ? `AND ${messageMediaCandidate}` : ""}
            AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
            AND ($4::text IS NULL OR id::text ILIKE '%' || $4 || '%' OR context ILIKE '%' || $4 || '%' OR mime ILIKE '%' || $4 || '%')
            AND ($5::text IS NULL OR context = $5)
          ORDER BY m.created_at DESC, id DESC LIMIT $6`,
        [
          input.workspaceId,
          input.cursor?.createdAt ?? null,
          input.cursor?.id ?? null,
          input.search ?? null,
          input.context ?? null,
          input.limit,
        ],
      );
      return rows.map((row) => ({
        id: row.id,
        status: "ready" as const,
        context: row.context as UploadContext,
        byteSize: Number(row.byte_size),
        mime: row.mime!,
        checksumSha256: row.checksum_sha256!,
        width: row.width,
        height: row.height,
        durationMs: row.duration_ms,
        version: Number(row.version),
        // Preserve all six fractional digits for the next keyset predicate.
        createdAt: row.created_at,
      }));
    },
  };
}

export const mediaUploadSql = { SELECT_UPLOAD };
