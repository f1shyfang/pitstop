import type { MediaUploadRepository } from "../../application/media-service";

export interface MediaSqlTx {
  unsafe<T extends Record<string, unknown>>(query: string, values?: readonly unknown[]): Promise<T[]>;
}

/** Query adapter bound to the AppTx owned by Identity's workspace callback. */
export type MediaSql = MediaSqlTx;

type MediaRow = {
  object_key: string;
  context: string;
  declared_bytes: number | string;
  reservation_id: string;
  expires_at: Date | string;
  status: "staging" | "validating" | "ready" | "rejected";
  byte_size: number | string | null;
  mime: string | null;
  checksum_sha256: string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
};

function toUpload(row: MediaRow) {
  return {
    objectKey: row.object_key,
    context: row.context as import("../../application/media-service").UploadContext,
    declaredBytes: Number(row.declared_bytes),
    reservationId: row.reservation_id,
    expiresAt: new Date(row.expires_at),
    status: row.status,
    byteSize: row.byte_size === null ? undefined : Number(row.byte_size),
    mime: row.mime ?? undefined,
    checksumSha256: row.checksum_sha256 ?? undefined,
    width: row.width ?? undefined,
    height: row.height ?? undefined,
    durationMs: row.duration_ms ?? undefined,
  };
}

const SELECT_UPLOAD = `SELECT object_key, context, declared_bytes, reservation_id, expires_at,
  status, byte_size, mime, checksum_sha256, width, height, duration_ms
  FROM creative_media WHERE workspace_id = $1 AND id = $2`;

/** Raw SQL adapter keeps every lookup scoped by the Identity supplied workspace. */
export function createPostgresMediaUploadRepository(sql: MediaSql): MediaUploadRepository {
  return {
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
        `UPDATE creative_media SET status = 'validating', version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status = 'staging' AND expires_at > now()
          RETURNING id`,
        [input.workspaceId, input.uploadId],
      );
      return rows.length === 1;
    },

    async markReady(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_media SET status = 'ready', byte_size = $3, mime = $4,
            checksum_sha256 = $5, width = $6, height = $7, duration_ms = $8,
            version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status = 'validating'
          RETURNING id`,
        [input.workspaceId, input.uploadId, input.byteSize, input.mime, input.checksumSha256, input.width ?? null, input.height ?? null, input.durationMs ?? null],
      );
      if (rows.length !== 1) throw new Error("Media verification state changed before commit.");
    },

    async markRejected(input) {
      await sql.unsafe(
        `UPDATE creative_media SET status = 'rejected', version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND status IN ('staging', 'validating')`,
        [input.workspaceId, input.uploadId],
      );
    },
  };
}

export const mediaUploadSql = { SELECT_UPLOAD };
