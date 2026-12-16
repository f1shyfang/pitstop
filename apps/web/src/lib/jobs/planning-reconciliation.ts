import "server-only";
import { eq, sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import { identityWorkspaces } from "@/lib/db/schema";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";
import { assertServiceCapability, type ServiceCapability } from "./service";

/** Exact immutable coordinates for reconciling one existing provider effect. */
export type PlanningReconciliationLocator = Readonly<{
  workspaceId: string;
  initiatorUserId: string;
  operationId: string;
  requestId: string;
  attemptId: string;
  providerOperationId: string;
}>;

const reconciliationContextTag: unique symbol = Symbol(
  "planning-existing-effect-reconciliation-context",
);

/**
 * Narrow authority to read and reconcile one already-submitted Planning effect.
 * This context carries no membership, role, dispatch, asset, or settlement grant.
 */
export type ServiceWorkspaceReconciliationContext = Readonly<
  PlanningReconciliationLocator & {
    readonly authority: "planning-existing-effect-reconciliation-v1";
    readonly [reconciliationContextTag]: true;
  }
>;

type IssuedReconciliationContext = Readonly<{
  tx: AppTx;
  capability: ServiceCapability;
  locator: PlanningReconciliationLocator;
}>;

const issuedContexts = new WeakMap<
  ServiceWorkspaceReconciliationContext,
  IssuedReconciliationContext
>();
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function copyAndValidateLocator(
  input: PlanningReconciliationLocator,
): PlanningReconciliationLocator {
  const locator = {
    workspaceId: input?.workspaceId,
    initiatorUserId: input?.initiatorUserId,
    operationId: input?.operationId,
    requestId: input?.requestId,
    attemptId: input?.attemptId,
    providerOperationId: input?.providerOperationId,
  };
  if (
    [
      locator.workspaceId,
      locator.initiatorUserId,
      locator.operationId,
      locator.requestId,
      locator.attemptId,
    ].some((value) => typeof value !== "string" || !uuidPattern.test(value)) ||
    typeof locator.providerOperationId !== "string" ||
    locator.providerOperationId.trim().length === 0 ||
    locator.providerOperationId.length > 200
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "A valid Planning reconciliation locator is required.",
    );
  return Object.freeze(locator);
}

/**
 * Issues an exact-tuple reconciliation context after locking an existing
 * workspace in the caller's AppTx. It deliberately does not query membership;
 * callers must independently prove the persisted effect and its binding.
 */
export async function requireServiceWorkspaceReconciliationInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  locatorInput: PlanningReconciliationLocator,
): Promise<ServiceWorkspaceReconciliationContext> {
  assertServiceCapability(capability, "planning.jobs.run");
  const locator = copyAndValidateLocator(locatorInput);
  await tx.execute(
    sql`select id from identity_workspaces where id = ${locator.workspaceId} for update`,
  );
  const [workspace] = await tx
    .select({ id: identityWorkspaces.id })
    .from(identityWorkspaces)
    .where(eq(identityWorkspaces.id, locator.workspaceId as WorkspaceId))
    .limit(1);
  if (!workspace) throw new IdentityError("NOT_FOUND", "Resource not found.");

  const context = Object.freeze({
    authority: "planning-existing-effect-reconciliation-v1" as const,
    ...locator,
    workspaceId: locator.workspaceId as WorkspaceId,
    initiatorUserId: locator.initiatorUserId as UserId,
    [reconciliationContextTag]: true as const,
  });
  issuedContexts.set(context, { tx, capability, locator });
  return context;
}

/**
 * Confirms Identity issued this context for this exact AppTx and exact effect.
 * A clone, forged structure, changed locator, disabled scope, or other
 * transaction cannot reuse the issued authority.
 */
export function assertServiceWorkspaceReconciliationContext(
  tx: AppTx,
  context: ServiceWorkspaceReconciliationContext,
  expectedLocator: PlanningReconciliationLocator,
): void {
  const issued = context && issuedContexts.get(context);
  if (!issued || issued.tx !== tx)
    throw new IdentityError(
      "FORBIDDEN",
      "A verified Planning reconciliation context is required.",
    );
  assertServiceCapability(issued.capability, "planning.jobs.run");
  const expected = copyAndValidateLocator(expectedLocator);
  if (
    Object.keys(issued.locator).some(
      (key) =>
        issued.locator[key as keyof PlanningReconciliationLocator] !==
        expected[key as keyof PlanningReconciliationLocator],
    ) ||
    context.authority !== "planning-existing-effect-reconciliation-v1" ||
    context.workspaceId !== issued.locator.workspaceId ||
    context.initiatorUserId !== issued.locator.initiatorUserId ||
    context.operationId !== issued.locator.operationId ||
    context.requestId !== issued.locator.requestId ||
    context.attemptId !== issued.locator.attemptId ||
    context.providerOperationId !== issued.locator.providerOperationId
  )
    throw new IdentityError(
      "FORBIDDEN",
      "The Planning reconciliation context does not match the requested effect.",
    );
}
