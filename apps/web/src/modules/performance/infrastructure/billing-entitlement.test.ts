import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { BillingError } from "@/modules/billing/domain/contracts";
import { PilotPersistenceError } from "@/modules/billing/infrastructure/pilot-repository";
import { performanceBillingEntitlement } from "./billing-entitlement";

const billing = vi.hoisted(() => ({
  resolvePilot: vi.fn(),
  resolveAuthorizedContext: vi.fn(),
  resolveServiceContext: vi.fn(),
  resolveEntitlement: vi.fn(),
  authorization: {},
}));

vi.mock("@/modules/billing/application/pilot-analytics-access", () => ({
  resolvePilotAnalyticsAccessInTransaction: billing.resolvePilot,
}));
vi.mock("@/modules/billing/infrastructure/identity-runtime", () => ({
  createBillingIdentityRuntime: () => ({ consumer: billing }),
}));
vi.mock("@/modules/billing/application/consumer-contracts", () => ({
  resolveAnalyticsEntitlementInTransaction: billing.resolveEntitlement,
}));

const input = {
  transaction: {} as AppTx,
  principal: {
    kind: "user" as const,
    context: {
      workspaceId: "workspace-without-billing",
      actor: { userId: "signed-in-owner" },
      role: "owner",
    } as WorkspaceContext,
  },
};

beforeEach(() => {
  vi.resetAllMocks();
  billing.resolvePilot.mockResolvedValue({ kind: "not-enrolled" });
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
    const context = {
      actorId: input.principal.context.actor.userId,
      workspaceId: input.principal.context.workspaceId,
    };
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
  it.each(["allowed", "denied"] as const)(
    "keeps the authoritative pilot %s decision without commercial fallback",
    async (decision) => {
      const pilot = {
        kind: "pilot",
        decision,
        reason: decision === "allowed" ? "pilot_active" : "pilot_revoked",
        policyVersion: "mvp-free-pilot-v1@actual-hash",
        effectiveAt: null,
      };
      billing.resolvePilot.mockResolvedValue(pilot);
      await expect(performanceBillingEntitlement(input)).resolves.toBe(pilot);
      expect(billing.resolvePilot).toHaveBeenCalledWith(
        input.transaction,
        input.principal,
      );
      expect(billing.resolveAuthorizedContext).not.toHaveBeenCalled();
      expect(billing.resolveEntitlement).not.toHaveBeenCalled();
    },
  );

  it("refuses mismatched pilot policy and operational failures without paid fallback", async () => {
    billing.resolvePilot.mockRejectedValue(
      new PilotPersistenceError("PILOT_POLICY_MISMATCH", "Policy differs."),
    );
    await expect(performanceBillingEntitlement(input)).rejects.toMatchObject({
      status: 503,
      code: "PROVIDER_UNAVAILABLE",
    });
    const unexpected = new Error("unexpected grant lookup failure");
    billing.resolvePilot.mockRejectedValue(unexpected);
    await expect(performanceBillingEntitlement(input)).rejects.toBe(unexpected);
    expect(billing.resolveAuthorizedContext).not.toHaveBeenCalled();
  });
});
