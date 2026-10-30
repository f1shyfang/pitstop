import { conflict } from "./errors";
import type {
  FulfillmentState,
  PaymentState,
  ProvisioningOrder,
  RecoveryState,
} from "./model";

export type SubmissionOutcome =
  | "accepted"
  | "rejected"
  | "cancelled"
  | "delivered"
  | "pending"
  | "unknown";
export type SupplierTransition = {
  fulfillment: FulfillmentState;
  payment: PaymentState;
  recovery: RecoveryState;
  quarantineUnit: boolean;
  releaseReservation: boolean;
  requestPaymentReconciliation: boolean;
};

export function assertDispatchEligible(input: {
  order: ProvisioningOrder;
  operationStatus:
    | "queued"
    | "dispatching"
    | "unknown"
    | "confirmed"
    | "failed";
  hasBillingAuthorization: boolean;
  reservationValid: boolean;
}): void {
  const { order } = input;
  if (
    input.operationStatus !== "queued" ||
    order.fulfillment !== "pending" ||
    order.cancelRequestedAt !== null
  ) {
    throw conflict("The supplier operation is no longer eligible for dispatch");
  }
  if (
    !input.hasBillingAuthorization ||
    !input.reservationValid ||
    order.recovery !== "clear"
  ) {
    throw conflict(
      "Payment authorization, valid reservation, and clear recovery state are required",
    );
  }
}

export function applySupplierOutcome(
  order: ProvisioningOrder,
  outcome: SubmissionOutcome,
  options: { hasBillingAuthorization?: boolean } = {},
): SupplierTransition {
  if (outcome === "unknown" || outcome === "pending") {
    return {
      fulfillment: order.fulfillment,
      payment: order.payment,
      recovery:
        order.recovery === "reconciliation_required"
          ? "reconciliation_required"
          : "confirmation_pending",
      quarantineUnit: order.recovery === "reconciliation_required",
      releaseReservation: false,
      requestPaymentReconciliation: false,
    };
  }

  if (outcome === "delivered") {
    const cancelled =
      order.cancelRequestedAt !== null ||
      ["cancelled", "expired", "rejected"].includes(order.fulfillment);
    const immediateDelivery =
      order.fulfillment === "pending" &&
      options.hasBillingAuthorization === true;
    const prerequisiteMissing =
      !immediateDelivery &&
      !["submitted", "accepted"].includes(order.fulfillment);
    return {
      fulfillment:
        cancelled || prerequisiteMissing ? order.fulfillment : "fulfilled",
      payment: order.payment,
      recovery:
        cancelled ||
        prerequisiteMissing ||
        order.recovery === "reconciliation_required" ||
        options.hasBillingAuthorization !== true
          ? "reconciliation_required"
          : "clear",
      quarantineUnit:
        cancelled ||
        prerequisiteMissing ||
        order.recovery === "reconciliation_required" ||
        options.hasBillingAuthorization !== true,
      releaseReservation: false,
      requestPaymentReconciliation: cancelled
        ? options.hasBillingAuthorization === true ||
          order.payment === "confirmed"
        : !prerequisiteMissing,
    };
  }

  if (outcome === "rejected" || outcome === "cancelled") {
    const contradictory =
      order.fulfillment === "fulfilled" || order.fulfillment === "expired";
    const sameTerminal = order.fulfillment === outcome;
    return {
      fulfillment: contradictory || sameTerminal ? order.fulfillment : outcome,
      payment:
        !contradictory && order.payment === "confirmed"
          ? "refund_pending"
          : order.payment,
      recovery:
        contradictory || order.recovery === "reconciliation_required"
          ? "reconciliation_required"
          : "clear",
      quarantineUnit:
        contradictory || order.recovery === "reconciliation_required",
      releaseReservation: !contradictory && !sameTerminal,
      requestPaymentReconciliation:
        !contradictory &&
        (order.payment === "confirmed" ||
          options.hasBillingAuthorization === true),
    };
  }

  if (
    ["fulfilled", "cancelled", "rejected", "expired"].includes(
      order.fulfillment,
    ) ||
    order.cancelRequestedAt !== null
  ) {
    return {
      fulfillment: order.fulfillment,
      payment: order.payment,
      recovery: "reconciliation_required",
      quarantineUnit: true,
      releaseReservation: false,
      requestPaymentReconciliation: false,
    };
  }

  return {
    fulfillment: "accepted",
    payment: order.payment,
    recovery: order.recovery,
    quarantineUnit: false,
    releaseReservation: false,
    requestPaymentReconciliation: false,
  };
}

export function assertAssignmentEligible(order: ProvisioningOrder): void {
  if (
    order.fulfillment !== "fulfilled" ||
    order.payment !== "confirmed" ||
    order.recovery !== "clear"
  ) {
    throw conflict(
      "Only paid, fulfilled orders with a clear recovery state can be assigned",
    );
  }
}
