import { describe, expect, it } from "vitest";
import { BillingError } from "../domain/contracts";
import type {
  PurchaseEvidence,
  PurchasePaymentDependencies,
  PurchasePaymentTx,
} from "./purchase-payments";
import { createPurchasePaymentActions } from "./purchase-payments";

const binding = {
  operationId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "10000000-0000-4000-8000-000000000002",
  orderId: "10000000-0000-4000-8000-000000000003",
  amountMinor: "9900",
  currency: "USD",
};
const context = {
  principal: "provisioning" as const,
  operationId: binding.operationId,
  workspaceId: binding.workspaceId,
  capability: "purchase-payment" as const,
  authorization: "service-capability",
};

function setup(
  providerState = {
    provider: "stripe",
    providerPaymentId: "pi_test_1",
    currency: "USD",
    amountMinor: "9900",
    paidMinor: "9900",
    refundedMinor: "0",
    canceled: false,
    settled: true,
  },
) {
  let evidence: PurchaseEvidence | null = null;
  let effect: { kind: string; amountMinor: string; state: string } | null =
    null;
  let checkoutUrl: string | null = null;
  let refundCapacity = true;
  const tx: PurchasePaymentTx = {
    find: async () => evidence,
    insert: async (b) =>
      (evidence = {
        ...b,
        evidenceId: "evidence-1",
        version: 1,
        state: "pending",
        paidMinor: "0",
        refundedMinor: "0",
        provider: "stripe",
        providerPaymentId: null,
        observedAt: "2026-10-24T00:00:00.000Z",
      }),
    save: async (next) => {
      evidence = next;
    },
    saveCheckout: async (_id, url) => {
      checkoutUrl = url;
    },
    checkoutUrl: async () => checkoutUrl,
    reserveEffect: async (input) => {
      if (effect)
        return effect.kind === input.kind &&
          effect.amountMinor === input.amountMinor
          ? "replay"
          : "conflict";
      effect = {
        kind: input.kind,
        amountMinor: input.amountMinor,
        state: "pending",
      };
      return "created";
    },
    effect: async () => effect,
    setEffectState: async (_id, _request, state) => {
      if (effect) effect.state = state;
    },
    reserveRefund: async () => refundCapacity,
  };
  const deps: PurchasePaymentDependencies = {
    repository: { transaction: async (_id, work) => work(tx) },
    provider: {
      createCheckout: async () => ({
        url: "https://checkout.stripe.com/c/pay/test",
        paymentId: "cs_test_1",
      }),
      retrieve: async () => providerState,
      cancel: async () => {},
      refund: async () => {},
    },
    authorize: async () => {},
    now: () => new Date("2026-10-24T00:00:00.000Z"),
  };
  return {
    actions: createPurchasePaymentActions(deps),
    setRefundCapacity: (value: boolean) => {
      refundCapacity = value;
    },
    getEvidence: () => evidence,
  };
}

describe("Provisioning purchase payment contracts", () => {
  it("binds an operation UUID immutably to order, workspace, amount, and currency", async () => {
    const { actions } = setup();
    const created = await actions.createPurchaseCheckout(context, binding);
    expect(created.checkoutUrl).toBe("https://checkout.stripe.com/c/pay/test");
    await expect(
      actions.createPurchaseCheckout(context, {
        ...binding,
        amountMinor: "10000",
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });

  it("promotes only exact full amount and currency evidence to paid", async () => {
    const partial = setup({
      provider: "stripe",
      providerPaymentId: "pi_test_1",
      currency: "USD",
      amountMinor: "9900",
      paidMinor: "9899",
      refundedMinor: "0",
      canceled: false,
      settled: true,
    });
    await partial.actions.createPurchaseCheckout(context, binding);
    expect(
      (
        await partial.actions.lookupPurchasePayment(
          context,
          binding.operationId,
        )
      ).state,
    ).toBe("unknown");
    const wrongCurrency = setup({
      provider: "stripe",
      providerPaymentId: "pi_test_1",
      currency: "EUR",
      amountMinor: "9900",
      paidMinor: "9900",
      refundedMinor: "0",
      canceled: false,
      settled: true,
    });
    await wrongCurrency.actions.createPurchaseCheckout(context, binding);
    expect(
      (
        await wrongCurrency.actions.lookupPurchasePayment(
          context,
          binding.operationId,
        )
      ).state,
    ).toBe("unknown");
    const full = setup();
    await full.actions.createPurchaseCheckout(context, binding);
    expect(
      (await full.actions.lookupPurchasePayment(context, binding.operationId))
        .state,
    ).toBe("paid");
  });

  it("does not treat cancellation of an already-paid order as a refund", async () => {
    const fixture = setup();
    await fixture.actions.createPurchaseCheckout(context, binding);
    const paid = await fixture.actions.lookupPurchasePayment(
      context,
      binding.operationId,
    );
    expect(paid.state).toBe("paid");
    await expect(
      fixture.actions.cancelPurchasePayment(context, {
        operationId: binding.operationId,
        expectedVersion: paid.version,
        requestId: "cancel-request-1",
      }),
    ).rejects.toMatchObject({ code: "RECONCILIATION_PENDING" });
  });

  it("retains refund capacity when a refund would exceed authoritative available amount", async () => {
    const fixture = setup();
    await fixture.actions.createPurchaseCheckout(context, binding);
    const paid = await fixture.actions.lookupPurchasePayment(
      context,
      binding.operationId,
    );
    fixture.setRefundCapacity(false);
    await expect(
      fixture.actions.refundPurchasePayment(context, {
        operationId: binding.operationId,
        expectedVersion: paid.version,
        requestId: "refund-request-1",
        refundMinor: "9901",
      }),
    ).rejects.toBeInstanceOf(BillingError);
  });

  it("rejects cross-capability callers before provider access", async () => {
    const fixture = setup();
    await expect(
      fixture.actions.createPurchaseCheckout(
        { ...context, capability: "other" as never },
        binding,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(fixture.getEvidence()).toBeNull();
  });
});
