import type { MediaKind } from "../../application/media-service";
import {
  type MediaSet,
  MediaSetConflictError,
  type MediaSetMember,
  MediaSetNotFoundError,
  type MediaSetRepository,
  MediaSetValidationError,
} from "../../application/media-set-service";
import type { MediaSql, MediaSqlTx } from "./postgres-media-repository";

type SetRow = {
  id: string;
  name: string;
  media_type: MediaKind;
  version: number;
};

async function validMembers(
  tx: MediaSqlTx,
  workspaceId: string,
  members: MediaSetMember[],
  kind: MediaKind,
) {
  if (members.length === 0) return [] as Array<{ id: string; version: number }>;
  const rows = await tx.unsafe<{
    id: string;
    version: number;
    mime: string;
    status: string;
  }>(
    `SELECT id, version, mime, status FROM creative_media
      WHERE workspace_id = $1 AND id = ANY($2::uuid[]) FOR SHARE`,
    [workspaceId, members.map((member) => member.mediaId)],
  );
  if (
    rows.length !== members.length ||
    rows.some(
      (row) => row.status !== "ready" || !row.mime?.startsWith(`${kind}/`),
    )
  ) {
    throw new MediaSetValidationError(
      "Every set member must be verified, ready media of the selected type.",
    );
  }
  const byId = new Map(rows.map((row) => [row.id, Number(row.version)]));
  if (
    members.some((member) => byId.get(member.mediaId) !== member.mediaVersion)
  ) {
    throw new MediaSetConflictError(
      "A selected media item changed; reload the library and choose it again.",
    );
  }
  return members.map((member) => ({
    id: member.mediaId,
    version: byId.get(member.mediaId)!,
  }));
}

async function loadSet(
  tx: MediaSqlTx,
  workspaceId: string,
  setId: string,
  creatorId?: string,
): Promise<MediaSet | null> {
  const rows = await tx.unsafe<
    SetRow & {
      media_id: string | null;
      media_version: number | null;
      position: number | null;
    }
  >(
    `SELECT s.id, s.name, s.media_type, s.version, m.media_id, m.media_version, m.position
       FROM creative_sets s LEFT JOIN creative_set_members m
         ON m.workspace_id = s.workspace_id AND m.set_id = s.id
      WHERE s.workspace_id = $1 AND s.id = $2 AND s.archived_at IS NULL
        AND ($3::uuid IS NULL OR s.created_by=$3)
      ORDER BY m.position`,
    [workspaceId, setId, creatorId ?? null],
  );
  if (!rows.length) return null;
  const row = rows[0];
  return {
    id: row.id,
    name: row.name,
    mediaType: row.media_type,
    version: Number(row.version),
    members: rows.flatMap((member) =>
      member.media_id !== null &&
      member.media_version !== null &&
      member.position !== null
        ? [
            {
              mediaId: member.media_id,
              mediaVersion: Number(member.media_version),
              position: Number(member.position),
            },
          ]
        : [],
    ),
  };
}

export function createPostgresMediaSetRepository(
  sql: MediaSql,
): MediaSetRepository {
  return {
    async create(input) {
      // Reserve the key before validating new media. A simultaneous retry
      // waits for this transaction, including validation and the audit.
      const [set] = await sql.unsafe<SetRow>(
        `INSERT INTO creative_sets (workspace_id, created_by, name, media_type, id)
           VALUES ($1, $2, $3, $4, COALESCE($5::uuid,gen_random_uuid()))
           ON CONFLICT (id) DO NOTHING
           RETURNING id, name, media_type, version`,
        [
          input.workspaceId,
          input.actorId,
          input.name,
          input.mediaType,
          input.creationId ?? null,
        ],
      );
      if (!set) {
        // The original row is the creation receipt. Never recreate a set
        // after a rename, replacement or archive with the original key.
        const original = input.creationId
          ? await loadSet(
              sql,
              input.workspaceId,
              input.creationId,
              input.actorId,
            )
          : null;
        if (
          original?.version !== 1 ||
          original.name !== input.name ||
          original.mediaType !== input.mediaType ||
          original.members.length !== input.members.length ||
          original.members.some(
            (item, position) =>
              item.position !== position ||
              item.mediaId !== input.members[position].mediaId ||
              item.mediaVersion !== input.members[position].mediaVersion,
          )
        )
          throw new MediaSetConflictError(
            "The original set request has changed. Reload the sets before continuing.",
          );
        return { ...original, replayed: true };
      }
      const verified = await validMembers(
        sql,
        input.workspaceId,
        input.members,
        input.mediaType,
      );
      for (let position = 0; position < verified.length; position += 1) {
        const member = verified[position];
        await sql.unsafe(
          `INSERT INTO creative_set_members (workspace_id, set_id, media_id, media_version, position)
             VALUES ($1, $2, $3, $4, $5)`,
          [input.workspaceId, set.id, member.id, member.version, position],
        );
      }
      return {
        id: set.id,
        name: set.name,
        mediaType: set.media_type,
        version: Number(set.version),
        members: verified.map((m, position) => ({
          mediaId: m.id,
          mediaVersion: m.version,
          position,
        })),
      };
    },

    async get(input) {
      return loadSet(sql, input.workspaceId, input.setId);
    },

    async list(input) {
      const rows = await sql.unsafe<
        SetRow & {
          created_at: string;
          media_id: string | null;
          media_version: number | null;
          position: number | null;
        }
      >(
        `WITH page AS (
           SELECT id, workspace_id, name, media_type, version, created_at
             FROM creative_sets
            WHERE workspace_id = $1 AND archived_at IS NULL
              AND ($2::timestamptz IS NULL OR (created_at, id) < ($2::timestamptz, $3::uuid))
            ORDER BY created_at DESC, id DESC LIMIT $4
         )
         SELECT s.id, s.name, s.media_type, s.version, m.media_id, m.media_version, m.position,
                to_char(s.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
           FROM page s LEFT JOIN creative_set_members m
             ON m.workspace_id = s.workspace_id AND m.set_id = s.id
          ORDER BY s.created_at DESC, s.id DESC, m.position ASC`,
        [
          input.workspaceId,
          input.cursor?.createdAt ?? null,
          input.cursor?.id ?? null,
          input.limit,
        ],
      );
      const grouped = new Map<string, MediaSet & { createdAt: string }>();
      for (const row of rows) {
        let set = grouped.get(row.id);
        if (!set) {
          set = {
            id: row.id,
            createdAt: row.created_at,
            name: row.name,
            mediaType: row.media_type,
            version: Number(row.version),
            members: [],
          };
          grouped.set(row.id, set);
        }
        if (
          row.media_id !== null &&
          row.media_version !== null &&
          row.position !== null
        ) {
          set.members.push({
            mediaId: row.media_id,
            mediaVersion: Number(row.media_version),
            position: Number(row.position),
          });
        }
      }
      return [...grouped.values()];
    },

    async replaceMembers(input) {
      const [set] = await sql.unsafe<SetRow>(
        `SELECT id, name, media_type, version FROM creative_sets
            WHERE workspace_id = $1 AND id = $2 AND archived_at IS NULL FOR UPDATE`,
        [input.workspaceId, input.setId],
      );
      if (!set) throw new MediaSetNotFoundError("Set not found.");
      if (Number(set.version) !== input.expectedVersion)
        throw new MediaSetConflictError("Set changed; reload before saving.");
      const verified = await validMembers(
        sql,
        input.workspaceId,
        input.members,
        set.media_type,
      );
      await sql.unsafe(
        `DELETE FROM creative_set_members WHERE workspace_id = $1 AND set_id = $2`,
        [input.workspaceId, input.setId],
      );
      for (let position = 0; position < verified.length; position += 1) {
        const member = verified[position];
        await sql.unsafe(
          `INSERT INTO creative_set_members (workspace_id, set_id, media_id, media_version, position)
             VALUES ($1, $2, $3, $4, $5)`,
          [input.workspaceId, input.setId, member.id, member.version, position],
        );
      }
      const [updated] = await sql.unsafe<SetRow>(
        `UPDATE creative_sets SET name = COALESCE($4, name), version = version + 1, updated_at = now()
            WHERE workspace_id = $1 AND id = $2 AND version = $3
            RETURNING id, name, media_type, version`,
        [
          input.workspaceId,
          input.setId,
          input.expectedVersion,
          input.name ?? null,
        ],
      );
      if (!updated)
        throw new MediaSetConflictError("Set changed; reload before saving.");
      return {
        id: updated.id,
        name: updated.name,
        mediaType: updated.media_type,
        version: Number(updated.version),
        members: verified.map(
          (m, position) =>
            ({
              mediaId: m.id,
              mediaVersion: m.version,
              position,
            }) satisfies MediaSetMember,
        ),
      };
    },

    async archive(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_sets SET archived_at = now(), version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND version = $3 AND archived_at IS NULL RETURNING id`,
        [input.workspaceId, input.setId, input.expectedVersion],
      );
      if (rows.length !== 1) {
        const [existing] = await sql.unsafe<{ id: string }>(
          `SELECT id FROM creative_sets WHERE workspace_id = $1 AND id = $2 AND archived_at IS NULL`,
          [input.workspaceId, input.setId],
        );
        if (!existing) throw new MediaSetNotFoundError("Set not found.");
        throw new MediaSetConflictError(
          "Set changed; reload before archiving.",
        );
      }
    },
  };
}
