import { describe, expect, it } from "vitest";
import type { ProvisioningOrder } from "./model";
import {
  applySupplierOutcome,
  assertAssignmentEligible,
  assertDispatchEligible,
} from "./transitions";

const order: ProvisioningOrder = {
  id: "order",
  workspaceId: "workspace",
  offerId: "offer",
  offerVersion: 1,
  quotedPriceMinor: 1200,
  currency: "USD",
  fulfillment: "pending",
  payment: "pending",
  recovery: "clear",
  cancelRequestedAt: null,
  version: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

describe("provisioning transition guards", () => {
  it("does not dispatch without a durable billing authorization or valid reservation", () => {
    expect(() =>
      assertDispatchEligible({
        order,
        operationStatus: "queued",
        hasBillingAuthorization: false,
        reservationValid: true,
      }),
    ).toThrow();
    expect(() =>
      assertDispatchEligible({
        order,
        operationStatus: "queued",
        hasBillingAuthorization: true,
        reservationValid: false,
      }),
    ).toThrow();
  });

  it("fences a queued operation after cancellation and blocks new dispatch generations", () => {
    expect(() =>
      assertDispatchEligible({
        order: { ...order, cancelRequestedAt: "2026-01-01T00:01:00.000Z" },
        operationStatus: "queued",
        hasBillingAuthorization: true,
        reservationValid: true,
      }),
    ).toThrow();
  });

  it("retains reservation and marks recovery unknown for pending or timed-out supplier results", () => {
    const result = applySupplierOutcome(order, "unknown");
    expect(result).toMatchObject({
      fulfillment: "pending",
      recovery: "confirmation_pending",
      releaseReservation: false,
    });
  });

  it("quarantines late delivery after cancellation instead of reopening stock", () => {
    const result = applySupplierOutcome(
      {
        ...order,
        fulfillment: "cancelled",
        cancelRequestedAt: "2026-01-01T00:02:00.000Z",
      },
      "delivered",
    );
    expect(result).toMatchObject({
      fulfillment: "cancelled",
      recovery: "reconciliation_required",
      quarantineUnit: true,
      releaseReservation: false,
    });
  });

  it("requires both verified delivery and confirmed payment before assignment", () => {
    expect(() =>
      assertAssignmentEligible({
        ...order,
        fulfillment: "fulfilled",
        payment: "pending",
      }),
    ).toThrow();
    expect(() =>
      assertAssignmentEligible({
        ...order,
        fulfillment: "fulfilled",
        payment: "confirmed",
        recovery: "reconciliation_required",
      }),
    ).toThrow();
    expect(() =>
      assertAssignmentEligible({
        ...order,
        fulfillment: "fulfilled",
        payment: "confirmed",
      }),
    ).not.toThrow();
  });

  it("never resurrects a cancelled or rejected order from late supplier evidence", () => {
    const cancelled = applySupplierOutcome(
      {
        ...order,
        fulfillment: "cancelled",
        cancelRequestedAt: "2026-01-01T00:01:00.000Z",
      },
      "accepted",
    );
    const rejected = applySupplierOutcome(
      { ...order, fulfillment: "rejected" },
      "delivered",
    );
    expect(cancelled).toMatchObject({
      fulfillment: "cancelled",
      recovery: "reconciliation_required",
      quarantineUnit: true,
    });
    expect(rejected).toMatchObject({
      fulfillment: "rejected",
      recovery: "reconciliation_required",
      quarantineUnit: true,
      releaseReservation: false,
    });
  });

  it("does not clear an existing reconciliation state on stale or contradictory results", () => {
    const current = {
      ...order,
      fulfillment: "accepted" as const,
      recovery: "reconciliation_required" as const,
    };
    expect(applySupplierOutcome(current, "pending").recovery).toBe(
      "reconciliation_required",
    );
    expect(applySupplierOutcome(current, "accepted").recovery).toBe(
      "reconciliation_required",
    );
  });
});
