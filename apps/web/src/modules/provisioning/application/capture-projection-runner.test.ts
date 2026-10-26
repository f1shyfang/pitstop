import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  type CaptureProjectionRunnerStore,
  runCaptureProjectionBatch,
} from "./capture-projection-runner";

let previousEnvironment: {
  token: string | undefined;
  scopes: string | undefined;
};

beforeEach(() => {
  previousEnvironment = {
    token: process.env.INTERNAL_JOB_TOKEN,
    scopes: process.env.INTERNAL_JOB_SCOPES,
  };
});

afterEach(() => {
  if (previousEnvironment.token === undefined)
    delete process.env.INTERNAL_JOB_TOKEN;
  else process.env.INTERNAL_JOB_TOKEN = previousEnvironment.token;
  if (previousEnvironment.scopes === undefined)
    delete process.env.INTERNAL_JOB_SCOPES;
  else process.env.INTERNAL_JOB_SCOPES = previousEnvironment.scopes;
});

describe("capture projection runner", () => {
  it("keeps the projection batch bounded and accounts for every disposition", async () => {
    process.env.INTERNAL_JOB_TOKEN =
      "capture-projection-runner-test-token-012345";
    process.env.INTERNAL_JOB_SCOPES = "provisioning.jobs.run";
    const store: CaptureProjectionRunnerStore = {
      claimCaptureLookup: vi
        .fn()
        .mockResolvedValueOnce({
          outboxId: "10000000-0000-4000-8000-000000000001",
          operationId: "10000000-0000-4000-8000-000000000002",
          workspaceId: "10000000-0000-4000-8000-000000000003",
          orderId: "10000000-0000-4000-8000-000000000004",
          originalInitiatorId: "10000000-0000-4000-8000-000000000005",
          eventId: "10000000-0000-4000-8000-000000000006",
          leaseOwner: "worker",
          fenceVersion: 2,
        })
        .mockResolvedValueOnce({
          outboxId: "20000000-0000-4000-8000-000000000001",
          operationId: "20000000-0000-4000-8000-000000000002",
          workspaceId: "20000000-0000-4000-8000-000000000003",
          orderId: "20000000-0000-4000-8000-000000000004",
          originalInitiatorId: "20000000-0000-4000-8000-000000000005",
          eventId: "20000000-0000-4000-8000-000000000006",
          leaseOwner: "worker",
          fenceVersion: 3,
        })
        .mockResolvedValueOnce(null),
      projectCaptureLookup: vi
        .fn()
        .mockResolvedValueOnce({ disposition: "completed", outcome: "paid" })
        .mockResolvedValueOnce({ disposition: "retry" }),
    };
    const capability = serviceCapabilityForCli("provisioning.jobs.run");

    await expect(
      runCaptureProjectionBatch({
        store,
        capability,
        workerId: "worker",
        maxJobs: 2,
        leaseMilliseconds: 10_000,
      }),
    ).resolves.toEqual({
      claimed: 2,
      completed: 1,
      unknown: 1,
      failed: 0,
    });
    expect(store.claimCaptureLookup).toHaveBeenCalledTimes(2);
    expect(store.projectCaptureLookup).toHaveBeenCalledTimes(2);
  });

  it("does not count lease loss as completion or retry", async () => {
    process.env.INTERNAL_JOB_TOKEN =
      "capture-projection-runner-test-token-012345";
    process.env.INTERNAL_JOB_SCOPES = "provisioning.jobs.run";
    const store: CaptureProjectionRunnerStore = {
      claimCaptureLookup: vi
        .fn()
        .mockResolvedValueOnce({
          outboxId: "10000000-0000-4000-8000-000000000001",
          operationId: "10000000-0000-4000-8000-000000000002",
          workspaceId: "10000000-0000-4000-8000-000000000003",
          orderId: "10000000-0000-4000-8000-000000000004",
          originalInitiatorId: "10000000-0000-4000-8000-000000000005",
          eventId: "10000000-0000-4000-8000-000000000006",
          leaseOwner: "worker",
          fenceVersion: 2,
        })
        .mockResolvedValueOnce(null),
      projectCaptureLookup: vi
        .fn()
        .mockResolvedValueOnce({ disposition: "lease_lost" }),
    };
    await expect(
      runCaptureProjectionBatch({
        store,
        capability: serviceCapabilityForCli("provisioning.jobs.run"),
        workerId: "worker",
        maxJobs: 1,
      }),
    ).resolves.toEqual({ claimed: 1, completed: 0, unknown: 0, failed: 0 });
  });
});
