import {
  PersonaConflictError,
  PersonaNotFoundError,
  PersonaValidationError,
  type Persona,
  type PersonaAttributes,
  type PersonaRepository,
} from "../../application/persona-service";
import type { MediaSql, MediaSqlTx } from "./postgres-media-repository";

type PersonaRow = {
  id: string;
  name: string;
  attributes: PersonaAttributes;
  base_media_id: string | null;
  base_media_version: number | null;
  base_reviewed_at: Date | string | null;
  version: number;
};

function toPersona(row: PersonaRow): Persona {
  return {
    id: row.id,
    name: row.name,
    attributes: row.attributes ?? {},
    baseMediaId: row.base_media_id,
    baseMediaVersion: row.base_media_version === null ? null : Number(row.base_media_version),
    baseReviewedAt: row.base_reviewed_at ? new Date(row.base_reviewed_at).toISOString() : null,
    trainingStatus: "draft",
    version: Number(row.version),
  };
}

const FIELDS = `id, name, attributes, base_media_id, base_media_version, base_reviewed_at, version`;

export function createPostgresPersonaRepository(sql: MediaSql): PersonaRepository {
  return {
    async create(input) {
      const [row] = await sql.unsafe<PersonaRow>(
        `INSERT INTO creative_personas (workspace_id, created_by, name, attributes)
         VALUES ($1, $2, $3, $4::jsonb) RETURNING ${FIELDS}`,
        [input.workspaceId, input.actorId, input.name, JSON.stringify(input.attributes)],
      );
      return toPersona(row);
    },

    async get(input) {
      const [row] = await sql.unsafe<PersonaRow>(
        `SELECT ${FIELDS} FROM creative_personas
          WHERE workspace_id = $1 AND id = $2 AND archived_at IS NULL`,
        [input.workspaceId, input.personaId],
      );
      return row ? toPersona(row) : null;
    },

    async list(input) {
      const rows = await sql.unsafe<PersonaRow>(
        `SELECT ${FIELDS} FROM creative_personas
          WHERE workspace_id = $1 AND archived_at IS NULL
          ORDER BY created_at DESC, id DESC LIMIT $2`,
        [input.workspaceId, input.limit],
      );
      return rows.map(toPersona);
    },

    async update(input) {
      return sql.begin(async (tx) => {
        const [existing] = await tx.unsafe<PersonaRow>(
          `SELECT ${FIELDS} FROM creative_personas
            WHERE workspace_id = $1 AND id = $2 AND archived_at IS NULL FOR UPDATE`,
          [input.workspaceId, input.personaId],
        );
        if (!existing) throw new PersonaNotFoundError("Persona not found.");
        if (Number(existing.version) !== input.expectedVersion) throw new PersonaConflictError("Persona changed; reload before saving.");
        const [row] = await tx.unsafe<PersonaRow>(
          `UPDATE creative_personas SET name = $4, attributes = $5::jsonb, base_reviewed_at = NULL,
              training_artifact = NULL, training_status = 'draft', version = version + 1, updated_at = now()
            WHERE workspace_id = $1 AND id = $2 AND version = $3
            RETURNING ${FIELDS}`,
          [input.workspaceId, input.personaId, input.expectedVersion, input.name, JSON.stringify(input.attributes)],
        );
        if (!row) throw new PersonaConflictError("Persona changed; reload before saving.");
        return toPersona(row);
      });
    },

    async confirmBase(input) {
      return sql.begin(async (tx) => {
        const [existing] = await tx.unsafe<PersonaRow>(
          `SELECT ${FIELDS} FROM creative_personas
            WHERE workspace_id = $1 AND id = $2 AND archived_at IS NULL FOR UPDATE`,
          [input.workspaceId, input.personaId],
        );
        if (!existing) throw new PersonaNotFoundError("Persona not found.");
        if (Number(existing.version) !== input.expectedVersion) throw new PersonaConflictError("Persona changed; reload before reviewing its base image.");
        const [media] = await tx.unsafe<{ id: string; version: number }>(
          `SELECT id, version FROM creative_media
            WHERE workspace_id = $1 AND id = $2 AND status = 'ready' AND mime LIKE 'image/%' FOR SHARE`,
          [input.workspaceId, input.mediaId],
        );
        if (!media) throw new PersonaValidationError("Choose verified image media in this workspace.");
        if (Number(media.version) !== input.mediaVersion) throw new PersonaConflictError("The selected base image changed; select it again.");
        const [row] = await tx.unsafe<PersonaRow>(
          `UPDATE creative_personas SET base_media_id = $4, base_media_version = $5, base_reviewed_at = now(),
              training_artifact = NULL, training_status = 'draft', version = version + 1, updated_at = now()
            WHERE workspace_id = $1 AND id = $2 AND version = $3
            RETURNING ${FIELDS}`,
          [input.workspaceId, input.personaId, input.expectedVersion, input.mediaId, input.mediaVersion],
        );
        if (!row) throw new PersonaConflictError("Persona changed; reload before reviewing its base image.");
        return toPersona(row);
      });
    },
  };
}
