import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it } from "vitest";

const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
);
const databases: PGlite[] = [];

async function database() {
  const db = new PGlite();
  databases.push(db);
  await db.exec(`
    CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, owner_user_id uuid NOT NULL);
    CREATE TABLE users(id uuid PRIMARY KEY);
    INSERT INTO identity_workspaces VALUES ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002');
    INSERT INTO users VALUES ('00000000-0000-4000-8000-000000000002');
    INSERT INTO users VALUES ('00000000-0000-4000-8000-000000000003');
  `);
  await db.exec(await readFile(migrationPath, "utf8"));
  return db;
}

afterEach(async () => {
  await Promise.all(databases.splice(0).map((db) => db.close()));
});

describe("Publishing reserved migration 0007 in PGlite", () => {
  it("applies actual SQL and enforces workspace references and policy bounds", async () => {
    const db = await database();
    await db.exec(`
      INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name)
      VALUES ('10000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','tiktok','subject-1','Studio');
      INSERT INTO publishing_policies(workspace_id,account_id,mode,daily_limit)
      VALUES ('00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','tiktok_direct',10);
    `);
    await expect(
      db.exec(`INSERT INTO publishing_policies(workspace_id,account_id,mode,daily_limit)
      VALUES ('00000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','tiktok_inbox',11)`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO publishing_accounts(workspace_id,provider,provider_subject,display_name)
      VALUES ('00000000-0000-4000-8000-000000000099','tiktok','foreign','Foreign')`),
    ).rejects.toThrow();
  });

  it("appends immutable observations and deduplicates without substituting operation binding", async () => {
    const db = await database();
    await db.exec(`
      INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,created_by)
      VALUES ('20000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001','digest','00000000-0000-4000-8000-000000000002');
      INSERT INTO publishing_operation_headers(workspace_id,operation_key,placement_id,binding_digest)
      VALUES ('00000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','20000000-0000-4000-8000-000000000001','original');
      INSERT INTO publishing_operation_observations(workspace_id,operation_key,observation_digest,visibility,external_id)
      VALUES ('00000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','processing','processing',NULL);
      INSERT INTO publishing_operation_current(workspace_id,operation_key,observation_id)
      SELECT workspace_id,operation_key,id FROM publishing_operation_observations LIMIT 1;
      INSERT INTO publishing_operation_observations(workspace_id,operation_key,observation_digest,visibility,external_id)
      VALUES ('00000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','public-proof','public','urn:provider:7');
    `);
    const result = await db.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM publishing_operation_observations`,
    );
    expect(result.rows[0]?.count).toBe(2);
    await expect(
      db.exec(`INSERT INTO publishing_operation_observations(workspace_id,operation_key,observation_digest,visibility)
      VALUES ('00000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','public-proof','private')`),
    ).rejects.toThrow();
    await expect(
      db.exec(`INSERT INTO publishing_operation_current(workspace_id,operation_key,observation_id)
      SELECT '00000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001',id
      FROM publishing_operation_observations WHERE observation_digest='processing'`),
    ).rejects.toThrow();
  });
});
