import { describe, expect, it } from "vitest";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { userId, workspaceId } from "@/modules/identity/domain/ids";
import { BillingError } from "../domain/contracts";
import { issuePurchaseServiceContext } from "../infrastructure/purchase-service-context";
import type {
  ProviderPurchaseState,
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
process.env.INTERNAL_JOB_TOKEN = "billing-test-only-token";
process.env.INTERNAL_JOB_SCOPES = "billing.jobs.run";
const context = issuePurchaseServiceContext({
  operationId: binding.operationId,
  identity: {
    workspaceId: workspaceId(binding.workspaceId),
    initiatorUserId: userId("40000000-0000-4000-8000-000000000001"),
    role: "owner",
    service: serviceCapabilityForCli("billing.jobs.run"),
  },
});

function setup(
  providerState: ProviderPurchaseState = {
    provider: "stripe",
    providerPaymentId: "pi_test_1",
    currency: "USD",
    amountMinor: "9900",
    paidMinor: "9900",
    authorizedMinor: "0",
    authorizationExpiresAt: null,
    authorizationValid: false,
    refundedMinor: "0",
    canceled: false,
    settled: true,
  },
  proofOverride: Record<string, unknown> = {},
) {
  let currentProviderState = providerState;
  let captureCount = 0;
  let evidence: PurchaseEvidence | null = null;
  let effect: {
    kind: string;
    amountMinor: string;
    state: string;
    initiatorUserId: string;
  } | null = null;
  let checkoutUrl: string | null = null;
  let refundCapacity = true;
  const tx: PurchasePaymentTx = {
    find: async () => evidence,
    insert: async (b, initiatorUserId) =>
      (evidence = {
        ...b,
        initiatorUserId,
        evidenceId: "evidence-1",
        version: 1,
        state: "pending",
        paidMinor: "0",
        authorizedMinor: "0",
        authorizationExpiresAt: null,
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
          effect.amountMinor === input.amountMinor &&
          effect.initiatorUserId === input.initiatorUserId
          ? "replay"
          : "conflict";
      effect = {
        kind: input.kind,
        amountMinor: input.amountMinor,
        initiatorUserId: input.initiatorUserId,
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
      retrieve: async () => currentProviderState,
      cancel: async () => {},
      refund: async () => "re_fixture",
      capture: async () => {
        captureCount += 1;
        currentProviderState = {
          ...currentProviderState,
          paidMinor: "9900",
          authorizedMinor: "0",
          authorizationValid: false,
          authorizationExpiresAt: null,
          settled: true,
        };
      },
    },
    authorize: async () => {},
    supplierEvidence: {
      verifyDeliveredOrder: async (_tx, input) =>
        ({
          verified: true as const,
          ...input,
          revision: 3,
          deliveredAt: "2026-10-23T00:00:00.000Z",
          ...proofOverride,
        }) as never,
    },
    now: () => new Date("2026-10-24T00:00:00.000Z"),
  };
  return {
    actions: createPurchasePaymentActions(deps),
    setRefundCapacity: (value: boolean) => {
      refundCapacity = value;
    },
    getEvidence: () => evidence,
    getCaptureCount: () => captureCount,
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
      authorizedMinor: "0",
      authorizationExpiresAt: null,
      authorizationValid: false,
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
      authorizedMinor: "0",
      authorizationExpiresAt: null,
      authorizationValid: false,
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

  it("captures only a current full manual authorization after matching supplier delivery proof", async () => {
    const authorized = setup({
      provider: "stripe",
      providerPaymentId: "cs_test_1",
      currency: "USD",
      amountMinor: "9900",
      paidMinor: "0",
      authorizedMinor: "9900",
      authorizationExpiresAt: "2026-10-25T00:00:00.000Z",
      authorizationValid: true,
      refundedMinor: "0",
      canceled: false,
      settled: false,
    });
    await authorized.actions.createPurchaseCheckout(context, binding);
    const current = await authorized.actions.lookupPurchasePayment(
      context,
      binding.operationId,
    );
    expect(current.state).toBe("authorized");
    const paid = await authorized.actions.captureVerifiedPurchase(context, {
      operationId: binding.operationId,
      expectedVersion: current.version,
      requestId: "capture-request-1",
      supplierEvidenceId: binding.orderId,
    });
    expect(paid.state).toBe("paid");
    expect(paid.paidMinor).toBe(binding.amountMinor);
    expect(authorized.getCaptureCount()).toBe(1);
  });

  it("keeps partial or mismatched authorization from capture", async () => {
    const partial = setup({
      provider: "stripe",
      providerPaymentId: "cs_test_1",
      currency: "USD",
      amountMinor: "9900",
      paidMinor: "0",
      authorizedMinor: "9800",
      authorizationExpiresAt: "2026-10-25T00:00:00.000Z",
      authorizationValid: false,
      refundedMinor: "0",
      canceled: false,
      settled: false,
    });
    await partial.actions.createPurchaseCheckout(context, binding);
    const current = await partial.actions.lookupPurchasePayment(
      context,
      binding.operationId,
    );
    expect(current.state).toBe("unknown");
    await expect(
      partial.actions.captureVerifiedPurchase(context, {
        operationId: binding.operationId,
        expectedVersion: current.version,
        requestId: "capture-request-2",
        supplierEvidenceId: binding.orderId,
      }),
    ).rejects.toMatchObject({ code: "RECONCILIATION_PENDING" });
    expect(partial.getCaptureCount()).toBe(0);
  });

  it("rejects supplier evidence for another order before reserving capture", async () => {
    const authorized = setup(
      {
        provider: "stripe",
        providerPaymentId: "cs_test_1",
        currency: "USD",
        amountMinor: "9900",
        paidMinor: "0",
        authorizedMinor: "9900",
        authorizationExpiresAt: "2026-10-25T00:00:00.000Z",
        authorizationValid: true,
        refundedMinor: "0",
        canceled: false,
        settled: false,
      },
      { orderId: "10000000-0000-4000-8000-000000000099" },
    );
    await authorized.actions.createPurchaseCheckout(context, binding);
    const current = await authorized.actions.lookupPurchasePayment(
      context,
      binding.operationId,
    );
    await expect(
      authorized.actions.captureVerifiedPurchase(context, {
        operationId: binding.operationId,
        expectedVersion: current.version,
        requestId: "capture-request-3",
        supplierEvidenceId: binding.orderId,
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(authorized.getCaptureCount()).toBe(0);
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
