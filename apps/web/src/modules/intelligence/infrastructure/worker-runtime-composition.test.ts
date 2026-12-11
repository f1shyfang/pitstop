import { beforeEach, expect, it, vi } from "vitest";
import type { ServiceCapability } from "@/lib/jobs/service";

const harness = vi.hoisted(() => ({
  capability: {} as ServiceCapability,
  transaction: vi.fn(),
  pilot: vi.fn(),
  pendingInvalidations: vi.fn(),
  expiredResearchJobs: vi.fn(),
  runnableResearchJobs: vi.fn(),
  assertCapability: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({ appendAudit: vi.fn() }));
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
    pendingInvalidations = harness.pendingInvalidations;
    expiredResearchJobs = harness.expiredResearchJobs;
    runnableResearchJobs = harness.runnableResearchJobs;
  },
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
  harness.pendingInvalidations.mockResolvedValue([
    { id: "event", workspace_id: "workspace", destination: "planning" },
  ]);
  harness.expiredResearchJobs.mockResolvedValue([]);
  harness.runnableResearchJobs.mockResolvedValue([]);
});

it("preserves the default Pilot batch, remaining legacy budget, and unbound Planning outbox", async () => {
  await expect(runIntelligenceWorkerFromCli(options)).resolves.toEqual({
    jobsClaimed: 1,
    jobsFinished: 1,
    outboxDelivered: 0,
    outboxPending: 1,
    continuation: true,
  });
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
