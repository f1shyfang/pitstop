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
export function serviceCapabilityForCli(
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

const outboundRecoveryTag: unique symbol = Symbol(
  "outbound-billing-recovery-capability",
);
export type OutboundBillingRecoveryCapability = Readonly<{
  purpose: "creative.outbound.billing.reconcile";
  [outboundRecoveryTag]: true;
}>;

function outboundRecoveryEnabled(): boolean {
  return scopes().has("creative.outbound.billing.reconcile");
}

export function assertOutboundBillingRecoveryCapability(
  capability: OutboundBillingRecoveryCapability,
): void {
  if (
    capability?.[outboundRecoveryTag] !== true ||
    capability.purpose !== "creative.outbound.billing.reconcile" ||
    !outboundRecoveryEnabled()
  )
    throw new IdentityError(
      "FORBIDDEN",
      "Outbound billing recovery is disabled.",
    );
}

export function outboundBillingRecoveryCapabilityForCli(): OutboundBillingRecoveryCapability {
  const token = process.env.INTERNAL_JOB_TOKEN;
  if (
    !token ||
    token.length < 32 ||
    token.length > 256 ||
    !/^[\x21-\x7e]+$/.test(token) ||
    !outboundRecoveryEnabled()
  )
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Outbound billing recovery is not configured.",
    );
  return {
    purpose: "creative.outbound.billing.reconcile",
    [outboundRecoveryTag]: true,
  };
}

export function requireOutboundBillingRecoveryCapability(
  request: Request,
): OutboundBillingRecoveryCapability {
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
  if (!outboundRecoveryEnabled())
    throw new IdentityError(
      "FORBIDDEN",
      "Outbound billing recovery is disabled.",
    );
  return {
    purpose: "creative.outbound.billing.reconcile",
    [outboundRecoveryTag]: true,
  };
}
export type ServiceWorkspaceContext = Readonly<{
  workspaceId: WorkspaceId;
  initiatorUserId: UserId;
  role: Role;
  service: ServiceCapability;
}>;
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
