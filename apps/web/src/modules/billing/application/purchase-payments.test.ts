import { afterAll, describe, expect, it } from "vitest";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { userId, workspaceId } from "@/modules/identity/domain/ids";
import { BillingError } from "../domain/contracts";
import { issuePurchaseServiceContext } from "../infrastructure/purchase-service-context";
import type {
  ProviderPurchaseState,
  PurchaseBinding,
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
const originalJobToken = process.env.INTERNAL_JOB_TOKEN;
const originalJobScopes = process.env.INTERNAL_JOB_SCOPES;
process.env.INTERNAL_JOB_TOKEN =
  "billing-purchase-fixture-token-012345678901234567890123456789";
process.env.INTERNAL_JOB_SCOPES = "billing.jobs.run";
afterAll(() => {
  if (originalJobToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
  else process.env.INTERNAL_JOB_TOKEN = originalJobToken;
  if (originalJobScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
  else process.env.INTERNAL_JOB_SCOPES = originalJobScopes;
});
const context = issuePurchaseServiceContext({
  operationId: binding.operationId,
  identity: {
    workspaceId: workspaceId(binding.workspaceId),
    initiatorUserId: userId("40000000-0000-4000-8000-000000000001"),
    role: "owner",
    service: serviceCapabilityForCli("billing.jobs.run"),
  },
});
function serviceContextFor(operationId: string, targetWorkspaceId: string) {
  return issuePurchaseServiceContext({
    operationId,
    identity: {
      workspaceId: workspaceId(targetWorkspaceId),
      initiatorUserId: userId("40000000-0000-4000-8000-000000000001"),
      role: "owner",
      service: serviceCapabilityForCli("billing.jobs.run"),
    },
  });
}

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
  failFirstCaptureSave = false,
  includeOrderAuthority = true,
) {
  let currentProviderState = providerState;
  let captureCount = 0;
  let refundCount = 0;
  let readCount = 0;
  let nowValue = new Date("2026-10-24T00:00:00.000Z");
  let evidence: PurchaseEvidence | null = null;
  let effect: {
    kind: string;
    amountMinor: string;
    state: string;
    initiatorUserId: string;
    expectedVersion: number | null;
    supplierEvidenceId: string | null;
    supplierEvidenceRevision: number | null;
    supplierEvidenceHash: string | null;
    createdAt: string;
  } | null = null;
  let checkoutUrl: string | null = null;
  let refundCapacity = true;
  let checkoutCount = 0;
  let failedCaptureSave = false;
  let lostCaptureResponse = false;
  const tx: PurchasePaymentTx = {
    appTx: {} as NonNullable<PurchasePaymentTx["appTx"]>,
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
      if (
        failFirstCaptureSave &&
        effect?.kind === "capture" &&
        !failedCaptureSave &&
        next.state === "paid"
      ) {
        failedCaptureSave = true;
        throw new Error(
          "simulated local commit failure after provider capture",
        );
      }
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
          effect.initiatorUserId === input.initiatorUserId &&
          effect.expectedVersion === (input.expectedVersion ?? null) &&
          effect.supplierEvidenceId === (input.supplierEvidenceId ?? null) &&
          effect.supplierEvidenceRevision ===
            (input.supplierEvidenceRevision ?? null) &&
          effect.supplierEvidenceHash === (input.supplierEvidenceHash ?? null)
          ? "replay"
          : "conflict";
      effect = {
        kind: input.kind,
        amountMinor: input.amountMinor,
        initiatorUserId: input.initiatorUserId,
        state: "pending",
        expectedVersion: input.expectedVersion ?? null,
        supplierEvidenceId: input.supplierEvidenceId ?? null,
        supplierEvidenceRevision: input.supplierEvidenceRevision ?? null,
        supplierEvidenceHash: input.supplierEvidenceHash ?? null,
        createdAt: "2026-10-24T00:00:00.000Z",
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
    repository: {
      transaction: async (_id, work) => {
        readCount += 1;
        return work(tx);
      },
    },
    provider: {
      createCheckout: async () => {
        checkoutCount += 1;
        return {
          url: "https://checkout.stripe.com/c/pay/test",
          paymentId: "cs_test_1",
        };
      },
      retrieve: async () => currentProviderState,
      cancel: async () => {},
      refund: async () => {
        refundCount += 1;
        return "re_fixture";
      },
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
        if (failFirstCaptureSave && !lostCaptureResponse) {
          lostCaptureResponse = true;
          throw new Error(
            "simulated lost capture response after remote success",
          );
        }
      },
    },
    authorize: async (_context, operationId, workspaceId) => {
      if (
        operationId !== binding.operationId ||
        workspaceId !== binding.workspaceId
      )
        throw new BillingError("FORBIDDEN", "Purchase is outside order origin");
    },
    ...(includeOrderAuthority
      ? {
          purchaseOrderAuthority: {
            verifyPersistedOrder: async (_tx, input) => ({
              verified: true as const,
              operationId: input.operationId,
              workspaceId: input.workspaceId,
              orderId: input.orderId,
              amountMinor: input.amountMinor,
              currency: input.currency,
            }),
          },
        }
      : {}),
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
    now: () => nowValue,
  };
  return {
    actions: createPurchasePaymentActions(deps),
    setRefundCapacity: (value: boolean) => {
      refundCapacity = value;
    },
    getEvidence: () => evidence,
    getCaptureCount: () => captureCount,
    getReadCount: () => readCount,
    setNow: (value: Date) => {
      nowValue = value;
    },
    getRefundCount: () => refundCount,
    getCheckoutCount: () => checkoutCount,
  };
}

describe("Provisioning purchase payment contracts", () => {
  it("fails closed before persisting or calling Stripe without persisted order authority", async () => {
    const unbound = setup(undefined, {}, false, false);
    await expect(
      unbound.actions.createPurchaseCheckout(context, binding),
    ).rejects.toMatchObject({ code: "CONFIGURATION_UNAVAILABLE" });
    expect(unbound.getEvidence()).toBeNull();
    expect(unbound.getCheckoutCount()).toBe(0);
  });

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

  it("rejects forged principal, operation, and workspace before exposing evidence", async () => {
    const { actions, getReadCount } = setup();
    const forged = { ...context, principal: "billing" as const };
    await expect(
      actions.lookupPurchasePayment(forged as never, binding.operationId),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const wrongOperation = serviceContextFor(
      "10000000-0000-4000-8000-000000000099",
      binding.workspaceId,
    );
    await expect(
      actions.lookupPurchasePayment(wrongOperation, binding.operationId),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    const wrongWorkspace = serviceContextFor(
      binding.operationId,
      "10000000-0000-4000-8000-000000000099",
    );
    await expect(
      actions.lookupPurchasePayment(wrongWorkspace, binding.operationId),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(getReadCount()).toBe(0);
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
    expect(paid.authorizedMinor).toBe("0");
    expect(authorized.getCaptureCount()).toBe(1);
  });

  it("recovers remote capture success after a lost response and local save failure", async () => {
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
      {},
      true,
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
        requestId: "capture-recover-1",
        supplierEvidenceId: binding.orderId,
      }),
    ).rejects.toMatchObject({ code: "RECONCILIATION_PENDING" });
    const paid = await authorized.actions.captureVerifiedPurchase(context, {
      operationId: binding.operationId,
      expectedVersion: current.version,
      requestId: "capture-recover-1",
      supplierEvidenceId: binding.orderId,
    });
    expect(paid.state).toBe("paid");
    expect(paid.paidMinor).toBe("9900");
    // A replay looks up the exact bound payment effect first, then persists the paid result.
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
    expect(current.authorizedMinor).toBe("0");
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

  it("binds a capture request replay to the original supplier evidence", async () => {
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
    await authorized.actions.captureVerifiedPurchase(context, {
      operationId: binding.operationId,
      expectedVersion: current.version,
      requestId: "capture-immutable-proof",
      supplierEvidenceId: binding.orderId,
    });
    await expect(
      authorized.actions.captureVerifiedPurchase(context, {
        operationId: binding.operationId,
        expectedVersion: current.version,
        requestId: "capture-immutable-proof",
        supplierEvidenceId: "10000000-0000-4000-8000-000000000099",
      }),
    ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    expect(authorized.getCaptureCount()).toBe(1);
  });

  it("does not use a refreshed payment observation to reset an aged refund effect", async () => {
    const paid = setup();
    await paid.actions.createPurchaseCheckout(context, binding);
    const evidence = await paid.actions.lookupPurchasePayment(
      context,
      binding.operationId,
    );
    await expect(
      paid.actions.refundPurchasePayment(context, {
        operationId: binding.operationId,
        expectedVersion: evidence.version,
        requestId: "aged-refund-replay",
        refundMinor: "100",
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError &&
        error.code === "RECONCILIATION_PENDING",
    );
    paid.setNow(new Date("2026-10-25T01:00:00.000Z"));
    await paid.actions.lookupPurchasePayment(context, binding.operationId);
    const agedRetry = paid.actions.refundPurchasePayment(context, {
      operationId: binding.operationId,
      expectedVersion: evidence.version,
      requestId: "aged-refund-replay",
      refundMinor: "100",
    });
    await expect(agedRetry).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError &&
        error.code === "RECONCILIATION_PENDING",
    );
    expect(paid.getRefundCount()).toBe(1);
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

  it("requires enabled Billing capability and explicit full capture proof for terminal reconciliation", async () => {
    const persisted: PurchaseEvidence = {
      ...binding,
      initiatorUserId: "40000000-0000-4000-8000-000000000001",
      evidenceId: "50000000-0000-4000-8000-000000000001",
      version: 7,
      state: "unknown",
      paidMinor: "0",
      authorizedMinor: "0",
      authorizationExpiresAt: null,
      refundedMinor: "0",
      provider: "stripe",
      providerPaymentId: "cs_test_reconcile",
      observedAt: "2026-10-24T00:00:00.000Z",
    };
    let includeProof = true;
    let retrieveCount = 0;
    const repository = {
      transaction: async () => {
        throw new Error("ordinary context repository path must not be used");
      },
      reconcileAdmittedPurchaseCapture: async (input: {
        observe: (
          binding: PurchaseBinding,
          evidence: PurchaseEvidence,
        ) => Promise<{
          evidence?: PurchaseEvidence;
          fullCapture?: NonNullable<ProviderPurchaseState["fullCapture"]>;
        }>;
      }) => {
        const observation = await input.observe(binding, persisted);
        if (!observation.fullCapture)
          return {
            disposition: "retry" as const,
            observedEvidence: observation.evidence,
          };
        return {
          disposition: "committed_completed" as const,
          evidence: observation.evidence as PurchaseEvidence,
        };
      },
    };
    const actions = createPurchasePaymentActions({
      repository,
      provider: {
        createCheckout: async () => ({ url: "", paymentId: null }),
        retrieve: async () => {
          retrieveCount += 1;
          return {
            provider: "stripe",
            providerPaymentId: "cs_test_reconcile",
            currency: "USD",
            amountMinor: "9900",
            paidMinor: "9900",
            authorizedMinor: "0",
            authorizationExpiresAt: null,
            authorizationValid: false,
            refundedMinor: "0",
            canceled: false,
            settled: true,
            ...(includeProof
              ? {
                  fullCapture: {
                    provider: "stripe" as const,
                    checkoutSessionId: "cs_test_reconcile",
                    paymentIntentId: "pi_reconcile",
                    chargeId: "ch_reconcile",
                    intentStatus: "succeeded" as const,
                    amountMinor: "9900",
                    amountReceivedMinor: "9900",
                    chargeAmountMinor: "9900",
                    refundedMinor: "0",
                    currency: "USD",
                  },
                }
              : {}),
          };
        },
        cancel: async () => {},
        refund: async () => "re_fixture",
        capture: async () => {},
      },
      authorize: async () => {},
    });
    const capability = serviceCapabilityForCli("billing.jobs.run");
    const reconciled = await actions.reconcileAdmittedPurchaseCapture(
      capability,
      {
        outboxId: "60000000-0000-4000-8000-000000000001",
        leaseToken: "70000000-0000-4000-8000-000000000001",
      },
    );
    expect(reconciled.disposition).toBe("committed_completed");
    expect(retrieveCount).toBe(1);
    includeProof = false;
    const unresolved = await actions.reconcileAdmittedPurchaseCapture(
      capability,
      {
        outboxId: "60000000-0000-4000-8000-000000000001",
        leaseToken: "70000000-0000-4000-8000-000000000001",
      },
    );
    expect(unresolved.disposition).toBe("retry");
    expect(retrieveCount).toBe(2);
    await expect(
      actions.reconcileAdmittedPurchaseCapture(
        { purpose: "billing.jobs.run" } as never,
        {
          outboxId: "60000000-0000-4000-8000-000000000001",
          leaseToken: "70000000-0000-4000-8000-000000000001",
        },
      ),
    ).rejects.toThrow();
    expect(retrieveCount).toBe(2);
  });
});
