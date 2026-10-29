import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { creativeSqlStatement } from "./drizzle-sql-bridge";

const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
);
const connectionString =
  process.env.TEST_DATABASE_URL_UNPOOLED ?? process.env.TEST_DATABASE_URL;
const enabled = Boolean(connectionString);
const schema = `creative_test_${randomUUID().replaceAll("-", "")}`;
let sql: ReturnType<typeof postgres> | undefined;

describe.skipIf(!enabled)("Creative PostgreSQL server integration", () => {
  beforeAll(async () => {
    const parsed = new URL(connectionString as string);
    const databaseName = decodeURIComponent(parsed.pathname.slice(1));
    const explicitlyConfirmedName = process.env.TEST_DATABASE_NAME?.trim();
    if (
      !/^(test|creative_test|creative_ci)[_-]/i.test(databaseName) &&
      explicitlyConfirmedName !== databaseName
    ) {
      throw new Error(
        "TEST_DATABASE_URL must target a dedicated database whose name starts with test_, creative_test_, or creative_ci_.",
      );
    }
    sql = postgres(connectionString as string, { max: 1, onnotice: () => {} });
    await sql.unsafe(`CREATE SCHEMA ${schema}`);
    await sql.unsafe(`SET search_path TO ${schema}`);
    await sql.unsafe(await readFile(migrationPath, "utf8"));
  });

  afterAll(async () => {
    if (!sql) return;
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await sql.end({ timeout: 5 });
  });

  it("enforces workspace composite references and one consuming job per quote", async () => {
    if (!sql)
      throw new Error("Dedicated PostgreSQL test database is not connected.");
    const workspaceA = randomUUID();
    const workspaceB = randomUUID();
    const actor = randomUUID();
    const [creative] = await sql.unsafe<{ id: string }[]>(
      `INSERT INTO creative_creatives(workspace_id,created_by,updated_by,title,format_key,mode_key)
       VALUES ($1,$2,$2,'Draft','slideshow','slideshow') RETURNING id`,
      [workspaceA, actor],
    );
    await expect(
      sql.unsafe(
        `INSERT INTO creative_variants(workspace_id,creative_id,created_by) VALUES ($1,$2,$3)`,
        [workspaceB, creative.id, actor],
      ),
    ).rejects.toMatchObject({
      code: "23503",
      constraint_name: "creative_variants_creative_fk",
    });
    const [quote] = await sql.unsafe<{ id: string }[]>(
      `INSERT INTO creative_quotes(workspace_id,actor_id,operation,input_snapshot,input_hash,expires_at)
       VALUES ($1,$2,'video','{}'::jsonb,repeat('c',64),now()+interval '1 hour') RETURNING id`,
      [workspaceA, actor],
    );
    const firstJob = randomUUID();
    const secondJob = randomUUID();
    await sql.unsafe(
      `INSERT INTO creative_jobs(id,workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,provider_client_ref)
       VALUES ($1,$2,$3,$4,'video','{}'::jsonb,repeat('c',64),'first','hash-1',$5)`,
      [firstJob, workspaceA, actor, quote.id, `creative:${firstJob}`],
    );
    await sql.unsafe(
      `UPDATE creative_quotes SET consumed_by_job_id=$3 WHERE workspace_id=$1 AND id=$2`,
      [workspaceA, quote.id, firstJob],
    );
    await expect(
      sql.unsafe(
        `INSERT INTO creative_jobs(id,workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,provider_client_ref)
       VALUES ($1,$2,$3,$4,'video','{}'::jsonb,repeat('c',64),'second','hash-2',$5)`,
        [secondJob, workspaceA, actor, quote.id, `creative:${secondJob}`],
      ),
    ).rejects.toMatchObject({
      code: "23505",
      constraint_name: "creative_jobs_quote_uq",
    });
  });

  it("passes arrays and JSON as single bound values through the Drizzle and postgres.js bridge", async () => {
    if (!sql)
      throw new Error("Dedicated PostgreSQL test database is not connected.");
    const ids = [randomUUID(), randomUUID()];
    const timestamp = new Date("2026-10-25T17:00:00.123Z");
    const statement = creativeSqlStatement(
      "SELECT $1::uuid[] AS ids, $2::jsonb AS payload, cardinality($1::uuid[]) AS count, $3::timestamptz AS timestamp",
      [ids, JSON.stringify({ ids }), timestamp],
    );
    const rows = await drizzle(sql).execute(statement);
    expect(rows[0]).toMatchObject({ ids, payload: { ids }, count: 2 });
    expect(new Date(String(rows[0].timestamp)).toISOString()).toBe(
      timestamp.toISOString(),
    );
  });
});
