import type { SupplierPort, SupplierResult } from "../adapters/supplier";
import type { PurchasePaymentPort } from "./ports";

export type ProvisioningJob =
  | {
      id: string;
      eventId: string;
      workspaceId: string;
      orderId: string;
      operationId: string;
      leaseOwner: string;
      initiatorUserId: string;
      fenceVersion: number;
      kind: "payment.reserve";
      amountMinor: number;
      currency: string;
    }
  | {
      id: string;
      eventId: string;
      workspaceId: string;
      orderId: string;
      operationId: string;
      leaseOwner: string;
      initiatorUserId: string;
      fenceVersion: number;
      kind: "payment.lookup";
      amountMinor: number;
      currency: string;
    }
  | {
      id: string;
      eventId: string;
      workspaceId: string;
      orderId: string;
      operationId: string;
      leaseOwner: string;
      initiatorUserId: string;
      fenceVersion: number;
      kind: "payment.cancel_lookup";
      authorizationRef: string | null;
    }
  | {
      id: string;
      eventId: string;
      workspaceId: string;
      orderId: string;
      operationId: string;
      leaseOwner: string;
      initiatorUserId: string;
      fenceVersion: number;
      kind: "payment.cancel_or_refund";
      authorizationRef: string | null;
    }
  | {
      id: string;
      eventId: string;
      workspaceId: string;
      orderId: string;
      operationId: string;
      leaseOwner: string;
      fenceVersion: number;
      kind: "payment.capture";
      initiatorUserId: string;
      amountMinor: number;
      currency: string;
      authorizationRef: string;
      supplierEvidenceId: string;
    }
  | {
      id: string;
      eventId: string;
      workspaceId: string;
      orderId: string;
      operationId: string;
      leaseOwner: string;
      fenceVersion: number;
      kind: "payment.capture_lookup";
      initiatorUserId: string;
      amountMinor: number;
      currency: string;
      authorizationRef: string;
      supplierEvidenceId: string;
    }
  | {
      id: string;
      eventId: string;
      workspaceId: string;
      orderId: string;
      operationId: string;
      leaseOwner: string;
      fenceVersion: number;
      kind: "supplier.submit";
      initiatorUserId: string;
      offerId: string;
      offerVersion: number;
      platform: "tiktok" | "instagram";
      amountMinor: number;
      currency: string;
      billingAuthorizationRef: string;
    }
  | {
      id: string;
      eventId: string;
      workspaceId: string;
      orderId: string;
      operationId: string;
      leaseOwner: string;
      fenceVersion: number;
      kind: "supplier.lookup";
      initiatorUserId: string;
      externalReference?: string;
    }
  | {
      id: string;
      eventId: string;
      workspaceId: string;
      orderId: string;
      operationId: string;
      leaseOwner: string;
      fenceVersion: number;
      kind: "supplier.cancel";
      initiatorUserId: string;
      externalReference: string;
    };

export interface ProvisioningRunnerStore {
  claimNext(input: {
    workerId: string;
    leaseMilliseconds: number;
  }): Promise<ProvisioningJob | null>;
  recordPaymentReservation(
    job: Extract<
      ProvisioningJob,
      { kind: "payment.reserve" | "payment.lookup" }
    >,
    result: {
      authorizationRef: string;
      expiresAt: string;
      evidenceRef: string;
    },
  ): Promise<void>;
  recordPaymentPending(
    job: Extract<
      ProvisioningJob,
      { kind: "payment.reserve" | "payment.lookup" }
    >,
    evidenceRef: string,
  ): Promise<void>;
  recordPaymentCancellation(
    job: Extract<
      ProvisioningJob,
      { kind: "payment.cancel_or_refund" | "payment.cancel_lookup" }
    >,
    result: {
      status: "confirmed" | "unknown";
      paymentState: "failed" | "refunded";
      evidenceRef?: string;
    },
  ): Promise<void>;
  recordPaymentCapture(
    job: Extract<
      ProvisioningJob,
      { kind: "payment.capture" | "payment.capture_lookup" }
    >,
    result: { status: "confirmed" | "unknown"; evidenceRef?: string },
  ): Promise<void>;
  recordSupplierOutcome(
    job: Extract<
      ProvisioningJob,
      { kind: "supplier.submit" | "supplier.lookup" | "supplier.cancel" }
    >,
    result: SupplierResult,
  ): Promise<void>;
  markUnknown(
    job: ProvisioningJob,
    reason: "transport" | "provider_response" | "payment_response",
  ): Promise<void>;
  markDefiniteFailure(
    job: ProvisioningJob,
    reason: "payment_rejected" | "provider_rejected",
  ): Promise<void>;
}

export async function runProvisioningJobBatch(input: {
  store: ProvisioningRunnerStore;
  supplier: SupplierPort;
  purchasePayment: PurchasePaymentPort;
  workerId: string;
  maxJobs?: number;
  leaseMilliseconds?: number;
}): Promise<{
  claimed: number;
  completed: number;
  unknown: number;
  failed: number;
}> {
  const maxJobs = boundedInteger(input.maxJobs ?? 10, 1, 50);
  const leaseMilliseconds = boundedInteger(
    input.leaseMilliseconds ?? 30_000,
    5_000,
    300_000,
  );
  let claimed = 0;
  let completed = 0;
  let unknown = 0;
  let failed = 0;

  while (claimed < maxJobs) {
    const job = await input.store.claimNext({
      workerId: input.workerId,
      leaseMilliseconds,
    });
    if (!job) break;
    claimed += 1;
    try {
      if (job.kind === "payment.reserve" || job.kind === "payment.lookup") {
        const request = {
          workspaceId: job.workspaceId,
          initiatorUserId: job.initiatorUserId,
          orderId: job.orderId,
          operationId: job.operationId,
        };
        // Billing's checkout outbox is the only creator of a purchase intent. Provisioning's
        // queue reconciles that immutable intent and can never reserve a second provider intent.
        const result =
          await input.purchasePayment.lookupPurchaseOperation(request);
        if (result.status === "unknown") {
          await input.store.markUnknown(job, "payment_response");
          unknown += 1;
        } else if (result.status === "pending") {
          await input.store.recordPaymentPending(job, result.evidenceRef);
          completed += 1;
        } else if (result.status === "rejected") {
          await input.store.markDefiniteFailure(job, "payment_rejected");
          failed += 1;
        } else {
          await input.store.recordPaymentReservation(job, result);
          completed += 1;
        }
        continue;
      }

      if (job.kind === "payment.cancel_lookup") {
        const result = await input.purchasePayment.lookupCancellationOperation({
          workspaceId: job.workspaceId,
          initiatorUserId: job.initiatorUserId,
          orderId: job.orderId,
          operationId: job.operationId,
        });
        await input.store.recordPaymentCancellation(job, result);
        if (result.status === "unknown") unknown += 1;
        else completed += 1;
        continue;
      }

      if (job.kind === "payment.cancel_or_refund") {
        const result = await input.purchasePayment.cancelOrRefundPurchase({
          workspaceId: job.workspaceId,
          initiatorUserId: job.initiatorUserId,
          orderId: job.orderId,
          operationId: job.operationId,
          authorizationRef: job.authorizationRef,
        });
        await input.store.recordPaymentCancellation(job, result);
        if (result.status === "unknown") unknown += 1;
        else completed += 1;
        continue;
      }

      if (
        job.kind === "payment.capture" ||
        job.kind === "payment.capture_lookup"
      ) {
        const result =
          job.kind === "payment.capture"
            ? await input.purchasePayment.captureVerifiedPurchase({
                workspaceId: job.workspaceId,
                initiatorUserId: job.initiatorUserId,
                orderId: job.orderId,
                amountMinor: job.amountMinor,
                currency: job.currency,
                authorizationRef: job.authorizationRef,
                operationId: job.operationId,
                supplierEvidenceId: job.supplierEvidenceId,
              })
            : await input.purchasePayment.lookupCaptureOperation({
                workspaceId: job.workspaceId,
                initiatorUserId: job.initiatorUserId,
                orderId: job.orderId,
                operationId: job.operationId,
              });
        if (result.status === "unknown") {
          await input.store.recordPaymentCapture(job, result);
          unknown += 1;
        } else {
          await input.store.recordPaymentCapture(job, result);
          completed += 1;
        }
        continue;
      }

      let result: SupplierResult;
      if (job.kind === "supplier.submit") {
        result = await input.supplier.submitOrder({
          operationId: job.operationId,
          workspaceOrderId: job.orderId,
          offerId: job.offerId,
          offerVersion: job.offerVersion,
          platform: job.platform,
          quotedPriceMinor: job.amountMinor,
          currency: job.currency,
          billingAuthorizationRef: job.billingAuthorizationRef,
        });
      } else if (job.kind === "supplier.lookup") {
        result = await input.supplier.lookup({
          operationId: job.operationId,
          externalReference: job.externalReference,
        });
      } else {
        result = await input.supplier.cancelOrder({
          operationId: job.operationId,
          externalReference: job.externalReference,
        });
      }
      if (
        result.status === "unknown" ||
        result.operationId !== job.operationId
      ) {
        await input.store.markUnknown(job, "provider_response");
        unknown += 1;
        continue;
      }
      if (
        result.status === "delivered" &&
        (!result.evidenceRef || !result.unitId || !result.platform)
      ) {
        await input.store.markUnknown(job, "provider_response");
        unknown += 1;
        continue;
      }
      await input.store.recordSupplierOutcome(job, result);
      completed += 1;
    } catch {
      try {
        await input.store.markUnknown(
          job,
          job.kind.startsWith("payment.") ? "payment_response" : "transport",
        );
        unknown += 1;
      } catch {
        failed += 1;
      }
    }
  }

  return { claimed, completed, unknown, failed };
}

function boundedInteger(value: number, min: number, max: number): number {
  if (!Number.isInteger(value) || value < min || value > max)
    throw new RangeError(`Value must be an integer from ${min} to ${max}`);
  return value;
}
