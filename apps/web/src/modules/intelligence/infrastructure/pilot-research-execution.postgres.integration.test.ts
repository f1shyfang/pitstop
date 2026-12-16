import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import type { AppTxExecutor } from "./drizzle-repository";
import { admitPilotSourceResearch } from "./pilot-research-admission";
import {
  createPilotResearchExecutionService,
  type PilotResearchExecutionOutcome,
} from "./pilot-research-execution";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";

const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL_required");
const native = url ? describe : describe.skip;
const keyring = parseResearchKeyring(
  JSON.stringify({
    active: Buffer.alloc(32, 19).toString("base64url"),
    retained: [],
  }),
);
const ready = {
  metaReady: false,
  tavilyReady: true,
  analysisReady: false,
  workerReady: true,
  privacyReady: true,
  maxCompetitors: 10,
};
const revision = "c".repeat(64);
const source = {
  title: "Synthetic native source",
  url: "https://example.test/source",
  content: "Persisted usable native observation",
  id: "synthetic-source",
};
const response = (results: unknown[] = [source]) =>
  new Response(JSON.stringify({ results }), { status: 200 });
function retryOf(result: PilotResearchExecutionOutcome) {
  if (result.state !== "unknown" || !result.retry)
    throw new Error("expected private persistence retry handle");
  return result.retry;
}
function gate() {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}
async function deadline<T>(promise: Promise<T>, ms = 5000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("native gate timeout")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
native(
  "canonical pilot source execution with real Billing and verifier",
  () => {
    let h: ResearchFixture;
    beforeAll(async () => {
      if (!url) throw new Error("explicit native URL required");
      h = await openResearchFixture(url);
    }, 120000);
    afterAll(async () => {
      if (h) await h.close();
    });
    async function accepted(
      query = "Native source execution query",
      owner?: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>,
    ) {
      const f = owner ?? (await h.ownerFixture());
      const job = await h.db.transaction((tx) =>
        admitPilotSourceResearch({
          tx,
          current: f.owner,
          keyring,
          ports: h.runtime,
          command: { type: "customer_sources", query },
          requestKey: randomUUID(),
          config: ready,
          configRevision: revision,
          repository: h.repo,
        }),
      );
      return { ...f, jobId: job.id };
    }
    type Family = Awaited<ReturnType<typeof accepted>>;
    const locator = (f: Family) => ({
      workspaceId: f.workspaceId,
      jobId: f.jobId,
    });
    // Test faults surround the real outer transaction; SQL, constraints and COMMIT
    // remain real. A post-resolution throw models lost acknowledgment, not rollback.
    function transactionView(
      options: {
        lostAckAt?: number;
        rollbackAt?: number;
        inside?: (turn: number, tx: AppTx) => Promise<void>;
      } = {},
    ) {
      let turns = 0;
      const pids: number[] = [];
      const errors: unknown[] = [];
      const db = Object.create(h.db) as AppDb;
      db.transaction = ((run: Parameters<AppDb["transaction"]>[0]) => {
        const turn = ++turns;
        return h.db
          .transaction(async (tx) => {
            pids[turn - 1] = Number(
              (await tx.execute(sql`SELECT pg_backend_pid() AS pid`))[0].pid,
            );
            const value = await run(tx);
            await options.inside?.(turn, tx);
            if (options.rollbackAt === turn)
              throw new Error("controlled native terminal rollback");
            return value;
          })
          .catch((error) => {
            errors.push(error);
            throw error;
          })
          .then((value) => {
            if (options.lostAckAt === turn)
              throw new Error("controlled lost commit acknowledgment");
            return value;
          });
      }) as AppDb["transaction"];
      return { db, pids, errors };
    }
    function service(fetcher: typeof fetch, db = h.db) {
      const config = { ...ready };
      let calls = 0;
      const execution = createPilotResearchExecutionService({
        db,
        ports: h.runtime,
        repository: h.repo,
        readConfiguration: () => ({ config, revision, keyring }),
        digestSecret: "synthetic-native-content-dedup-secret",
        tavily: {
          apiKey: "synthetic-native-test-key",
          fetch: async (...args) => {
            calls++;
            return fetcher(...args);
          },
          timeoutMs: 1000,
        },
      });
      return { execution, config, calls: () => calls };
    }
    async function facts(f: Family) {
      const [counts] = await h.client`SELECT
      (SELECT count(*)::int FROM intelligence_research_authorizations WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}) AS authorizations,
      (SELECT count(*)::int FROM intelligence_research_finalities WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}) AS finalities,
      (SELECT count(*)::int FROM intelligence_research_aggregates WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}) AS aggregates,
      (SELECT count(*)::int FROM intelligence_research_deliveries WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}) AS deliveries,
      (SELECT count(*)::int FROM intelligence_research_batches WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}) AS batches,
      (SELECT count(*)::int FROM intelligence_evidence WHERE workspace_id=${f.workspaceId}) AS evidence,
      (SELECT count(*)::int FROM intelligence_evidence_revisions WHERE workspace_id=${f.workspaceId}) AS revisions,
      (SELECT count(*)::int FROM intelligence_batch_observations WHERE workspace_id=${f.workspaceId} AND batch_id IN (SELECT id FROM intelligence_research_batches WHERE job_id=${f.jobId} AND workspace_id=${f.workspaceId})) AS observations,
      (SELECT count(*)::int FROM billing_pilot_settlement_evidence WHERE workspace_id=${f.workspaceId} AND producer_operation_id=${f.jobId}) AS settlements,
      (SELECT count(*)::int FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId}) AS outbox`;
      const [line] =
        await h.client`SELECT o.reservation_id,l.requested::text,l.approved_growth::text,l.committed::text,l.held::text,l.released::text,l.evidence_revision,l.result_hash FROM billing_pilot_reservation_lines l JOIN intelligence_pilot_research_operations o ON o.reservation_id=l.reservation_id WHERE o.workspace_id=${f.workspaceId} AND o.job_id=${f.jobId}`;
      const audits =
        await h.client`SELECT action,actor_kind,target_id FROM identity_audit_events WHERE workspace_id=${f.workspaceId} ORDER BY action,id`;
      const content = {
        heads: [
          ...(await h.client`SELECT to_jsonb(e) AS row FROM intelligence_evidence e WHERE workspace_id=${f.workspaceId} ORDER BY id`),
        ],
        revisions: [
          ...(await h.client`SELECT to_jsonb(r) AS row FROM intelligence_evidence_revisions r WHERE workspace_id=${f.workspaceId} ORDER BY evidence_id,revision`),
        ],
        batches: [
          ...(await h.client`SELECT to_jsonb(b) AS row FROM intelligence_research_batches b WHERE workspace_id=${f.workspaceId} ORDER BY id`),
        ],
        associations: [
          ...(await h.client`SELECT to_jsonb(o) AS row FROM intelligence_batch_observations o WHERE workspace_id=${f.workspaceId} ORDER BY batch_id,evidence_id,revision`),
        ],
      };
      const proof = {
        jobs: [
          ...(await h.client`SELECT to_jsonb(j) AS row FROM intelligence_research_jobs j WHERE workspace_id=${f.workspaceId} ORDER BY id`),
        ],
        deliveries: [
          ...(await h.client`SELECT to_jsonb(d) AS row FROM intelligence_research_deliveries d WHERE workspace_id=${f.workspaceId} ORDER BY job_id,delivery_id`),
        ],
        finalities: [
          ...(await h.client`SELECT to_jsonb(t) AS row FROM intelligence_research_finalities t WHERE workspace_id=${f.workspaceId} ORDER BY job_id,child_ordinal`),
        ],
        aggregates: [
          ...(await h.client`SELECT to_jsonb(a) AS row FROM intelligence_research_aggregates a WHERE workspace_id=${f.workspaceId} ORDER BY job_id`),
        ],
      };
      return { counts, line, audits: [...audits], content, proof };
    }
    async function held(f: Family, authorizations = 1) {
      const data = await facts(f);
      expect(data.counts).toMatchObject({
        authorizations,
        finalities: 0,
        aggregates: 0,
        deliveries: 0,
        batches: 0,
        evidence: 0,
        revisions: 0,
        observations: 0,
        settlements: 0,
        outbox: 0,
      });
      expect(
        Object.values(data.content).every((rows) => rows.length === 0),
      ).toBe(true);
      expect(data.line).toMatchObject({
        requested: "1",
        approved_growth: "0",
        committed: "0",
        held: "1",
        released: "0",
      });
      return data;
    }
    async function settled(
      f: Family,
      decision: "capture" | "release",
      deliveries: number,
    ) {
      const data = await facts(f);
      expect(data.counts).toMatchObject({
        finalities: 1,
        aggregates: 1,
        deliveries,
      });
      expect(data.line).toMatchObject({
        requested: "1",
        approved_growth: "0",
        held: "0",
        committed: decision === "capture" ? "1" : "0",
        released: decision === "release" ? "1" : "0",
      });
      const [aggregate] =
        await h.client`SELECT revision_id,result_hash,decision FROM intelligence_research_aggregates WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}`;
      expect(aggregate.decision).toBe(decision);
      expect(data.line.evidence_revision).toBe(aggregate.revision_id);
      expect(data.line.result_hash).toBe(aggregate.result_hash);
      const evidence =
        await h.client`SELECT evidence_revision FROM billing_pilot_settlement_evidence WHERE workspace_id=${f.workspaceId}`;
      expect(
        evidence.some((row) => row.evidence_revision === aggregate.revision_id),
      ).toBe(true);
      expect(
        data.audits.filter(
          (a) =>
            a.action === "billing.pilot.settled" &&
            a.target_id === data.line.reservation_id,
        ),
      ).toHaveLength(1);
      expect(
        data.audits.some(
          (a) =>
            a.actor_kind === "system" &&
            a.target_id === f.jobId &&
            [
              "intelligence.research.succeeded",
              "intelligence.research.cancelled",
            ].includes(a.action),
        ),
      ).toBe(true);
      await h.client`SELECT intelligence_research_assert_family(${f.workspaceId}::uuid,${f.jobId}::uuid)`;
      return data;
    }
    it("committed authorization is visible on a distinct connection before the single HTTP; usable result captures", async () => {
      const f = await accepted();
      const observer = await h.client.reserve();
      const view = transactionView();
      try {
        const observerPid = Number(
          (await observer`SELECT pg_backend_pid() AS pid`)[0].pid,
        );
        const s = service(async (endpoint, init) => {
          expect(endpoint).toBe("https://api.tavily.com/search");
          expect(init?.method).toBe("POST");
          const rows =
            await observer`SELECT a.dispatch_id,a.attempt,a.request_digest=c.request_digest AS same_request,j.state FROM intelligence_research_authorizations a JOIN intelligence_research_children c USING(workspace_id,job_id,child_ordinal) JOIN intelligence_research_jobs j ON j.workspace_id=a.workspace_id AND j.id=a.job_id WHERE a.workspace_id=${f.workspaceId} AND a.job_id=${f.jobId}`;
          expect([...rows]).toEqual([
            {
              dispatch_id: expect.any(String),
              attempt: 1,
              same_request: true,
              state: "running",
            },
          ]);
          expect(view.pids[0]).not.toBe(observerPid);
          const [activity] =
            await observer`SELECT xact_start IS NULL AS outside_tx,state FROM pg_stat_activity WHERE pid=${view.pids[0]}`;
          expect(activity.outside_tx).toBe(true);
          expect(activity.state).toBe("idle");
          return response();
        }, view.db);
        expect(await s.execution.execute(locator(f), h.cap)).toEqual({
          state: "settled",
          jobId: f.jobId,
          decision: "capture",
        });
        expect(s.calls()).toBe(1);
        await settled(f, "capture", 1);
        const revisions =
          await observer`SELECT source_class,excerpt FROM intelligence_evidence_revisions WHERE workspace_id=${f.workspaceId}`;
        expect([...revisions]).toEqual([
          { source_class: "discovered_source", excerpt: source.content },
        ]);
      } finally {
        observer.release();
      }
    });
    it.each([
      { name: "empty", results: [] },
      { name: "filtered", results: [{ ...source, content: "   " }] },
    ])(
      "complete known zero releases without delivery ($name)",
      async ({ results }) => {
        const f = await accepted();
        const s = service(async () => response(results));
        expect(await s.execution.execute(locator(f), h.cap)).toEqual({
          state: "settled",
          jobId: f.jobId,
          decision: "release",
        });
        const before = await settled(f, "release", 0);
        expect((await s.execution.execute(locator(f), h.cap)).state).toBe(
          "not-dispatched",
        );
        expect((await s.execution.cancel(locator(f), h.cap)).state).toBe(
          "settled",
        );
        expect(s.calls()).toBe(1);
        expect(await facts(f)).toEqual(before);
      },
    );
    it("unchanged dedupe delivers through each actual association; later redaction never erases historical delivery or resurrects content", async () => {
      const owner = await h.ownerFixture();
      const first = await accepted("First independent source scope", owner);
      const s = service(async () => response());
      expect((await s.execution.execute(locator(first), h.cap)).state).toBe(
        "settled",
      );
      await settled(first, "capture", 1);
      const second = await accepted("Second independent source scope", owner);
      expect((await s.execution.execute(locator(second), h.cap)).state).toBe(
        "settled",
      );
      const duplicate = await settled(second, "capture", 1);
      expect(duplicate.counts.evidence).toBe(1);
      expect(duplicate.counts.revisions).toBe(1);
      const [evidence] =
        await h.client`SELECT id,version FROM intelligence_evidence WHERE workspace_id=${owner.workspaceId}`;
      await h.db.transaction(async (tx) => {
        await requireWorkspaceInTransaction(
          tx,
          owner.actor as Actor,
          owner.workspaceId,
          "owner",
        );
        await tx.execute(
          sql`SELECT id FROM identity_workspaces WHERE id=${owner.workspaceId}::uuid FOR UPDATE`,
        );
        await h.repo.scrubEvidence(
          tx as unknown as AppTxExecutor,
          owner.workspaceId,
          String(evidence.id),
          Number(evidence.version),
        );
      });
      const before =
        await h.client`SELECT to_jsonb(e) AS value FROM intelligence_evidence e WHERE workspace_id=${owner.workspaceId}`;
      const beforeRevisions =
        await h.client`SELECT to_jsonb(r) AS row FROM intelligence_evidence_revisions r WHERE workspace_id=${owner.workspaceId} ORDER BY evidence_id,revision`;
      const third = await accepted("Third independent source scope", owner);
      expect(await s.execution.execute(locator(third), h.cap)).toEqual({
        state: "settled",
        jobId: third.jobId,
        decision: "release",
      });
      await settled(third, "release", 0);
      expect(
        await h.client`SELECT to_jsonb(e) AS value FROM intelligence_evidence e WHERE workspace_id=${owner.workspaceId}`,
      ).toEqual(before);
      expect(
        await h.client`SELECT to_jsonb(r) AS row FROM intelligence_evidence_revisions r WHERE workspace_id=${owner.workspaceId} ORDER BY evidence_id,revision`,
      ).toEqual(beforeRevisions);
      await settled(first, "capture", 1);
      await settled(second, "capture", 1);
      expect(s.calls()).toBe(3);
    });
    it.each(["transport", "http", "json", "shape"])(
      "%s uncertainty holds permanently without resend",
      async (kind) => {
        const f = await accepted();
        const s = service(async () => {
          if (kind === "transport")
            throw new Error("synthetic transport uncertainty");
          if (kind === "http") return new Response("denied", { status: 503 });
          if (kind === "json") return new Response("{");
          return new Response(JSON.stringify({ results: "invalid" }));
        });
        expect(await s.execution.execute(locator(f), h.cap)).toEqual({
          state: "unknown",
          jobId: f.jobId,
        });
        await held(f);
        expect(await s.execution.execute(locator(f), h.cap)).toEqual({
          state: "unknown",
          jobId: f.jobId,
        });
        expect(s.calls()).toBe(1);
        await held(f);
      },
    );
    it("lost authorization COMMIT acknowledgment sends zero HTTP and cannot be resent", async () => {
      const f = await accepted();
      const view = transactionView({ lostAckAt: 1 });
      const s = service(async () => response(), view.db);
      expect(await s.execution.execute(locator(f), h.cap)).toEqual({
        state: "unknown",
        jobId: f.jobId,
      });
      await held(f);
      expect(await s.execution.execute(locator(f), h.cap)).toEqual({
        state: "unknown",
        jobId: f.jobId,
      });
      expect(s.calls()).toBe(0);
    });
    it.each(["rollback", "lost-terminal-ack"])(
      "%s permits only same-result persistence retry",
      async (failure) => {
        const f = await accepted();
        const view = transactionView(
          failure === "rollback" ? { rollbackAt: 2 } : { lostAckAt: 2 },
        );
        const s = service(async () => response(), view.db);
        const outcome = await s.execution.execute(locator(f), h.cap);
        const handle = retryOf(outcome);
        if (failure === "rollback") await held(f);
        else await settled(f, "capture", 1);
        expect(await s.execution.retryPersistence(handle, h.cap)).toEqual({
          state: "settled",
          jobId: f.jobId,
          decision: "capture",
        });
        expect(s.calls()).toBe(1);
        await settled(f, "capture", 1);
        await expect(
          s.execution.retryPersistence(handle, h.cap),
        ).rejects.toMatchObject({
          reason: "research_execution_binding_invalid",
        });
      },
    );
    it.each([
      "revoked-grant",
      "privacy",
      "ownership-transfer-and-removal",
      "erased-input",
    ])(
      "%s suppresses content; original known commitment reconciles without resurrection",
      async (loss) => {
        const f = await accepted();
        let fixtureFailed = false;
        let fixtureFailure: unknown;
        const s = service(async () => {
          try {
            if (loss === "revoked-grant")
              await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${f.workspaceId}`;
            if (loss === "privacy") s.config.privacyReady = false;
            if (loss === "ownership-transfer-and-removal") {
              // Fixture state transition only. Current owners must remain members;
              // transfer to another real member before removing the initiator.
              const replacement = randomUUID();
              await h.db.transaction(async (tx) => {
                const [before] = await tx.execute(
                  sql`SELECT owner_user_id FROM identity_workspaces WHERE id=${f.workspaceId}::uuid FOR UPDATE`,
                );
                expect(before.owner_user_id).toBe(f.actor.userId);
                await tx.execute(
                  sql`INSERT INTO users(id,clerk_user_id) VALUES(${replacement}::uuid,${`native-transfer-${randomUUID()}`})`,
                );
                await tx.execute(
                  sql`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId}::uuid,${replacement}::uuid)`,
                );
                const owners = await tx.execute(
                  sql`UPDATE identity_workspaces SET owner_user_id=${replacement}::uuid,version=version+1,updated_at=clock_timestamp() WHERE id=${f.workspaceId}::uuid AND owner_user_id=${f.actor.userId}::uuid RETURNING owner_user_id`,
                );
                expect([...owners]).toEqual([{ owner_user_id: replacement }]);
                const removed = await tx.execute(
                  sql`DELETE FROM identity_memberships WHERE workspace_id=${f.workspaceId}::uuid AND user_id=${f.actor.userId}::uuid RETURNING user_id`,
                );
                expect([...removed]).toEqual([{ user_id: f.actor.userId }]);
              });
              const [ownership] =
                await h.client`SELECT w.owner_user_id,EXISTS(SELECT 1 FROM identity_memberships m WHERE m.workspace_id=w.id AND m.user_id=w.owner_user_id) AS owner_member,EXISTS(SELECT 1 FROM identity_memberships m WHERE m.workspace_id=w.id AND m.user_id=${f.actor.userId}) AS initiator_member FROM identity_workspaces w WHERE w.id=${f.workspaceId}`;
              expect(ownership).toEqual({
                owner_user_id: replacement,
                owner_member: true,
                initiator_member: false,
              });
            }
            if (loss === "erased-input")
              await h.client`UPDATE intelligence_research_jobs SET input_refs='[]'::jsonb WHERE workspace_id=${f.workspaceId} AND id=${f.jobId}`;
          } catch (error) {
            fixtureFailed = true;
            fixtureFailure = error;
            throw error;
          }
          return response();
        });
        const outcome = await s.execution.execute(locator(f), h.cap);
        // The provider adapter intentionally treats thrown callbacks as unknown.
        // Surface a broken fixture mutation before asserting provider semantics.
        if (fixtureFailed) throw fixtureFailure;
        const handle = retryOf(outcome);
        await held(f);
        expect((await s.execution.retryPersistence(handle, h.cap)).state).toBe(
          "unknown",
        );
        await held(f);
        expect(await s.execution.reconcile(handle, h.cap)).toEqual({
          state: "settled",
          jobId: f.jobId,
          decision: "release",
        });
        const final = await settled(f, "release", 0);
        expect(final.counts.evidence).toBe(0);
        expect(final.counts.batches).toBe(0);
        expect(s.calls()).toBe(1);
        const [op] =
          await h.client`SELECT reconciliation_epoch::text,reconciliation_token FROM intelligence_pilot_research_operations WHERE workspace_id=${f.workspaceId} AND job_id=${f.jobId}`;
        expect(op.reconciliation_epoch).toBe("1");
        expect(op.reconciliation_token).toEqual(expect.any(String));
      },
    );
    it.each(["terminal-audit", "settlement"] as const)(
      "actual %s SQL fault rolls back all terminal facts and retry performs no HTTP",
      async (boundary) => {
        const f = await accepted();
        const view = transactionView();
        const table =
          boundary === "terminal-audit"
            ? "identity_audit_events"
            : "billing_pilot_settlement_evidence";
        const predicate =
          boundary === "terminal-audit"
            ? "NEW.action IN ('intelligence.research.succeeded','intelligence.research.cancelled')"
            : "true";
        // All DDL is inside the fixture's generated, exact-owned namespace.
        await h.client.unsafe(
          `CREATE FUNCTION "${h.namespace}".execution_boundary_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF ${predicate} THEN RAISE EXCEPTION 'controlled execution boundary fault' USING ERRCODE='P0001'; END IF; RETURN NEW; END; $$`,
        );
        await h.client.unsafe(
          `CREATE TRIGGER execution_boundary_fault BEFORE INSERT ON "${h.namespace}"."${table}" FOR EACH ROW EXECUTE FUNCTION "${h.namespace}".execution_boundary_fault()`,
        );
        let beforeTerminal: Awaited<ReturnType<typeof facts>> | undefined;
        const s = service(async () => {
          beforeTerminal = await facts(f);
          return response();
        }, view.db);
        let outcome: PilotResearchExecutionOutcome;
        try {
          outcome = await s.execution.execute(locator(f), h.cap);
          expect(s.calls()).toBe(1);
          expect(beforeTerminal).toBeDefined();
          expect(await facts(f)).toEqual(beforeTerminal);
          await held(f);
          const causes = view.errors.flatMap((error) => {
            const chain: unknown[] = [];
            let current = error;
            while (current && typeof current === "object") {
              chain.push(current);
              current = "cause" in current ? current.cause : null;
            }
            return chain;
          });
          expect(causes).toContainEqual(
            expect.objectContaining({
              code: "P0001",
              message: "controlled execution boundary fault",
            }),
          );
        } finally {
          await h.client.unsafe(
            `DROP TRIGGER execution_boundary_fault ON "${h.namespace}"."${table}"`,
          );
          await h.client.unsafe(
            `DROP FUNCTION "${h.namespace}".execution_boundary_fault()`,
          );
        }
        expect(
          await s.execution.retryPersistence(retryOf(outcome), h.cap),
        ).toEqual({ state: "settled", jobId: f.jobId, decision: "capture" });
        expect(s.calls()).toBe(1);
        await settled(f, "capture", 1);
      },
    );
    it("foreign locator/forged result cannot authorize another tenant, and unsent cancel releases", async () => {
      const a = await accepted(),
        b = await accepted();
      const s = service(async () => response());
      const before = await facts(b),
        beforeA = await facts(a);
      expect(
        (
          await s.execution.execute(
            { workspaceId: b.workspaceId, jobId: a.jobId },
            h.cap,
          )
        ).state,
      ).toBe("unknown");
      await expect(
        s.execution.reconcile(
          {} as Parameters<typeof s.execution.reconcile>[0],
          h.cap,
        ),
      ).rejects.toMatchObject({ reason: "research_execution_binding_invalid" });
      expect(await facts(b)).toEqual(before);
      expect(await facts(a)).toEqual(beforeA);
      expect(s.calls()).toBe(0);
      expect(await s.execution.cancel(locator(a), h.cap)).toEqual({
        state: "settled",
        jobId: a.jobId,
        decision: "release",
      });
      expect((await s.execution.execute(locator(a), h.cap)).state).toBe(
        "not-dispatched",
      );
      expect(s.calls()).toBe(0);
      const final = await settled(a, "release", 0);
      expect(final.counts.authorizations).toBe(0);
    });
    it.each(["duplicate-execute", "cancel-first", "authorization-first"])(
      "observed concurrent prefix overlap: %s",
      async (race) => {
        const f = await accepted();
        const release = gate(),
          entered = gate();
        let firstPid = 0,
          secondPid = 0;
        const pending: Promise<unknown>[] = [];
        const firstView = transactionView({
          inside: async (turn, tx) => {
            if (turn === 1) {
              firstPid = Number(
                (await tx.execute(sql`SELECT pg_backend_pid() AS pid`))[0].pid,
              );
              entered.release();
              await release.promise;
            }
          },
        });
        const secondView = transactionView();
        const transport = gate();
        const first = service(async () => {
          await deadline(transport.promise);
          return response();
        }, firstView.db);
        const second = service(async () => response(), secondView.db);
        try {
          const one =
            race === "cancel-first"
              ? first.execution.cancel(locator(f), h.cap)
              : first.execution.execute(locator(f), h.cap);
          one.catch(() => {});
          pending.push(one);
          await deadline(
            Promise.race([
              entered.promise,
              one.then(() => {
                throw new Error("first exited before gate");
              }),
            ]),
          );
          const two =
            race === "authorization-first"
              ? second.execution.cancel(locator(f), h.cap)
              : second.execution.execute(locator(f), h.cap);
          two.catch(() => {});
          pending.push(two);
          let blocked = false;
          const until = Date.now() + 2000;
          while (Date.now() < until) {
            secondPid = secondView.pids[0] ?? 0;
            if (secondPid) {
              const [row] =
                await h.client`SELECT pg_blocking_pids(${secondPid}) AS blockers`;
              if (row.blockers.includes(firstPid)) {
                blocked = true;
                break;
              }
            }
            await new Promise((r) => setTimeout(r, 20));
          }
          expect(firstPid).toBeGreaterThan(0);
          expect(secondPid).not.toBe(firstPid);
          expect(blocked).toBe(true);
          release.release();
          const secondResult = await deadline(two);
          transport.release();
          const firstResult = await deadline(one);
          if (race === "duplicate-execute") {
            expect(secondResult.state).toBe("unknown");
            expect(firstResult.state).toBe("settled");
            expect(first.calls() + second.calls()).toBe(1);
            await settled(f, "capture", 1);
          } else if (race === "cancel-first") {
            expect(firstResult.state).toBe("settled");
            expect(secondResult.state).toBe("not-dispatched");
            expect(first.calls() + second.calls()).toBe(0);
            await settled(f, "release", 0);
          } else {
            expect(secondResult.state).toBe("unknown");
            const handle = retryOf(firstResult);
            await held(f);
            expect(first.calls() + second.calls()).toBe(1);
            expect((await first.execution.reconcile(handle, h.cap)).state).toBe(
              "settled",
            );
            await settled(f, "release", 0);
          }
        } finally {
          release.release();
          transport.release();
          await Promise.allSettled(pending);
        }
      },
      30000,
    );
  },
);
