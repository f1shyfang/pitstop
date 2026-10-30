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
        authorizedMinor: "0",
        authorizationExpiresAt: null,
        authorizationValid: false,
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
        authorizedMinor: "0",
        authorizationExpiresAt: null,
        authorizationValid: false,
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
    const refundData =
      typeof charge?.refunds === "object" && charge.refunds !== null
        ? (charge.refunds as Record<string, unknown>).data
        : null;
    const refundReceipts = Array.isArray(refundData)
      ? refundData.flatMap((item) => {
          if (typeof item !== "object" || item === null) return [];
          const refund = item as Record<string, unknown>;
          if (
            typeof refund.id !== "string" ||
            typeof refund.amount !== "number" ||
            !Number.isSafeInteger(refund.amount) ||
            refund.amount < 0
          )
            return [];
          return [{ id: refund.id, amountMinor: String(refund.amount) }];
        })
      : [];
    const status = intent.status;
    const amount = integerString(intent.amount);
    const amountCapturable = integerString(intent.amount_capturable);
    const amountReceived = integerString(intent.amount_received);
    const intentCurrency =
      typeof intent.currency === "string" ? intent.currency.toUpperCase() : "";
    const currency = intentCurrency || sessionCurrency;
    const chargeId = id(charge?.id);
    const chargeAmount = charge ? integerString(charge.amount) : "0";
    const chargeRefunded = charge ? integerString(charge.amount_refunded) : "0";
    const chargeCurrency =
      typeof charge?.currency === "string" ? charge.currency.toUpperCase() : "";
    const latestCharge = charge;
    const cardDetails =
      typeof latestCharge?.payment_method_details === "object" &&
      latestCharge.payment_method_details !== null
        ? (latestCharge.payment_method_details as Record<string, unknown>).card
        : null;
    const captureBefore =
      typeof cardDetails === "object" && cardDetails !== null
        ? (cardDetails as Record<string, unknown>).capture_before
        : null;
    const authorizationExpiresAt =
      typeof captureBefore === "number" &&
      Number.isSafeInteger(captureBefore) &&
      captureBefore > 0
        ? new Date(captureBefore * 1000).toISOString()
        : null;
    const authorizationValid = Boolean(
      status === "requires_capture" &&
        amountCapturable === binding.amountMinor &&
        amount === binding.amountMinor &&
        authorizationExpiresAt &&
        Date.parse(authorizationExpiresAt) > Date.now(),
    );
    const exactFullCapture = Boolean(
      session.id === sessionId &&
        session.payment_intent === paymentIntentId &&
        intent.id === paymentIntentId &&
        intent.status === "succeeded" &&
        amount === binding.amountMinor &&
        amountReceived === binding.amountMinor &&
        intentCurrency === binding.currency &&
        sessionAmount === binding.amountMinor &&
        sessionCurrency === binding.currency &&
        typeof chargeId === "string" &&
        /^ch_[A-Za-z0-9]+$/.test(chargeId) &&
        chargeAmount === binding.amountMinor &&
        chargeCurrency === binding.currency &&
        charge?.captured === true &&
        charge?.paid === true &&
        BigInt(chargeRefunded) <= BigInt(binding.amountMinor),
    );
    return {
      provider: "stripe",
      // Keep the Checkout Session ID in the contract so subsequent lookups can re-fetch authoritative state.
      providerPaymentId: sessionId,
      currency,
      amountMinor: amount,
      paidMinor: amountReceived,
      authorizedMinor: status === "requires_capture" ? amountCapturable : "0",
      authorizationExpiresAt,
      authorizationValid,
      refundedMinor:
        charge === null && intent.status !== "succeeded"
          ? "0"
          : integerString(charge?.amount_refunded),
      canceled: session.status === "expired" || intent.status === "canceled",
      settled: intent.status === "succeeded" || intent.status === "canceled",
      refundReceipts,
      ...(exactFullCapture
        ? {
            fullCapture: {
              provider: "stripe" as const,
              checkoutSessionId: sessionId,
              paymentIntentId,
              chargeId: chargeId as string,
              intentStatus: "succeeded" as const,
              amountMinor: amount,
              amountReceivedMinor: amountReceived,
              chargeAmountMinor: chargeAmount,
              refundedMinor: chargeRefunded,
              currency: intentCurrency,
            },
          }
        : {}),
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
    const session = await this.stripe.retrieveCheckout(sessionId);
    const paymentIntentId = id(session.payment_intent);
    if (paymentIntentId) {
      const intent = await this.stripe.retrievePaymentIntent(paymentIntentId);
      if (intent.status === "succeeded")
        throw new Error("Paid PaymentIntents must be refunded, not canceled");
      if (intent.status === "requires_capture") {
        await this.stripe.cancelPaymentIntent(
          paymentIntentId,
          `purchase-cancel:${binding.operationId}:${requestId}`,
        );
        return;
      }
      if (intent.status === "canceled") return;
    }
    if (session.status === "complete")
      throw new Error(
        "Completed Checkout Session has no cancellable payment authorization",
      );
    await this.stripe.expireCheckout(
      sessionId,
      `purchase-cancel:${binding.operationId}:${requestId}`,
    );
  }

  async capture(
    binding: PurchaseBinding,
    evidence: { providerPaymentId: string | null; amountMinor: string },
    requestId: string,
  ) {
    const sessionId = evidence.providerPaymentId;
    if (!sessionId) throw new Error("Stripe Checkout Session is unavailable");
    const session = await this.stripe.retrieveCheckout(sessionId);
    const paymentIntentId = id(session.payment_intent);
    if (!paymentIntentId)
      throw new Error("Stripe PaymentIntent is unavailable");
    const intent = await this.stripe.retrievePaymentIntent(paymentIntentId);
    const amount = integerString(intent.amount);
    const capturable = integerString(intent.amount_capturable);
    const received = integerString(intent.amount_received);
    const currency =
      typeof intent.currency === "string" ? intent.currency.toUpperCase() : "";
    if (
      intent.status === "succeeded" &&
      amount === binding.amountMinor &&
      received === binding.amountMinor &&
      currency === binding.currency
    )
      return;
    if (
      intent.status !== "requires_capture" ||
      amount !== binding.amountMinor ||
      capturable !== binding.amountMinor ||
      currency !== binding.currency
    )
      throw new Error(
        "Stripe authorization does not match the immutable order",
      );
    await this.stripe.capturePaymentIntent(
      paymentIntentId,
      BigInt(evidence.amountMinor),
      `purchase-capture:${binding.operationId}:${requestId}`,
    );
  }

  async refund(
    binding: PurchaseBinding,
    evidence: { providerPaymentId: string | null },
    amountMinor: string,
    requestId: string,
  ): Promise<string> {
    const sessionId = evidence.providerPaymentId;
    if (!sessionId)
      throw new Error("Stripe Checkout Session is not available for refund");
    const session = await this.stripe.retrieveCheckout(sessionId);
    const paymentIntentId = id(session.payment_intent);
    if (!paymentIntentId)
      throw new Error(
        "Stripe Checkout Session has no payment intent to refund",
      );
    const refund = await this.stripe.createRefund(
      paymentIntentId,
      BigInt(amountMinor),
      `purchase-refund:${binding.operationId}:${requestId}`,
      binding.operationId,
      requestId,
    );
    if (typeof refund.id !== "string" || !/^re_[A-Za-z0-9]+$/.test(refund.id))
      throw new Error("Stripe refund response is missing its stable refund id");
    return refund.id;
  }
}
