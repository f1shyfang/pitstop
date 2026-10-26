import { describe, expect, it, vi } from "vitest";
import type { CampaignSnapshot } from "../domain/advertising";
import type { AdvertisingProvider, ProviderDispatchStep, ProviderStepResult } from "../domain/provider";
import { runAdvertisingOperations, type RunnerOperation, type RunnerRepository } from "./runner";

const snapshot = { schemaVersion: 1 } as CampaignSnapshot;
const request: ProviderDispatchStep = { ordinal: 0, kind: "campaign", method: "POST", path: "/campaigns", body: { status: "PAUSED" }, providerKey: "campaign:c1", localId: "c1" };
function setup(result: ProviderStepResult, verify = true) {
  const operation: RunnerOperation = {
    id: "op", workspaceId: "ws", campaignId: "c1", actorId: "actor", kind: "create_paused", state: "queued", fence: 1,
    snapshot, snapshotHash: "hash", accountRevision: 1, connectionRevision: 1, leaseOwner: "worker", leaseExpiresAt: new Date(Date.now() + 60_000), dispatchStartedAt: null,
    steps: [{ ordinal: 0, kind: "campaign", state: "prepared", request, providerId: null, parentProviderId: null, fence: 1 }],
  };
  const log: string[] = [];
  const repository: RunnerRepository = {
    claim: vi.fn(async () => { log.push("claim"); return log.filter((x) => x === "claim").length === 1 ? operation : null; }),
    heartbeat: vi.fn(async () => { log.push("heartbeat"); return true; }),
    reserve: vi.fn(async () => { log.push("reserve"); return true; }),
    record: vi.fn(async () => { log.push("record"); return true; }),
    finish: vi.fn(async ({ state }) => { log.push(`finish:${state}`); return true; }),
  };
  const provider = {
    availability: () => ({ status: "available", provider: "meta", apiVersion: "v1" }),
    preflight: async () => [], buildPausedSteps: () => [request], inspectHierarchy: vi.fn(), buildActivationSteps: () => [],
    dispatchStep: vi.fn(async () => result), lookupStep: vi.fn(),
  } as unknown as AdvertisingProvider;
  return { operation, repository, provider, log, verify };
}

describe("durable advertising runner", () => {
  it("records the reservation before provider I/O and requires authoritative paused readback before acceptance", async () => {
    const ctx = setup({ state: "confirmed", providerId: "remote-c1", providerStatus: "PAUSED" });
    const response = await runAdvertisingOperations({
      ...ctx, workerId: "worker", authorize: async () => ({ allowed: true, token: "server-token" }),
      verifyPaused: async () => { ctx.log.push("verify"); return { confirmedPaused: ctx.verify, evidence: { exact: ctx.verify } }; },
    });
    expect(ctx.log).toEqual(["claim", "heartbeat", "heartbeat", "reserve", "record", "verify", "finish:accepted", "claim"]);
    expect(response.results[0]?.state).toBe("accepted");
  });

  it("never retries a possibly sent unknown step or treats an unknown response as rejection", async () => {
    const ctx = setup({ state: "unknown", safeError: "timeout" });
    await runAdvertisingOperations({
      ...ctx, workerId: "worker", authorize: async () => ({ allowed: true, token: "server-token" }),
      verifyPaused: async () => ({ confirmedPaused: true }),
    });
    expect(ctx.provider.dispatchStep).toHaveBeenCalledTimes(1);
    expect(ctx.repository.reserve).toHaveBeenCalledTimes(1);
    expect(ctx.repository.finish).toHaveBeenCalledWith(expect.objectContaining({ state: "reconciliation_required" }));
  });

  it("fails closed when exact paused status and hierarchy are not confirmed", async () => {
    const ctx = setup({ state: "confirmed", providerId: "remote-c1" }, false);
    await runAdvertisingOperations({
      ...ctx, workerId: "worker", authorize: async () => ({ allowed: true, token: "server-token" }),
      verifyPaused: async () => ({ confirmedPaused: false, safeReason: "incomplete traversal" }),
    });
    expect(ctx.repository.finish).toHaveBeenCalledWith(expect.objectContaining({ state: "reconciliation_required" }));
  });

  it("keeps a revoked actor's uncertain reconciliation blocked instead of labeling no effect", async () => {
    const ctx = setup({ state: "unknown" });
    ctx.operation.reconciliationOnly = true;
    ctx.operation.state = "running";
    ctx.operation.outcome = { reconcileAttempts: 2 };
    await runAdvertisingOperations({
      ...ctx, workerId: "worker", authorize: async () => ({ allowed: false, safeReason: "owner membership revoked" }),
      verifyPaused: async () => ({ confirmedPaused: false }),
      reconcile: async () => ({ state: "no_effect", providerEnforcedFenceOrExpiry: false, originalDispatcherQuiesced: false, authoritativeNoEffects: false }),
    });
    expect(ctx.repository.finish).toHaveBeenCalledWith(expect.objectContaining({ state: "reconciliation_required", reconcileDelayMs: 30_000 }));
    expect(ctx.repository.finish).not.toHaveBeenCalledWith(expect.objectContaining({ state: "rejected" }));
    expect(ctx.provider.dispatchStep).not.toHaveBeenCalled();
  });
});
