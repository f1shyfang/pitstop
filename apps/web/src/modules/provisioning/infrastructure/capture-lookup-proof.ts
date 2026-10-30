import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import {
  provisioningOperations,
  provisioningOrders,
  provisioningOutbox,
} from "./schema";

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

export type CaptureProjectionClaim = {
  outboxId: string;
  operationId: string;
  workspaceId: string;
  orderId: string;
  originalInitiatorId: string;
  eventId: string;
  leaseOwner: string;
  fenceVersion: number;
};

export type VerifiedCaptureLookupClaim = {
  claim: CaptureProjectionClaim;
  supplierEvidenceId: string;
  supplierEvidenceRef: string;
  orderVersion: number;
  orderPayment: string;
  orderFulfillment: string;
  orderRecovery: string;
  orderCancelRequestedAt: Date | null;
  quotePriceMinor: number;
  currency: string;
  quoteSnapshot: Record<string, unknown>;
  creatorActorId: string;
  billingAuthorizationRef: string | null;
  operationRequestHash: string;
  operationFenceVersion: number;
};

/**
 * Revalidates and locks the exact durable capture-lookup claim on the caller's
 * AppTx. This is a persisted-scope check, never authority from claim fields.
 */
export async function verifyCaptureLookupClaimOnAppTx(
  tx: AppTx,
  capability: ServiceCapability,
  claim: CaptureProjectionClaim,
): Promise<VerifiedCaptureLookupClaim | null> {
  assertServiceCapability(capability, "provisioning.jobs.run");
  const [order] = await tx
    .select({
      id: provisioningOrders.id,
      workspaceId: provisioningOrders.workspaceId,
      creatorActorId: provisioningOrders.creatorActorId,
      version: provisioningOrders.version,
      payment: provisioningOrders.payment,
      fulfillment: provisioningOrders.fulfillment,
      recovery: provisioningOrders.recovery,
      cancelRequestedAt: provisioningOrders.cancelRequestedAt,
      quotePriceMinor: provisioningOrders.quotePriceMinor,
      currency: provisioningOrders.currency,
      quoteSnapshot: provisioningOrders.quoteSnapshot,
      billingAuthorizationRef: provisioningOrders.billingAuthorizationRef,
    })
    .from(provisioningOrders)
    .where(
      and(
        eq(provisioningOrders.id, claim.orderId),
        eq(provisioningOrders.workspaceId, claim.workspaceId),
      ),
    )
    .for("update")
    .limit(1);
  if (!order) return null;
  if (
    !order.quoteSnapshot ||
    typeof order.quoteSnapshot !== "object" ||
    Array.isArray(order.quoteSnapshot) ||
    typeof order.quoteSnapshot.supplierId !== "string" ||
    !order.quoteSnapshot.supplierId ||
    !["tiktok", "instagram"].includes(String(order.quoteSnapshot.platform)) ||
    typeof order.quoteSnapshot.priceMinor !== "number" ||
    !Number.isSafeInteger(order.quoteSnapshot.priceMinor) ||
    order.quoteSnapshot.priceMinor !== order.quotePriceMinor ||
    order.quoteSnapshot.currency !== order.currency
  )
    return null;
  assertServiceCapability(capability, "provisioning.jobs.run");

  const [operation] = await tx
    .select({
      workspaceId: provisioningOperations.workspaceId,
      orderId: provisioningOperations.orderId,
      kind: provisioningOperations.kind,
      operationId: provisioningOperations.operationId,
      providerNamespace: provisioningOperations.providerNamespace,
      requestHash: provisioningOperations.requestHash,
      dispatchStatus: provisioningOperations.dispatchStatus,
      leaseOwner: provisioningOperations.leaseOwner,
      fenceVersion: provisioningOperations.fenceVersion,
    })
    .from(provisioningOperations)
    .where(
      and(
        eq(provisioningOperations.operationId, claim.operationId),
        eq(provisioningOperations.workspaceId, claim.workspaceId),
        eq(provisioningOperations.orderId, claim.orderId),
        eq(provisioningOperations.kind, "handoff"),
        eq(provisioningOperations.providerNamespace, "purchase-payment"),
        eq(provisioningOperations.dispatchStatus, "dispatching"),
        eq(provisioningOperations.leaseOwner, claim.leaseOwner),
        eq(provisioningOperations.fenceVersion, claim.fenceVersion),
        sql`${provisioningOperations.leaseUntil} > clock_timestamp()`,
      ),
    )
    .for("update")
    .limit(1);
  if (!operation) return null;

  const [outbox] = await tx
    .select({
      id: provisioningOutbox.id,
      eventId: provisioningOutbox.eventId,
      workspaceId: provisioningOutbox.workspaceId,
      orderId: provisioningOutbox.orderId,
      topic: provisioningOutbox.topic,
      payload: provisioningOutbox.payload,
      status: provisioningOutbox.status,
      leaseOwner: provisioningOutbox.leaseOwner,
    })
    .from(provisioningOutbox)
    .where(
      and(
        eq(provisioningOutbox.id, claim.outboxId),
        eq(provisioningOutbox.eventId, claim.eventId),
        eq(provisioningOutbox.workspaceId, claim.workspaceId),
        eq(provisioningOutbox.orderId, claim.orderId),
        eq(provisioningOutbox.topic, "provisioning.payment.capture_lookup"),
        eq(provisioningOutbox.status, "leased"),
        eq(provisioningOutbox.leaseOwner, claim.leaseOwner),
        sql`${provisioningOutbox.leaseUntil} > clock_timestamp()`,
      ),
    )
    .for("update")
    .limit(1);
  if (!outbox) return null;

  assertServiceCapability(capability, "provisioning.jobs.run");
  const payload = outbox.payload;
  const evidenceId = payload?.supplierEvidenceId;
  const evidenceRef = payload?.supplierEvidenceRef;
  if (
    order.creatorActorId !== claim.originalInitiatorId ||
    !order.creatorActorId ||
    order.creatorActorId.length > 128 ||
    operation.workspaceId !== order.workspaceId ||
    operation.orderId !== order.id ||
    payload?.operationId !== claim.operationId ||
    !isUuid(evidenceId) ||
    typeof evidenceRef !== "string" ||
    evidenceRef.length === 0 ||
    operation.requestHash !== `capture:${order.id}:${evidenceRef}`
  )
    return null;

  return {
    claim,
    supplierEvidenceId: evidenceId,
    supplierEvidenceRef: evidenceRef,
    orderVersion: order.version,
    orderPayment: order.payment,
    orderFulfillment: order.fulfillment,
    orderRecovery: order.recovery,
    orderCancelRequestedAt: order.cancelRequestedAt,
    quotePriceMinor: order.quotePriceMinor,
    currency: order.currency,
    quoteSnapshot: order.quoteSnapshot,
    creatorActorId: order.creatorActorId,
    billingAuthorizationRef: order.billingAuthorizationRef,
    operationRequestHash: operation.requestHash,
    operationFenceVersion: operation.fenceVersion,
  };
}
