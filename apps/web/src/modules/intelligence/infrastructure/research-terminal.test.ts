import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type {
  AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";
import {
  type ClaimedResearchExecution,
  commitResearchTerminal,
  expireResearchTerminal,
} from "./research-terminal";

const execution: ClaimedResearchExecution = {
  workspaceId: "10000000-0000-4000-8000-000000000001",
  jobId: "20000000-0000-4000-8000-000000000002",
  requestedBy: "30000000-0000-4000-8000-000000000003",
  provider: "meta_ad_library",
  type: "competitor_ads",
  reservationId: "reservation-exact",
  attempt: 1,
  fencingToken: "40000000-0000-4000-8000-000000000004",
};

const previousScopes = process.env.INTERNAL_JOB_SCOPES;
const previousToken = process.env.INTERNAL_JOB_TOKEN;

beforeEach(() => {
  process.env.INTERNAL_JOB_SCOPES = "intelligence.jobs.run";
  process.env.INTERNAL_JOB_TOKEN = "terminal-test-service-token-1234567890";
});

afterEach(() => {
  if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
  else process.env.INTERNAL_JOB_SCOPES = previousScopes;
  if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
  else process.env.INTERNAL_JOB_TOKEN = previousToken;
});

function lockedExecution(overrides: Record<string, unknown> = {}) {
  return {
    id: execution.jobId,
    workspace_id: execution.workspaceId,
    requested_by: execution.requestedBy,
    provider: execution.provider,
    type: execution.type,
    billing_reference: execution.reservationId,
    attempt: execution.attempt,
    fencing_token: execution.fencingToken,
    lease_until: new Date(Date.now() + 60_000),
    state: "running",
    config_revision: "meta-config-r1",
    owner_user_id: execution.requestedBy,
    ...overrides,
  };
}

describe("private research terminal bookkeeping", () => {
  it("requires the genuine intelligence purpose before querying persisted execution", async () => {
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    const lock = vi.fn(async () => lockedExecution());
    const repository = {
      lockResearchTerminalExecution: lock,
    } as unknown as IntelligenceRepository;
    await expect(
      commitResearchTerminal({
        capability: serviceCapabilityForCli("creative.jobs.run"),
        tx: {} as AppTxExecutor,
        repository,
        execution,
        currentConfigRevision: () => "meta-config-r1",
        failureReason: "provider_error",
        digestSecret: "fixture-secret",
        audit: vi.fn(async () => {}),
      }),
    ).rejects.toThrow();
    expect(lock).not.toHaveBeenCalled();
  });

  it("commits only exact live execution output with unknown settlement", async () => {
    const finish = vi.fn(async () => ({
      committed: true,
      inserted: 1,
      outcome: "succeeded" as const,
    }));
    const repository = {
      lockResearchTerminalExecution: vi.fn(async () => lockedExecution()),
      finishResearchJob: finish,
    } as unknown as IntelligenceRepository;
    const audit = vi.fn(async () => {});
    const result = await commitResearchTerminal({
      capability: serviceCapabilityForCli("intelligence.jobs.run"),
      tx: {} as AppTxExecutor,
      repository,
      execution,
      currentConfigRevision: () => "meta-config-r1",
      results: [],
      digestSecret: "fixture-secret",
      audit,
    });
    expect(result).toEqual({ committed: true, outcome: "succeeded" });
    expect(finish).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        workspaceId: execution.workspaceId,
        jobId: execution.jobId,
        requestedBy: execution.requestedBy,
        provider: execution.provider,
        reservationId: execution.reservationId,
        attempt: execution.attempt,
        fencingToken: execution.fencingToken,
        billingState: "unknown",
      }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.anything(),
      execution.workspaceId,
      execution.jobId,
      "succeeded",
    );
  });

  it("cancels a matching live execution after initiator authority is revoked", async () => {
    const cancel = vi.fn(async () => true);
    const finish = vi.fn();
    const repository = {
      lockResearchTerminalExecution: vi.fn(async () =>
        lockedExecution({
          owner_user_id: "50000000-0000-4000-8000-000000000005",
        }),
      ),
      cancelRevokedResearchExecution: cancel,
      finishResearchJob: finish,
    } as unknown as IntelligenceRepository;
    const audit = vi.fn(async () => {});
    const result = await commitResearchTerminal({
      capability: serviceCapabilityForCli("intelligence.jobs.run"),
      tx: {} as AppTxExecutor,
      repository,
      execution,
      currentConfigRevision: () => "meta-config-r1",
      results: [],
      digestSecret: "fixture-secret",
      audit,
    });
    expect(result).toEqual({ committed: true, outcome: "cancelled" });
    expect(cancel).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        requestedBy: execution.requestedBy,
        reservationId: execution.reservationId,
        fencingToken: execution.fencingToken,
      }),
    );
    expect(finish).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith(
      expect.anything(),
      execution.workspaceId,
      execution.jobId,
      "cancelled",
    );
  });

  it("leaves replaced or foreign execution identities untouched", async () => {
    const finish = vi.fn();
    const repository = {
      lockResearchTerminalExecution: vi.fn(async () =>
        lockedExecution({ billing_reference: "different-reservation" }),
      ),
      finishResearchJob: finish,
    } as unknown as IntelligenceRepository;
    const audit = vi.fn(async () => {});
    const result = await commitResearchTerminal({
      capability: serviceCapabilityForCli("intelligence.jobs.run"),
      tx: {} as AppTxExecutor,
      repository,
      execution,
      currentConfigRevision: () => "meta-config-r1",
      results: [],
      digestSecret: "fixture-secret",
      audit,
    });
    expect(result).toEqual({ committed: false });
    expect(finish).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it("rechecks enabled purpose after the ordered execution locks", async () => {
    const finish = vi.fn();
    const repository = {
      lockResearchTerminalExecution: vi.fn(async () => {
        process.env.INTERNAL_JOB_SCOPES = "";
        return lockedExecution();
      }),
      finishResearchJob: finish,
    } as unknown as IntelligenceRepository;
    await expect(
      commitResearchTerminal({
        capability: serviceCapabilityForCli("intelligence.jobs.run"),
        tx: {} as AppTxExecutor,
        repository,
        execution,
        currentConfigRevision: () => "meta-config-r1",
        results: [],
        digestSecret: "fixture-secret",
        audit: vi.fn(async () => {}),
      }),
    ).rejects.toThrow();
    expect(finish).not.toHaveBeenCalled();
  });

  it("expires only the exact claimed execution through unknown terminal bookkeeping", async () => {
    const expire = vi.fn(async () => true);
    const repository = {
      lockResearchTerminalExecution: vi.fn(async () => lockedExecution()),
      expireClaimedResearchExecution: expire,
    } as unknown as IntelligenceRepository;
    const audit = vi.fn(async () => {});
    const expired = await expireResearchTerminal({
      capability: serviceCapabilityForCli("intelligence.jobs.run"),
      tx: {} as AppTxExecutor,
      repository,
      execution,
      audit,
    });
    expect(expired).toBe(true);
    expect(expire).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        requestedBy: execution.requestedBy,
        provider: execution.provider,
        reservationId: execution.reservationId,
        attempt: execution.attempt,
        fencingToken: execution.fencingToken,
      }),
    );
    expect(audit).toHaveBeenCalledWith(
      expect.anything(),
      execution.workspaceId,
      execution.jobId,
      "failed",
    );
  });
});
