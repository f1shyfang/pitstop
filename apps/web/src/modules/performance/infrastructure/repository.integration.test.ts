import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDb } from "@/lib/db";
import type { PerformanceActorContext } from "../domain/contracts";
import { insertConversionBatch, readAnalytics } from "./repository";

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
    vi.useFakeTimers();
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
});
