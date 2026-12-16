import { describe, expect, it, vi } from "vitest";
import type { CampaignSnapshot } from "../domain/advertising";
import type {
  AdvertisingProvider,
  ProviderDispatchStep,
  ProviderStepResult,
} from "../domain/provider";
import {
  type RunnerOperation,
  type RunnerRepository,
  runAdvertisingOperations,
} from "./runner";
import { createAdvertisingServerComposition } from "./server-composition";

const repositoryBoundary = vi.hoisted(() => ({
  claimDispatch: vi.fn(),
  claimReconciliation: vi.fn(),
  finishPersisted: vi.fn(),
}));
vi.mock("../infrastructure/operations-repository", () => ({
  claimAdvertisingOperation: repositoryBoundary.claimDispatch,
  claimAdvertisingReconciliationOperation:
    repositoryBoundary.claimReconciliation,
  finishAdvertisingOperation: repositoryBoundary.finishPersisted,
  quarantineExpiredAdvertisingOperations: vi.fn(),
  recordAdvertisingStepResult: vi.fn(),
  renewAdvertisingLease: vi.fn(),
  reserveAdvertisingStep: vi.fn(),
}));

const snapshot = { schemaVersion: 1 } as CampaignSnapshot;
const request: ProviderDispatchStep = {
  ordinal: 0,
  kind: "campaign",
  method: "POST",
  path: "/campaigns",
  body: { status: "PAUSED" },
  providerKey: "campaign:c1",
  localId: "c1",
};
function setup(result: ProviderStepResult, verify = true, finishResult = true) {
  const operation: RunnerOperation = {
    id: "op",
    workspaceId: "ws",
    campaignId: "c1",
    actorId: "actor",
    intentGeneration: 1,
    kind: "create_paused",
    state: "queued",
    fence: 1,
    snapshot,
    snapshotHash: "hash",
    accountRevision: 1,
    connectionRevision: 1,
    leaseOwner: "worker",
    leaseExpiresAt: new Date(Date.now() + 60_000),
    dispatchStartedAt: null,
    steps: [
      {
        ordinal: 0,
        kind: "campaign",
        state: "prepared",
        request,
        providerId: null,
        parentProviderId: null,
        fence: 1,
      },
    ],
  };
  const log: string[] = [];
  const repository: RunnerRepository = {
    claim: vi.fn(async () => {
      log.push("claim");
      return log.filter((x) => x === "claim").length === 1 ? operation : null;
    }),
    heartbeat: vi.fn(async () => {
      log.push("heartbeat");
      return true;
    }),
    reserve: vi.fn(async () => {
      log.push("reserve");
      return true;
    }),
    record: vi.fn(async () => {
      log.push("record");
      return true;
    }),
    finish: vi.fn(async ({ state }) => {
      log.push(`finish:${state}`);
      return finishResult;
    }),
  };
  const provider = {
    availability: () => ({
      status: "available",
      provider: "meta",
      apiVersion: "v1",
    }),
    preflight: async () => [],
    buildPausedSteps: () => [request],
    inspectHierarchy: vi.fn(),
    buildActivationSteps: () => [],
    dispatchStep: vi.fn(async () => result),
    lookupStep: vi.fn(),
  } as unknown as AdvertisingProvider;
  return { operation, repository, provider, log, verify };
}

describe("durable advertising runner", () => {
  it("refuses provider dispatch after reserve returns beyond the invocation deadline", async () => {
    const ctx = setup({
      state: "confirmed",
      providerId: "clock-id",
      providerStatus: "PAUSED",
    });
    const start = Date.now();
    let offset = 0;
    ctx.repository.reserve = vi.fn(async () => {
      offset = 30001;
      return true;
    });
    await runAdvertisingOperations({
      ...ctx,
      workerId: "worker",
      now: () => new Date(start + offset),
      maxDurationMs: 30000,
      authorize: async () => ({
        allowed: true,
        token: "owned-controlled-token",
      }),
      verifyPaused: async () => ({ confirmedPaused: true }),
    });
    expect(ctx.provider.dispatchStep).not.toHaveBeenCalled();
  });
  it("records the reservation before provider I/O and requires authoritative paused readback before acceptance", async () => {
    const ctx = setup({
      state: "confirmed",
      providerId: "remote-c1",
      providerStatus: "PAUSED",
    });
    const response = await runAdvertisingOperations({
      ...ctx,
      workerId: "worker",
      authorize: async () => ({ allowed: true, token: "server-token" }),
      verifyPaused: async () => {
        ctx.log.push("verify");
        return { confirmedPaused: ctx.verify, evidence: { exact: ctx.verify } };
      },
    });
    expect(ctx.log).toEqual([
      "claim",
      "heartbeat",
      "heartbeat",
      "reserve",
      "record",
      "verify",
      "finish:accepted",
      "claim",
    ]);
    expect(response.results[0]?.state).toBe("accepted");
  });

  it("never retries a possibly sent unknown step or treats an unknown response as rejection", async () => {
    const ctx = setup({ state: "unknown", safeError: "timeout" });
    await runAdvertisingOperations({
      ...ctx,
      workerId: "worker",
      authorize: async () => ({ allowed: true, token: "server-token" }),
      verifyPaused: async () => ({ confirmedPaused: true }),
    });
    expect(ctx.provider.dispatchStep).toHaveBeenCalledTimes(1);
    expect(ctx.repository.reserve).toHaveBeenCalledTimes(1);
    expect(ctx.repository.finish).toHaveBeenCalledWith(
      expect.objectContaining({ state: "reconciliation_required" }),
    );
  });

  it("fails closed when exact paused status and hierarchy are not confirmed", async () => {
    const ctx = setup({ state: "confirmed", providerId: "remote-c1" }, false);
    await runAdvertisingOperations({
      ...ctx,
      workerId: "worker",
      authorize: async () => ({ allowed: true, token: "server-token" }),
      verifyPaused: async () => ({
        confirmedPaused: false,
        safeReason: "incomplete traversal",
      }),
    });
    expect(ctx.repository.finish).toHaveBeenCalledWith(
      expect.objectContaining({ state: "reconciliation_required" }),
    );
  });

  it("keeps a revoked actor's uncertain reconciliation blocked instead of labeling no effect", async () => {
    const ctx = setup({ state: "unknown" });
    ctx.operation.reconciliationOnly = true;
    ctx.operation.state = "running";
    ctx.operation.outcome = { reconcileAttempts: 2 };
    await runAdvertisingOperations({
      ...ctx,
      workerId: "worker",
      authorize: async () => ({
        allowed: false,
        safeReason: "owner membership revoked",
      }),
      verifyPaused: async () => ({ confirmedPaused: false }),
      reconcile: async () => ({
        state: "no_effect",
        providerEnforcedFenceOrExpiry: false,
        originalDispatcherQuiesced: false,
        authoritativeNoEffects: false,
      }),
    });
    expect(ctx.repository.finish).toHaveBeenCalledWith(
      expect.objectContaining({
        state: "reconciliation_required",
        reconcileDelayMs: 30_000,
      }),
    );
    expect(ctx.repository.finish).not.toHaveBeenCalledWith(
      expect.objectContaining({ state: "rejected" }),
    );
    expect(ctx.provider.dispatchStep).not.toHaveBeenCalled();
  });

  it("does not return paused acceptance when its finish is not persisted", async () => {
    const ctx = setup(
      { state: "confirmed", providerId: "remote-c1" },
      true,
      false,
    );
    const run = runAdvertisingOperations({
      ...ctx,
      workerId: "worker",
      authorize: async () => ({ allowed: true, token: "server-token" }),
      verifyPaused: async () => {
        ctx.log.push("verify");
        return { confirmedPaused: true };
      },
    });
    await expect(run).rejects.toThrow(
      "Advertising operation finish was not persisted.",
    );
    expect(ctx.log).toEqual([
      "claim",
      "heartbeat",
      "heartbeat",
      "reserve",
      "record",
      "verify",
      "finish:accepted",
    ]);
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
  });

  it("stops after a failed read-only reconciliation finish without redispatch or retry", async () => {
    const ctx = setup({ state: "unknown" }, true, false);
    ctx.operation.reconciliationOnly = true;
    ctx.operation.state = "reconciliation_required";
    const reconcile = vi.fn(async () => ({
      state: "accepted" as const,
      evidence: { source: "synthetic" },
    }));
    await expect(
      runAdvertisingOperations({
        ...ctx,
        workerId: "worker",
        authorize: async () => ({ allowed: true, token: "server-token" }),
        verifyPaused: async () => ({ confirmedPaused: true }),
        reconcile,
      }),
    ).rejects.toThrow("Advertising operation finish was not persisted.");
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(reconcile).toHaveBeenCalledTimes(1);
    expect(ctx.provider.dispatchStep).not.toHaveBeenCalled();
    expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
  });

  it("returns a durable pre-dispatch denial only after finish succeeds", async () => {
    const ctx = setup(
      { state: "confirmed", providerId: "unused" },
      true,
      false,
    );
    const run = runAdvertisingOperations({
      ...ctx,
      workerId: "worker",
      authorize: async () => ({
        allowed: false,
        safeReason: "synthetic token secret",
      }),
      verifyPaused: async () => ({ confirmedPaused: true }),
    });
    await expect(run).rejects.toThrow(
      "Advertising operation finish was not persisted.",
    );
    await expect(run).rejects.not.toThrow("synthetic token secret");
    expect(ctx.provider.dispatchStep).not.toHaveBeenCalled();
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
  });

  it("does not return an unknown delivery summary when its finish is not persisted", async () => {
    const ctx = setup(
      { state: "unknown", safeError: "synthetic provider response secret" },
      true,
      false,
    );
    await expect(
      runAdvertisingOperations({
        ...ctx,
        workerId: "worker",
        authorize: async () => ({
          allowed: true,
          token: "synthetic token secret",
        }),
        verifyPaused: async () => ({ confirmedPaused: true }),
      }),
    ).rejects.toThrow("Advertising operation finish was not persisted.");
    expect(ctx.provider.dispatchStep).toHaveBeenCalledTimes(1);
    expect(ctx.repository.reserve).toHaveBeenCalledTimes(1);
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
  });

  it("propagates the original repository finish error without wrapping it", async () => {
    const ctx = setup({ state: "confirmed", providerId: "remote-c1" });
    const error = new Error("synthetic repository error");
    vi.mocked(ctx.repository.finish).mockRejectedValueOnce(error);
    const run = runAdvertisingOperations({
      ...ctx,
      workerId: "worker",
      authorize: async () => ({ allowed: true, token: "server-token" }),
      verifyPaused: async () => ({ confirmedPaused: true }),
    });
    await expect(run).rejects.toBe(error);
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
  });

  it("preserves successful reconciliation outcomes", async () => {
    const ctx = setup({ state: "unknown" });
    ctx.operation.reconciliationOnly = true;
    ctx.operation.state = "reconciliation_required";
    const result = await runAdvertisingOperations({
      ...ctx,
      workerId: "worker",
      authorize: async () => ({ allowed: true, token: "server-token" }),
      verifyPaused: async () => ({ confirmedPaused: true }),
      reconcile: async () => ({
        state: "accepted",
        evidence: { source: "synthetic" },
      }),
    });
    expect(result.results).toEqual([{ operationId: "op", state: "accepted" }]);
  });

  it.each([
    [
      "safe no-effect",
      { state: "no_effect" as const, providerEnforcedFenceOrExpiry: true },
    ],
    ["unresolved", { state: "unresolved" as const }],
  ])(
    "stops after a failed %s reconciliation finish",
    async (_label, reconciliation) => {
      const ctx = setup({ state: "unknown" }, true, false);
      ctx.operation.reconciliationOnly = true;
      ctx.operation.state = "reconciliation_required";
      const reconcile = vi.fn(async () => reconciliation);
      await expect(
        runAdvertisingOperations({
          ...ctx,
          workerId: "worker",
          authorize: async () => ({ allowed: true, token: "synthetic token" }),
          verifyPaused: async () => ({ confirmedPaused: true }),
          reconcile,
        }),
      ).rejects.toThrow("Advertising operation finish was not persisted.");
      expect(reconcile).toHaveBeenCalledTimes(1);
      expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
      expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
      expect(ctx.provider.dispatchStep).not.toHaveBeenCalled();
    },
  );

  it("rejects failed synthetic activation finish after exact active readback", async () => {
    const ctx = setup(
      { state: "confirmed", providerId: "remote-c1" },
      true,
      false,
    );
    ctx.operation.kind = "activate";
    const verifyActivation = vi.fn(async () => ({ eligible: true }));
    const verifyActivated = vi.fn(async () => ({
      confirmedActive: true,
      evidence: { status: "ACTIVE" },
    }));
    await expect(
      runAdvertisingOperations({
        ...ctx,
        workerId: "worker",
        authorize: async () => ({ allowed: true, token: "synthetic token" }),
        verifyPaused: async () => ({ confirmedPaused: true }),
        verifyActivation,
        verifyActivated,
      }),
    ).rejects.toThrow("Advertising operation finish was not persisted.");
    expect(verifyActivated).toHaveBeenCalledTimes(1);
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(ctx.provider.dispatchStep).toHaveBeenCalledTimes(1);
    expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
  });

  it("returns activation acceptance when synthetic active readback and finish both succeed", async () => {
    const ctx = setup({ state: "confirmed", providerId: "remote-c1" });
    ctx.operation.kind = "activate";
    const verifyActivated = vi.fn(async () => ({
      confirmedActive: true,
      evidence: { status: "ACTIVE" },
    }));
    const result = await runAdvertisingOperations({
      ...ctx,
      workerId: "worker",
      authorize: async () => ({ allowed: true, token: "synthetic token" }),
      verifyPaused: async () => ({ confirmedPaused: true }),
      verifyActivation: async () => ({ eligible: true }),
      verifyActivated,
    });
    expect(result.results).toEqual([{ operationId: "op", state: "accepted" }]);
    expect(verifyActivated).toHaveBeenCalledTimes(1);
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(ctx.repository.claim).toHaveBeenCalledTimes(2);
  });

  it("rejects failed manual escalation finish before any provider dispatch", async () => {
    const ctx = setup({ state: "unknown" }, true, false);
    ctx.operation.reconciliationOnly = true;
    ctx.operation.outcome = { reconcileAttempts: 10 };
    const reconcile = vi.fn(async () => ({ state: "unresolved" as const }));
    await expect(
      runAdvertisingOperations({
        ...ctx,
        workerId: "worker",
        authorize: async () => ({ allowed: true, token: "server-token" }),
        verifyPaused: async () => ({ confirmedPaused: true }),
        reconcile,
      }),
    ).rejects.toThrow("Advertising operation finish was not persisted.");
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(ctx.provider.dispatchStep).not.toHaveBeenCalled();
    expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
    expect(reconcile).not.toHaveBeenCalled();
  });

  it("rejects failed finish for unavailable activation contract before provider work", async () => {
    const ctx = setup(
      { state: "confirmed", providerId: "unused" },
      true,
      false,
    );
    ctx.operation.kind = "activate";
    await expect(
      runAdvertisingOperations({
        ...ctx,
        workerId: "worker",
        authorize: async () => ({ allowed: true, token: "server-token" }),
        verifyPaused: async () => ({ confirmedPaused: true }),
      }),
    ).rejects.toThrow("Advertising operation finish was not persisted.");
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(ctx.provider.dispatchStep).not.toHaveBeenCalled();
    expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
  });

  it("rejects failed finish for an already reserved step without another dispatch", async () => {
    const ctx = setup({ state: "unknown" }, true, false);
    ctx.operation.steps[0]!.state = "dispatching";
    await expect(
      runAdvertisingOperations({
        ...ctx,
        workerId: "worker",
        authorize: async () => ({ allowed: true, token: "server-token" }),
        verifyPaused: async () => ({ confirmedPaused: true }),
      }),
    ).rejects.toThrow("Advertising operation finish was not persisted.");
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(ctx.provider.dispatchStep).not.toHaveBeenCalled();
    expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
  });

  it("rejects failed finish after heartbeat loss without reserving or dispatching", async () => {
    const ctx = setup(
      { state: "confirmed", providerId: "unused" },
      true,
      false,
    );
    vi.mocked(ctx.repository.heartbeat).mockResolvedValueOnce(false);
    await expect(
      runAdvertisingOperations({
        ...ctx,
        workerId: "worker",
        authorize: async () => ({ allowed: true, token: "server-token" }),
        verifyPaused: async () => ({ confirmedPaused: true }),
      }),
    ).rejects.toThrow("Advertising operation finish was not persisted.");
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(ctx.repository.reserve).not.toHaveBeenCalled();
    expect(ctx.provider.dispatchStep).not.toHaveBeenCalled();
    expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
  });

  it("rejects failed finish after a failed reservation without dispatch or readback", async () => {
    const ctx = setup(
      { state: "confirmed", providerId: "unused" },
      true,
      false,
    );
    vi.mocked(ctx.repository.reserve).mockResolvedValueOnce(false);
    const verifyPaused = vi.fn(async () => ({ confirmedPaused: true }));
    await expect(
      runAdvertisingOperations({
        ...ctx,
        workerId: "worker",
        authorize: async () => ({ allowed: true, token: "server-token" }),
        verifyPaused,
      }),
    ).rejects.toThrow("Advertising operation finish was not persisted.");
    expect(ctx.repository.reserve).toHaveBeenCalledTimes(1);
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(ctx.provider.dispatchStep).not.toHaveBeenCalled();
    expect(verifyPaused).not.toHaveBeenCalled();
    expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
  });

  it("rejects failed finish when the bounded window expires before a provider step", async () => {
    const ctx = setup(
      { state: "confirmed", providerId: "unused" },
      true,
      false,
    );
    let clockCalls = 0;
    const now = () => {
      clockCalls += 1;
      return new Date(clockCalls >= 4 ? 2_000 : 0);
    };
    await expect(
      runAdvertisingOperations({
        ...ctx,
        workerId: "worker",
        maxDurationMs: 21_000,
        now,
        authorize: async () => ({ allowed: true, token: "server-token" }),
        verifyPaused: async () => ({ confirmedPaused: true }),
      }),
    ).rejects.toThrow("Advertising operation finish was not persisted.");
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
    expect(ctx.repository.heartbeat).not.toHaveBeenCalled();
    expect(ctx.provider.dispatchStep).not.toHaveBeenCalled();
  });

  it("rejects failed finish when provider confirms without a remote identifier", async () => {
    const ctx = setup({ state: "confirmed" }, true, false);
    const verifyPaused = vi.fn(async () => ({ confirmedPaused: true }));
    await expect(
      runAdvertisingOperations({
        ...ctx,
        workerId: "worker",
        authorize: async () => ({ allowed: true, token: "server-token" }),
        verifyPaused,
      }),
    ).rejects.toThrow("Advertising operation finish was not persisted.");
    expect(ctx.repository.record).toHaveBeenCalledTimes(1);
    expect(ctx.provider.dispatchStep).toHaveBeenCalledTimes(1);
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(verifyPaused).not.toHaveBeenCalled();
    expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
  });

  it("rejects failed finish after incomplete paused readback without returning unresolved", async () => {
    const ctx = setup(
      { state: "confirmed", providerId: "remote-c1" },
      true,
      false,
    );
    await expect(
      runAdvertisingOperations({
        ...ctx,
        workerId: "worker",
        authorize: async () => ({ allowed: true, token: "server-token" }),
        verifyPaused: async () => ({
          confirmedPaused: false,
          safeReason: "synthetic incomplete hierarchy",
        }),
      }),
    ).rejects.toThrow("Advertising operation finish was not persisted.");
    expect(ctx.repository.finish).toHaveBeenCalledTimes(1);
    expect(ctx.provider.dispatchStep).toHaveBeenCalledTimes(1);
    expect(ctx.repository.claim).toHaveBeenCalledTimes(1);
  });

  it("counts a rejected composition candidate as blocked when its actual runner finish returns false", async () => {
    const candidate = {
      operationId: "op",
      workspaceId: "ws",
      initiatorUserId: "actor",
      state: "queued",
      leaseExpiresAt: null,
      nextReconcileAt: null,
    };
    const claimed = {
      operation: {
        id: "op",
        workspaceId: "ws",
        campaignId: "c1",
        actorId: "actor",
        kind: "create_paused",
        state: "queued",
        fence: 1,
        snapshot,
        snapshotHash: "synthetic",
        accountRevision: 1,
        connectionRevision: 1,
        leaseOwner: "worker",
        leaseExpiresAt: new Date("2026-01-01T00:01:00.000Z"),
        dispatchStartedAt: null,
        outcome: null,
      },
      steps: [
        {
          ordinal: 0,
          kind: "campaign",
          state: "prepared",
          request,
          providerId: null,
          parentProviderId: null,
          fence: 1,
        },
      ],
      review: { dependencyVersions: {} },
    };
    const tx = {
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => [] }) }),
      }),
    };
    const db = {
      select: () => ({
        from: () => ({ where: () => ({ limit: async () => [] }) }),
      }),
    };
    const withServiceMutation = async (
      _capability: unknown,
      _scope: unknown,
      _role: unknown,
      work: (tx: never, context: never) => unknown,
    ) => work(tx as never, {} as never);
    const provider = {
      availability: () => ({
        status: "available",
        provider: "meta",
        apiVersion: "synthetic",
      }),
      dispatchStep: vi.fn(),
    } as unknown as AdvertisingProvider;
    const composition = createAdvertisingServerComposition({
      db: db as never,
      provider,
      creativeAssets: { withReadyAssets: vi.fn() } as never,
      credentials: { getCredential: async () => null },
      planning: { check: async () => ({ allowed: false }) },
      billing: { check: async () => ({ allowed: false }) },
      withServiceMutation: withServiceMutation as never,
      listCandidates: async () => [candidate],
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      workerId: () => "worker",
    });
    repositoryBoundary.claimDispatch.mockResolvedValue(claimed);
    repositoryBoundary.claimReconciliation.mockResolvedValue(null);
    repositoryBoundary.finishPersisted.mockResolvedValue(false);
    const failed = await composition.runBatch(
      { purpose: "advertising.jobs.run" } as never,
      { budgetMs: 5_000 },
    );
    expect(failed).toMatchObject({
      claimed: 0,
      accepted: 0,
      rejected: 0,
      unresolved: 0,
      manualResolutionRequired: 0,
      blocked: 1,
    });
    expect(repositoryBoundary.finishPersisted).toHaveBeenCalledTimes(1);
    expect(provider.dispatchStep).not.toHaveBeenCalled();

    repositoryBoundary.finishPersisted.mockClear();
    repositoryBoundary.finishPersisted.mockResolvedValue(true);
    const persisted = await composition.runBatch(
      { purpose: "advertising.jobs.run" } as never,
      { budgetMs: 5_000 },
    );
    expect(persisted).toMatchObject({
      claimed: 1,
      accepted: 0,
      rejected: 1,
      unresolved: 0,
      manualResolutionRequired: 0,
      blocked: 0,
    });
    expect(repositoryBoundary.finishPersisted).toHaveBeenCalledTimes(1);
    expect(provider.dispatchStep).not.toHaveBeenCalled();
  });
});
