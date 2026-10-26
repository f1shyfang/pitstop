import { describe, expect, it, vi } from "vitest";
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
    workspaceId: string;
    requestId: string;
    initiatorId: string;
    attemptId: string;
    reservationId: string;
    action: "capture" | "release" | "retain";
    deliveryReference: string | null;
    units: number | null;
    reason: string | null;
    leaseToken: string;
  }> = [];
  const store: RelayJobStore = {
    claim: vi.fn(async () => [job]),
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
        workspaceId: job.workspaceId,
        requestId: job.requestId,
        initiatorId: job.initiatorId,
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
        workspaceId: job.workspaceId,
        requestId: job.requestId,
        initiatorId: job.initiatorId,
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

describe("Relay worker fences and settlement", () => {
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
