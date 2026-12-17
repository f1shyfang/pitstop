import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendAudit } from "@/lib/audit";
import type { AppDb } from "@/lib/db";
import { assertServiceCapability } from "@/lib/jobs/service";
import {
  actualCompetitorOriginal,
  createOrdinaryReceipt,
  independentInsightFixture,
  retainedContentFixture,
  simpleContent,
} from "./content-retention.test-fixture";
import {
  capturedSource,
  originalFinancialProof,
  sourceOperation,
} from "./erasure-suppression.test-fixture";
import { withManualAuthoring } from "./manual-authoring.test-fixture";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";
import {
  authorized,
  configureDefaultDeliveryWorkflow,
  executor,
} from "./planning-default-delivery.test-fixture";
import { financialSnapshot } from "./planning-invalidation-retry.test-fixture";
import {
  pilotQueryFixture,
  retainedQueryProof,
} from "./terminal-query-retention.test-fixture";

const bound = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  clerkUserId: "",
  errors: [] as string[],
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb() {
    if (!bound.db) throw Error("owned_content_retention_database_required");
    return new Proxy(bound.db, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (key !== "transaction") return value;
        return (...args: unknown[]) =>
          (Reflect.apply(value, target, args) as Promise<unknown>).catch(
            (error: unknown) => {
              const e = error as {
                message?: string;
                cause?: { message?: string; code?: string };
              };
              bound.errors.push(`${e.message} ${e.cause?.message}`);
              console.info(
                "RETENTION actual transaction error",
                JSON.stringify({ message: e.message, cause: e.cause }),
              );
              throw error;
            },
          );
      },
    });
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: bound.clerkUserId,
    sessionId: "owned-content-retention-session",
  }),
}));
const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw Error("explicit_content_retention_native_URL_required");
const native = url ? describe : describe.skip;
native("bounded content expiry and proof-aware ordinary receipts", () => {
  let h: ResearchFixture;
  let providerCalls = 0;
  beforeEach(async () => {
    if (!url) throw Error("explicit_URL");
    h = await openResearchFixture(url);
    bound.db = h.db;
    await configureDefaultDeliveryWorkflow();
    vi.stubEnv(
      "INTELLIGENCE_IDEMPOTENCY_HMAC_KEY",
      "owned-content-retention-digest-secret-000000000000000000",
    );
    bound.errors = [];
    providerCalls = 0;
    vi.stubGlobal("fetch", async () => {
      providerCalls++;
      throw Error("Unexpected external HTTP in content retention maintenance");
    });
  }, 120000);
  afterEach(async () => {
    bound.db = undefined;
    if (h) await h.close();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }, 30000);
  async function worker(maxOutbox = 25, expectedStatus = 200) {
    const { POST } = await import(
      "@/app/api/intelligence/internal/worker/route"
    );
    const response = await POST(
      new Request("http://127.0.0.1:1/api/intelligence/internal/worker", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
        },
        body: JSON.stringify({ maxJobs: 1, maxOutbox, maxRuntimeMs: 30000 }),
      }),
    );
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(expectedStatus);
    return body.data;
  }
  async function maintain(
    tx: Parameters<Parameters<ResearchFixture["db"]["transaction"]>[0]>[0],
    shouldContinue = () => true,
  ) {
    return h.repo.expireRetainedContent(executor(tx), {
      shouldContinue() {
        assertServiceCapability(h.cap, "intelligence.jobs.run");
        return shouldContinue();
      },
      async onExpired(workspaceId, id, kind) {
        await appendAudit(tx, {
          workspaceId: workspaceId as never,
          actorUserId: null,
          actorKind: "system",
          action:
            kind === "evidence"
              ? "intelligence.evidence.content_expired"
              : "intelligence.insight.content_expired",
          targetType: kind,
          targetId: id,
          metadata: { outcome: "redacted" },
        });
      },
    });
  }
  it("expires all source revisions at oldest retained capture plus365 despite a fresh correction and real Planning references", async () => {
    const f = await retainedContentFixture(h);
    await worker();
    const receipts =
      await h.client`SELECT r.id FROM planning_intelligence_invalidation_receipts r JOIN intelligence_invalidation_outbox o ON o.id=r.event_id AND o.workspace_id=r.workspace_id WHERE o.workspace_id=${f.workspaceId} AND o.acknowledged_at IS NOT NULL`;
    expect(receipts.length).toBeGreaterThan(0);
    await h.client`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidence} AND revision=1`;
    const [before] =
      await h.client`SELECT min(captured_at)<CURRENT_TIMESTAMP-interval '365 days' AS oldest_expired,max(captured_at)>CURRENT_TIMESTAMP-interval '1 day' AS latest_fresh FROM intelligence_evidence_revisions WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidence}`;
    expect(before).toMatchObject({ oldest_expired: true, latest_fresh: true });
    await worker(0);
    expect(
      await h.client`SELECT evidence_id FROM intelligence_evidence_erasures WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidence}`,
    ).toHaveLength(1);
    expect(
      (
        await h.client`SELECT * FROM intelligence_erasure_tombstones WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidence}`
      ).length,
    ).toBeGreaterThan(0);
    const pending =
      await h.client`SELECT id FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidence} AND event_type='redacted' AND acknowledged_at IS NULL`;
    expect(pending).toHaveLength(1);
    await worker();
    expect(
      await h.client`SELECT r.id FROM planning_intelligence_invalidation_receipts r JOIN intelligence_invalidation_outbox o ON o.id=r.event_id AND o.workspace_id=r.workspace_id WHERE o.id=${pending[0].id} AND o.acknowledged_at IS NOT NULL AND o.consumer_receipt_id=r.id::text`,
    ).toHaveLength(1);
    await expect(
      authorized(h, f.owner, (tx) =>
        h.repo.createManualEvidence(executor(tx), f.workspaceId, {
          excerpt: "Private cited observation; never copy into a campaign",
        }),
      ),
    ).rejects.toThrow();
    const after =
      await h.client`SELECT excerpt,payload,reference_url FROM intelligence_evidence_revisions WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidence} ORDER BY revision`;
    expect(after.map((r) => r.excerpt)).toEqual([null, null]);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("refuses an already expired draft before recording acceptance", async () => {
    const f = await independentInsightFixture(h);
    await h.client`UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE workspace_id=${f.workspaceId} AND id=${f.insightId}`;
    await expect(
      authorized(h, f.owner, (tx) =>
        h.repo.acceptInsight(executor(tx), f.workspaceId, f.insightId, 1),
      ),
    ).rejects.toThrow("content_retention_due");
    const [unchanged] =
      await h.client`SELECT version,status FROM intelligence_insights WHERE workspace_id=${f.workspaceId} AND id=${f.insightId}`;
    expect(unchanged).toMatchObject({ version: 1, status: "draft" });
    expect(providerCalls).toBe(0);
  }, 60000);
  it("expires independent insight by created_at despite a fresh accept and preserves its fresh cited evidence", async () => {
    const f = await independentInsightFixture(h);
    await authorized(h, f.owner, (tx) =>
      h.repo.acceptInsight(executor(tx), f.workspaceId, f.insightId, 1),
    );
    // Simulate crossing the boundary after acceptance. Its recent update
    // must not postpone removal of the older content.
    await h.client`UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE workspace_id=${f.workspaceId} AND id=${f.insightId}`;
    await worker();
    const [after] =
      await h.client`SELECT title,body FROM intelligence_insights WHERE workspace_id=${f.workspaceId} AND id=${f.insightId}`;
    expect(after).toMatchObject({ title: "Redacted", body: "" });
    expect(
      (
        await h.client`SELECT redacted_at FROM intelligence_evidence WHERE workspace_id=${f.workspaceId} AND id=${f.evidenceId}`
      )[0].redacted_at,
    ).toBeNull();
    expect(providerCalls).toBe(0);
  }, 60000);
  it("removes an actually produced ordinary evidence receipt after24h without deleting its fresh source", async () => {
    const f = await h.ownerFixture();
    bound.clerkUserId = f.actor.clerkUserId;
    const receipt = await createOrdinaryReceipt(f.workspaceId);
    expect(
      await h.client`SELECT * FROM intelligence_mutation_receipts WHERE workspace_id=${f.workspaceId} AND operation='evidence.create' AND key=${receipt.key}`,
    ).toHaveLength(1);
    await h.client`UPDATE intelligence_mutation_receipts SET expires_at=CURRENT_TIMESTAMP-interval '1 second' WHERE workspace_id=${f.workspaceId} AND operation='evidence.create' AND key=${receipt.key}`;
    await worker();
    expect(
      await h.client`SELECT * FROM intelligence_mutation_receipts WHERE workspace_id=${f.workspaceId} AND operation='evidence.create' AND key=${receipt.key}`,
    ).toHaveLength(0);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("uses exact stable365day boundaries and does not let deadline false mutate content", async () => {
    const f = await simpleContent(h),
      edge = await simpleContent(h, f),
      older = await simpleContent(h, f);
    await h.db.transaction(async (tx) => {
      await tx.execute(
        sql`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days'+interval '1 microsecond' WHERE workspace_id=${f.workspaceId}::uuid AND evidence_id=${f.evidenceId}::uuid`,
      );
      await tx.execute(
        sql`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days' WHERE workspace_id=${edge.workspaceId}::uuid AND evidence_id=${edge.evidenceId}::uuid`,
      );
      await tx.execute(
        sql`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days'-interval '1 microsecond' WHERE workspace_id=${older.workspaceId}::uuid AND evidence_id=${older.evidenceId}::uuid`,
      );
      expect(
        await h.repo.expiredRetainedContentSummary(executor(tx)),
      ).toMatchObject({ expiredEvidencePending: 2 });
      expect(await maintain(tx, () => false)).toEqual({
        evidenceExpired: 0,
        insightsExpired: 0,
      });
      expect(await maintain(tx)).toEqual({
        evidenceExpired: 2,
        insightsExpired: 0,
      });
      expect(
        await h.repo.expiredRetainedContentSummary(executor(tx)),
      ).toMatchObject({ expiredEvidencePending: 0 });
    });
    expect(
      (
        await h.client`SELECT redacted_at FROM intelligence_evidence WHERE id=${f.evidenceId}`
      )[0].redacted_at,
    ).toBeNull();
    expect(providerCalls).toBe(0);
  }, 60000);
  it("rolls back the whole batch after its second real expiry audit fails then retries and reconstructs without duplicate erasure", async () => {
    const first = await simpleContent(h),
      second = await simpleContent(h, first);
    await h.client`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '366 days' WHERE workspace_id=${first.workspaceId}`;
    const proof = await financialSnapshot(h);
    await h.client.unsafe(
      `CREATE FUNCTION retention_audit_fault() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE n integer; BEGIN IF NEW.workspace_id='${first.workspaceId}'::uuid AND NEW.action='intelligence.evidence.content_expired' THEN SELECT count(*) INTO n FROM identity_audit_events WHERE workspace_id=NEW.workspace_id AND action=NEW.action; IF n=1 THEN RAISE EXCEPTION 'controlled_retention_second_audit_fault'; END IF; END IF; RETURN NEW; END $$; CREATE TRIGGER retention_audit_fault BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION retention_audit_fault();`,
    );
    await worker(0, 500);
    expect(
      bound.errors.some((e) =>
        e.includes("controlled_retention_second_audit_fault"),
      ),
    ).toBe(true);
    expect(
      await h.client`SELECT evidence_id FROM intelligence_evidence_erasures`,
    ).toHaveLength(0);
    expect(
      await h.client`SELECT id FROM intelligence_evidence WHERE redacted_at IS NOT NULL`,
    ).toHaveLength(0);
    expect(await financialSnapshot(h)).toEqual(proof);
    await h.client.unsafe(
      "DROP TRIGGER retention_audit_fault ON identity_audit_events; DROP FUNCTION retention_audit_fault();",
    );
    await worker(0);
    expect(
      await h.client`SELECT evidence_id FROM intelligence_evidence_erasures`,
    ).toHaveLength(2);
    const coverage = [
      ...(await h.client`SELECT to_jsonb(e) AS value FROM intelligence_evidence_erasures e ORDER BY workspace_id,evidence_id`),
    ];
    vi.resetModules();
    await worker();
    expect([
      ...(await h.client`SELECT to_jsonb(e) AS value FROM intelligence_evidence_erasures e ORDER BY workspace_id,evidence_id`),
    ]).toEqual(coverage);
    expect(providerCalls).toBe(0);
    expect(second.evidenceId).not.toBe(first.evidenceId);
  }, 60000);
  it("keeps missing-active-key work pending and runs under genuine maintenance authority after original owner departure", async () => {
    const f = await simpleContent(h);
    await h.client`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '366 days' WHERE workspace_id=${f.workspaceId}`;
    const key = process.env.INTELLIGENCE_ERASURE_HMAC_KEYRING;
    vi.stubEnv("INTELLIGENCE_ERASURE_HMAC_KEYRING", "");
    expect(await worker(0)).toMatchObject({
      evidenceExpired: 0,
      expiredEvidencePending: 1,
      continuation: true,
    });
    expect(
      await h.client`SELECT evidence_id FROM intelligence_evidence_erasures`,
    ).toHaveLength(0);
    const successor = await h.ownerFixture();
    await h.client.begin(async (tx) => {
      await tx`SELECT id FROM identity_workspaces WHERE id=${f.workspaceId} FOR UPDATE`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${successor.actor.userId})`;
      await tx`UPDATE identity_workspaces SET owner_user_id=${successor.actor.userId} WHERE id=${f.workspaceId}`;
      await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.workspaceId} AND user_id=${f.actor.userId}`;
    });
    vi.stubEnv("INTELLIGENCE_ERASURE_HMAC_KEYRING", key);
    vi.stubEnv("INTERNAL_JOB_SCOPES", "publishing.jobs.run");
    await worker(0, 403);
    expect(
      await h.client`SELECT evidence_id FROM intelligence_evidence_erasures`,
    ).toHaveLength(0);
    vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
    await worker();
    expect(
      await h.client`SELECT evidence_id FROM intelligence_evidence_erasures WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(1);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("skips an actually locked workspace and preserves pending work until release", async () => {
    const busy = await simpleContent(h),
      ready = await simpleContent(h);
    await h.client`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '366 days'`;
    let release!: () => void, locked!: () => void;
    const barrier = new Promise<void>((r) => {
        locked = r;
      }),
      gate = new Promise<void>((r) => {
        release = r;
      });
    const holder = h.client.begin(async (tx) => {
      await tx`SELECT id FROM identity_workspaces WHERE id=${busy.workspaceId} FOR UPDATE`;
      locked();
      await gate;
    });
    try {
      await barrier;
      await worker(0);
      expect(
        (
          await h.client`SELECT redacted_at FROM intelligence_evidence WHERE id=${busy.evidenceId}`
        )[0].redacted_at,
      ).toBeNull();
      expect(
        (
          await h.client`SELECT redacted_at FROM intelligence_evidence WHERE id=${ready.evidenceId}`
        )[0].redacted_at,
      ).not.toBeNull();
    } finally {
      release();
      await holder;
    }
    await worker();
    expect(
      (
        await h.client`SELECT redacted_at FROM intelligence_evidence WHERE id=${busy.evidenceId}`
      )[0].redacted_at,
    ).not.toBeNull();
    expect(providerCalls).toBe(0);
  }, 60000);
  it("deletes ordinary expiry but retains actual competitor original receipt and unknown Pilot research family/replay", async () => {
    const original = await actualCompetitorOriginal(h, (id) => {
      bound.clerkUserId = id;
    });
    const { DELETE } = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/competitors/[competitorId]/route"
    );
    const archiveKey = randomUUID();
    const [competitor] =
      await h.client`SELECT id,version FROM intelligence_competitors WHERE workspace_id=${original.workspaceId}`;
    const archive = () =>
      DELETE(
        new Request(
          `http://127.0.0.1:1/api/intelligence/workspaces/${original.workspaceId}/competitors/${competitor.id}`,
          {
            method: "DELETE",
            headers: {
              origin: "http://127.0.0.1:1",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              "idempotency-key": archiveKey,
            },
            body: JSON.stringify({ expectedVersion: competitor.version }),
          },
        ),
        {
          params: Promise.resolve({
            workspaceId: original.workspaceId,
            competitorId: competitor.id,
          }),
        },
      );
    const archived = await archive();
    expect(archived.status).toBeLessThan(300);
    const unknown = await pilotQueryFixture(h, "unknown");
    expect(unknown.calls()).toBe(1);
    await h.client`UPDATE intelligence_mutation_receipts SET expires_at=CURRENT_TIMESTAMP-interval '1 second'`;
    const before = [
        ...(await h.client`SELECT to_jsonb(r) AS value FROM intelligence_mutation_receipts r WHERE operation IN ('competitor.create','competitor.archive','research.create') ORDER BY workspace_id,actor_id,operation,key`),
      ],
      financial = await financialSnapshot(h),
      family = await retainedQueryProof(h);
    expect(before).toHaveLength(3);
    await worker();
    expect([
      ...(await h.client`SELECT to_jsonb(r) AS value FROM intelligence_mutation_receipts r WHERE operation IN ('competitor.create','competitor.archive','research.create') ORDER BY workspace_id,actor_id,operation,key`),
    ]).toEqual(before);
    bound.clerkUserId = original.actor.clerkUserId;
    const replay = await original.invoke();
    expect(replay.status).toBeLessThan(300);
    const replayed = await replay.json();
    expect(replayed.data.id).toBe(competitor.id);
    expect(replayed.data.archivedAt).not.toBeNull();
    expect((await archive()).status).toBeLessThan(300);
    expect((await unknown.accept()).id).toBe(unknown.jobId);
    expect(unknown.calls()).toBe(1);
    expect(await financialSnapshot(h)).toEqual(financial);
    expect(await retainedQueryProof(h)).toEqual(family);
  }, 60000);
  it("caps content and ordinary receipt maintenance at ten independently then reports real pending continuation", async () => {
    const f = await h.ownerFixture();
    bound.clerkUserId = f.actor.clerkUserId;
    for (let i = 0; i < 11; i++) {
      await simpleContent(h, f);
      await createOrdinaryReceipt(f.workspaceId);
    }
    await h.client`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '366 days' WHERE workspace_id=${f.workspaceId}`;
    await h.client`UPDATE intelligence_mutation_receipts SET expires_at=CURRENT_TIMESTAMP-interval '1 second' WHERE workspace_id=${f.workspaceId}`;
    const first = await worker(0);
    expect(first).toMatchObject({
      evidenceExpired: 10,
      ordinaryReceiptsCleared: 10,
      expiredEvidencePending: 12,
      expiredOrdinaryReceiptsPending: 1,
      continuation: true,
    });
    expect(
      await h.client`SELECT evidence_id FROM intelligence_evidence_erasures WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(10);
    await worker(0);
    await worker(0);
    expect(
      await h.client`SELECT id FROM intelligence_evidence WHERE workspace_id=${f.workspaceId} AND redacted_at IS NULL`,
    ).toHaveLength(0);
    expect(
      await h.client`SELECT * FROM intelligence_mutation_receipts WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(0);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("uses stable exact insight365 and ordinaryreceipt expiry boundary independently of fresh status clock", async () => {
    const before = await independentInsightFixture(h),
      edge = await independentInsightFixture(h),
      older = await independentInsightFixture(h);
    bound.clerkUserId = before.actor.clerkUserId;
    const futureReceipt = await createOrdinaryReceipt(before.workspaceId),
      dueReceipt = await createOrdinaryReceipt(before.workspaceId);
    await h.db.transaction(async (tx) => {
      await tx.execute(
        sql`UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '365 days'+interval '1 microsecond' WHERE id=${before.insightId}::uuid`,
      );
      await tx.execute(
        sql`UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '365 days' WHERE id=${edge.insightId}::uuid`,
      );
      await tx.execute(
        sql`UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '365 days'-interval '1 microsecond' WHERE id=${older.insightId}::uuid`,
      );
      await tx.execute(
        sql`UPDATE intelligence_mutation_receipts SET expires_at=CURRENT_TIMESTAMP+interval '1 microsecond' WHERE key=${futureReceipt.key}`,
      );
      await tx.execute(
        sql`UPDATE intelligence_mutation_receipts SET expires_at=CURRENT_TIMESTAMP WHERE key=${dueReceipt.key}`,
      );
      expect(
        await h.repo.expiredRetainedContentSummary(executor(tx)),
      ).toMatchObject({ expiredInsightsPending: 2 });
      expect(await maintain(tx)).toEqual({
        evidenceExpired: 0,
        insightsExpired: 2,
      });
      expect(await h.repo.expiredOrdinaryReceiptCount(executor(tx))).toBe(1);
      expect(
        await h.repo.clearExpiredOrdinaryReceipts(executor(tx), {
          shouldContinue: () => true,
          onCleared: async (ws) => {
            await appendAudit(tx, {
              workspaceId: ws as never,
              actorUserId: null,
              actorKind: "system",
              action: "intelligence.receipt.expired",
              targetType: "workspace",
              targetId: ws,
              metadata: { outcome: "cleared" },
            });
          },
        }),
      ).toBe(1);
      expect(await h.repo.expiredOrdinaryReceiptCount(executor(tx))).toBe(0);
    });
    expect(
      (
        await h.client`SELECT status FROM intelligence_insights WHERE id=${before.insightId}`
      )[0].status,
    ).toBe("draft");
    expect(
      await h.client`SELECT * FROM intelligence_mutation_receipts WHERE key=${futureReceipt.key}`,
    ).toHaveLength(1);
    expect(
      await h.client`SELECT * FROM intelligence_mutation_receipts WHERE key=${dueReceipt.key}`,
    ).toHaveLength(0);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("missing active erasure key leaves expired content pending but cannot block actual original unknown cancellation maintenance", async () => {
    const evidence = await simpleContent(h),
      unknown = await pilotQueryFixture(h, "unknown");
    expect(unknown.calls()).toBe(1);
    bound.clerkUserId = unknown.actor.clerkUserId;
    const { POST } = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/research-jobs/[jobId]/route"
    );
    const response = await POST(
      new Request(
        `http://127.0.0.1:1/api/intelligence/workspaces/${unknown.workspaceId}/research-jobs/${unknown.jobId}`,
        {
          method: "POST",
          headers: {
            origin: "http://127.0.0.1:1",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "idempotency-key": "owned-retention-cancel-unknown-key",
          },
          body: JSON.stringify({ action: "cancel" }),
        },
      ),
      {
        params: Promise.resolve({
          workspaceId: unknown.workspaceId,
          jobId: unknown.jobId,
        }),
      },
    );
    expect(response.status).toBeLessThan(300);
    const [original] =
      await h.client`SELECT j.state,o.cancel_requested_at,l.held::text,l.committed::text,l.released::text FROM intelligence_research_jobs j JOIN intelligence_pilot_research_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id JOIN billing_pilot_reservation_lines l ON l.reservation_id=o.reservation_id WHERE j.id=${unknown.jobId}`;
    expect(original).toMatchObject({
      state: "running",
      held: "1",
      committed: "0",
      released: "0",
    });
    expect(original.cancel_requested_at).not.toBeNull();
    await h.client`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '366 days' WHERE workspace_id=${evidence.workspaceId}`;
    vi.stubEnv("INTELLIGENCE_ERASURE_HMAC_KEYRING", "");
    const financial = await financialSnapshot(h);
    await worker(0);
    const [after] =
      await h.client`SELECT j.state,j.billing_state,o.final_revision_id,l.held::text,l.committed::text,l.released::text FROM intelligence_research_jobs j JOIN intelligence_pilot_research_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id JOIN billing_pilot_reservation_lines l ON l.reservation_id=o.reservation_id WHERE j.id=${unknown.jobId}`;
    expect(after).toMatchObject({
      state: "cancelled",
      billing_state: "unknown",
      final_revision_id: null,
      held: "1",
      committed: "0",
      released: "0",
    });
    expect(await financialSnapshot(h)).toEqual(financial);
    expect(unknown.calls()).toBe(1);
    expect(providerCalls).toBe(0);
    expect(
      (
        await h.client`SELECT redacted_at FROM intelligence_evidence WHERE id=${evidence.evidenceId}`
      )[0].redacted_at,
    ).toBeNull();
  }, 60000);
  it("expires a genuinely captured provider source through all-query erasure and suppresses new-key ingestion without changing capture proof", async () => {
    const source = {
      id: "actual-retention-source",
      url: "https://retention-provider.invalid/one",
      title: "Owned provider title",
      content: "Actual controlled provider retained content",
    };
    const f = await capturedSource(h, source),
      proof = await originalFinancialProof(h, f.jobId);
    expect(f.calls()).toBe(1);
    await h.client`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '366 days' WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidenceId}`;
    await worker();
    expect(await originalFinancialProof(h, f.jobId)).toEqual(proof);
    expect(
      (
        await h.client`SELECT input_refs FROM intelligence_research_jobs WHERE id=${f.jobId}`
      )[0].input_refs,
    ).toEqual([]);
    const again = await sourceOperation(h, source, f);
    expect(await again.run()).toEqual({
      state: "settled",
      jobId: again.jobId,
      decision: "release",
    });
    expect(again.calls()).toBe(1);
    expect(
      await h.client`SELECT * FROM intelligence_research_deliveries WHERE job_id=${again.jobId}`,
    ).toHaveLength(0);
    expect(await originalFinancialProof(h, f.jobId)).toEqual(proof);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("redacts an independent insight own fresh receipt before its24h expiry without erasing fresh evidence", async () => {
    const f = await simpleContent(h);
    bound.clerkUserId = f.actor.clerkUserId;
    const { POST } = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/insights/route"
    );
    const key = randomUUID();
    const result = await withManualAuthoring(() =>
      POST(
        new Request(
          `http://127.0.0.1:1/api/intelligence/workspaces/${f.workspaceId}/insights`,
          {
            method: "POST",
            headers: {
              origin: "http://127.0.0.1:1",
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
              "idempotency-key": key,
            },
            body: JSON.stringify({
              kind: "customer",
              title: "Original independent text",
              body: "Original independent body",
              sources: [{ evidenceId: f.evidenceId, revision: 1 }],
            }),
          },
        ),
        { params: Promise.resolve({ workspaceId: f.workspaceId }) },
      ),
    );
    const body = await result.json();
    expect(result.status, JSON.stringify(body)).toBeLessThan(300);
    const [insight] =
      await h.client`SELECT id FROM intelligence_insights WHERE workspace_id=${f.workspaceId}`;
    await h.client`UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '366 days' WHERE workspace_id=${f.workspaceId} AND id=${insight.id}`;
    const [before] =
      await h.client`SELECT expires_at>CURRENT_TIMESTAMP AS fresh,state FROM intelligence_mutation_receipts WHERE workspace_id=${f.workspaceId} AND key=${key}`;
    expect(before).toEqual({ fresh: true, state: "committed" });
    await worker();
    expect(
      (
        await h.client`SELECT state,input_digest,result FROM intelligence_mutation_receipts WHERE workspace_id=${f.workspaceId} AND key=${key}`
      )[0],
    ).toEqual({ state: "scrubbed", input_digest: null, result: null });
    expect(
      (
        await h.client`SELECT redacted_at FROM intelligence_evidence WHERE id=${f.evidenceId}`
      )[0].redacted_at,
    ).toBeNull();
    expect(providerCalls).toBe(0);
  }, 60000);
});
