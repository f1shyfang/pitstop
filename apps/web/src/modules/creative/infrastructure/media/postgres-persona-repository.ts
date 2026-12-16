import {
  type Persona,
  type PersonaAttributes,
  PersonaConflictError,
  PersonaNotFoundError,
  type PersonaRepository,
  type PersonaTrainingSource,
  PersonaValidationError,
  type VerifiedPersonaTrainingArtifact,
} from "../../application/persona-service";
import type { MediaSql, MediaSqlTx } from "./postgres-media-repository";

type PersonaRow = {
  id: string;
  name: string;
  attributes: PersonaAttributes;
  base_media_id: string | null;
  base_media_version: number | null;
  base_reviewed_at: Date | string | null;
  training_status: Persona["trainingStatus"];
  training_job_id: string | null;
  version: number;
};

function toPersona(row: PersonaRow): Persona {
  return {
    id: row.id,
    name: row.name,
    attributes: row.attributes ?? {},
    baseMediaId: row.base_media_id,
    baseMediaVersion:
      row.base_media_version === null ? null : Number(row.base_media_version),
    baseReviewedAt: row.base_reviewed_at
      ? new Date(row.base_reviewed_at).toISOString()
      : null,
    trainingStatus: row.training_status,
    version: Number(row.version),
  };
}

const FIELDS = `id, name, attributes, base_media_id, base_media_version, base_reviewed_at, training_status, training_job_id, version`;

export function createPostgresPersonaRepository(
  sql: MediaSql,
): PersonaRepository {
  return {
    async create(input) {
      const values = [
        input.workspaceId,
        input.actorId,
        input.name,
        JSON.stringify(input.attributes),
        input.creationId ?? null,
      ];
      const [row] = await sql.unsafe<PersonaRow>(
        `INSERT INTO creative_personas (workspace_id, created_by, name, attributes, id)
         VALUES ($1, $2, $3, $4::jsonb, COALESCE($5::uuid, gen_random_uuid()))
         ON CONFLICT (id) DO NOTHING RETURNING ${FIELDS}`,
        values,
      );
      if (row) return toPersona(row);
      // The original, unchanged draft is the only successful creation replay.
      const [original] = await sql.unsafe<PersonaRow>(
        `SELECT ${FIELDS} FROM creative_personas
         WHERE workspace_id=$1 AND created_by=$2 AND name=$3 AND attributes=$4::jsonb AND id=$5
           AND version=1 AND archived_at IS NULL AND training_status='draft'
           AND base_media_id IS NULL AND base_reviewed_at IS NULL FOR SHARE`,
        values,
      );
      if (!original)
        throw new PersonaConflictError(
          "The original profile has changed. Reload personas before starting again.",
        );
      return { ...toPersona(original), replayed: true };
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
      const rows = await sql.unsafe<PersonaRow & { created_at: string }>(
        `SELECT ${FIELDS},
          to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at
          FROM creative_personas
          WHERE workspace_id = $1 AND archived_at IS NULL
            AND ($3::timestamptz IS NULL OR (created_at,id)<($3::timestamptz,$4::uuid))
          ORDER BY creative_personas.created_at DESC, id DESC LIMIT $2`,
        [
          input.workspaceId,
          input.limit,
          input.cursor?.createdAt ?? null,
          input.cursor?.id ?? null,
        ],
      );
      return rows.map((row) => ({
        ...toPersona(row),
        createdAt: row.created_at,
      }));
    },

    async update(input) {
      const [existing] = await sql.unsafe<PersonaRow>(
        `SELECT ${FIELDS} FROM creative_personas
            WHERE workspace_id = $1 AND id = $2 AND archived_at IS NULL FOR UPDATE`,
        [input.workspaceId, input.personaId],
      );
      if (!existing) throw new PersonaNotFoundError("Persona not found.");
      if (!["draft", "failed"].includes(existing.training_status))
        throw new PersonaConflictError(
          "This profile is bound to training and cannot be edited as a draft.",
        );
      if (Number(existing.version) !== input.expectedVersion)
        throw new PersonaConflictError(
          "Persona changed; reload before saving.",
        );
      const [row] = await sql.unsafe<PersonaRow>(
        `UPDATE creative_personas SET name = $4, attributes = $5::jsonb, base_reviewed_at = NULL,
              training_artifact = NULL, training_job_id = NULL, training_status = 'draft', version = version + 1, updated_at = now()
            WHERE workspace_id = $1 AND id = $2 AND version = $3
            RETURNING ${FIELDS}`,
        [
          input.workspaceId,
          input.personaId,
          input.expectedVersion,
          input.name,
          JSON.stringify(input.attributes),
        ],
      );
      if (!row)
        throw new PersonaConflictError(
          "Persona changed; reload before saving.",
        );
      return toPersona(row);
    },

    async confirmBase(input) {
      const [existing] = await sql.unsafe<PersonaRow>(
        `SELECT ${FIELDS} FROM creative_personas
            WHERE workspace_id = $1 AND id = $2 AND archived_at IS NULL FOR UPDATE`,
        [input.workspaceId, input.personaId],
      );
      if (!existing) throw new PersonaNotFoundError("Persona not found.");
      if (!["draft", "failed"].includes(existing.training_status))
        throw new PersonaConflictError(
          "This profile is bound to training and cannot be edited as a draft.",
        );
      if (Number(existing.version) !== input.expectedVersion)
        throw new PersonaConflictError(
          "Persona changed; reload before reviewing its base image.",
        );
      const [media] = await sql.unsafe<{ id: string; version: number }>(
        `SELECT id, version FROM creative_media
            WHERE workspace_id = $1 AND id = $2 AND status = 'ready' AND upload_state='complete'
              AND quota_state='committed' AND mime LIKE 'image/%' FOR SHARE`,
        [input.workspaceId, input.mediaId],
      );
      if (!media)
        throw new PersonaValidationError(
          "Choose verified image media in this workspace.",
        );
      if (Number(media.version) !== input.mediaVersion)
        throw new PersonaConflictError(
          "The selected base image changed; select it again.",
        );
      const [row] = await sql.unsafe<PersonaRow>(
        `UPDATE creative_personas SET base_media_id = $4, base_media_version = $5, base_reviewed_at = now(),
              training_artifact = NULL, training_job_id = NULL, training_status = 'draft', version = version + 1, updated_at = now()
            WHERE workspace_id = $1 AND id = $2 AND version = $3
            RETURNING ${FIELDS}`,
        [
          input.workspaceId,
          input.personaId,
          input.expectedVersion,
          input.mediaId,
          input.mediaVersion,
        ],
      );
      if (!row)
        throw new PersonaConflictError(
          "Persona changed; reload before reviewing its base image.",
        );
      return toPersona(row);
    },

    async archive(input) {
      const rows = await sql.unsafe<{ id: string }>(
        `UPDATE creative_personas SET archived_at = now(), training_artifact=NULL, training_job_id=NULL, training_status='draft', version = version + 1, updated_at = now()
          WHERE workspace_id = $1 AND id = $2 AND version = $3 AND archived_at IS NULL
            AND training_status IN ('draft','failed') RETURNING id`,
        [input.workspaceId, input.personaId, input.expectedVersion],
      );
      if (!rows.length) {
        const [existing] = await sql.unsafe<{ id: string }>(
          `SELECT id FROM creative_personas WHERE workspace_id = $1 AND id = $2 AND archived_at IS NULL`,
          [input.workspaceId, input.personaId],
        );
        if (!existing) throw new PersonaNotFoundError("Persona not found.");
        throw new PersonaConflictError(
          "Persona changed; reload before archiving.",
        );
      }
    },

    async getTrainingSource(input) {
      const [personaRow] = await sql.unsafe<PersonaRow>(
        `SELECT ${FIELDS} FROM creative_personas
          WHERE workspace_id=$1 AND id=$2 AND version=$3 AND base_media_id=$4 AND base_media_version=$5
            AND base_reviewed_at IS NOT NULL AND archived_at IS NULL AND training_status IN ('draft','quoted','failed')
          FOR UPDATE`,
        [
          input.workspaceId,
          input.personaId,
          input.expectedVersion,
          input.baseMediaId,
          input.baseMediaVersion,
        ],
      );
      if (!personaRow) return null;
      const [media] = await sql.unsafe<{
        id: string;
        version: number;
        context: string;
        width: number | null;
        height: number | null;
        duration_ms: number | null;
        checksum_sha256: string | null;
        mime: string | null;
        byte_size: number | string | null;
        object_key: string;
        storage_version: string | null;
      }>(
        `SELECT id,version,context,width,height,duration_ms,checksum_sha256,mime,byte_size,object_key,storage_version
           FROM creative_media WHERE workspace_id=$1 AND id=$2 AND version=$3 AND status='ready'
             AND upload_state='complete' AND context='persona_base' AND mime LIKE 'image/%'
           FOR SHARE`,
        [input.workspaceId, input.baseMediaId, input.baseMediaVersion],
      );
      if (
        !media ||
        !media.checksum_sha256 ||
        !media.mime ||
        !media.byte_size ||
        !media.object_key ||
        !media.storage_version ||
        !Number.isSafeInteger(media.width) ||
        !Number.isSafeInteger(media.height)
      )
        return null;
      return {
        persona: {
          ...toPersona(personaRow),
          trainingJobId: personaRow.training_job_id,
        },
        baseMedia: {
          id: media.id,
          version: Number(media.version),
          context: media.context,
          width: Number(media.width),
          height: Number(media.height),
          durationMs: media.duration_ms,
          checksumSha256: media.checksum_sha256,
          mime: media.mime,
          byteSize: Number(media.byte_size),
          objectKey: media.object_key,
          storageVersion: media.storage_version,
        },
      } satisfies PersonaTrainingSource;
    },

    async markTrainingStarted(input) {
      const [row] = await sql.unsafe<{ version: number }>(
        `UPDATE creative_personas SET training_status='training',training_job_id=$6,training_artifact=NULL,
            version=version+1,updated_at=now()
          WHERE workspace_id=$1 AND id=$2 AND version=$3 AND base_media_id=$4 AND base_media_version=$5
            AND base_reviewed_at IS NOT NULL AND archived_at IS NULL AND training_status IN ('draft','quoted','failed')
          RETURNING version`,
        [
          input.workspaceId,
          input.personaId,
          input.expectedVersion,
          input.baseMediaId,
          input.baseMediaVersion,
          input.trainingJobId,
        ],
      );
      if (!row)
        throw new PersonaConflictError(
          "Persona training source changed before dispatch.",
        );
      return { version: Number(row.version) };
    },

    async markTrainingReady(input) {
      validateTrainingArtifact(
        input.workspaceId,
        input.personaId,
        input.baseMediaId,
        input.baseMediaVersion,
        input.artifact,
      );
      const [row] = await sql.unsafe<{ version: number }>(
        `UPDATE creative_personas SET training_status='ready',training_artifact=$7::jsonb,
            version=version+1,updated_at=now()
          WHERE workspace_id=$1 AND id=$2 AND version=$3 AND training_job_id=$4
            AND base_media_id=$5 AND base_media_version=$6 AND base_reviewed_at IS NOT NULL
            AND archived_at IS NULL AND training_status='training'
          RETURNING version`,
        [
          input.workspaceId,
          input.personaId,
          input.expectedVersion,
          input.trainingJobId,
          input.baseMediaId,
          input.baseMediaVersion,
          JSON.stringify(input.artifact),
        ],
      );
      if (!row)
        throw new PersonaConflictError(
          "Persona training job or reviewed base changed before readiness.",
        );
      return { version: Number(row.version) };
    },

    async markTrainingFailed(input) {
      if (!/^[a-z0-9_]{1,80}$/.test(input.reasonCode))
        throw new PersonaValidationError("Training failure code is invalid.");
      const [row] = await sql.unsafe<{ version: number }>(
        `UPDATE creative_personas SET training_status='failed',training_artifact=NULL,
            version=version+1,updated_at=now()
          WHERE workspace_id=$1 AND id=$2 AND version=$3 AND training_job_id=$4
            AND base_media_id=$5 AND base_media_version=$6 AND base_reviewed_at IS NOT NULL
            AND archived_at IS NULL AND training_status='training'
          RETURNING version`,
        [
          input.workspaceId,
          input.personaId,
          input.expectedVersion,
          input.trainingJobId,
          input.baseMediaId,
          input.baseMediaVersion,
        ],
      );
      if (!row)
        throw new PersonaConflictError(
          "Persona training job or reviewed base changed before failure was recorded.",
        );
      return { version: Number(row.version) };
    },
  };
}

function validateTrainingArtifact(
  workspaceId: string,
  personaId: string,
  baseMediaId: string,
  baseMediaVersion: number,
  value: VerifiedPersonaTrainingArtifact,
) {
  const bounded = (text: string, max = 512) =>
    text.length > 0 && text.length <= max;
  const validRef = (ref: VerifiedPersonaTrainingArtifact["artifact"]) =>
    ref.objectKey.startsWith(`creative/private/${workspaceId}/`) &&
    bounded(ref.objectVersion, 1024) &&
    /^[0-9a-f]{64}$/.test(ref.checksumSha256) &&
    Number.isSafeInteger(ref.byteSize) &&
    ref.byteSize > 0 &&
    bounded(ref.mime, 100);
  if (
    value.provider !== "replicate" ||
    !bounded(value.model) ||
    !bounded(value.destination) ||
    !bounded(value.trainedVersionId) ||
    !bounded(value.sourceModelVersion) ||
    !bounded(value.trainingPolicyVersion) ||
    value.personaId !== personaId ||
    !Number.isSafeInteger(value.personaVersion) ||
    value.personaVersion < 1 ||
    value.baseMediaId !== baseMediaId ||
    value.baseMediaVersion !== baseMediaVersion ||
    !validRef(value.artifact) ||
    !validRef(value.dataset)
  ) {
    throw new PersonaValidationError(
      "Verified persona training artifact is invalid.",
    );
  }
}
