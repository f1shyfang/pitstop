import "server-only";
import { getDb } from "@/lib/db";
import {
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import { createSubscriptionCheckoutService } from "../application/checkout";
import type { BillingDatabase } from "../application/credit-ledger";
import { createBillingEffectHandler } from "../application/effect-dispatcher";
import { createBillingOutboxRunner } from "../application/outbox-runner";
import { createPurchasePaymentActions } from "../application/purchase-payments";
import { createStripeSubscriptionEventProcessor } from "../application/stripe-subscription-events";
import { BillingError } from "../domain/contracts";
import { createPostgresPurchasePaymentRepository } from "./postgres-purchase-repository";
import { issuePurchaseServiceContext } from "./purchase-service-context";
import { StripeAdapter } from "./stripe-adapter";
import { stripeConfigFromEnvironment } from "./stripe-environment";
import { StripePurchasePaymentProvider } from "./stripe-purchase-provider";

/** Lazy public purchase API composition. It has durable persistence even when Stripe is absent;
 * provider mutations and delivery capture stay closed until their server authorities exist. */
export function createDefaultPurchasePaymentActions(
  database: BillingDatabase = getDb() as unknown as BillingDatabase,
) {
  const config = stripeConfigFromEnvironment();
  const stripe = config ? new StripeAdapter(config) : null;
  return createPurchasePaymentActions({
    repository: createPostgresPurchasePaymentRepository(database),
    provider: stripe ? new StripePurchasePaymentProvider(stripe) : null,
    authorize: async (context, operationId, workspaceId) => {
      if (
        context.operationId !== operationId ||
        context.workspaceId !== workspaceId ||
        context.principal !== "provisioning"
      )
        throw new BillingError(
          "FORBIDDEN",
          "Purchase service scope is invalid",
        );
    },
  });
}

/** Lazily composes the real Stripe adapters and financial outbox. No credentials means no runner. */
export function createDefaultBillingEffects(db: BillingDatabase) {
  const config = stripeConfigFromEnvironment();
  if (!config) return null;
  const stripe = new StripeAdapter(config);
  const purchaseRepository = createPostgresPurchasePaymentRepository(db);
  // Capture also remains closed until Provisioning binds its authoritative delivery verifier.
  const purchases = createDefaultPurchasePaymentActions(db);
  // Checkout effects originate only from already persisted, owner-authorized billing intents.
  // User checkout initiation has a separate Identity fence in the HTTP composition.
  const internalOnlyAuth = {
    lockAuthorizedBillingScope: async () => {
      throw new BillingError(
        "FORBIDDEN",
        "Internal checkout effects cannot initiate user checkout",
      );
    },
    assertBillingAdministrator: async () => {
      throw new BillingError(
        "FORBIDDEN",
        "Internal checkout effects cannot initiate user checkout",
      );
    },
    authorizeOperation: async () => {
      throw new BillingError(
        "FORBIDDEN",
        "Internal checkout effects cannot initiate user checkout",
      );
    },
    assertEntitled: async () => {
      throw new BillingError(
        "FORBIDDEN",
        "Internal checkout effects cannot initiate user checkout",
      );
    },
    authorizeSettlement: async () => {
      throw new BillingError(
        "FORBIDDEN",
        "Internal checkout effects cannot initiate user checkout",
      );
    },
  };
  const subscriptionCheckout = createSubscriptionCheckoutService(
    db,
    internalOnlyAuth,
    stripe,
  );
  // `processPaidInvoice` is private to this processor and is reached only after it retrieves the
  // invoice and subscription from Stripe. The runner never accepts grant economics from JSON.
  const stripeEvents = createStripeSubscriptionEventProcessor(db, stripe, {
    authorizeVerifiedInvoice: async () => {},
  });
  const serviceContext = async (
    binding: { operationId: string; workspaceId: string },
    initiatorUserId: string,
  ) => {
    const capability = serviceCapabilityForCli("billing.jobs.run");
    return withServiceWorkspaceMutation(
      capability,
      { workspaceId: binding.workspaceId, initiatorUserId },
      "member",
      async (_tx, identity) =>
        issuePurchaseServiceContext({
          operationId: binding.operationId,
          identity,
        }),
    );
  };
  const handler = createBillingEffectHandler({
    purchases,
    purchaseRepository,
    serviceContext,
    subscriptionCheckout,
    stripeEvents,
  });
  return createBillingOutboxRunner(db, handler);
}
