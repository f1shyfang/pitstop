import { createHash } from "node:crypto";
import type {
  CreateCreative,
  CreateVariant,
  CreativePrincipal,
  CreativeRecord,
  CreativeRepository,
  CreativeTransaction,
  CreativeVariantRecord,
} from "@/modules/creative/domain/contracts";
import { CreativeNotFoundError } from "@/modules/creative/domain/contracts";
import { checkDraftMedia } from "./draft-media";

export type CreativeSqlTransaction = CreativeTransaction;
export type CreativeExistingEffect =
  | "worker_read"
  | "claim_existing_work"
  | "reserve_result"
  | "output_quota_result"
  | "provider_result"
  | "terminal_failure"
  | "settlement"
  | "output_cleanup"
  | "outbox_complete";

/** Worker-side connection seam; user mutations still receive Identity's tx separately. */
export interface CreativeSql extends CreativeSqlTransaction {
  begin<T>(
    callback: (transaction: CreativeSqlTransaction) => Promise<T>,
  ): Promise<T>;
  withServiceWorkspace?<T>(
    workspaceId: string,
    actorId: string,
    callback: (transaction: CreativeSqlTransaction) => Promise<T>,
  ): Promise<T>;
  withExistingEffect?<T>(
    jobId: string,
    leaseToken: string,
    effect: CreativeExistingEffect,
    callback: (transaction: CreativeSqlTransaction) => Promise<T>,
  ): Promise<T>;
  claimExistingEffectWork?(input: {
    workId: string;
    leaseToken: string;
    leaseUntil: Date;
  }): Promise<boolean>;
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([a], [b]) => a.localeCompare(b),
    );
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function digest(value: unknown) {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

type CreativeRow = {
  id: string;
  workspace_id: string;
  title: string;
  format_key: string;
  mode_key: CreativeRecord["modeKey"];
  origin: Record<string, unknown>;
  version: number;
  created_at: Date | string;
  updated_at?: Date | string;
  latest_job_id?: string | null;
  latest_execution_state?: string | null;
  latest_settlement_state?: string | null;
  latest_has_verified_output?: boolean | null;
};

function toCreative(row: CreativeRow): CreativeRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    title: row.title,
    formatKey: row.format_key,
    modeKey: row.mode_key,
    origin: row.origin,
    version: Number(row.version),
    createdAt: new Date(row.created_at).toISOString(),
    ...(row.updated_at
      ? { updatedAt: new Date(row.updated_at).toISOString() }
      : {}),
    ...(row.latest_job_id !== undefined
      ? {
          latestJob: row.latest_job_id
            ? {
                id: row.latest_job_id,
                executionState: row.latest_execution_state ?? "unknown",
                settlementState: row.latest_settlement_state ?? "unknown",
                hasVerifiedOutput: row.latest_has_verified_output === true,
              }
            : null,
        }
      : {}),
  };
}

// Early Studio saved F02 as video. Correct only the read identity of untouched
// drafts; quoted/submitted/job history keeps its original meaning and bytes.
const creativeReadMode = `CASE WHEN c.format_key='wall-of-text' AND c.mode_key='video'
  THEN CASE WHEN NOT EXISTS (SELECT 1 FROM creative_variants v
    WHERE v.workspace_id=$1 AND v.workspace_id=c.workspace_id AND v.creative_id=c.id
      AND (v.lifecycle<>'draft' OR v.submitted_input IS NOT NULL
        OR v.input_hash IS NOT NULL OR v.result_manifest IS NOT NULL))
  AND NOT EXISTS (SELECT 1 FROM creative_quotes q
    WHERE q.workspace_id=$1 AND q.workspace_id=c.workspace_id
      AND (q.input_snapshot->>'creativeId'=c.id::text OR EXISTS (
        SELECT 1 FROM creative_variants quoted
        WHERE quoted.workspace_id=$1 AND quoted.workspace_id=c.workspace_id
          AND quoted.creative_id=c.id AND quoted.id::text=q.input_snapshot->>'variantId')))
  AND NOT EXISTS (SELECT 1 FROM creative_jobs history
    WHERE history.workspace_id=$1 AND history.workspace_id=c.workspace_id
      AND (history.input_snapshot->>'creativeId'=c.id::text OR EXISTS (
        SELECT 1 FROM creative_variants submitted
        WHERE submitted.workspace_id=$1 AND submitted.workspace_id=c.workspace_id
          AND submitted.creative_id=c.id AND submitted.id::text=history.input_snapshot->>'variantId')))
  THEN 'image' ELSE c.mode_key END ELSE c.mode_key END`;

const creativeSelect = `c.id,c.workspace_id,c.title,c.format_key,${creativeReadMode} AS mode_key,c.origin,c.version,c.created_at,c.updated_at,
  j.id AS latest_job_id,j.execution_state AS latest_execution_state,j.settlement_state AS latest_settlement_state,
  (j.execution_state='output_verified' AND j.output_quota_state='committed' AND j.result_manifest IS NOT NULL) AS latest_has_verified_output`;
const latestJobJoin = `LEFT JOIN LATERAL (
  SELECT j.id,j.execution_state,j.settlement_state,j.output_quota_state,j.result_manifest
    FROM creative_jobs j
   WHERE j.workspace_id=c.workspace_id
     AND j.input_snapshot->>'creativeId'=c.id::text
   ORDER BY j.created_at DESC,j.id DESC LIMIT 1
  ) j ON TRUE`;

export function createPostgresCreativeRepository(): CreativeRepository {
  return {
    async createCreative(tx, principal, input) {
      const [row] = await tx.unsafe<CreativeRow>(
        `INSERT INTO creative_creatives (workspace_id, created_by, updated_by, title, format_key, mode_key, origin)
         VALUES ($1, $2, $2, $3, $4, $5, $6::jsonb)
         RETURNING id, workspace_id, title, format_key, mode_key, origin, version, created_at`,
        [
          principal.workspaceId,
          principal.actorId,
          input.title,
          input.formatKey,
          input.modeKey,
          JSON.stringify(input.origin),
        ],
      );
      await tx.audit?.({
        action: "created",
        targetType: "creative",
        targetId: row.id,
      });
      return toCreative(row);
    },

    async updateCreativeTitle(
      tx,
      principal,
      creativeId,
      expectedVersion,
      title,
    ) {
      const [row] = await tx.unsafe<CreativeRow>(
        `UPDATE creative_creatives c SET title=$4,version=version+1,updated_by=$5,updated_at=now()
          WHERE workspace_id=$1 AND id=$2 AND version=$3 AND archived_at IS NULL
          RETURNING id,workspace_id,title,format_key,${creativeReadMode} AS mode_key,origin,version,created_at`,
        [
          principal.workspaceId,
          creativeId,
          expectedVersion,
          title,
          principal.actorId,
        ],
      );
      if (row)
        await tx.audit?.({
          action: "title_updated",
          targetType: "creative",
          targetId: row.id,
        });
      return row ? toCreative(row) : null;
    },

    async getCreative(tx, principal, creativeId) {
      const [row] = await tx.unsafe<CreativeRow>(
        `SELECT ${creativeSelect} FROM creative_creatives c ${latestJobJoin}
          WHERE c.workspace_id=$1 AND c.id=$2 AND c.archived_at IS NULL`,
        [principal.workspaceId, creativeId],
      );
      return row ? toCreative(row) : null;
    },

    async archiveCreative(tx, principal, creativeId, expectedVersion) {
      const [row] = await tx.unsafe<CreativeRow>(
        `SELECT id,workspace_id,title,format_key,mode_key,origin,version,created_at,updated_at
           FROM creative_creatives WHERE workspace_id=$1 AND id=$2 AND version=$3 AND archived_at IS NULL
           FOR UPDATE`,
        [principal.workspaceId, creativeId, expectedVersion],
      );
      if (!row) return null;
      const [instagramTable] = await tx.unsafe<{ available: string | null }>(
        "SELECT to_regclass('creative_instagram_copy_retentions')::text AS available",
      );
      if (instagramTable?.available) {
        const [instagramRetained] = await tx.unsafe<{ retained: boolean }>(
          `SELECT EXISTS(SELECT 1 FROM creative_instagram_copy_retentions t JOIN creative_variants v ON v.workspace_id=t.workspace_id AND v.id=t.creative_version_id WHERE t.workspace_id=$1 AND v.creative_id=$2 AND t.released_at IS NULL) AS retained`,
          [principal.workspaceId, creativeId],
        );
        if (instagramRetained?.retained) return null;
      }
      const retained = await tx.unsafe<{ retained: boolean }>(
        `SELECT EXISTS (
           SELECT 1 FROM creative_distribution_retentions r
           JOIN creative_variants v ON v.workspace_id=r.workspace_id AND v.id=r.creative_version_id
          WHERE r.workspace_id=$1 AND v.creative_id=$2 AND r.released_at IS NULL
         ) AS retained`,
        [principal.workspaceId, creativeId],
      );
      if (retained[0]?.retained) return null;
      const [reviewTable] = await tx.unsafe<{ available: string | null }>(
        "SELECT to_regclass('public.publishing_review_retentions')::text AS available",
      );
      if (reviewTable?.available) {
        const [reviewHold] = await tx.unsafe<{ retained: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM publishing_review_retentions r
             JOIN creative_variants v ON v.workspace_id=r.workspace_id AND v.id=r.creative_version_id
             WHERE r.workspace_id=$1 AND v.creative_id=$2 AND r.released_at IS NULL AND r.expires_at>clock_timestamp()
           ) AS retained`,
          [principal.workspaceId, creativeId],
        );
        if (reviewHold?.retained) return null;
      }
      const [archived] = await tx.unsafe<CreativeRow>(
        `UPDATE creative_creatives SET archived_at=now(),version=version+1,updated_by=$4,updated_at=now()
          WHERE workspace_id=$1 AND id=$2 AND version=$3 AND archived_at IS NULL
          RETURNING id,workspace_id,title,format_key,mode_key,origin,version,created_at,updated_at`,
        [principal.workspaceId, creativeId, expectedVersion, principal.actorId],
      );
      if (archived)
        await tx.audit?.({
          action: "archived",
          targetType: "creative",
          targetId: creativeId,
        });
      return archived ? toCreative(archived) : null;
    },

    async listCreatives(tx, principal, query) {
      // Older cursors used the displayed millisecond timestamp. Recover the
      // exact boundary only for a matching row in the current workspace.
      const legacy = /\.\d{3}Z$/.test(query.cursor?.createdAt ?? "");
      const rows = await tx.unsafe<CreativeRow & { cursor_time: string }>(
        `SELECT ${creativeSelect},
           to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
          FROM creative_creatives c ${latestJobJoin}
          WHERE c.workspace_id = $1 AND c.archived_at IS NULL
            AND ($2::text IS NULL OR c.title ILIKE '%' || $2 || '%')
            AND ($3::text IS NULL OR c.format_key=$3)
            AND ($4::text IS NULL OR
                 ($4='image' AND (${creativeReadMode}) IN ('image','ai:image')) OR
                 ($4='video' AND (${creativeReadMode}) IN ('video','ai:video')) OR
                 ($4='slideshow' AND c.mode_key='slideshow'))
            AND ($5::timestamptz IS NULL OR (c.created_at,c.id) < (
              COALESCE((SELECT anchor.created_at FROM creative_creatives anchor
                         WHERE $8::boolean AND anchor.workspace_id=$1 AND anchor.id=$6::uuid
                           AND date_trunc('milliseconds',anchor.created_at)=$5::timestamptz),
                       $5::timestamptz), $6::uuid))
          ORDER BY c.created_at DESC, c.id DESC
          LIMIT $7`,
        [
          principal.workspaceId,
          query.search || null,
          query.formatKey ?? null,
          query.kind ?? null,
          query.cursor?.createdAt ?? null,
          query.cursor?.id ?? null,
          query.limit + 1,
          legacy,
        ],
      );
      const hasMore = rows.length > query.limit;
      const creatives = rows.slice(0, query.limit).map(toCreative);
      const last = rows[query.limit - 1];
      return {
        creatives,
        nextCursor:
          hasMore && last ? { createdAt: last.cursor_time, id: last.id } : null,
      };
    },

    async listVariants(tx, principal, creativeId) {
      const [exists] = await tx.unsafe<{ id: string; format_key: string }>(
        `SELECT id,format_key FROM creative_creatives WHERE workspace_id=$1 AND id=$2 AND archived_at IS NULL`,
        [principal.workspaceId, creativeId],
      );
      if (!exists) return null;
      const rows = await tx.unsafe<{
        id: string;
        creative_id: string;
        parent_variant_id: string | null;
        lifecycle: CreativeVariantRecord["lifecycle"];
        draft_input: Record<string, unknown>;
        draft_input_hash: string;
        script_revision_id: string | null;
        created_at: Date | string;
        version: number;
        submitted_input: Record<string, unknown> | null;
        input_hash: string | null;
        result_manifest: Record<string, unknown> | null;
        script_id: string | null;
        script_revision: number | null;
        script_language: string | null;
        script_body: Record<string, unknown> | null;
        annotation_id: string | null;
        annotation_revision: number | null;
        annotation_caption: string | null;
        annotation_feedback: string | null;
        annotation_created_at: Date | string | null;
        head_version: number | null;
        job_id: string | null;
        job_execution_state: string | null;
        job_settlement_state: string | null;
      }>(
        `SELECT v.id,v.creative_id,v.parent_variant_id,v.lifecycle,v.draft_input,v.draft_input_hash,v.script_revision_id,v.created_at,v.version,v.submitted_input,v.input_hash,v.result_manifest,
                s.id AS script_id,s.revision AS script_revision,s.language AS script_language,s.body AS script_body,
                a.id AS annotation_id,a.revision AS annotation_revision,a.caption AS annotation_caption,a.feedback AS annotation_feedback,a.created_at AS annotation_created_at,h.version AS head_version,
                j.id AS job_id,j.execution_state AS job_execution_state,j.settlement_state AS job_settlement_state
           FROM creative_variants v
           LEFT JOIN creative_scripts s ON s.workspace_id=v.workspace_id AND s.id=v.script_revision_id
           LEFT JOIN creative_annotation_heads h ON h.workspace_id=v.workspace_id AND h.variant_id=v.id
           LEFT JOIN creative_annotation_revisions a ON a.workspace_id=h.workspace_id AND a.id=h.revision_id
           LEFT JOIN LATERAL (
             SELECT j.id,j.execution_state,j.settlement_state FROM creative_jobs j
              WHERE j.workspace_id=v.workspace_id AND j.input_snapshot->>'variantId'=v.id::text
              ORDER BY j.created_at DESC,j.id DESC LIMIT 1
           ) j ON TRUE
          WHERE v.workspace_id=$1 AND v.creative_id=$2 AND v.lifecycle<>'archived'
          ORDER BY v.created_at DESC,v.id DESC`,
        [principal.workspaceId, creativeId],
      );
      return rows.map((row) => ({
        id: row.id,
        creativeId: row.creative_id,
        parentVariantId: row.parent_variant_id,
        lifecycle: row.lifecycle,
        input: row.submitted_input ?? row.draft_input,
        inputHash: row.submitted_input
          ? (row.input_hash ?? row.draft_input_hash)
          : row.draft_input_hash,
        scriptId: row.script_revision_id,
        createdAt: new Date(row.created_at).toISOString(),
        version: Number(row.version),
        submittedInput: row.submitted_input,
        ...(exists.format_key === "custom" &&
        row.result_manifest?.kind === "custom_attachment" &&
        typeof row.result_manifest.attachmentId === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          row.result_manifest.attachmentId,
        )
          ? { customAttachmentId: row.result_manifest.attachmentId }
          : {}),
        script: row.script_id
          ? {
              id: row.script_id,
              revision: Number(row.script_revision),
              language: row.script_language!,
              body: row.script_body!,
            }
          : null,
        annotation: row.annotation_id
          ? {
              revisionId: row.annotation_id,
              revision: Number(row.annotation_revision),
              caption: row.annotation_caption!,
              feedback: row.annotation_feedback,
              headVersion: Number(row.head_version),
              createdAt: new Date(row.annotation_created_at!).toISOString(),
            }
          : null,
        job: row.job_id
          ? {
              id: row.job_id,
              executionState: row.job_execution_state!,
              settlementState: row.job_settlement_state!,
            }
          : null,
      }));
    },

    async createVariant(tx, principal, creativeId, input) {
      const [parent] = await tx.unsafe<{
        id: string;
        format_key: string;
        mode_key: string;
      }>(
        `SELECT id,format_key,mode_key FROM creative_creatives
            WHERE workspace_id = $1 AND id = $2 AND archived_at IS NULL
            FOR UPDATE`,
        [principal.workspaceId, creativeId],
      );
      if (!parent) throw new CreativeNotFoundError();
      if (input.parentVariantId) {
        const [variant] = await tx.unsafe<{ id: string }>(
          `SELECT id FROM creative_variants
              WHERE workspace_id = $1 AND creative_id = $2 AND id = $3
                AND lifecycle <> 'archived'`,
          [principal.workspaceId, creativeId, input.parentVariantId],
        );
        if (!variant) throw new CreativeNotFoundError();
      }
      await checkDraftMedia(tx, principal.workspaceId, parent, input.input);
      const draftInput = { ...input.input };
      delete draftInput.snapshotHash;
      const draftHash = digest({
        creativeId,
        parentVariantId: input.parentVariantId ?? null,
        draftInput,
        script: input.script ?? null,
        language: input.language,
      });
      const [variant] = await tx.unsafe<{
        id: string;
        created_at: Date | string;
      }>(
        `INSERT INTO creative_variants
             (workspace_id, creative_id, parent_variant_id, created_by, draft_input, draft_input_hash)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6)
           RETURNING id, created_at`,
        [
          principal.workspaceId,
          creativeId,
          input.parentVariantId ?? null,
          principal.actorId,
          JSON.stringify(draftInput),
          draftHash,
        ],
      );
      let scriptId: string | null = null;
      if (input.script) {
        const [script] = await tx.unsafe<{ id: string }>(
          `INSERT INTO creative_scripts (workspace_id, creative_id, revision, language, body, created_by)
             SELECT $1, $2, COALESCE(MAX(revision), 0) + 1, $3, $4::jsonb, $5
               FROM creative_scripts WHERE workspace_id = $1 AND creative_id = $2
             RETURNING id`,
          [
            principal.workspaceId,
            creativeId,
            input.language,
            JSON.stringify({
              text: input.script,
              writingLanguage: draftInput.writingLanguage,
            }),
            principal.actorId,
          ],
        );
        scriptId = script.id;
        await tx.unsafe(
          `UPDATE creative_variants SET script_revision_id=$3,version=version+1,updated_at=now()
              WHERE workspace_id=$1 AND id=$2`,
          [principal.workspaceId, variant.id, script.id],
        );
      }
      const [annotation] = await tx.unsafe<{ id: string }>(
        `INSERT INTO creative_annotation_revisions(workspace_id,variant_id,revision,caption,feedback,edited_by)
           VALUES ($1,$2,1,'',NULL,$3) RETURNING id`,
        [principal.workspaceId, variant.id, principal.actorId],
      );
      await tx.unsafe(
        `INSERT INTO creative_annotation_heads(workspace_id,variant_id,revision_id) VALUES ($1,$2,$3)`,
        [principal.workspaceId, variant.id, annotation.id],
      );
      await tx.audit?.({
        action: "variant.created",
        targetType: "variant",
        targetId: variant.id,
      });
      return {
        id: variant.id,
        creativeId,
        parentVariantId: input.parentVariantId ?? null,
        lifecycle: "draft" as const,
        input: draftInput,
        inputHash: draftHash,
        scriptId,
        createdAt: new Date(variant.created_at).toISOString(),
      } satisfies CreativeVariantRecord;
    },
  };
}
