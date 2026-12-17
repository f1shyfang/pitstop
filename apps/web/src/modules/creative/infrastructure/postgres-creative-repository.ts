import { createHash, randomUUID } from "node:crypto";
import type {
  CreativeRecord,
  CreativeRepository,
  CreativeTransaction,
  CreativeVariantRecord,
} from "@/modules/creative/domain/contracts";
import {
  CreativeConflictError,
  CreativeNotFoundError,
  createVariantSchema,
} from "@/modules/creative/domain/contracts";
import {
  canonicalCreationJson,
  readVariantCreation,
  variantCreationIntent,
} from "../domain/variant-creation";
import { checkDraftMedia } from "./draft-media";
import {
  readDraftWritingLanguage,
  resolveDraftWritingLanguage,
} from "./draft-writing-language";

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
      const rows = await tx.unsafe<CreativeRow>(
        `SELECT ${creativeSelect} FROM creative_creatives c ${latestJobJoin}
          WHERE c.workspace_id = $1 AND c.archived_at IS NULL
            AND ($2::text IS NULL OR c.title ILIKE '%' || $2 || '%')
            AND ($3::text IS NULL OR c.format_key=$3)
            AND ($4::text IS NULL OR
                 ($4='image' AND (${creativeReadMode}) IN ('image','ai:image')) OR
                 ($4='video' AND (${creativeReadMode}) IN ('video','ai:video')) OR
                 ($4='slideshow' AND c.mode_key='slideshow'))
            AND ($5::timestamptz IS NULL OR (c.created_at,c.id) < ($5::timestamptz,$6::uuid))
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
        ],
      );
      const hasMore = rows.length > query.limit;
      const creatives = rows.slice(0, query.limit).map(toCreative);
      const last = creatives.at(-1);
      return {
        creatives,
        nextCursor:
          hasMore && last ? { createdAt: last.createdAt, id: last.id } : null,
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
        workspace_id: string;
        created_by: string;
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
        `SELECT v.id,v.workspace_id,v.created_by,v.creative_id,v.parent_variant_id,v.lifecycle,v.draft_input,v.draft_input_hash,v.script_revision_id,v.created_at,v.version,v.submitted_input,v.input_hash,v.result_manifest,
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
      return rows.map((row) => {
        const creation = readVariantCreation(row);
        const draft = readDraftWritingLanguage(row.id, creation.input);
        return {
          id: row.id,
          creativeId: row.creative_id,
          parentVariantId: row.parent_variant_id,
          ...(creation.creationReceipt
            ? { creationReceipt: creation.creationReceipt }
            : {}),
          lifecycle: row.lifecycle,
          input: row.submitted_input ?? draft.input,
          ...(draft.writingLanguage
            ? { writingLanguage: draft.writingLanguage }
            : {}),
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
        };
      });
    },

    async createVariant(tx, principal, creativeId, input) {
      const creationId = input.creationId?.toLowerCase();
      if (creationId) creativeId = creativeId.toLowerCase();
      let creationReceipt:
        | { creationId: string; requestHash: string }
        | undefined;
      if (creationId) {
        if (!input.parentVariantId) throw new CreativeConflictError();
        await tx.unsafe(
          `SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))`,
          [`creative.variant-creation.v1:${creationId}`],
        );
        creationReceipt = {
          creationId,
          requestHash: createHash("sha256")
            .update(
              canonicalCreationJson(
                variantCreationIntent(principal, creativeId, input),
              ),
            )
            .digest("hex"),
        };
        const [existing] = await tx.unsafe<{
          id: string;
          workspace_id: string;
          created_by: string;
          creative_id: string;
          parent_variant_id: string | null;
          draft_input: Record<string, unknown>;
          draft_input_hash: string;
          script_revision_id: string | null;
          lifecycle: CreativeVariantRecord["lifecycle"];
          created_at: Date | string;
          parent_active: boolean;
        }>(
          `SELECT v.id,v.workspace_id,v.created_by,v.creative_id,v.parent_variant_id,v.draft_input,v.draft_input_hash,v.script_revision_id,v.lifecycle,v.created_at,
          (c.archived_at IS NULL) AS parent_active FROM creative_variants v
          JOIN creative_creatives c ON c.workspace_id=v.workspace_id AND c.id=v.creative_id
          WHERE v.workspace_id=$1 AND v.id=$2`,
          [principal.workspaceId, creationId],
        );
        if (existing) {
          const saved = readVariantCreation(existing);
          if (
            existing.created_by !== principal.actorId.toLowerCase() ||
            existing.creative_id !== creativeId ||
            existing.parent_variant_id !==
              input.parentVariantId.toLowerCase() ||
            !existing.parent_active ||
            existing.lifecycle === "archived" ||
            saved.creationReceipt?.requestHash !== creationReceipt.requestHash
          )
            throw new CreativeConflictError(
              "The original child request is unavailable or changed.",
            );
          const draft = readDraftWritingLanguage(existing.id, saved.input);
          return {
            id: existing.id,
            creativeId,
            parentVariantId: existing.parent_variant_id,
            lifecycle: existing.lifecycle,
            input: draft.input,
            inputHash: existing.draft_input_hash,
            scriptId: existing.script_revision_id,
            createdAt: new Date(existing.created_at).toISOString(),
            ...(draft.writingLanguage
              ? { writingLanguage: draft.writingLanguage }
              : {}),
            creationReceipt: saved.creationReceipt,
            replayed: true,
          };
        }
        const [collision] = await tx.unsafe<{ present: boolean }>(
          `SELECT EXISTS(SELECT 1 FROM creative_variants WHERE id=$1) AS present`,
          [creationId],
        );
        if (collision?.present)
          throw new CreativeConflictError(
            "The original child request is unavailable or changed.",
          );
      }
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
      if (
        Object.hasOwn(input.input, "slideComposition") &&
        (parent.format_key !== "slideshow" ||
          parent.mode_key !== "slideshow" ||
          !createVariantSchema.safeParse(input).success)
      )
        throw new CreativeConflictError(
          "Slide compositions require an exact slideshow draft and source selection.",
        );
      // The service adds a server-only hash after validating the wire body.
      // Persist and check the exact draft envelope without that metadata.
      const draftInput = { ...input.input };
      delete draftInput.snapshotHash;
      if (
        Object.hasOwn(draftInput, "staticTextComposition") &&
        (parent.format_key !== "wall-of-text" ||
          parent.mode_key !== "image" ||
          !createVariantSchema.safeParse({ ...input, input: draftInput })
            .success)
      )
        throw new CreativeConflictError(
          "Static text requires a Wall of Text image draft without other inputs.",
        );
      if (creationId && parent.format_key === "custom")
        throw new CreativeConflictError(
          "Custom drafts use their existing source workflow.",
        );
      if (input.parentVariantId) {
        const [variant] = await tx.unsafe<{ id: string }>(
          `SELECT id FROM creative_variants
              WHERE workspace_id = $1 AND creative_id = $2 AND id = $3
                AND lifecycle <> 'archived'`,
          [principal.workspaceId, creativeId, input.parentVariantId],
        );
        if (!variant) throw new CreativeNotFoundError();
      }
      const writingLanguage = await resolveDraftWritingLanguage(
        tx,
        principal,
        parent,
        input,
      );
      const language = writingLanguage?.language ?? input.language ?? "en";
      await checkDraftMedia(tx, principal.workspaceId, parent, input.input);
      const variantId = creationId ?? randomUUID();
      const storedInput = {
        ...draftInput,
        ...(writingLanguage
          ? { writingLanguage: { ...writingLanguage, variantId } }
          : {}),
        ...(creationReceipt
          ? {
              creationReceipt: {
                ...creationReceipt,
                protocol: "creative.variant-creation.v1",
                actorId: principal.actorId.toLowerCase(),
                workspaceId: principal.workspaceId.toLowerCase(),
                creativeId,
                parentVariantId: input.parentVariantId?.toLowerCase(),
              },
            }
          : {}),
      };
      const draftHash = digest({
        creativeId,
        parentVariantId: input.parentVariantId ?? null,
        draftInput,
        script: input.script ?? null,
        language,
        ...(writingLanguage ? { writingLanguage } : {}),
      });
      const [variant] = await tx.unsafe<{
        id: string;
        created_at: Date | string;
      }>(
        `INSERT INTO creative_variants
             (workspace_id, creative_id, parent_variant_id, created_by, draft_input, draft_input_hash,id)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6,$7)
           RETURNING id, created_at`,
        [
          principal.workspaceId,
          creativeId,
          input.parentVariantId ?? null,
          principal.actorId,
          JSON.stringify(storedInput),
          draftHash,
          variantId,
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
            language,
            JSON.stringify({ text: input.script }),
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
        parentVariantId: creationId
          ? (input.parentVariantId?.toLowerCase() ?? null)
          : (input.parentVariantId ?? null),
        lifecycle: "draft" as const,
        input: draftInput,
        ...(writingLanguage ? { writingLanguage } : {}),
        ...(creationReceipt ? { creationReceipt } : {}),
        inputHash: draftHash,
        scriptId,
        createdAt: new Date(variant.created_at).toISOString(),
      } satisfies CreativeVariantRecord;
    },
  };
}
