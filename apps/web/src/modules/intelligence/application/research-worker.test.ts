import { describe, expect, it } from "vitest";
import type { IntelligenceBillingPort } from "./research";
import { createResearchWorker } from "./research-worker";

const tx = {} as never;

function billingPort(
  events: string[],
  reconcileResult: "settled" | "release_safe" | "unknown" = "unknown",
): IntelligenceBillingPort {
  return {
    async reserve() {
      events.push("reserve");
      return { reservationId: "reservation-1", billable: true };
    },
    async capture(_tx, reservationId, usageReference) {
      events.push(`capture:${reservationId}:${usageReference}`);
    },
    async release(_tx, reservationId) {
      events.push(`release:${reservationId}`);
    },
    async reconcile(_tx, reservationId) {
      events.push(`reconcile:${reservationId}`);
      return reconcileResult;
    },
  };
}

describe("research worker lifecycle ports", () => {
  it("commits valid unmetered results without any Billing port", async () => {
    const worker = createResearchWorker({
      billing: null,
      consumers: {
        async deliver() {
          throw new Error("not_used");
        },
      },
      providerPorts: {
        async discover() {
          return { results: [], verifiedUsageReferences: [] };
        },
      },
    });
    const committed = await worker.commitWithUnknownSettlement(async () => {
      return { committed: true, billingState: "unknown" };
    });
    expect(committed).toEqual({ committed: true, billingState: "unknown" });
  });

  it("propagates unknown-branch transaction failure for rollback", async () => {
    const worker = createResearchWorker({
      billing: null,
      consumers: {
        async deliver() {
          throw new Error("not_used");
        },
      },
      providerPorts: {
        async discover() {
          return { results: [], verifiedUsageReferences: [] };
        },
      },
    });
    const transactionFailure = new Error("audit_write_failed");
    await expect(
      worker.commitWithUnknownSettlement(async () => {
        throw transactionFailure;
      }),
    ).rejects.toBe(transactionFailure);
  });

  it("stages fenced results then captures verified usage in the same transaction", async () => {
    const events: string[] = [];
    const worker = createResearchWorker({
      billing: billingPort(events),
      consumers: {
        async deliver() {
          events.push("deliver");
          return { receiptId: "planning-1", appliedGeneration: 2 };
        },
      },
      providerPorts: {
        async discover() {
          events.push("provider");
          return { results: [], verifiedUsageReferences: ["usage-1"] };
        },
      },
    });
    await worker.captureAndCommit({
      tx,
      reservationId: "reservation-1",
      usageReferences: ["usage-1"],
      isCommitted: (saved) => saved === "saved",
      async commit() {
        events.push("commit");
        return "saved";
      },
    });
    expect(events).toEqual(["commit", "capture:reservation-1:usage-1"]);
  });

  it("does not capture when fencing makes the persistence stage a no-op", async () => {
    const events: string[] = [];
    const worker = createResearchWorker({
      billing: billingPort(events),
      consumers: {
        async deliver() {
          return { receiptId: "planning-1", appliedGeneration: 2 };
        },
      },
      providerPorts: {
        async discover() {
          return { results: [], verifiedUsageReferences: [] };
        },
      },
    });
    await worker.captureAndCommit({
      tx,
      reservationId: "reservation-1",
      usageReferences: ["usage-1"],
      isCommitted: (saved) => saved === "saved",
      async commit() {
        events.push("stale");
        return "stale";
      },
    });
    expect(events).toEqual(["stale"]);
  });

  it("reconciles uncertainty and only releases when provider dispatch is proven absent", async () => {
    const events: string[] = [];
    const unknownWorker = createResearchWorker({
      billing: billingPort(events),
      consumers: {
        async deliver() {
          return { receiptId: "planning-1", appliedGeneration: 2 };
        },
      },
      providerPorts: {
        async discover() {
          return { results: [], verifiedUsageReferences: [] };
        },
      },
    });
    await unknownWorker.reconcileFailure({
      tx,
      reservationId: "reservation-1",
      async markFailed(state) {
        events.push(`failed:${state}`);
      },
    });
    expect(events).toEqual(["reconcile:reservation-1", "failed:unknown"]);

    const safeEvents: string[] = [];
    const safeWorker = createResearchWorker({
      billing: billingPort(safeEvents, "release_safe"),
      consumers: {
        async deliver() {
          return { receiptId: "planning-1", appliedGeneration: 2 };
        },
      },
      providerPorts: {
        async discover() {
          return { results: [], verifiedUsageReferences: [] };
        },
      },
    });
    await safeWorker.reconcileFailure({
      tx,
      reservationId: "reservation-2",
      async markFailed(state) {
        safeEvents.push(`failed:${state}`);
      },
    });
    expect(safeEvents).toEqual([
      "reconcile:reservation-2",
      "release:reservation-2",
      "failed:released",
    ]);
  });

  it("does not acknowledge invalidation until the consumer succeeds", async () => {
    const events: string[] = [];
    const worker = createResearchWorker({
      billing: billingPort(events),
      consumers: {
        async deliver() {
          events.push("deliver");
          throw new Error("offline");
        },
      },
      providerPorts: {
        async discover() {
          return { results: [], verifiedUsageReferences: [] };
        },
      },
    });
    await expect(
      worker.deliverAndAcknowledge({
        tx,
        event: {
          id: "event-1",
          workspaceId: "workspace-1",
          generation: 2,
          eventType: "corrected",
          evidenceId: "evidence-1",
          insightId: null,
          destination: "planning",
        },
        async acknowledge(receipt) {
          expect(receipt).toEqual({
            receiptId: "planning-1",
            appliedGeneration: 2,
          });
          events.push("acknowledge");
          return true;
        },
      }),
    ).rejects.toThrow("offline");
    expect(events).toEqual(["deliver"]);
  });

  it("requires a generation-fenced Planning receipt before durable outbox ack", async () => {
    const events: string[] = [];
    const worker = createResearchWorker({
      billing: billingPort(events),
      consumers: {
        async deliver(_tx, event) {
          events.push(`planning:${event.generation}`);
          return { receiptId: "planning-receipt-9", appliedGeneration: 9 };
        },
      },
      providerPorts: {
        async discover() {
          return { results: [], verifiedUsageReferences: [] };
        },
      },
    });
    const acknowledged = await worker.deliverAndAcknowledge({
      tx,
      event: {
        id: "event-1",
        workspaceId: "workspace-1",
        generation: 8,
        eventType: "redacted",
        evidenceId: "evidence-1",
        insightId: null,
        destination: "planning",
      },
      async acknowledge(receipt) {
        events.push(`ack:${receipt.receiptId}:${receipt.appliedGeneration}`);
        return true;
      },
    });
    expect(acknowledged).toBe(true);
    expect(events).toEqual(["planning:8", "ack:planning-receipt-9:9"]);
  });
});
