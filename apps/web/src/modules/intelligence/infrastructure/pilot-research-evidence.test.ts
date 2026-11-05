import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import {
  type ServiceCapability,
  serviceCapabilityForCli,
} from "@/lib/jobs/service";
import type { PilotProducerEvidenceCommand } from "@/modules/billing/application/pilot-ports";
import { createIntelligencePilotResearchEvidenceVerifier } from "./pilot-research-evidence";

const workspace = "10000000-0000-4000-8000-000000000001";
const job = "10000000-0000-4000-8000-000000000002";
const reservation = "10000000-0000-4000-8000-000000000003";
const revision = "10000000-0000-4000-8000-000000000004";
const other = "10000000-0000-4000-8000-000000000005";
const command = {
  reservationId: reservation,
  producerOperationId: job,
  evidenceRevision: revision,
};
const aggregate = (decision = "capture") => ({
  workspace_id: workspace,
  job_id: job,
  reservation_id: reservation,
  protocol: "pilot_research_v1",
  final_revision_id: revision,
  revision_id: revision,
  decision,
  result_hash: "ab".repeat(32),
  producer_version: "3",
  operation_producer_version: "3",
  reconciliation_epoch: "2",
  operation_reconciliation_epoch: "2",
});
function fixture(decision = "capture") {
  const replies: unknown[] = [
    [{ workspace_id: workspace, job_id: job, reservation_id: reservation }],
    [{ decision }],
    [aggregate(decision)],
  ];
  const queries: { sql: string; params: unknown[] }[] = [];
  const execute = vi.fn(async (statement: SQL) => {
    queries.push(new PgDialect().sqlToQuery(statement));
    return replies[queries.length - 1];
  });
  const tx = { execute } as unknown as AppTx;
  const verifier = createIntelligencePilotResearchEvidenceVerifier();
  const capability = serviceCapabilityForCli("intelligence.jobs.run");
  return {
    replies,
    queries,
    execute,
    tx,
    capability,
    run: (input: PilotProducerEvidenceCommand = command, cap = capability) =>
      verifier.verifyPersistedEvidenceInTransaction(tx, cap, input),
  };
}

beforeEach(() => {
  vi.stubEnv("INTERNAL_JOB_TOKEN", "controlled-local-test-token-32-characters");
  vi.stubEnv("INTERNAL_JOB_SCOPES", "intelligence.jobs.run,billing.jobs.run");
});
afterEach(() => vi.unstubAllEnvs());

describe("controlled persisted research verifier (no native SQL execution)", () => {
  it.each(["capture", "release"])(
    "projects exact one-unit %s from validated persisted aggregate",
    async (decision) => {
      const f = fixture(decision);
      expect(await f.run()).toEqual({
        producer: "intelligence",
        producerOperationId: job,
        lines: [
          {
            meter: "intelligence.research",
            originallyHeld: "1",
            approvedGrowth: "0",
            stillHeld: "0",
            committed: decision === "capture" ? "1" : "0",
            released: decision === "release" ? "1" : "0",
            resourceId: job,
            evidenceId: revision,
            evidenceRevision: revision,
            producerVersion: 3,
            resultHash: "ab".repeat(32),
          },
        ],
      });
      expect(f.queries).toHaveLength(3);
      expect(f.queries[0].params).toEqual([job, reservation]);
      expect(f.queries[0].sql).not.toMatch(/FOR UPDATE/i);
      expect(f.queries[1].sql).toContain(
        "intelligence_research_assert_producer_facts",
      );
      expect(f.queries[1].params).toEqual([workspace, job]);
      expect(f.queries[2].params).toEqual([
        workspace,
        job,
        reservation,
        revision,
      ]);
      expect(f.queries[2].sql).toContain(
        "JOIN intelligence_research_aggregates",
      );
      expect(f.queries.map((q) => q.sql).join(" ")).not.toMatch(
        /assert_family|settlement_evidence|identity_audit_events|\bINSERT\b|\bUPDATE\b/i,
      );
    },
  );
  it("accepts the driver's rows envelope and exact replay without writes", async () => {
    const f = fixture();
    f.replies.forEach((r, i) => {
      f.replies[i] = { rows: r };
    });
    const first = await f.run();
    f.queries.length = 0;
    expect(await f.run()).toEqual(first);
  });
  it("cannot settle held/unknown producer state", async () => {
    const f = fixture("held");
    await expect(f.run()).rejects.toThrow(
      "research_terminal_evidence_unavailable",
    );
    expect(f.execute).toHaveBeenCalledTimes(2);
  });
  it.each([
    null,
    [],
    {},
    [{ decision: "capture" }, { decision: "capture" }],
    [{ decision: "unknown" }],
    [{ decision: "release", count: 1 }],
  ])("rejects malformed producer validation response %j", async (response) => {
    const f = fixture();
    f.replies[1] = response;
    await expect(f.run()).rejects.toThrow();
    expect(f.execute).toHaveBeenCalledTimes(2);
  });
  it.each([
    null,
    [],
    {},
    [{ workspace_id: workspace, job_id: other, reservation_id: reservation }],
    [{ workspace_id: workspace, job_id: job, reservation_id: other }],
    [{ workspace_id: "not-a-uuid", job_id: job, reservation_id: reservation }],
  ])("rejects absent or foreign operation locator %j", async (response) => {
    const f = fixture();
    f.replies[0] = response;
    await expect(f.run()).rejects.toThrow();
    expect(f.execute).toHaveBeenCalledTimes(1);
  });
  it("rejects ambiguous locator result without calling the locking SQL helper", async () => {
    const f = fixture();
    f.replies[0] = [
      ...(f.replies[0] as unknown[]),
      ...(f.replies[0] as unknown[]),
    ];
    await expect(f.run()).rejects.toThrow();
    expect(f.execute).toHaveBeenCalledTimes(1);
  });
  it.each([
    { reservationId: "invalid" },
    { producerOperationId: other.toUpperCase().replace("1000", "ABCD") },
    { evidenceRevision: "not-a-revision" },
    { workspaceId: workspace },
    { committed: "1" },
    { resultHash: "ab".repeat(32) },
  ])(
    "rejects invalid locators or caller proof fields before reads %j",
    async (change) => {
      const f = fixture();
      await expect(f.run({ ...command, ...change })).rejects.toThrow();
      expect(f.execute).not.toHaveBeenCalled();
    },
  );
  it("requires genuine capability rather than a purpose-shaped object", async () => {
    const f = fixture();
    await expect(
      f.run(command, { purpose: "intelligence.jobs.run" } as ServiceCapability),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.execute).not.toHaveBeenCalled();
  });
  it("rejects a genuine different-purpose capability", async () => {
    const f = fixture();
    await expect(
      f.run(command, serviceCapabilityForCli("billing.jobs.run")),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.execute).not.toHaveBeenCalled();
  });
  it("rechecks current scope before the first read", async () => {
    const f = fixture();
    vi.stubEnv("INTERNAL_JOB_SCOPES", "");
    await expect(f.run()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.execute).not.toHaveBeenCalled();
  });
  it.each([0, 1, 2])(
    "rejects scope revocation across awaited read %i",
    async (target) => {
      const f = fixture();
      let calls = 0;
      f.execute.mockImplementation(async () => {
        const index = calls++;
        await Promise.resolve();
        if (index === target) vi.stubEnv("INTERNAL_JOB_SCOPES", "");
        return f.replies[index];
      });
      await expect(f.run()).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(calls).toBe(target + 1);
    },
  );
  it.each([0, 1, 2])(
    "propagates database failure at step %i without projecting settlement",
    async (target) => {
      const f = fixture();
      let calls = 0;
      f.execute.mockImplementation(async () => {
        const index = calls++;
        if (index === target) throw Error("controlled SQL rejection");
        return f.replies[index];
      });
      await expect(f.run()).rejects.toThrow("controlled SQL rejection");
      expect(calls).toBe(target + 1);
    },
  );
  it.each([
    { workspace_id: other },
    { job_id: other },
    { reservation_id: other },
    { revision_id: other },
    { final_revision_id: other },
    { protocol: "legacy" },
    { decision: "release" },
    { result_hash: "not-a-hash" },
    { producer_version: "0", operation_producer_version: "0" },
    {
      producer_version: "9000000000000001",
      operation_producer_version: "9000000000000001",
    },
    { producer_version: "1e3", operation_producer_version: "1e3" },
    { producer_version: "03", operation_producer_version: "03" },
    { producer_version: "4" },
    { reconciliation_epoch: "3" },
    { reconciliation_epoch: "-1", operation_reconciliation_epoch: "-1" },
    {
      reconciliation_epoch: "9000000000000001",
      operation_reconciliation_epoch: "9000000000000001",
    },
  ])(
    "rejects unsafe or inconsistent persisted aggregate %j",
    async (change) => {
      const f = fixture();
      f.replies[2] = [{ ...aggregate(), ...change }];
      await expect(f.run()).rejects.toThrow();
    },
  );
  it.each([[], [aggregate(), aggregate()], null])(
    "rejects missing/ambiguous aggregate %j",
    async (reply) => {
      const f = fixture();
      f.replies[2] = reply;
      await expect(f.run()).rejects.toThrow();
    },
  );
  it("projects maximum permitted version exactly and accepts epoch zero", async () => {
    const f = fixture();
    f.replies[2] = [
      {
        ...aggregate(),
        producer_version: "9000000000000000",
        operation_producer_version: "9000000000000000",
        reconciliation_epoch: "0",
        operation_reconciliation_epoch: "0",
      },
    ];
    expect((await f.run()).lines[0].producerVersion).toBe(9000000000000000);
  });
  it("copies validated locators before awaits so caller mutation cannot rebind later reads", async () => {
    const f = fixture(),
      mutable = { ...command };
    const original = f.execute.getMockImplementation();
    f.execute.mockImplementation(async (statement) => {
      const response = await original?.(statement);
      mutable.evidenceRevision = other;
      mutable.producerOperationId = other;
      return response;
    });
    expect((await f.run(mutable)).producerOperationId).toBe(job);
    expect(f.queries[2].params).toEqual([
      workspace,
      job,
      reservation,
      revision,
    ]);
  });
});
