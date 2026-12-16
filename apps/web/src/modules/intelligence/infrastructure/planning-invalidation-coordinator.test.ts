import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { deliverPlanningInvalidation } from "./planning-invalidation-coordinator";

const audit = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/audit", () => ({
  appendAudit: audit,
  registerAuditActions: vi.fn(),
}));
const workspaceId = "10000000-0000-4000-8000-000000000001",
  eventId = "20000000-0000-4000-8000-000000000001";
function fixture(
  options: {
    ambiguous?: boolean;
    empty?: boolean;
    forged?: boolean;
    revoked?: boolean;
    fault?: boolean;
  } = {},
) {
  const calls: string[] = [];
  let receipt: Record<string, unknown> | null = null;
  const event = {
    id: eventId,
    workspace_id: workspaceId,
    destination: "planning",
    event_protocol: options.ambiguous ? "legacy" : "research_use_v1",
    event_type: "redacted",
    generation: 9,
    evidence_id: "evidence",
    insight_id: options.ambiguous ? "insight" : null,
    audience_id: null,
    opportunity_id: null,
  };
  const uses = options.empty
    ? []
    : [
        { campaign_id: "campaign", version: 1, state: "current" },
        { campaign_id: "campaign", version: 2, state: "stale" },
      ];
  const tx = {
    execute: vi.fn(async (statement: SQL) => {
      const q = new PgDialect().sqlToQuery(statement);
      calls.push(q.sql);
      if (q.sql.includes("FROM identity_workspaces"))
        return [{ id: workspaceId }];
      if (q.sql.includes("FROM intelligence_invalidation_outbox"))
        return [event];
      if (
        q.sql.includes(
          "SELECT * FROM planning_intelligence_invalidation_receipts",
        )
      )
        return receipt
          ? [options.forged ? { ...receipt, insight_id: "wrong" } : receipt]
          : [];
      if (
        q.sql.includes("SELECT u.campaign_id,u.version,u.state") ||
        q.sql.startsWith("SELECT campaign_id,version")
      )
        return uses;
      if (
        q.sql.includes(
          "INSERT INTO planning_intelligence_invalidation_receipts",
        )
      ) {
        const p = q.params;
        receipt = {
          id: p[0],
          workspace_id: p[1],
          event_id: p[2],
          destination: "planning",
          event_protocol: p[3],
          event_type: p[4],
          generation: p[5],
          applied_generation: p[6],
          evidence_id: p[7],
          insight_id: p[8],
          audience_id: p[9],
          opportunity_id: p[10],
          stale_count: p[11],
          revoked_count: p[12],
          checked_count: p[13],
        };
        if (options.fault) throw Error("receipt insert failed");
      }
      if (q.sql.startsWith("UPDATE intelligence_invalidation_outbox"))
        return [{ id: eventId }];
      if (options.revoked && q.sql.includes("intelligence_workspace_state"))
        vi.stubEnv("INTERNAL_JOB_SCOPES", "");
      return [];
    }),
  } as unknown as AppTx;
  return {
    tx,
    calls,
    get receipt() {
      return receipt;
    },
  };
}
beforeEach(() => {
  vi.stubEnv("INTERNAL_JOB_TOKEN", "synthetic-test-token-".repeat(3));
  vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run");
  audit.mockClear();
});
afterEach(() => vi.unstubAllEnvs());
it("uses genuine capability and persisted locators, changes historical/current uses then verifies receipt before ACK/audit", async () => {
  const f = fixture(),
    cap = serviceCapabilityForCli("intelligence.jobs.run");
  expect(
    await deliverPlanningInvalidation(f.tx, cap, { workspaceId, eventId }),
  ).toBe(true);
  expect(f.receipt).toMatchObject({
    event_id: eventId,
    checked_count: 2,
    revoked_count: 2,
    stale_count: 0,
    applied_generation: 9,
  });
  expect(
    f.calls.filter((q) =>
      q.startsWith("UPDATE planning_campaign_research_uses"),
    ),
  ).toHaveLength(2);
  expect(
    f.calls.findIndex((q) =>
      q.includes("INSERT INTO planning_intelligence_invalidation_receipts"),
    ),
  ).toBeLessThan(
    f.calls.findIndex((q) =>
      q.startsWith("UPDATE intelligence_invalidation_outbox"),
    ),
  );
  expect(audit).toHaveBeenCalledWith(
    f.tx,
    expect.objectContaining({
      actorUserId: null,
      actorKind: "system",
      targetId: eventId,
    }),
  );
});
it.each([
  { ambiguous: true },
  { forged: true },
  { revoked: true },
  { fault: true },
])("fails closed before ACK for %j", async (options) => {
  const f = fixture(options),
    cap = serviceCapabilityForCli("intelligence.jobs.run");
  await expect(
    deliverPlanningInvalidation(f.tx, cap, { workspaceId, eventId }),
  ).rejects.toThrow();
  expect(
    f.calls.some((q) =>
      q.startsWith("UPDATE intelligence_invalidation_outbox"),
    ),
  ).toBe(false);
  expect(audit).not.toHaveBeenCalled();
});
it("ambiguous legacy checked-zero requires actual empty retained-use inventory", async () => {
  const f = fixture({ ambiguous: true, empty: true });
  expect(
    await deliverPlanningInvalidation(
      f.tx,
      serviceCapabilityForCli("intelligence.jobs.run"),
      { workspaceId, eventId },
    ),
  ).toBe(true);
  expect(f.receipt).toMatchObject({
    event_protocol: "legacy",
    evidence_id: "evidence",
    insight_id: "insight",
    checked_count: 0,
    revoked_count: 0,
  });
  expect(f.calls.some((q) => q.startsWith("SELECT campaign_id,version"))).toBe(
    true,
  );
});
it("structural fake capability performs no SQL", async () => {
  const f = fixture();
  await expect(
    deliverPlanningInvalidation(
      f.tx,
      { purpose: "intelligence.jobs.run" } as never,
      { workspaceId, eventId },
    ),
  ).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(f.calls).toEqual([]);
});
