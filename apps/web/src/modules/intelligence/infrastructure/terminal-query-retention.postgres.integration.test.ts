import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";
import {
  configureDefaultDeliveryWorkflow,
  executor,
} from "./planning-default-delivery.test-fixture";
import {
  clearQueriesInTransaction,
  legacyQueryFixture,
  pilotQueryFixture,
  retainedQueryProof,
} from "./terminal-query-retention.test-fixture";

const bound = vi.hoisted(() => ({ db: undefined as AppDb | undefined }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getDb() {
    if (!bound.db) throw Error("missing owned terminal-query database");
    return bound.db;
  },
}));
const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw Error("explicit terminal-query native database URL required");
const native = url ? describe : describe.skip;
native("terminal research query retention", () => {
  let h: ResearchFixture;
  let providerCalls = 0;
  beforeEach(async () => {
    if (!url) throw Error("explicit URL");
    h = await openResearchFixture(url);
    bound.db = h.db;
    await configureDefaultDeliveryWorkflow();
    providerCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        providerCalls++;
        throw Error("Unexpected default provider HTTP during query cleanup");
      }),
    );
  }, 120000);
  afterEach(async () => {
    bound.db = undefined;
    if (h) await h.close();
    vi.unstubAllGlobals();
  }, 30000);
  async function worker(
    options: { expectedStatus?: number; maxRuntimeMs?: number } = {},
  ) {
    const { POST } = await import(
      "@/app/api/intelligence/internal/worker/route"
    );
    const response = await POST(
      new Request("http://127.0.0.1:1/api/intelligence/internal/worker", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
        },
        body: JSON.stringify({
          maxJobs: 1,
          maxOutbox: 0,
          maxRuntimeMs: options.maxRuntimeMs ?? 30000,
        }),
      }),
    );
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(
      options.expectedStatus ?? 200,
    );
    return body.data;
  }
  it("actual default worker irreversibly clears an actual captured Pilot query older than terminal plus24h", async () => {
    const f = await pilotQueryFixture(h);
    expect(f.calls()).toBe(1);
    await h.client`UPDATE intelligence_research_jobs SET finished_at=CURRENT_TIMESTAMP-interval '24 hours 1 second' WHERE workspace_id=${f.workspaceId} AND id=${f.jobId}`;
    const [before] =
      await h.client`SELECT state,input_refs FROM intelligence_research_jobs WHERE workspace_id=${f.workspaceId} AND id=${f.jobId}`;
    expect(before).toEqual({
      state: "succeeded",
      input_refs: [{ query: f.query }],
    });
    await worker();
    const [after] =
      await h.client`SELECT input_refs FROM intelligence_research_jobs WHERE workspace_id=${f.workspaceId} AND id=${f.jobId}`;
    expect(after.input_refs).toEqual([]);
    expect(f.calls()).toBe(1);
    expect(providerCalls).toBe(0);
  }, 60000);
  async function age(
    f: { workspaceId: string; jobId: string },
    interval = "25 hours",
  ) {
    await h.client`UPDATE intelligence_research_jobs SET finished_at=CURRENT_TIMESTAMP-${interval}::interval WHERE workspace_id=${f.workspaceId} AND id=${f.jobId}`;
  }
  async function job(f: { workspaceId: string; jobId: string }) {
    return (
      await h.client`SELECT to_jsonb(j) AS row FROM intelligence_research_jobs j WHERE workspace_id=${f.workspaceId} AND id=${f.jobId}`
    )[0].row;
  }
  it("legacy actual expiry/cancellation terminal producers remove only query records and retain ordered source references", async () => {
    const failed = await legacyQueryFixture(h),
      cancelled = await legacyQueryFixture(h, "cancelled");
    await age(failed);
    await age(cancelled);
    const before = await retainedQueryProof(h),
      oldFailed = await job(failed),
      oldCancelled = await job(cancelled);
    expect(await worker()).toMatchObject({
      terminalQueriesCleared: 2,
      terminalQueriesPending: 0,
    });
    expect(await job(failed)).toEqual({
      ...oldFailed,
      input_refs: failed.references,
    });
    expect(await job(cancelled)).toEqual({
      ...oldCancelled,
      input_refs: cancelled.references,
    });
    expect((await job(failed)).billing_state).toBe("unknown");
    expect(await retainedQueryProof(h)).toEqual(before);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("exact PostgreSQL transaction cutoff excludes before24h and active unknown/queued while including equality and older", async () => {
    const before = await pilotQueryFixture(h),
      edge = await pilotQueryFixture(h),
      older = await pilotQueryFixture(h),
      unknown = await pilotQueryFixture(h, "unknown"),
      queued = await pilotQueryFixture(h, "queued");
    const proof = await retainedQueryProof(h);
    await h.db.transaction(async (tx) => {
      await tx.execute(
        sql`UPDATE intelligence_research_jobs SET finished_at=CURRENT_TIMESTAMP-interval '24 hours'+interval '1 microsecond' WHERE id=${before.jobId}::uuid`,
      );
      await tx.execute(
        sql`UPDATE intelligence_research_jobs SET finished_at=CURRENT_TIMESTAMP-interval '24 hours' WHERE id=${edge.jobId}::uuid`,
      );
      await tx.execute(
        sql`UPDATE intelligence_research_jobs SET finished_at=CURRENT_TIMESTAMP-interval '24 hours'-interval '1 microsecond' WHERE id=${older.jobId}::uuid`,
      );
      expect(await h.repo.expiredTerminalQueryCount(executor(tx))).toBe(2);
      expect(await clearQueriesInTransaction(h, tx)).toBe(2);
      expect(await h.repo.expiredTerminalQueryCount(executor(tx))).toBe(0);
    });
    expect((await job(before)).input_refs).toEqual([{ query: before.query }]);
    expect((await job(edge)).input_refs).toEqual([]);
    expect((await job(older)).input_refs).toEqual([]);
    expect((await job(unknown)).input_refs).toEqual([{ query: unknown.query }]);
    expect((await job(queued)).input_refs).toEqual([{ query: queued.query }]);
    expect((await job(unknown)).state).toBe("running");
    expect((await job(queued)).state).toBe("queued");
    expect(await retainedQueryProof(h)).toEqual(proof);
    expect(unknown.calls()).toBe(1);
    expect(queued.calls()).toBe(0);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("actual single-workspace maintenance cap is ten and original accepted replay cannot resurrect cleared Pilot input", async () => {
    const owner = await h.ownerFixture(),
      jobs = [];
    for (let n = 0; n < 11; n++) {
      const f = await pilotQueryFixture(h, "terminal", owner);
      await age(f);
      jobs.push(f);
    }
    const before = await retainedQueryProof(h);
    expect(await worker()).toMatchObject({
      terminalQueriesCleared: 10,
      terminalQueriesPending: 1,
      continuation: true,
    });
    expect(await worker()).toMatchObject({
      terminalQueriesCleared: 1,
      terminalQueriesPending: 0,
    });
    expect(await worker()).toMatchObject({
      terminalQueriesCleared: 0,
      terminalQueriesPending: 0,
    });
    const first = jobs[0];
    expect((await first.accept()).id).toBe(first.jobId);
    expect((await job(first)).input_refs).toEqual([]);
    expect((await first.execution.execute(first.locator, h.cap)).state).toBe(
      "not-dispatched",
    );
    expect(first.calls()).toBe(1);
    await expect(
      h.client`UPDATE intelligence_research_jobs SET input_refs=${JSON.stringify([{ query: first.query }])}::jsonb WHERE workspace_id=${first.workspaceId} AND id=${first.jobId}`,
    ).rejects.toMatchObject({ code: "23514" });
    expect(await retainedQueryProof(h)).toEqual(before);
    const [audits] =
      await h.client`SELECT count(*)::int AS n FROM identity_audit_events WHERE workspace_id=${owner.workspaceId} AND action='intelligence.research.query_scrubbed'`;
    expect(audits.n).toBe(11);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("query cleanup uses purpose authority after owner departure and cannot clear a younger foreign workspace", async () => {
    const old = await pilotQueryFixture(h),
      other = await pilotQueryFixture(h);
    await age(old);
    const successor = await h.ownerFixture();
    await h.client.begin(async (tx) => {
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${old.workspaceId},${successor.actor.userId})`;
      await tx`UPDATE identity_workspaces SET owner_user_id=${successor.actor.userId} WHERE id=${old.workspaceId}`;
      await tx`DELETE FROM identity_memberships WHERE workspace_id=${old.workspaceId} AND user_id=${old.actor.userId}`;
    });
    const proof = await retainedQueryProof(h),
      unchanged = await job(other);
    const { POST } = await import(
      "@/app/api/intelligence/internal/worker/route"
    );
    const request = () =>
      new Request("http://127.0.0.1:1/api/intelligence/internal/worker", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${"x".repeat(64)}`,
        },
        body: JSON.stringify({ maxJobs: 1, maxOutbox: 0, maxRuntimeMs: 1000 }),
      });
    expect((await POST(request())).status).toBe(401);
    const bad = request();
    bad.headers.set(
      "Authorization",
      `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
    );
    vi.stubEnv("INTERNAL_JOB_SCOPES", "");
    expect((await POST(bad)).status).toBe(403);
    vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
    expect((await job(old)).input_refs).toEqual([{ query: old.query }]);
    expect(await worker()).toMatchObject({
      terminalQueriesCleared: 1,
      terminalQueriesPending: 0,
    });
    expect((await job(old)).input_refs).toEqual([]);
    expect(await job(other)).toEqual(unchanged);
    expect(await retainedQueryProof(h)).toEqual(proof);
    const [audit] =
      await h.client`SELECT actor_kind,actor_user_id,metadata FROM identity_audit_events WHERE workspace_id=${old.workspaceId} AND action='intelligence.research.query_scrubbed'`;
    expect(audit).toEqual({
      actor_kind: "system",
      actor_user_id: null,
      metadata: { outcome: "cleared" },
    });
    expect(providerCalls).toBe(0);
  }, 60000);
  it("second actual audit fault rolls back both original query clears and first audit then reconstructed default retries once", async () => {
    const first = await pilotQueryFixture(h),
      second = await pilotQueryFixture(h);
    await age(first, "25 hours 1 second");
    await age(second, "25 hours");
    const proof = await retainedQueryProof(h),
      beforeFirst = await job(first),
      beforeSecond = await job(second),
      name = `owned_query_${randomUUID().replaceAll("-", "")}`;
    await h.client.unsafe(
      `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE prior integer; BEGIN IF NEW.action='intelligence.research.query_scrubbed' AND NEW.target_id='${second.jobId}' THEN SELECT count(*) INTO prior FROM identity_audit_events WHERE target_id='${first.jobId}' AND action='intelligence.research.query_scrubbed'; RAISE EXCEPTION 'owned_second_query_audit_after_first_%',prior USING ERRCODE='P0001'; END IF; RETURN NEW; END $$`,
    );
    await h.client.unsafe(
      `CREATE TRIGGER ${name} BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION ${name}()`,
    );
    const transaction = h.db.transaction.bind(h.db),
      errors: unknown[] = [];
    h.db.transaction = ((...args: Parameters<AppDb["transaction"]>) =>
      transaction(...args).catch((error) => {
        let x: unknown = error;
        const seen = new Set();
        while (x && typeof x === "object" && !seen.has(x)) {
          seen.add(x);
          errors.push(x);
          x = "cause" in x ? x.cause : null;
        }
        throw error;
      })) as AppDb["transaction"];
    try {
      await worker({ expectedStatus: 500 });
      expect(errors).toContainEqual(
        expect.objectContaining({
          code: "P0001",
          message: "owned_second_query_audit_after_first_1",
        }),
      );
      expect(await job(first)).toEqual(beforeFirst);
      expect(await job(second)).toEqual(beforeSecond);
      const [audits] =
        await h.client`SELECT count(*)::int AS n FROM identity_audit_events WHERE action='intelligence.research.query_scrubbed'`;
      expect(audits.n).toBe(0);
    } finally {
      h.db.transaction = transaction;
      await h.client.unsafe(`DROP TRIGGER ${name} ON identity_audit_events`);
      await h.client.unsafe(`DROP FUNCTION ${name}()`);
    }
    vi.resetModules();
    expect(await worker()).toMatchObject({
      terminalQueriesCleared: 2,
      terminalQueriesPending: 0,
    });
    expect(await worker()).toMatchObject({
      terminalQueriesCleared: 0,
      terminalQueriesPending: 0,
    });
    expect(await retainedQueryProof(h)).toEqual(proof);
    const [audits] =
      await h.client`SELECT count(*)::int AS n FROM identity_audit_events WHERE action='intelligence.research.query_scrubbed'`;
    expect(audits.n).toBe(2);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("busy oldest real producer prefix is skipped so another workspace clears and pending remains honest", async () => {
    const oldest = await legacyQueryFixture(h),
      later = await pilotQueryFixture(h);
    await age(oldest, "25 hours 1 second");
    await age(later);
    let release = () => {},
      ready = () => {};
    const gate = new Promise<void>((r) => {
        release = r;
      }),
      locked = new Promise<void>((r) => {
        ready = r;
      });
    const holding = h.db.transaction(async (tx) => {
      const actual = await h.repo.lockResearchTerminalExecution(executor(tx), {
        workspaceId: oldest.workspaceId,
        jobId: oldest.jobId,
      });
      expect(actual?.id).toBe(oldest.jobId);
      ready();
      await gate;
    });
    const held = holding.then(
      () => ({ ok: true as const }),
      (error) => ({ ok: false as const, error }),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    let work: Promise<unknown> | undefined;
    let failure: unknown;
    try {
      await Promise.race([
        locked,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(Error("Owned producer prefix not reached")),
            2500,
          );
        }),
      ]);
      if (timer) clearTimeout(timer);
      work = worker();
      const result = await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(Error("Cleanup waited on unrelated locked producer")),
            2500,
          );
        }),
      ]);
      expect(result).toMatchObject({
        terminalQueriesCleared: 1,
        terminalQueriesPending: 1,
        continuation: true,
      });
      expect((await job(oldest)).input_refs).toContainEqual({
        query: oldest.query,
      });
      expect((await job(later)).input_refs).toEqual([]);
    } catch (error) {
      failure = error;
    } finally {
      if (timer) clearTimeout(timer);
      release();
      await work?.catch(() => {});
      const result = await held;
      if (!result.ok && !failure) failure = result.error;
    }
    if (failure) throw failure;
    expect(await worker()).toMatchObject({
      terminalQueriesCleared: 1,
      terminalQueriesPending: 0,
    });
    expect(providerCalls).toBe(0);
  }, 60000);
  it("deadline exhaustion retains the eligible original query without audit or dispatch until a later bounded pass", async () => {
    const f = await pilotQueryFixture(h);
    await age(f);
    const proof = await retainedQueryProof(h),
      before = await job(f),
      now = Date.now();
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValueOnce(now)
      .mockReturnValue(now + 100000);
    try {
      expect(await worker({ maxRuntimeMs: 100 })).toMatchObject({
        terminalQueriesCleared: 0,
        terminalQueriesPending: 1,
        continuation: true,
      });
    } finally {
      clock.mockRestore();
    }
    expect(await job(f)).toEqual(before);
    const [audits] =
      await h.client`SELECT count(*)::int AS n FROM identity_audit_events WHERE action='intelligence.research.query_scrubbed'`;
    expect(audits.n).toBe(0);
    expect(await worker()).toMatchObject({
      terminalQueriesCleared: 1,
      terminalQueriesPending: 0,
    });
    expect(await retainedQueryProof(h)).toEqual(proof);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("actual lost-response Pilot cancellation clears only aged terminal query while original unknown unit remains held", async () => {
    const f = await pilotQueryFixture(h, "unknown");
    expect(await f.execution.cancel(f.locator, h.cap)).toEqual({
      state: "unknown",
      jobId: f.jobId,
    });
    await age(f);
    const [original] =
      await h.client`SELECT j.state,j.billing_state,o.final_revision_id,l.held::text,l.committed::text,l.released::text FROM intelligence_research_jobs j JOIN intelligence_pilot_research_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id JOIN billing_pilot_reservation_lines l ON l.reservation_id=o.reservation_id WHERE j.workspace_id=${f.workspaceId} AND j.id=${f.jobId}`;
    expect(original).toEqual({
      state: "cancelled",
      billing_state: "unknown",
      final_revision_id: null,
      held: "1",
      committed: "0",
      released: "0",
    });
    const proof = await retainedQueryProof(h),
      before = await job(f);
    expect(await worker()).toMatchObject({
      terminalQueriesCleared: 1,
      terminalQueriesPending: 0,
      jobsClaimed: 0,
      jobsFinished: 0,
    });
    expect(await job(f)).toEqual({ ...before, input_refs: [] });
    expect(await retainedQueryProof(h)).toEqual(proof);
    expect(await worker()).toMatchObject({
      terminalQueriesCleared: 0,
      terminalQueriesPending: 0,
    });
    expect(await retainedQueryProof(h)).toEqual(proof);
    expect(f.calls()).toBe(1);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("actual CLI entry also clears an original terminal query with content-free system reporting", async () => {
    const f = await pilotQueryFixture(h, "cancelled");
    await age(f);
    expect((await job(f)).state).toBe("cancelled");
    const proof = await retainedQueryProof(h),
      argv = process.argv,
      exit = process.exitCode,
      writes: string[] = [];
    const stdout = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk: unknown) => {
        writes.push(String(chunk));
        return true;
      });
    try {
      process.argv = [
        "node",
        "intelligence/cli.ts",
        "--limit",
        "1",
        "--outbox-limit",
        "0",
        "--runtime-ms",
        "30000",
      ];
      await import("../cli");
    } finally {
      process.argv = argv;
      process.exitCode = exit;
      stdout.mockRestore();
    }
    const result = JSON.parse(writes.join("").trim());
    expect(result).toMatchObject({
      terminalQueriesCleared: 1,
      terminalQueriesPending: 0,
    });
    expect(JSON.stringify(result)).not.toContain(f.query);
    expect((await job(f)).input_refs).toEqual([]);
    expect(await retainedQueryProof(h)).toEqual(proof);
    expect(f.calls()).toBe(0);
    expect(providerCalls).toBe(0);
  }, 60000);
});
