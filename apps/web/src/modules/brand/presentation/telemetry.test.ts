import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { identityMemberships } from "@/lib/db/schema";
import type { ServiceCapability } from "@/lib/jobs/service";
import {
  type BrandRefreshRunnerAuth,
  DurableBrandRefreshRunner,
} from "../infrastructure/brand-refresh-runner";
import type { BrandDatabase } from "../infrastructure/drizzle-brand-repository";
import { BrandRefreshJobs } from "../infrastructure/refresh-jobs";
import type { WebsiteExtraction } from "../infrastructure/safe-website-extractor";
import {
  brandCommandReceipts,
  brandProfiles,
  brandRefreshJobs,
} from "../infrastructure/schema";
import {
  brandEventSchema,
  createBrandEmitter,
  reportBrandMutation,
} from "./telemetry";

afterEach(() => vi.restoreAllMocks());
const committed = {
  event: "save_committed",
  operation: "profile.updated",
  requestId: randomUUID(),
  eventId: "a".repeat(64),
  revision: 1,
} as const;

describe("Brand operational outcomes", () => {
  it("rejects extra fields, nested secrets, raw identifiers and unknown operation names", () => {
    const sink = vi.fn();
    const emit = createBrandEmitter(sink);
    for (const unsafe of [
      { error: { cause: { token: "token", url: "https://secret.example/" } } },
      { requestId: "https://secret.example/" },
      { operation: "profile.updated.secret" },
      { eventId: randomUUID() },
      { revision: -1 },
      { correctionCount: { secret: "token" } },
    ]) {
      const candidate = { ...committed, ...unsafe };
      expect(brandEventSchema.safeParse(candidate).success).toBe(false);
      emit(candidate as typeof committed);
    }
    expect(sink).not.toHaveBeenCalled();
  });
  it("drops duplicate command events for 24 hours independent of request IDs", () => {
    let now = 0;
    const sink = vi.fn();
    const emit = createBrandEmitter(sink, () => now);
    emit(committed);
    now = 86_399_999;
    emit({ ...committed, requestId: randomUUID() });
    expect(sink).toHaveBeenCalledOnce();
    now++;
    emit(committed);
    expect(sink).toHaveBeenCalledTimes(2);
  });
  it("isolates thrown and rejected sinks without sending their errors to fallback logs", async () => {
    const error = vi.spyOn(console, "error");
    const sink = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("secret");
      })
      .mockRejectedValueOnce(new Error("secret"));
    const emit = createBrandEmitter(sink);
    emit(committed);
    emit({ event: "refresh_queue_unavailable" });
    await Promise.resolve();
    expect(sink).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
  });
  it("correlates only matching command scopes, and keeps association failures separate", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const key = randomUUID();
    const request = new Request("https://brand.test/api/brand/private/media", {
      method: "POST",
      headers: { "idempotency-key": key },
    });
    const receipt = {
      actorId: randomUUID(),
      workspaceId: randomUUID(),
      value: {
        replayed: false,
        revision: 2,
        result: { secret: "raw private data" },
      },
    };
    reportBrandMutation(
      "media.updated",
      request,
      new Response(null, { status: 503 }),
      1,
    );
    for (const mutation of [
      receipt,
      receipt,
      { ...receipt, actorId: randomUUID() },
      { ...receipt, workspaceId: randomUUID() },
    ]) {
      reportBrandMutation(
        "media.updated",
        request,
        new Response(),
        1,
        mutation,
      );
    }
    const logs = info.mock.calls.map(([s]) => JSON.parse(s));
    expect(logs[0]).toMatchObject({
      event: "request",
      status: 503,
      outcome: "unavailable",
    });
    expect(logs.filter((row) => row.event === "request")).toHaveLength(5);
    const logical = logs.filter((row) => row.event === "media_associated");
    expect(logical).toHaveLength(3);
    expect(new Set(logical.map((row) => row.eventId)).size).toBe(3);
    for (const secret of [key, receipt.actorId, receipt.workspaceId, "private"])
      expect(JSON.stringify(logs)).not.toContain(secret);
  });
});

const queueWorkspaceId = "00000000-0000-4000-8000-000000000501";
const queueActorId = "00000000-0000-4000-8000-000000000502";
const removedActorId = "00000000-0000-4000-8000-000000000503";
const queueWebsite = "https://sink-raw-content.example.test/private-path";

const queueDependencies = [
  "0000_create_users.sql",
  "0001_sudden_salo.sql",
  "0002_identity_foundation.sql",
].map((name) =>
  fileURLToPath(new URL(`../../../../drizzle/${name}`, import.meta.url)),
);
const queueBrandMigration = fileURLToPath(
  new URL("../../../../drizzle/0003_brand.sql", import.meta.url),
);

const queueExtraction: WebsiteExtraction = {
  adapterVersion: "public-metadata-v1",
  sourceUrl: queueWebsite,
  retrievedAt: "2026-01-01T00:00:00.000Z",
  suggestions: [
    {
      id: "00000000-0000-4000-8000-000000000504",
      field: "name",
      value: "raw extracted title",
      sourceUrl: queueWebsite,
      retrievedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
};

async function setupQueue() {
  const database = new PGlite();
  for (const path of queueDependencies)
    await database.exec(await readFile(path, "utf8"));
  await database.query(
    "INSERT INTO users (id,email) VALUES ($1,'queue-a@example.test'),($2,'queue-b@example.test')",
    [queueActorId, removedActorId],
  );
  await database.exec("BEGIN");
  await database.query(
    "INSERT INTO identity_workspaces (id,name,owner_user_id) VALUES ($1,'Queue telemetry',$2)",
    [queueWorkspaceId, queueActorId],
  );
  await database.query(
    "INSERT INTO identity_memberships (id,workspace_id,user_id) VALUES ($1,$2,$3),($4,$2,$5)",
    [
      "00000000-0000-4000-8000-000000000505",
      queueWorkspaceId,
      queueActorId,
      "00000000-0000-4000-8000-000000000506",
      removedActorId,
    ],
  );
  await database.exec("COMMIT");
  await database.exec(await readFile(queueBrandMigration, "utf8"));
  await database.query(
    "INSERT INTO brand_profiles (workspace_id, website) VALUES ($1,$2::jsonb)",
    [queueWorkspaceId, JSON.stringify({ value: queueWebsite })],
  );
  const db = drizzle(database, {
    schema: { brandCommandReceipts, brandProfiles, brandRefreshJobs },
  }) as unknown as BrandDatabase;
  return { database, db, jobs: new BrandRefreshJobs(db) };
}

/** The counters an operator reads from stored rows, written as the same
 * aggregate the queue sample uses so an emitted event is compared with storage
 * rather than with the function that produced it. */
async function persistedQueue(database: PGlite) {
  const { rows } = await database.query<{
    active: number;
    runnable: number;
    delayed: number;
    oldest_runnable_ms: number | bigint;
  }>(`
    SELECT
      count(*)::int AS active,
      count(*) FILTER (WHERE active_member.user_id IS NOT NULL AND (
        (jobs.status = 'queued' AND jobs.attempt_count < 2)
        OR (jobs.status = 'running'
          AND jobs.lease_expires_at < statement_timestamp())
      ))::int AS runnable,
      count(*) FILTER (WHERE active_member.user_id IS NOT NULL AND (
        (jobs.status = 'queued' AND jobs.attempt_count < 2)
        OR (jobs.status = 'running'
          AND jobs.lease_expires_at < statement_timestamp())
      ) AND jobs.created_at < statement_timestamp() - interval '5 minutes')
        ::int AS delayed,
      greatest(0, floor(extract(epoch FROM (
        statement_timestamp() - min(jobs.created_at)
          FILTER (WHERE active_member.user_id IS NOT NULL AND (
            (jobs.status = 'queued' AND jobs.attempt_count < 2)
            OR (jobs.status = 'running'
              AND jobs.lease_expires_at < statement_timestamp())
          ))
      )) * 1000))::bigint AS oldest_runnable_ms
    FROM brand_refresh_jobs jobs
    LEFT JOIN identity_memberships active_member
      ON active_member.workspace_id = jobs.workspace_id
      AND active_member.user_id = jobs.initiated_by
    WHERE jobs.status IN ('queued','running')
  `);
  const [row] = rows;
  if (!row) throw new Error("The queue aggregate returned no row.");
  return {
    active: Number(row.active),
    runnable: Number(row.runnable),
    delayed: Number(row.delayed),
    oldestRunnableMs: Number(row.oldest_runnable_ms),
  };
}

async function brandProfileId(database: PGlite) {
  const { rows } = await database.query<{ id: string }>(
    "SELECT id FROM brand_profiles WHERE workspace_id = $1",
    [queueWorkspaceId],
  );
  const [profile] = rows;
  if (!profile) throw new Error("The Brand profile is missing.");
  return profile.id;
}

type QueueCounters = {
  active: number;
  runnable: number;
  delayed: number;
  oldestRunnableMs: number;
};

function expectCountersMatchPersistedRows(
  metrics: QueueCounters,
  persisted: QueueCounters,
) {
  expect({
    active: metrics.active,
    runnable: metrics.runnable,
    delayed: metrics.delayed,
  }).toEqual({
    active: persisted.active,
    runnable: persisted.runnable,
    delayed: persisted.delayed,
  });
  // Each aggregate reads its own statement clock, so the age may drift by the
  // interval between the sample and the operator query.
  expect(
    Math.abs(metrics.oldestRunnableMs - persisted.oldestRunnableMs),
  ).toBeLessThan(2_000);
}

function refreshRunner(
  db: BrandDatabase,
  jobs: BrandRefreshJobs,
  extract: (website: string) => Promise<WebsiteExtraction>,
) {
  const auth: BrandRefreshRunnerAuth = {
    requireCapability: () =>
      ({ purpose: "brand.jobs.run" }) as ServiceCapability,
    withWorkspaceMutation: (_capability, scoped, _required, run) =>
      db.transaction(async (transaction) => {
        const [membership] = await transaction
          .select({ userId: identityMemberships.userId })
          .from(identityMemberships)
          .where(
            and(
              eq(identityMemberships.workspaceId, scoped.workspaceId),
              eq(identityMemberships.userId, scoped.initiatorUserId),
            ),
          )
          .for("update")
          .limit(1);
        if (!membership)
          throw new Error("Workspace membership is unavailable.");
        return run(transaction as unknown as AppTx);
      }),
  };
  return new DurableBrandRefreshRunner(
    jobs,
    extract,
    () => Date.now(),
    auth,
    async () => undefined,
  );
}

describe("Brand refresh telemetry against persisted queue state", () => {
  it("reports counters and age for one committed enqueue and one sanitized completion", async () => {
    const { database, db, jobs } = await setupQueue();
    try {
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const key = randomUUID();
      const requestId = randomUUID();
      const enqueued = await db.transaction((transaction) =>
        jobs.enqueue({
          workspaceId: queueWorkspaceId,
          actorId: queueActorId,
          expectedRevision: 0,
          idempotencyKey: key,
          transaction,
        }),
      );
      expect(enqueued).toMatchObject({
        replayed: false,
        decision: { admitted: true },
      });

      const metrics = await jobs.queueMetrics();
      const persisted = await persistedQueue(database);
      expectCountersMatchPersistedRows(metrics, persisted);
      expect(metrics.active).toBe(1);
      expect(metrics.runnable).toBe(1);
      expect(metrics.delayed).toBe(0);
      expect(metrics.oldestRunnableMs).toBeLessThan(2_000);

      const samples = vi.fn();
      createBrandEmitter(samples)({ event: "refresh_queue", ...metrics });
      const sampled = samples.mock.calls.map(([event]) => event);
      expect(sampled).toEqual([{ event: "refresh_queue", ...metrics }]);

      const request = new Request(
        `https://brand.test/api/brand/${queueWorkspaceId}/refresh`,
        { method: "POST", headers: { "idempotency-key": key } },
      );
      const response = new Response(null, {
        status: 202,
        headers: { "x-request-id": requestId },
      });
      reportBrandMutation("refresh.queued", request, response, 7, {
        workspaceId: queueWorkspaceId,
        actorId: queueActorId,
        value: enqueued,
      });

      const logs = info.mock.calls.map(([line]) => JSON.parse(line));
      const brandEvents = logs.map(({ domain, ...event }) => {
        expect(domain).toBe("brand");
        return event;
      });
      expect(brandEvents).toMatchObject([
        {
          event: "request",
          operation: "refresh.queued",
          outcome: "committed",
          status: 202,
          durationMs: 7,
          requestId,
        },
        {
          event: "save_committed",
          operation: "refresh.queued",
          requestId,
        },
      ]);
      const posted = logs.filter(({ event }) => event === "save_committed");
      expect(posted).toHaveLength(1);
      expect(posted[0].eventId).toMatch(/^[a-f0-9]{64}$/u);

      const serialized = JSON.stringify(logs);
      for (const raw of [
        queueWebsite,
        key,
        queueWorkspaceId,
        queueActorId,
        String(enqueued.jobId),
      ])
        expect(serialized).not.toContain(raw);

      const jobRows = await database.query(
        "SELECT status, website_snapshot FROM brand_refresh_jobs",
      );
      expect(jobRows.rows).toEqual([
        { status: "queued", website_snapshot: queueWebsite },
      ]);
      const receiptRows = await database.query(
        "SELECT operation FROM brand_command_receipts",
      );
      expect(receiptRows.rows).toEqual([{ operation: "refresh.create" }]);
    } finally {
      await database.close();
    }
  });

  it("keeps counters, rows and the completion event absent when the enqueue rolls back", async () => {
    const { database, db, jobs } = await setupQueue();
    try {
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const key = randomUUID();
      const requestId = randomUUID();
      await expect(
        db.transaction(async (transaction) => {
          const enqueued = await jobs.enqueue({
            workspaceId: queueWorkspaceId,
            actorId: queueActorId,
            expectedRevision: 0,
            idempotencyKey: key,
            transaction,
          });
          expect(enqueued.decision).toEqual({ admitted: true });
          throw new Error("Brand audit append failed.");
        }),
      ).rejects.toThrow("Brand audit append failed.");

      const persisted = await persistedQueue(database);
      expect(persisted).toEqual({
        active: 0,
        runnable: 0,
        delayed: 0,
        oldestRunnableMs: 0,
      });
      expect(await jobs.queueMetrics()).toEqual(persisted);
      const jobRows = await database.query("SELECT id FROM brand_refresh_jobs");
      expect(jobRows.rows).toHaveLength(0);
      const receiptRows = await database.query(
        "SELECT id FROM brand_command_receipts",
      );
      expect(receiptRows.rows).toHaveLength(0);

      // The route buffers the completion until the outer transaction resolves,
      // so a rollback reports an unavailable request and no logical event.
      const request = new Request(
        `https://brand.test/api/brand/${queueWorkspaceId}/refresh`,
        { method: "POST", headers: { "idempotency-key": key } },
      );
      const response = new Response(null, {
        status: 503,
        headers: { "x-request-id": requestId },
      });
      reportBrandMutation("refresh.queued", request, response, 4);

      const logs = info.mock.calls.map(([line]) => JSON.parse(line));
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        event: "request",
        operation: "refresh.queued",
        outcome: "unavailable",
        status: 503,
        requestId,
      });
      expect(logs.some(({ event }) => event === "save_committed")).toBe(false);
    } finally {
      await database.close();
    }
  });

  it("reports a repeated completion once and keeps the persisted row authoritative", async () => {
    const { database, db, jobs } = await setupQueue();
    try {
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const key = randomUUID();
      const requestId = randomUUID();
      await db.transaction((transaction) =>
        jobs.enqueue({
          workspaceId: queueWorkspaceId,
          actorId: queueActorId,
          expectedRevision: 0,
          idempotencyKey: key,
          transaction,
        }),
      );
      const [candidate] = await jobs.candidates(1);
      if (!candidate)
        throw new Error("The committed enqueue is not a candidate.");
      const completion = await db.transaction(async (transaction) => {
        const claim = await jobs.claimInTransaction(transaction, candidate);
        if (!claim.job)
          throw new Error("The committed job could not be claimed.");
        const claimed = claim.job;
        return {
          first: await jobs.completeInTransaction(
            transaction,
            claimed,
            queueExtraction,
          ),
          duplicate: await jobs.completeInTransaction(
            transaction,
            claimed,
            queueExtraction,
          ),
        };
      });
      expect(completion).toEqual({ first: true, duplicate: false });

      const { rows } = await database.query<{ job_revision: number }>(
        "SELECT status, job_revision FROM brand_refresh_jobs WHERE id = $1",
        [candidate.id],
      );
      const completed = rows[0];
      if (!completed) throw new Error("The completed job is missing.");
      expect(completed).toMatchObject({ status: "succeeded" });

      const metrics = await jobs.queueMetrics();
      const persisted = await persistedQueue(database);
      expectCountersMatchPersistedRows(metrics, persisted);
      expect(metrics).toEqual({
        active: 0,
        runnable: 0,
        delayed: 0,
        oldestRunnableMs: 0,
      });

      const appliedRevision = completed.job_revision + 1;
      const apply = (transaction: object) =>
        jobs.markApplied(transaction, {
          workspaceId: queueWorkspaceId,
          jobId: candidate.id,
          jobRevision: completed.job_revision,
        });
      await db.transaction(apply);
      await expect(db.transaction(apply)).rejects.toMatchObject({
        code: "conflict",
        status: 409,
      });

      const request = new Request(
        `https://brand.test/api/brand/${queueWorkspaceId}/refresh/${candidate.id}`,
        { method: "POST", headers: { "idempotency-key": key } },
      );
      const response = new Response(null, {
        status: 200,
        headers: { "x-request-id": requestId },
      });
      const committedApply = {
        workspaceId: queueWorkspaceId,
        actorId: queueActorId,
        value: {
          replayed: false,
          revision: completed.job_revision,
          committedRevision: appliedRevision,
          result: { selectedSuggestionIds: ["one", "two"] },
        },
      };
      reportBrandMutation(
        "refresh.applied",
        request,
        response,
        3,
        committedApply,
      );
      reportBrandMutation(
        "refresh.applied",
        request,
        response,
        3,
        committedApply,
      );

      const logs = info.mock.calls.map(([line]) => JSON.parse(line));
      expect(logs.filter(({ event }) => event === "request")).toHaveLength(2);
      const suggestionsApplied = logs.filter(
        ({ event }) => event === "suggestions_applied",
      );
      expect(suggestionsApplied).toHaveLength(1);
      expect(suggestionsApplied[0]).toMatchObject({
        acceptedSuggestionCount: 2,
        revision: appliedRevision,
      });
      expect(JSON.stringify(logs)).not.toContain(key);

      const finished = await database.query(
        "SELECT status, job_revision FROM brand_refresh_jobs WHERE id = $1",
        [candidate.id],
      );
      expect(finished.rows).toEqual([
        { status: "applied", job_revision: appliedRevision },
      ]);
    } finally {
      await database.close();
    }
  });

  it("counts an expired lease against the persisted row and clears it after one sweep", async () => {
    const { database, db, jobs } = await setupQueue();
    try {
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const profileId = await brandProfileId(database);
      await database.query(
        `INSERT INTO brand_refresh_jobs
          (workspace_id, profile_id, initiated_by, website_snapshot,
           base_knowledge_revision, status, job_revision, attempt_count,
           claim_token, lease_expires_at, created_at, updated_at)
         VALUES ($1,$2,$3,$4,0,'running',3,2,$5,
                 now() - interval '1 minute',
                 now() - interval '10 minutes', now())`,
        [queueWorkspaceId, profileId, queueActorId, queueWebsite, randomUUID()],
      );

      const before = await jobs.queueMetrics();
      const persistedBefore = await persistedQueue(database);
      expectCountersMatchPersistedRows(before, persistedBefore);
      expect(persistedBefore).toMatchObject({
        active: 1,
        runnable: 1,
        delayed: 1,
      });
      expect(before.oldestRunnableMs).toBeGreaterThanOrEqual(600_000);

      const runner = refreshRunner(db, jobs, async () => queueExtraction);
      await expect(
        runner.run(new Request("https://internal.test"), 1),
      ).resolves.toEqual({
        claimed: 0,
        succeeded: 0,
        failed: 1,
        fenced: 0,
      });

      const terminalRows = await database.query(
        "SELECT status, error_code, attempt_count FROM brand_refresh_jobs",
      );
      expect(terminalRows.rows).toEqual([
        { status: "failed", error_code: "LEASE_EXPIRED", attempt_count: 2 },
      ]);

      const after = await jobs.queueMetrics();
      const persistedAfter = await persistedQueue(database);
      expectCountersMatchPersistedRows(after, persistedAfter);
      expect(persistedAfter).toEqual({
        active: 0,
        runnable: 0,
        delayed: 0,
        oldestRunnableMs: 0,
      });

      const logs = info.mock.calls.map(([line]) => JSON.parse(line));
      const sweeps = logs
        .filter(({ event }) => event === "refresh_sweep")
        .map(({ domain, ...sweep }) => {
          expect(domain).toBe("brand");
          return sweep;
        });
      expect(sweeps).toEqual([
        {
          event: "refresh_sweep",
          outcome: "completed",
          claimed: 0,
          succeeded: 0,
          failed: 1,
          fenced: 0,
        },
      ]);
      const samples = logs.filter(({ event }) =>
        event.startsWith("refresh_queue"),
      );
      expect(samples).toHaveLength(1);
      expect(JSON.stringify(logs)).not.toContain(queueWebsite);
    } finally {
      await database.close();
    }
  });

  it("samples the persisted queue through the runner without exposing a row", async () => {
    const { database, db, jobs } = await setupQueue();
    try {
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const profileId = await brandProfileId(database);
      await database.query(
        `INSERT INTO brand_refresh_jobs
          (workspace_id, profile_id, initiated_by, website_snapshot,
           base_knowledge_revision, status, job_revision, created_at,
           updated_at)
         VALUES ($1,$2,$3,$4,0,'queued',1,
                 now() - interval '1 minute', now())`,
        [queueWorkspaceId, profileId, removedActorId, queueWebsite],
      );
      await database.query(
        "DELETE FROM identity_memberships WHERE workspace_id = $1 AND user_id = $2",
        [queueWorkspaceId, removedActorId],
      );

      const runner = refreshRunner(db, jobs, async () => queueExtraction);
      await expect(
        runner.run(new Request("https://internal.test"), 1),
      ).resolves.toEqual({
        claimed: 0,
        succeeded: 0,
        failed: 0,
        fenced: 0,
      });

      const metrics = await jobs.queueMetrics();
      const persisted = await persistedQueue(database);
      expectCountersMatchPersistedRows(metrics, persisted);
      expect(metrics).toEqual({
        active: 1,
        runnable: 0,
        delayed: 0,
        oldestRunnableMs: 0,
      });

      const logs = info.mock.calls.map(([line]) => JSON.parse(line));
      const samples = logs.filter(({ event }) => event === "refresh_queue");
      expect(samples).toEqual([
        { domain: "brand", event: "refresh_queue", ...persisted },
      ]);
      const serialized = JSON.stringify(logs);
      for (const raw of [queueWebsite, removedActorId, queueWorkspaceId])
        expect(serialized).not.toContain(raw);
    } finally {
      await database.close();
    }
  });

  it("keeps the committed job and the sweep result when the sink throws", async () => {
    const { database, db, jobs } = await setupQueue();
    const errorSpy = vi.spyOn(console, "error");
    try {
      const throwSink = () => {
        throw new Error("sink unavailable");
      };
      const info = vi.spyOn(console, "info").mockImplementation(throwSink);
      const enqueued = await db.transaction((transaction) =>
        jobs.enqueue({
          workspaceId: queueWorkspaceId,
          actorId: queueActorId,
          expectedRevision: 0,
          idempotencyKey: randomUUID(),
          transaction,
        }),
      );
      expect(enqueued).toMatchObject({
        replayed: false,
        decision: { admitted: true },
      });

      const runner = refreshRunner(db, jobs, async () => queueExtraction);
      await expect(
        runner.run(new Request("https://internal.test"), 1),
      ).resolves.toEqual({
        claimed: 1,
        succeeded: 1,
        failed: 0,
        fenced: 0,
      });

      expect(info).toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
      const jobRows = await database.query<{ status: string }>(
        "SELECT status FROM brand_refresh_jobs",
      );
      const suggestionRows = await database.query<{ count: number }>(
        "SELECT jsonb_array_length(suggestions) AS count FROM brand_refresh_jobs",
      );
      expect(jobRows.rows).toEqual([{ status: "succeeded" }]);
      expect(suggestionRows.rows).toEqual([{ count: 1 }]);
    } finally {
      await database.close();
    }
  });
});
