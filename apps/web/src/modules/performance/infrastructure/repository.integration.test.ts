import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { sql as drizzleSql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { closeDb, getDb } from "@/lib/db";
import type { PerformanceActorContext } from "../domain/contracts";
import { signSourceImport } from "../domain/source-import-signature";
import { createPerformanceHandlers } from "../presentation/handlers";
import { performanceSignedImportRoute } from "../presentation/signed-import-route";
import { runPerformanceHandlerInTransaction } from "./identity-runtime";
import { performancePlanningHandoff } from "./planning-adapter";
import {
  claimAttributionJob,
  completeAttributionJob,
  erasePerformanceWorkspace,
  insertAdjustmentBatch,
  insertConversionBatch,
  insertTouchpointBatch,
  proposeDecision,
  readAnalytics,
  readConversions,
  runRetentionSweep,
  transitionDecision,
  updateConsent,
} from "./repository";

const testUrl = process.env.TEST_DATABASE_URL;
const integration = describe.skipIf(!testUrl);
const workspaces: string[] = [];
const identityWorkspaces: Array<{ workspaceId: string; userId: string }> = [];
let setupSql: ReturnType<typeof postgres> | undefined;

function context(
  workspaceId: string,
  actorId = "performance-integration-test",
): PerformanceActorContext {
  return {
    actorId,
    workspaceId,
    permissions: new Set([
      "performance:read",
      "performance:write",
      "performance:ingest",
    ]),
    analyticsEntitled: true,
    entitlementVersion: "test-policy-v1",
    membershipVersion: 1,
  };
}
function getTestSql() {
  if (!setupSql) throw new Error("TEST_DATABASE_URL setup did not run");
  return setupSql;
}

integration("performance Postgres repository integration", () => {
  beforeAll(async () => {
    if (!testUrl) return;
    if (testUrl === process.env.DATABASE_URL)
      throw new Error("TEST_DATABASE_URL must be isolated from DATABASE_URL");
    process.env.DATABASE_URL = testUrl;
    setupSql = postgres(testUrl, { max: 1, prepare: false });
    const migration = await readFile(
      fileURLToPath(
        new URL("../../../../drizzle/0009_performance.sql", import.meta.url),
      ),
      "utf8",
    );
    await setupSql.unsafe(migration);
  });
  afterAll(async () => {
    if (setupSql) {
      for (const workspaceId of workspaces) {
        await setupSql`DELETE FROM planning_recommendation_receipts WHERE workspace_id=${workspaceId}`;
        await setupSql`DELETE FROM planning_campaigns WHERE workspace_id=${workspaceId}`;
        await setupSql`DELETE FROM performance_history_coverage WHERE workspace_id=${workspaceId}`;
        await setupSql`DELETE FROM performance_token_history_epochs WHERE workspace_id=${workspaceId}`;
        await setupSql`DELETE FROM performance_retention_jobs WHERE workspace_id=${workspaceId}`;
        await setupSql`DELETE FROM performance_request_keys WHERE workspace_id=${workspaceId}`;
        await setupSql`DELETE FROM performance_attribution_heads WHERE workspace_id=${workspaceId}`;
        await setupSql`DELETE FROM performance_attribution_results WHERE workspace_id=${workspaceId}`;
        await setupSql`DELETE FROM performance_attribution_jobs WHERE workspace_id=${workspaceId}`;
        await setupSql`DELETE FROM performance_conversion_adjustments WHERE workspace_id=${workspaceId}`;
        await setupSql`DELETE FROM performance_sources WHERE workspace_id=${workspaceId}`;
        await setupSql`DELETE FROM performance_attribution_consent WHERE workspace_id=${workspaceId}`;
        await setupSql`DELETE FROM performance_consent_jobs WHERE workspace_id=${workspaceId}`;
        await setupSql`DELETE FROM performance_learnings WHERE workspace_id=${workspaceId}`;
      }
      for (const identity of identityWorkspaces) {
        await setupSql`DELETE FROM identity_workspaces WHERE id=${identity.workspaceId}`;
        await setupSql`DELETE FROM users WHERE id=${identity.userId}`;
      }
      await setupSql.end();
      await closeDb();
    }
  });

  it("keeps source reads workspace scoped", async () => {
    const workspaceId = randomUUID(),
      foreignWorkspaceId = randomUUID();
    const sql = getTestSql();
    workspaces.push(workspaceId, foreignWorkspaceId);
    await sql`INSERT INTO performance_sources(workspace_id,source_key,provider,state,capabilities)
      VALUES(${workspaceId},'one','youtube','active',${sql.json({ metrics: ["views", "likes", "comments"] })}),
            (${foreignWorkspaceId},'foreign','youtube','active',${sql.json({ metrics: ["views", "likes", "comments"] })})`;
    const result = await readAnalytics(context(workspaceId), {
      from: new Date("2026-01-01Z"),
      to: new Date("2026-01-02Z"),
    });
    expect(result.sources).toHaveLength(1);
    expect(result.sources[0].workspace_id).toBe(workspaceId);
  });

  it("subtracts exact same-epoch cumulative metric boundaries", async () => {
    const workspaceId = randomUUID();
    const sourceId = randomUUID();
    const baselineId = randomUUID();
    const endpointId = randomUUID();
    const sql = getTestSql();
    workspaces.push(workspaceId);
    const from = new Date("2026-01-01T00:00:00.000Z");
    const to = new Date("2026-01-02T00:00:00.000Z");
    await sql`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state,capabilities)
      VALUES(${sourceId},${workspaceId},'cumulative-source','youtube','active',${sql.json({ metrics: ["views"] })})`;
    await sql`INSERT INTO performance_metric_revisions
      (id,workspace_id,source_id,logical_key,revision_key,revision_order,payload_hash,metric,definition_version,
       interval_start,interval_end,observation_kind,counter_epoch,value,amount_minor,currency,dimensions,provider_as_of)
      VALUES(${baselineId},${workspaceId},${sourceId},'account:views:baseline','revision-1',1,${"e".repeat(64)},'views','views-v1',
        ${new Date("2025-12-31T00:00:00.000Z")},${from},'cumulative','counter-epoch-1',100,NULL,NULL,'{}'::jsonb,${from}),
       (${endpointId},${workspaceId},${sourceId},'account:views:endpoint','revision-1',1,${"f".repeat(64)},'views','views-v1',
        ${from},${to},'cumulative','counter-epoch-1',150,NULL,NULL,'{}'::jsonb,${to})`;
    await sql`INSERT INTO performance_metric_heads(workspace_id,source_id,logical_key,revision_id,revision_order)
      VALUES(${workspaceId},${sourceId},'account:views:baseline',${baselineId},1),
            (${workspaceId},${sourceId},'account:views:endpoint',${endpointId},1)`;
    const dimensionsHash = createHash("sha256").update("{}").digest("hex");
    await sql`INSERT INTO performance_coverage_segments
      (workspace_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,revision_epoch,verified_at,complete,baseline_available)
      VALUES(${workspaceId},${sourceId},'views','views-v1',${dimensionsHash},${from},${to},1,now(),true,true)`;

    const result = await readAnalytics(context(workspaceId), { from, to });
    expect(result.totals.find((item) => item.metric === "views")).toMatchObject(
      {
        value: "50",
        reason: null,
      },
    );
    expect(result.series).toEqual([
      expect.objectContaining({
        metric: "views",
        value: "50",
        revision: null,
        boundaryRevisions: { baseline: baselineId, endpoint: endpointId },
      }),
    ]);

    await sql`DELETE FROM performance_metric_heads WHERE workspace_id=${workspaceId}
      AND source_id=${sourceId} AND logical_key='account:views:baseline'`;
    await sql`DELETE FROM performance_metric_revisions WHERE id=${baselineId}`;
    const missingBaseline = await readAnalytics(context(workspaceId), {
      from,
      to,
    });
    expect(
      missingBaseline.coverage.find((item) => item.metric === "views")?.state,
    ).toBe("partial");
    expect(
      missingBaseline.totals.find((item) => item.metric === "views"),
    ).toMatchObject({
      value: null,
      reason: "cumulative_boundary_unavailable",
    });
    expect(missingBaseline.series[0]).toMatchObject({
      value: null,
      boundaryRevisions: { baseline: null, endpoint: endpointId },
    });
  });

  it("serializes concurrent first deliveries with different request keys and replays aged idempotency records", async () => {
    const workspaceId = randomUUID(),
      sourceId = randomUUID();
    const sql = getTestSql();
    workspaces.push(workspaceId);
    const namespaceId = randomUUID();
    await sql`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state,token_namespace_id)
      VALUES(${sourceId},${workspaceId},'conversion-source','meta','active',${namespaceId})`;
    const now = new Date();
    const event = {
      sourceEventId: "first-event",
      revision: 1,
      type: "purchase" as const,
      occurredAt: now,
      token: null,
      amountMinor: "1050",
      currency: "USD",
    };
    const [first, second] = await Promise.all([
      insertConversionBatch({
        context: context(workspaceId),
        sourceId,
        namespaceId,
        consentGeneration: 0,
        attributionAllowed: false,
        items: [event],
        idempotencyKey: "delivery-first-0001",
      }),
      insertConversionBatch({
        context: context(workspaceId),
        sourceId,
        namespaceId,
        consentGeneration: 0,
        attributionAllowed: false,
        items: [event],
        idempotencyKey: "delivery-second-0002",
      }),
    ]);
    expect(
      [first.outcomes[0].status, second.outcomes[0].status].sort(),
    ).toEqual(["current", "replayed"]);
    const stored =
      await sql`SELECT COUNT(*)::int AS count FROM performance_conversion_revisions WHERE workspace_id=${workspaceId} AND source_id=${sourceId} AND source_event_id='first-event'`;
    expect(stored[0].count).toBe(1);
    const requestKey = "delivery-first-0001";
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(now.getTime() + 367 * 86400000));
    try {
      const original = await insertConversionBatch({
        context: context(workspaceId),
        sourceId,
        namespaceId,
        consentGeneration: 0,
        attributionAllowed: false,
        items: [event],
        idempotencyKey: requestKey,
      });
      expect(original).toEqual(first);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects import idempotency reuse across otherwise identical sources", async () => {
    const workspaceId = randomUUID();
    const sourceA = randomUUID();
    const sourceB = randomUUID();
    const sql = getTestSql();
    workspaces.push(workspaceId);
    await sql`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state)
      VALUES(${sourceA},${workspaceId},'idempotency-source-a','meta','active'),
            (${sourceB},${workspaceId},'idempotency-source-b','meta','active')`;
    const item = {
      sourceEventId: "cross-source-event",
      revision: 1,
      type: "signup" as const,
      occurredAt: new Date(),
    };
    await insertConversionBatch({
      context: context(workspaceId),
      sourceId: sourceA,
      namespaceId: null,
      consentGeneration: 0,
      attributionAllowed: false,
      items: [item],
      idempotencyKey: "cross-source-conversion-key-0001",
    });
    await expect(
      insertConversionBatch({
        context: context(workspaceId),
        sourceId: sourceB,
        namespaceId: null,
        consentGeneration: 0,
        attributionAllowed: false,
        items: [item],
        idempotencyKey: "cross-source-conversion-key-0001",
      }),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
  });

  it("binds import idempotency records to the source and token namespace", async () => {
    const workspaceId = randomUUID();
    const sourceA = randomUUID();
    const sourceB = randomUUID();
    const namespaceA = randomUUID();
    const namespaceB = randomUUID();
    const sql = getTestSql();
    workspaces.push(workspaceId);
    const oldLinkageKey = process.env.PERFORMANCE_LINKAGE_HMAC_KEY;
    process.env.PERFORMANCE_LINKAGE_HMAC_KEY =
      "test-linkage-hmac-key-000000000000";
    try {
      await sql`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state,token_namespace_id)
        VALUES(${sourceA},${workspaceId},'idem-source-a','meta','active',${namespaceA}),
              (${sourceB},${workspaceId},'idem-source-b','meta','active',${namespaceB})`;
      await sql`INSERT INTO performance_attribution_consent(workspace_id,enabled,generation)
        VALUES(${workspaceId},true,1)`;

      const conversion = {
        sourceEventId: "same-event",
        revision: 1,
        type: "purchase" as const,
        occurredAt: new Date(),
        amountMinor: "100",
        currency: "USD",
      };
      await insertConversionBatch({
        context: context(workspaceId),
        sourceId: sourceA,
        namespaceId: namespaceA,
        consentGeneration: 1,
        attributionAllowed: true,
        items: [conversion],
        idempotencyKey: "shared-conversion-key-0001",
      });
      await expect(
        insertConversionBatch({
          context: context(workspaceId),
          sourceId: sourceB,
          namespaceId: namespaceB,
          consentGeneration: 1,
          attributionAllowed: true,
          items: [conversion],
          idempotencyKey: "shared-conversion-key-0001",
        }),
      ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

      await insertConversionBatch({
        context: context(workspaceId),
        sourceId: sourceB,
        namespaceId: namespaceB,
        consentGeneration: 1,
        attributionAllowed: true,
        items: [conversion],
        idempotencyKey: "source-b-conversion-key-0001",
      });
      const adjustment = {
        sourceEventId: "same-refund",
        conversionSourceEventId: "same-event",
        revision: 1,
        amountMinor: "-10",
        currency: "USD",
        reason: "refund" as const,
      };
      await insertAdjustmentBatch({
        context: context(workspaceId),
        sourceId: sourceA,
        items: [adjustment],
        idempotencyKey: "shared-adjustment-key-0001",
      });
      await expect(
        insertAdjustmentBatch({
          context: context(workspaceId),
          sourceId: sourceB,
          items: [adjustment],
          idempotencyKey: "shared-adjustment-key-0001",
        }),
      ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

      const click = {
        sourceEventId: "same-click",
        revision: 1,
        token: "same-browser-token",
        placementId: randomUUID(),
        clickedAt: new Date(),
      };
      await insertTouchpointBatch({
        context: context(workspaceId),
        sourceId: sourceA,
        namespaceId: namespaceA,
        consentGeneration: 1,
        items: [click],
        coverage: [],
        idempotencyKey: "shared-touchpoint-key-0001",
      });
      await expect(
        insertTouchpointBatch({
          context: context(workspaceId),
          sourceId: sourceB,
          namespaceId: namespaceB,
          consentGeneration: 1,
          items: [click],
          coverage: [],
          idempotencyKey: "shared-touchpoint-key-0001",
        }),
      ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
    } finally {
      if (oldLinkageKey === undefined)
        delete process.env.PERFORMANCE_LINKAGE_HMAC_KEY;
      else process.env.PERFORMANCE_LINKAGE_HMAC_KEY = oldLinkageKey;
    }
  });

  it("keeps refunds out of conversion counts and computes current net revenue", async () => {
    const workspaceId = randomUUID();
    const sourceId = randomUUID();
    workspaces.push(workspaceId);
    await getTestSql()`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state)
      VALUES(${sourceId},${workspaceId},'adjustment-source','meta','active')`;
    const occurredAt = new Date();
    await insertConversionBatch({
      context: context(workspaceId),
      sourceId,
      namespaceId: null,
      consentGeneration: 0,
      attributionAllowed: false,
      items: [
        {
          sourceEventId: "paid-order",
          revision: 1,
          type: "purchase",
          occurredAt,
          amountMinor: "1050",
          currency: "USD",
        },
      ],
      idempotencyKey: "adjustment-conversion-0001",
    });
    const adjustment = {
      sourceEventId: "refund-event-1",
      conversionSourceEventId: "paid-order",
      revision: 1,
      amountMinor: "-200",
      currency: "USD",
      reason: "refund" as const,
    };
    const originalAdjustment = await insertAdjustmentBatch({
      context: context(workspaceId),
      sourceId,
      items: [adjustment],
      idempotencyKey: "adjustment-refund-0001",
    });
    const replay = await insertAdjustmentBatch({
      context: context(workspaceId),
      sourceId,
      items: [adjustment],
      idempotencyKey: "adjustment-refund-0001",
    });
    expect(replay).toEqual(originalAdjustment);
    const newKeyReplay = await insertAdjustmentBatch({
      context: context(workspaceId),
      sourceId,
      items: [adjustment],
      idempotencyKey: "adjustment-refund-replay-0002",
    });
    expect(newKeyReplay.outcomes[0]?.status).toBe("replayed");
    const facts = await readConversions(
      context(workspaceId),
      new Date(occurredAt.getTime() - 1),
      new Date(occurredAt.getTime() + 1),
    );
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      conversion_type: "purchase",
      amount_minor: "1050",
      adjustment_minor: "-200",
      net_amount_minor: "850",
    });
    const correction = await insertAdjustmentBatch({
      context: context(workspaceId),
      sourceId,
      items: [
        {
          ...adjustment,
          revision: 2,
          amountMinor: "-150",
          reason: "correction",
        },
      ],
      idempotencyKey: "adjustment-refund-correction-0002",
    });
    expect(correction.outcomes[0]?.status).toBe("current");
    const conversionCorrection = await insertConversionBatch({
      context: context(workspaceId),
      sourceId,
      namespaceId: null,
      consentGeneration: 0,
      attributionAllowed: false,
      items: [
        {
          sourceEventId: "paid-order",
          revision: 2,
          type: "purchase",
          occurredAt,
          amountMinor: "1200",
          currency: "USD",
        },
      ],
      idempotencyKey: "adjustment-conversion-correction-0002",
    });
    expect(conversionCorrection.outcomes[0]?.status).toBe("current");
    const correctedFacts = await readConversions(
      context(workspaceId),
      new Date(occurredAt.getTime() - 1),
      new Date(occurredAt.getTime() + 1),
    );
    expect(correctedFacts[0]).toMatchObject({
      amount_minor: "1200",
      adjustment_minor: "-150",
      net_amount_minor: "1050",
    });
  });

  it("allows dismissing stale evidence while refusing stale acceptance", async () => {
    const workspaceId = randomUUID();
    const learningId = randomUUID();
    workspaces.push(workspaceId);
    await getTestSql()`INSERT INTO performance_learnings(id,workspace_id,canonical_query,policy_version,evidence_hash,status,computed_at)
      VALUES(${learningId},${workspaceId},'{}'::jsonb,'test',${"d".repeat(64)},'ready',now()-interval '2 days')`;
    const proposal = await proposeDecision(context(workspaceId), learningId);
    await expect(
      transitionDecision(
        context(workspaceId),
        String(proposal.id),
        1,
        "accepted",
      ),
    ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
    const dismissed = await transitionDecision(
      context(workspaceId),
      String(proposal.id),
      1,
      "dismissed",
    );
    expect(dismissed.state).toBe("dismissed");
  });

  it("writes and replays the real Planning receipt inside the Identity AppTx", async () => {
    const workspaceId = randomUUID();
    const userId = randomUUID();
    const sourceId = randomUUID();
    const metricId = randomUUID();
    const learningId = randomUUID();
    const sql = getTestSql();
    workspaces.push(workspaceId);
    identityWorkspaces.push({ workspaceId, userId });
    await sql`INSERT INTO users(id,clerk_user_id,email)
      VALUES(${userId},${`planning-owner-${userId}`},${`planning-${userId}@example.test`})`;
    await sql`INSERT INTO identity_workspaces(id,name,owner_user_id)
      VALUES(${workspaceId},'Performance Planning test',${userId})`;
    await sql`INSERT INTO identity_memberships(workspace_id,user_id)
      VALUES(${workspaceId},${userId})`;
    const from = new Date("2026-03-01T00:00:00.000Z");
    const to = new Date("2026-03-02T00:00:00.000Z");
    await sql`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state,capabilities)
      VALUES(${sourceId},${workspaceId},'planning-evidence-source','youtube','active',${sql.json({ metrics: ["impressions"] })})`;
    await sql`INSERT INTO performance_metric_revisions
      (id,workspace_id,source_id,logical_key,revision_key,revision_order,payload_hash,metric,definition_version,
       interval_start,interval_end,observation_kind,value,amount_minor,currency,dimensions,provider_as_of)
      VALUES(${metricId},${workspaceId},${sourceId},'youtube:planning:impressions','revision-1',1,${"a".repeat(64)},'impressions','impressions-v1',
        ${from},${to},'interval',1200,NULL,NULL,'{}'::jsonb,now())`;
    await sql`INSERT INTO performance_metric_heads(workspace_id,source_id,logical_key,revision_id,revision_order)
      VALUES(${workspaceId},${sourceId},'youtube:planning:impressions',${metricId},1)`;
    const dimensionsHash = createHash("sha256").update("{}").digest("hex");
    await sql`INSERT INTO performance_coverage_segments
      (workspace_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,revision_epoch,verified_at,complete,baseline_available)
      VALUES(${workspaceId},${sourceId},'impressions','impressions-v1',${dimensionsHash},${from},${to},1,now(),true,false)`;
    await sql`INSERT INTO performance_learnings(id,workspace_id,canonical_query,policy_version,evidence_revision_ids,evidence_hash,numerator,denominator,status)
      VALUES(${learningId},${workspaceId},${sql.json({ from: from.toISOString(), to: to.toISOString(), platform: "youtube", dimension: "campaignId", winner: "segment-a" })},'test',
        ${sql.array([metricId])}::uuid[],${"b".repeat(64)},20,1200,'ready')`;

    const actor = {
      userId,
      clerkUserId: `planning-owner-${userId}`,
      sessionId: `planning-session-${userId}`,
    } as unknown as Actor;
    const result = await withWorkspaceMutation(
      actor,
      workspaceId,
      "owner",
      async (transaction, workspaceContext) => {
        const performanceContext: PerformanceActorContext = {
          ...context(workspaceId, userId),
          transaction,
          workspaceContext,
        };
        const proposal = await proposeDecision(performanceContext, learningId);
        const handedOff = await transitionDecision(
          performanceContext,
          String(proposal.id),
          1,
          "accepted",
          performancePlanningHandoff,
        );
        expect(handedOff.state).toBe("handed_off");
        expect(handedOff.replayed).toBe(false);
        const [outbox] = await transaction.execute(
          drizzleSql`SELECT request_key,payload,evidence_hash,authorization_version,acknowledgment_id
            FROM performance_handoff_outbox WHERE workspace_id=${workspaceId} AND decision_id=${proposal.id}`,
        );
        expect(outbox).toBeTruthy();
        const replay = await performancePlanningHandoff.acceptRecommendation({
          transaction,
          context: workspaceContext,
          command: {
            requestKey: String(outbox.request_key),
            payload: outbox.payload as {
              recommendationId: string;
              sourceVersion: string;
              draft: { objectiveText?: string };
            },
            evidenceHash: String(outbox.evidence_hash),
            authorizationVersion: Number(outbox.authorization_version),
          },
        });
        return {
          ...handedOff,
          decisionId: String(proposal.id),
          replay,
          expectedAck: outbox.acknowledgment_id,
        };
      },
    );
    expect(result.replay.acknowledgmentId).toBe(result.expectedAck);
    expect(result.replay.replayed).toBe(true);
    const [receipts] =
      await sql`SELECT count(*)::int AS count FROM planning_recommendation_receipts
      WHERE workspace_id=${workspaceId} AND request_key=${result.decisionId}`;
    expect(receipts.count).toBe(1);
  });

  it("claims attribution work once and persists disabled-consent evidence against the current conversion head", async () => {
    const workspaceId = randomUUID();
    const sourceId = randomUUID();
    workspaces.push(workspaceId);
    await getTestSql()`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state)
      VALUES(${sourceId},${workspaceId},'attribution-source','meta','active')`;
    await insertConversionBatch({
      context: context(workspaceId),
      sourceId,
      namespaceId: null,
      consentGeneration: 0,
      attributionAllowed: false,
      items: [
        {
          sourceEventId: "signup-1",
          revision: 1,
          type: "signup",
          occurredAt: new Date(),
        },
      ],
      idempotencyKey: "attribution-conversion-0001",
    });
    const [job] =
      await getTestSql()`SELECT id FROM performance_attribution_jobs WHERE workspace_id=${workspaceId}`;
    const claims = await Promise.all([
      claimAttributionJob(String(job.id), undefined),
      claimAttributionJob(String(job.id), undefined),
    ]);
    const winner = claims.filter(Boolean);
    expect(winner).toHaveLength(1);
    const claimed = winner[0];
    const result = await completeAttributionJob({
      workspaceId,
      id: String(job.id),
      fence: Number(claimed.fence),
      transaction: undefined,
    });
    expect(result.state).toBe("disabled");
    const [current] =
      await getTestSql()`SELECT r.state,r.conversion_revision_id,h.result_id FROM performance_attribution_heads h
      JOIN performance_attribution_results r ON r.workspace_id=h.workspace_id AND r.id=h.result_id
      WHERE h.workspace_id=${workspaceId} AND h.source_id=${sourceId} AND h.source_event_id='signup-1'`;
    expect(current.state).toBe("disabled");
    const [head] =
      await getTestSql()`SELECT revision_id FROM performance_conversion_heads WHERE workspace_id=${workspaceId} AND source_id=${sourceId} AND source_event_id='signup-1'`;
    expect(current.conversion_revision_id).toBe(head.revision_id);
  });

  it("makes old attribution unknown after retention cutoff and fences coverage-only corrections before recompute", async () => {
    const workspaceId = randomUUID();
    const sourceId = randomUUID();
    const namespaceId = randomUUID();
    workspaces.push(workspaceId);
    const sql = getTestSql();
    const oldLinkageKey = process.env.PERFORMANCE_LINKAGE_HMAC_KEY;
    process.env.PERFORMANCE_LINKAGE_HMAC_KEY =
      "test-linkage-hmac-key-000000000000";
    try {
      await sql`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state,token_namespace_id)
        VALUES(${sourceId},${workspaceId},'coverage-fence-source','meta','active',${namespaceId})`;
      await sql`INSERT INTO performance_attribution_consent(workspace_id,enabled,generation)
        VALUES(${workspaceId},true,1)`;
      const occurredAt = new Date();
      const token = "coverage-fence-token";
      await insertConversionBatch({
        context: context(workspaceId),
        sourceId,
        namespaceId,
        consentGeneration: 1,
        attributionAllowed: true,
        items: [
          {
            sourceEventId: "coverage-fence-event",
            revision: 1,
            type: "purchase",
            occurredAt,
            token,
            amountMinor: "500",
            currency: "USD",
          },
        ],
        idempotencyKey: "coverage-fence-conversion-0001",
      });
      const intervalStart = new Date(occurredAt.getTime() - 7 * 86400000);
      const intervalEnd = new Date(occurredAt.getTime() + 1);
      const coverage = {
        token,
        start: intervalStart,
        end: intervalEnd,
        closedThrough: occurredAt,
        complete: true,
      };
      await insertTouchpointBatch({
        context: context(workspaceId),
        sourceId,
        namespaceId,
        consentGeneration: 1,
        items: [],
        coverage: [coverage],
        idempotencyKey: "coverage-fence-coverage-0001",
      });
      const [job] = await sql`SELECT id FROM performance_attribution_jobs
        WHERE workspace_id=${workspaceId} AND source_id=${sourceId}
          AND source_event_id='coverage-fence-event'`;
      const claimed = await claimAttributionJob(String(job.id), undefined);
      expect(claimed).not.toBeNull();
      await completeAttributionJob({
        workspaceId,
        id: String(job.id),
        fence: Number(claimed?.fence),
        transaction: undefined,
      });
      const before = await readConversions(
        context(workspaceId),
        new Date(occurredAt.getTime() - 1),
        new Date(occurredAt.getTime() + 1),
      );
      expect(before[0].attribution_state).toBe("unattributed");

      await sql`UPDATE performance_conversion_revisions SET occurred_at=now()-interval '2 days'
        WHERE workspace_id=${workspaceId} AND source_id=${sourceId}
          AND source_event_id='coverage-fence-event'`;
      const afterClickRetention = await readConversions(
        context(workspaceId),
        new Date(Date.now() - 3 * 86400000),
        new Date(Date.now() + 1),
      );
      expect(afterClickRetention[0].attribution_state).toBe("unknown_history");
      await sql`UPDATE performance_conversion_revisions SET occurred_at=${occurredAt}
        WHERE workspace_id=${workspaceId} AND source_id=${sourceId}
          AND source_event_id='coverage-fence-event'`;

      await insertTouchpointBatch({
        context: context(workspaceId),
        sourceId,
        namespaceId,
        consentGeneration: 1,
        items: [],
        coverage: [{ ...coverage, complete: false }],
        idempotencyKey: "coverage-fence-coverage-0002",
      });
      const after = await readConversions(
        context(workspaceId),
        new Date(occurredAt.getTime() - 1),
        new Date(occurredAt.getTime() + 1),
      );
      expect(after[0].attribution_state).toBe("unknown_history");
    } finally {
      if (oldLinkageKey === undefined)
        delete process.env.PERFORMANCE_LINKAGE_HMAC_KEY;
      else process.env.PERFORMANCE_LINKAGE_HMAC_KEY = oldLinkageKey;
    }
  });

  it("erases all workspace-owned Performance facts in the caller's transaction", async () => {
    const workspaceId = randomUUID();
    const sourceId = randomUUID();
    workspaces.push(workspaceId);
    await getTestSql()`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state)
      VALUES(${sourceId},${workspaceId},'erase-source','youtube','active')`;
    await insertConversionBatch({
      context: context(workspaceId),
      sourceId,
      namespaceId: null,
      consentGeneration: 0,
      attributionAllowed: false,
      items: [
        {
          sourceEventId: "erase-event",
          revision: 1,
          type: "signup",
          occurredAt: new Date(),
        },
      ],
      idempotencyKey: "erasure-conversion-0001",
    });
    await getDb().transaction((transaction) =>
      erasePerformanceWorkspace(transaction, workspaceId),
    );
    const [sources] =
      await getTestSql()`SELECT count(*)::int AS count FROM performance_sources WHERE workspace_id=${workspaceId}`;
    const [conversions] =
      await getTestSql()`SELECT count(*)::int AS count FROM performance_conversion_revisions WHERE workspace_id=${workspaceId}`;
    const [keys] =
      await getTestSql()`SELECT count(*)::int AS count FROM performance_request_keys WHERE workspace_id=${workspaceId}`;
    expect(sources.count).toBe(0);
    expect(conversions.count).toBe(0);
    expect(keys.count).toBe(0);
  });

  it("runs retention against paired stale history and old conversions without dropping referenced learning evidence", async () => {
    const workspaceId = randomUUID();
    const sourceId = randomUUID();
    const oldRevisionId = randomUUID();
    const learningId = randomUUID();
    const decisionId = randomUUID();
    const namespaceId = randomUUID();
    const staleTokenHash = "b".repeat(64);
    workspaces.push(workspaceId);
    const sql = getTestSql();
    await sql`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state)
      VALUES(${sourceId},${workspaceId},'retention-source','meta','active')`;
    await sql`INSERT INTO performance_conversion_revisions(id,workspace_id,source_id,source_event_id,revision,payload_hash,conversion_type,occurred_at)
      VALUES(${oldRevisionId},${workspaceId},${sourceId},'old-retained-event',1,${"a".repeat(64)},'purchase',now()-interval '375 days')`;
    await sql`INSERT INTO performance_conversion_heads(workspace_id,source_id,source_event_id,revision_id,revision)
      VALUES(${workspaceId},${sourceId},'old-retained-event',${oldRevisionId},1)`;
    await sql`INSERT INTO performance_token_history_epochs(workspace_id,namespace_id,token_hash)
      VALUES(${workspaceId},${namespaceId},${staleTokenHash})`;
    await sql`INSERT INTO performance_history_coverage(workspace_id,namespace_id,token_hash,interval_start,interval_end,closed_through,complete,verified_at,epoch)
      VALUES(${workspaceId},${namespaceId},${staleTokenHash},now()-interval '10 days',now()-interval '1 day',now()-interval '1 day',true,now(),0)`;
    await sql`INSERT INTO performance_learnings(id,workspace_id,canonical_query,policy_version,evidence_hash,status,created_at)
      VALUES(${learningId},${workspaceId},'{}'::jsonb,'test',${"c".repeat(64)},'insufficient',now()-interval '400 days')`;
    await sql`INSERT INTO performance_decisions(id,workspace_id,learning_id,actor_id,created_at)
      VALUES(${decisionId},${workspaceId},${learningId},'retention-test-owner',now())`;

    const result = await runRetentionSweep({
      workspaceId,
      initiatorUserId: "retention-test-owner",
      transaction: undefined,
    });
    expect(result.state).toBe("done");
    const erasedOldFacts = result.erasedOldFacts;
    if (!erasedOldFacts) throw new Error("retention sweep did not run");
    expect(erasedOldFacts.conversions).toBe(1);
    expect(erasedOldFacts.learnings).toBe(0);
    const [oldConversion] =
      await sql`SELECT id FROM performance_conversion_revisions
      WHERE workspace_id=${workspaceId} AND id=${oldRevisionId}`;
    const [history] =
      await sql`SELECT e.token_hash,c.token_hash AS coverage_hash
      FROM performance_token_history_epochs e LEFT JOIN performance_history_coverage c
        ON c.workspace_id=e.workspace_id AND c.namespace_id=e.namespace_id AND c.token_hash=e.token_hash
      WHERE e.workspace_id=${workspaceId} AND e.token_hash=${staleTokenHash}`;
    const [retainedLearning] = await sql`SELECT id FROM performance_learnings
      WHERE workspace_id=${workspaceId} AND id=${learningId}`;
    expect(oldConversion).toBeUndefined();
    expect(history).toBeUndefined();
    expect(retainedLearning.id).toBe(learningId);
  });

  it("fails closed when a browser owner has no signed source import grant", async () => {
    const workspaceId = randomUUID();
    const sourceId = randomUUID();
    workspaces.push(workspaceId);
    const handlers = createPerformanceHandlers();
    const request = new Request(
      "https://example.test/api/performance/conversions/import",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": "owner-import-request-0001",
        },
        body: JSON.stringify({
          sourceId,
          items: [
            {
              sourceEventId: "owner-import-event",
              revision: 1,
              type: "signup",
              occurredAt: new Date().toISOString(),
              token: "raw-token-never-stored-with-consent-off",
            },
          ],
        }),
      },
    );
    await expect(
      getDb().transaction((transaction) =>
        runPerformanceHandlerInTransaction(
          request,
          transaction,
          { ...context(workspaceId), transaction },
          (scopedRequest) => handlers.importConversions(scopedRequest),
        ),
      ),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE", status: 503 });
    const [stored] =
      await getTestSql()`SELECT token_hash,token_namespace_id FROM performance_conversion_revisions
      WHERE workspace_id=${workspaceId} AND source_id=${sourceId} AND source_event_id='owner-import-event'`;
    expect(stored).toBeUndefined();
  });

  it("accepts a source-signed import once and replays only identical nonce content", async () => {
    const workspaceId = randomUUID();
    const userId = randomUUID();
    const sourceId = randomUUID();
    const namespaceId = randomUUID();
    workspaces.push(workspaceId);
    identityWorkspaces.push({ workspaceId, userId });
    const sql = getTestSql();
    await sql`INSERT INTO users(id,clerk_user_id,email)
      VALUES(${userId},${`perf-owner-${userId}`},${`perf-${userId}@example.test`})`;
    await sql`INSERT INTO identity_workspaces(id,name,owner_user_id)
      VALUES(${workspaceId},'Performance import test',${userId})`;
    await sql`INSERT INTO identity_memberships(workspace_id,user_id)
      VALUES(${workspaceId},${userId})`;
    await sql`INSERT INTO performance_sources(id,workspace_id,source_key,provider,state,token_namespace_id)
      VALUES(${sourceId},${workspaceId},'signed-import-source','meta','active',${namespaceId})`;

    const oldEnv = {
      token: process.env.INTERNAL_JOB_TOKEN,
      scopes: process.env.INTERNAL_JOB_SCOPES,
      grants: process.env.PERFORMANCE_SOURCE_IMPORT_GRANTS,
    };
    const serviceToken = "test-performance-service-token-000000000000";
    const secret = Buffer.alloc(32, 17);
    process.env.INTERNAL_JOB_TOKEN = serviceToken;
    process.env.INTERNAL_JOB_SCOPES = "performance.jobs.run";
    process.env.PERFORMANCE_SOURCE_IMPORT_GRANTS = JSON.stringify([
      {
        sourceId,
        workspaceId,
        initiatorUserId: userId,
        tokenNamespaceId: namespaceId,
        enabled: true,
        operations: ["conversions"],
        secret: secret.toString("hex"),
      },
    ]);

    const pathname = `/api/workspaces/${workspaceId}/performance/conversions/import`;
    const url = `https://example.test${pathname}`;
    const occurredAt = new Date().toISOString();
    const signedItems = Array.from({ length: 100 }, (_, index) => ({
      sourceEventId: `signed-event-${index}`.padEnd(200, "x"),
      revision: 1,
      type: "signup",
      occurredAt,
      token: null,
    }));
    const body = JSON.stringify({
      sourceId,
      items: signedItems,
    });
    const timestamp = String(Date.now());
    const nonce = "0123456789abcdef_SIGNEDIMPORT";
    const idempotencyKey = "signed-source-import-0001";
    const requestHash = createHash("sha256").update(body).digest("hex");
    const signature = signSourceImport(secret, {
      sourceId,
      method: "POST",
      pathname,
      timestamp,
      nonce,
      requestHash,
      idempotencyKey,
    });
    const makeRequest = (payload = body, signatureValue = signature) =>
      new Request(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${serviceToken}`,
          "content-type": "application/json",
          "idempotency-key": idempotencyKey,
          "x-performance-source-id": sourceId,
          "x-performance-timestamp": timestamp,
          "x-performance-nonce": nonce,
          "x-performance-signature": signatureValue,
        },
        body: payload,
      });
    const route = performanceSignedImportRoute(
      createPerformanceHandlers().importConversions,
      "conversions",
      async () => ({
        decision: "allowed",
        reason: "approved",
        policyVersion: "test-policy-v1",
        effectiveAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    const routeContext = { params: Promise.resolve({ workspaceId }) };

    try {
      const first = await route(makeRequest(), routeContext);
      expect(first.status).toBe(200);
      const firstBody = await first.json();
      const duplicate = await route(makeRequest(), routeContext);
      expect(duplicate.status).toBe(200);
      expect(await duplicate.json()).toEqual(
        expect.objectContaining({ data: firstBody.data }),
      );
      const alteredBody = JSON.stringify({
        sourceId,
        items: [
          {
            sourceEventId: "signed-event-altered",
            revision: 1,
            type: "signup",
            occurredAt: new Date().toISOString(),
          },
        ],
      });
      const alteredSignature = signSourceImport(secret, {
        sourceId,
        method: "POST",
        pathname,
        timestamp,
        nonce,
        requestHash: createHash("sha256").update(alteredBody).digest("hex"),
        idempotencyKey,
      });
      const altered = await route(
        makeRequest(alteredBody, alteredSignature),
        routeContext,
      );
      expect(altered.status).toBe(409);
      const [stored] =
        await sql`SELECT count(*)::int AS count FROM performance_conversion_revisions
        WHERE workspace_id=${workspaceId} AND source_id=${sourceId}`;
      const [nonces] =
        await sql`SELECT count(*)::int AS count FROM performance_source_import_nonces
        WHERE workspace_id=${workspaceId} AND source_id=${sourceId}`;
      expect(stored.count).toBe(100);
      expect(nonces.count).toBe(1);

      const userActor = {
        userId,
        clerkUserId: `perf-owner-${userId}`,
        sessionId: `perf-session-${userId}`,
      } as unknown as Actor;
      await withWorkspaceMutation(userActor, workspaceId, "owner", (tx) =>
        updateConsent(
          {
            ...context(workspaceId, userId),
            permissions: new Set(["performance:read", "performance:write"]),
            transaction: tx,
          },
          true,
        ),
      );
      const raceEvent = {
        sourceId,
        items: [
          {
            sourceEventId: "consent-race-event",
            revision: 1,
            type: "signup",
            occurredAt: new Date().toISOString(),
            token: "consent-race-token",
          },
        ],
      };
      const raceBody = JSON.stringify(raceEvent);
      const raceTimestamp = String(Date.now());
      const raceNonce = "0123456789abcdef_CONSENTRACE";
      const raceKey = "signed-consent-race-import-0001";
      const raceSignature = signSourceImport(secret, {
        sourceId,
        method: "POST",
        pathname,
        timestamp: raceTimestamp,
        nonce: raceNonce,
        requestHash: createHash("sha256").update(raceBody).digest("hex"),
        idempotencyKey: raceKey,
      });
      const raceRequest = new Request(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${serviceToken}`,
          "content-type": "application/json",
          "idempotency-key": raceKey,
          "x-performance-source-id": sourceId,
          "x-performance-timestamp": raceTimestamp,
          "x-performance-nonce": raceNonce,
          "x-performance-signature": raceSignature,
        },
        body: raceBody,
      });
      const [raceResponse] = await Promise.all([
        route(raceRequest, routeContext),
        withWorkspaceMutation(userActor, workspaceId, "owner", (tx) =>
          updateConsent(
            {
              ...context(workspaceId, userId),
              permissions: new Set(["performance:read", "performance:write"]),
              transaction: tx,
            },
            false,
          ),
        ),
      ]);
      expect(raceResponse.status).toBe(200);
      const [raceStored] =
        await sql`SELECT token_hash FROM performance_conversion_revisions
        WHERE workspace_id=${workspaceId} AND source_id=${sourceId}
          AND source_event_id='consent-race-event' AND revision=1`;
      expect(raceStored.token_hash).toBeNull();
    } finally {
      if (oldEnv.token === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = oldEnv.token;
      if (oldEnv.scopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = oldEnv.scopes;
      if (oldEnv.grants === undefined)
        delete process.env.PERFORMANCE_SOURCE_IMPORT_GRANTS;
      else process.env.PERFORMANCE_SOURCE_IMPORT_GRANTS = oldEnv.grants;
    }
  });
});
