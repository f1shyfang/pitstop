import { BillingError, type ServiceContext } from "../domain/contracts";
import type { ProviderEffect } from "./outbox-runner";
import type {
  PurchaseBinding,
  PurchasePaymentActions,
  PurchasePaymentRepository,
} from "./purchase-payments";

type SubscriptionCheckout = {
  createCheckoutEffect(effect: {
    intentId: string;
    accountId: string;
    catalogKey: string;
  }): Promise<string>;
};
type StripeEvents = {
  processInvoiceEvent(inboxId: string): Promise<unknown>;
  processScheduledGrant(scheduleId: string): Promise<unknown>;
};

/** Billing-owned durable dispatcher. Identity supplies only a scoped service capability issuer. */
export function createBillingEffectHandler(input: {
  purchases?: PurchasePaymentActions;
  purchaseRepository?: PurchasePaymentRepository;
  subscriptionCheckout: SubscriptionCheckout;
  stripeEvents: StripeEvents;
  /** Must load the persisted Provisioning initiator; no initiator is trusted from outbox JSON. */
  serviceContext?(
    binding: Pick<PurchaseBinding, "operationId" | "workspaceId">,
    initiatorUserId: string,
  ): Promise<ServiceContext>;
}) {
  return async (effect: ProviderEffect): Promise<void> => {
    const payload = effect.payload;
    if (effect.kind === "subscription_checkout_create") {
      await input.subscriptionCheckout.createCheckoutEffect({
        intentId: required(payload.intentId),
        accountId: required(payload.accountId),
        catalogKey: required(payload.catalogKey),
      });
      return;
    }
    if (effect.kind === "stripe_event_process") {
      await input.stripeEvents.processInvoiceEvent(required(payload.inboxId));
      return;
    }
    if (effect.kind === "subscription_grant_issue") {
      await input.stripeEvents.processScheduledGrant(
        required(payload.scheduleId),
      );
      return;
    }
    if (effect.kind === "purchase_checkout_create") {
      if (!input.purchases || !input.serviceContext)
        throw new BillingError(
          "CONFIGURATION_UNAVAILABLE",
          "Provisioning purchase initiator binding is unavailable",
          true,
        );
      const binding = purchaseBinding(payload);
      if (!input.purchaseRepository)
        throw new BillingError(
          "CONFIGURATION_UNAVAILABLE",
          "Provisioning purchase repository is unavailable",
          true,
        );
      const existing = await input.purchaseRepository.transaction(
        binding.operationId,
        (tx) => tx.find(binding.operationId),
      );
      if (!existing || existing.workspaceId !== binding.workspaceId)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Purchase checkout origin is unavailable",
          true,
        );
      const context = await input.serviceContext(
        binding,
        existing.initiatorUserId,
      );
      await input.purchases.createPurchaseCheckout(context, binding);
      return;
    }
    if (
      effect.kind === "purchase_capture" ||
      effect.kind === "purchase_cancel" ||
      effect.kind === "purchase_refund"
    ) {
      if (
        !input.purchases ||
        !input.purchaseRepository ||
        !input.serviceContext
      )
        throw new BillingError(
          "CONFIGURATION_UNAVAILABLE",
          "Provisioning purchase initiator binding is unavailable",
          true,
        );
      const operationId = required(payload.operationId);
      const requestId = required(payload.requestId);
      const loaded = await input.purchaseRepository.transaction(
        operationId,
        async (tx) => ({
          evidence: await tx.find(operationId),
          effect: await tx.effect(operationId, requestId),
        }),
      );
      const evidence = loaded.evidence;
      if (!evidence)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Purchase operation is missing",
          true,
        );
      const binding = { operationId, workspaceId: evidence.workspaceId };
      if (!loaded.effect)
        throw new BillingError(
          "RECONCILIATION_PENDING",
          "Purchase effect origin is unavailable",
          true,
        );
      const context = await input.serviceContext(
        binding,
        loaded.effect.initiatorUserId,
      );
      if (effect.kind === "purchase_capture") {
        const expectedVersion = loaded.effect.expectedVersion;
        if (
          !Number.isSafeInteger(expectedVersion) ||
          Number(expectedVersion) < 1 ||
          payload.expectedVersion !== expectedVersion
        )
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Capture effect version is invalid",
            true,
          );
        await input.purchases.captureVerifiedPurchase(context, {
          operationId,
          requestId,
          expectedVersion: Number(expectedVersion),
          supplierEvidenceId: required(payload.supplierEvidenceId),
        });
      } else if (effect.kind === "purchase_cancel") {
        if (
          !Number.isSafeInteger(loaded.effect.expectedVersion) ||
          payload.expectedVersion !== loaded.effect.expectedVersion ||
          loaded.effect.amountMinor !== "0"
        )
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Cancellation effect binding is invalid",
            true,
          );
        await input.purchases.cancelPurchasePayment(context, {
          operationId,
          requestId,
          expectedVersion: loaded.effect.expectedVersion as number,
        });
      } else {
        if (
          !Number.isSafeInteger(loaded.effect.expectedVersion) ||
          payload.expectedVersion !== loaded.effect.expectedVersion ||
          required(payload.amountMinor) !== loaded.effect.amountMinor
        )
          throw new BillingError(
            "RECONCILIATION_PENDING",
            "Refund effect binding is invalid",
            true,
          );
        await input.purchases.refundPurchasePayment(context, {
          operationId,
          requestId,
          expectedVersion: loaded.effect.expectedVersion as number,
          refundMinor: loaded.effect.amountMinor,
        });
      }
      return;
    }
    throw new BillingError(
      "CONFIGURATION_UNAVAILABLE",
      `Unsupported billing effect: ${effect.kind}`,
    );
  };
}

function required(value: unknown): string {
  if (typeof value !== "string" || value.length === 0 || value.length > 256)
    throw new BillingError(
      "RECONCILIATION_PENDING",
      "Billing outbox payload is invalid",
      true,
    );
  return value;
}

function purchaseBinding(payload: Record<string, unknown>): PurchaseBinding {
  return {
    operationId: required(payload.operationId),
    workspaceId: required(payload.workspaceId),
    orderId: required(payload.orderId),
    amountMinor: required(payload.amountMinor),
    currency: required(payload.currency),
  };
}
