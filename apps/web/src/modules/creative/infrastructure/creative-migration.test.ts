import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
);

describe("Creative 0006 PostgreSQL schema source (PGlite)", () => {
  it("applies and enforces workspace-scoped parents, media members, quote use, and annotation heads", async () => {
    const database = new PGlite();
    try {
      await database.exec(await readFile(migrationPath, "utf8"));
      const workspaceA = "00000000-0000-4000-8000-000000000001";
      const workspaceB = "00000000-0000-4000-8000-000000000002";
      const actor = "00000000-0000-4000-8000-000000000003";
      const {
        rows: [creative],
      } = await database.query<{ id: string }>(
        `INSERT INTO creative_creatives(workspace_id,created_by,updated_by,title,format_key,mode_key)
         VALUES ($1,$2,$2,'Draft','slideshow','slideshow') RETURNING id`,
        [workspaceA, actor],
      );
      const {
        rows: [variant],
      } = await database.query<{ id: string }>(
        `INSERT INTO creative_variants(workspace_id,creative_id,created_by)
         VALUES ($1,$2,$3) RETURNING id`,
        [workspaceA, creative.id, actor],
      );
      const {
        rows: [revision],
      } = await database.query<{ id: string }>(
        `INSERT INTO creative_annotation_revisions(workspace_id,variant_id,revision,caption,edited_by)
         VALUES ($1,$2,1,'first caption',$3) RETURNING id`,
        [workspaceA, variant.id, actor],
      );
      await database.query(
        `INSERT INTO creative_annotation_heads(workspace_id,variant_id,revision_id) VALUES ($1,$2,$3)`,
        [workspaceA, variant.id, revision.id],
      );
      const {
        rows: [quote],
      } = await database.query<{ id: string }>(
        `INSERT INTO creative_quotes(workspace_id,actor_id,operation,input_snapshot,input_hash,expires_at)
         VALUES ($1,$2,'video', '{}'::jsonb, repeat('a',64), now()+interval '1 hour') RETURNING id`,
        [workspaceA, actor],
      );
      const {
        rows: [job],
      } = await database.query<{ id: string }>(
        `INSERT INTO creative_jobs(workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,
          idempotency_key,request_hash,provider_client_ref)
         VALUES ($1,$2,$3,'video','{}'::jsonb,repeat('a',64),'one','request','creative:job') RETURNING id`,
        [workspaceA, actor, quote.id],
      );
      await database.query(
        `UPDATE creative_quotes SET consumed_by_job_id=$3 WHERE workspace_id=$1 AND id=$2`,
        [workspaceA, quote.id, job.id],
      );
      const {
        rows: [media],
      } = await database.query<{ id: string }>(
        `INSERT INTO creative_media(workspace_id,created_by,object_key,context,declared_bytes,expires_at)
         VALUES ($1,$2,'private/test-object','library',0,now()+interval '1 hour') RETURNING id`,
        [workspaceA, actor],
      );
      await database.query(
        `INSERT INTO creative_media_effects(workspace_id,media_id,actor_id,effect_kind,reservation_key,object_key,command_binding_sha256)
         VALUES ($1,$2,$3,'reserve',$4,'private/test-object',repeat('b',64))`,
        [workspaceA, media.id, actor, `creative:upload:${media.id}`],
      );
      await expect(
        database.query(
          `INSERT INTO creative_media_effects(workspace_id,media_id,actor_id,effect_kind,reservation_key,object_key,command_binding_sha256)
         VALUES ($1,$2,$3,'reserve',$4,'private/test-object',repeat('c',64))`,
          [workspaceA, media.id, actor, `creative:upload:${media.id}`],
        ),
      ).rejects.toThrow();

      await expect(
        database.query(
          `INSERT INTO creative_variants(workspace_id,creative_id,created_by) VALUES ($1,$2,$3)`,
          [workspaceB, creative.id, actor],
        ),
      ).rejects.toThrow();
      await expect(
        database.query(
          `INSERT INTO creative_annotation_heads(workspace_id,variant_id,revision_id) VALUES ($1,$2,$3)`,
          [workspaceA, variant.id, "00000000-0000-4000-8000-000000000099"],
        ),
      ).rejects.toThrow();
      await expect(
        database.query(
          `INSERT INTO creative_jobs(workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,
          idempotency_key,request_hash,provider_client_ref)
         VALUES ($1,$2,$3,'video','{}'::jsonb,repeat('a',64),'one','other','creative:job-2')`,
          [workspaceA, actor, quote.id],
        ),
      ).rejects.toThrow();
    } finally {
      await database.close();
    }
  });
});
