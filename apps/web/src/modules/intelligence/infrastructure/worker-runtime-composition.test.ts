import { beforeEach, expect, it, vi } from "vitest";
import type { ServiceCapability } from "@/lib/jobs/service";
import { IntelligenceError } from "../domain/errors";

const harness = vi.hoisted(() => ({
  capability: {} as ServiceCapability,
  transaction: vi.fn(),
  pilot: vi.fn(),
  expireRetainedContent: vi.fn(),
  expiredRetainedContentSummary: vi.fn(),
  clearExpiredOrdinaryReceipts: vi.fn(),
  expiredOrdinaryReceiptCount: vi.fn(),
  clearExpiredTerminalQueries: vi.fn(),
  expiredTerminalQueryCount: vi.fn(),
  pendingInvalidations: vi.fn(),
  pendingInvalidationCount: vi.fn(),
  pendingInvalidationSummary: vi.fn(),
  recordPlanningInvalidationFailure: vi.fn(),
  planningInvalidation: vi.fn(),
  expiredResearchJobs: vi.fn(),
  runnableResearchJobs: vi.fn(),
  assertCapability: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({
  appendAudit: vi.fn(),
  registerAuditActions: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({ transaction: harness.transaction }),
}));
vi.mock("@/lib/jobs/service", () => ({
  assertServiceCapability: harness.assertCapability,
  serviceCapabilityForCli: () => harness.capability,
  requireServiceCapability: () => harness.capability,
  withServiceWorkspaceMutation: vi.fn(() => {
    throw Error("Unexpected legacy mutation");
  }),
}));
vi.mock("./drizzle-repository", () => ({
  IntelligenceRepository: class {
    expireRetainedContent = harness.expireRetainedContent;
    expiredRetainedContentSummary = harness.expiredRetainedContentSummary;
    clearExpiredOrdinaryReceipts = harness.clearExpiredOrdinaryReceipts;
    expiredOrdinaryReceiptCount = harness.expiredOrdinaryReceiptCount;
    clearExpiredTerminalQueries = harness.clearExpiredTerminalQueries;
    expiredTerminalQueryCount = harness.expiredTerminalQueryCount;
    pendingInvalidations = harness.pendingInvalidations;
    pendingInvalidationCount = harness.pendingInvalidationCount;
    pendingInvalidationSummary = harness.pendingInvalidationSummary;
    recordPlanningInvalidationFailure =
      harness.recordPlanningInvalidationFailure;
    expiredResearchJobs = harness.expiredResearchJobs;
    runnableResearchJobs = harness.runnableResearchJobs;
  },
}));
vi.mock("./planning-invalidation-coordinator", () => ({
  deliverPlanningInvalidation: harness.planningInvalidation,
}));
vi.mock("./pilot-research-worker", () => ({
  runPilotSourceResearchBatch: harness.pilot,
}));
vi.mock("./research-terminal", () => ({
  commitResearchTerminal: vi.fn(),
  expireResearchTerminal: vi.fn(),
}));
vi.mock("./providers/meta-ad-library", () => ({
  readCompetitorAds: vi.fn(() => {
    throw Error("Unexpected provider call");
  }),
}));
vi.mock("./providers/tavily-search", () => ({
  searchSources: vi.fn(() => {
    throw Error("Unexpected provider call");
  }),
}));

import {
  runIntelligenceWorkerFromCli,
  runIntelligenceWorkerWithCapabilityForTests,
} from "./worker-runtime";

const options = { maxJobs: 3, maxOutbox: 10, maxRuntimeMs: 1_000 };

beforeEach(() => {
  vi.clearAllMocks();
  harness.transaction.mockImplementation(async (run) => run({}));
  harness.pilot.mockResolvedValue({
    jobsConsidered: 2,
    jobsClaimed: 1,
    jobsFinished: 1,
    continuation: true,
  });
  harness.expireRetainedContent.mockResolvedValue({
    evidenceExpired: 0,
    insightsExpired: 0,
  });
  harness.expiredRetainedContentSummary.mockResolvedValue({
    expiredEvidencePending: 0,
    expiredInsightsPending: 0,
  });
  harness.clearExpiredOrdinaryReceipts.mockResolvedValue(0);
  harness.expiredOrdinaryReceiptCount.mockResolvedValue(0);
  harness.clearExpiredTerminalQueries.mockResolvedValue(0);
  harness.expiredTerminalQueryCount.mockResolvedValue(0);
  harness.pendingInvalidations.mockResolvedValue([
    { id: "event", workspace_id: "workspace", destination: "planning" },
  ]);
  harness.pendingInvalidationCount.mockResolvedValue(0);
  harness.pendingInvalidationSummary.mockImplementation(async () => ({
    pending: await harness.pendingInvalidationCount(),
    due: 0,
    overdue: 0,
    oldestPendingAgeSeconds: null,
  }));
  harness.planningInvalidation.mockResolvedValue(true);
  harness.expiredResearchJobs.mockResolvedValue([]);
  harness.runnableResearchJobs.mockResolvedValue([]);
});

it("preserves the default Pilot batch, remaining legacy budget, and delivers existing Planning work by default", async () => {
  await expect(runIntelligenceWorkerFromCli(options)).resolves.toEqual({
    evidenceExpired: 0,
    insightsExpired: 0,
    ordinaryReceiptsCleared: 0,
    expiredEvidencePending: 0,
    expiredInsightsPending: 0,
    expiredOrdinaryReceiptsPending: 0,
    terminalQueriesCleared: 0,
    terminalQueriesPending: 0,
    jobsClaimed: 1,
    jobsFinished: 1,
    outboxDelivered: 1,
    outboxPending: 0,
    outboxDue: 0,
    outboxOverdue: 0,
    outboxOldestPendingAgeSeconds: null,
    continuation: true,
  });
  expect(harness.planningInvalidation).toHaveBeenCalledWith(
    expect.anything(),
    harness.capability,
    { workspaceId: "workspace", eventId: "event" },
  );
  expect(harness.pilot).toHaveBeenCalledWith(
    harness.capability,
    expect.objectContaining(options),
  );
  expect(harness.runnableResearchJobs).toHaveBeenCalledWith(
    expect.anything(),
    1,
  );
  expect(harness.assertCapability).toHaveBeenCalledWith(
    harness.capability,
    "intelligence.jobs.run",
  );
});

it("does not discover legacy candidates when Pilot consumes the job budget", async () => {
  harness.pilot.mockResolvedValue({
    jobsConsidered: options.maxJobs,
    jobsClaimed: 2,
    jobsFinished: 2,
    continuation: false,
  });
  await expect(runIntelligenceWorkerFromCli(options)).resolves.toMatchObject({
    jobsClaimed: 2,
    jobsFinished: 2,
  });
  expect(harness.runnableResearchJobs).not.toHaveBeenCalled();
});

it("passes the live transaction and service capability to an explicitly bound Planning coordinator", async () => {
  harness.pendingInvalidations.mockResolvedValue([
    {
      id: "planning-event",
      workspace_id: "workspace",
      destination: "planning",
    },
    { id: "other-event", workspace_id: "workspace", destination: "other" },
  ]);
  harness.pendingInvalidationCount.mockResolvedValue(1);
  let activeTransaction: unknown;
  harness.transaction.mockImplementation(async (run) => {
    activeTransaction = {};
    try {
      return await run(activeTransaction);
    } finally {
      activeTransaction = undefined;
    }
  });
  const planningInvalidation = vi.fn(async (tx, capability, input) => {
    expect(activeTransaction).toBe(tx);
    expect(capability).toBe(harness.capability);
    expect(input).toEqual({
      workspaceId: "workspace",
      eventId: "planning-event",
    });
    return true;
  });
  const unused = vi.fn(() => {
    throw Error("Unexpected provider or billing call");
  });
  const result = await runIntelligenceWorkerWithCapabilityForTests(
    harness.capability,
    options,
    {
      billing: {
        reserve: unused,
        capture: unused,
        release: unused,
        reconcile: unused,
      },
      schedulerEnabled: true,
      providerPorts: { discover: unused },
      planningInvalidation,
    },
  );
  expect(result).toMatchObject({ outboxDelivered: 1, outboxPending: 1 });
  expect(planningInvalidation).toHaveBeenCalledOnce();
  expect(harness.pilot).not.toHaveBeenCalled();
  expect(unused).not.toHaveBeenCalled();
});

it("keeps failed delivery pending after rollback and processes later work within the cap", async () => {
  harness.pendingInvalidations.mockResolvedValue([
    { id: "ambiguous", workspace_id: "workspace", destination: "planning" },
    { id: "supported", workspace_id: "workspace", destination: "planning" },
  ]);
  harness.planningInvalidation
    .mockRejectedValueOnce(Error("private source text must not escape"))
    .mockResolvedValueOnce(true);
  harness.pendingInvalidationCount.mockResolvedValue(3);
  const result = await runIntelligenceWorkerFromCli({
    ...options,
    maxOutbox: 2,
  });
  expect(result).toMatchObject({
    outboxDelivered: 1,
    outboxPending: 3,
    continuation: true,
  });
  expect(harness.planningInvalidation).toHaveBeenCalledTimes(2);
  expect(harness.recordPlanningInvalidationFailure).toHaveBeenCalledWith(
    expect.anything(),
    "workspace",
    "ambiguous",
  );
});

it("reports durable pending work without selecting or delivering at zero outbox budget", async () => {
  harness.pendingInvalidationCount.mockResolvedValue(7);
  const result = await runIntelligenceWorkerFromCli({
    ...options,
    maxOutbox: 0,
  });
  expect(result).toMatchObject({
    outboxDelivered: 0,
    outboxPending: 7,
    continuation: true,
  });
  expect(harness.pendingInvalidations).not.toHaveBeenCalled();
  expect(harness.planningInvalidation).not.toHaveBeenCalled();
});

it("does not deliver after Pilot has consumed the deadline, and still reports pending", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
  harness.pilot.mockImplementation(async () => {
    now.mockReturnValue(2_001);
    return {
      jobsConsidered: 0,
      jobsClaimed: 0,
      jobsFinished: 0,
      continuation: false,
    };
  });
  harness.pendingInvalidationCount.mockResolvedValue(2);
  try {
    expect(
      await runIntelligenceWorkerFromCli({ ...options, maxRuntimeMs: 1_000 }),
    ).toMatchObject({
      outboxDelivered: 0,
      outboxPending: 2,
      continuation: true,
    });
    expect(harness.pendingInvalidations).not.toHaveBeenCalled();
    expect(harness.planningInvalidation).not.toHaveBeenCalled();
  } finally {
    now.mockRestore();
  }
});

it("records only safe failure metadata in a separate transaction after delivery rollback", async () => {
  let failedTransaction: object | undefined;
  let rolledBack = false;
  harness.transaction.mockImplementation(async (run) => {
    try {
      return await run({});
    } catch (error) {
      rolledBack = true;
      throw error;
    }
  });
  harness.planningInvalidation.mockImplementationOnce(async (tx) => {
    failedTransaction = tx;
    throw Error("sensitive source text");
  });
  harness.recordPlanningInvalidationFailure.mockImplementationOnce(
    async (tx) => {
      expect(rolledBack).toBe(true);
      expect(tx).not.toBe(failedTransaction);
    },
  );
  harness.pendingInvalidationCount.mockResolvedValue(1);
  expect(await runIntelligenceWorkerFromCli(options)).toMatchObject({
    outboxDelivered: 0,
    outboxPending: 1,
  });
  expect(harness.recordPlanningInvalidationFailure).toHaveBeenCalledOnce();
});

it("takes the pending summary after legacy recovery rather than before later source work", async () => {
  const calls: string[] = [];
  harness.runnableResearchJobs.mockImplementation(async () => {
    calls.push("legacy");
    return [];
  });
  harness.pendingInvalidationCount.mockImplementation(async () => {
    calls.push("pending");
    return 4;
  });
  expect(await runIntelligenceWorkerFromCli(options)).toMatchObject({
    outboxPending: 4,
    continuation: true,
  });
  expect(calls).toEqual(["legacy", "pending"]);
});

it("cannot persist retry metadata when the service capability is revoked during failed delivery", async () => {
  let valid = true;
  harness.assertCapability.mockImplementation(() => {
    if (!valid) throw Error("revoked capability");
  });
  harness.planningInvalidation.mockImplementationOnce(async () => {
    valid = false;
    throw Error("delivery failed");
  });
  try {
    await expect(runIntelligenceWorkerFromCli(options)).rejects.toThrow(
      "revoked capability",
    );
    expect(harness.recordPlanningInvalidationFailure).not.toHaveBeenCalled();
  } finally {
    harness.assertCapability.mockReset();
  }
});

it("caps a caller's25-event request at ten actual deliveries", async () => {
  harness.pendingInvalidations.mockImplementation(async (_tx, limit) =>
    Array.from({ length: limit }, (_, index) => ({
      id: `event-${index}`,
      workspace_id: "workspace",
      destination: "planning",
    })),
  );
  await runIntelligenceWorkerFromCli({ ...options, maxOutbox: 25 });
  expect(harness.planningInvalidation).toHaveBeenCalledTimes(10);
});

it("reports overdue backlog and emits only aggregate content-free warning fields", async () => {
  harness.pendingInvalidationSummary.mockResolvedValue({
    pending: 7,
    due: 1,
    overdue: 3,
    oldestPendingAgeSeconds: 90000,
  });
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    expect(await runIntelligenceWorkerFromCli(options)).toMatchObject({
      outboxPending: 7,
      outboxDue: 1,
      outboxOverdue: 3,
      outboxOldestPendingAgeSeconds: 90000,
    });
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      "intelligence.invalidation_pending_overdue",
      { pending: 7, overdue: 3, oldestPendingAgeSeconds: 90000 },
    );
  } finally {
    warning.mockRestore();
  }
});

it("clears terminal query text before Pilot/provider work without consuming research budgets", async () => {
  const order: string[] = [];
  harness.clearExpiredTerminalQueries.mockImplementationOnce(async () => {
    order.push("retention");
    return 2;
  });
  harness.pilot.mockImplementationOnce(async () => {
    order.push("pilot");
    return {
      jobsConsidered: 2,
      jobsClaimed: 1,
      jobsFinished: 1,
      continuation: false,
    };
  });
  harness.expiredTerminalQueryCount.mockResolvedValue(3);
  expect(await runIntelligenceWorkerFromCli(options)).toMatchObject({
    terminalQueriesCleared: 2,
    terminalQueriesPending: 3,
    jobsClaimed: 1,
    jobsFinished: 1,
    continuation: true,
  });
  expect(order).toEqual(["retention", "pilot"]);
  expect(harness.runnableResearchJobs).toHaveBeenCalledWith(
    expect.anything(),
    1,
  );
});

it("rolls maintenance failure back before any provider batch and does not report a false cleared count", async () => {
  harness.clearExpiredTerminalQueries.mockRejectedValueOnce(
    Error("controlled same-transaction scrub audit failure"),
  );
  await expect(runIntelligenceWorkerFromCli(options)).rejects.toThrow(
    "controlled same-transaction scrub audit failure",
  );
  expect(harness.pilot).not.toHaveBeenCalled();
  expect(harness.planningInvalidation).not.toHaveBeenCalled();
});

it("expires content and ordinary receipts before provider work and reports final due maintenance", async () => {
  const order: string[] = [];
  harness.clearExpiredTerminalQueries.mockImplementation(async () => {
    order.push("query");
    return 0;
  });
  harness.expireRetainedContent.mockImplementation(async () => {
    order.push("content");
    return { evidenceExpired: 2, insightsExpired: 1 };
  });
  harness.clearExpiredOrdinaryReceipts.mockImplementation(async () => {
    order.push("receipt");
    return 3;
  });
  harness.pilot.mockImplementation(async () => {
    order.push("pilot");
    return {
      jobsConsidered: 3,
      jobsClaimed: 0,
      jobsFinished: 0,
      continuation: false,
    };
  });
  harness.expiredRetainedContentSummary.mockResolvedValue({
    expiredEvidencePending: 1,
    expiredInsightsPending: 2,
  });
  harness.expiredOrdinaryReceiptCount.mockResolvedValue(4);
  expect(
    await runIntelligenceWorkerFromCli({ ...options, maxOutbox: 0 }),
  ).toMatchObject({
    evidenceExpired: 2,
    insightsExpired: 1,
    ordinaryReceiptsCleared: 3,
    expiredEvidencePending: 1,
    expiredInsightsPending: 2,
    expiredOrdinaryReceiptsPending: 4,
    continuation: true,
  });
  expect(order).toEqual(["query", "content", "receipt", "pilot"]);
});
it("does not start provider work or receipt removal when content maintenance audit fails", async () => {
  harness.expireRetainedContent.mockRejectedValue(
    new Error("controlled maintenance audit failure"),
  );
  await expect(runIntelligenceWorkerFromCli(options)).rejects.toThrow(
    "controlled maintenance audit failure",
  );
  expect(harness.clearExpiredOrdinaryReceipts).not.toHaveBeenCalled();
  expect(harness.pilot).not.toHaveBeenCalled();
});

it("keeps expired sources pending under a missing active key while allowing original Pilot reconciliation", async () => {
  vi.stubEnv("INTELLIGENCE_ERASURE_HMAC_KEYRING", "");
  harness.expireRetainedContent.mockImplementation(async (_tx, settings) => {
    if (settings.canExpireEvidence !== false)
      throw new IntelligenceError("unavailable", "erasure_keyring_unavailable");
    return { evidenceExpired: 0, insightsExpired: 1 };
  });
  harness.expiredRetainedContentSummary.mockResolvedValue({
    expiredEvidencePending: 1,
    expiredInsightsPending: 0,
  });
  const result = await runIntelligenceWorkerFromCli({
    ...options,
    maxOutbox: 0,
  });
  expect(result).toMatchObject({
    evidenceExpired: 0,
    insightsExpired: 1,
    expiredEvidencePending: 1,
    jobsFinished: 1,
    continuation: true,
  });
  expect(harness.pilot).toHaveBeenCalled();
  expect(harness.clearExpiredOrdinaryReceipts).toHaveBeenCalled();
  vi.unstubAllEnvs();
});
