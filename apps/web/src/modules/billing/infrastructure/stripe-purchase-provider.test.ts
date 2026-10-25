import { describe, expect, it } from "vitest";
import { StripeAdapter } from "./stripe-adapter";
import { StripePurchasePaymentProvider } from "./stripe-purchase-provider";

const binding = {
  operationId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "10000000-0000-4000-8000-000000000002",
  orderId: "10000000-0000-4000-8000-000000000003",
  amountMinor: "9900",
  currency: "USD",
};
const config = {
  secretKey: "sk_test_fixture_only",
  webhookSecret: "whsec_fixture_only",
  returnBaseUrl: "https://app.example.test",
  priceIds: {},
};

function provider(amountCapturable: number) {
  const stripe = new StripeAdapter(config, async (url) => {
    if (url.includes("/checkout/sessions/"))
      return Response.json({
        id: "cs_test_purchase",
        payment_intent: "pi_testpurchase",
        amount_total: 9900,
        currency: "usd",
        status: "complete",
        payment_status: "unpaid",
      });
    return Response.json({
      id: "pi_testpurchase",
      amount: 9900,
      amount_capturable: amountCapturable,
      amount_received: 0,
      currency: "usd",
      status: "requires_capture",
      latest_charge: {
        id: "ch_testpurchase",
        amount_refunded: 0,
        refunds: { data: [] },
        payment_method_details: {
          card: { capture_before: Math.floor(Date.now() / 1000) + 86_400 },
        },
      },
    });
  });
  return new StripePurchasePaymentProvider(stripe);
}

describe("Stripe manual purchase authorization", () => {
  it("recognizes only a current, full amount_capturable authorization", async () => {
    const result = await provider(9900).retrieve(binding, {
      providerPaymentId: "cs_test_purchase",
    } as never);
    expect(result.authorizationValid).toBe(true);
    expect(result.authorizedMinor).toBe("9900");
    expect(result.paidMinor).toBe("0");
    expect(result.authorizationExpiresAt).toBeTruthy();
  });

  it("does not treat a partial authorization as payable", async () => {
    const result = await provider(9800).retrieve(binding, {
      providerPaymentId: "cs_test_purchase",
    } as never);
    expect(result.authorizationValid).toBe(false);
    expect(result.authorizedMinor).toBe("9800");
  });
});
