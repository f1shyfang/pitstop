import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { STRIPE_API_VERSION, StripeAdapter } from "./stripe-adapter";

const config = {
  secretKey: "sk_test_fixture_only",
  webhookSecret: "whsec_fixture_only",
  returnBaseUrl: "https://app.example.test",
  priceIds: { starter_monthly: "price_approved_fixture" },
};

describe("Stripe adapter", () => {
  it("creates cash checkout with exact bound amount, metadata, and stable operation key", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const stripe = new StripeAdapter(config, async (url, init) => {
      calls.push({ url, init });
      return Response.json({
        id: "cs_test_fixture",
        url: "https://checkout.stripe.com/c/pay/fixture",
      });
    });
    await stripe.createPurchaseCheckout({
      operationId: "10000000-0000-4000-8000-000000000001",
      workspaceId: "10000000-0000-4000-8000-000000000002",
      orderId: "10000000-0000-4000-8000-000000000003",
      amountMinor: BigInt("12345"),
      currency: "USD",
    });
    const call = calls[0];
    if (!call) throw new Error("Stripe transport was not called");
    expect(call.url).toBe("https://api.stripe.com/v1/checkout/sessions");
    const headers = new Headers(call.init.headers);
    expect(headers.get("idempotency-key")).toBe(
      "purchase:10000000-0000-4000-8000-000000000001",
    );
    expect(headers.get("stripe-version")).toBe(STRIPE_API_VERSION);
    const form = new URLSearchParams(call.init.body as string);
    expect(form.get("line_items[0][price_data][unit_amount]")).toBe("12345");
    expect(form.get("metadata[amount_minor]")).toBe("12345");
    expect(form.get("metadata[currency]")).toBe("usd");
  });

  it("verifies the exact raw-body Stripe signature with timestamp tolerance", () => {
    const stripe = new StripeAdapter(config, async () => Response.json({}));
    const raw = '{"id":"evt_fixture","type":"checkout.session.completed"}';
    const timestamp = 1_800_000_000;
    const digest = createHmac("sha256", config.webhookSecret)
      .update(`${timestamp}.${raw}`)
      .digest("hex");
    const header = `t=${timestamp},v1=${digest}`;
    expect(stripe.verifyWebhook(raw, header, timestamp)).toBe(true);
    expect(stripe.verifyWebhook(`${raw} `, header, timestamp)).toBe(false);
    expect(stripe.verifyWebhook(raw, header, timestamp + 301)).toBe(false);
  });

  it("uses a disabled price mapping as a hard failure, without sending a request", async () => {
    let sent = false;
    const stripe = new StripeAdapter(config, async () => {
      sent = true;
      return Response.json({});
    });
    await expect(
      stripe.createSubscriptionCheckout({
        accountId: "acct",
        intentId: "intent",
        catalogKey: "unapproved",
      }),
    ).rejects.toThrow("not approved/configured");
    expect(sent).toBe(false);
  });
});
