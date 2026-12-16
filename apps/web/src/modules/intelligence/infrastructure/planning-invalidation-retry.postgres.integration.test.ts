import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";
import {
  authorized,
  configureDefaultDeliveryWorkflow,
  executor,
  seed,
} from "./planning-default-delivery.test-fixture";
import { deliverPlanningInvalidation } from "./planning-invalidation-coordinator";
import {
  correctionFixture,
  financialSnapshot,
  installAckFault,
  snapshotResearchData,
  sourceFixture,
  uncertainResearchFixture,
} from "./planning-invalidation-retry.test-fixture";

const bound = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  clerkUserId: "",
}));
vi.mock("server-only", () => ({}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: bound.clerkUserId,
    sessionId: "owned-retry-native",
  }),
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getDb() {
    if (!bound.db) throw Error("missing owned retry database");
    return bound.db;
  },
}));
const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw Error("explicit retry native database URL required");
const native = url ? describe : describe.skip;
native("persisted invalidation retry and truthful redaction reporting", () => {
  let h: ResearchFixture;
  let providerCalls = 0;
  beforeEach(async () => {
    if (!url) throw Error("explicit URL");
    h = await openResearchFixture(url);
    bound.db = h.db;
    providerCalls = 0;
    await configureDefaultDeliveryWorkflow();
    vi.stubEnv(
      "INTELLIGENCE_IDEMPOTENCY_HMAC_KEY",
      "owned-retry-reporting-test-secret-000000000000000000000000",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        providerCalls++;
        throw Error("Unexpected provider HTTP during retained-event recovery");
      }),
    );
  }, 120000);
  afterEach(async () => {
    bound.db = undefined;
    if (h) await h.close();
    vi.unstubAllGlobals();
  }, 30000);
  async function worker(maxOutbox = 25) {
    const { POST } = await import(
      "@/app/api/intelligence/internal/worker/route"
    );
    const r = await POST(
      new Request("http://127.0.0.1:1/api/intelligence/internal/worker", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
        },
        body: JSON.stringify({ maxJobs: 1, maxOutbox, maxRuntimeMs: 30000 }),
      }),
    );
    const body = await r.json();
    expect(r.status, JSON.stringify(body)).toBe(200);
    return body.data;
  }
  async function redact(
    f: Awaited<ReturnType<typeof sourceFixture>>,
    key = randomUUID(),
  ) {
    bound.clerkUserId = f.actor.clerkUserId;
    const { DELETE } = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/evidence/[evidenceId]/route"
    );
    const response = await DELETE(
      new Request(
        `http://127.0.0.1:1/api/intelligence/workspaces/${f.workspaceId}/evidence/${f.evidence}`,
        {
          method: "DELETE",
          headers: {
            "Content-Type": "application/json",
            Origin: "http://127.0.0.1:1",
            "sec-fetch-site": "same-origin",
            "Idempotency-Key": key,
          },
          body: JSON.stringify({ expectedVersion: 1 }),
        },
      ),
      {
        params: Promise.resolve({
          workspaceId: f.workspaceId,
          evidenceId: f.evidence,
        }),
      },
    );
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    return body.data;
  }
  it("mounted redaction reports committed local completion and actual pending destinations", async () => {
    const f = await sourceFixture(h);
    expect(await redact(f)).toMatchObject({
      id: f.evidence,
      redacted: true,
      localComplete: true,
      pendingDestinations: ["planning"],
    });
    expect(providerCalls).toBe(0);
  }, 60000);
  it("actual failed delivery is not retried by an immediate reconstructed default pass", async () => {
    const f = await correctionFixture(h),
      drop = await installAckFault(h, f.workspaceId);
    try {
      expect((await worker()).outboxDelivered).toBe(0);
      const [first] =
        await h.client`SELECT attempts FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId}`;
      expect(first.attempts).toBe(1);
      vi.resetModules();
      expect((await worker()).outboxDelivered).toBe(0);
      const [again] =
        await h.client`SELECT attempts FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId}`;
      expect(again.attempts).toBe(1);
    } finally {
      await drop();
    }
    expect(providerCalls).toBe(0);
  }, 60000);
  it("caps actual owning deliveries at ten per pass even when maxOutbox is25", async () => {
    const f = await h.ownerFixture();
    for (let n = 0; n < 11; n++) {
      const e = await authorized(h, f.owner, (tx) =>
        h.repo.createManualEvidence(executor(tx), f.workspaceId, {
          excerpt: `Original bounded correction ${n}`,
        }),
      );
      await authorized(h, f.owner, (tx) =>
        h.repo.correctManualEvidence(
          executor(tx),
          f.workspaceId,
          String(e.id),
          1,
          { excerpt: `Correction ${n}` },
        ),
      );
    }
    expect(await worker(25)).toMatchObject({
      outboxDelivered: 10,
      outboxPending: 1,
      continuation: true,
    });
    expect(providerCalls).toBe(0);
  }, 60000);
  it("uses persisted exact transaction-clock due boundaries and bounded exponential schedule", async () => {
    const f = await correctionFixture(h),
      [event] =
        await h.client`SELECT id FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId}`;
    await h.db.transaction(async (tx) => {
      await tx.execute(
        sql`UPDATE intelligence_invalidation_outbox SET next_attempt_at=CURRENT_TIMESTAMP+interval '1 microsecond' WHERE id=${event.id}::uuid`,
      );
      expect(
        (await h.repo.pendingInvalidations(executor(tx), 25)).map((x) => x.id),
      ).not.toContain(event.id);
      await tx.execute(
        sql`UPDATE intelligence_invalidation_outbox SET next_attempt_at=CURRENT_TIMESTAMP WHERE id=${event.id}::uuid`,
      );
      expect(
        (await h.repo.pendingInvalidations(executor(tx), 25)).map((x) => x.id),
      ).toContain(event.id);
      await tx.execute(
        sql`UPDATE intelligence_invalidation_outbox SET next_attempt_at=CURRENT_TIMESTAMP-interval '1 microsecond' WHERE id=${event.id}::uuid`,
      );
      expect(
        (await h.repo.pendingInvalidations(executor(tx), 25)).map((x) => x.id),
      ).toContain(event.id);
      for (const [attempts, seconds] of [
        [0, 5],
        [1, 10],
        [2, 20],
        [9, 2560],
        [10, 3600],
        [11, 3600],
        [2147483646, 3600],
      ]) {
        await tx.execute(
          sql`UPDATE intelligence_invalidation_outbox SET attempts=${attempts} WHERE id=${event.id}::uuid`,
        );
        await h.repo.recordPlanningInvalidationFailure(
          executor(tx),
          f.workspaceId,
          String(event.id),
        );
        const [row] = await h.repo.raw(
          executor(tx),
          sql`SELECT attempts,safe_error,EXTRACT(EPOCH FROM (next_attempt_at-CURRENT_TIMESTAMP))::int AS delay FROM intelligence_invalidation_outbox WHERE id=${event.id}::uuid`,
        );
        expect(row).toEqual({
          attempts: attempts + 1,
          safe_error: "planning_invalidation_delivery_failed",
          delay: seconds,
        });
      }
    });
    expect(providerCalls).toBe(0);
  }, 60000);
  it("reports all retained pending age while due Planning selection excludes notdue and unsupported", async () => {
    const f = await sourceFixture(h);
    const older = randomUUID(),
      edge = randomUUID(),
      fresh = randomUUID();
    await h.client.begin(async (tx) => {
      await tx`INSERT INTO intelligence_workspace_state(workspace_id) VALUES(${f.workspaceId}) ON CONFLICT DO NOTHING`;
      await tx`INSERT INTO intelligence_invalidation_outbox(id,workspace_id,generation,event_protocol,event_type,evidence_id,destination,created_at,next_attempt_at) VALUES(${older},${f.workspaceId},1,'research_use_v1','corrected',${f.evidence},'unsupported-native',CURRENT_TIMESTAMP-interval '25 hours',CURRENT_TIMESTAMP),(${edge},${f.workspaceId},1,'research_use_v1','corrected',${f.evidence},'planning',CURRENT_TIMESTAMP-interval '24 hours',CURRENT_TIMESTAMP+interval '1 hour'),(${fresh},${f.workspaceId},1,'research_use_v1','corrected',${f.evidence},'planning',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`;
    });
    const result = await worker(0);
    expect(result).toMatchObject({
      outboxDelivered: 0,
      outboxPending: 3,
      outboxDue: 1,
      outboxOverdue: 2,
      continuation: true,
    });
    expect(result.outboxOldestPendingAgeSeconds).toBeGreaterThanOrEqual(90000);
    expect(result.outboxOldestPendingAgeSeconds).toBeLessThan(90030);
    expect(
      Object.values(result).every(
        (value) => typeof value === "number" || typeof value === "boolean",
      ),
    ).toBe(true);
    expect(JSON.stringify(Object.values(result))).not.toMatch(
      /private source|unsupported-native|http|excerpt|evidence/,
    );
    expect(await worker(25)).toMatchObject({
      outboxDelivered: 1,
      outboxPending: 2,
      outboxDue: 0,
      outboxOverdue: 2,
      continuation: true,
    });
    const [pending] =
      await h.client`SELECT count(*)::int AS n FROM intelligence_invalidation_outbox WHERE acknowledged_at IS NULL`;
    expect(pending.n).toBe(2);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("redaction replay reports current related destinations without another scrub or event", async () => {
    const f = await sourceFixture(h),
      key = randomUUID();
    expect(await redact(f, key)).toMatchObject({
      localComplete: true,
      pendingDestinations: ["planning"],
    });
    const snapshot = async () => {
      const [r] =
        await h.client`SELECT (SELECT to_jsonb(e) FROM intelligence_evidence e WHERE e.workspace_id=${f.workspaceId} AND e.id=${f.evidence}) AS evidence,(SELECT jsonb_agg(to_jsonb(r) ORDER BY revision) FROM intelligence_evidence_revisions r WHERE r.workspace_id=${f.workspaceId} AND r.evidence_id=${f.evidence}) AS revisions,(SELECT generation FROM intelligence_workspace_state WHERE workspace_id=${f.workspaceId}) AS generation,(SELECT count(*)::int FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId}) AS events,(SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${f.workspaceId} AND action='intelligence.evidence.redacted') AS audits`;
      return r;
    };
    const before = await snapshot();
    expect(await redact(f, key)).toMatchObject({
      localComplete: true,
      pendingDestinations: ["planning"],
    });
    expect(await snapshot()).toEqual(before);
    expect((await worker()).outboxDelivered).toBe(1);
    expect(await redact(f, key)).toMatchObject({
      localComplete: true,
      pendingDestinations: [],
    });
    expect(await snapshot()).toEqual(before);
    const unrelated = await sourceFixture(h);
    await h.client`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_protocol,event_type,evidence_id,destination) SELECT workspace_id,generation,'research_use_v1','corrected',${unrelated.evidence},'unrelated-destination' FROM intelligence_workspace_state WHERE workspace_id=${unrelated.workspaceId}`;
    expect(await redact(f, key)).toMatchObject({
      localComplete: true,
      pendingDestinations: [],
    });
    expect(providerCalls).toBe(0);
  }, 60000);
  it("due retry survives original owner removal and real receipt-before-ACK rollback", async () => {
    const f = await correctionFixture(h),
      [event] =
        await h.client`SELECT id FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId}`,
      drop = await installAckFault(h, f.workspaceId);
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
      expect(await worker()).toMatchObject({
        outboxDelivered: 0,
        outboxPending: 1,
        outboxDue: 0,
      });
      expect(errors).toContainEqual(
        expect.objectContaining({
          code: "P0001",
          message: "owned_retry_ack_after_receipt_1",
        }),
      );
      const [rolled] =
        await h.client`SELECT acknowledged_at,consumer_receipt_id,(SELECT count(*)::int FROM planning_intelligence_invalidation_receipts WHERE event_id=${event.id}) AS receipts,(SELECT count(*)::int FROM identity_audit_events WHERE target_id=${event.id}::text AND action='intelligence.research.invalidation_delivered') AS audits FROM intelligence_invalidation_outbox WHERE id=${event.id}`;
      expect(rolled).toEqual({
        acknowledged_at: null,
        consumer_receipt_id: null,
        receipts: 0,
        audits: 0,
      });
    } finally {
      h.db.transaction = transaction;
      await drop();
    }
    const successor = await h.ownerFixture();
    await h.client.begin(async (tx) => {
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${successor.actor.userId})`;
      await tx`UPDATE identity_workspaces SET owner_user_id=${successor.actor.userId} WHERE id=${f.workspaceId}`;
      await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.workspaceId} AND user_id=${f.actor.userId}`;
      await tx`UPDATE intelligence_invalidation_outbox SET next_attempt_at=CURRENT_TIMESTAMP WHERE id=${event.id}`;
    });
    vi.resetModules();
    expect(await worker()).toMatchObject({
      outboxDelivered: 1,
      outboxPending: 0,
      outboxDue: 0,
      outboxOverdue: 0,
      outboxOldestPendingAgeSeconds: null,
    });
    expect(
      (
        await h.client`SELECT attempts,safe_error FROM intelligence_invalidation_outbox WHERE id=${event.id}`
      )[0],
    ).toEqual({ attempts: 2, safe_error: null });
    expect(providerCalls).toBe(0);
  }, 60000);

  it("populated actual32 to33 upgrade preserves genuine source events, receipts and all prior rows", async () => {
    await h.close();
    bound.db = undefined;
    if (!url) throw Error("explicit URL");
    h = await openResearchFixture(url, 32);
    bound.db = h.db;
    await configureDefaultDeliveryWorkflow();
    const completed = await correctionFixture(h),
      [doneEvent] =
        await h.client`SELECT id FROM intelligence_invalidation_outbox WHERE workspace_id=${completed.workspaceId}`;
    expect(
      await h.db.transaction((tx) =>
        deliverPlanningInvalidation(tx, h.cap, {
          workspaceId: completed.workspaceId,
          eventId: String(doneEvent.id),
        }),
      ),
    ).toBe(true);
    const pending = await correctionFixture(h);
    const redacted = await sourceFixture(h);
    await authorized(h, redacted.owner, (tx) =>
      h.repo.scrubEvidence(
        executor(tx),
        redacted.workspaceId,
        redacted.evidence,
        1,
      ),
    );
    const unsupported = randomUUID();
    await h.client`INSERT INTO intelligence_invalidation_outbox(id,workspace_id,generation,event_protocol,event_type,evidence_id,destination) SELECT ${unsupported},workspace_id,generation,'research_use_v1','corrected',${pending.evidence},'unsupported-retained' FROM intelligence_workspace_state WHERE workspace_id=${pending.workspaceId}`;
    const unknown = await uncertainResearchFixture(h);
    expect(unknown.outcome).toEqual({ state: "unknown", jobId: unknown.jobId });
    expect(unknown.calls()).toBe(1);
    const before = await snapshotResearchData(h);
    expect(Object.keys(before)).toHaveLength(241);
    expect(before.planning_intelligence_invalidation_receipts.count).toBe(1);
    expect(before.intelligence_invalidation_outbox.count).toBe(4);
    const ledger =
      await h.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`;
    expect(ledger).toHaveLength(32);
    const source = await readFile(
      new URL(
        "../../../../drizzle/0046_intelligence_invalidation_retry.sql",
        import.meta.url,
      ),
      "utf8",
    );
    expect(createHash("sha256").update(source).digest("hex")).toBe(
      "80bdbdfbd6f24390151a6693fb4c65908a0c69a7ac1a14d1ece8d597b81e2398",
    );
    await h.upgrade(33);
    expect(await snapshotResearchData(h)).toEqual(before);
    const after =
      await h.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`;
    expect(after).toHaveLength(33);
    expect([...after.slice(0, 32)]).toEqual([...ledger]);
    const [defaults] =
      await h.client`SELECT count(*)::int AS n,count(next_attempt_at)::int AS scheduled FROM intelligence_invalidation_outbox`;
    expect(defaults).toEqual({ n: 4, scheduled: 4 });
    await h.upgrade(33);
    expect(await snapshotResearchData(h)).toEqual(before);
    expect([
      ...(await h.client`SELECT id,hash,created_at::text AS created_at FROM __drizzle_migrations ORDER BY id`),
    ]).toEqual([...after]);
    if (process.env.W03_RETRY_EVIDENCE_DIRECTORY)
      await writeFile(
        `${process.env.W03_RETRY_EVIDENCE_DIRECTORY}/w03-retry-populated-upgrade.json`,
        `${JSON.stringify(
          {
            oldEntries: 32,
            newEntries: 33,
            tableCount: 241,
            eventCount: 4,
            actualReceiptCount: 1,
            actualUnknownJob: unknown.jobId,
            actualUnknownProviderCalls: unknown.calls(),
            sourceHash: createHash("sha256").update(source).digest("hex"),
            priorLedgerPreserved: true,
            rerunNoop: true,
            tableDigests: Object.fromEntries(
              Object.entries(before).map(([table, value]) => [
                table,
                {
                  count: value.count,
                  hash: createHash("sha256").update(value.body).digest("hex"),
                },
              ]),
            ),
            bounds:
              "Actual source correction/redaction and owning receipt; namespace-adapted real migrator, current row equality excludes only newly added next_attempt_at; root separately owns canonical CLI/parity.",
          },
          null,
          2,
        )}\n`,
      );
    expect(providerCalls).toBe(0);
  }, 60000);

  it("actual acknowledged delivery saturates an existing maximum attempt counter", async () => {
    const f = await correctionFixture(h);
    await h.client`UPDATE intelligence_invalidation_outbox SET attempts=2147483647 WHERE workspace_id=${f.workspaceId}`;
    const transaction = h.db.transaction.bind(h.db),
      codes: string[] = [];
    h.db.transaction = ((...args: Parameters<AppDb["transaction"]>) =>
      transaction(...args).catch((error) => {
        let x: unknown = error;
        const seen = new Set();
        while (x && typeof x === "object" && !seen.has(x)) {
          seen.add(x);
          if ("code" in x) codes.push(String(x.code));
          x = "cause" in x ? x.cause : null;
        }
        throw error;
      })) as AppDb["transaction"];
    let result: unknown;
    try {
      result = await worker();
    } finally {
      h.db.transaction = transaction;
    }
    console.info("ACTUAL ACK INTMAX RESULT", JSON.stringify({ codes, result }));
    expect(result).toMatchObject({ outboxDelivered: 1, outboxPending: 0 });
    expect(codes).not.toContain("22003");
    const [row] =
      await h.client`SELECT attempts,acknowledged_at,safe_error FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId}`;
    expect(row.attempts).toBe(2147483647);
    expect(row.acknowledged_at).not.toBeNull();
    expect(row.safe_error).toBeNull();
    expect(providerCalls).toBe(0);
  }, 60000);

  it("retry failure scheduling and successful recovery preserve a genuine unknown financial commitment", async () => {
    const prior = await uncertainResearchFixture(h);
    expect(prior.outcome).toEqual({ state: "unknown", jobId: prior.jobId });
    expect(prior.calls()).toBe(1);
    const [held] =
      await h.client`SELECT l.held::text,l.committed::text,l.released::text FROM billing_pilot_reservation_lines l JOIN intelligence_pilot_research_operations o ON o.reservation_id=l.reservation_id WHERE o.workspace_id=${prior.workspaceId} AND o.job_id=${prior.jobId}`;
    expect(held).toEqual({ held: "1", committed: "0", released: "0" });
    const f = await correctionFixture(h),
      drop = await installAckFault(h, f.workspaceId),
      before = await financialSnapshot(h),
      jobs =
        await h.client`SELECT to_jsonb(j) AS row FROM intelligence_research_jobs j WHERE workspace_id=${prior.workspaceId}`;
    try {
      expect(await worker()).toMatchObject({
        outboxDelivered: 0,
        outboxPending: 1,
        outboxDue: 0,
      });
      expect(await financialSnapshot(h)).toEqual(before);
    } finally {
      await drop();
    }
    await h.client`UPDATE intelligence_invalidation_outbox SET next_attempt_at=CURRENT_TIMESTAMP WHERE workspace_id=${f.workspaceId}`;
    expect(await worker()).toMatchObject({
      outboxDelivered: 1,
      outboxPending: 0,
    });
    expect(await financialSnapshot(h)).toEqual(before);
    expect(
      await h.client`SELECT to_jsonb(j) AS row FROM intelligence_research_jobs j WHERE workspace_id=${prior.workspaceId}`,
    ).toEqual(jobs);
    expect(prior.calls()).toBe(1);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("redaction pending destinations include actual retained insight/opportunity associations only", async () => {
    const f = await seed(h),
      unrelated = await authorized(h, f.owner, (tx) =>
        h.repo.createManualEvidence(executor(tx), f.workspaceId, {
          excerpt: "Unrelated same-workspace source",
        }),
      );
    await h.client`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_protocol,event_type,insight_id,destination) SELECT workspace_id,generation,'research_use_v1','invalidated',${f.insight},'creative' FROM intelligence_workspace_state WHERE workspace_id=${f.workspaceId}`;
    await h.client`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_protocol,event_type,opportunity_id,destination) SELECT workspace_id,generation,'research_use_v1','invalidated',${f.opportunity.id},'publishing' FROM intelligence_workspace_state WHERE workspace_id=${f.workspaceId}`;
    await h.client`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_protocol,event_type,evidence_id,destination) SELECT workspace_id,generation,'research_use_v1','corrected',${unrelated.id},'unrelated-native' FROM intelligence_workspace_state WHERE workspace_id=${f.workspaceId}`;
    const key = randomUUID();
    expect(await redact(f, key)).toMatchObject({
      localComplete: true,
      pendingDestinations: ["creative", "planning", "publishing"],
    });
    expect((await worker()).outboxDelivered).toBe(1);
    expect(await redact(f, key)).toMatchObject({
      localComplete: true,
      pendingDestinations: ["creative", "publishing"],
    });
    expect(providerCalls).toBe(0);
  }, 60000);
});
