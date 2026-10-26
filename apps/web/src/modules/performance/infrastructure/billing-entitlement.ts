import "server-only";
import { resolveAnalyticsEntitlementInTransaction } from "@/modules/billing/application/consumer-contracts";
import { createBillingIdentityRuntime } from "@/modules/billing/infrastructure/identity-runtime";
import type { PerformanceEntitlementPort } from "./identity-runtime";

/** Resolves Billing's approved analytics feature on the caller's locked AppTx. */
export const performanceBillingEntitlement: PerformanceEntitlementPort = async (
  input,
) => {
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
  return resolveAnalyticsEntitlementInTransaction(
    input.transaction,
    billing.authorization,
    context,
  );
};
