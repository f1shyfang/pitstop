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
  const store: RelayJobStore = {
    claim: vi.fn(async () => [job]),
    authorize: vi.fn(async () => "allowed" as const),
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
    finish: vi.fn(async () => true),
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
      h.calls.indexOf("dispatch-marker"),
    );
    expect(h.calls).toContain("capture");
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
