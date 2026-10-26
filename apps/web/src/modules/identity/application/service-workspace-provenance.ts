import "server-only";
import { and, eq } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import { identityMemberships, identityWorkspaces } from "@/lib/db/schema";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type { UserId, WorkspaceId } from "../domain/ids";

export type ServiceWorkspaceOwnerScope = Readonly<{
  workspaceId: string;
  initiatorUserId: string;
}>;

/**
 * Persisted owner provenance observed under the caller's retained workspace
 * lock. This snapshot has no authority outside that transaction.
 */
export type ServiceWorkspaceOwnerProvenance = Readonly<{
  workspaceId: WorkspaceId;
  workspaceVersion: number;
  ownerUserId: UserId;
  initiatorUserId: UserId;
  membershipId: string;
  purpose: ServiceCapability["purpose"];
}>;

const uuidLocator = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function requireServiceOwnerProvenanceInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  scope: ServiceWorkspaceOwnerScope,
): Promise<ServiceWorkspaceOwnerProvenance> {
  if (
    !scope ||
    typeof scope.workspaceId !== "string" ||
    !uuidLocator.test(scope.workspaceId) ||
    typeof scope.initiatorUserId !== "string" ||
    !uuidLocator.test(scope.initiatorUserId)
  )
    throw new IdentityError("NOT_FOUND", "Resource not found.");

  await requireServiceWorkspaceInTransaction(tx, capability, scope, "owner");
  // Recheck after the locking/authorization query. In particular, a disabled
  // purpose during a real lock wait must not yield a provenance snapshot.
  assertServiceCapability(capability, capability.purpose);

  const [workspace] = await tx
    .select({
      id: identityWorkspaces.id,
      version: identityWorkspaces.version,
      ownerUserId: identityWorkspaces.ownerUserId,
    })
    .from(identityWorkspaces)
    .where(eq(identityWorkspaces.id, scope.workspaceId))
    .limit(1);
  const [membership] = await tx
    .select({
      id: identityMemberships.id,
      userId: identityMemberships.userId,
    })
    .from(identityMemberships)
    .where(
      and(
        eq(identityMemberships.workspaceId, scope.workspaceId),
        eq(identityMemberships.userId, scope.initiatorUserId),
      ),
    )
    .limit(1);

  if (!workspace || !membership)
    throw new IdentityError("NOT_FOUND", "Resource not found.");
  if (
    workspace.id !== scope.workspaceId ||
    workspace.ownerUserId !== scope.initiatorUserId ||
    membership.userId !== scope.initiatorUserId
  )
    throw new IdentityError("FORBIDDEN", "Workspace owner access required.");
  if (!Number.isSafeInteger(workspace.version) || workspace.version < 1)
    throw new IdentityError("NOT_FOUND", "Resource not found.");

  // This final assertion is an observation of process configuration. The
  // existing capability carries no expiry or database-versioned scope epoch.
  assertServiceCapability(capability, capability.purpose);
  return Object.freeze({
    workspaceId: workspace.id as WorkspaceId,
    workspaceVersion: workspace.version,
    ownerUserId: workspace.ownerUserId as UserId,
    initiatorUserId: membership.userId as UserId,
    membershipId: membership.id,
    purpose: capability.purpose,
  });
}
