import { createHash } from "node:crypto";
import type {
  CreativePrincipal,
  CreativeRecord,
  CreativeRepository,
  CreativeTransaction,
  CreativeVariantRecord,
  CreateCreative,
  CreateVariant,
} from "../domain/contracts";
import { CreativeNotFoundError } from "../domain/contracts";

export type CreativeSqlTransaction = CreativeTransaction;

/** Worker-side connection seam; user mutations still receive Identity's tx separately. */
export interface CreativeSql extends CreativeSqlTransaction {
  begin<T>(callback: (transaction: CreativeSqlTransaction) => Promise<T>): Promise<T>;
  withServiceWorkspace?<T>(workspaceId: string, actorId: string, callback: (transaction: CreativeSqlTransaction) => Promise<T>): Promise<T>;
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
  };
}

export function createPostgresCreativeRepository(): CreativeRepository {
  return {
    async createCreative(tx, principal, input) {
      const [row] = await tx.unsafe<CreativeRow>(
        `INSERT INTO creative_creatives (workspace_id, created_by, updated_by, title, format_key, mode_key, origin)
         VALUES ($1, $2, $2, $3, $4, $5, $6::jsonb)
         RETURNING id, workspace_id, title, format_key, mode_key, origin, version, created_at`,
        [principal.workspaceId, principal.actorId, input.title, input.formatKey, input.modeKey, JSON.stringify(input.origin)],
      );
      return toCreative(row);
    },

    async updateCreativeTitle(tx, principal, creativeId, expectedVersion, title) {
      const [row] = await tx.unsafe<CreativeRow>(
        `UPDATE creative_creatives SET title=$4,version=version+1,updated_by=$5,updated_at=now()
          WHERE workspace_id=$1 AND id=$2 AND version=$3 AND archived_at IS NULL
          RETURNING id,workspace_id,title,format_key,mode_key,origin,version,created_at`,
        [principal.workspaceId, creativeId, expectedVersion, title, principal.actorId],
      );
      return row ? toCreative(row) : null;
    },

    async listCreatives(tx, principal, limit) {
      const rows = await tx.unsafe<CreativeRow>(
        `SELECT id, workspace_id, title, format_key, mode_key, origin, version, created_at
           FROM creative_creatives
          WHERE workspace_id = $1 AND archived_at IS NULL
          ORDER BY created_at DESC, id DESC
          LIMIT $2`,
        [principal.workspaceId, limit],
      );
      return rows.map(toCreative);
    },

    async createVariant(tx, principal, creativeId, input) {
        const [parent] = await tx.unsafe<{ id: string }>(
          `SELECT id FROM creative_creatives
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
          [principal.workspaceId, creativeId, input.parentVariantId ?? null, principal.actorId, JSON.stringify(draftInput), draftHash],
        );
        let scriptId: string | null = null;
        if (input.script) {
          const [script] = await tx.unsafe<{ id: string }>(
            `INSERT INTO creative_scripts (workspace_id, creative_id, revision, language, body, created_by)
             SELECT $1, $2, COALESCE(MAX(revision), 0) + 1, $3, $4::jsonb, $5
               FROM creative_scripts WHERE workspace_id = $1 AND creative_id = $2
             RETURNING id`,
            [principal.workspaceId, creativeId, input.language, JSON.stringify({ text: input.script }), principal.actorId],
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
