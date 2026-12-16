import "server-only";
import { timingSafeEqual } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Role } from "@/lib/api/contracts";
import { IdentityError } from "@/lib/api/errors";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import { identityMemberships, identityWorkspaces } from "@/lib/db/schema";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";
export type JobPurpose =
  `${"identity" | "brand" | "intelligence" | "planning" | "creative" | "publishing" | "advertising" | "performance" | "billing" | "provisioning"}.jobs.run`;
const capabilityTag: unique symbol = Symbol("slowlane-service-capability");
export type ServiceCapability = Readonly<{
  purpose: JobPurpose;
  [capabilityTag]: true;
}>;
const scopes = () =>
  new Set(
    (process.env.INTERNAL_JOB_SCOPES ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean),
  );
function enabled(purpose: JobPurpose): boolean {
  return scopes().has(purpose);
}
export function assertServiceCapability(
  capability: ServiceCapability,
  purpose: JobPurpose,
): void {
  if (
    capability?.[capabilityTag] !== true ||
    capability.purpose !== purpose ||
    !enabled(purpose)
  )
    throw new IdentityError("FORBIDDEN", "Service purpose is disabled.");
}
export function requireServiceCapability(
  request: Request,
  purpose: JobPurpose,
): ServiceCapability {
  const token = process.env.INTERNAL_JOB_TOKEN;
  const authorization = request.headers.get("authorization") ?? "";
  const match = /^Bearer ([\x21-\x7e]{32,256})$/.exec(authorization);
  const supplied = match?.[1] ?? "";
  if (
    !token ||
    token.length < 32 ||
    token.length > 256 ||
    !/^[\x21-\x7e]+$/.test(token) ||
    !supplied ||
    token.length !== supplied.length ||
    !timingSafeEqual(Buffer.from(token), Buffer.from(supplied))
  )
    throw new IdentityError(
      "UNAUTHENTICATED",
      "Service authentication required.",
    );
  if (!enabled(purpose))
    throw new IdentityError("FORBIDDEN", "Service purpose is disabled.");
  return { purpose, [capabilityTag]: true };
}
/** Server entry points authenticate their caller before loading this capability. */
export function requireConfiguredServiceCapability(
  purpose: JobPurpose,
): ServiceCapability {
  const token = process.env.INTERNAL_JOB_TOKEN;
  if (
    !token ||
    token.length < 32 ||
    token.length > 256 ||
    !/^[\x21-\x7e]+$/.test(token) ||
    !enabled(purpose)
  )
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Service runner is not configured.",
    );
  return { purpose, [capabilityTag]: true };
}
export const serviceCapabilityForCli = requireConfiguredServiceCapability;

export type ServiceWorkspaceContext = Readonly<{
  workspaceId: WorkspaceId;
  initiatorUserId: UserId;
  role: Role;
  service: ServiceCapability;
}>;

/**
 * Immutable correlation keys for reconciling one already-created Planning effect.
 * These values are not proof that the effect or its terminal evidence exists.
 */
export type PlanningSettlementServiceLocator = Readonly<{
  workspaceId: string;
  initiatorUserId: string;
  operationId: string;
  requestId: string;
  attemptId: string;
  outboxId: string;
}>;

const settlementContextTag: unique symbol = Symbol(
  "planning-existing-effect-settlement-context",
);
export type ServiceWorkspaceSettlementContext = Readonly<{
  readonly authority: "planning-existing-effect-settlement-v1";
  readonly workspaceId: WorkspaceId;
  readonly initiatorUserId: UserId;
  readonly operationId: string;
  readonly requestId: string;
  readonly attemptId: string;
  readonly outboxId: string;
  readonly service: ServiceCapability;
  readonly [settlementContextTag]: true;
}>;

type IssuedSettlementContext = {
  readonly tx: AppTx;
  readonly capability: ServiceCapability;
  readonly locator: PlanningSettlementServiceLocator;
};
const issuedSettlementContexts = new WeakMap<
  ServiceWorkspaceSettlementContext,
  IssuedSettlementContext
>();
const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function copyAndValidateSettlementLocator(
  locator: PlanningSettlementServiceLocator,
): PlanningSettlementServiceLocator {
  const copy = {
    workspaceId: locator?.workspaceId,
    initiatorUserId: locator?.initiatorUserId,
    operationId: locator?.operationId,
    requestId: locator?.requestId,
    attemptId: locator?.attemptId,
    outboxId: locator?.outboxId,
  };
  if (
    Object.values(copy).some(
      (value) => typeof value !== "string" || !uuidPattern.test(value),
    )
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "A valid Planning settlement locator is required.",
    );
  return Object.freeze(copy);
}

/**
 * Authorizes only the workspace-scoped reconciliation of an existing effect.
 * Billing and Planning must verify the persisted operation and receipts in this
 * same transaction before any financial effect; Identity does not verify them.
 */
export async function requireServiceWorkspaceSettlementInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  locatorInput: PlanningSettlementServiceLocator,
): Promise<ServiceWorkspaceSettlementContext> {
  assertServiceCapability(capability, "planning.jobs.run");
  const locator = copyAndValidateSettlementLocator(locatorInput);
  await tx.execute(
    sql`select id from identity_workspaces where id = ${locator.workspaceId} for update`,
  );
  const [workspace] = await tx
    .select({ id: identityWorkspaces.id })
    .from(identityWorkspaces)
    .where(eq(identityWorkspaces.id, locator.workspaceId))
    .limit(1);
  if (!workspace) throw new IdentityError("NOT_FOUND", "Resource not found.");

  const context = Object.freeze({
    authority: "planning-existing-effect-settlement-v1" as const,
    workspaceId: locator.workspaceId as WorkspaceId,
    initiatorUserId: locator.initiatorUserId as UserId,
    operationId: locator.operationId,
    requestId: locator.requestId,
    attemptId: locator.attemptId,
    outboxId: locator.outboxId,
    service: capability,
    [settlementContextTag]: true as const,
  });
  issuedSettlementContexts.set(context, { tx, capability, locator });
  return context;
}

/**
 * Verifies that a settlement context came from Identity for this exact tx and
 * locator. A structurally copied, serialized, or different-tx context is rejected.
 */
export function assertServiceWorkspaceSettlementContext(
  tx: AppTx,
  context: ServiceWorkspaceSettlementContext,
  expectedLocator: PlanningSettlementServiceLocator,
): void {
  const issued = context && issuedSettlementContexts.get(context);
  if (!issued || issued.tx !== tx || context.service !== issued.capability)
    throw new IdentityError(
      "FORBIDDEN",
      "A verified Planning settlement context is required.",
    );
  assertServiceCapability(issued.capability, "planning.jobs.run");
  const expected = copyAndValidateSettlementLocator(expectedLocator);
  if (
    Object.keys(issued.locator).some(
      (key) =>
        issued.locator[key as keyof PlanningSettlementServiceLocator] !==
        expected[key as keyof PlanningSettlementServiceLocator],
    ) ||
    context.authority !== "planning-existing-effect-settlement-v1" ||
    context.workspaceId !== issued.locator.workspaceId ||
    context.initiatorUserId !== issued.locator.initiatorUserId ||
    context.operationId !== issued.locator.operationId ||
    context.requestId !== issued.locator.requestId ||
    context.attemptId !== issued.locator.attemptId ||
    context.outboxId !== issued.locator.outboxId
  )
    throw new IdentityError(
      "FORBIDDEN",
      "The Planning settlement context does not match the requested effect.",
    );
}

export async function requireServiceWorkspaceInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  job: { workspaceId: string; initiatorUserId: string },
  required: "member" | "owner",
): Promise<ServiceWorkspaceContext> {
  assertServiceCapability(capability, capability.purpose);
  await tx.execute(
    sql`select id from identity_workspaces where id = ${job.workspaceId} for update`,
  );
  const [workspace] = await tx
    .select({ ownerUserId: identityWorkspaces.ownerUserId })
    .from(identityWorkspaces)
    .where(eq(identityWorkspaces.id, job.workspaceId))
    .limit(1);
  const [membership] = await tx
    .select({ userId: identityMemberships.userId })
    .from(identityMemberships)
    .where(
      and(
        eq(identityMemberships.workspaceId, job.workspaceId),
        eq(identityMemberships.userId, job.initiatorUserId),
      ),
    )
    .limit(1);
  if (!workspace || !membership)
    throw new IdentityError("NOT_FOUND", "Resource not found.");
  const role: Role =
    workspace.ownerUserId === job.initiatorUserId ? "owner" : "member";
  if (required === "owner" && role !== "owner")
    throw new IdentityError("FORBIDDEN", "Workspace owner access required.");
  return {
    workspaceId: job.workspaceId as WorkspaceId,
    initiatorUserId: job.initiatorUserId as UserId,
    role,
    service: capability,
  };
}
export function withServiceWorkspaceMutation<T>(
  capability: ServiceCapability,
  job: { workspaceId: string; initiatorUserId: string },
  required: "member" | "owner",
  run: (tx: AppTx, ctx: ServiceWorkspaceContext) => Promise<T>,
): Promise<T> {
  assertServiceCapability(capability, capability.purpose);
  return getDb().transaction(async (tx) =>
    run(
      tx,
      await requireServiceWorkspaceInTransaction(tx, capability, job, required),
    ),
  );
}

export function tryWithServiceWorkspaceMutation<T>(
  db: AppDb,
  capability: ServiceCapability,
  job: { workspaceId: string; initiatorUserId: string },
  required: "member" | "owner",
  run: (tx: AppTx, ctx: ServiceWorkspaceContext) => Promise<T>,
): Promise<T | undefined> {
  assertServiceCapability(capability, capability.purpose);
  return db.transaction(async (tx) => {
    const [locked] = await tx
      .select({ id: identityWorkspaces.id })
      .from(identityWorkspaces)
      .where(eq(identityWorkspaces.id, job.workspaceId))
      .for("update", { skipLocked: true })
      .limit(1);
    if (!locked) return undefined;
    return run(
      tx,
      await requireServiceWorkspaceInTransaction(tx, capability, job, required),
    );
  });
}
