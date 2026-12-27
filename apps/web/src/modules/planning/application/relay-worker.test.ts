import { describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import type { RelayGateway } from "../infrastructure/relay-gateway";
import {
  type PlanningBillingPort,
  type RelayJob,
  type RelayJobStore,
  runRelayBatch,
  validateRelayOutput,
} from "./relay-worker";

const job: RelayJob = {
  requestId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000001",
  initiatorId: "30000000-0000-4000-8000-000000000001",
  attemptId: "40000000-0000-4000-8000-000000000001",
  attemptNumber: 1,
  kind: "chat",
  input: { messageId: "50000000-0000-4000-8000-000000000001" },
  leaseToken: "60000000-0000-4000-8000-000000000001",
  leaseExpiresAt: new Date(Date.now() + 120_000),
};
function harness() {
  const calls: string[] = [];
  const settlements: Array<{
    id: string;
    initiatorId: string;
    workspaceId: string;
    requestId: string;
    attemptId: string;
    reservationId: string;
    action: "capture" | "release" | "retain";
    deliveryReference: string | null;
    units: number | null;
    reason: string | null;
    leaseToken: string;
  }> = [];
  const store: RelayJobStore = {
    recoverExpired: vi.fn(async () => {
      calls.push("recover-expired");
      return 0;
    }),
    claim: vi.fn(async () => {
      calls.push("claim");
      return [job];
    }),
    claimReconciliation: vi.fn(async () => []),
    authorize: vi.fn(async () => "allowed" as const),
    recordReservation: vi.fn(async () => {
      calls.push("reservation-recorded");
      return true;
    }),
    markDispatchPossible: vi.fn(async () => {
      calls.push("dispatch-marker");
      return true;
    }),
    recordOperation: vi.fn(async () => {
      calls.push("operation");
    }),
    recordAttemptFailure: vi.fn(async (_job, phase) => {
      calls.push(`failure:${phase}`);
    }),
    finish: vi.fn(async () => {
      calls.push("completion-outbox");
      settlements.push({
        id: "settlement",
        initiatorId: job.initiatorId,
        workspaceId: job.workspaceId,
        requestId: job.requestId,
        attemptId: job.attemptId,
        reservationId: "reservation",
        action: "capture",
        deliveryReference: "delivery",
        units: 1,
        reason: null,
        leaseToken: "settlement-lease",
      });
      return true;
    }),
    queueSettlement: vi.fn(async (_job, input) => {
      settlements.push({
        id: `settlement-${settlements.length}`,
        initiatorId: job.initiatorId,
        workspaceId: job.workspaceId,
        requestId: job.requestId,
        attemptId: job.attemptId,
        reservationId: input.reservationId,
        action: input.action,
        deliveryReference:
          input.action === "capture" ? input.deliveryReference : null,
        units: input.action === "capture" ? input.units : null,
        reason: input.action === "release" ? input.reason : null,
        leaseToken: "settlement-lease",
      });
    }),
    pendingSettlements: vi.fn(async () => settlements.splice(0)),
    finishSettlement: vi.fn(async (_settlement, outcome) => {
      calls.push(`settlement:${outcome}`);
    }),
    setTerminal: vi.fn(async () => {}),
    scheduleReconcile: vi.fn(async () => {}),
    recordInvalidCompletion: vi.fn(async () => {}),
  };
  const billing: PlanningBillingPort = {
    reserve: vi.fn(async () => {
      calls.push("reserve");
      return { reservationId: "reservation" };
    }),
    capture: vi.fn(async () => {
      calls.push("capture");
    }),
    release: vi.fn(async () => {
      calls.push("release");
    }),
    retainForReconciliation: vi.fn(async () => {
      calls.push("retain");
    }),
  };
  return { calls, store, billing };
}

describe("Guido worker fences and settlement", () => {
  it("runs bounded expiry recovery before dispatch discovery", async () => {
    const h = harness();
    const gateway: RelayGateway = {
      dispatch: vi.fn(async () => ({
        operationId: "op",
        state: "confirmed_no_execution" as const,
      })),
      reconcile: vi.fn(),
    };
    await runRelayBatch({ ...h, gateway, maxJobs: 3 });
    expect(h.store.recoverExpired).toHaveBeenCalledWith(3);
    expect(h.store.claim).toHaveBeenCalledWith(3, 120_000);
    expect(h.calls.indexOf("recover-expired")).toBeLessThan(
      h.calls.indexOf("claim"),
    );
  });

  it("reports cleanup, dispatch claims, and reconciliation claims separately", async () => {
    const h = harness();
    const recoveryJob = { ...job, providerOperationId: "remote-operation" };
    vi.mocked(h.store.recoverExpired).mockResolvedValueOnce(2);
    vi.mocked(h.store.claim).mockResolvedValueOnce([]);
    vi.mocked(h.store.claimReconciliation).mockResolvedValueOnce([recoveryJob]);
    vi.mocked(h.store.authorize).mockResolvedValueOnce("unavailable");
    const gateway: RelayGateway = {
      dispatch: vi.fn(),
      reconcile: vi.fn(),
    };
    await expect(runRelayBatch({ ...h, gateway })).resolves.toMatchObject({
      recovered: 2,
      claimed: 0,
      reconciled: 1,
    });
    expect(gateway.dispatch).not.toHaveBeenCalled();
    expect(gateway.reconcile).not.toHaveBeenCalled();
    expect(h.store.scheduleReconcile).toHaveBeenCalledWith(
      recoveryJob,
      "remote-operation",
      expect.any(Date),
    );
  });

  it("isolates a typed revoked-candidate denial and continues later jobs", async () => {
    const h = harness();
    const secondJob = { ...job, requestId: "later-request" };
    vi.mocked(h.store.claim).mockResolvedValueOnce([job, secondJob]);
    vi.mocked(h.store.authorize)
      .mockRejectedValueOnce(new IdentityError("NOT_FOUND", "hidden"))
      .mockResolvedValueOnce("allowed");
    const gateway: RelayGateway = {
      dispatch: vi.fn(async (request) => ({
        operationId: request.requestId,
        state: "confirmed_no_execution" as const,
      })),
      reconcile: vi.fn(),
    };
    await expect(runRelayBatch({ ...h, gateway })).resolves.toMatchObject({
      claimed: 2,
    });
    expect(gateway.dispatch).toHaveBeenCalledTimes(1);
    expect(gateway.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: secondJob.requestId }),
    );
  });

  it("stops a job revoked after reservation and continues without dispatching it", async () => {
    const h = harness();
    const laterJob = { ...job, requestId: "later-after-reserve" };
    vi.mocked(h.store.claim).mockResolvedValueOnce([job, laterJob]);
    vi.mocked(h.store.recordReservation)
      .mockRejectedValueOnce(new IdentityError("NOT_FOUND", "hidden"))
      .mockResolvedValueOnce(true);
    const gateway: RelayGateway = {
      dispatch: vi.fn(async () => ({
        operationId: "later-operation",
        state: "confirmed_no_execution" as const,
      })),
      reconcile: vi.fn(),
    };

    await runRelayBatch({ ...h, gateway });

    expect(h.billing.reserve).toHaveBeenCalledTimes(2);
    expect(h.store.markDispatchPossible).toHaveBeenCalledTimes(1);
    expect(gateway.dispatch).toHaveBeenCalledTimes(1);
    expect(h.store.queueSettlement).toHaveBeenCalledTimes(1);
    expect(h.store.queueSettlement).toHaveBeenCalledWith(
      laterJob,
      expect.objectContaining({ action: "release" }),
    );
  });

  it("isolates a revoked fallback settlement after a false reservation fence", async () => {
    const h = harness();
    const laterJob = { ...job, requestId: "later-after-fallback" };
    vi.mocked(h.store.claim).mockResolvedValueOnce([job, laterJob]);
    vi.mocked(h.store.recordReservation)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    vi.mocked(h.store.queueSettlement).mockRejectedValueOnce(
      new IdentityError("NOT_FOUND", "hidden"),
    );
    const gateway: RelayGateway = {
      dispatch: vi.fn(async () => ({
        operationId: "later-operation",
        state: "completed" as const,
        output: { text: "Later answer" },
        billableDelivery: { reference: "later-delivery", units: 1 },
      })),
      reconcile: vi.fn(),
    };

    await expect(runRelayBatch({ ...h, gateway })).resolves.toMatchObject({
      completed: 1,
    });

    expect(h.store.markDispatchPossible).toHaveBeenCalledTimes(1);
    expect(gateway.dispatch).toHaveBeenCalledTimes(1);
    expect(gateway.dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: laterJob.requestId }),
    );
    expect(h.billing.capture).toHaveBeenCalledTimes(1);
  });

  it("stops a revoked reconciliation schedule and continues later candidates", async () => {
    const h = harness();
    const revokedJob = {
      ...job,
      requestId: "revoked-reconciliation",
      providerOperationId: "revoked-operation",
    };
    const laterJob = {
      ...job,
      requestId: "later-reconciliation",
      providerOperationId: "later-operation",
    };
    vi.mocked(h.store.claim).mockResolvedValueOnce([]);
    vi.mocked(h.store.claimReconciliation).mockResolvedValueOnce([
      revokedJob,
      laterJob,
    ]);
    vi.mocked(h.store.authorize)
      .mockResolvedValueOnce("unavailable")
      .mockResolvedValueOnce("allowed");
    vi.mocked(h.store.scheduleReconcile).mockRejectedValueOnce(
      new IdentityError("NOT_FOUND", "hidden"),
    );
    const gateway: RelayGateway = {
      dispatch: vi.fn(),
      reconcile: vi.fn(async () => ({
        operationId: "later-operation",
        state: "unknown" as const,
      })),
    };

    await runRelayBatch({ ...h, gateway });

    expect(gateway.reconcile).toHaveBeenCalledTimes(1);
    expect(gateway.reconcile).toHaveBeenCalledWith("later-operation");
    expect(h.store.scheduleReconcile).toHaveBeenCalledTimes(2);
    expect(h.store.queueSettlement).toHaveBeenCalledWith(
      laterJob,
      expect.objectContaining({ action: "retain" }),
    );
  });

  it("isolates a revoked missing-operation failure and continues reconciliation", async () => {
    const h = harness();
    const missingOperationJob = {
      ...job,
      requestId: "revoked-missing-operation",
      providerOperationId: "",
    };
    const laterJob = {
      ...job,
      requestId: "later-after-missing-operation",
      providerOperationId: "later-operation",
    };
    vi.mocked(h.store.claim).mockResolvedValueOnce([]);
    vi.mocked(h.store.claimReconciliation).mockResolvedValueOnce([
      missingOperationJob,
      laterJob,
    ]);
    vi.mocked(h.store.recordAttemptFailure).mockRejectedValueOnce(
      new IdentityError("NOT_FOUND", "hidden"),
    );
    const gateway: RelayGateway = {
      dispatch: vi.fn(),
      reconcile: vi.fn(async () => ({
        operationId: "later-operation",
        state: "unknown" as const,
      })),
    };

    await runRelayBatch({ ...h, gateway });

    expect(h.store.recordAttemptFailure).toHaveBeenCalledTimes(1);
    expect(h.store.recordAttemptFailure).toHaveBeenCalledWith(
      missingOperationJob,
      "unknown",
      "OUTCOME_UNKNOWN",
    );
    expect(gateway.reconcile).toHaveBeenCalledTimes(1);
    expect(gateway.reconcile).toHaveBeenCalledWith("later-operation");
    expect(h.store.scheduleReconcile).toHaveBeenCalledWith(
      laterJob,
      "later-operation",
      expect.any(Date),
    );
  });

  it("propagates a forbidden reservation write instead of treating it as denial", async () => {
    const h = harness();
    vi.mocked(h.store.recordReservation).mockRejectedValueOnce(
      new IdentityError("FORBIDDEN", "forbidden"),
    );
    const gateway: RelayGateway = {
      dispatch: vi.fn(),
      reconcile: vi.fn(),
    };

    await expect(runRelayBatch({ ...h, gateway })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(gateway.dispatch).not.toHaveBeenCalled();
    expect(h.store.queueSettlement).not.toHaveBeenCalled();
  });

  it("reserves before dispatch and captures only a validated billable delivery", async () => {
    const h = harness();
    const gateway: RelayGateway = {
      dispatch: vi.fn(async () => ({
        operationId: "op",
        state: "completed" as const,
        output: { text: "Answer" },
        billableDelivery: { reference: "delivery", units: 1 },
      })),
      reconcile: vi.fn(),
    };
    const result = await runRelayBatch({ ...h, gateway });
    expect(result.completed).toBe(1);
    expect(h.calls.indexOf("reserve")).toBeLessThan(
      h.calls.indexOf("reservation-recorded"),
    );
    expect(h.calls.indexOf("reservation-recorded")).toBeLessThan(
      h.calls.indexOf("dispatch-marker"),
    );
    expect(h.calls).toContain("capture");
    expect(h.calls.indexOf("completion-outbox")).toBeLessThan(
      h.calls.indexOf("capture"),
    );
  });

  it("rechecks an inclusive promotion after Billing and releases before dispatch", async () => {
    const h = harness();
    const expiringJob: RelayJob = {
      ...job,
      brandSnapshot: {
        schemaVersion: 2,
        workspaceId: job.workspaceId,
        knowledgeRevision: 2,
        capturedAt: "2026-10-26T23:59:58.000Z",
        timezone: "UTC",
        timezoneSource: "utc-fallback",
        facts: { website: null, fields: {} },
        rules: [],
        promotion: { text: "Offer", lastDay: "2026-10-26" },
        sellingMode: "service",
        selectedMode: { mode: "service", description: null },
        pronunciation: { text: null, confirmed: false, audio: null },
        media: { completeness: "complete", assets: [] },
        contentHash: "a".repeat(64),
      },
    };
    h.store.claim = vi.fn(async () => [expiringJob]);
    const gateway: RelayGateway = {
      dispatch: vi.fn(),
      reconcile: vi.fn(),
    };
    const moments = [
      new Date("2026-10-26T23:59:59.000Z"),
      new Date("2026-10-27T00:00:01.000Z"),
    ];
    const result = await runRelayBatch({
      ...h,
      gateway,
      now: () => moments.shift() ?? new Date("2026-10-27T00:00:01.000Z"),
    });
    expect(result.unavailable).toBe(1);
    expect(gateway.dispatch).not.toHaveBeenCalled();
    expect(h.store.setTerminal).toHaveBeenCalledWith(
      expiringJob,
      "unavailable",
      "BRAND_PROMOTION_EXPIRED",
    );
    expect(h.store.queueSettlement).toHaveBeenCalledWith(expiringJob, {
      action: "release",
      reservationId: "reservation",
      reason: "BRAND_PROMOTION_EXPIRED",
    });
    expect(h.store.markDispatchPossible).not.toHaveBeenCalled();
  });

  it("retains reservations for ambiguous outcomes and writes an unknown fence", async () => {
    const h = harness();
    const gateway: RelayGateway = {
      dispatch: vi.fn(async () => {
        throw new Error("lost response");
      }),
      reconcile: vi.fn(),
    };
    const result = await runRelayBatch({ ...h, gateway });
    expect(result.failed).toBe(1);
    expect(h.calls).toContain("failure:unknown");
    expect(h.calls).toContain("retain");
    expect(h.calls).not.toContain("release");
  });

  it("reconciles an unknown operation without dispatching it a second time", async () => {
    const h = harness();
    const recoveryJob = { ...job, providerOperationId: "remote-operation" };
    vi.mocked(h.store.claim).mockResolvedValueOnce([]);
    vi.mocked(h.store.claimReconciliation).mockResolvedValueOnce([recoveryJob]);
    const gateway: RelayGateway = {
      dispatch: vi.fn(),
      reconcile: vi.fn(async () => ({
        operationId: "remote-operation",
        state: "completed" as const,
        output: { text: "Recovered answer" },
        billableDelivery: { reference: "delivery", units: 1 },
      })),
    };
    await runRelayBatch({ ...h, gateway });
    expect(gateway.dispatch).not.toHaveBeenCalled();
    expect(gateway.reconcile).toHaveBeenCalledWith("remote-operation");
    expect(h.store.finish).toHaveBeenCalledWith(
      recoveryJob,
      expect.objectContaining({ state: "completed" }),
      { kind: "chat", text: "Recovered answer" },
    );
  });

  it("does not turn a general chat answer into a campaign proposal", async () => {
    const h = harness();
    const gateway: RelayGateway = {
      dispatch: vi.fn(async () => ({
        operationId: "op",
        state: "completed" as const,
        output: {
          text: "Answer",
          proposal: { objectiveText: "Launch a campaign" },
        },
        billableDelivery: { reference: "delivery", units: 1 },
      })),
      reconcile: vi.fn(),
    };
    await runRelayBatch({ ...h, gateway });
    expect(h.store.finish).not.toHaveBeenCalled();
    expect(h.store.recordInvalidCompletion).toHaveBeenCalledWith(
      job,
      "op",
      "INVALID_PROVIDER_RESULT",
    );
  });

  it("bounds draft-only proposals to a goal or audience and distinct scoped angles", () => {
    const audienceId = job.attemptId;
    for (const proposal of [
      {},
      { objectiveText: "  " },
      { objectiveText: "😀".repeat(2001) },
      { objectiveText: "hello", approved: true },
      { audienceId: "not an ID" },
      { angleIds: [job.requestId] },
      { audienceId, angleIds: [job.requestId, job.requestId] },
      { audienceId, angleIds: ["bad"] },
    ])
      expect(() =>
        validateRelayOutput("chat", { text: "ok", proposal }),
      ).toThrow("INVALID_PROVIDER_RESULT");
    expect(
      validateRelayOutput("chat", {
        text: "ok",
        proposal: {
          objectiveText: " Trial ",
          audienceId,
          angleIds: [job.requestId],
        },
      }),
    ).toMatchObject({
      proposal: {
        objectiveText: "Trial",
        audienceId,
        angleIds: [job.requestId],
      },
    });
  });

  it("validates exactly five unique named angle suggestions", () => {
    const suggestions = Array.from({ length: 5 }, (_, index) => ({
      name: `Angle ${index}`,
      description: "A complete description",
    }));
    expect(
      validateRelayOutput("angle_suggestion", { suggestions }),
    ).toMatchObject({ kind: "angle_suggestion", suggestions });
    expect(() =>
      validateRelayOutput("angle_suggestion", {
        suggestions: suggestions.slice(0, 4),
      }),
    ).toThrow("INVALID_PROVIDER_RESULT");
    expect(() =>
      validateRelayOutput("chat", { text: "ok", proposal: { publish: true } }),
    ).toThrow("INVALID_PROVIDER_RESULT");
  });
});
