import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import type { AppTxExecutor } from "./drizzle-repository";
import {
  createPilotCompetitorExecutionService,
  type PilotCompetitorExecutionOutcome,
} from "./pilot-competitor-execution";
import { admitPilotCompetitorResearch } from "./pilot-research-admission";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";

// Importing this suite never connects; the existing canonical fixture owns all
// native identity, admission, namespace isolation and cleanup requirements.
const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL_required");
const native = url ? describe : describe.skip;
const keyring = parseResearchKeyring(
  JSON.stringify({
    active: Buffer.alloc(32, 37).toString("base64url"),
    retained: [],
  }),
);
const revision = "c".repeat(64),
  ready = {
    metaReady: true,
    tavilyReady: false,
    analysisReady: false,
    workerReady: true,
    privacyReady: true,
    maxCompetitors: 10,
  };
const ad = (id: string) => ({
  id,
  ad_snapshot_url: `https://example.test/ad/${id}`,
  ad_creative_bodies: [`Usable native competitor observation ${id}`],
});
const response = (data: unknown[] = [], partial = false) =>
  new Response(
    JSON.stringify({
      data,
      ...(partial ? { paging: { next: "https://example.test/unused" } } : {}),
    }),
  );
function retryOf(outcome: PilotCompetitorExecutionOutcome) {
  if (outcome.state !== "unknown" || !outcome.retry)
    throw Error("private known result required");
  return outcome.retry;
}
function gate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
async function deadline<T>(promise: Promise<T>, ms = 5000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(Error("native competitor gate timeout")),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

native(
  "canonical per-child competitor execution and real Pilot verifier",
  () => {
    let h: ResearchFixture;
    beforeAll(async () => {
      if (!url) throw Error("explicit native URL required");
      h = await openResearchFixture(url);
    }, 120000);
    afterAll(async () => {
      if (h) await h.close();
    });
    async function accepted(count = 2) {
      const owner = await h.ownerFixture(),
        ids = Array.from({ length: count }, () => randomUUID()).sort();
      for (const [index, id] of ids.entries())
        await h.client`INSERT INTO intelligence_competitors(workspace_id,id,name,meta_page_id) VALUES(${owner.workspaceId},${id},'Execution competitor',${String(1000 + index)})`;
      const f = { ...owner, ids };
      return { ...f, jobId: await admit(f) };
    }
    async function admit(f: {
      owner: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>["owner"];
      ids: string[];
    }) {
      const result = await h.db.transaction((tx) =>
        admitPilotCompetitorResearch({
          tx,
          current: f.owner,
          keyring,
          ports: h.runtime,
          command: {
            type: "competitor_ads",
            competitorIds: [...f.ids].reverse(),
          },
          requestKey: randomUUID(),
          config: ready,
          configRevision: revision,
          apiVersion: "v23.0",
          countries: ["AU", "US"],
          repository: h.repo,
        }),
      );
      return result.id;
    }
    type Family = Awaited<ReturnType<typeof accepted>>;
    const locator = (f: Family) => ({
      workspaceId: f.workspaceId,
      jobId: f.jobId,
    });
    function transactionView(
      options: { lostAckAt?: number; rollbackAt?: number } = {},
    ) {
      let turns = 0;
      const errors: unknown[] = [];
      const db = Object.create(h.db) as AppDb;
      db.transaction = ((run: Parameters<AppDb["transaction"]>[0]) => {
        const turn = ++turns;
        return h.db
          .transaction(async (tx) => {
            const result = await run(tx);
            if (options.rollbackAt === turn)
              throw Error("controlled competitor rollback");
            return result;
          })
          .catch((error) => {
            errors.push(error);
            throw error;
          })
          .then((result) => {
            if (options.lostAckAt === turn)
              throw Error("controlled lost competitor acknowledgement");
            return result;
          });
      }) as AppDb["transaction"];
      return { db, errors };
    }
    function service(fetcher: typeof fetch, db = h.db) {
      const config = { ...ready };
      let calls = 0;
      const execution = createPilotCompetitorExecutionService({
        db,
        ports: h.runtime,
        repository: h.repo,
        readConfiguration: () => ({
          config,
          revision,
          keyring,
          meta: {
            accessToken: "synthetic-native-only-token",
            apiVersion: "v23.0",
            countries: ["AU", "US"],
            rightsConfirmed: true,
            timeoutMs: 1000,
            fetch: async (...args) => {
              calls++;
              return fetcher(...args);
            },
          },
        }),
        digestSecret: "native-competitor-content-dedup-secret",
      });
      return { execution, config, calls: () => calls };
    }
    async function facts(f: Family) {
      const [counts] = await h.client`SELECT
      (SELECT count(*)::int FROM intelligence_research_authorizations WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}) AS authorizations,
      (SELECT count(*)::int FROM intelligence_research_finalities WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}) AS finalities,
      (SELECT count(*)::int FROM intelligence_research_deliveries WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}) AS deliveries,
      (SELECT count(*)::int FROM intelligence_research_aggregates WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}) AS aggregates,
      (SELECT count(*)::int FROM intelligence_research_batches WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}) AS batches,
      (SELECT count(*)::int FROM billing_pilot_settlement_evidence WHERE workspace_id=${f.workspaceId} AND producer_operation_id=${f.jobId}) AS settlements`;
      const [line] =
        await h.client`SELECT l.requested::text,l.committed::text,l.held::text,l.released::text,l.evidence_revision FROM billing_pilot_reservation_lines l JOIN intelligence_pilot_research_operations o ON o.reservation_id=l.reservation_id WHERE o.workspace_id=${f.workspaceId} AND o.job_id=${f.jobId}`;
      const [job] =
        await h.client`SELECT state,billing_state FROM intelligence_research_jobs WHERE workspace_id=${f.workspaceId} AND id=${f.jobId}`;
      return { counts, line, job };
    }
    async function assertHeld(
      f: Family,
      finalities: number,
      deliveries: number,
    ) {
      const result = await facts(f);
      expect(result.counts).toMatchObject({
        finalities,
        deliveries,
        aggregates: 0,
        settlements: 0,
      });
      expect(result.line).toMatchObject({
        requested: "1",
        committed: "0",
        held: "1",
        released: "0",
      });
      await h.client`SELECT intelligence_research_assert_family(${f.workspaceId}::uuid,${f.jobId}::uuid)`;
      return result;
    }
    async function assertSettled(
      f: Family,
      decision: "capture" | "release",
      deliveries: number,
    ) {
      const result = await facts(f);
      expect(result.counts).toMatchObject({
        finalities: f.ids.length,
        deliveries,
        aggregates: 1,
        settlements: 1,
      });
      expect(result.line).toMatchObject({
        requested: "1",
        held: "0",
        committed: decision === "capture" ? "1" : "0",
        released: decision === "release" ? "1" : "0",
      });
      const [aggregate] =
        await h.client`SELECT revision_id,decision FROM intelligence_research_aggregates WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}`;
      expect(aggregate.decision).toBe(decision);
      expect(result.line.evidence_revision).toBe(aggregate.revision_id);
      await h.client`SELECT intelligence_research_assert_family(${f.workspaceId}::uuid,${f.jobId}::uuid)`;
      return result;
    }
    async function requestCancel(f: Family) {
      await h.db.transaction(async (tx) => {
        await requireWorkspaceInTransaction(
          tx,
          f.actor as Actor,
          f.workspaceId,
          "owner",
        );
        await tx.execute(
          sql`UPDATE intelligence_pilot_research_operations SET cancel_requested_at=coalesce(cancel_requested_at,clock_timestamp()) WHERE workspace_id=${f.workspaceId}::uuid AND job_id=${f.jobId}::uuid AND final_revision_id IS NULL`,
        );
      });
    }
    async function expireExecution(f: Family) {
      await h.client`UPDATE intelligence_research_jobs SET lease_until='2000-01-01' WHERE workspace_id=${f.workspaceId} AND id=${f.jobId}`;
    }

    async function radar(f: Family, page?: { jobId: string; page: number }) {
      return h.db.transaction(async (tx) => {
        await requireWorkspaceInTransaction(
          tx,
          f.actor as Actor,
          f.workspaceId,
          "member",
        );
        return h.repo.radarSnapshot(
          tx as unknown as AppTxExecutor,
          f.workspaceId,
          true,
          page,
        );
      });
    }
    it("reads the whole family when the last batch is empty and a later job is cancelled", async () => {
      const f = await accepted();
      let sent = 0;
      const s = service(async () =>
        response(sent++ === 0 ? [ad("from-first")] : []),
      );
      expect(await radar(f)).toMatchObject({
        status: "queued",
        resultJobId: null,
        openRefreshes: [
          { id: f.jobId, completedCount: 0, plannedCount: 2, unknownCount: 0 },
        ],
      });
      await s.execution.execute(locator(f), h.cap);
      expect(await radar(f)).toMatchObject({
        status: "running",
        resultJobId: null,
        observations: [],
        openRefreshes: [{ completedCount: 1, unknownCount: 0 }],
      });
      await s.execution.execute(locator(f), h.cap);
      const result = await radar(f);
      expect(result).toMatchObject({
        status: "observations",
        resultJobId: f.jobId,
        resultState: "succeeded",
        deliveredCount: 1,
        unavailableCount: 0,
        page: 1,
        pageCount: 1,
        observations: [
          {
            competitor_id: f.ids[0],
            excerpt: ad("from-first").ad_creative_bodies[0],
            captured_revision: 1,
            stale: false,
          },
        ],
        openRefreshes: [],
      });
      expect(result.lastSuccessfulAt).toBeTruthy();
      expect(result.observations[0]).not.toHaveProperty("source_metadata");
      const next = { ...f, jobId: await admit(f) };
      await requestCancel(next);
      expect(await radar(next)).toMatchObject({
        status: "cancellation_requested",
        resultJobId: f.jobId,
        newestRefresh: {
          id: next.jobId,
          unresolved: true,
          cancelRequested: true,
        },
      });
      await s.execution.cancel(locator(next), h.cap);
      expect(await radar(next)).toMatchObject({
        status: "cancelled_previous_results",
        resultJobId: f.jobId,
        lastSuccessfulAt: result.lastSuccessfulAt,
        newestRefresh: { id: next.jobId, unresolved: false },
        observations: result.observations,
        openRefreshes: [],
      });
    });
    it("separates changed, archived and expired citations from a true zero", async () => {
      const f = await accepted(2);
      let sent = 0;
      const s = service(async () =>
        response(
          sent++ === 0 ? [ad("prior"), ad("expired")] : [ad("changed")],
          true,
        ),
      );
      await s.execution.execute(locator(f), h.cap);
      await s.execution.execute(locator(f), h.cap);
      expect(await radar(f)).toMatchObject({
        status: "partial",
        resultState: "partial",
        deliveredCount: 3,
        unavailableCount: 0,
      });
      await h.client`UPDATE intelligence_evidence_revisions SET captured_at=now()-interval '366 days' WHERE workspace_id=${f.workspaceId} AND external_id='expired'`;
      await h.client`UPDATE intelligence_competitors SET version=version+1 WHERE workspace_id=${f.workspaceId} AND id=${f.ids[1]}`;
      expect(await radar(f)).toMatchObject({
        deliveredCount: 3,
        unavailableCount: 2,
        observations: [{ excerpt: ad("prior").ad_creative_bodies[0] }],
      });
      await h.client`UPDATE intelligence_competitors SET archived_at=now(),version=version+1 WHERE workspace_id=${f.workspaceId} AND id=${f.ids[0]}`;
      expect(await radar(f)).toMatchObject({
        status: "results_unavailable",
        deliveredCount: 3,
        unavailableCount: 3,
        observations: [],
      });
    });
    it("commits exact per-child authorization and current citation revisions before one final capture", async () => {
      const f = await accepted();
      const pages: string[] = [];
      const s = service(async (url) => {
        const page =
          new URL(String(url)).searchParams.get("search_page_ids") ?? "";
        pages.push(page);
        const [authorization] =
          await h.client`SELECT a.child_ordinal,a.request_digest,c.request_digest AS accepted_digest FROM intelligence_research_authorizations a JOIN intelligence_research_children c USING(workspace_id,job_id,child_ordinal) WHERE a.workspace_id=${f.workspaceId} AND a.job_id=${f.jobId} ORDER BY a.child_ordinal DESC LIMIT 1`;
        expect(authorization.request_digest).toBe(
          authorization.accepted_digest,
        );
        return response([ad(page)]);
      });
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "progress",
        childOrdinal: 0,
      });
      await assertHeld(f, 1, 1);
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "settled",
        decision: "capture",
      });
      const before = await assertSettled(f, "capture", 2);
      expect(pages).toEqual(["1000", "1001"]);
      expect(before.counts.batches).toBe(2);
      const batches =
        await h.client`SELECT child_ordinal,returned_count FROM intelligence_research_batches WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId} ORDER BY child_ordinal`;
      expect([...batches]).toEqual([
        { child_ordinal: 0, returned_count: 1 },
        { child_ordinal: 1, returned_count: 1 },
      ]);
      const deliveries =
        await h.client`SELECT d.child_ordinal,d.target_id,d.target_version,d.revision,e.current_revision,r.source_class FROM intelligence_research_deliveries d JOIN intelligence_evidence e ON e.workspace_id=d.workspace_id AND e.id=d.evidence_id JOIN intelligence_evidence_revisions r ON r.workspace_id=d.workspace_id AND r.evidence_id=d.evidence_id AND r.revision=d.revision WHERE d.workspace_id=${f.workspaceId} AND d.job_id=${f.jobId} ORDER BY d.child_ordinal`;
      expect([...deliveries]).toEqual(
        f.ids.map((id, index) => ({
          child_ordinal: index,
          target_id: id,
          target_version: 1,
          revision: 1,
          current_revision: 1,
          source_class: "competitor_ad",
        })),
      );
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "settled",
        decision: "capture",
      });
      expect(await facts(f)).toEqual(before);
      expect(s.calls()).toBe(2);
    });
    it("permits more than100 family deliveries while keeping each child at100 or fewer", async () => {
      const f = await accepted();
      const s = service(async (url) => {
        const page = new URL(String(url)).searchParams.get("search_page_ids");
        return response(
          Array.from({ length: 60 }, (_, index) => ad(`${page}-${index}`)),
        );
      });
      await s.execution.execute(locator(f), h.cap);
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "settled",
        decision: "capture",
      });
      await assertSettled(f, "capture", 120);
      const first = await radar(f),
        second = await radar(f, { jobId: f.jobId, page: 2 });
      expect(first).toMatchObject({
        deliveredCount: 120,
        unavailableCount: 0,
        page: 1,
        pageCount: 2,
      });
      expect(first.observations).toHaveLength(100);
      expect(second.observations).toHaveLength(20);
      expect(
        new Set(
          [...first.observations, ...second.observations].map(
            (item) => item.id,
          ),
        ).size,
      ).toBe(120);
      await h.client`UPDATE intelligence_competitors SET version=version+1 WHERE workspace_id=${f.workspaceId} AND id=${f.ids[0]}`;
      const refreshed = await radar(f, { jobId: f.jobId, page: 2 });
      expect(refreshed).toMatchObject({
        deliveredCount: 120,
        unavailableCount: 60,
        page: 2,
        pageCount: 2,
        observations: second.observations,
      });
      await expect(radar(f, { jobId: f.jobId, page: 3 })).rejects.toMatchObject(
        { code: "validation" },
      );
      await expect(
        radar(f, { jobId: randomUUID(), page: 2 }),
      ).rejects.toMatchObject({ code: "conflict" });
      expect(s.calls()).toBe(2);
    }, 60000);
    it("finishes ten empty children with ten requests and releases exactly one unit", async () => {
      const f = await accepted(10),
        s = service(async () => response());
      for (let index = 0; index < 9; index++)
        expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
          state: "progress",
          childOrdinal: index,
        });
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "settled",
        decision: "release",
      });
      await assertSettled(f, "release", 0);
      expect(s.calls()).toBe(10);
      expect(await radar(f)).toMatchObject({
        status: "zero_results",
        resultState: "succeeded",
        deliveredCount: 0,
        unavailableCount: 0,
        observations: [],
      });
    }, 60000);
    it("keeps usable plus unknown wholly held while other planned children can continue", async () => {
      const f = await accepted();
      const pages: string[] = [];
      const s = service(async (url) => {
        const page =
          new URL(String(url)).searchParams.get("search_page_ids") ?? "";
        pages.push(page);
        if (page === "1000") throw Error("possible provider send lost");
        return response([ad(page)]);
      });
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "unknown",
      });
      await assertHeld(f, 0, 0);
      await expireExecution(f);
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "progress",
        childOrdinal: 1,
      });
      await assertHeld(f, 1, 1);
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "unknown",
      });
      expect(pages).toEqual(["1000", "1001"]);
      expect(await radar(f)).toMatchObject({
        status: "outcome_unknown",
        resultJobId: null,
        openRefreshes: [
          { id: f.jobId, plannedCount: 2, completedCount: 1, unknownCount: 1 },
        ],
        observations: [],
      });
    });
    it("never sends after lost authorization COMMIT acknowledgment and never reuses its child", async () => {
      const f = await accepted(),
        view = transactionView({ lostAckAt: 1 }),
        s = service(async () => response([ad("known")]), view.db);
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "unknown",
      });
      expect(s.calls()).toBe(0);
      await assertHeld(f, 0, 0);
      await expireExecution(f);
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "progress",
        childOrdinal: 1,
      });
      expect(s.calls()).toBe(1);
      await assertHeld(f, 1, 1);
    });
    it.each([
      "version",
      "mapping",
      "archive",
      "member",
      "grant",
      "generation",
      "privacy",
    ])("rechecks current %s before the next planned request", async (kind) => {
      const f = await accepted(),
        s = service(async () => response([ad(randomUUID())]));
      await s.execution.execute(locator(f), h.cap);
      if (kind === "version")
        await h.client`UPDATE intelligence_competitors SET version=version+1 WHERE workspace_id=${f.workspaceId} AND id=${f.ids[1]}`;
      if (kind === "mapping")
        await h.client`UPDATE intelligence_competitors SET version=version+1,meta_page_id='9999' WHERE workspace_id=${f.workspaceId} AND id=${f.ids[1]}`;
      if (kind === "archive")
        await h.client`UPDATE intelligence_competitors SET version=version+1,archived_at=now() WHERE workspace_id=${f.workspaceId} AND id=${f.ids[1]}`;
      if (kind === "member") {
        const successor = randomUUID();
        await h.client.begin(async (tx) => {
          await tx`INSERT INTO users(id,clerk_user_id) VALUES(${successor},${"replacement-" + successor})`;
          await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${successor})`;
          await tx`UPDATE identity_workspaces SET owner_user_id=${successor},version=version+1
            WHERE id=${f.workspaceId} AND owner_user_id=${f.actor.userId}`;
          expect(
            await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.workspaceId} AND user_id=${f.actor.userId} RETURNING user_id`,
          ).toEqual([{ user_id: f.actor.userId }]);
        });
      }
      if (kind === "grant")
        await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${f.workspaceId}`;
      if (kind === "generation")
        await h.client`UPDATE intelligence_workspace_state SET generation=generation+1 WHERE workspace_id=${f.workspaceId}`;
      if (kind === "privacy") s.config.privacyReady = false;
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "not-dispatched",
      });
      expect(s.calls()).toBe(1);
      await assertHeld(f, 1, 1);
    });
    it("requires durable current cancellation intent and releases never-submitted children without HTTP", async () => {
      const f = await accepted(),
        s = service(async () => response());
      expect(await s.execution.cancel(locator(f), h.cap)).toMatchObject({
        state: "not-dispatched",
      });
      await assertHeld(f, 0, 0);
      await requestCancel(f);
      expect(await s.execution.cancel(locator(f), h.cap)).toMatchObject({
        state: "settled",
        decision: "release",
      });
      await assertSettled(f, "release", 0);
      expect(s.calls()).toBe(0);
    });
    it("captures a prior child delivery when cancellation proves remaining children unsubmitted", async () => {
      const f = await accepted(),
        s = service(async () => response([ad("first")]));
      await s.execution.execute(locator(f), h.cap);
      await requestCancel(f);
      expect(await s.execution.cancel(locator(f), h.cap)).toMatchObject({
        state: "settled",
        decision: "capture",
      });
      const result = await assertSettled(f, "capture", 1);
      expect(result.job.state).toBe("cancelled");
      expect(await radar(f)).toMatchObject({
        status: "cancelled_partial",
        resultJobId: f.jobId,
        resultState: "partial",
        resultCancelled: true,
        newestRefresh: { state: "cancelled", unresolved: false },
        openRefreshes: [],
        deliveredCount: 1,
        unavailableCount: 0,
        observations: [
          {
            excerpt: ad("first").ad_creative_bodies[0],
            competitor_id: f.ids[0],
            target_version: 1,
          },
        ],
      });
      const next = { ...f, jobId: await admit(f) };
      expect(await radar(next)).toMatchObject({
        status: "queued",
        resultJobId: f.jobId,
        resultCancelled: true,
        deliveredCount: 1,
      });
      expect(s.calls()).toBe(1);
    });
    it("fences a late response after cancellation and reconciles known bytes without restoring content", async () => {
      const f = await accepted(),
        entered = gate(),
        release = gate();
      const s = service(async () => {
        entered.release();
        await release.promise;
        return response([ad("late")]);
      });
      const pending = s.execution.execute(locator(f), h.cap);
      try {
        await deadline(entered.promise);
        await requestCancel(f);
        expect(await s.execution.cancel(locator(f), h.cap)).toMatchObject({
          state: "unknown",
        });
        release.release();
        const result = await deadline(pending);
        await assertHeld(f, 1, 0);
        expect(
          await s.execution.reconcile(retryOf(result), h.cap),
        ).toMatchObject({ state: "settled", decision: "release" });
        await assertSettled(f, "release", 0);
        expect(s.calls()).toBe(1);
      } finally {
        release.release();
        await pending;
      }
    });
    it("prevents simultaneous request fanout while the acknowledged child is awaiting HTTP", async () => {
      const f = await accepted(),
        entered = gate(),
        release = gate();
      const s = service(async () => {
        entered.release();
        await release.promise;
        return response([ad(randomUUID())]);
      });
      const pending = s.execution.execute(locator(f), h.cap);
      try {
        await deadline(entered.promise);
        expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
          state: "unknown",
        });
        expect(s.calls()).toBe(1);
        release.release();
        expect(await deadline(pending)).toMatchObject({
          state: "progress",
          childOrdinal: 0,
        });
      } finally {
        release.release();
        await pending;
      }
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "settled",
        decision: "capture",
      });
      await assertSettled(f, "capture", 2);
    });
    it.each(["rollback", "lost-ack"])(
      "retries exact known response after terminal %s without another HTTP",
      async (kind) => {
        const f = await accepted(1),
          view = transactionView(
            kind === "rollback" ? { rollbackAt: 2 } : { lostAckAt: 2 },
          ),
          s = service(async () => response([ad("retry")]), view.db);
        const result = await s.execution.execute(locator(f), h.cap);
        const handle = retryOf(result);
        if (kind === "rollback") await assertHeld(f, 0, 0);
        else await assertSettled(f, "capture", 1);
        expect(await s.execution.retryPersistence(handle, h.cap)).toMatchObject(
          { state: "settled", decision: "capture" },
        );
        await assertSettled(f, "capture", 1);
        expect(s.calls()).toBe(1);
      },
    );
    async function changeTarget(f: Family, action: "edit" | "archive") {
      await h.db.transaction(async (tx) => {
        await requireWorkspaceInTransaction(
          tx,
          f.actor as Actor,
          f.workspaceId,
          "owner",
        );
        if (action === "edit")
          await h.repo.patchCompetitor(
            tx as unknown as AppTxExecutor,
            f.workspaceId,
            f.ids[1],
            1,
            { name: "Revised competitor" },
          );
        else
          await h.repo.archiveCompetitor(
            tx as unknown as AppTxExecutor,
            f.workspaceId,
            f.ids[1],
            1,
          );
      });
      const [o] =
        await h.client`SELECT cancel_requested_at FROM intelligence_pilot_research_operations WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}`;
      expect(o.cancel_requested_at).not.toBeNull();
    }
    it.each(["edit", "archive"] as const)(
      "records a durable cancellation before any dispatch on competitor %s",
      async (action) => {
        const f = await accepted(),
          s = service(async () => response([ad("never")]));
        await changeTarget(f, action);
        expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
          state: "not-dispatched",
        });
        expect(await s.execution.cancel(locator(f), h.cap)).toMatchObject({
          state: "settled",
          decision: "release",
        });
        expect((await assertSettled(f, "release", 0)).job.state).toBe(
          "cancelled",
        );
        expect(s.calls()).toBe(0);
      },
    );
    it.each(["edit", "archive"] as const)(
      "retains one prior delivery on competitor %s",
      async (action) => {
        const f = await accepted(),
          s = service(async () => response([ad("earlier")]));
        expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
          state: "progress",
        });
        await changeTarget(f, action);
        expect(await s.execution.cancel(locator(f), h.cap)).toMatchObject({
          state: "settled",
          decision: "capture",
        });
        expect((await assertSettled(f, "capture", 1)).job.state).toBe(
          "cancelled",
        );
        expect(s.calls()).toBe(1);
      },
    );
    it("reconciles a known late response after competitor archive without restoring content", async () => {
      const f = await accepted(),
        entered = gate(),
        release = gate();
      const s = service(async () => {
        entered.release();
        await release.promise;
        return response([ad("late-archive")]);
      });
      const pending = s.execution.execute(locator(f), h.cap);
      try {
        await deadline(entered.promise);
        await changeTarget(f, "archive");
        expect(await s.execution.cancel(locator(f), h.cap)).toMatchObject({
          state: "unknown",
        });
        release.release();
        const result = await deadline(pending);
        await assertHeld(f, 1, 0);
        expect(
          await s.execution.reconcile(retryOf(result), h.cap),
        ).toMatchObject({ state: "settled", decision: "release" });
        expect((await assertSettled(f, "release", 0)).job.state).toBe(
          "cancelled",
        );
        expect(s.calls()).toBe(1);
      } finally {
        release.release();
        await pending;
      }
    });
    it("distinguishes a returned ad without copy from no ads and preserves the last usable revision", async () => {
      const first = await accepted(1);
      const adRow = ad("missing-copy");
      const service1 = service(async () => response([adRow]));
      await service1.execution.execute(locator(first), h.cap);
      await assertSettled(first, "capture", 1);
      const again = { ...first, jobId: await admit(first) };
      const service2 = service(async () =>
        response([{ ...adRow, ad_creative_bodies: [] }]),
      );
      await service2.execution.execute(locator(again), h.cap);
      await assertSettled(again, "release", 0);
      const [batch] =
        await h.client`SELECT returned_count, inserted_count FROM intelligence_research_batches WHERE job_id=${again.jobId}`;
      expect(batch).toEqual({ returned_count: 1, inserted_count: 0 });
      expect(await radar(again)).toMatchObject({
        status: "results_unavailable",
        deliveredCount: 0,
        observations: [],
      });
      expect(
        await h.client`SELECT revision,excerpt FROM intelligence_evidence_revisions WHERE workspace_id=${again.workspaceId}`,
      ).toEqual([{ revision: 1, excerpt: adRow.ad_creative_bodies[0] }]);
      expect(
        await h.client`SELECT id FROM intelligence_invalidation_outbox WHERE workspace_id=${again.workspaceId}`,
      ).toHaveLength(0);
    });
    it("reports provider pagination without usable excerpts as partial with no charge", async () => {
      const f = await accepted(1),
        s = service(async () =>
          response([{ ...ad("no-body"), ad_creative_bodies: [] }], true),
        );
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "settled",
        decision: "release",
      });
      expect((await assertSettled(f, "release", 0)).job.state).toBe("partial");
      expect(await radar(f)).toMatchObject({
        status: "partial",
        resultState: "partial",
        deliveredCount: 0,
        observations: [],
      });
      expect(await s.execution.execute(locator(f), h.cap)).toMatchObject({
        state: "settled",
        decision: "release",
        changed: false,
      });
      expect(s.calls()).toBe(1);
    });
    it.each([false, true])(
      "accepts only this job's own corrected observations before another child, outside change %s",
      async (other) => {
        const f = await accepted(2);
        let counter = 0;
        const s = service(async () => {
          const index = counter++ % 2;
          return response([
            {
              ...ad("refresh-" + index),
              ad_creative_bodies: [
                counter > 2 && index === 0 ? "New ad copy" : "Original ad copy",
              ],
            },
          ]);
        });
        await s.execution.execute(locator(f), h.cap);
        await s.execution.execute(locator(f), h.cap);
        await assertSettled(f, "capture", 2);
        const next = { ...f, jobId: await admit(f) };
        expect(await s.execution.execute(locator(next), h.cap)).toMatchObject({
          state: "progress",
        });
        const [state] =
          await h.client`SELECT j.generation AS accepted,s.generation AS current_gen
        FROM intelligence_research_jobs j JOIN intelligence_workspace_state s ON s.workspace_id=j.workspace_id WHERE j.id=${next.jobId}`;
        expect(state.current_gen).toBe(state.accepted + 1);
        if (other)
          await h.client`UPDATE intelligence_workspace_state SET generation=generation+1 WHERE workspace_id=${f.workspaceId}`;
        expect(await s.execution.execute(locator(next), h.cap)).toMatchObject({
          state: other ? "not-dispatched" : "settled",
        });
        expect(s.calls()).toBe(other ? 3 : 4);
        if (other) await assertHeld(next, 1, 1);
        else await assertSettled(next, "capture", 2);
        const [row] =
          await h.client`SELECT generation FROM intelligence_research_jobs WHERE id=${next.jobId}`;
        expect(row.generation).toBe(state.accepted);
      },
    );
    it("does not advance a preopened batch on another job's correction of the same ad", async () => {
      const first = await accepted(2);
      const w = first.workspaceId;
      let counter = 0;
      const s = service(async () => {
        const i = counter++ % 2;
        return response([
          {
            ...ad("cross-" + i),
            ad_creative_bodies: [
              counter > 2 ? "Corrected text" : "Original text",
            ],
          },
        ]);
      });
      await s.execution.execute(locator(first), h.cap);
      await s.execution.execute(locator(first), h.cap);
      await assertSettled(first, "capture", 2);

      const current = { ...first, jobId: await admit(first) };
      const otherTarget = randomUUID();
      await h.client`INSERT INTO intelligence_competitors(workspace_id,id,name,meta_page_id) VALUES(${w},${otherTarget},'Second family target','9123')`;
      const other = await h.reserve(
        first,
        h.newCommand([first.ids[0], otherTarget]),
      );
      const batch = randomUUID(),
        dispatch = randomUUID(),
        fence = randomUUID();
      await h.client.begin(async (tx) => {
        await tx`UPDATE intelligence_research_jobs SET state='running',attempt=1,started_at=clock_timestamp(),fencing_token=${fence},lease_until='2099-01-01' WHERE id=${other.job}`;
        await tx`INSERT INTO intelligence_research_authorizations(workspace_id,job_id,child_ordinal,dispatch_id,attempt,execution_fence,execution_lease_until,request_digest,producer_version)
          SELECT workspace_id,job_id,child_ordinal,${dispatch},1,${fence},'2099-01-01',request_digest,1 FROM intelligence_research_children
          WHERE workspace_id=${w} AND job_id=${other.job} AND child_ordinal=0`;
      });
      await h.client`INSERT INTO intelligence_research_batches(workspace_id,id,job_id,child_ordinal,outcome,returned_count,inserted_count) VALUES(${w},${batch},${other.job},0,'succeeded',1,0)`;
      expect(await s.execution.execute(locator(current), h.cap)).toMatchObject({
        state: "progress",
      });
      const [proof] =
        await h.client`SELECT d.evidence_id,d.revision,f.result_generation FROM intelligence_research_deliveries d JOIN intelligence_research_finalities f USING(workspace_id,job_id,child_ordinal) WHERE d.workspace_id=${w} AND d.job_id=${current.jobId}`;
      expect(proof).toMatchObject({ revision: 2, result_generation: 2 });
      const [binding] =
        await h.client`SELECT research_batch_id, b.job_id FROM intelligence_invalidation_outbox i JOIN intelligence_research_batches b ON b.workspace_id=i.workspace_id AND b.id=i.research_batch_id WHERE i.workspace_id=${w} AND i.generation=2`;
      expect(binding.job_id).toBe(current.jobId);
      await expect(
        h.client`UPDATE intelligence_invalidation_outbox SET research_batch_id=${batch} WHERE workspace_id=${w} AND generation=2`,
      ).rejects.toMatchObject({
        code: "23514",
        message: "Research correction binding immutable",
      });
      await expect(
        h.client.begin(async (tx) => {
          await tx`UPDATE intelligence_workspace_state SET generation=3 WHERE workspace_id=${w}`;
          await tx`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_protocol,event_type,evidence_id,destination,research_batch_id)
          VALUES(${w},3,'research_use_v1','corrected',${proof.evidence_id},'planning',${binding.research_batch_id})`;
        }),
      ).rejects.toMatchObject({
        code: "23514",
        message: "Research correction lacks its own delivery",
      });

      await expect(
        h.client.begin(async (tx) => {
          await tx`INSERT INTO intelligence_batch_observations(workspace_id,batch_id,evidence_id,revision,target_type,target_id,competitor_id,target_version)
          VALUES(${w},${batch},${proof.evidence_id},2,'competitor',${first.ids[0]},${first.ids[0]},1)`;
          await tx`INSERT INTO intelligence_research_deliveries(workspace_id,job_id,child_ordinal,batch_id,evidence_id,revision,target_type,target_id,target_version,delivery_id,usability_protocol,producer_version)
          VALUES(${w},${other.job},0,${batch},${proof.evidence_id},2,'competitor',${first.ids[0]},1,${randomUUID()},'persisted-source-observation/v1',1)`;
          const terminal = {
            workspace_id: w,
            job_id: other.job,
            child_ordinal: 0,
            terminal_id: randomUUID(),
            terminal_kind: "result",
            dispatch_id: dispatch,
            reason_code: null,
            adapter_protocol: "meta-ad-library/v1",
            producer_version: 1,
            reconciliation_epoch: 0,
          };
          await tx`INSERT INTO intelligence_research_finalities(workspace_id,job_id,child_ordinal,terminal_id,terminal_kind,dispatch_id,adapter_protocol,producer_version,reconciliation_epoch,outcome_hash)
          SELECT workspace_id,job_id,child_ordinal,terminal_id,terminal_kind,dispatch_id,adapter_protocol,producer_version,reconciliation_epoch,intelligence_research_finality_hash(f)
          FROM jsonb_populate_record(NULL::intelligence_research_finalities,${JSON.stringify(terminal)}::text::jsonb) AS f`;
        }),
      ).rejects.toMatchObject({
        code: "23514",
        message: "Unrelated workspace change during research",
      });
      expect(
        await h.client`SELECT job_id FROM intelligence_research_finalities WHERE job_id=${other.job}`,
      ).toHaveLength(0);
      expect(await s.execution.execute(locator(current), h.cap)).toMatchObject({
        state: "settled",
        decision: "capture",
      });
      await assertSettled(current, "capture", 2);
    });
    it("never recreates redacted evidence on a later exact external-ID observation", async () => {
      const f = await accepted(1),
        s = service(async () => response([ad("redacted")]));
      await s.execution.execute(locator(f), h.cap);
      await assertSettled(f, "capture", 1);
      const [evidence] =
        await h.client`SELECT id,version FROM intelligence_evidence WHERE workspace_id=${f.workspaceId}`;
      await h.db.transaction(async (tx) => {
        await requireWorkspaceInTransaction(
          tx,
          f.actor as Actor,
          f.workspaceId,
          "owner",
        );
        await h.repo.scrubEvidence(
          tx as unknown as AppTxExecutor,
          f.workspaceId,
          String(evidence.id),
          Number(evidence.version),
        );
      });
      expect(await radar(f)).toMatchObject({
        status: "results_unavailable",
        deliveredCount: 1,
        unavailableCount: 1,
        observations: [],
      });
      const heads =
        await h.client`SELECT to_jsonb(e) AS row FROM intelligence_evidence e WHERE workspace_id=${f.workspaceId}`;
      const revisions =
        await h.client`SELECT to_jsonb(r) AS row FROM intelligence_evidence_revisions r WHERE workspace_id=${f.workspaceId} ORDER BY revision`;
      const second = { ...f, jobId: await admit(f) };
      expect(await s.execution.execute(locator(second), h.cap)).toMatchObject({
        state: "settled",
        decision: "release",
      });
      await assertSettled(second, "release", 0);
      await assertSettled(f, "capture", 1);
      expect([
        ...(await h.client`SELECT to_jsonb(e) AS row FROM intelligence_evidence e WHERE workspace_id=${f.workspaceId}`),
      ]).toEqual([...heads]);
      expect([
        ...(await h.client`SELECT to_jsonb(r) AS row FROM intelligence_evidence_revisions r WHERE workspace_id=${f.workspaceId} ORDER BY revision`),
      ]).toEqual([...revisions]);
    });
  },
);
