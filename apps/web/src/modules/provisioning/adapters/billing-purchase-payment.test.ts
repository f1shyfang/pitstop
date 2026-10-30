import { describe, expect, it, vi } from "vitest";
import type {
  PurchaseEvidence,
  PurchasePaymentActions,
} from "@/modules/billing/application/purchase-payments";
import type { ServiceContext } from "@/modules/billing/domain/contracts";
import { stableOperationId } from "../application/validation";
import { createBillingPurchasePaymentPort } from "./billing-purchase-payment";

const orderId = "00000000-0000-4000-8000-000000000001";
const workspaceId = "00000000-0000-4000-8000-000000000002";
const initiatorUserId = "00000000-0000-4000-8000-000000000003";
const eventId = "00000000-0000-4000-8000-000000000004";
const paymentId = stableOperationId(`purchase-payment:${orderId}`);
const now = new Date("2026-10-25T12:00:00.000Z");

function evidence(overrides: Partial<PurchaseEvidence> = {}): PurchaseEvidence {
  return {
    operationId: paymentId,
    workspaceId,
    orderId,
    amountMinor: "2500",
    currency: "USD",
    initiatorUserId,
    evidenceId: eventId,
    version: 4,
    state: "authorized",
    paidMinor: "0",
    authorizedMinor: "2500",
    authorizationExpiresAt: "2026-10-25T13:00:00.000Z",
    refundedMinor: "0",
    provider: "stripe",
    providerPaymentId: "cs_test_provisioning",
    observedAt: now.toISOString(),
    ...overrides,
  };
}

function setup(initial = evidence(), sameAppTxCaptureVerifier = false) {
  const context = {
    principal: "provisioning",
    operationId: paymentId,
    workspaceId,
    initiatorUserId,
    capability: "purchase-payment",
    authorization: {},
  } as ServiceContext;
  const actions = {
    reservePurchase: vi.fn(async () => ({
      checkoutUrl: null,
      evidence: initial,
    })),
    lookupPurchasePayment: vi.fn(async () => initial),
    cancelPurchasePayment: vi.fn(async () =>
      evidence({
        state: "canceled",
        authorizedMinor: "0",
        authorizationExpiresAt: null,
      }),
    ),
    refundPurchasePayment: vi.fn(async () =>
      evidence({ state: "refunded", refundedMinor: "2500" }),
    ),
    captureVerifiedPurchase: vi.fn(async () =>
      evidence({ state: "paid", paidMinor: "2500", authorizedMinor: "0" }),
    ),
  } as unknown as Pick<
    PurchasePaymentActions,
    | "reservePurchase"
    | "lookupPurchasePayment"
    | "cancelPurchasePayment"
    | "refundPurchasePayment"
    | "captureVerifiedPurchase"
  >;
  const serviceContext = vi.fn(async () => context);
  return {
    port: createBillingPurchasePaymentPort({
      actions,
      serviceContext,
      sameAppTxCaptureVerifier,
      now: () => now,
    }),
    actions,
    serviceContext,
  };
}

describe("Billing purchase payment adapter", () => {
  it("keeps order creation disabled until Billing can reserve in the order AppTx", async () => {
    const { port, actions } = setup(
      evidence({ state: "pending", authorizedMinor: "0" }),
    );
    expect(port.supportsAtomicAuthorization).toBe(false);
    await expect(
      port.reservePurchase({
        workspaceId,
        initiatorUserId,
        orderId,
        amountMinor: 2500,
        currency: "USD",
        operationId: paymentId,
      }),
    ).resolves.toEqual({ status: "unknown" });
    expect(actions.reservePurchase).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({ operationId: paymentId, amountMinor: "2500" }),
    );
  });

  it("only exposes a full, unexpired Stripe authorization to dispatch", async () => {
    const { port } = setup();
    await expect(
      port.lookupPurchaseOperation({
        workspaceId,
        initiatorUserId,
        orderId,
        operationId: paymentId,
      }),
    ).resolves.toEqual({
      status: "authorized",
      authorizationRef: "cs_test_provisioning",
      expiresAt: "2026-10-25T13:00:00.000Z",
      evidenceRef: eventId,
    });
    const expired = setup(
      evidence({ authorizationExpiresAt: "2026-10-25T11:59:59.000Z" }),
    );
    await expect(
      expired.port.lookupPurchaseOperation({
        workspaceId,
        initiatorUserId,
        orderId,
        operationId: paymentId,
      }),
    ).resolves.toEqual({ status: "unknown" });
  });

  it("passes Billing the immutable UUID supplier event and stable effect operation", async () => {
    const { port, actions, serviceContext } = setup(evidence(), true);
    await expect(
      port.captureVerifiedPurchase({
        workspaceId,
        initiatorUserId,
        orderId,
        amountMinor: 2500,
        currency: "USD",
        authorizationRef: "cs_test_provisioning",
        operationId: "00000000-0000-4000-8000-000000000005",
        supplierEvidenceId: eventId,
      }),
    ).resolves.toEqual({ status: "confirmed", evidenceRef: eventId });
    expect(serviceContext).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId,
        initiatorUserId,
        operationId: paymentId,
      }),
    );
    expect(actions.captureVerifiedPurchase).toHaveBeenCalledWith(
      expect.any(Object),
      expect.objectContaining({
        operationId: paymentId,
        requestId: "00000000-0000-4000-8000-000000000005",
        supplierEvidenceId: eventId,
      }),
    );
  });

  it("keeps capture unavailable without the shared AppTx evidence verifier", async () => {
    const { port, actions } = setup();
    await expect(
      port.captureVerifiedPurchase({
        workspaceId,
        initiatorUserId,
        orderId,
        amountMinor: 2500,
        currency: "USD",
        authorizationRef: "cs_test_provisioning",
        operationId: "00000000-0000-4000-8000-000000000005",
        supplierEvidenceId: eventId,
      }),
    ).resolves.toEqual({ status: "unknown" });
    expect(actions.captureVerifiedPurchase).not.toHaveBeenCalled();
  });
});
