import { PGlite } from "@electric-sql/pglite";
import { afterEach, expect, it, vi } from "vitest";
import { createGenerationService } from "../application/generation-jobs";
import type {
  CreativeSql,
  CreativeSqlTransaction,
} from "./postgres-creative-repository";
import { createPostgresGenerationRepository } from "./postgres-generation-repository";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const actorId = "10000000-0000-4000-8000-000000000002";
const jobId = "10000000-0000-4000-8000-000000000003";
const workId = "10000000-0000-4000-8000-000000000004";
const token = "10000000-0000-4000-8000-000000000005";
let database: PGlite | undefined;
function db() {
  if (!database) throw new Error("Cleanup test database is not open");
  return database;
}
afterEach(async () => {
  await database?.close();
  database = undefined;
});

async function fixture(
  kind = "cleanup",
  executionState = "output_verified",
  settlementState = "captured",
) {
  database = new PGlite();
  await database.exec(`
    CREATE TABLE creative_jobs(id uuid PRIMARY KEY,workspace_id uuid,actor_id uuid,
      execution_state text,settlement_state text,lease_token uuid,lease_until timestamptz,
      claim_fence integer DEFAULT 0,version integer DEFAULT 1,updated_at timestamptz DEFAULT now(),
      materialization_intents jsonb DEFAULT '{"0":{"cleanupState":"pending"}}');
    CREATE TABLE creative_outbox(id uuid PRIMARY KEY,workspace_id uuid,job_id uuid,kind text,
      operation_key text,status text DEFAULT 'pending',lease_token uuid,lease_until timestamptz,
      next_attempt_at timestamptz DEFAULT now(),attempts integer DEFAULT 0,updated_at timestamptz DEFAULT now());
    -- Deliberately no affirmative admission authority in this SQL boundary fixture.
    -- Actual canonical0045 positive binding is verified by the dedicated native suite.
    CREATE FUNCTION creative_generated_output_deletion_is_bound(uuid,uuid)
      RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT false $$;
  `);
  await database.query(
    `INSERT INTO creative_jobs(id,workspace_id,actor_id,execution_state,settlement_state) VALUES($1,$2,$3,$4,$5)`,
    [jobId, workspaceId, actorId, executionState, settlementState],
  );
  await database.query(
    `INSERT INTO creative_outbox(id,workspace_id,job_id,kind,operation_key) VALUES($1,$2,$3,$4,$5)`,
    [
      workId,
      workspaceId,
      jobId,
      kind,
      `creative:${jobId}:${kind === "cleanup" ? "output-cleanup" : kind}`,
    ],
  );
  const sql: CreativeSql = {
    async unsafe<T extends Record<string, unknown>>(
      query: string,
      values: readonly unknown[] = [],
    ) {
      return (await db().query<T>(query, [...values])).rows;
    },
    async begin<T>(run: (tx: CreativeSqlTransaction) => Promise<T>) {
      return db().transaction(async (tx) =>
        run({
          async unsafe<R extends Record<string, unknown>>(
            query: string,
            values: readonly unknown[] = [],
          ) {
            return (await tx.query<R>(query, [...values])).rows;
          },
        }),
      );
    },
  };
  return createPostgresGenerationRepository(sql);
}

it("does not claim captured cleanup from a marker/outbox alone, but retains ordinary original capture replay", async () => {
  const repository = await fixture();
  await expect(
    repository.claimWork({
      workId,
      leaseToken: token,
      leaseUntil: new Date(Date.now() + 60_000),
    }),
  ).resolves.toBe(false);
  expect(
    (await db().query(`SELECT claim_fence FROM creative_jobs`)).rows,
  ).toEqual([{ claim_fence: 0 }]);
  await db().query(
    `UPDATE creative_outbox SET kind='capture',operation_key=$1`,
    [`creative:${jobId}:capture`],
  );
  await expect(
    repository.claimWork({
      workId,
      leaseToken: token,
      leaseUntil: new Date(Date.now() + 60_000),
    }),
  ).resolves.toBe(true);
  await expect(
    repository.finishWork({ workId, leaseToken: token }),
  ).resolves.toBeUndefined();
  expect((await db().query(`SELECT status FROM creative_outbox`)).rows).toEqual(
    [{ status: "done" }],
  );
});

it("does not write captured cleanup intents or finish captured cleanup without persisted admission", async () => {
  const repository = await fixture();
  await db().query(
    `UPDATE creative_jobs SET lease_token=$1,lease_until=now()+interval '1 minute'`,
    [token],
  );
  await db().query(
    `UPDATE creative_outbox SET status='leased',lease_token=$1,lease_until=now()+interval '1 minute'`,
    [token],
  );
  await expect(
    repository.recordMaterializationIntent({
      jobId,
      leaseToken: token,
      index: 0,
      intent: { cleanupState: "complete" },
    }),
  ).rejects.toThrow("Job lease or state changed");
  await expect(
    repository.finishWork({ workId, leaseToken: token }),
  ).rejects.toThrow("Worker lease was lost");
  expect(
    (await db().query(`SELECT materialization_intents FROM creative_jobs`))
      .rows,
  ).toEqual([
    { materialization_intents: { "0": { cleanupState: "pending" } } },
  ]);
  expect((await db().query(`SELECT status FROM creative_outbox`)).rows).toEqual(
    [{ status: "leased" }],
  );
});

it("preserves existing failed-output cleanup claim, intent and completion without captured deletion authority", async () => {
  const repository = await fixture("cleanup", "failed_definitive", "released");
  await expect(
    repository.claimWork({
      workId,
      leaseToken: token,
      leaseUntil: new Date(Date.now() + 60_000),
    }),
  ).resolves.toBe(true);
  await repository.recordMaterializationIntent({
    jobId,
    leaseToken: token,
    index: 0,
    intent: { cleanupState: "complete" },
  });
  await repository.finishWork({ workId, leaseToken: token });
  expect(
    (
      await db().query(
        `SELECT execution_state,settlement_state,materialization_intents FROM creative_jobs`,
      )
    ).rows,
  ).toEqual([
    {
      execution_state: "failed_definitive",
      settlement_state: "released",
      materialization_intents: { "0": { cleanupState: "complete" } },
    },
  ]);
});

async function outputReadFixture() {
  const repository = await fixture();
  const mediaId = "10000000-0000-4000-8000-000000000006";
  const object = {
    assetId: mediaId,
    objectKey: "original/object",
    objectVersion: "signed-original-version",
    checksumSha256: "a".repeat(64),
    byteSize: "32",
    mime: "image/png",
  };
  await db().exec(`
    CREATE TABLE creative_quotes(id uuid PRIMARY KEY,workspace_id uuid,billing_quote_id text,capability_version text);
    ALTER TABLE creative_jobs ADD COLUMN quote_id uuid;
    ALTER TABLE creative_jobs ADD COLUMN result_manifest jsonb;
    CREATE TABLE creative_media(workspace_id uuid,id uuid,source_job_id uuid,status text,
      quota_state text,upload_state text,object_key text,storage_version text,checksum_sha256 text,byte_size bigint,mime text);
    CREATE TABLE creative_generated_output_deletions(workspace_id uuid,media_id uuid,source_job_id uuid);
  `);
  await db().query(
    `INSERT INTO creative_quotes VALUES($1,$2,NULL,'original-capability')`,
    [jobId, workspaceId],
  );
  await db().query(
    `UPDATE creative_jobs SET quote_id=$1,result_manifest=$2::jsonb`,
    [jobId, JSON.stringify({ objects: [object] })],
  );
  await db().query(
    `INSERT INTO creative_media VALUES($1,$2,$3,'ready','committed','complete',$4,$5,$6,32,'image/png')`,
    [
      workspaceId,
      mediaId,
      jobId,
      object.objectKey,
      object.objectVersion,
      object.checksumSha256,
    ],
  );
  const tx: CreativeSqlTransaction = {
    async unsafe<T extends Record<string, unknown>>(
      query: string,
      values: readonly unknown[] = [],
    ) {
      return (await db().query<T>(query, [...values])).rows;
    },
  };
  const issueRead = vi.fn(async () => [{ url: "authorized-original-url" }]);
  const service = createGenerationService({
    repository,
    access: { resolveAndAuthorize: vi.fn(), revalidateBeforeDispatch: vi.fn() },
    capabilities: { resolve: vi.fn() },
    billing: {
      quote: vi.fn(),
      reserve: vi.fn(),
      capture: vi.fn(),
      release: vi.fn(),
      lookup: vi.fn(),
    },
    outputMaterializer: { verifyAndStore: vi.fn(), issueRead },
  });
  async function read() {
    const job = await service.getJob({ tx, workspaceId, actorId, jobId });
    if (!job) throw new Error("Read fixture job missing");
    return job;
  }
  return { service, read, issueRead, object, mediaId };
}

it("withholds new job output URLs after exact admission while retaining captured history and the existing preauthorized-read cutoff", async () => {
  const f = await outputReadFixture();
  const authorizedBefore = await f.read();
  expect(await f.service.issueJobOutputs(authorizedBefore)).toHaveLength(1);
  await db().query(
    `INSERT INTO creative_generated_output_deletions VALUES($1,$2,$3)`,
    [workspaceId, f.mediaId, jobId],
  );
  await db().query(`UPDATE creative_media SET status='archived'`);
  const after = await f.read();
  expect(await f.service.issueJobOutputs(after)).toEqual([]);
  expect(f.issueRead).toHaveBeenCalledTimes(1);
  expect(after.executionState).toBe("output_verified");
  expect(after.settlementState).toBe("captured");
  expect(after.resultManifest).toEqual({ objects: [f.object] });
  // A read already authorized before admission may complete outside DB locks.
  expect(await f.service.issueJobOutputs(authorizedBefore)).toHaveLength(1);
  expect(f.issueRead).toHaveBeenCalledTimes(2);
});

it.each([
  "nonready",
  "admitted-but-ready",
  "wrong-object-version",
  "foreign-asset",
])(
  "does not sign the immutable manifest when current SQL output authority is %s",
  async (invalid) => {
    const f = await outputReadFixture();
    if (invalid === "nonready")
      await db().exec(`UPDATE creative_media SET status='archived'`);
    if (invalid === "admitted-but-ready")
      await db().query(
        `INSERT INTO creative_generated_output_deletions VALUES($1,$2,$3)`,
        [workspaceId, f.mediaId, jobId],
      );
    if (invalid === "wrong-object-version")
      await db().exec(
        `UPDATE creative_media SET storage_version='different-object'`,
      );
    if (invalid === "foreign-asset")
      await db().exec(
        `UPDATE creative_media SET workspace_id='10000000-0000-4000-8000-000000000099'`,
      );
    expect(await f.service.issueJobOutputs(await f.read())).toEqual([]);
    expect(f.issueRead).not.toHaveBeenCalled();
  },
);
