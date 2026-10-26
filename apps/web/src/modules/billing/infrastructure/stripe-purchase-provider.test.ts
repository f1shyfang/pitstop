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
        amount: 9900,
        amount_refunded: 0,
        currency: "usd",
        captured: false,
        paid: true,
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

  it("recovers an already captured payment without sending another capture", async () => {
    const calls: string[] = [];
    const stripe = new StripeAdapter(config, async (url) => {
      calls.push(url);
      return url.includes("/checkout/sessions/")
        ? Response.json({ payment_intent: "pi_testpurchase" })
        : Response.json({
            id: "pi_testpurchase",
            amount: 9900,
            amount_capturable: 0,
            amount_received: 9900,
            currency: "usd",
            status: "succeeded",
          });
    });
    await new StripePurchasePaymentProvider(stripe).capture(
      binding,
      { providerPaymentId: "cs_test_purchase", amountMinor: "9900" } as never,
      "capture-request-1",
    );
    expect(calls).toHaveLength(2);
    expect(calls.some((url) => url.endsWith("/capture"))).toBe(false);
  });

  it("cancels an expired requires_capture authorization instead of expiring a completed session", async () => {
    const calls: string[] = [];
    const stripe = new StripeAdapter(config, async (url) => {
      calls.push(url);
      if (url.endsWith("/cancel")) return Response.json({ status: "canceled" });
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
        amount_capturable: 9900,
        amount_received: 0,
        currency: "usd",
        status: "requires_capture",
        latest_charge: {
          id: "ch_testpurchase",
          amount: 9900,
          amount_refunded: 0,
          currency: "usd",
          captured: false,
          paid: true,
          refunds: { data: [] },
          payment_method_details: {
            card: { capture_before: Math.floor(Date.now() / 1000) - 10 },
          },
        },
      });
    });
    await new StripePurchasePaymentProvider(stripe).cancel(
      binding,
      { providerPaymentId: "cs_test_purchase" } as never,
      "cancel-expired-auth",
    );
    expect(
      calls.some((url) =>
        url.endsWith("/payment_intents/pi_testpurchase/cancel"),
      ),
    ).toBe(true);
    expect(
      calls.some((url) =>
        url.endsWith("/checkout/sessions/cs_test_purchase/expire"),
      ),
    ).toBe(false);
  });

  it("emits terminal proof only for the exact linked full PaymentIntent capture", async () => {
    const stripe = new StripeAdapter(config, async (url) => {
      if (url.includes("/checkout/sessions/"))
        return Response.json({
          id: "cs_test_purchase",
          payment_intent: "pi_testpurchase",
          amount_total: 9900,
          currency: "usd",
          status: "complete",
          payment_status: "paid",
        });
      return Response.json({
        id: "pi_testpurchase",
        amount: 9900,
        amount_capturable: 0,
        amount_received: 9900,
        currency: "usd",
        status: "succeeded",
        latest_charge: {
          id: "ch_testpurchase",
          amount: 9900,
          amount_refunded: 2500,
          currency: "usd",
          captured: true,
          paid: true,
          refunds: { data: [{ id: "re_testpurchase", amount: 2500 }] },
        },
      });
    });
    const result = await new StripePurchasePaymentProvider(stripe).retrieve(
      binding,
      { providerPaymentId: "cs_test_purchase" } as never,
    );
    expect(result.fullCapture).toEqual({
      provider: "stripe",
      checkoutSessionId: "cs_test_purchase",
      paymentIntentId: "pi_testpurchase",
      chargeId: "ch_testpurchase",
      intentStatus: "succeeded",
      amountMinor: "9900",
      amountReceivedMinor: "9900",
      chargeAmountMinor: "9900",
      refundedMinor: "2500",
      currency: "USD",
    });
    expect(result.paidMinor).toBe("9900");
    expect(result.refundedMinor).toBe("2500");
  });

  it.each([
    ["session only", { payment_intent: null }],
    ["mismatched PaymentIntent", { payment_intent: "pi_other" }],
    ["wrong Session id", { id: "cs_test_other" }],
  ])(
    "does not project full capture for %s",
    async (_label, sessionOverride) => {
      const stripe = new StripeAdapter(config, async (url) =>
        url.includes("/checkout/sessions/")
          ? Response.json({
              id: "cs_test_purchase",
              payment_intent: "pi_testpurchase",
              amount_total: 9900,
              currency: "usd",
              status: "complete",
              payment_status: "paid",
              ...(sessionOverride as Record<string, unknown>),
            })
          : Response.json({
              id: "pi_testpurchase",
              amount: 9900,
              amount_capturable: 0,
              amount_received: 9900,
              currency: "usd",
              status: "succeeded",
              latest_charge: {
                id: "ch_testpurchase",
                amount: 9900,
                amount_refunded: 0,
                currency: "usd",
                captured: true,
                paid: true,
              },
            }),
      );
      const result = await new StripePurchasePaymentProvider(stripe).retrieve(
        binding,
        { providerPaymentId: "cs_test_purchase" } as never,
      );
      expect(result.fullCapture).toBeUndefined();
    },
  );

  it("rejects partial capture, wrong amount, wrong currency, and missing charge provenance", async () => {
    for (const override of [
      { amount_received: 9800 },
      { amount: 9800 },
      { currency: "eur" },
      { currency: null },
      { latest_charge: null },
    ]) {
      const stripe = new StripeAdapter(config, async (url) =>
        url.includes("/checkout/sessions/")
          ? Response.json({
              id: "cs_test_purchase",
              payment_intent: "pi_testpurchase",
              amount_total: 9900,
              currency: "usd",
              status: "complete",
              payment_status: "paid",
            })
          : Response.json({
              id: "pi_testpurchase",
              amount: 9900,
              amount_capturable: 0,
              amount_received: 9900,
              currency: "usd",
              status: "succeeded",
              latest_charge: {
                id: "ch_testpurchase",
                amount: 9900,
                amount_refunded: 0,
                currency: "usd",
                captured: true,
                paid: true,
              },
              ...override,
            }),
      );
      if (override.latest_charge === null) {
        await expect(
          new StripePurchasePaymentProvider(stripe).retrieve(binding, {
            providerPaymentId: "cs_test_purchase",
          } as never),
        ).rejects.toThrow();
      } else {
        const result = await new StripePurchasePaymentProvider(stripe).retrieve(
          binding,
          { providerPaymentId: "cs_test_purchase" } as never,
        );
        expect(result.fullCapture).toBeUndefined();
      }
    }
  });
});
