import "server-only";
import { IdentityError } from "@/lib/api/errors";
import { resolveAnalyticsEntitlementInTransaction } from "@/modules/billing/application/consumer-contracts";
import { BillingError } from "@/modules/billing/domain/contracts";
import { createBillingIdentityRuntime } from "@/modules/billing/infrastructure/identity-runtime";
import type { PerformanceEntitlementPort } from "./identity-runtime";

/** Resolves Billing's approved analytics feature on the caller's locked AppTx. */
export const performanceBillingEntitlement: PerformanceEntitlementPort = async (
  input,
) => {
  try {
    const billing = createBillingIdentityRuntime().consumer;
    const context = input.serviceContext
      ? await billing.resolveServiceContext(
          input.transaction,
          input.serviceContext,
        )
      : await billing.resolveAuthorizedContext(input.transaction, {
          workspaceId: input.workspaceId,
          actorId: input.userId,
        });
    return await resolveAnalyticsEntitlementInTransaction(
      input.transaction,
      billing.authorization,
      context,
    );
  } catch (error) {
    if (
      error instanceof BillingError &&
      error.code === "CONFIGURATION_UNAVAILABLE"
    )
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "Performance is unavailable until workspace billing is configured.",
      );
    throw error;
  }
};
