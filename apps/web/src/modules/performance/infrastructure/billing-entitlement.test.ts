import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { BillingError } from "@/modules/billing/domain/contracts";
import { performanceBillingEntitlement } from "./billing-entitlement";

const billing = vi.hoisted(() => ({
  resolveAuthorizedContext: vi.fn(),
  resolveServiceContext: vi.fn(),
  resolveEntitlement: vi.fn(),
  authorization: {},
}));

vi.mock("@/modules/billing/infrastructure/identity-runtime", () => ({
  createBillingIdentityRuntime: () => ({ consumer: billing }),
}));
vi.mock("@/modules/billing/application/consumer-contracts", () => ({
  resolveAnalyticsEntitlementInTransaction: billing.resolveEntitlement,
}));

const input = {
  transaction: {} as AppTx,
  workspaceId: "workspace-without-billing",
  userId: "signed-in-owner",
};

beforeEach(() => {
  vi.resetAllMocks();
  billing.resolveAuthorizedContext.mockResolvedValue({});
});

describe("Performance billing configuration failures", () => {
  it.each(["context", "entitlement"])(
    "reports unavailable billing during %s resolution as a recoverable 503",
    async (stage) => {
      const error = new BillingError(
        "CONFIGURATION_UNAVAILABLE",
        "Workspace billing is not configured.",
        true,
      );
      (stage === "context"
        ? billing.resolveAuthorizedContext
        : billing.resolveEntitlement
      ).mockRejectedValue(error);

      await expect(performanceBillingEntitlement(input)).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
        status: 503,
        message:
          "Performance is unavailable until workspace billing is configured.",
      });
    },
  );

  it("preserves authorization failures and unexpected errors", async () => {
    for (const error of [
      new BillingError("FORBIDDEN", "Permission denied."),
      new Error("Unexpected database failure"),
    ]) {
      billing.resolveAuthorizedContext.mockRejectedValue(error);
      await expect(performanceBillingEntitlement(input)).rejects.toBe(error);
    }
  });

  it("preserves the actual entitlement decision and caller transaction", async () => {
    const context = { actorId: input.userId, workspaceId: input.workspaceId };
    const decision = {
      decision: "denied",
      reason: "not_in_approved_plan",
      policyVersion: "catalog-v1",
      effectiveAt: null,
    };
    billing.resolveAuthorizedContext.mockResolvedValue(context);
    billing.resolveEntitlement.mockResolvedValue(decision);

    await expect(performanceBillingEntitlement(input)).resolves.toBe(decision);
    expect(billing.resolveEntitlement).toHaveBeenCalledWith(
      input.transaction,
      billing.authorization,
      context,
    );
  });
});
