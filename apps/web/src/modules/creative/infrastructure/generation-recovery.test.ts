import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import {
  createGenerationRunner,
  type GenerationJob,
  type OutputMaterializer,
} from "../application/generation-jobs";
import type {
  CreativeExistingEffect,
  CreativeSql,
  CreativeSqlTransaction,
} from "./postgres-creative-repository";
import { createPostgresGenerationRepository } from "./postgres-generation-repository";
import type {
  GenerationProvider,
  ProviderJobSnapshot,
} from "./providers/contracts";

const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
);
const workspaceId = "00000000-0000-4000-8000-000000000001";
const actorId = "00000000-0000-4000-8000-000000000002";

async function createDb() {
  const db = new PGlite();
  await db.exec(await readFile(migrationPath, "utf8"));
  const sql: CreativeSql = {
    async unsafe<T extends Record<string, unknown>>(
      query: string,
      values?: readonly unknown[],
    ) {
      const result = await db.query(query, values ? [...values] : undefined);
      return result.rows as T[];
    },
    async begin<T>(callback: (tx: CreativeSqlTransaction) => Promise<T>) {
      await db.exec("BEGIN");
      try {
        const value = await callback({
          async unsafe<R extends Record<string, unknown>>(
            query: string,
            values?: readonly unknown[],
          ) {
            const result = await db.query(
              query,
              values ? [...values] : undefined,
            );
            return result.rows as R[];
          },
        });
        await db.exec("COMMIT");
        return value;
      } catch (error) {
        await db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { db, sql, repository: () => createPostgresGenerationRepository(sql) };
}

async function seedJob(
  sql: CreativeSql,
  input: {
    state?: string;
    settlement?: string;
    withReservation?: boolean;
    brandSnapshot?: Record<string, unknown>;
  } = {},
) {
  const inputSnapshot = {
    operation: "image",
    modeKey: "ai:image",
    model: "image-v1",
    prompt: "A safe test image",
    options: {},
    ...(input.brandSnapshot
      ? { references: { brand: input.brandSnapshot } }
      : {}),
  };
  const [quote] = await sql.unsafe<{ id: string }>(
    `INSERT INTO creative_quotes(workspace_id,actor_id,operation,input_snapshot,input_hash,billing_quote_id,expires_at)
     VALUES ($1,$2,'image',$3::jsonb,repeat('a',64),'billing-quote-1',now()+interval '1 hour') RETURNING id`,
    [workspaceId, actorId, JSON.stringify(inputSnapshot)],
  );
  const [job] = await sql.unsafe<{ id: string }>(
    `INSERT INTO creative_jobs(workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,
      provider_client_ref,execution_state,settlement_state,reservation_id)
     VALUES ($1,$2,$3,'image',$4::jsonb,repeat('a',64),$5,'request-hash',$6,$7,$8,$9) RETURNING id`,
    [
      workspaceId,
      actorId,
      quote.id,
      JSON.stringify(inputSnapshot),
      `idem-${Math.random().toString(36).slice(2)}`,
      "pending-client-ref",
      input.state ?? "reservation_pending",
      input.settlement ?? "reserve_pending",
      input.withReservation ? "reservation-1" : null,
    ],
  );
  const clientRef = `creative:${job.id}`;
  await sql.unsafe(
    `UPDATE creative_jobs SET provider_client_ref=$2 WHERE workspace_id=$1 AND id=$3`,
    [workspaceId, clientRef, job.id],
  );
  const kind =
    (input.state ?? "reservation_pending") === "reservation_pending"
      ? "reserve"
      : "dispatch";
  const [work] = await sql.unsafe<{ id: string }>(
    `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key,next_attempt_at)
     VALUES ($1,$2,$3,$4,now()-interval '1 second') RETURNING id`,
    [workspaceId, job.id, kind, `creative:${job.id}:${kind}`],
  );
  return { jobId: job.id, workId: work.id, quoteId: quote.id };
}

async function expireJobLease(sql: CreativeSql, jobId: string) {
  await sql.unsafe(
    `UPDATE creative_jobs SET lease_token=NULL,lease_until=now()-interval '1 second' WHERE id=$1`,
    [jobId],
  );
}

function makeRunner(input: {
  sql: CreativeSql;
  provider: GenerationProvider;
  billing: {
    reserve: ReturnType<typeof vi.fn>;
    capture: ReturnType<typeof vi.fn>;
    release: ReturnType<typeof vi.fn>;
    lookup: ReturnType<typeof vi.fn>;
  };
  materialize: ReturnType<typeof vi.fn>;
  lease?: string;
}) {
  const outputQuota = {
    reserve: vi.fn(async () => ({ id: "output-reservation-1" })),
    commit: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
    lookup: vi.fn(async () => ({ state: "absent" as const })),
  };
  return createGenerationRunner({
    repository: createPostgresGenerationRepository(input.sql),
    outputQuota,
    access: {
      resolveAndAuthorize: vi.fn(),
      revalidateBeforeDispatch: vi.fn(async () => true),
    },
    billing: input.billing as never,
    providerFor: () => input.provider,
    materializer: {
      verifyAndStore:
        input.materialize as unknown as OutputMaterializer["verifyAndStore"],
    },
    createLeaseToken: () =>
      input.lease ?? "00000000-0000-4000-8000-000000000001",
  });
}

describe("generation runner recovery over persisted PostgreSQL state", () => {
  it("reconciles an ambiguous reserve and submit after fresh repository/runner instances, verifies output before capture, then settles by lookup", async () => {
    const { db, sql, repository } = await createDb();
    try {
      const brandSnapshot = {
        schemaVersion: 2,
        workspaceId,
        knowledgeRevision: 4,
        capturedAt: "2026-01-01T00:00:00.000Z",
        contentHash: "c".repeat(64),
      };
      const { jobId } = await seedJob(sql, { brandSnapshot });
      const billing = {
        reserve: vi.fn(async () => ({ status: "unknown" as const })),
        lookup: vi.fn(async ({ idempotencyKey }: { idempotencyKey: string }) =>
          idempotencyKey.endsWith(":reserve")
            ? { status: "reserved" as const, reservationId: "reservation-1" }
            : { status: "captured" as const, reservationId: "reservation-1" },
        ),
        capture: vi.fn(async () => "unknown" as const),
        release: vi.fn(async () => "released" as const),
      };
      const submit = vi.fn(
        async (): Promise<ProviderJobSnapshot> => ({
          provider: "test",
          status: "unknown",
          outputUrls: [],
        }),
      );
      const get = vi
        .fn<GenerationProvider["get"]>()
        .mockResolvedValueOnce({
          provider: "test",
          status: "unknown",
          outputUrls: [],
        })
        .mockResolvedValueOnce({
          provider: "test",
          status: "succeeded",
          providerJobId: "provider-job-1",
          outputUrls: ["https://files.test/verified.png"],
        });
      const provider: GenerationProvider = {
        id: "test",
        capabilities: () => [],
        submit,
        get,
        cancel: vi.fn(),
      };
      const materialize = vi.fn(
        async (input: Parameters<OutputMaterializer["verifyAndStore"]>[0]) => {
          await input.recordQuotaState("commit_pending");
          await input.recordQuotaState("committed");
          return {
            jobId,
            objects: [
              {
                assetId: "00000000-0000-4000-8000-000000000031",
                reservationId: "output-reservation-1",
                sourceJobId: jobId,
                objectKey: "workspaces/test/objects/generated-1",
                objectVersion: "version-1",
                mime: "image/png",
                byteSize: 1024,
                checksumSha256: "b".repeat(64),
                width: 100,
                height: 100,
                durationMs: null,
              },
            ],
          };
        },
      );

      // A fresh runner observes the reserve timeout and records a reconciliation work item.
      await makeRunner({ sql, provider, billing, materialize }).runBatch();
      expect(billing.reserve).toHaveBeenCalledTimes(1);
      expect(submit).not.toHaveBeenCalled();
      let job = await repository().getJob(jobId);
      expect(job).toMatchObject({
        executionState: "reservation_pending",
        settlementState: "reconciling",
        reservationId: null,
      });

      // Simulates a worker restart: the new runner finds the persisted reconciliation item.
      await expireJobLease(sql, jobId);
      await makeRunner({
        sql,
        provider,
        billing,
        materialize,
        lease: "00000000-0000-4000-8000-000000000002",
      }).runBatch();
      job = await repository().getJob(jobId);
      expect(job).toMatchObject({
        executionState: "queued",
        settlementState: "reserved",
        reservationId: "reservation-1",
      });
      const { rows: outboxBeforeDispatch } = await db.query<{
        kind: string;
        status: string;
        operation_key: string;
      }>(
        `SELECT kind,status,operation_key FROM creative_outbox WHERE job_id=$1 ORDER BY created_at,id`,
        [jobId],
      );
      expect(
        outboxBeforeDispatch.map(({ kind, status }) => `${kind}:${status}`),
      ).toEqual(
        expect.arrayContaining([
          "dispatch:pending",
          "reserve:done",
          "reconcile:done",
        ]),
      );

      // Submit times out after the provider call; the saved submitting state prevents resubmission.
      submit.mockResolvedValueOnce({
        provider: "test",
        status: "unknown",
        outputUrls: [],
      });
      await expireJobLease(sql, jobId);
      await sql.unsafe(
        `UPDATE creative_outbox SET next_attempt_at=now()-interval '1 second' WHERE job_id=$1 AND kind='dispatch'`,
        [jobId],
      );
      const dueBeforeDispatch = await repository().getDueWork(20);
      expect(dueBeforeDispatch.map((item) => item.kind)).toEqual(["dispatch"]);
      const dispatchDue = await makeRunner({
        sql,
        provider,
        billing,
        materialize,
        lease: "00000000-0000-4000-8000-000000000003",
      }).runBatch();
      expect(dispatchDue.claimed).toBe(1);
      const {
        rows: [dispatchState],
      } = await db.query<{ last_error_code: string | null; status: string }>(
        `SELECT last_error_code,status FROM creative_outbox WHERE job_id=$1 AND kind='dispatch'`,
        [jobId],
      );
      expect(dispatchState).toMatchObject({
        status: "pending",
        last_error_code: "GenerationUnavailableError",
      });
      expect(submit).toHaveBeenCalledTimes(1);
      job = await repository().getJob(jobId);
      expect(job?.executionState).toBe("reconciling");
      await sql.unsafe(
        `UPDATE creative_outbox SET next_attempt_at=now()-interval '1 second' WHERE job_id=$1 AND kind='dispatch'`,
        [jobId],
      );

      // First lookup stays uncertain, so only GET is retried. No second submit is issued.
      await expireJobLease(sql, jobId);
      await makeRunner({
        sql,
        provider,
        billing,
        materialize,
        lease: "00000000-0000-4000-8000-000000000004",
      }).runBatch();
      expect(submit).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledTimes(1);
      await sql.unsafe(
        `UPDATE creative_outbox SET next_attempt_at=now()-interval '1 second' WHERE job_id=$1 AND kind='dispatch'`,
        [jobId],
      );

      // A later GET succeeds. The durable manifest/capture task is written only after verification.
      await expireJobLease(sql, jobId);
      await makeRunner({
        sql,
        provider,
        billing,
        materialize,
        lease: "00000000-0000-4000-8000-000000000005",
      }).runBatch();
      job = await repository().getJob(jobId);
      expect(job).toMatchObject({
        executionState: "output_verified",
        settlementState: "capture_pending",
      });
      const {
        rows: [manifestRow],
      } = await db.query<{ result_manifest: Record<string, unknown> }>(
        "SELECT result_manifest FROM creative_jobs WHERE id=$1",
        [jobId],
      );
      expect(manifestRow.result_manifest).toEqual({
        ...(await materialize.mock.results[0]?.value),
        brandSnapshot,
      });
      expect(materialize).toHaveBeenCalledOnce();
      expect(billing.capture).not.toHaveBeenCalled();

      // Capture times out; the capture outbox is reconciled by lookup in a newly built runner.
      await expireJobLease(sql, jobId);
      await makeRunner({
        sql,
        provider,
        billing,
        materialize,
        lease: "00000000-0000-4000-8000-000000000006",
      }).runBatch();
      expect(billing.capture).toHaveBeenCalledTimes(1);
      job = await repository().getJob(jobId);
      expect(job?.settlementState).toBe("reconciling");
      await expireJobLease(sql, jobId);
      await makeRunner({
        sql,
        provider,
        billing,
        materialize,
        lease: "00000000-0000-4000-8000-000000000007",
      }).runBatch();
      job = await repository().getJob(jobId);
      expect(job?.settlementState).toBe("captured");
      expect(billing.capture).toHaveBeenCalledTimes(1);
      expect(billing.lookup).toHaveBeenCalledWith({
        workspaceId,
        idempotencyKey: `creative:${jobId}:capture`,
      });
    } finally {
      await db.close();
    }
  });

  it("releases credits after definitive provider failure and fences an expired worker lease", async () => {
    const { db, sql, repository } = await createDb();
    try {
      const { jobId, workId } = await seedJob(sql, {
        state: "queued",
        settlement: "reserved",
        withReservation: true,
      });
      const oldLeaseUntil = new Date(Date.now() - 5_000);
      const leaseOld = "00000000-0000-4000-8000-000000000011";
      const leaseNew = "00000000-0000-4000-8000-000000000012";
      expect(
        await repository().claimWork({
          workId,
          leaseToken: leaseOld,
          leaseUntil: oldLeaseUntil,
        }),
      ).toBe(true);
      expect(
        await repository().claimWork({
          workId,
          leaseToken: leaseNew,
          leaseUntil: new Date(Date.now() + 30_000),
        }),
      ).toBe(true);
      await expect(
        repository().finishWork({ workId, leaseToken: leaseOld }),
      ).rejects.toThrow("lease was lost");

      const billing = {
        reserve: vi.fn(async () => ({
          status: "reserved" as const,
          reservationId: "reservation-1",
        })),
        lookup: vi.fn(async () => ({ status: "not_found" as const })),
        capture: vi.fn(async () => "captured" as const),
        release: vi.fn(async () => "released" as const),
      };
      const provider: GenerationProvider = {
        id: "test",
        capabilities: () => [],
        submit: vi.fn(async () => ({
          provider: "test",
          status: "failed" as const,
          outputUrls: [],
        })),
        get: vi.fn(async () => ({
          provider: "test",
          status: "unknown" as const,
          outputUrls: [],
        })),
        cancel: vi.fn(async () => ({
          provider: "test",
          status: "unknown" as const,
          outputUrls: [],
        })),
      };
      const materialize = vi.fn(async () => ({ output: "must-not-exist" }));
      await sql.unsafe(
        `UPDATE creative_outbox SET status='pending',lease_token=NULL,lease_until=NULL,next_attempt_at=now()-interval '1 second' WHERE id=$1`,
        [workId],
      );
      await sql.unsafe(
        `UPDATE creative_jobs SET lease_token=NULL,lease_until=now()-interval '1 second' WHERE id=$1`,
        [jobId],
      );
      const batch = await makeRunner({
        sql,
        provider,
        billing,
        materialize,
        lease: "00000000-0000-4000-8000-000000000013",
      }).runBatch();
      expect(batch.claimed).toBe(1);
      let job = await repository().getJob(jobId);
      expect(job).toMatchObject({
        executionState: "failed_definitive",
        settlementState: "release_pending",
      });
      const {
        rows: [releaseWork],
      } = await db.query<{ kind: string; status: string }>(
        `SELECT kind,status FROM creative_outbox WHERE job_id=$1 AND kind='release'`,
        [jobId],
      );
      expect(releaseWork).toEqual({ kind: "release", status: "pending" });
      await expireJobLease(sql, jobId);
      await makeRunner({
        sql,
        provider,
        billing,
        materialize,
        lease: "00000000-0000-4000-8000-000000000014",
      }).runBatch();
      job = await repository().getJob(jobId);
      expect(job).toMatchObject({
        executionState: "failed_definitive",
        settlementState: "released",
      });
      expect(billing.release).toHaveBeenCalledWith({
        workspaceId,
        reservationId: "reservation-1",
        idempotencyKey: `creative:${jobId}:release`,
      });
      expect(materialize).not.toHaveBeenCalled();
    } finally {
      await db.close();
    }
  });

  it("records captured settlement but quarantines outputs when the initiating member was revoked", async () => {
    const { db, sql } = await createDb();
    try {
      const { jobId } = await seedJob(sql, {
        state: "queued",
        settlement: "reserved",
        withReservation: true,
      });
      const leaseToken = "00000000-0000-4000-8000-000000000021";
      const manifest = {
        jobId,
        objects: [
          {
            assetId: "00000000-0000-4000-8000-000000000031",
            reservationId: "output-reservation-1",
            sourceJobId: jobId,
            objectKey: `creative/private/${workspaceId}/outputs/${jobId}/0`,
            objectVersion: "version-1",
            mime: "image/png",
            byteSize: 1024,
            checksumSha256: "b".repeat(64),
            width: 100,
            height: 100,
            durationMs: null,
          },
        ],
      };
      await sql.unsafe(
        `UPDATE creative_jobs SET execution_state='output_verified',settlement_state='capture_pending',result_manifest=$2::jsonb,
            output_quota_key='creative:output:' || id,output_quota_bytes=10485760,output_quota_reservation_id='output-reservation-1',output_quota_state='committed',
            lease_token=$3,lease_until=now()+interval '1 minute'
          WHERE id=$1`,
        [jobId, JSON.stringify(manifest), leaseToken],
      );
      const revoked: CreativeSql = {
        ...sql,
        async withServiceWorkspace(
          _workspaceId: string,
          _actorId: string,
          _run: (tx: CreativeSqlTransaction) => Promise<unknown>,
        ) {
          throw new IdentityError(
            "FORBIDDEN",
            "Workspace membership was revoked.",
          );
        },
        async withExistingEffect<T>(
          _id: string,
          _lease: string,
          _effect: CreativeExistingEffect,
          run: (tx: CreativeSqlTransaction) => Promise<T>,
        ) {
          return sql.begin(run);
        },
      };
      const repository = createPostgresGenerationRepository(revoked);
      await repository.markCaptured({ jobId, leaseToken });
      const {
        rows: [job],
      } = await db.query<{ execution_state: string; settlement_state: string }>(
        `SELECT execution_state,settlement_state FROM creative_jobs WHERE id=$1`,
        [jobId],
      );
      const {
        rows: [mediaCount],
      } = await db.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM creative_media WHERE source_job_id=$1`,
        [jobId],
      );
      expect(job).toEqual({
        execution_state: "output_verified",
        settlement_state: "captured",
      });
      expect(mediaCount.count).toBe(0);
    } finally {
      await db.close();
    }
  });
});
