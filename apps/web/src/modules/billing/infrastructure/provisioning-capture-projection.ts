import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import {
  type CaptureProjectionClaim,
  verifyCaptureLookupClaimOnAppTx,
} from "@/modules/provisioning/infrastructure/capture-lookup-proof";

export type PersistedCaptureProjection =
  | {
      state: "unresolved";
      claimValid: boolean;
      orderVersion?: number;
      orderRecovery?: string;
    }
  | {
      state: "captured";
      paymentEvidenceId: string;
      paymentVersion: number;
      operationId: string;
      captureRequestId: string;
      paidMinor: string;
      refundedMinor: string;
      refundPending: boolean;
      supplierEvidenceProcessingStatus: string;
      preserveHold: boolean;
      confirmationPendingRequiresAttribution: boolean;
      orderVersion: number;
      orderPayment: string;
      orderRecovery: string;
      orderFulfillment: string;
      orderCancelRequestedAt: string | null;
    };

type Row = Record<string, unknown>;

function resultRows<T extends Row>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (result && typeof result === "object" && "rows" in result) {
    const rows = (result as { rows?: unknown }).rows;
    return Array.isArray(rows) ? (rows as T[]) : [];
  }
  return [];
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  );
}

function proofHash(input: {
  operationId: string;
  workspaceId: string;
  orderId: string;
  supplierEvidenceId: string;
  revision: number;
  deliveredAt: string;
}) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.operationId,
        input.workspaceId,
        input.orderId,
        input.supplierEvidenceId,
        input.revision,
        input.deliveredAt,
      ]),
    )
    .digest("hex");
}

function eventDigest(payload: Record<string, unknown>): string {
  const persistedShape = {
    operationId: payload.operationId,
    status: payload.status,
    externalReference: payload.externalReference ?? null,
    evidenceRef: payload.evidenceRef ?? null,
    sourceVersion: payload.sourceVersion ?? null,
    unitId: payload.unitId ?? null,
    platform: payload.platform ?? null,
  };
  return createHash("sha256")
    .update(JSON.stringify(persistedShape))
    .digest("hex");
}

function payloadMatches(
  payload: unknown,
  fields: Record<string, string | number>,
): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return false;
  const record = payload as Record<string, unknown>;
  return Object.entries(fields).every(([key, value]) => record[key] === value);
}

function optionalPayloadMatches(
  payload: unknown,
  fields: Record<string, string>,
): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    return false;
  const record = payload as Record<string, unknown>;
  return Object.entries(fields).every(
    ([key, value]) => record[key] === undefined || record[key] === value,
  );
}

/**
 * Reads only exact, already-persisted Billing capture evidence on the caller's
 * transaction. The Provisioning capability authorizes this narrow projection
 * read; it does not expose account data or create financial evidence.
 */
export async function readProvisioningCaptureResultOnAppTx(
  tx: AppTx,
  capability: ServiceCapability,
  claim: CaptureProjectionClaim,
): Promise<PersistedCaptureProjection> {
  assertServiceCapability(capability, "provisioning.jobs.run");
  let claimValid = false;
  let verifiedOrderVersion: number | undefined;
  let verifiedOrderRecovery: string | undefined;
  const unresolved = (): PersistedCaptureProjection => ({
    state: "unresolved",
    claimValid,
    ...(verifiedOrderVersion === undefined
      ? {}
      : { orderVersion: verifiedOrderVersion }),
    ...(verifiedOrderRecovery === undefined
      ? {}
      : { orderRecovery: verifiedOrderRecovery }),
  });

  if (
    !claim ||
    typeof claim !== "object" ||
    !isUuid(claim.outboxId) ||
    !isUuid(claim.operationId) ||
    !isUuid(claim.workspaceId) ||
    !isUuid(claim.orderId) ||
    !isUuid(claim.eventId) ||
    typeof claim.originalInitiatorId !== "string" ||
    !claim.originalInitiatorId ||
    typeof claim.leaseOwner !== "string" ||
    !claim.leaseOwner ||
    claim.leaseOwner.length > 128 ||
    !Number.isSafeInteger(claim.fenceVersion) ||
    claim.fenceVersion < 1
  )
    return unresolved();

  const preliminaryRows = resultRows<Row>(
    await tx.execute(sql`
			select operation_id,workspace_id,order_id,initiator_user_id
			from billing_purchase_payments where order_id=${claim.orderId}`),
  );
  const preliminary = preliminaryRows[0];
  const checkoutRows = resultRows<Row>(
    await tx.execute(sql`
			select operation_id,workspace_id,order_id,kind,provider_namespace
			from provisioning_operations
			where workspace_id=${claim.workspaceId} and order_id=${claim.orderId}
				and kind='checkout' and provider_namespace='purchase-payment'`),
  );
  const workspace = resultRows<Row>(
    await tx.execute(sql`
			select id from identity_workspaces where id=${claim.workspaceId}
			for key share`),
  )[0];
  if (!workspace) return unresolved();

  const verifyClaim = async () => {
    const verified = await verifyCaptureLookupClaimOnAppTx(
      tx,
      capability,
      claim,
    );
    claimValid = Boolean(verified);
    if (verified) {
      verifiedOrderVersion = verified.orderVersion;
      verifiedOrderRecovery = verified.orderRecovery;
    }
    return verified;
  };
  if (
    preliminaryRows.length !== 1 ||
    !preliminary ||
    preliminary.workspace_id !== claim.workspaceId ||
    preliminary.initiator_user_id !== claim.originalInitiatorId ||
    checkoutRows.length !== 1 ||
    checkoutRows[0]?.operation_id !== preliminary.operation_id
  ) {
    await verifyClaim();
    return unresolved();
  }

  const payment = resultRows<Row>(
    await tx.execute(sql`
			select id,operation_id,workspace_id,order_id,initiator_user_id,
				amount_minor::text as amount_minor,currency,state,paid_minor::text as paid_minor,
				refunded_minor::text as refunded_minor,pending_refund_minor::text as pending_refund_minor,
				evidence_version,provider,provider_payment_id,checkout_session_id
			from billing_purchase_payments where operation_id=${String(preliminary.operation_id)}
			for update`),
  )[0];
  if (
    !payment ||
    payment.workspace_id !== claim.workspaceId ||
    payment.order_id !== claim.orderId ||
    payment.initiator_user_id !== claim.originalInitiatorId
  ) {
    await verifyClaim();
    return unresolved();
  }

  const effect = resultRows<Row>(
    await tx.execute(sql`
			select request_id,kind,amount_minor::text as amount_minor,state,initiator_user_id,
				expected_version,supplier_evidence_id,supplier_evidence_revision,supplier_evidence_hash
			from billing_purchase_effects
			where operation_id=${String(payment.operation_id)} and request_id=${claim.operationId}
			for update`),
  )[0];
  const captureRequestId = claim.operationId;
  const effectKey = `purchase:${String(payment.operation_id)}:capture:${captureRequestId}`;
  const captureOutbox = resultRows<Row>(
    await tx.execute(sql`
			select id,kind,effect_key,payload,state from billing_provider_outbox
			where effect_key=${effectKey} for update`),
  )[0];
  if (!effect || !captureOutbox) {
    await verifyClaim();
    return unresolved();
  }

  const verifiedClaim = await verifyClaim();
  if (!verifiedClaim) return unresolved();
  claimValid = true;

  const checkoutRowsAfter = resultRows<Row>(
    await tx.execute(sql`
			select operation_id,workspace_id,order_id,kind,provider_namespace
			from provisioning_operations
			where workspace_id=${claim.workspaceId} and order_id=${claim.orderId}
				and kind='checkout' and provider_namespace='purchase-payment'`),
  );
  if (
    checkoutRowsAfter.length !== 1 ||
    checkoutRowsAfter[0]?.operation_id !== payment.operation_id
  )
    return unresolved();

  const event = resultRows<Row>(
    await tx.execute(sql`
			select id,provider_namespace,event_id,payload_digest,received_at,sanitized_payload,
				evidence_ref,authentication_metadata,operation_id,source_version,processing_status
			from provisioning_events where id=${verifiedClaim.supplierEvidenceId}`),
  )[0];
  if (!event) return unresolved();
  const supplierOperation = resultRows<Row>(
    await tx.execute(sql`
			select operation_id,workspace_id,order_id,kind,provider_namespace,request_hash,dispatch_status
			from provisioning_operations
			where operation_id=${String(event.operation_id)} and workspace_id=${claim.workspaceId}
				and order_id=${claim.orderId} and kind='submit' and provider_namespace='supplier'`),
  )[0];
  if (!supplierOperation) return unresolved();

  const proofPayload = event.sanitized_payload as Record<
    string,
    unknown
  > | null;
  const auth = event.authentication_metadata as Record<string, unknown> | null;
  const evidenceRevision = effect.supplier_evidence_revision;
  const expectedVersion = effect.expected_version;
  const storedHash = effect.supplier_evidence_hash;
  const quote = verifiedClaim.quoteSnapshot;
  const sourceVersion = event.source_version;
  const eventTime =
    event.received_at instanceof Date
      ? event.received_at
      : new Date(String(event.received_at));
  if (!proofPayload || !auth || !Number.isFinite(eventTime.getTime()))
    return unresolved();
  const persistedEventPayload: Record<string, unknown> = {
    operationId: proofPayload.operationId,
    status: proofPayload.status,
    externalReference: proofPayload.externalReference ?? null,
    evidenceRef: proofPayload.evidenceRef ?? null,
    sourceVersion: proofPayload.sourceVersion ?? null,
    unitId: proofPayload.unitId ?? null,
    platform: proofPayload.platform ?? null,
  };
  if (
    effect.kind !== "capture" ||
    effect.state !== "confirmed" ||
    effect.initiator_user_id !== claim.originalInitiatorId ||
    effect.amount_minor !== String(payment.amount_minor) ||
    effect.request_id !== captureRequestId ||
    effect.supplier_evidence_id !== verifiedClaim.supplierEvidenceId ||
    !Number.isSafeInteger(expectedVersion) ||
    Number(expectedVersion) < 1 ||
    !Number.isSafeInteger(evidenceRevision) ||
    Number(evidenceRevision) < 1 ||
    typeof storedHash !== "string" ||
    !/^[0-9a-f]{64}$/i.test(storedHash) ||
    captureOutbox.kind !== "purchase_capture" ||
    captureOutbox.state !== "completed" ||
    captureOutbox.effect_key !== effectKey ||
    !payloadMatches(captureOutbox.payload, {
      operationId: String(payment.operation_id),
      requestId: captureRequestId,
      amountMinor: String(payment.amount_minor),
      expectedVersion: Number(expectedVersion),
      supplierEvidenceId: String(verifiedClaim.supplierEvidenceId),
      supplierEvidenceRevision: Number(evidenceRevision),
      supplierEvidenceHash: storedHash,
    }) ||
    !optionalPayloadMatches(captureOutbox.payload, {
      workspaceId: String(payment.workspace_id),
      orderId: String(payment.order_id),
      initiatorUserId: String(payment.initiator_user_id),
      currency: String(payment.currency),
      provider: "stripe",
      providerPaymentId: String(payment.provider_payment_id),
    }) ||
    payment.provider !== "stripe" ||
    typeof payment.provider_payment_id !== "string" ||
    payment.checkout_session_id !== payment.provider_payment_id ||
    payment.amount_minor !== String(verifiedClaim.quotePriceMinor) ||
    payment.currency !== verifiedClaim.currency ||
    payment.provider_payment_id !== verifiedClaim.billingAuthorizationRef ||
    verifiedClaim.supplierEvidenceId !== event.id ||
    verifiedClaim.supplierEvidenceRef !== event.evidence_ref ||
    event.provider_namespace !== "supplier" ||
    event.operation_id !== supplierOperation.operation_id ||
    proofPayload.operationId !== supplierOperation.operation_id ||
    typeof sourceVersion !== "string" ||
    !/^\d+$/.test(sourceVersion) ||
    BigInt(sourceVersion) < BigInt(1) ||
    proofPayload.sourceVersion !== sourceVersion ||
    auth?.transport !== "https" ||
    auth?.authentication !== "supplier_api_bearer" ||
    proofPayload?.status !== "delivered" ||
    proofPayload?.evidenceRef !== verifiedClaim.supplierEvidenceRef ||
    proofPayload.platform !== quote.platform ||
    typeof proofPayload.unitId !== "string" ||
    event.event_id !==
      `${supplierOperation.operation_id}:${sourceVersion}`.slice(0, 256) ||
    event.payload_digest !== eventDigest(persistedEventPayload) ||
    storedHash !==
      proofHash({
        operationId: String(payment.operation_id),
        workspaceId: String(payment.workspace_id),
        orderId: String(payment.order_id),
        supplierEvidenceId: String(verifiedClaim.supplierEvidenceId),
        revision: Number(evidenceRevision),
        deliveredAt: eventTime.toISOString(),
      })
  )
    return unresolved();

  const quoteSupplier = quote.supplierId;
  const quotePlatform = quote.platform;
  if (
    typeof quoteSupplier !== "string" ||
    !quoteSupplier ||
    !["tiktok", "instagram"].includes(String(quotePlatform)) ||
    typeof quote.priceMinor !== "number" ||
    !Number.isSafeInteger(quote.priceMinor) ||
    Number(quote.priceMinor) !== verifiedClaim.quotePriceMinor ||
    typeof quote.currency !== "string" ||
    quote.currency !== verifiedClaim.currency
  )
    return unresolved();
  const amount = BigInt(String(payment.amount_minor));
  const paid = BigInt(String(payment.paid_minor));
  const refunded = BigInt(String(payment.refunded_minor));
  const pendingRefund = BigInt(String(payment.pending_refund_minor));
  let preserveHold =
    event.processing_status !== "processed" ||
    verifiedClaim.orderRecovery === "reconciliation_required" ||
    verifiedClaim.orderFulfillment !== "fulfilled" ||
    verifiedClaim.orderCancelRequestedAt !== null ||
    !(["pending", "confirmed"] as string[]).includes(
      verifiedClaim.orderPayment,
    ) ||
    refunded > BigInt(0) ||
    pendingRefund > BigInt(0);
  const unitCandidates = resultRows<Row>(
    await tx.execute(sql`
			select id,supplier_id,external_unit_id,platform,state,source_evidence_ref,
				origin_workspace_id,origin_order_id
			from provisioning_units where origin_workspace_id=${claim.workspaceId}
				and origin_order_id=${claim.orderId} order by id limit 2`),
  );
  if (unitCandidates.length > 1) return unresolved();
  const unitCandidate = unitCandidates[0];
  if (!unitCandidate) {
    // A historical capture without its origin unit cannot be cleared safely.
    // Preserve the financial fact while requiring reconciliation for the
    // missing Provisioning history.
    preserveHold = true;
  } else {
    const reservation = resultRows<Row>(
      await tx.execute(sql`
				select id from provisioning_reservations
				where order_id=${claim.orderId} and unit_id=${String(unitCandidate.id)}
					and release_evidence_ref=${verifiedClaim.supplierEvidenceRef}
				limit 1`),
    )[0];
    const [lockedUnit] = resultRows<Row>(
      await tx.execute(sql`
				select id,supplier_id,external_unit_id,platform,state,source_evidence_ref,
					origin_workspace_id,origin_order_id
				from provisioning_units where id=${String(unitCandidate.id)}
					and origin_workspace_id=${claim.workspaceId} and origin_order_id=${claim.orderId}
				for update`),
    );
    if (
      !lockedUnit ||
      lockedUnit.supplier_id !== quoteSupplier ||
      lockedUnit.external_unit_id !== proofPayload.unitId ||
      lockedUnit.platform !== quotePlatform ||
      (lockedUnit.source_evidence_ref !== verifiedClaim.supplierEvidenceRef &&
        !reservation)
    )
      return unresolved();
    if (lockedUnit.state !== "delivered") preserveHold = true;
  }

  if (
    paid !== amount ||
    refunded < BigInt(0) ||
    refunded > paid ||
    pendingRefund < BigInt(0) ||
    pendingRefund > paid - refunded
  )
    return unresolved();
  const expectedPaymentState =
    refunded === paid
      ? "refunded"
      : refunded > BigInt(0)
        ? "partially_refunded"
        : "paid";
  if (
    payment.state !== expectedPaymentState ||
    !Number.isSafeInteger(payment.evidence_version) ||
    Number(payment.evidence_version) < 1
  )
    return unresolved();

  assertServiceCapability(capability, "provisioning.jobs.run");
  return {
    state: "captured",
    paymentEvidenceId: String(payment.id),
    paymentVersion: Number(payment.evidence_version),
    operationId: String(payment.operation_id),
    captureRequestId,
    paidMinor: paid.toString(),
    refundedMinor: refunded.toString(),
    refundPending: pendingRefund > BigInt(0),
    supplierEvidenceProcessingStatus: String(event.processing_status),
    preserveHold,
    confirmationPendingRequiresAttribution:
      verifiedClaim.orderRecovery === "confirmation_pending",
    orderVersion: verifiedClaim.orderVersion,
    orderPayment: verifiedClaim.orderPayment,
    orderRecovery: verifiedClaim.orderRecovery,
    orderFulfillment: verifiedClaim.orderFulfillment,
    orderCancelRequestedAt:
      verifiedClaim.orderCancelRequestedAt?.toISOString() ?? null,
  };
}
