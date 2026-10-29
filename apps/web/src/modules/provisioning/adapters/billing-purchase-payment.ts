import "server-only";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import { withServiceWorkspaceMutation } from "@/lib/jobs/service";
import type {
  PurchaseEvidence,
  PurchasePaymentActions,
} from "@/modules/billing/application/purchase-payments";
import type { ServiceContext } from "@/modules/billing/domain/contracts";
import {
  isIssuedPurchaseServiceContext,
  issuePurchaseServiceContext,
} from "@/modules/billing/infrastructure/purchase-service-context";
import type { PurchasePaymentPort } from "../application/ports";
import { stableOperationId } from "../application/validation";
import {
  provisioningEvents,
  provisioningOperations,
  provisioningOrders,
  provisioningReservations,
  provisioningUnits,
} from "../infrastructure/schema";

type PurchaseActions = Pick<
  PurchasePaymentActions,
  | "reservePurchase"
  | "lookupPurchasePayment"
  | "cancelPurchasePayment"
  | "refundPurchasePayment"
  | "captureVerifiedPurchase"
>;

type ContextInput = {
  workspaceId: string;
  initiatorUserId: string;
  operationId: string;
};

export type PurchaseServiceContextFactory = (
  input: ContextInput,
) => Promise<ServiceContext>;

/**
 * Billing currently writes its purchase intent in its own repository transaction, so it cannot
 * satisfy Provisioning's same-AppTx reserve contract. Keep new orders closed while exposing real
 * lookup and settlement operations for previously admitted/operational records.
 */
export function createBillingPurchasePaymentPort(input: {
  actions: PurchaseActions;
  serviceContext: PurchaseServiceContextFactory;
  /** Enable only after Billing supplies its active shared AppTx to the evidence verifier. */
  sameAppTxCaptureVerifier?: boolean;
  now?: () => Date;
}): PurchasePaymentPort {
  const now = input.now ?? (() => new Date());
  const paymentOperationId = (orderId: string) =>
    stableOperationId(`purchase-payment:${orderId}`);

  async function load(contextInput: ContextInput) {
    const paymentId = paymentOperationId(contextInput.operationId);
    const context = await input.serviceContext({
      ...contextInput,
      operationId: paymentId,
    });
    const evidence = await input.actions.lookupPurchasePayment(
      context,
      paymentId,
    );
    return { paymentId, context, evidence };
  }

  function reservation(evidence: PurchaseEvidence) {
    if (
      evidence.state === "authorized" &&
      evidence.authorizedMinor === evidence.amountMinor &&
      evidence.authorizationExpiresAt &&
      Date.parse(evidence.authorizationExpiresAt) > now().getTime() &&
      evidence.providerPaymentId
    ) {
      return {
        status: "authorized" as const,
        authorizationRef: evidence.providerPaymentId,
        expiresAt: evidence.authorizationExpiresAt,
        evidenceRef: evidence.evidenceId,
      };
    }
    if (evidence.state === "canceled")
      return { status: "rejected" as const, evidenceRef: evidence.evidenceId };
    return { status: "unknown" as const };
  }

  function cancellation(evidence: PurchaseEvidence) {
    if (evidence.state === "canceled")
      return {
        status: "confirmed" as const,
        paymentState: "failed" as const,
        evidenceRef: evidence.evidenceId,
      };
    if (
      evidence.state === "refunded" &&
      evidence.refundedMinor === evidence.amountMinor
    )
      return {
        status: "confirmed" as const,
        paymentState: "refunded" as const,
        evidenceRef: evidence.evidenceId,
      };
    return { status: "unknown" as const, paymentState: "failed" as const };
  }

  function capture(evidence: PurchaseEvidence) {
    return evidence.state === "paid" &&
      evidence.paidMinor === evidence.amountMinor
      ? { status: "confirmed" as const, evidenceRef: evidence.evidenceId }
      : { status: "unknown" as const };
  }

  return {
    supportsAtomicAuthorization: false,
    async reservePurchase(request) {
      const paymentId = paymentOperationId(request.orderId);
      const context = await input.serviceContext({
        ...request,
        operationId: paymentId,
      });
      const result = await input.actions.reservePurchase(context, {
        operationId: paymentId,
        workspaceId: request.workspaceId,
        orderId: request.orderId,
        amountMinor: String(request.amountMinor),
        currency: request.currency,
      });
      return reservation(result.evidence);
    },
    async lookupPurchaseOperation(request) {
      const result = await load({ ...request, operationId: request.orderId });
      return reservation(result.evidence);
    },
    async cancelOrRefundPurchase(request) {
      const contextInput = { ...request, operationId: request.orderId };
      const { paymentId, context, evidence } = await load(contextInput);
      if (
        request.authorizationRef &&
        evidence.providerPaymentId !== request.authorizationRef
      )
        return { status: "unknown", paymentState: "failed" };
      if (
        evidence.state === "paid" ||
        evidence.state === "partially_refunded"
      ) {
        const remaining =
          BigInt(evidence.paidMinor) - BigInt(evidence.refundedMinor);
        if (remaining <= BigInt(0)) return cancellation(evidence);
        const refunded = await input.actions.refundPurchasePayment(context, {
          operationId: paymentId,
          expectedVersion: evidence.version,
          requestId: request.operationId,
          refundMinor: remaining.toString(),
        });
        return cancellation(refunded);
      }
      if (evidence.state !== "pending" && evidence.state !== "authorized")
        return cancellation(evidence);
      const canceled = await input.actions.cancelPurchasePayment(context, {
        operationId: paymentId,
        expectedVersion: evidence.version,
        requestId: request.operationId,
      });
      return cancellation(canceled);
    },
    async lookupCancellationOperation(request) {
      const result = await load({ ...request, operationId: request.orderId });
      return cancellation(result.evidence);
    },
    async captureVerifiedPurchase(request) {
      if (
        !input.sameAppTxCaptureVerifier ||
        !request.supplierEvidenceId ||
        !request.authorizationRef
      )
        return { status: "unknown" };
      const { paymentId, context, evidence } = await load({
        ...request,
        operationId: request.orderId,
      });
      if (
        evidence.state !== "authorized" ||
        evidence.authorizedMinor !== String(request.amountMinor) ||
        evidence.currency !== request.currency ||
        evidence.providerPaymentId !== request.authorizationRef ||
        !evidence.authorizationExpiresAt ||
        Date.parse(evidence.authorizationExpiresAt) <= now().getTime()
      )
        return { status: "unknown" };
      const settled = await input.actions.captureVerifiedPurchase(context, {
        operationId: paymentId,
        expectedVersion: evidence.version,
        requestId: request.operationId,
        supplierEvidenceId: request.supplierEvidenceId,
      });
      return capture(settled);
    },
    async lookupCaptureOperation(request) {
      const result = await load({ ...request, operationId: request.orderId });
      return capture(result.evidence);
    },
  };
}

export function provisioningPurchaseServiceContextFactory(
  capability: ServiceCapability,
): PurchaseServiceContextFactory {
  return async ({ workspaceId, initiatorUserId, operationId }) =>
    withServiceWorkspaceMutation(
      capability,
      { workspaceId, initiatorUserId },
      "owner",
      async (_tx, identity) =>
        issuePurchaseServiceContext({ operationId, identity }),
    );
}

export function createConfiguredPurchasePaymentPort(input: {
  capability: ServiceCapability;
  actions: PurchaseActions;
}): PurchasePaymentPort {
  return createBillingPurchasePaymentPort({
    actions: input.actions,
    serviceContext: provisioningPurchaseServiceContextFactory(input.capability),
    sameAppTxCaptureVerifier: true,
  });
}

/** Runs from Billing's capture transaction, so every proof read uses its locked AppTx. */
export async function verifyProvisioningDelivery(
  tx: AppTx,
  input: {
    operationId: string;
    workspaceId: string;
    orderId: string;
    initiatorUserId: string;
    supplierEvidenceId: string;
  },
) {
  const uuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const locators = [
    input.operationId,
    input.workspaceId,
    input.orderId,
    input.initiatorUserId,
    input.supplierEvidenceId,
  ];
  if (locators.some((value) => !uuid.test(value)))
    throw new Error("Supplier delivery evidence is not authoritative");
  const [
    paymentOperationId,
    workspaceId,
    orderId,
    initiatorUserId,
    supplierEvidenceId,
  ] = locators.map((value) => value.toLowerCase());

  // The Payment tuple is the common serialization point for C1a, C1b and
  // projection. Keep this first read targeted so a foreign mapping is never
  // locked and then rejected.
  const billingPaymentRows = await tx.execute(sql`
		select operation_id, workspace_id, order_id, initiator_user_id,
		  amount_minor::text as amount_minor, currency, state,
		  authorized_minor::text as authorized_minor, authorization_expires_at,
		  provider, provider_payment_id, evidence_version
		from billing_purchase_payments
		where operation_id = ${paymentOperationId}::uuid
		  and workspace_id = ${workspaceId}
		  and order_id = ${orderId}::uuid
		  and initiator_user_id = ${initiatorUserId}::uuid
		for update
	`);
  const billingPayment = (
    Array.isArray(billingPaymentRows)
      ? billingPaymentRows
      : ((billingPaymentRows as { rows?: unknown[] }).rows ?? [])
  )[0] as
    | {
        operation_id: string;
        workspace_id: string;
        order_id: string;
        initiator_user_id: string;
        amount_minor: string;
        currency: string;
        state: string;
        authorized_minor: string;
        authorization_expires_at: Date | string | null;
        provider: string | null;
        provider_payment_id: string | null;
        evidence_version: number;
      }
    | undefined;
  if (!billingPayment)
    throw new Error("Supplier delivery evidence is not authoritative");

  // Lock the exact owning Order after Payment. Its application writers also
  // serialize Event, applied-version and reservation-witness changes here.
  const [order] = await tx
    .select()
    .from(provisioningOrders)
    .where(
      and(
        eq(provisioningOrders.id, billingPayment.order_id),
        eq(provisioningOrders.workspaceId, billingPayment.workspace_id),
        eq(provisioningOrders.creatorActorId, billingPayment.initiator_user_id),
      ),
    )
    .for("update")
    .limit(1);
  if (
    order?.fulfillment !== "fulfilled" ||
    order.recovery !== "clear" ||
    order.payment !== "pending"
  )
    throw new Error("Supplier delivery evidence is not authoritative");

  // Discover identities under the Order lock. These reads are hints until the
  // exact operation rows have been locked below.
  const [eventHint] = await tx
    .select({ operationId: provisioningEvents.operationId })
    .from(provisioningEvents)
    .where(
      and(
        eq(provisioningEvents.id, supplierEvidenceId),
        eq(provisioningEvents.providerNamespace, "supplier"),
      ),
    )
    .limit(1);
  const checkoutCandidates = await tx
    .select()
    .from(provisioningOperations)
    .where(
      and(
        eq(provisioningOperations.orderId, order.id),
        eq(provisioningOperations.workspaceId, order.workspaceId),
        eq(provisioningOperations.kind, "checkout"),
        eq(provisioningOperations.providerNamespace, "purchase-payment"),
      ),
    );
  const supplierCandidates = eventHint?.operationId
    ? await tx
        .select()
        .from(provisioningOperations)
        .where(
          and(
            eq(provisioningOperations.orderId, order.id),
            eq(provisioningOperations.workspaceId, order.workspaceId),
            eq(provisioningOperations.kind, "submit"),
            eq(provisioningOperations.providerNamespace, "supplier"),
          ),
        )
    : [];
  if (
    checkoutCandidates.length !== 1 ||
    checkoutCandidates[0].operationId.toLowerCase() !== paymentOperationId ||
    supplierCandidates.length !== 1 ||
    supplierCandidates[0].operationId.toLowerCase() !==
      eventHint?.operationId?.toLowerCase() ||
    supplierCandidates[0].operationId.toLowerCase() === paymentOperationId ||
    checkoutCandidates[0].generation !== 1 ||
    supplierCandidates[0].generation !== 1
  )
    throw new Error("Supplier delivery evidence is not authoritative");

  const operationIds = [
    checkoutCandidates[0].operationId,
    supplierCandidates[0].operationId,
  ].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  const lockedOperations = [];
  for (const lockOperationId of operationIds) {
    const expected =
      lockOperationId.toLowerCase() === paymentOperationId
        ? { kind: "checkout", namespace: "purchase-payment" }
        : { kind: "submit", namespace: "supplier" };
    const [operation] = await tx
      .select()
      .from(provisioningOperations)
      .where(
        and(
          eq(provisioningOperations.operationId, lockOperationId),
          eq(provisioningOperations.orderId, order.id),
          eq(provisioningOperations.workspaceId, order.workspaceId),
          eq(provisioningOperations.kind, expected.kind),
          eq(provisioningOperations.providerNamespace, expected.namespace),
          eq(provisioningOperations.generation, 1),
        ),
      )
      .for("update")
      .limit(1);
    if (!operation)
      throw new Error("Supplier delivery evidence is not authoritative");
    lockedOperations.push(operation);
  }
  const checkoutOperation = lockedOperations.find(
    (operation) => operation.operationId.toLowerCase() === paymentOperationId,
  );
  const supplierOperation = lockedOperations.find(
    (operation) =>
      operation.operationId.toLowerCase() ===
      eventHint?.operationId?.toLowerCase(),
  );
  if (
    checkoutOperation?.dispatchStatus !== "confirmed" ||
    !supplierOperation ||
    supplierOperation.dispatchStatus !== "confirmed"
  )
    throw new Error("Supplier delivery evidence is not authoritative");

  // Event and version-set reads remain ordinary MVCC reads under the owning
  // Order lock. Event writers take that Order before mutating either witness.
  const [event] = await tx
    .select()
    .from(provisioningEvents)
    .where(
      and(
        eq(provisioningEvents.id, supplierEvidenceId),
        eq(provisioningEvents.providerNamespace, "supplier"),
        eq(provisioningEvents.operationId, supplierOperation.operationId),
        eq(provisioningEvents.processingStatus, "processed"),
      ),
    )
    .limit(1);
  const appliedEvents = event
    ? await tx
        .select({ sourceVersion: provisioningEvents.sourceVersion })
        .from(provisioningEvents)
        .where(
          and(
            eq(provisioningEvents.providerNamespace, "supplier"),
            eq(provisioningEvents.operationId, supplierOperation.operationId),
            eq(provisioningEvents.processingStatus, "processed"),
            isNotNull(provisioningEvents.sourceVersion),
          ),
        )
    : [];
  const payload = event?.sanitizedPayload;
  const quote = order.quoteSnapshot;
  const units = await tx
    .select()
    .from(provisioningUnits)
    .where(
      and(
        eq(provisioningUnits.originOrderId, order.id),
        eq(provisioningUnits.originWorkspaceId, order.workspaceId),
      ),
    );
  if (units.length !== 1)
    throw new Error(
      "Supplier evidence does not match the immutable order quote",
    );
  const [reservationEvidence] = event?.evidenceRef
    ? await tx
        .select({ id: provisioningReservations.id })
        .from(provisioningReservations)
        .where(
          and(
            eq(provisioningReservations.orderId, order.id),
            eq(provisioningReservations.workspaceId, order.workspaceId),
            eq(provisioningReservations.unitId, units[0].id),
            eq(provisioningReservations.releaseEvidenceRef, event.evidenceRef),
          ),
        )
    : [];
  const [unit] = await tx
    .select()
    .from(provisioningUnits)
    .where(
      and(
        eq(provisioningUnits.id, units[0].id),
        eq(provisioningUnits.originOrderId, order.id),
        eq(provisioningUnits.originWorkspaceId, order.workspaceId),
      ),
    )
    .for("update")
    .limit(1);
  const sourceVersion = event?.sourceVersion;
  const sourceVersionNumber =
    sourceVersion && /^\d+$/.test(sourceVersion) ? BigInt(sourceVersion) : null;
  const superseded = appliedEvents.some((event) => {
    if (!event.sourceVersion || !/^\d+$/.test(event.sourceVersion)) return true;
    return BigInt(event.sourceVersion) > (sourceVersionNumber ?? BigInt(-1));
  });
  if (
    !billingPayment ||
    billingPayment.operation_id.toLowerCase() !== paymentOperationId ||
    billingPayment.workspace_id.toLowerCase() !== workspaceId ||
    billingPayment.order_id.toLowerCase() !== orderId ||
    billingPayment.initiator_user_id.toLowerCase() !== initiatorUserId ||
    billingPayment.amount_minor !== String(order.quotePriceMinor) ||
    billingPayment.currency !== order.currency ||
    billingPayment.state !== "authorized" ||
    billingPayment.authorized_minor !== billingPayment.amount_minor ||
    !Number.isSafeInteger(billingPayment.evidence_version) ||
    billingPayment.evidence_version < 1 ||
    !billingPayment.authorization_expires_at ||
    new Date(billingPayment.authorization_expires_at).getTime() <= Date.now() ||
    !order.billingAuthorizationRef ||
    (billingPayment.provider !== null &&
      billingPayment.provider !== "stripe") ||
    billingPayment.provider_payment_id !== order.billingAuthorizationRef ||
    order.fulfillment !== "fulfilled" ||
    order.recovery !== "clear" ||
    order.payment !== "pending" ||
    !event ||
    !payload ||
    payload.status !== "delivered" ||
    !event.evidenceRef ||
    event.authenticationMetadata.authentication !== "supplier_api_bearer" ||
    event.authenticationMetadata.transport !== "https" ||
    sourceVersionNumber === null ||
    superseded ||
    !unit ||
    unit.state !== "delivered" ||
    unit.externalUnitId !== payload.unitId ||
    unit.platform !== payload.platform ||
    !quote ||
    typeof quote !== "object" ||
    unit.supplierId !== (quote as { supplierId?: unknown }).supplierId ||
    (unit.sourceEvidenceRef !== event.evidenceRef && !reservationEvidence) ||
    unit.platform !== (quote as { platform?: unknown }).platform
  )
    throw new Error(
      "Supplier evidence does not match the immutable order quote",
    );
  return {
    verified: true as const,
    operationId: input.operationId,
    workspaceId: input.workspaceId,
    orderId: input.orderId,
    supplierEvidenceId: input.supplierEvidenceId,
    revision: Math.max(1, order.version),
    deliveredAt: event.receivedAt.toISOString(),
  };
}

export const verifyProvisioningDeliveryOnAppTx = verifyProvisioningDelivery;

export function authorizePurchasePaymentContext(
  context: ServiceContext,
  operationId: string,
  workspaceId: string,
): void {
  if (
    !isIssuedPurchaseServiceContext(context) ||
    context.principal !== "provisioning" ||
    context.capability !== "purchase-payment" ||
    context.operationId !== operationId ||
    context.workspaceId !== workspaceId
  )
    throw new Error("Invalid Provisioning purchase capability scope");
}
