import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDb, getDb } from "@/lib/db";
import type { PerformanceActorContext } from "../domain/contracts";
import { createPerformanceHandlers } from "../presentation/handlers";
import { runPerformanceHandlerInTransaction } from "./identity-runtime";
import {
  claimAttributionJob,
  completeAttributionJob,
  erasePerformanceWorkspace,
  insertAdjustmentBatch,
  insertConversionBatch,
  readAnalytics,
  readConversions,
} from "./repository";

const testUrl = process.env.TEST_DATABASE_URL;
const integration = describe.skipIf(!testUrl);
const workspaces: string[] = [];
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
    entitlementVersion: 1,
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
});
