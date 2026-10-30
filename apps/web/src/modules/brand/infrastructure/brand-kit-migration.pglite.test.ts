import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";

const dependencyMigrationPaths = [
  "0000_create_users.sql",
  "0001_sudden_salo.sql",
  "0002_identity_foundation.sql",
  "0003_brand.sql",
  "0005_planning.sql",
  "0006_creative.sql",
].map((name) =>
  fileURLToPath(new URL(`../../../../drizzle/${name}`, import.meta.url)),
);
const migrationPath = fileURLToPath(
  new URL(
    "../../../../drizzle/0013_brand_demo_refresh_admission.sql",
    import.meta.url,
  ),
);

describe("Brand Kit 0013 migration source (PGlite)", () => {
  it("locks refresh jobs before ranking and repairing active rows", async () => {
    const migration = await readFile(migrationPath, "utf8");
    const lockPosition = migration.indexOf(
      "LOCK TABLE brand_refresh_jobs IN SHARE ROW EXCLUSIVE MODE;",
    );
    const repairPosition = migration.indexOf("WITH ranked_active_jobs AS (");
    expect(lockPosition).toBeGreaterThanOrEqual(0);
    expect(repairPosition).toBeGreaterThan(lockPosition);
  });

  it("repairs existing refresh history, fences duplicate workers, and separates product demos", async () => {
    const database = new PGlite();
    try {
      const workspaceId = "00000000-0000-4000-8000-000000000001";
      const actorId = "00000000-0000-4000-8000-000000000002";
      const firstJobId = "00000000-0000-4000-8000-000000000003";
      const laterJobId = "00000000-0000-4000-8000-000000000004";
      const sharedAssetId = "00000000-0000-4000-8000-000000000006";
      const staleClaim = "00000000-0000-4000-8000-000000000007";

      for (const migrationPath of dependencyMigrationPaths.slice(0, 3))
        await database.exec(await readFile(migrationPath, "utf8"));
      await database.query(
        "INSERT INTO users (id,email) VALUES ($1,'brand-kit-test@example.test')",
        [actorId],
      );
      await database.exec("BEGIN");
      await database.query(
        "INSERT INTO identity_workspaces (id,name,owner_user_id) VALUES ($1,'Brand Kit test',$2)",
        [workspaceId, actorId],
      );
      await database.query(
        "INSERT INTO identity_memberships (id,workspace_id,user_id) VALUES ('00000000-0000-4000-8000-000000000015',$1,$2)",
        [workspaceId, actorId],
      );
      await database.exec("COMMIT");
      for (const migrationPath of dependencyMigrationPaths.slice(3))
        await database.exec(await readFile(migrationPath, "utf8"));
      const {
        rows: [profile],
      } = await database.query<{ id: string }>(
        "INSERT INTO brand_profiles (workspace_id) VALUES ($1) RETURNING id",
        [workspaceId],
      );
      const {
        rows: [product],
      } = await database.query<{ id: string }>(
        "INSERT INTO brand_products (workspace_id, profile_id, name) VALUES ($1, $2, 'Demo product') RETURNING id",
        [workspaceId, profile.id],
      );

      await database.query(
        `INSERT INTO brand_media_links (workspace_id, profile_id, asset_id, asset_version, usage, product_id, ordinal)
         VALUES ($1,$2,$3,'v1','product_image',$4,0), ($1,$2,$3,'v1','demo',NULL,0)`,
        [workspaceId, profile.id, sharedAssetId, product.id],
      );
      await database.query(
        `INSERT INTO brand_refresh_jobs (id,workspace_id,profile_id,initiated_by,website_snapshot,base_knowledge_revision,status,job_revision,claim_token,created_at,updated_at)
         VALUES ($1,$2,$3,$4,'https://example.test',0,'queued',1,NULL,'2026-01-01T00:00:00Z',now()),
                ($5,$2,$3,$4,'https://example.test',0,'running',2,$6,'2026-01-01T00:00:01Z',now())`,
        [firstJobId, workspaceId, profile.id, actorId, laterJobId, staleClaim],
      );

      await database.exec(await readFile(migrationPath, "utf8"));

      const { rows: jobs } = await database.query<{
        id: string;
        status: string;
        error_code: string | null;
        job_revision: number;
        claim_token: string | null;
        lease_expires_at: string | null;
      }>(
        "SELECT id,status,error_code,job_revision,claim_token,lease_expires_at FROM brand_refresh_jobs ORDER BY created_at,id",
      );
      expect(jobs[0]).toMatchObject({
        id: firstJobId,
        status: "queued",
        job_revision: 1,
      });
      expect(jobs[1]).toMatchObject({
        id: laterJobId,
        status: "failed",
        error_code: "SUPERSEDED",
        job_revision: 3,
        lease_expires_at: null,
      });
      expect(jobs[1]?.claim_token).not.toBe(staleClaim);
      expect(jobs[1]?.claim_token).not.toBeNull();

      // A product photo and demo may occupy the same ordinal and refer to the
      // same asset because each usage has an independent product collection.
      await database.query(
        `INSERT INTO brand_media_links (workspace_id,profile_id,asset_id,asset_version,usage,product_id,ordinal)
         VALUES ($1,$2,$3,'v1','demo',$4,0)`,
        [workspaceId, profile.id, sharedAssetId, product.id],
      );
      await expect(
        database.query(
          `INSERT INTO brand_media_links (workspace_id,profile_id,asset_id,asset_version,usage,product_id,ordinal)
         VALUES ($1,$2,$3,'v1','demo',$4,1)`,
          [
            workspaceId,
            profile.id,
            "00000000-0000-4000-8000-000000000008",
            product.id,
          ],
        ),
      ).rejects.toThrow();

      const { rows: indexes } = await database.query<{ indexname: string }>(
        "SELECT indexname FROM pg_indexes WHERE schemaname='public' AND indexname IN ('brand_refresh_jobs_workspace_created_idx','brand_refresh_jobs_one_active_workspace_uq','brand_media_links_product_demo_one_uq') ORDER BY indexname",
      );
      expect(indexes.map(({ indexname }) => indexname)).toEqual([
        "brand_media_links_product_demo_one_uq",
        "brand_refresh_jobs_one_active_workspace_uq",
        "brand_refresh_jobs_workspace_created_idx",
      ]);

      const campaignId = "00000000-0000-4000-8000-000000000009";
      const preparedSnapshotId = "00000000-0000-4000-8000-000000000010";
      await database.query(
        "INSERT INTO planning_campaigns (id,workspace_id,created_by) VALUES ($1,$2,$3)",
        [campaignId, workspaceId, actorId],
      );
      await database.query(
        `INSERT INTO planning_briefs (id,workspace_id,campaign_id,revision,source_campaign_version,snapshot,created_by,brand_snapshot,brand_snapshot_hash,brand_knowledge_revision)
         VALUES ($1,$2,$3,1,1,'{}'::jsonb,$4,'{}'::jsonb,repeat('a',64),0)`,
        [preparedSnapshotId, workspaceId, campaignId, actorId],
      );
      const {
        rows: [request],
      } = await database.query<{ id: string }>(
        `INSERT INTO planning_requests (workspace_id,actor_id,kind,state,input,input_hash,created_by,brand_snapshot,brand_snapshot_hash,brand_knowledge_revision)
         VALUES ($1,$2,'chat','pending','{}'::jsonb,repeat('b',64),$2,'{}'::jsonb,repeat('c',64),0)
         RETURNING id`,
        [workspaceId, actorId],
      );
      const firstAttemptId = "00000000-0000-4000-8000-000000000011";
      await database.query(
        `INSERT INTO planning_request_attempts (id,workspace_id,request_id,ordinal,lease_token,phase,brand_snapshot,brand_snapshot_hash,brand_knowledge_revision)
         VALUES ($1,$2,$3,1,'00000000-0000-4000-8000-000000000012','prepared','{}'::jsonb,repeat('d',64),0)`,
        [firstAttemptId, workspaceId, request.id],
      );
      await expect(
        database.query(
          `INSERT INTO planning_briefs (workspace_id,campaign_id,revision,source_campaign_version,snapshot,created_by,brand_snapshot,brand_snapshot_hash)
         VALUES ($1,$2,2,1,'{}'::jsonb,$3,'{}'::jsonb,repeat('a',64))`,
          [workspaceId, campaignId, actorId],
        ),
      ).rejects.toThrow();
      await expect(
        database.query(
          `INSERT INTO planning_requests (workspace_id,actor_id,kind,state,input,input_hash,created_by,brand_snapshot,brand_snapshot_hash)
         VALUES ($1,$2,'chat','pending','{}'::jsonb,repeat('b',64),$2,'{}'::jsonb,repeat('c',64))`,
          [workspaceId, actorId],
        ),
      ).rejects.toThrow();
      await expect(
        database.query(
          `INSERT INTO planning_request_attempts (workspace_id,request_id,ordinal,lease_token,phase,brand_snapshot,brand_snapshot_hash)
         VALUES ($1,$2,2,'00000000-0000-4000-8000-000000000013','prepared','{}'::jsonb,repeat('d',64))`,
          [workspaceId, request.id],
        ),
      ).rejects.toThrow();

      const preparationId = "00000000-0000-4000-8000-000000000011";
      await database.query(
        `INSERT INTO creative_brand_preparations
          (id,workspace_id,actor_id,idempotency_key,request_hash,operation,input_snapshot,input_hash,capability_version,expires_at)
         VALUES ($1,$2,$3,'once',repeat('b',64),'brand','{}'::jsonb,repeat('c',64),'v1',now()+interval '1 hour')`,
        [preparationId, workspaceId, actorId],
      );
      await database.query(
        `INSERT INTO creative_quotes (id,workspace_id,actor_id,operation,input_snapshot,input_hash,expires_at,brand_preparation_id)
         VALUES ('00000000-0000-4000-8000-000000000014',$1,$3,'brand','{}'::jsonb,repeat('e',64),now()+interval '1 hour',$2)`,
        [workspaceId, preparationId, actorId],
      );
      await expect(
        database.query(
          `INSERT INTO creative_quotes (id,workspace_id,actor_id,operation,input_snapshot,input_hash,expires_at,brand_preparation_id)
         VALUES ('00000000-0000-4000-8000-000000000015',$1,$2,'brand','{}'::jsonb,repeat('e',64),now()+interval '1 hour','00000000-0000-4000-8000-000000000016')`,
          [workspaceId, actorId],
        ),
      ).rejects.toThrow();

      await expect(
        database.query(
          `INSERT INTO brand_refresh_jobs (workspace_id,profile_id,initiated_by,website_snapshot,base_knowledge_revision,status)
         VALUES ($1,$2,$3,'https://example.test',0,'running')`,
          [workspaceId, profile.id, actorId],
        ),
      ).rejects.toThrow();
    } finally {
      await database.close();
    }
  });
});
