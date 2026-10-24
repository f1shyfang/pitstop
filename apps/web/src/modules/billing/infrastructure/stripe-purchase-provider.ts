import type {
  ProviderPurchaseState,
  PurchaseBinding,
  PurchasePaymentProvider,
} from "../application/purchase-payments";
import type { StripeAdapter } from "./stripe-adapter";

function id(value: unknown) {
  return typeof value === "string" ? value : null;
}
function integerString(value: unknown) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw new Error("Stripe returned an incomplete monetary field");
  return String(value);
}

/** Real Stripe Checkout/PaymentIntent protocol. All network calls use the configured adapter and stable request keys. */
export class StripePurchasePaymentProvider implements PurchasePaymentProvider {
  constructor(private readonly stripe: StripeAdapter) {}

  async createCheckout(binding: PurchaseBinding) {
    const session = await this.stripe.createPurchaseCheckout({
      operationId: binding.operationId,
      workspaceId: binding.workspaceId,
      orderId: binding.orderId,
      amountMinor: BigInt(binding.amountMinor),
      currency: binding.currency,
    });
    const sessionId = id(session.id);
    const checkoutUrl = id(session.url);
    if (!sessionId || !checkoutUrl)
      throw new Error("Stripe Checkout response is incomplete");
    return { url: checkoutUrl, paymentId: sessionId };
  }

  async retrieve(
    binding: PurchaseBinding,
    evidence: { providerPaymentId: string | null },
  ): Promise<ProviderPurchaseState> {
    const sessionId = evidence.providerPaymentId;
    if (!sessionId)
      return {
        provider: "stripe",
        providerPaymentId: null,
        currency: binding.currency,
        amountMinor: binding.amountMinor,
        paidMinor: "0",
        refundedMinor: "0",
        canceled: false,
        settled: false,
      };
    const session = await this.stripe.retrieveCheckout(sessionId);
    const paymentIntentId = id(session.payment_intent);
    const sessionAmount = integerString(session.amount_total);
    const sessionCurrency =
      typeof session.currency === "string"
        ? session.currency.toUpperCase()
        : "";
    if (!paymentIntentId) {
      return {
        provider: "stripe",
        providerPaymentId: sessionId,
        currency: sessionCurrency,
        amountMinor: sessionAmount,
        paidMinor: session.payment_status === "paid" ? sessionAmount : "0",
        refundedMinor: "0",
        canceled: session.status === "expired",
        settled: session.payment_status === "paid",
      };
    }
    const intent = await this.stripe.retrievePaymentIntent(paymentIntentId);
    const charge =
      typeof intent.latest_charge === "object" && intent.latest_charge !== null
        ? (intent.latest_charge as Record<string, unknown>)
        : null;
    return {
      provider: "stripe",
      // Keep the Checkout Session ID in the contract so subsequent lookups can re-fetch authoritative state.
      providerPaymentId: sessionId,
      currency:
        typeof intent.currency === "string"
          ? intent.currency.toUpperCase()
          : sessionCurrency,
      amountMinor: integerString(intent.amount),
      paidMinor: integerString(intent.amount_received),
      refundedMinor:
        charge === null && intent.status !== "succeeded"
          ? "0"
          : integerString(charge?.amount_refunded),
      canceled: session.status === "expired" || intent.status === "canceled",
      settled: intent.status === "succeeded" || intent.status === "canceled",
    };
  }

  async cancel(
    binding: PurchaseBinding,
    evidence: { providerPaymentId: string | null },
    requestId: string,
  ) {
    const sessionId = evidence.providerPaymentId;
    if (!sessionId)
      throw new Error(
        "Stripe Checkout Session is not available for cancellation",
      );
    const state = await this.retrieve(binding, evidence);
    if (BigInt(state.paidMinor) > BigInt(0))
      throw new Error("Paid Checkout Sessions must be refunded, not canceled");
    await this.stripe.expireCheckout(
      sessionId,
      `purchase-cancel:${binding.operationId}:${requestId}`,
    );
  }

  async refund(
    binding: PurchaseBinding,
    evidence: { providerPaymentId: string | null },
    amountMinor: string,
    requestId: string,
  ) {
    const sessionId = evidence.providerPaymentId;
    if (!sessionId)
      throw new Error("Stripe Checkout Session is not available for refund");
    const session = await this.stripe.retrieveCheckout(sessionId);
    const paymentIntentId = id(session.payment_intent);
    if (!paymentIntentId)
      throw new Error(
        "Stripe Checkout Session has no payment intent to refund",
      );
    await this.stripe.createRefund(
      paymentIntentId,
      BigInt(amountMinor),
      `purchase-refund:${binding.operationId}:${requestId}`,
    );
  }
}
