import type { ServiceContext } from "../domain/contracts";
import { BillingError } from "../domain/contracts";

export type PurchaseBinding = {
  operationId: string;
  workspaceId: string;
  orderId: string;
  amountMinor: string;
  currency: string;
};
export type PurchaseEvidence = PurchaseBinding & {
  evidenceId: string;
  version: number;
  state:
    | "pending"
    | "paid"
    | "canceled"
    | "partially_refunded"
    | "refunded"
    | "unknown";
  paidMinor: string;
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
  find(operationId: string): Promise<PurchaseEvidence | null>;
  insert(binding: PurchaseBinding): Promise<PurchaseEvidence>;
  save(evidence: PurchaseEvidence): Promise<void>;
  saveCheckout(
    operationId: string,
    checkoutUrl: string,
    checkoutSessionId: string,
  ): Promise<void>;
  checkoutUrl(): Promise<string | null>;
  reserveEffect(input: {
    operationId: string;
    kind: "cancel" | "refund";
    requestId: string;
    amountMinor: string;
  }): Promise<"created" | "replay" | "conflict">;
  effect(
    operationId: string,
    requestId: string,
  ): Promise<{ kind: string; amountMinor: string; state: string } | null>;
  setEffectState(
    operationId: string,
    requestId: string,
    state: string,
  ): Promise<void>;
  reserveRefund(operationId: string, amountMinor: string): Promise<boolean>;
}
export interface PurchasePaymentRepository {
  transaction<T>(
    operationId: string,
    work: (tx: PurchasePaymentTx) => Promise<T>,
  ): Promise<T>;
}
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
  ): Promise<void>;
}
export type ProviderPurchaseState = {
  provider: string;
  providerPaymentId: string | null;
  currency: string;
  amountMinor: string;
  paidMinor: string;
  refundedMinor: string;
  canceled: boolean;
  settled: boolean;
};
export interface PurchasePaymentDependencies {
  repository: PurchasePaymentRepository;
  provider: PurchasePaymentProvider | null;
  authorize(
    context: ServiceContext,
    operationId: string,
    workspaceId: string,
  ): Promise<void>;
  now?: () => Date;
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
  provider: ProviderPurchaseState,
  version: number,
  observedAt: string,
  evidenceId: string,
): PurchaseEvidence {
  const paid = BigInt(provider.paidMinor);
  const refunded = BigInt(provider.refundedMinor);
  const expected = BigInt(binding.amountMinor);
  // Paid requires full amount and exact currency. Inconsistent/partial evidence is never promoted to paid.
  const exact =
    provider.currency.toUpperCase() === binding.currency &&
    provider.amountMinor === binding.amountMinor;
  const anomaly = !exact || paid > expected || refunded > paid;
  let state: PurchaseEvidence["state"];
  if (anomaly) state = "unknown";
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
    evidenceId,
    version,
    state,
    paidMinor: paid.toString(),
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
      !context.authorization ||
      context.operationId !== operationId ||
      context.workspaceId !== workspaceId
    )
      throw new BillingError(
        "FORBIDDEN",
        "Provisioning payment capability is required",
      );
    await deps.authorize(context, operationId, workspaceId);
  }

  async function refresh(context: ServiceContext, evidence: PurchaseEvidence) {
    await authorize(context, evidence.operationId, evidence.workspaceId);
    if (!deps.provider)
      throw new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Purchase payment provider is not configured",
        true,
      );
    const observed = await deps.provider.retrieve(evidence, evidence);
    return asEvidence(
      evidence,
      observed,
      evidence.version + 1,
      now().toISOString(),
      evidence.evidenceId,
    );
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
          return existing;
        }
        return tx.insert(binding);
      },
    );
    if (
      intent.state === "paid" ||
      intent.state === "partially_refunded" ||
      intent.state === "refunded"
    )
      return { checkoutUrl: null, evidence: intent };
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
    return refresh(context, evidence)
      .then(async (next) => {
        return deps.repository.transaction(operationId, async (tx) => {
          const current = await tx.find(operationId);
          if (current && current.version < next.version) {
            await tx.save(next);
            return next;
          }
          // A concurrent webhook or lookup won the version CAS; return canonical persisted evidence.
          return current ?? { ...evidence, state: "unknown" as const };
        });
      })
      .catch(async () =>
        deps.repository.transaction(operationId, async (tx) => {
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
        }),
      );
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
          if (prior.kind !== "cancel" || prior.amountMinor !== "0")
            throw new BillingError(
              "IDEMPOTENCY_CONFLICT",
              "Request id was already used for another effect",
            );
          return { evidence: current, replay: true };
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
        });
        if (result === "conflict")
          throw new BillingError(
            "IDEMPOTENCY_CONFLICT",
            "Request id was already used for another effect",
          );
        return { evidence: current, replay: result === "replay" };
      },
    );
    if (selected.replay) return selected.evidence;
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
          if (current.state === "pending") {
            const next = {
              ...current,
              state: "canceled" as const,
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
            prior.amountMinor !== input.refundMinor
          )
            throw new BillingError(
              "IDEMPOTENCY_CONFLICT",
              "Request id was already used for another effect",
            );
          return { evidence: current, replay: true };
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
        return { evidence: current, replay: result === "replay" };
      },
    );
    if (selected.replay) return selected.evidence;
    const evidence = selected.evidence;
    try {
      await deps.provider.refund(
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
        ),
      );
      return lookupPurchasePayment(context, input.operationId);
    } catch {
      await deps.repository.transaction(input.operationId, (tx) =>
        tx.setEffectState(input.operationId, input.requestId, "unknown"),
      );
      throw new BillingError(
        "RECONCILIATION_PENDING",
        "Refund outcome is uncertain; capacity remains reserved",
        true,
      );
    }
  }

  return {
    createPurchaseCheckout,
    lookupPurchasePayment,
    cancelPurchasePayment,
    refundPurchasePayment,
  };
}

// The composition root installs this module only after Identity supplies a capability verifier
// and a durable repository. Until then all four public contracts fail closed.
let configuredActions: PurchasePaymentActions | null = null;
export function configurePurchasePaymentActions(
  deps: PurchasePaymentDependencies,
) {
  configuredActions = createPurchasePaymentActions(deps);
}
function actions() {
  if (!configuredActions)
    throw new BillingError(
      "CONFIGURATION_UNAVAILABLE",
      "Purchase payment service is not configured",
      true,
    );
  return configuredActions;
}
export function createPurchaseCheckout(
  context: ServiceContext,
  binding: PurchaseBinding,
) {
  return actions().createPurchaseCheckout(context, binding);
}
export function lookupPurchasePayment(
  context: ServiceContext,
  operationId: string,
) {
  return actions().lookupPurchasePayment(context, operationId);
}
export function cancelPurchasePayment(
  context: ServiceContext,
  input: PurchaseEffect,
) {
  return actions().cancelPurchasePayment(context, input);
}
export function refundPurchasePayment(
  context: ServiceContext,
  input: PurchaseEffect & { refundMinor: string },
) {
  return actions().refundPurchasePayment(context, input);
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
