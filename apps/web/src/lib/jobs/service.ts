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
    !capability ||
    capability[capabilityTag] !== true ||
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
export type ServiceWorkspaceContext = Readonly<{
  workspaceId: WorkspaceId;
  initiatorUserId: UserId;
  role: Role;
  service: ServiceCapability;
}>;
export function withServiceWorkspaceMutation<T>(
  capability: ServiceCapability,
  job: { workspaceId: string; initiatorUserId: string },
  required: "member" | "owner",
  run: (tx: AppTx, ctx: ServiceWorkspaceContext) => Promise<T>,
): Promise<T> {
  assertServiceCapability(capability, capability.purpose);
  return getDb().transaction(async (tx) => {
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
    return run(tx, {
      workspaceId: job.workspaceId as WorkspaceId,
      initiatorUserId: job.initiatorUserId as UserId,
      role,
      service: capability,
    });
  });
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
    return run(tx, {
      workspaceId: job.workspaceId as WorkspaceId,
      initiatorUserId: job.initiatorUserId as UserId,
      role,
      service: capability,
    });
  });
}
