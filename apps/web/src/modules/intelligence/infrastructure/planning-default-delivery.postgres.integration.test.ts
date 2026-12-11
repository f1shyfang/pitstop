import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import { verifyPlanningInvalidationReceipt } from "@/modules/planning/infrastructure/intelligence-invalidation";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import { admitPilotSourceResearch } from "./pilot-research-admission";
import { createPilotResearchExecutionService } from "./pilot-research-execution";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";
import {
  approve,
  authorized,
  configureDefaultDeliveryWorkflow,
  executor,
  link,
  review,
  seed,
} from "./planning-default-delivery.test-fixture";
import { deliverPlanningInvalidation } from "./planning-invalidation-coordinator";

const bound = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  clerkUserId: "",
}));
vi.mock("server-only", () => ({}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: bound.clerkUserId,
    sessionId: "owned-w03-default",
  }),
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getDb() {
    if (!bound.db) throw Error("missing owned W03 database");
    return bound.db;
  },
}));
const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw Error("explicit research database URL required");
const native = url ? describe : describe.skip;
native("default persisted Planning invalidation delivery", () => {
  let h: ResearchFixture;
  let providerCalls = 0;
  beforeEach(async () => {
    if (!url) throw Error("explicit research database URL required");
    h = await openResearchFixture(url);
    bound.db = h.db;
    providerCalls = 0;
    await configureDefaultDeliveryWorkflow();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        providerCalls++;
        throw Error("Unexpected provider HTTP in existing-event cleanup");
      }),
    );
  }, 120000);
  afterEach(async () => {
    bound.db = undefined;
    if (h) await h.close();
    vi.unstubAllGlobals();
  }, 30000);
  async function post(maxOutbox = 25) {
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
        body: JSON.stringify({ maxJobs: 1, maxOutbox, maxRuntimeMs: 30000 }),
      }),
    );
    const body = await response.json();
    expect(response.status, JSON.stringify(body)).toBe(200);
    return body.data;
  }
  it("mounted default worker delivers a real correction without injected Planning delivery", async () => {
    const f = await seed(h);
    const first = await link(h, f);
    const detached = await authorized(h, f.owner, (tx, context) =>
      f.research.change(tx, context, {
        campaignId: f.campaign,
        expectedCampaignVersion: first.campaignVersion,
        idempotencyKey: randomUUID(),
      }),
    );
    await link(h, f, randomUUID(), detached.campaignVersion);
    await authorized(h, f.owner, (tx) =>
      h.repo.correctManualEvidence(executor(tx), f.workspaceId, f.evidence, 1, {
        excerpt: "Actual pending default correction",
      }),
    );
    const pending =
      await h.client`SELECT id,generation FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId} AND destination='planning' AND acknowledged_at IS NULL`;
    expect(pending.length).toBeGreaterThan(0);
    const result = await post();
    expect(result.outboxDelivered).toBe(pending.length);
    const uses =
      await h.client`SELECT state,is_current FROM planning_campaign_research_uses WHERE workspace_id=${f.workspaceId} ORDER BY version`;
    expect([...uses]).toEqual([
      { state: "stale", is_current: false },
      { state: "stale", is_current: true },
    ]);
    for (const event of pending) {
      const [row] =
        await h.client`SELECT o.generation,o.consumer_generation,o.acknowledged_at,r.id,r.applied_generation,r.evidence_id,r.insight_id,r.audience_id,r.opportunity_id,r.checked_count,r.stale_count,r.revoked_count,a.actor_kind,a.actor_user_id,a.metadata FROM intelligence_invalidation_outbox o JOIN planning_intelligence_invalidation_receipts r ON r.id::text=o.consumer_receipt_id AND r.event_id=o.id AND r.workspace_id=o.workspace_id JOIN identity_audit_events a ON a.target_id=o.id::text AND a.workspace_id=o.workspace_id AND a.action='intelligence.research.invalidation_delivered' WHERE o.id=${event.id}`;
      expect(row).toMatchObject({
        generation: event.generation,
        consumer_generation: event.generation,
        applied_generation: event.generation,
        actor_kind: "system",
        actor_user_id: null,
        metadata: { outcome: "delivered" },
        evidence_id: f.evidence,
        insight_id: null,
        audience_id: null,
        opportunity_id: null,
        checked_count: 2,
        stale_count: 2,
        revoked_count: 0,
      });
      expect(row.acknowledged_at).not.toBeNull();
    }
    expect(providerCalls).toBe(0);
  }, 60000);
  async function correction() {
    const f = await seed(h);
    await link(h, f);
    await authorized(h, f.owner, (tx) =>
      h.repo.correctManualEvidence(executor(tx), f.workspaceId, f.evidence, 1, {
        excerpt: "Actual default recovery correction",
      }),
    );
    return f;
  }
  async function pendingFor(workspaceId: string) {
    return h.client`SELECT id FROM intelligence_invalidation_outbox WHERE workspace_id=${workspaceId} AND destination='planning' AND acknowledged_at IS NULL ORDER BY created_at,id`;
  }
  async function preservation() {
    const tables = [
      "billing_operations",
      "billing_allocations",
      "billing_credit_lots",
      "billing_pilot_reservations",
      "billing_pilot_reservation_lines",
      "billing_pilot_usage",
      "billing_pilot_capacity_effects",
      "billing_pilot_storage_effects",
      "planning_briefs",
    ];
    const result: Record<string, unknown> = {};
    for (const table of tables) {
      const [r] =
        await h.client`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text AS body FROM ${h.client(table)} t`;
      result[table] = r.body;
    }
    return result;
  }
  async function cli() {
    const previous = process.argv;
    const writes: string[] = [];
    const write = vi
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
        "25",
        "--runtime-ms",
        "30000",
      ];
      await import("../cli");
    } finally {
      process.argv = previous;
      write.mockRestore();
    }
    const json = writes.join("").trim();
    expect(json).not.toBe("");
    return JSON.parse(json);
  }
  it("actual CLI default delivery and reconstructed replay preserve immutable brief and unrelated tenant", async () => {
    const f = await seed(h),
      linked = await link(h, f),
      submitted = await review(h, f, linked.campaignVersion);
    await approve(h, f, submitted.briefId, Number(submitted.campaign.version));
    const other = await seed(h);
    await link(h, other);
    const beforeOther =
      await h.client`SELECT to_jsonb(u) AS row FROM planning_campaign_research_uses u WHERE workspace_id=${other.workspaceId}`;
    await authorized(h, f.owner, (tx) =>
      h.repo.correctManualEvidence(executor(tx), f.workspaceId, f.evidence, 1, {
        excerpt: "Actual CLI correction",
      }),
    );
    const before = await preservation();
    const events = await pendingFor(f.workspaceId);
    expect(events.length).toBeGreaterThan(0);
    expect(await cli()).toMatchObject({
      outboxDelivered: events.length,
      outboxPending: 0,
    });
    const first =
      await h.client`SELECT to_jsonb(r) AS row FROM planning_intelligence_invalidation_receipts r WHERE workspace_id=${f.workspaceId} ORDER BY id`;
    const audits =
      await h.client`SELECT to_jsonb(a) AS row FROM identity_audit_events a WHERE workspace_id=${f.workspaceId} AND action='intelligence.research.invalidation_delivered' ORDER BY id`;
    vi.resetModules();
    expect(await post()).toMatchObject({
      outboxDelivered: 0,
      outboxPending: 0,
    });
    expect(
      await h.client`SELECT to_jsonb(r) AS row FROM planning_intelligence_invalidation_receipts r WHERE workspace_id=${f.workspaceId} ORDER BY id`,
    ).toEqual(first);
    expect(
      await h.client`SELECT to_jsonb(a) AS row FROM identity_audit_events a WHERE workspace_id=${f.workspaceId} AND action='intelligence.research.invalidation_delivered' ORDER BY id`,
    ).toEqual(audits);
    expect(
      await h.client`SELECT to_jsonb(u) AS row FROM planning_campaign_research_uses u WHERE workspace_id=${other.workspaceId}`,
    ).toEqual(beforeOther);
    expect(await preservation()).toEqual(before);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("default redaction revokes current and historical uses after original owner removal", async () => {
    const f = await seed(h),
      first = await link(h, f);
    const detached = await authorized(h, f.owner, (tx, c) =>
      f.research.change(tx, c, {
        campaignId: f.campaign,
        expectedCampaignVersion: first.campaignVersion,
        idempotencyKey: randomUUID(),
      }),
    );
    await link(h, f, randomUUID(), detached.campaignVersion);
    await authorized(h, f.owner, (tx) =>
      h.repo.scrubEvidence(executor(tx), f.workspaceId, f.evidence, 1),
    );
    const successor = await h.ownerFixture();
    await h.client.begin(async (tx) => {
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${successor.actor.userId})`;
      await tx`UPDATE identity_workspaces SET owner_user_id=${successor.actor.userId} WHERE id=${f.workspaceId}`;
      await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.workspaceId} AND user_id=${f.actor.userId}`;
    });
    const before = await preservation();
    expect((await post()).outboxDelivered).toBeGreaterThan(0);
    expect([
      ...(await h.client`SELECT version,state,is_current FROM planning_campaign_research_uses WHERE workspace_id=${f.workspaceId} ORDER BY version`),
    ]).toEqual([
      { version: 1, state: "revoked", is_current: false },
      { version: 3, state: "revoked", is_current: true },
    ]);
    const [content] =
      await h.client`SELECT excerpt FROM intelligence_evidence_revisions WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidence}`;
    expect(content.excerpt).toBeNull();
    const audits =
      await h.client`SELECT actor_kind,actor_user_id,metadata FROM identity_audit_events WHERE workspace_id=${f.workspaceId} AND action='intelligence.research.invalidation_delivered'`;
    expect(audits.length).toBeGreaterThan(0);
    for (const a of audits)
      expect(a).toEqual({
        actor_kind: "system",
        actor_user_id: null,
        metadata: { outcome: "delivered" },
      });
    expect(await preservation()).toEqual(before);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("real ACK fault observes owning receipt then rolls business/receipt/ACK/audit back; retry is fair", async () => {
    const bad = await correction(),
      good = await correction(),
      [event] = await pendingFor(bad.workspaceId);
    const name = `owned_w03_${randomUUID().replaceAll("-", "")}`;
    await h.client.unsafe(
      `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE receipts integer; BEGIN IF NEW.id='${event.id}'::uuid THEN SELECT count(*) INTO receipts FROM planning_intelligence_invalidation_receipts WHERE event_id=NEW.id; RAISE EXCEPTION 'owned_w03_ack_failure_after_receipt_%',receipts USING ERRCODE='P0001'; END IF; RETURN NEW; END $$`,
    );
    await h.client.unsafe(
      `CREATE TRIGGER ${name} BEFORE UPDATE OF acknowledged_at ON intelligence_invalidation_outbox FOR EACH ROW EXECUTE FUNCTION ${name}()`,
    );
    const transaction = h.db.transaction.bind(h.db),
      errors: unknown[] = [];
    h.db.transaction = ((...args: Parameters<AppDb["transaction"]>) =>
      transaction(...args).catch((e) => {
        let x: unknown = e;
        const seen = new Set();
        while (x && typeof x === "object" && !seen.has(x)) {
          seen.add(x);
          errors.push(x);
          x = "cause" in x ? x.cause : null;
        }
        throw e;
      })) as AppDb["transaction"];
    try {
      expect(await post(1)).toMatchObject({
        outboxDelivered: 0,
        outboxPending: 2,
        continuation: true,
      });
      expect(errors).toContainEqual(
        expect.objectContaining({
          code: "P0001",
          message: "owned_w03_ack_failure_after_receipt_1",
        }),
      );
      const [failed] =
        await h.client`SELECT acknowledged_at,consumer_receipt_id,attempts,safe_error FROM intelligence_invalidation_outbox WHERE id=${event.id}`;
      expect(failed).toMatchObject({
        acknowledged_at: null,
        consumer_receipt_id: null,
        attempts: 1,
      });
      expect(failed.safe_error).toBe("planning_invalidation_delivery_failed");
      const [use] =
        await h.client`SELECT state FROM planning_campaign_research_uses WHERE workspace_id=${bad.workspaceId}`;
      expect(use.state).toBe("current");
      const [count] =
        await h.client`SELECT (SELECT count(*)::int FROM planning_intelligence_invalidation_receipts WHERE event_id=${event.id}) AS receipts,(SELECT count(*)::int FROM identity_audit_events WHERE target_id=${event.id}::text AND action='intelligence.research.invalidation_delivered') AS audits`;
      expect(count).toEqual({ receipts: 0, audits: 0 });
      expect(await post(1)).toMatchObject({
        outboxDelivered: 1,
        outboxPending: 1,
        continuation: true,
      });
      expect(await pendingFor(good.workspaceId)).toHaveLength(0);
    } finally {
      h.db.transaction = transaction;
      await h.client.unsafe(
        `DROP TRIGGER ${name} ON intelligence_invalidation_outbox`,
      );
      await h.client.unsafe(`DROP FUNCTION ${name}()`);
    }
    const [retry] =
      await h.client`SELECT ceil(EXTRACT(EPOCH FROM (next_attempt_at-CURRENT_TIMESTAMP))*1000)::int AS remaining FROM intelligence_invalidation_outbox WHERE id=${event.id}`;
    expect(retry.remaining).toBeGreaterThan(0);
    expect(retry.remaining).toBeLessThanOrEqual(5000);
    expect(await post(1)).toMatchObject({
      outboxDelivered: 0,
      outboxPending: 1,
    });
    await new Promise((resolve) =>
      setTimeout(resolve, Number(retry.remaining) + 100),
    );
    expect(await post(1)).toMatchObject({
      outboxDelivered: 1,
      outboxPending: 0,
    });
    expect(
      (
        await h.client`SELECT safe_error FROM intelligence_invalidation_outbox WHERE id=${event.id}`
      )[0].safe_error,
    ).toBeNull();
    expect(providerCalls).toBe(0);
  }, 60000);
  it("selects Planning before bounded LIMIT while retaining older unsupported destination", async () => {
    const f = await seed(h);
    await link(h, f);
    const old = randomUUID();
    await h.client`INSERT INTO intelligence_invalidation_outbox(id,workspace_id,generation,event_protocol,event_type,evidence_id,destination) SELECT ${old},workspace_id,generation,'research_use_v1','corrected',${f.evidence},'unsupported-native' FROM intelligence_workspace_state WHERE workspace_id=${f.workspaceId}`;
    await authorized(h, f.owner, (tx) =>
      h.repo.correctManualEvidence(executor(tx), f.workspaceId, f.evidence, 1, {
        excerpt: "Later actual correction",
      }),
    );
    expect(await post(1)).toMatchObject({
      outboxDelivered: 1,
      outboxPending: 1,
      continuation: true,
    });
    const [unknown] =
      await h.client`SELECT acknowledged_at,consumer_receipt_id,attempts FROM intelligence_invalidation_outbox WHERE id=${old}`;
    expect(unknown).toEqual({
      acknowledged_at: null,
      consumer_receipt_id: null,
      attempts: 0,
    });
    expect(await post(1)).toMatchObject({
      outboxDelivered: 0,
      outboxPending: 1,
      continuation: true,
    });
    expect(providerCalls).toBe(0);
  }, 60000);
  it("maxOutbox zero, actual exhausted deadline and bounded page retain honest pending counts", async () => {
    const f = await correction(),
      second = await correction();
    expect(await post(0)).toMatchObject({
      outboxDelivered: 0,
      outboxPending: 2,
      continuation: true,
    });
    const now = Date.now();
    const clock = vi
      .spyOn(Date, "now")
      .mockReturnValueOnce(now)
      .mockReturnValue(now + 100000);
    try {
      expect(await post(1)).toMatchObject({
        outboxDelivered: 0,
        outboxPending: 2,
        continuation: true,
      });
    } finally {
      clock.mockRestore();
    }
    expect(await pendingFor(f.workspaceId)).toHaveLength(1);
    expect(await pendingFor(second.workspaceId)).toHaveLength(1);
    expect(await post(1)).toMatchObject({
      outboxDelivered: 1,
      outboxPending: 1,
      continuation: true,
    });
    expect(await post(1)).toMatchObject({
      outboxDelivered: 1,
      outboxPending: 0,
    });
    expect(providerCalls).toBe(0);
  }, 60000);
  it("invalid route token, disabled capability and foreign receipt/event never authorize ACK", async () => {
    const f = await correction(),
      other = await seed(h),
      [event] = await pendingFor(f.workspaceId);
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
        body: JSON.stringify({ maxJobs: 1, maxOutbox: 25, maxRuntimeMs: 1000 }),
      });
    expect((await POST(request())).status).toBe(401);
    const token = process.env.INTERNAL_JOB_TOKEN;
    vi.stubEnv("INTERNAL_JOB_SCOPES", "");
    const disabled = request();
    disabled.headers.set("Authorization", `Bearer ${token}`);
    expect((await POST(disabled)).status).toBe(403);
    vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
    await expect(
      h.db.transaction((tx) =>
        deliverPlanningInvalidation(tx, h.cap, {
          workspaceId: other.workspaceId,
          eventId: event.id,
        }),
      ),
    ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
    await expect(
      h.db.transaction((tx) =>
        verifyPlanningInvalidationReceipt(tx, h.cap, {
          workspaceId: f.workspaceId,
          eventId: event.id,
          receiptId: randomUUID(),
        }),
      ),
    ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
    await expect(
      h.client`UPDATE intelligence_invalidation_outbox SET evidence_id=${other.evidence} WHERE id=${event.id}`,
    ).rejects.toMatchObject({ code: "23514" });
    expect(await pendingFor(f.workspaceId)).toHaveLength(1);
    expect((await post()).outboxDelivered).toBe(1);
    expect(providerCalls).toBe(0);
  }, 60000);
  it("retained canonical30 ambiguous event is delivered only with actual zero-use proof", async () => {
    await h.close();
    bound.db = undefined;
    if (!url) throw Error("explicit URL");
    h = await openResearchFixture(url, 30);
    bound.db = h.db;
    const f = await h.ownerFixture(),
      id = randomUUID();
    await h.client`INSERT INTO intelligence_workspace_state(workspace_id) VALUES(${f.workspaceId})`;
    await h.client`INSERT INTO intelligence_invalidation_outbox(id,workspace_id,generation,event_type,destination) VALUES(${id},${f.workspaceId},1,'corrected','planning')`;
    await h.upgrade();
    expect(await post(1)).toMatchObject({
      outboxDelivered: 1,
      outboxPending: 0,
    });
    const [receipt] =
      await h.client`SELECT event_protocol,checked_count,stale_count,revoked_count FROM planning_intelligence_invalidation_receipts WHERE event_id=${id}`;
    expect(receipt).toEqual({
      event_protocol: "legacy",
      checked_count: 0,
      stale_count: 0,
      revoked_count: 0,
    });
    expect(providerCalls).toBe(0);
  }, 60000);
  it("cleanup never enables mounted private sharing or default linked-source resolution", async () => {
    const corrected = await correction();
    await post();
    const f = await seed(h);
    bound.clerkUserId = f.actor.clerkUserId;
    const headers = {
      "Content-Type": "application/json",
      Origin: "http://127.0.0.1:1",
      "sec-fetch-site": "same-origin",
      "Idempotency-Key": randomUUID(),
    };
    const { POST } = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/audience-opportunities/route"
    );
    const opportunity = await POST(
      new Request(
        `http://127.0.0.1:1/api/intelligence/workspaces/${f.workspaceId}/audience-opportunities`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            audienceId: f.otherAudience,
            expectedAudienceVersion: 1,
            insightId: f.insight,
            expectedInsightVersion: 2,
          }),
        },
      ),
      { params: Promise.resolve({ workspaceId: f.workspaceId }) },
    );
    expect(opportunity.status).toBe(503);
    expect((await opportunity.json()).error.code).toBe("PROVIDER_UNAVAILABLE");
    const { GET } = await import(
      "@/app/api/intelligence/workspaces/[workspaceId]/capabilities/route"
    );
    const capabilities = await GET(
      new Request("http://127.0.0.1:1/api/intelligence/capabilities"),
      { params: Promise.resolve({ workspaceId: f.workspaceId }) },
    );
    expect(capabilities.status).toBe(200);
    expect((await capabilities.json()).data.research.privateClaimSharing).toBe(
      false,
    );
    const { POST: planning } = await import(
      "@/app/api/planning/[...segments]/route"
    );
    const response = await planning(
      new Request(
        `http://127.0.0.1:1/api/planning/campaigns/${f.campaign}/research?workspaceId=${f.workspaceId}`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            action: "link",
            expectedCampaignVersion: f.campaignVersion,
            opportunityId: f.opportunity.id,
            expectedOpportunityVersion: f.opportunity.version,
          }),
        },
      ),
    );
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("PROVIDER_UNAVAILABLE");
    const [uses] =
      await h.client`SELECT count(*)::int AS n FROM planning_campaign_research_uses WHERE workspace_id=${f.workspaceId}`;
    expect(uses.n).toBe(0);
    expect(await pendingFor(corrected.workspaceId)).toHaveLength(0);
    expect(providerCalls).toBe(0);
  }, 60000);

  it("default cleanup preserves a genuine uncertain Pilot research commitment without resend or refund", async () => {
    const keyring = parseResearchKeyring(
      JSON.stringify({
        active: Buffer.alloc(32, 19).toString("base64url"),
        retained: [],
      }),
    );
    const config = {
      metaReady: false,
      tavilyReady: true,
      analysisReady: false,
      workerReady: true,
      privacyReady: true,
      maxCompetitors: 10,
    };
    const revision = "c".repeat(64);
    const owner = await h.ownerFixture();
    const job = await h.db.transaction((tx) =>
      admitPilotSourceResearch({
        tx,
        current: owner.owner,
        keyring,
        ports: h.runtime,
        command: {
          type: "customer_sources",
          query: "Controlled prior uncertain original commitment",
        },
        requestKey: randomUUID(),
        config,
        configRevision: revision,
        repository: h.repo,
      }),
    );
    let originalCalls = 0;
    const execution = createPilotResearchExecutionService({
      db: h.db,
      ports: h.runtime,
      repository: h.repo,
      readConfiguration: () => ({ config, revision, keyring }),
      digestSecret: "synthetic-native-content-dedup-secret",
      tavily: {
        apiKey: "synthetic-native-test-key",
        fetch: async () => {
          originalCalls++;
          throw Error("Controlled actual lost provider response");
        },
        timeoutMs: 1000,
      },
    });
    expect(
      await execution.execute(
        { workspaceId: owner.workspaceId, jobId: job.id },
        h.cap,
      ),
    ).toEqual({ state: "unknown", jobId: job.id });
    expect(originalCalls).toBe(1);
    const [line] =
      await h.client`SELECT l.held::text,l.committed::text,l.released::text FROM billing_pilot_reservation_lines l JOIN intelligence_pilot_research_operations o ON o.reservation_id=l.reservation_id WHERE o.workspace_id=${owner.workspaceId} AND o.job_id=${job.id}`;
    expect(line).toEqual({ held: "1", committed: "0", released: "0" });
    const f = await correction();
    const before = await preservation();
    const prior =
      await h.client`SELECT to_jsonb(j) AS row FROM intelligence_research_jobs j WHERE workspace_id=${owner.workspaceId} AND id=${job.id}`;
    expect(await post()).toMatchObject({
      jobsClaimed: 0,
      jobsFinished: 0,
      outboxDelivered: 1,
      outboxPending: 0,
    });
    expect(await preservation()).toEqual(before);
    expect(
      await h.client`SELECT to_jsonb(j) AS row FROM intelligence_research_jobs j WHERE workspace_id=${owner.workspaceId} AND id=${job.id}`,
    ).toEqual(prior);
    expect(await pendingFor(f.workspaceId)).toHaveLength(0);
    expect(originalCalls).toBe(1);
    expect(providerCalls).toBe(0);
  }, 60000);
});
