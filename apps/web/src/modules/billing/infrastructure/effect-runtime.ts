import "server-only";
import { createSubscriptionCheckoutService } from "../application/checkout";
import type { BillingDatabase } from "../application/credit-ledger";
import { createBillingEffectHandler } from "../application/effect-dispatcher";
import { createBillingOutboxRunner } from "../application/outbox-runner";
import { createStripeSubscriptionEventProcessor } from "../application/stripe-subscription-events";
import { BillingError } from "../domain/contracts";
import { StripeAdapter } from "./stripe-adapter";
import { stripeConfigFromEnvironment } from "./stripe-environment";

/** Lazily composes the real Stripe adapters and financial outbox. No credentials means no runner. */
export function createDefaultBillingEffects(db: BillingDatabase) {
  const config = stripeConfigFromEnvironment();
  if (!config) return null;
  const stripe = new StripeAdapter(config);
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
  const handler = createBillingEffectHandler({
    subscriptionCheckout,
    stripeEvents,
  });
  return createBillingOutboxRunner(db, handler);
}
