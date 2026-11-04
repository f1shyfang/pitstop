import { describe, expect, it, vi } from "vitest";
import type { SupplierPort } from "../adapters/supplier";
import type { PurchasePaymentPort } from "./ports";
import {
  type ProvisioningRunnerStore,
  runProvisioningJobBatch,
} from "./runner";

describe("bounded provisioning runner", () => {
  it("reconciles a queued payment intent without creating another provider intent", async () => {
    const job = {
      id: "outbox-payment",
      eventId: "event-payment",
      workspaceId: "workspace-1",
      orderId: "order-1",
      operationId: "billing-operation-1",
      leaseOwner: "worker-1",
      initiatorUserId: "owner-1",
      fenceVersion: 1,
      kind: "payment.reserve" as const,
      amountMinor: 2500,
      currency: "USD",
    };
    const store: ProvisioningRunnerStore = {
      claimNext: vi.fn().mockResolvedValueOnce(job).mockResolvedValueOnce(null),
      recordPaymentReservation: vi.fn(),
      recordPaymentPending: vi.fn(),
      recordPaymentCancellation: vi.fn(),
      recordPaymentCapture: vi.fn(),
      recordSupplierOutcome: vi.fn(),
      markUnknown: vi.fn(),
      markDefiniteFailure: vi.fn(),
    };
    const purchasePayment = {
      reservePurchase: vi.fn(),
      lookupPurchaseOperation: vi.fn().mockResolvedValue({
        status: "pending",
        evidenceRef: "billing-evidence-1",
      }),
    } as unknown as PurchasePaymentPort;

    const result = await runProvisioningJobBatch({
      store,
      supplier: {} as SupplierPort,
      purchasePayment,
      workerId: "worker-1",
      maxJobs: 1,
    });

    expect(result).toEqual({ claimed: 1, completed: 1, unknown: 0, failed: 0 });
    expect(purchasePayment.lookupPurchaseOperation).toHaveBeenCalledWith({
      workspaceId: job.workspaceId,
      initiatorUserId: job.initiatorUserId,
      orderId: job.orderId,
      operationId: job.operationId,
    });
    expect(purchasePayment.reservePurchase).not.toHaveBeenCalled();
    expect(store.recordPaymentPending).toHaveBeenCalledWith(
      job,
      "billing-evidence-1",
    );
    expect(store.recordPaymentReservation).not.toHaveBeenCalled();
  });

  it("uses the stable supplier operation and records timeout as unknown without retrying", async () => {
    const job = {
      id: "outbox-1",
      eventId: "event-1",
      workspaceId: "workspace-1",
      orderId: "order-1",
      operationId: "operation-1",
      leaseOwner: "worker-1",
      fenceVersion: 3,
      kind: "supplier.submit" as const,
      offerId: "offer-1",
      offerVersion: 2,
      platform: "tiktok" as const,
      amountMinor: 1000,
      currency: "USD",
      billingAuthorizationRef: "authorization-1",
    };
    const store: ProvisioningRunnerStore = {
      claimNext: vi.fn().mockResolvedValueOnce(job).mockResolvedValueOnce(null),
      recordPaymentReservation: vi.fn(),
      recordPaymentPending: vi.fn(),
      recordPaymentCancellation: vi.fn(),
      recordPaymentCapture: vi.fn(),
      recordSupplierOutcome: vi.fn(),
      markUnknown: vi.fn(),
      markDefiniteFailure: vi.fn(),
    };
    const supplier: SupplierPort = {
      isConfigured: () => true,
      listOffers: vi.fn(),
      submitOrder: vi
        .fn()
        .mockResolvedValue({ operationId: "operation-1", status: "unknown" }),
      cancelOrder: vi.fn(),
      lookup: vi.fn(),
    };
    const purchasePayment = {
      reservePurchase: vi.fn(),
      cancelOrRefundPurchase: vi.fn(),
      captureVerifiedPurchase: vi.fn(),
    } as unknown as PurchasePaymentPort;

    const result = await runProvisioningJobBatch({
      store,
      supplier,
      purchasePayment,
      workerId: "worker-1",
      maxJobs: 1,
    });

    expect(result).toEqual({ claimed: 1, completed: 0, unknown: 1, failed: 0 });
    expect(supplier.submitOrder).toHaveBeenCalledWith(
      expect.objectContaining({ operationId: "operation-1" }),
    );
    expect(store.markUnknown).toHaveBeenCalledWith(job, "provider_response");
    expect(store.claimNext).toHaveBeenCalledTimes(1);
  });

  it("rejects unbounded runner requests", async () => {
    await expect(
      runProvisioningJobBatch({
        store: { claimNext: vi.fn() } as unknown as ProvisioningRunnerStore,
        supplier: {} as SupplierPort,
        purchasePayment: {} as PurchasePaymentPort,
        workerId: "worker",
        maxJobs: 1000,
      }),
    ).rejects.toThrow();
  });
});
