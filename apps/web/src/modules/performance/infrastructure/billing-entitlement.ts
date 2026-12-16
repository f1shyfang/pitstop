import "server-only";
import { IdentityError } from "@/lib/api/errors";
import { resolveAnalyticsEntitlementInTransaction } from "@/modules/billing/application/consumer-contracts";
import { resolvePilotAnalyticsAccessInTransaction } from "@/modules/billing/application/pilot-analytics-access";
import { BillingError } from "@/modules/billing/domain/contracts";
import { createBillingIdentityRuntime } from "@/modules/billing/infrastructure/identity-runtime";
import { PilotPersistenceError } from "@/modules/billing/infrastructure/pilot-repository";
import type { PerformanceEntitlementPort } from "./identity-runtime";

/** Resolves enrolled pilot access, otherwise the existing approved paid Analytics feature. */
export const performanceBillingEntitlement: PerformanceEntitlementPort = async (
  input,
) => {
  try {
    const pilot = await resolvePilotAnalyticsAccessInTransaction(
      input.transaction,
      input.principal,
    );
    if (pilot.kind === "pilot") return pilot;
    const billing = createBillingIdentityRuntime().consumer;
    const context =
      input.principal.kind === "service"
        ? await billing.resolveServiceContext(
            input.transaction,
            input.principal.context,
          )
        : await billing.resolveAuthorizedContext(input.transaction, {
            workspaceId: input.principal.context.workspaceId,
            actorId: input.principal.context.actor.userId,
          });
    return await resolveAnalyticsEntitlementInTransaction(
      input.transaction,
      billing.authorization,
      context,
    );
  } catch (error) {
    if (error instanceof PilotPersistenceError)
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "Performance pilot access is unavailable.",
      );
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
