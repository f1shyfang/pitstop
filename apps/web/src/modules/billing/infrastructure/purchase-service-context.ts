import "server-only";
import {
  assertServiceCapability,
  type ServiceWorkspaceContext,
} from "@/lib/jobs/service";
import type { ServiceContext } from "../domain/contracts";
import { BillingError } from "../domain/contracts";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const issued = new WeakSet<object>();

/** Call only inside a successful Identity service/workspace capability fence. */
export function issuePurchaseServiceContext(input: {
  operationId: string;
  identity: ServiceWorkspaceContext;
}): ServiceContext {
  const { identity } = input;
  if (
    !uuid.test(input.operationId) ||
    !uuid.test(identity.workspaceId) ||
    !uuid.test(identity.initiatorUserId)
  )
    throw new BillingError(
      "INVALID_INPUT",
      "Purchase service scope is invalid",
    );
  if (
    identity.service.purpose !== "billing.jobs.run" &&
    identity.service.purpose !== "provisioning.jobs.run"
  )
    throw new BillingError(
      "FORBIDDEN",
      "Purchase effect service capability is required",
    );
  if (identity.role !== "owner")
    throw new BillingError(
      "FORBIDDEN",
      "Purchase payment authority requires the current workspace owner",
    );
  assertServiceCapability(identity.service, identity.service.purpose);
  const context: ServiceContext = Object.freeze({
    principal: "provisioning",
    operationId: input.operationId,
    workspaceId: identity.workspaceId,
    initiatorUserId: identity.initiatorUserId,
    capability: "purchase-payment",
    authorization: Object.freeze({}),
  });
  issued.add(context);
  return context;
}

export function isIssuedPurchaseServiceContext(
  context: unknown,
): context is ServiceContext {
  return typeof context === "object" && context !== null && issued.has(context);
}
