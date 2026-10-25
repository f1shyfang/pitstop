import type { MediaUploadRepository, UploadContext } from "../../application/media-service";

export interface MediaSqlTx {
  unsafe<T extends Record<string, unknown>>(query: string, values?: readonly unknown[]): Promise<T[]>;
}

/** Query adapter bound to the AppTx owned by Identity's workspace callback. */
export type MediaSql = MediaSqlTx;

type MediaRow = {
  id: string;
  object_key: string;
  context: string;
  upload_state: string;
  quota_state: string;
  declared_bytes: number | string;
  reservation_id: string;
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
    objectKey: row.object_key,
    context: row.context as import("../../application/media-service").UploadContext,
    declaredBytes: Number(row.declared_bytes),
    reservationId: row.reservation_id,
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

const SELECT_UPLOAD = `SELECT id, object_key, context, declared_bytes, reservation_id, storage_version, expires_at,
  status, upload_state, quota_state, version, byte_size, mime, checksum_sha256, width, height, duration_ms
  FROM creative_media WHERE workspace_id = $1 AND id = $2`;

/** Raw SQL adapter keeps every lookup scoped by the Identity supplied workspace. */
export function createPostgresMediaUploadRepository(sql: MediaSql): MediaUploadRepository {
  return {
    async createIntent(input) {
      await sql.unsafe(
        `INSERT INTO creative_media
          (workspace_id, created_by, id, object_key, context, declared_bytes, expires_at, status, upload_state, quota_state)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'staging', 'initializing', 'reserve_pending')`,
        [input.workspaceId, input.actorId, input.uploadId, input.objectKey, input.context, input.declaredBytes, input.expiresAt],
      );
    },

    async markReserved(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET reservation_id = $3, quota_state = 'reserved', updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND upload_state = 'initializing' AND quota_state = 'reserve_pending'
          RETURNING id`, [input.workspaceId, input.uploadId, input.reservationId]);
      if (rows.length !== 1) throw new Error("Media intent changed while reserving quota.");
    },

    async markUploadStaging(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET upload_state = 'staging', updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND quota_state = 'reserved' AND upload_state = 'initializing' RETURNING id`,
        [input.workspaceId, input.uploadId],
      );
      if (rows.length !== 1) throw new Error("Media intent changed while creating its upload session.");
    },

    async createStaging(input) {
      await sql.unsafe(
        `INSERT INTO creative_media
          (workspace_id, created_by, id, object_key, context, declared_bytes, reservation_id, expires_at, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'staging')`,
        [input.workspaceId, input.actorId, input.uploadId, input.objectKey, input.context, input.declaredBytes, input.reservationId, input.expiresAt],
      );
    },

    async getStaging(input) {
      const [row] = await sql.unsafe<MediaRow>(SELECT_UPLOAD, [input.workspaceId, input.uploadId]);
      return row ? toUpload(row) : null;
    },

    async claimFinalize(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET status = 'validating', upload_state = 'validating', version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status = 'staging' AND upload_state = 'staging' AND expires_at > now()
          RETURNING id`,
        [input.workspaceId, input.uploadId],
      );
      return rows.length === 1;
    },

    async markReady(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET status = 'ready', upload_state = 'complete', quota_state = 'committed', byte_size = $3, mime = $4, storage_version = $9,
            checksum_sha256 = $5, width = $6, height = $7, duration_ms = $8,
            version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status = 'validating'
          RETURNING id`,
        [input.workspaceId, input.uploadId, input.byteSize, input.mime, input.checksumSha256, input.width ?? null, input.height ?? null, input.durationMs ?? null, input.storageVersion],
      );
      if (rows.length !== 1) throw new Error("Media verification state changed before commit.");
    },

    async recordVerified(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET upload_state = 'quota_commit_pending', quota_state = 'commit_pending', byte_size = $3,
            mime = $4, checksum_sha256 = $5, width = $6, height = $7, duration_ms = $8, storage_version = $9,
            updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status = 'validating'
          RETURNING id`,
        [input.workspaceId, input.uploadId, input.byteSize, input.mime, input.checksumSha256, input.width ?? null, input.height ?? null, input.durationMs ?? null, input.storageVersion],
      );
      if (rows.length !== 1) throw new Error("Media verification intent changed before quota commit.");
    },

    async markCleanupPending(input) {
      await sql.unsafe(
        `UPDATE creative_media SET status = 'rejected', upload_state = 'cleanup_pending', quota_state = CASE WHEN reservation_id IS NULL THEN 'reserve_pending' ELSE 'release_pending' END,
            storage_version = COALESCE($3, storage_version),
            version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status IN ('staging', 'validating')`,
        [input.workspaceId, input.uploadId, input.storageVersion ?? null],
      );
    },

    async markQuotaState(input) {
      await sql.unsafe(
        `UPDATE creative_media SET quota_state = $3, updated_at = now()
          WHERE workspace_id = $1 AND id = $2`,
        [input.workspaceId, input.uploadId, input.state],
      );
    },

    async listRecoverable(input) {
      const rows = await sql.unsafe<{ workspace_id: string; id: string; object_key: string; reservation_id: string | null; quota_state: string; upload_state: string; status: string; storage_version: string | null; byte_size: number | string | null; mime: MediaInspection["mime"] | null; checksum_sha256: string | null; width: number | null; height: number | null; duration_ms: number | null }>(
        `SELECT workspace_id, id, object_key, reservation_id, quota_state, upload_state, status, storage_version, byte_size, mime, checksum_sha256, width, height, duration_ms
           FROM creative_media WHERE upload_state <> 'complete' ORDER BY updated_at ASC LIMIT $1`, [input.limit]);
      return rows.map((row) => ({
        workspaceId: row.workspace_id, id: row.id, objectKey: row.object_key, reservationId: row.reservation_id,
        reservationKey: `creative:upload:${row.id}`, quotaState: row.quota_state, uploadState: row.upload_state, status: row.status,
        storageVersion: row.storage_version ?? undefined, byteSize: row.byte_size === null ? undefined : Number(row.byte_size),
        mime: row.mime ?? undefined, checksumSha256: row.checksum_sha256 ?? undefined, width: row.width ?? undefined, height: row.height ?? undefined, durationMs: row.duration_ms ?? undefined,
      }));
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
        created_at: Date | string;
      }>(
        `SELECT id, context, byte_size, mime, checksum_sha256, width, height, duration_ms, version, created_at
           FROM creative_media
          WHERE workspace_id = $1 AND status = 'ready'
            AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
            AND ($4::text IS NULL OR id::text ILIKE '%' || $4 || '%' OR context ILIKE '%' || $4 || '%' OR mime ILIKE '%' || $4 || '%')
            AND ($5::text IS NULL OR context = $5)
          ORDER BY created_at DESC, id DESC LIMIT $6`,
        [input.workspaceId, input.cursor?.createdAt ?? null, input.cursor?.id ?? null, input.search ?? null, input.context ?? null, input.limit],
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
        createdAt: new Date(row.created_at).toISOString(),
      }));
    },
  };
}

export const mediaUploadSql = { SELECT_UPLOAD };
