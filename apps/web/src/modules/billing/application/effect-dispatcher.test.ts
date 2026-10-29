import { describe, expect, it, vi } from "vitest";
import { createBillingEffectHandler } from "./effect-dispatcher";
import type { ProviderEffect } from "./outbox-runner";

const effect: ProviderEffect = {
  id: "10000000-0000-4000-8000-000000000001",
  kind: "purchase_capture",
  effectKey: "purchase:operation:capture:request",
  payload: { operationId: "untrusted-payload" },
  leaseToken: "20000000-0000-4000-8000-000000000002",
  attempts: 12,
};

const dependencies = () => ({
  purchases: {
    reconcileAdmittedPurchaseCapture: vi.fn(async () => ({
      disposition: "retry" as const,
      observedEvidence: { state: "authorized" },
    })),
    captureVerifiedPurchase: vi.fn(),
  } as never,
  captureCapability: () => ({ purpose: "billing.jobs.run" }) as never,
  serviceContext: vi.fn(async () => {
    throw new Error("capture recovery must not request a member context");
  }),
  purchaseRepository: {
    transaction: vi.fn(async () => {
      throw new Error(
        "capture recovery must not reload mutable purchase rows here",
      );
    }),
  } as never,
  subscriptionCheckout: { createCheckoutEffect: vi.fn(async () => "") },
  stripeEvents: {
    processInvoiceEvent: vi.fn(async () => {}),
    processScheduledGrant: vi.fn(async () => {}),
  },
});

describe("Billing effect capture routing", () => {
  it("routes capture exclusively through lookup using the persisted outbox lease", async () => {
    const deps = dependencies();
    const handler = createBillingEffectHandler(deps);
    expect(await handler(effect)).toEqual({ disposition: "retry" });
    expect(
      (
        deps.purchases as {
          reconcileAdmittedPurchaseCapture: ReturnType<typeof vi.fn>;
        }
      ).reconcileAdmittedPurchaseCapture,
    ).toHaveBeenCalledWith(
      { purpose: "billing.jobs.run" },
      { outboxId: effect.id, leaseToken: effect.leaseToken },
    );
    expect(deps.serviceContext).not.toHaveBeenCalled();
    expect(
      (deps.purchaseRepository as { transaction: ReturnType<typeof vi.fn> })
        .transaction,
    ).not.toHaveBeenCalled();
    expect(
      (deps.purchases as { captureVerifiedPurchase: ReturnType<typeof vi.fn> })
        .captureVerifiedPurchase,
    ).not.toHaveBeenCalled();
  });

  it("returns lease loss without ordinary completion disposition", async () => {
    const deps = dependencies();
    (
      deps.purchases as {
        reconcileAdmittedPurchaseCapture: ReturnType<typeof vi.fn>;
      }
    ).reconcileAdmittedPurchaseCapture.mockResolvedValue({
      disposition: "lease_lost",
    });
    const handler = createBillingEffectHandler(deps);
    expect(await handler(effect)).toEqual({ disposition: "lease_lost" });
  });

  it("fails closed to retry when no lookup capability issuer is configured", async () => {
    const deps = dependencies();
    const handler = createBillingEffectHandler({
      ...deps,
      captureCapability: undefined,
    });
    expect(await handler(effect)).toEqual({ disposition: "retry" });
    expect(deps.serviceContext).not.toHaveBeenCalled();
  });
});
