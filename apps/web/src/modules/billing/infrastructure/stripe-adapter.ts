import { createHmac, timingSafeEqual } from "node:crypto";

export const STRIPE_API_VERSION = "2025-06-30.basil";
const API = "https://api.stripe.com/v1";

export type StripeConfig = {
  secretKey: string;
  webhookSecret: string;
  returnBaseUrl: string;
  priceIds: Readonly<Record<string, string>>;
};
export type StripeTransport = (
  url: string,
  init: RequestInit,
) => Promise<Response>;
const STRIPE_REQUEST_TIMEOUT_MS = 8_000;

export class StripeAdapter {
  constructor(
    private readonly config: StripeConfig,
    private readonly transport: StripeTransport = fetch,
  ) {
    const base = new URL(config.returnBaseUrl);
    if (!/^https:$/.test(base.protocol) || base.username || base.password)
      throw new Error("Stripe return URL must be an HTTPS origin");
  }

  configuredPriceId(catalogKey: string): string | null {
    return this.config.priceIds[catalogKey] ?? null;
  }

  async createSubscriptionCheckout(input: {
    accountId: string;
    intentId: string;
    catalogKey: string;
  }) {
    const price = this.config.priceIds[input.catalogKey];
    if (!price)
      throw new Error("Subscription price is not approved/configured");
    const body = new URLSearchParams({
      mode: "subscription",
      "line_items[0][price]": price,
      "line_items[0][quantity]": "1",
      client_reference_id: input.accountId,
      "metadata[billing_intent_id]": input.intentId,
      "subscription_data[metadata][billing_account_id]": input.accountId,
      "subscription_data[metadata][billing_intent_id]": input.intentId,
      success_url: `${this.config.returnBaseUrl}/settings/billing?checkout=complete`,
      cancel_url: `${this.config.returnBaseUrl}/settings/billing?checkout=cancelled`,
    });
    return this.request(
      "/checkout/sessions",
      "POST",
      body,
      `subscription:${input.intentId}`,
    );
  }

  async createPurchaseCheckout(input: {
    operationId: string;
    workspaceId: string;
    orderId: string;
    amountMinor: bigint;
    currency: string;
  }) {
    if (
      input.amountMinor <= BigInt(0) ||
      input.amountMinor > BigInt("999999999999")
    )
      throw new Error("Purchase amount is outside configured bounds");
    const currency = input.currency.toLowerCase();
    if (!/^[a-z]{3}$/.test(currency)) throw new Error("Invalid currency");
    const body = new URLSearchParams({
      mode: "payment",
      "line_items[0][price_data][currency]": currency,
      "line_items[0][price_data][unit_amount]": input.amountMinor.toString(),
      "line_items[0][price_data][product_data][name]":
        "Slowlane purchase order",
      "line_items[0][quantity]": "1",
      client_reference_id: input.orderId,
      "metadata[operation_id]": input.operationId,
      "metadata[workspace_id]": input.workspaceId,
      "metadata[order_id]": input.orderId,
      "metadata[amount_minor]": input.amountMinor.toString(),
      "metadata[currency]": currency,
      "payment_intent_data[capture_method]": "manual",
      success_url: `${this.config.returnBaseUrl}/settings/billing?purchase=complete`,
      cancel_url: `${this.config.returnBaseUrl}/settings/billing?purchase=cancelled`,
    });
    return this.request(
      "/checkout/sessions",
      "POST",
      body,
      `purchase:${input.operationId}`,
    );
  }

  async retrieveCheckout(sessionId: string) {
    if (!/^cs_(test_|live_)[A-Za-z0-9]+$/.test(sessionId))
      throw new Error("Invalid Stripe session id");
    return this.request(
      `/checkout/sessions/${encodeURIComponent(sessionId)}`,
      "GET",
    );
  }

  async retrievePaymentIntent(paymentIntentId: string) {
    if (!/^pi_[A-Za-z0-9]+$/.test(paymentIntentId))
      throw new Error("Invalid Stripe payment intent id");
    return this.request(
      `/payment_intents/${encodeURIComponent(paymentIntentId)}?expand[]=latest_charge&expand[]=latest_charge.refunds`,
      "GET",
    );
  }

  async capturePaymentIntent(
    paymentIntentId: string,
    amountMinor: bigint,
    idempotencyKey: string,
  ) {
    if (!/^pi_[A-Za-z0-9]+$/.test(paymentIntentId) || amountMinor <= BigInt(0))
      throw new Error("Invalid payment capture request");
    return this.request(
      `/payment_intents/${encodeURIComponent(paymentIntentId)}/capture`,
      "POST",
      new URLSearchParams({ amount_to_capture: amountMinor.toString() }),
      idempotencyKey,
    );
  }

  async cancelPaymentIntent(paymentIntentId: string, idempotencyKey: string) {
    if (!/^pi_[A-Za-z0-9]+$/.test(paymentIntentId))
      throw new Error("Invalid payment cancellation request");
    return this.request(
      `/payment_intents/${encodeURIComponent(paymentIntentId)}/cancel`,
      "POST",
      new URLSearchParams(),
      idempotencyKey,
    );
  }

  async retrieveSubscription(subscriptionId: string) {
    if (!/^sub_[A-Za-z0-9]+$/.test(subscriptionId))
      throw new Error("Invalid Stripe subscription id");
    return this.request(
      `/subscriptions/${encodeURIComponent(subscriptionId)}`,
      "GET",
    );
  }

  async retrieveInvoice(invoiceId: string) {
    if (!/^in_[A-Za-z0-9]+$/.test(invoiceId))
      throw new Error("Invalid Stripe invoice id");
    return this.request(
      `/invoices/${encodeURIComponent(invoiceId)}?expand[]=lines.data.pricing.price_details.price`,
      "GET",
    );
  }

  async createBillingPortalSession(
    customerId: string,
    returnUrl: string,
    idempotencyKey: string,
  ) {
    if (!/^cus_[A-Za-z0-9]+$/.test(customerId))
      throw new Error("Invalid Stripe customer id");
    const returnTarget = new URL(returnUrl);
    const base = new URL(this.config.returnBaseUrl);
    if (returnTarget.origin !== base.origin)
      throw new Error("Billing portal return URL must be same-origin");
    const body = new URLSearchParams({
      customer: customerId,
      return_url: returnTarget.toString(),
    });
    return this.request(
      "/billing_portal/sessions",
      "POST",
      body,
      idempotencyKey,
    );
  }

  async expireCheckout(sessionId: string, idempotencyKey: string) {
    if (!/^cs_(test_|live_)[A-Za-z0-9]+$/.test(sessionId))
      throw new Error("Invalid Stripe session id");
    return this.request(
      `/checkout/sessions/${encodeURIComponent(sessionId)}/expire`,
      "POST",
      new URLSearchParams(),
      idempotencyKey,
    );
  }

  async createRefund(
    paymentIntentId: string,
    amountMinor: bigint,
    idempotencyKey: string,
    operationId?: string,
    requestId?: string,
  ) {
    if (!/^pi_[A-Za-z0-9]+$/.test(paymentIntentId) || amountMinor <= BigInt(0))
      throw new Error("Invalid refund request");
    return this.request(
      "/refunds",
      "POST",
      new URLSearchParams({
        payment_intent: paymentIntentId,
        amount: amountMinor.toString(),
        ...(operationId ? { "metadata[operation_id]": operationId } : {}),
        ...(requestId ? { "metadata[request_id]": requestId } : {}),
      }),
      idempotencyKey,
    );
  }

  verifyWebhook(
    rawBody: string,
    signatureHeader: string,
    nowSeconds = Math.floor(Date.now() / 1000),
  ) {
    const parts = signatureHeader.split(",").map((part) => part.split("=", 2));
    const timestamp = parts.find(([key]) => key === "t")?.[1];
    const signatures = parts
      .filter(([key]) => key === "v1")
      .map(([, value]) => value);
    if (
      !timestamp ||
      !/^\d+$/.test(timestamp) ||
      Math.abs(nowSeconds - Number(timestamp)) > 300 ||
      signatures.length === 0
    )
      return false;
    const expected = createHmac("sha256", this.config.webhookSecret)
      .update(`${timestamp}.${rawBody}`)
      .digest();
    return signatures.some((signature) => {
      if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
      const supplied = Buffer.from(signature, "hex");
      return (
        supplied.length === expected.length &&
        timingSafeEqual(supplied, expected)
      );
    });
  }

  private async request(
    path: string,
    method: "GET" | "POST",
    body?: URLSearchParams,
    idempotencyKey?: string,
  ) {
    if (!this.config.secretKey || !this.config.webhookSecret)
      throw new Error("Stripe is unavailable: credentials are not configured");
    const headers = new Headers({
      authorization: `Bearer ${this.config.secretKey}`,
      "stripe-version": STRIPE_API_VERSION,
    });
    if (body) headers.set("content-type", "application/x-www-form-urlencoded");
    if (idempotencyKey) headers.set("idempotency-key", idempotencyKey);
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      STRIPE_REQUEST_TIMEOUT_MS,
    );
    let response: Response;
    try {
      response = await this.transport(`${API}${path}`, {
        method,
        headers,
        body,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timeout);
    }
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const code = payload?.error?.code;
      const err = new Error(
        "Stripe request failed; reconciliation may be required",
      ) as Error & { status?: number; providerCode?: string };
      err.status = response.status;
      err.providerCode = typeof code === "string" ? code : undefined;
      throw err;
    }
    return payload as Record<string, unknown>;
  }
}

export function createStripeAdapterFromConfig(config: StripeConfig | null) {
  return config ? new StripeAdapter(config) : null;
}
