import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type { ServiceContext } from "../domain/contracts";
import { BillingError } from "../domain/contracts";
import { isIssuedPurchaseServiceContext } from "../infrastructure/purchase-service-context";

export type PurchaseBinding = {
  operationId: string;
  workspaceId: string;
  orderId: string;
  amountMinor: string;
  currency: string;
};
export type PurchaseEvidence = PurchaseBinding & {
  initiatorUserId: string;
  evidenceId: string;
  version: number;
  state:
    | "pending"
    | "authorized"
    | "paid"
    | "canceled"
    | "partially_refunded"
    | "refunded"
    | "unknown";
  paidMinor: string;
  authorizedMinor: string;
  authorizationExpiresAt: string | null;
  refundedMinor: string;
  provider: string;
  providerPaymentId: string | null;
  observedAt: string;
};
export type PurchaseEffect = {
  operationId: string;
  expectedVersion: number;
  requestId: string;
};

export interface PurchasePaymentTx {
  /** The exact caller-owned transaction used for Billing writes and trusted proof/audit. */
  appTx?: AppTx;
  find(operationId: string): Promise<PurchaseEvidence | null>;
  insert(
    binding: PurchaseBinding,
    initiatorUserId: string,
  ): Promise<PurchaseEvidence>;
  save(evidence: PurchaseEvidence): Promise<void>;
  saveCheckout(
    operationId: string,
    checkoutUrl: string,
    checkoutSessionId: string,
  ): Promise<void>;
  checkoutUrl(): Promise<string | null>;
  reserveEffect(input: {
    operationId: string;
    kind: "cancel" | "refund" | "capture";
    requestId: string;
    amountMinor: string;
    initiatorUserId: string;
    supplierEvidenceId?: string;
    supplierEvidenceRevision?: number;
    supplierEvidenceHash?: string;
    expectedVersion?: number;
  }): Promise<"created" | "replay" | "conflict">;
  effect(
    operationId: string,
    requestId: string,
  ): Promise<{
    kind: string;
    amountMinor: string;
    state: string;
    initiatorUserId: string;
    expectedVersion: number | null;
    supplierEvidenceId: string | null;
    supplierEvidenceRevision: number | null;
    supplierEvidenceHash: string | null;
    createdAt: string;
  } | null>;
  setEffectState(
    operationId: string,
    requestId: string,
    state: string,
    providerEffectId?: string | null,
  ): Promise<void>;
  reserveRefund(operationId: string, amountMinor: string): Promise<boolean>;
  reconcileRefundReceipts?(
    operationId: string,
    receipts: Array<{ id: string; amountMinor: string }>,
  ): Promise<void>;
}
export interface PurchasePaymentRepository {
  transaction<T>(
    operationId: string,
    work: (tx: PurchasePaymentTx) => Promise<T>,
  ): Promise<T>;
  /** Optional narrow port: older repository fakes fail closed as retryable work. */
  reconcileAdmittedPurchaseCapture?(input: {
    capability: ServiceCapability;
    outboxId: string;
    leaseToken: string;
    observe(
      binding: PurchaseBinding,
      evidence: PurchaseEvidence,
    ): Promise<{
      evidence?: PurchaseEvidence;
      fullCapture?: FullCaptureEvidence;
      refundReceipts?: Array<{ id: string; amountMinor: string }>;
    }>;
  }): Promise<CaptureReconciliationResult>;
}
export type CaptureReconciliationResult =
  | { disposition: "lease_lost" }
  | { disposition: "retry"; observedEvidence?: PurchaseEvidence }
  | { disposition: "committed_completed"; evidence: PurchaseEvidence };
export type FullCaptureEvidence = {
  provider: "stripe";
  checkoutSessionId: string;
  paymentIntentId: string;
  chargeId: string;
  intentStatus: "succeeded";
  amountMinor: string;
  amountReceivedMinor: string;
  chargeAmountMinor: string;
  refundedMinor: string;
  currency: string;
};
export interface PurchasePaymentProvider {
  createCheckout(
    binding: PurchaseBinding,
  ): Promise<{ url: string; paymentId: string | null }>;
  retrieve(
    binding: PurchaseBinding,
    evidence: PurchaseEvidence,
  ): Promise<ProviderPurchaseState>;
  cancel(
    binding: PurchaseBinding,
    evidence: PurchaseEvidence,
    requestId: string,
  ): Promise<void>;
  refund(
    binding: PurchaseBinding,
    evidence: PurchaseEvidence,
    amountMinor: string,
    requestId: string,
  ): Promise<string>;
  capture(
    binding: PurchaseBinding,
    evidence: PurchaseEvidence,
    requestId: string,
  ): Promise<void>;
}
export type ProviderPurchaseState = {
  provider: string;
  providerPaymentId: string | null;
  currency: string;
  amountMinor: string;
  paidMinor: string;
  authorizedMinor: string;
  authorizationExpiresAt: string | null;
  authorizationValid: boolean;
  refundedMinor: string;
  canceled: boolean;
  settled: boolean;
  refundReceipts?: Array<{ id: string; amountMinor: string }>;
  /** Present only when Stripe's linked Session/PaymentIntent proves exact full capture. */
  fullCapture?: FullCaptureEvidence;
};
export interface PurchasePaymentDependencies {
  repository: PurchasePaymentRepository;
  provider: PurchasePaymentProvider | null;
  authorize(
    context: ServiceContext,
    operationId: string,
    workspaceId: string,
  ): Promise<void>;
  purchaseOrderAuthority?: PurchaseOrderAuthority;
  supplierEvidence?: {
    verifyDeliveredOrder(
      tx: AppTx,
      input: {
        operationId: string;
        workspaceId: string;
        orderId: string;
        initiatorUserId: string;
        supplierEvidenceId: string;
      },
    ): Promise<{
      verified: true;
      operationId: string;
      workspaceId: string;
      orderId: string;
      supplierEvidenceId: string;
      revision: number;
      deliveredAt: string;
    }>;
  };
  now?: () => Date;
}

export type PurchaseOrderAuthority = {
  verifyPersistedOrder(
    tx: AppTx,
    input: PurchaseBinding & { initiatorUserId: string },
  ): Promise<PurchaseBinding & { verified: true }>;
};

/*
 * This operation is intentionally separate from `createPurchaseCheckout`: Provisioning uses it
 * from its already-open owner/order transaction to atomically persist the immutable cash intent
 * and Billing outbox. It never opens a transaction and never calls a payment provider.
 */
export async function reservePurchaseIntentOnAppTx(input: {
  tx: AppTx;
  identity: {
    resolveAuthorizedContext(
      tx: AppTx,
      identity: { workspaceId: string; actorId: string },
    ): Promise<{
      actorId: string;
      workspaceId: string;
      role: "owner" | "member";
    }>;
  };
  actor: { userId: string };
  workspaceId: string;
  binding: PurchaseBinding;
  orderAuthority: PurchaseOrderAuthority;
}) {
  validateBinding(input.binding);
  const context = await input.identity.resolveAuthorizedContext(input.tx, {
    workspaceId: input.workspaceId,
    actorId: input.actor.userId,
  });
  if (
    context.workspaceId !== input.binding.workspaceId ||
    context.actorId !== input.actor.userId ||
    context.role !== "owner"
  )
    throw new BillingError(
      "FORBIDDEN",
      "A current workspace owner is required to reserve a purchase payment",
    );

  const approved = await input.orderAuthority.verifyPersistedOrder(input.tx, {
    ...input.binding,
    initiatorUserId: context.actorId,
  });
  if (
    approved.verified !== true ||
    approved.operationId !== input.binding.operationId ||
    approved.workspaceId !== context.workspaceId ||
    approved.orderId !== input.binding.orderId ||
    approved.amountMinor !== input.binding.amountMinor ||
    approved.currency !== input.binding.currency
  )
    throw new BillingError(
      "FORBIDDEN",
      "Purchase binding does not match the persisted Provisioning order",
    );

  type IntentRow = {
    id: string;
    operation_id: string;
    workspace_id: string;
    initiator_user_id: string;
    order_id: string;
    amount_minor: string;
    currency: string;
    state: PurchaseEvidence["state"];
    paid_minor: string;
    authorized_minor: string;
    authorization_expires_at: Date | string | null;
    refunded_minor: string;
    evidence_version: number;
    provider: string | null;
    provider_payment_id: string | null;
    updated_at: Date | string;
  };
  const toEvidence = (row: IntentRow, replay: boolean) => ({
    operationId: row.operation_id,
    workspaceId: row.workspace_id,
    orderId: row.order_id,
    amountMinor: row.amount_minor,
    currency: row.currency,
    initiatorUserId: row.initiator_user_id,
    evidenceId: row.id,
    version: row.evidence_version,
    state: row.state,
    paidMinor: row.paid_minor,
    authorizedMinor: row.authorized_minor,
    authorizationExpiresAt: row.authorization_expires_at
      ? new Date(row.authorization_expires_at).toISOString()
      : null,
    refundedMinor: row.refunded_minor,
    provider: row.provider ?? "stripe",
    providerPaymentId: row.provider_payment_id,
    observedAt: new Date(row.updated_at).toISOString(),
    replay,
  });
  const priorRows = await input.tx.execute(sql`
    select id,operation_id,workspace_id,initiator_user_id,order_id,amount_minor::text,
      currency,state,paid_minor::text,authorized_minor::text,authorization_expires_at,
      refunded_minor::text,evidence_version,provider,provider_payment_id,updated_at
    from billing_purchase_payments
    where operation_id=${input.binding.operationId} or order_id=${input.binding.orderId}
    order by operation_id for update
  `);
  const prior = (
    Array.isArray(priorRows)
      ? priorRows
      : ((priorRows as { rows?: unknown[] }).rows ?? [])
  )[0] as IntentRow | undefined;
  if (prior) {
    if (
      prior.operation_id !== input.binding.operationId ||
      prior.workspace_id !== context.workspaceId ||
      prior.initiator_user_id !== context.actorId ||
      prior.order_id !== input.binding.orderId ||
      prior.amount_minor !== input.binding.amountMinor ||
      prior.currency !== input.binding.currency
    )
      throw new BillingError(
        "IDEMPOTENCY_CONFLICT",
        "Purchase operation or order is already bound to different immutable terms",
      );
    return toEvidence(prior, true);
  }

  const insertedRows = await input.tx.execute(sql`
    insert into billing_purchase_payments
      (operation_id,workspace_id,initiator_user_id,order_id,amount_minor,currency,state,checkout_intent_key)
    values(${input.binding.operationId},${context.workspaceId},${context.actorId},
      ${input.binding.orderId},${input.binding.amountMinor},${input.binding.currency},
      'pending',${`purchase:${input.binding.operationId}`})
    on conflict do nothing returning id,operation_id
  `);
  const inserted = (
    Array.isArray(insertedRows)
      ? insertedRows
      : ((insertedRows as { rows?: unknown[] }).rows ?? [])
  )[0] as { id: string; operation_id: string } | undefined;
  if (!inserted) {
    const racedRows = await input.tx.execute(sql`
      select id,operation_id,workspace_id,initiator_user_id,order_id,amount_minor::text,
        currency,state,paid_minor::text,authorized_minor::text,authorization_expires_at,
        refunded_minor::text,evidence_version,provider,provider_payment_id,updated_at
      from billing_purchase_payments
      where operation_id=${input.binding.operationId} or order_id=${input.binding.orderId}
      order by operation_id for update
    `);
    const raced = (
      Array.isArray(racedRows)
        ? racedRows
        : ((racedRows as { rows?: unknown[] }).rows ?? [])
    )[0] as IntentRow | undefined;
    if (
      raced &&
      raced.operation_id === input.binding.operationId &&
      raced.workspace_id === context.workspaceId &&
      raced.initiator_user_id === context.actorId &&
      raced.order_id === input.binding.orderId &&
      raced.amount_minor === input.binding.amountMinor &&
      raced.currency === input.binding.currency
    )
      return toEvidence(raced, true);
    throw new BillingError(
      "IDEMPOTENCY_CONFLICT",
      "Purchase intent could not be reserved with the same immutable binding",
      true,
    );
  }
  await input.tx.execute(sql`
    insert into billing_provider_outbox(kind,effect_key,payload,state)
    values('purchase_checkout_create',${`purchase:${input.binding.operationId}`},
      ${JSON.stringify(input.binding)}::jsonb,'pending')
    on conflict(effect_key) do nothing
  `);
  return {
    ...input.binding,
    initiatorUserId: context.actorId,
    evidenceId: inserted.id,
    version: 1,
    state: "pending" as const,
    paidMinor: "0",
    authorizedMinor: "0",
    authorizationExpiresAt: null,
    refundedMinor: "0",
    provider: "stripe",
    providerPaymentId: null,
    observedAt: new Date().toISOString(),
    replay: false as const,
  };
}

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const amount = /^(0|[1-9]\d{0,11})$/;
function validateBinding(binding: PurchaseBinding) {
  if (
    !uuid.test(binding.operationId) ||
    !uuid.test(binding.workspaceId) ||
    !uuid.test(binding.orderId)
  )
    throw new BillingError(
      "INVALID_INPUT",
      "Purchase identifiers must be UUIDs",
    );
  if (
    !amount.test(binding.amountMinor) ||
    BigInt(binding.amountMinor) < BigInt(1)
  )
    throw new BillingError("INVALID_INPUT", "Purchase amount is invalid");
  if (!/^[A-Z]{3}$/.test(binding.currency))
    throw new BillingError("INVALID_INPUT", "Purchase currency is invalid");
}
function supplierProofHash(input: {
  operationId: string;
  workspaceId: string;
  orderId: string;
  supplierEvidenceId: string;
  revision: number;
  deliveredAt: string;
}): string {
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
function assertBindingMatches(
  evidence: PurchaseEvidence,
  binding: PurchaseBinding,
) {
  if (
    evidence.operationId !== binding.operationId ||
    evidence.workspaceId !== binding.workspaceId ||
    evidence.orderId !== binding.orderId ||
    evidence.amountMinor !== binding.amountMinor ||
    evidence.currency !== binding.currency
  )
    throw new BillingError(
      "IDEMPOTENCY_CONFLICT",
      "Operation is already bound to a different purchase",
    );
}
function asEvidence(
  binding: PurchaseBinding,
  initiatorUserId: string,
  provider: ProviderPurchaseState,
  version: number,
  observedAt: string,
  evidenceId: string,
): PurchaseEvidence {
  const paid = BigInt(provider.paidMinor);
  const refunded = BigInt(provider.refundedMinor);
  const reportedAuthorized = BigInt(provider.authorizedMinor);
  // `authorized_minor` is the amount currently capturable, not a history field. Once the
  // provider says the authorization is no longer valid/capturable, retain the expiry timestamp
  // as history but zero the live capacity projection.
  const authorized =
    provider.authorizationValid && !provider.canceled && !provider.settled
      ? reportedAuthorized
      : BigInt(0);
  const expected = BigInt(binding.amountMinor);
  // Paid requires full amount and exact currency. Inconsistent/partial evidence is never promoted to paid.
  const exact =
    provider.currency.toUpperCase() === binding.currency &&
    provider.amountMinor === binding.amountMinor;
  const anomaly =
    !exact ||
    paid > expected ||
    refunded > paid ||
    reportedAuthorized > expected ||
    (reportedAuthorized > BigInt(0) && !provider.authorizationValid);
  let state: PurchaseEvidence["state"];
  if (anomaly) state = "unknown";
  else if (
    provider.authorizationValid &&
    paid === BigInt(0) &&
    authorized === expected
  )
    state = "authorized";
  else if (paid === expected)
    state =
      refunded >= paid && paid > BigInt(0)
        ? "refunded"
        : refunded > BigInt(0)
          ? "partially_refunded"
          : "paid";
  else if (provider.canceled && paid === BigInt(0)) state = "canceled";
  else if (provider.settled && paid > BigInt(0)) state = "unknown";
  else state = "pending";
  return {
    ...binding,
    initiatorUserId,
    evidenceId,
    version,
    state,
    paidMinor: paid.toString(),
    authorizedMinor: authorized.toString(),
    authorizationExpiresAt: provider.authorizationExpiresAt,
    refundedMinor: refunded.toString(),
    provider: provider.provider,
    providerPaymentId: provider.providerPaymentId,
    observedAt,
  };
}

export function createPurchasePaymentActions(
  deps: PurchasePaymentDependencies,
) {
  const now = deps.now ?? (() => new Date());

  async function authorize(
    context: ServiceContext,
    operationId: string,
    workspaceId: string,
  ) {
    if (
      context?.principal !== "provisioning" ||
      context.capability !== "purchase-payment" ||
      !isIssuedPurchaseServiceContext(context) ||
      !uuid.test(context.initiatorUserId) ||
      context.operationId !== operationId ||
      context.workspaceId !== workspaceId
    )
      throw new BillingError(
        "FORBIDDEN",
        "Provisioning payment capability is required",
      );
    await deps.authorize(context, operationId, workspaceId);
  }

  async function createPurchaseCheckout(
    context: ServiceContext,
    binding: PurchaseBinding,
  ) {
    validateBinding(binding);
    await authorize(context, binding.operationId, binding.workspaceId);
    if (!deps.provider)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Purchase payment provider is not configured",
        true,
      );
    const intent = await deps.repository.transaction(
      binding.operationId,
      async (tx) => {
        const existing = await tx.find(binding.operationId);
        if (existing) {
          assertBindingMatches(existing, binding);
          if (existing.initiatorUserId !== context.initiatorUserId)
            throw new BillingError(
              "FORBIDDEN",
              "Purchase initiator does not match the immutable order origin",
            );
          return existing;
        }
        if (!tx.appTx || !deps.purchaseOrderAuthority)
          throw new BillingError(
            "CONFIGURATION_UNAVAILABLE",
            "Provisioning order authority is not configured",
            true,
          );
        const approved = await deps.purchaseOrderAuthority.verifyPersistedOrder(
          tx.appTx,
          { ...binding, initiatorUserId: context.initiatorUserId },
        );
        if (
          approved.verified !== true ||
          approved.operationId !== binding.operationId ||
          approved.workspaceId !== binding.workspaceId ||
          approved.orderId !== binding.orderId ||
          approved.amountMinor !== binding.amountMinor ||
          approved.currency !== binding.currency
        )
          throw new BillingError(
            "FORBIDDEN",
            "Purchase binding does not match the persisted Provisioning order",
          );
        return tx.insert(binding, context.initiatorUserId);
      },
    );
    if (
      intent.state === "paid" ||
      intent.state === "partially_refunded" ||
      intent.state === "refunded"
    )
      return { checkoutUrl: null, evidence: intent };
    if (intent.state === "unknown")
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Purchase checkout outcome requires provider metadata reconciliation",
        true,
      );
    if (
      !intent.providerPaymentId &&
      now().getTime() - new Date(intent.observedAt).getTime() >
        20 * 60 * 60 * 1000
    ) {
      const quarantined = {
        ...intent,
        state: "unknown" as const,
        version: intent.version + 1,
        observedAt: now().toISOString(),
      };
      await deps.repository.transaction(binding.operationId, (tx) =>
        tx.save(quarantined),
      );
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Ambiguous purchase checkout is too old for safe idempotent retry",
        true,
      );
    }
    const priorUrl = await deps.repository.transaction(
      binding.operationId,
      (tx) => tx.checkoutUrl(),
    );
    if (priorUrl)
      return { checkoutUrl: safeCheckoutUrl(priorUrl), evidence: intent };
    // The transaction inserted an immutable purchase intent and provider outbox item before any
    // network request. The provider key is stable across retries, so ambiguous responses recover.
    const remote = await deps.provider.createCheckout(binding);
    const checkoutUrl = safeCheckoutUrl(remote.url);
    const evidence = await deps.repository.transaction(
      binding.operationId,
      async (tx) => {
        const current = await tx.find(binding.operationId);
        if (!current)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Purchase intent disappeared",
            true,
          );
        if (current.state === "unknown" || current.version !== intent.version)
          return { ...current, state: "unknown" as const };
        const next = {
          ...current,
          provider: "stripe",
          providerPaymentId: remote.paymentId ?? current.providerPaymentId,
          observedAt: now().toISOString(),
          version: current.version + 1,
        };
        await tx.save(next);
        if (remote.paymentId)
          await tx.saveCheckout(
            binding.operationId,
            checkoutUrl,
            remote.paymentId,
          );
        return next;
      },
    );
    return { checkoutUrl, evidence };
  }

  async function lookupPurchasePayment(
    context: ServiceContext,
    operationId: string,
  ) {
    if (!uuid.test(operationId))
      throw new BillingError("INVALID_INPUT", "Operation id is invalid");
    // Verify the service capability before reading financial evidence. In particular, an
    // authorization failure must never fall through the provider-outage reconciliation path.
    await authorize(context, operationId, context.workspaceId);
    const evidence = await deps.repository.transaction(
      operationId,
      async (tx) => tx.find(operationId),
    );
    if (!evidence)
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Purchase payment is not available",
        true,
      );
    if (evidence.initiatorUserId !== context.initiatorUserId)
      throw new BillingError(
        "FORBIDDEN",
        "Purchase evidence is outside the authenticated initiator scope",
      );
    if (evidence.workspaceId !== context.workspaceId)
      throw new BillingError(
        "FORBIDDEN",
        "Purchase evidence belongs to another workspace",
      );
    if (!deps.provider)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Purchase payment provider is not configured",
        true,
      );
    let observed: ProviderPurchaseState;
    try {
      observed = await deps.provider.retrieve(evidence, evidence);
    } catch {
      // Only provider lookup failure is uncertain. Authorization and repository errors propagate.
      return deps.repository.transaction(operationId, async (tx) => {
        const current = await tx.find(operationId);
        if (
          !current ||
          ["paid", "partially_refunded", "refunded"].includes(current.state)
        )
          return current ?? { ...evidence, state: "unknown" as const };
        if (current.state === "unknown") return current;
        const next = {
          ...current,
          state: "unknown" as const,
          version: current.version + 1,
          observedAt: now().toISOString(),
        };
        await tx.save(next);
        return next;
      });
    }
    let next = asEvidence(
      evidence,
      evidence.initiatorUserId,
      observed,
      evidence.version + 1,
      now().toISOString(),
      evidence.evidenceId,
    );
    if (
      BigInt(next.paidMinor) < BigInt(evidence.paidMinor) ||
      BigInt(next.refundedMinor) < BigInt(evidence.refundedMinor)
    )
      next = evidence;
    await deps.repository.transaction(operationId, async (tx) => {
      if (tx.reconcileRefundReceipts && observed.refundReceipts)
        await tx.reconcileRefundReceipts(operationId, observed.refundReceipts);
    });
    return deps.repository.transaction(operationId, async (tx) => {
      const current = await tx.find(operationId);
      if (current && current.version < next.version) {
        await tx.save(next);
        return next;
      }
      return current ?? { ...evidence, state: "unknown" as const };
    });
  }

  async function reconcileAdmittedPurchaseCapture(
    capability: ServiceCapability,
    input: { outboxId: string; leaseToken: string },
  ): Promise<CaptureReconciliationResult> {
    assertServiceCapability(capability, "billing.jobs.run");
    if (!uuid.test(input.outboxId) || !uuid.test(input.leaseToken))
      throw new BillingError("INVALID_INPUT", "Capture lease is invalid");
    const repositoryPort = deps.repository.reconcileAdmittedPurchaseCapture;
    if (!repositoryPort) return { disposition: "retry" };
    const provider = deps.provider;
    if (!provider) return { disposition: "retry" };
    return repositoryPort.call(deps.repository, {
      capability,
      outboxId: input.outboxId,
      leaseToken: input.leaseToken,
      observe: async (binding, selected) => {
        const observed = await provider.retrieve(binding, selected);
        const normalized = asEvidence(
          binding,
          selected.initiatorUserId,
          observed,
          selected.version + 1,
          now().toISOString(),
          selected.evidenceId,
        );
        const proof = observed.fullCapture;
        if (
          proof?.provider !== "stripe" ||
          proof.checkoutSessionId !== selected.providerPaymentId ||
          !/^pi_[A-Za-z0-9]+$/.test(proof.paymentIntentId) ||
          !/^ch_[A-Za-z0-9]+$/.test(proof.chargeId) ||
          proof.intentStatus !== "succeeded" ||
          proof.amountMinor !== binding.amountMinor ||
          proof.amountReceivedMinor !== binding.amountMinor ||
          proof.chargeAmountMinor !== binding.amountMinor ||
          proof.refundedMinor !== observed.refundedMinor ||
          BigInt(proof.refundedMinor) > BigInt(binding.amountMinor) ||
          proof.currency !== binding.currency ||
          observed.provider !== "stripe" ||
          observed.providerPaymentId !== selected.providerPaymentId ||
          observed.currency !== binding.currency ||
          observed.amountMinor !== binding.amountMinor ||
          observed.paidMinor !== binding.amountMinor ||
          !["paid", "partially_refunded", "refunded"].includes(normalized.state)
        )
          return {
            evidence: normalized,
            refundReceipts: observed.refundReceipts,
          };
        return {
          evidence: normalized,
          fullCapture: proof,
          refundReceipts: observed.refundReceipts,
        };
      },
    });
  }

  async function cancelPurchasePayment(
    context: ServiceContext,
    input: PurchaseEffect,
  ) {
    await authorize(context, input.operationId, context.workspaceId);
    if (
      !uuid.test(input.operationId) ||
      !input.requestId ||
      input.requestId.length > 128 ||
      !Number.isInteger(input.expectedVersion)
    )
      throw new BillingError(
        "INVALID_INPUT",
        "Cancellation request is invalid",
      );
    if (!deps.provider)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Purchase payment provider is not configured",
        true,
      );
    const selected = await deps.repository.transaction(
      input.operationId,
      async (tx) => {
        const current = await tx.find(input.operationId);
        if (!current)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Purchase payment was not found",
          );
        if (current.workspaceId !== context.workspaceId)
          throw new BillingError(
            "FORBIDDEN",
            "Purchase payment is outside this workspace",
          );
        const prior = await tx.effect(input.operationId, input.requestId);
        if (prior) {
          if (
            prior.kind !== "cancel" ||
            prior.amountMinor !== "0" ||
            prior.initiatorUserId !== context.initiatorUserId ||
            prior.expectedVersion !== input.expectedVersion
          )
            throw new BillingError(
              "IDEMPOTENCY_CONFLICT",
              "Request id was already used for another effect",
            );
          return {
            evidence: current,
            replay: true,
            completed: prior.state === "confirmed",
          };
        }
        if (current.version !== input.expectedVersion)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Purchase evidence is stale",
          );
        if (
          current.state === "paid" ||
          current.state === "partially_refunded" ||
          current.state === "refunded"
        )
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Paid orders require a refund; cancellation cannot reverse payment",
          );
        const result = await tx.reserveEffect({
          operationId: input.operationId,
          kind: "cancel",
          requestId: input.requestId,
          amountMinor: "0",
          initiatorUserId: context.initiatorUserId,
          expectedVersion: input.expectedVersion,
        });
        if (result === "conflict")
          throw new BillingError(
            "IDEMPOTENCY_CONFLICT",
            "Request id was already used for another effect",
          );
        return {
          evidence: current,
          replay: result === "replay",
          completed: false,
        };
      },
    );
    if (selected.completed) return selected.evidence;
    const evidence = selected.evidence;
    try {
      await deps.provider.cancel(evidence, evidence, input.requestId);
      return await deps.repository.transaction(
        input.operationId,
        async (tx) => {
          await tx.setEffectState(
            input.operationId,
            input.requestId,
            "confirmed",
          );
          const current = await tx.find(input.operationId);
          if (!current)
            throw new BillingError(
              "RECONCILIATION_PENDING",
              "Purchase payment disappeared during cancellation",
              true,
            );
          if (current.state === "pending" || current.state === "authorized") {
            const next = {
              ...current,
              state: "canceled" as const,
              authorizedMinor: "0",
              authorizationExpiresAt: null,
              version: current.version + 1,
              observedAt: now().toISOString(),
            };
            await tx.save(next);
            return next;
          }
          return current;
        },
      );
    } catch {
      await deps.repository.transaction(input.operationId, (tx) =>
        tx.setEffectState(input.operationId, input.requestId, "unknown"),
      );
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Cancellation outcome is uncertain",
        true,
      );
    }
  }

  async function refundPurchasePayment(
    context: ServiceContext,
    input: PurchaseEffect & { refundMinor: string },
  ) {
    await authorize(context, input.operationId, context.workspaceId);
    if (
      !uuid.test(input.operationId) ||
      !input.requestId ||
      input.requestId.length > 128 ||
      !Number.isInteger(input.expectedVersion) ||
      !/^[1-9]\d{0,11}$/.test(input.refundMinor)
    )
      throw new BillingError("INVALID_INPUT", "Refund request is invalid");
    if (!deps.provider)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Purchase payment provider is not configured",
        true,
      );
    const selected = await deps.repository.transaction(
      input.operationId,
      async (tx) => {
        const current = await tx.find(input.operationId);
        if (!current)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Purchase payment was not found",
          );
        if (current.workspaceId !== context.workspaceId)
          throw new BillingError(
            "FORBIDDEN",
            "Purchase payment is outside this workspace",
          );
        const prior = await tx.effect(input.operationId, input.requestId);
        if (prior) {
          if (
            prior.kind !== "refund" ||
            prior.amountMinor !== input.refundMinor ||
            prior.initiatorUserId !== context.initiatorUserId ||
            prior.expectedVersion !== input.expectedVersion
          )
            throw new BillingError(
              "IDEMPOTENCY_CONFLICT",
              "Request id was already used for another effect",
            );
          return {
            evidence: current,
            replay: true,
            completed: prior.state === "confirmed",
            needsVerification: prior.state === "pending_verification",
            effectCreatedAt: prior.createdAt,
          };
        }
        if (current.version !== input.expectedVersion)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Purchase evidence is stale",
          );
        if (current.state !== "paid" && current.state !== "partially_refunded")
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Refund requires authoritative paid evidence",
          );
        const result = await tx.reserveEffect({
          operationId: input.operationId,
          kind: "refund",
          requestId: input.requestId,
          amountMinor: input.refundMinor,
          initiatorUserId: context.initiatorUserId,
          expectedVersion: input.expectedVersion,
        });
        if (result === "conflict")
          throw new BillingError(
            "IDEMPOTENCY_CONFLICT",
            "Request id was already used for another effect",
          );
        if (
          result === "created" &&
          !(await tx.reserveRefund(input.operationId, input.refundMinor))
        )
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Refund exceeds remaining paid capacity",
          );
        const effect = await tx.effect(input.operationId, input.requestId);
        if (!effect)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Refund effect was not persisted",
            true,
          );
        return {
          evidence: current,
          replay: result === "replay",
          completed: false,
          needsVerification: false,
          effectCreatedAt: effect.createdAt,
        };
      },
    );
    if (selected.completed) return selected.evidence;
    if (selected.needsVerification) {
      const reconciled = await lookupPurchasePayment(
        context,
        input.operationId,
      );
      const currentEffect = await deps.repository.transaction(
        input.operationId,
        (tx) => tx.effect(input.operationId, input.requestId),
      );
      if (currentEffect?.state === "confirmed") return reconciled;
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Refund confirmation is still being reconciled",
        true,
      );
    }
    const evidence = selected.evidence;
    try {
      if (
        !selected.effectCreatedAt ||
        now().getTime() - new Date(selected.effectCreatedAt).getTime() >
          20 * 60 * 60 * 1000
      )
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Aged refund effect requires provider reconciliation before retry",
          true,
        );
      const providerEffectId = await deps.provider.refund(
        evidence,
        evidence,
        input.refundMinor,
        input.requestId,
      );
      await deps.repository.transaction(input.operationId, async (tx) =>
        tx.setEffectState(
          input.operationId,
          input.requestId,
          "pending_verification",
          providerEffectId,
        ),
      );
      const reconciled = await lookupPurchasePayment(
        context,
        input.operationId,
      );
      const confirmed = await deps.repository.transaction(
        input.operationId,
        (tx) => tx.effect(input.operationId, input.requestId),
      );
      if (confirmed?.state !== "confirmed")
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Refund confirmation is still being reconciled",
          true,
        );
      return reconciled;
    } catch {
      await deps.repository.transaction(input.operationId, (tx) =>
        tx
          .effect(input.operationId, input.requestId)
          .then((effect) =>
            tx.setEffectState(
              input.operationId,
              input.requestId,
              effect?.state === "pending_verification"
                ? "pending_verification"
                : "unknown",
            ),
          ),
      );
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Refund outcome is uncertain; capacity remains reserved",
        true,
      );
    }
  }

  async function captureVerifiedPurchase(
    context: ServiceContext,
    input: PurchaseEffect & { supplierEvidenceId: string },
  ) {
    await authorize(context, input.operationId, context.workspaceId);
    if (
      !uuid.test(input.operationId) ||
      !input.requestId ||
      input.requestId.length > 128 ||
      !Number.isInteger(input.expectedVersion) ||
      !uuid.test(input.supplierEvidenceId)
    )
      throw new BillingError("INVALID_INPUT", "Capture request is invalid");
    if (!deps.provider || !deps.supplierEvidence)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Supplier delivery verification is not configured",
        true,
      );
    const supplierEvidence = deps.supplierEvidence;
    const selection = await deps.repository.transaction(
      input.operationId,
      async (tx) => {
        const evidence = await tx.find(input.operationId);
        if (!evidence)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Purchase is unavailable",
            true,
          );
        if (
          evidence.workspaceId !== context.workspaceId ||
          evidence.initiatorUserId !== context.initiatorUserId
        )
          throw new BillingError(
            "FORBIDDEN",
            "Purchase is outside its origin scope",
          );
        const prior = await tx.effect(input.operationId, input.requestId);
        if (prior) {
          if (
            prior.kind !== "capture" ||
            prior.amountMinor !== evidence.amountMinor ||
            prior.initiatorUserId !== context.initiatorUserId ||
            prior.expectedVersion !== input.expectedVersion ||
            prior.supplierEvidenceId !== input.supplierEvidenceId
          )
            throw new BillingError(
              "IDEMPOTENCY_CONFLICT",
              "Capture request id is already used",
            );
          if (
            evidence.state === "paid" &&
            evidence.paidMinor === evidence.amountMinor
          ) {
            await tx.setEffectState(
              input.operationId,
              input.requestId,
              "confirmed",
            );
            return { evidence, replay: true, completed: true };
          }
        }
        if (!prior && evidence.version !== input.expectedVersion)
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Purchase evidence is stale",
            true,
          );
        if (
          !prior &&
          (evidence.state !== "authorized" ||
            evidence.authorizedMinor !== evidence.amountMinor ||
            !evidence.authorizationExpiresAt ||
            new Date(evidence.authorizationExpiresAt).getTime() <=
              now().getTime())
        )
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "A current full authorization is required",
            true,
          );
        if (!tx.appTx)
          throw new BillingError(
            "CONFIGURATION_UNAVAILABLE",
            "Supplier proof requires the original application transaction",
            true,
          );
        const proof = await supplierEvidence.verifyDeliveredOrder(tx.appTx, {
          operationId: evidence.operationId,
          workspaceId: evidence.workspaceId,
          orderId: evidence.orderId,
          initiatorUserId: evidence.initiatorUserId,
          supplierEvidenceId: input.supplierEvidenceId,
        });
        if (
          proof.verified !== true ||
          proof.operationId !== evidence.operationId ||
          proof.workspaceId !== evidence.workspaceId ||
          proof.orderId !== evidence.orderId ||
          proof.supplierEvidenceId !== input.supplierEvidenceId ||
          !Number.isSafeInteger(proof.revision) ||
          proof.revision < 1 ||
          !Number.isFinite(Date.parse(proof.deliveredAt))
        )
          throw new BillingError(
            "FORBIDDEN",
            "Supplier delivery evidence does not match this order",
          );
        const proofHash = supplierProofHash({
          operationId: evidence.operationId,
          workspaceId: evidence.workspaceId,
          orderId: evidence.orderId,
          supplierEvidenceId: input.supplierEvidenceId,
          revision: proof.revision,
          deliveredAt: proof.deliveredAt,
        });
        if (prior) {
          if (
            prior.supplierEvidenceRevision !== proof.revision ||
            prior.supplierEvidenceHash !== proofHash
          )
            throw new BillingError(
              "IDEMPOTENCY_CONFLICT",
              "Supplier proof changed for the original capture request",
            );
          if (prior.state === "confirmed")
            throw new BillingError(
              "RECONCILIATION_PENDING",
              "Confirmed capture is missing its paid evidence",
              true,
            );
          return {
            evidence,
            replay: true,
            completed: prior.state === "confirmed",
          };
        }
        const result = await tx.reserveEffect({
          operationId: input.operationId,
          kind: "capture",
          requestId: input.requestId,
          amountMinor: evidence.amountMinor,
          initiatorUserId: context.initiatorUserId,
          supplierEvidenceId: input.supplierEvidenceId,
          supplierEvidenceRevision: proof.revision,
          supplierEvidenceHash: proofHash,
          expectedVersion: evidence.version,
        });
        if (result === "conflict")
          throw new BillingError(
            "IDEMPOTENCY_CONFLICT",
            "Purchase already has a capture effect",
          );
        return { evidence, replay: result === "replay", completed: false };
      },
    );
    if (selection.completed) return selection.evidence;
    const evidence = selection.evidence;
    try {
      let observed: ProviderPurchaseState;
      if (selection.replay) {
        // An earlier request may have reached Stripe even though the local commit did not.
        // Retrieve this exact immutable payment intent before any retry can issue another capture.
        observed = await deps.provider.retrieve(evidence, evidence);
        const recovered = asEvidence(
          evidence,
          evidence.initiatorUserId,
          observed,
          evidence.version + 1,
          now().toISOString(),
          evidence.evidenceId,
        );
        if (
          recovered.state !== "paid" ||
          recovered.paidMinor !== evidence.amountMinor
        ) {
          if (
            recovered.state !== "authorized" ||
            recovered.authorizedMinor !== evidence.amountMinor ||
            !recovered.authorizationExpiresAt ||
            Date.parse(recovered.authorizationExpiresAt) <= now().getTime()
          )
            throw new BillingError(
              "RECONCILIATION_PENDING",
              "Capture retry has no exact paid effect or current full authorization",
              true,
            );
          await deps.provider.capture(evidence, evidence, input.requestId);
          observed = await deps.provider.retrieve(evidence, evidence);
        }
      } else {
        try {
          await deps.provider.capture(evidence, evidence, input.requestId);
          observed = await deps.provider.retrieve(evidence, evidence);
        } catch (captureError) {
          try {
            observed = await deps.provider.retrieve(evidence, evidence);
          } catch {
            throw captureError;
          }
        }
      }
      const next = asEvidence(
        evidence,
        evidence.initiatorUserId,
        observed,
        evidence.version + 1,
        now().toISOString(),
        evidence.evidenceId,
      );
      if (next.state !== "paid" || next.paidMinor !== evidence.amountMinor)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Capture is not authoritatively settled",
          true,
        );
      return await deps.repository.transaction(
        input.operationId,
        async (tx) => {
          const current = await tx.find(input.operationId);
          if (
            !current ||
            current.operationId !== evidence.operationId ||
            current.workspaceId !== evidence.workspaceId ||
            current.orderId !== evidence.orderId ||
            current.amountMinor !== evidence.amountMinor ||
            current.currency !== evidence.currency ||
            current.initiatorUserId !== evidence.initiatorUserId ||
            current.version > evidence.version
          )
            throw new BillingError(
              "RECONCILIATION_PENDING",
              "Capture evidence binding changed during settlement",
              true,
            );
          const persisted = asEvidence(
            current,
            current.initiatorUserId,
            observed,
            current.version + 1,
            now().toISOString(),
            current.evidenceId,
          );
          if (
            persisted.state !== "paid" ||
            persisted.paidMinor !== current.amountMinor
          )
            throw new BillingError(
              "RECONCILIATION_PENDING",
              "Capture is not authoritatively settled",
              true,
            );
          await tx.setEffectState(
            input.operationId,
            input.requestId,
            "confirmed",
          );
          await tx.save(persisted);
          return persisted;
        },
      );
    } catch (error) {
      await deps.repository.transaction(input.operationId, (tx) =>
        tx.setEffectState(input.operationId, input.requestId, "unknown"),
      );
      if (error instanceof BillingError) throw error;
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Capture outcome requires provider reconciliation",
        true,
      );
    }
  }

  return {
    createPurchaseCheckout,
    reservePurchase: createPurchaseCheckout,
    lookupPurchasePayment,
    reconcileAdmittedPurchaseCapture,
    captureVerifiedPurchase,
    cancelPurchasePayment,
    refundPurchasePayment,
  };
}

// Tests/composition may supply a verifier explicitly. Production exports lazily load the real
// durable Stripe/Identity composition and remain fail-closed for unavailable authorities.
let configuredActions: PurchasePaymentActions | null = null;
export function configurePurchasePaymentActions(
  deps: PurchasePaymentDependencies,
) {
  configuredActions = createPurchasePaymentActions(deps);
}
async function actions() {
  if (!configuredActions)
    try {
      const { createDefaultPurchasePaymentActions } = await import(
        "../infrastructure/effect-runtime"
      );
      return createDefaultPurchasePaymentActions();
    } catch {
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Purchase payment service is not configured",
        true,
      );
    }
  return configuredActions;
}
export function createPurchaseCheckout(
  context: ServiceContext,
  binding: PurchaseBinding,
) {
  return actions().then((service) =>
    service.createPurchaseCheckout(context, binding),
  );
}
export function reservePurchase(
  context: ServiceContext,
  binding: PurchaseBinding,
) {
  return actions().then((service) => service.reservePurchase(context, binding));
}
export function lookupPurchasePayment(
  context: ServiceContext,
  operationId: string,
) {
  return actions().then((service) =>
    service.lookupPurchasePayment(context, operationId),
  );
}
export function cancelPurchasePayment(
  context: ServiceContext,
  input: PurchaseEffect,
) {
  return actions().then((service) =>
    service.cancelPurchasePayment(context, input),
  );
}
export function refundPurchasePayment(
  context: ServiceContext,
  input: PurchaseEffect & { refundMinor: string },
) {
  return actions().then((service) =>
    service.refundPurchasePayment(context, input),
  );
}
export function captureVerifiedPurchase(
  context: ServiceContext,
  input: PurchaseEffect & { supplierEvidenceId: string },
) {
  return actions().then((service) =>
    service.captureVerifiedPurchase(context, input),
  );
}

export type PurchasePaymentActions = ReturnType<
  typeof createPurchasePaymentActions
>;

function safeCheckoutUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BillingError(
      "RECONCILIATION_PENDING",
      "Provider returned an invalid checkout URL",
      true,
    );
  }
  if (
    url.protocol !== "https:" ||
    url.hostname !== "checkout.stripe.com" ||
    url.username ||
    url.password
  )
    throw new BillingError(
      "RECONCILIATION_PENDING",
      "Provider returned a non-allowlisted checkout URL",
      true,
    );
  return url.toString();
}
