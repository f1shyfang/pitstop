import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
} from "@/lib/jobs/service";
import type {
  SocialIdentity,
  SocialPermission,
} from "@/modules/creative/social-posts/application/ports";
import {
  type SocialScope,
  socialGrantChangeSchema,
} from "@/modules/creative/social-posts/domain/contracts";
import { workspaceId } from "../domain/ids";
import { resolveDatasetBindingInTransaction } from "./dataset-bindings";

registerAuditActions("identity", {
  "social_permissions.changed": {
    targetType: "member",
    metadata: {
      read: { kind: "boolean" },
      write: { kind: "boolean" },
      generate: { kind: "boolean" },
      version: { kind: "integer", min: 1, max: 2147483647 },
    },
  },
});

// The Identity workspace guard must be held first. A removed and re-added
// member has a different membership ID even when the user ID is unchanged.
async function mapping(tx: AppTx, workspace: string, actorId: string) {
  const [row] = await tx.execute<{ membershipId: string; clerkId: string }>(sql`
    SELECT m.id AS "membershipId", u.clerk_user_id AS "clerkId"
      FROM identity_memberships m JOIN users u ON u.id = m.user_id
     WHERE m.workspace_id = ${workspace} AND m.user_id = ${actorId}
     FOR SHARE OF m, u`);
  if (!row?.clerkId?.trim()) throw notFound();
  return row;
}

// A replaced Clerk mapping invalidates prior rights but keeps the row version.
async function currentGrants(
  tx: AppTx,
  workspaceId: string,
  actorId: string,
  clerkId: string,
) {
  const [grant] = await tx.execute<{
    read: boolean;
    write: boolean;
    generate: boolean;
    version: number;
  }>(sql`
    SELECT can_read AND clerk_user_id = ${clerkId} AS "read",
           can_write AND clerk_user_id = ${clerkId} AS "write",
           can_generate AND clerk_user_id = ${clerkId} AS "generate", version
      FROM creative_social_permissions
     WHERE workspace_id = ${workspaceId} AND actor_id = ${actorId}
     FOR SHARE`);
  return grant ?? { read: false, write: false, generate: false, version: 0 };
}

async function requireGrant(
  tx: AppTx,
  workspace: string,
  actorId: string,
  clerkId: string,
  ...permissions: Exclude<SocialPermission, "manage_grants">[]
) {
  const grant = await currentGrants(tx, workspace, actorId, clerkId);
  if (permissions.some((permission) => grant[permission] !== true))
    throw new IdentityError("FORBIDDEN", "Social permission required.");
  return grant.version;
}

const operation = z.strictObject({
  workspaceId: z.uuid(),
  actorId: z.uuid(),
  operationId: z.uuid(),
});

async function requireSocialGrant(
  tx: AppTx,
  { actor, workspaceId }: SocialScope,
  permission: SocialPermission,
) {
  if (!actor?.sessionId || !actor.clerkUserId)
    throw new IdentityError("UNAUTHENTICATED", "Sign in to continue.");
  await requireWorkspaceInTransaction(
    tx,
    actor,
    workspaceId,
    permission === "manage_grants" ? "owner" : "member",
  );
  const { clerkId } = await mapping(tx, workspaceId, actor.userId);
  if (clerkId !== actor.clerkUserId) throw notFound();
  if (permission !== "manage_grants")
    await requireGrant(tx, workspaceId, actor.userId, clerkId, permission);
}

// Removal of saved content does not consume Dataset evidence. Keep this
// guard separate so it can never issue a Dataset-backed SocialAccess.
export async function authorizeSocialRetirement(tx: AppTx, scope: SocialScope) {
  await requireSocialGrant(tx, scope, "write");
}

export const socialIdentity: SocialIdentity = {
  async authorize(tx, { actor, workspaceId }, permission) {
    await requireSocialGrant(tx, { actor, workspaceId }, permission);
    const { datasetWorkspaceId, bindingVersion, membershipVersion } =
      await resolveDatasetBindingInTransaction(tx, actor, workspaceId);
    return {
      actor,
      workspaceId,
      datasetWorkspaceId,
      bindingVersion,
      membershipVersion,
      permission,
    };
  },

  async authorizeDispatch(tx, service, input) {
    assertServiceCapability(service, "creative.jobs.run");
    const parsed = operation.safeParse(input);
    if (!parsed.success)
      throw new IdentityError("VALIDATION_ERROR", "Invalid social operation.");
    const { workspaceId, actorId, operationId } = parsed.data;
    await requireServiceWorkspaceInTransaction(
      tx,
      service,
      { workspaceId, initiatorUserId: actorId },
      "member",
    );
    const { clerkId, membershipId } = await mapping(tx, workspaceId, actorId);
    // A legacy job may have been admitted with a generate-only grant. Reject
    // that initiator before entering the worker's workspace readiness check.
    const version = await requireGrant(
      tx,
      workspaceId,
      actorId,
      clerkId,
      "generate",
      "read",
    );

    // Workers have no interactive Actor. Follow the same binding, allowed roles
    // and Dataset workspace guard as resolveDatasetBindingInTransaction.
    const [binding] = await tx.execute<{
      datasetWorkspaceId: string;
      bindingVersion: number;
    }>(sql`
      SELECT dataset_workspace_id AS "datasetWorkspaceId", version AS "bindingVersion"
        FROM identity_dataset_bindings
       WHERE workspace_id = ${workspaceId} AND enabled FOR SHARE`);
    if (!binding) throw notFound();
    const [dataset] = await tx.execute(sql`
      SELECT id FROM dataset_workspaces
       WHERE id = ${binding.datasetWorkspaceId} AND enabled FOR UPDATE`);
    if (!dataset) throw notFound();
    const [member] = await tx.execute<{ version: number }>(sql`
      SELECT version FROM dataset_memberships
       WHERE workspace_id = ${binding.datasetWorkspaceId} AND user_id = ${clerkId}
         AND enabled AND role IN ('consumer', 'curator', 'administrator') FOR SHARE`);
    if (!member) throw notFound();

    // The locator alone cannot authorize a job. Read only its identity under
    // the workspace guard. Creative fences lease, hold and version at intent
    // after acquiring Brand and Dataset source guards in the same transaction.
    const [job] = await tx.execute(sql`
      SELECT 1 FROM creative_social_text_operations o
        JOIN creative_social_operation_bindings b USING (workspace_id, actor_id, operation_id, reservation_id)
       WHERE o.workspace_id = ${workspaceId} AND o.actor_id = ${actorId}
         AND o.operation_id = ${operationId}
         AND b.clerk_user_id = ${clerkId} AND b.membership_id = ${membershipId}
         AND b.dataset_workspace_id = ${binding.datasetWorkspaceId}
         AND b.binding_version = ${binding.bindingVersion}
         AND b.membership_version = ${member.version} AND b.permission_version = ${version}
         AND b.input_hash = o.request->>'inputHash'
         AND o.operation_id = o.request->>'operationId'
         AND b."use" = o.request->>'use'
         AND coalesce(b.target,'null'::jsonb) = o.request->'target'
         AND b.context_id = o.request->>'contextId' AND b.purpose = o.request->>'purpose'
         AND o.state->>'phase' IN ('queued','generating','validating')
         AND (o.state->>'deadline')::bigint > extract(epoch FROM clock_timestamp()) * 1000`);
    if (!job) throw notFound();
    return {
      ...parsed.data,
      ...binding,
      membershipVersion: member.version,
      permission: "generate",
    };
  },
};

// Return only the effective flags and the version needed for the next CAS.
export async function readSocialPermissionsInTransaction(
  tx: AppTx,
  scope: SocialScope,
  actorId: string,
) {
  const { workspaceId } = await socialIdentity.authorize(
    tx,
    scope,
    "manage_grants",
  );
  const { clerkId } = await mapping(tx, workspaceId, actorId);
  return currentGrants(tx, workspaceId, actorId, clerkId);
}

export async function setSocialPermissionsInTransaction(
  tx: AppTx,
  scope: SocialScope,
  input: z.input<typeof socialGrantChangeSchema>,
) {
  const parsed = socialGrantChangeSchema.safeParse(input);
  if (!parsed.success)
    throw new IdentityError("VALIDATION_ERROR", "Invalid social permissions.");
  const { actor, workspaceId: workspace } = await socialIdentity.authorize(
    tx,
    scope,
    "manage_grants",
  );
  const { actorId, expectedVersion, read, write, generate } = parsed.data;
  const { clerkId, membershipId } = await mapping(tx, workspace, actorId);
  const [saved] = await tx.execute<{ version: number }>(
    expectedVersion === 0
      ? sql`INSERT INTO creative_social_permissions
        (workspace_id, actor_id, clerk_user_id, can_read, can_write, can_generate)
        VALUES (${workspace}, ${actorId}, ${clerkId}, ${read}, ${write}, ${generate})
        ON CONFLICT (workspace_id, actor_id) DO NOTHING RETURNING version`
      : sql`UPDATE creative_social_permissions
           SET clerk_user_id = ${clerkId}, can_read = ${read}, can_write = ${write},
               can_generate = ${generate}, version = version + 1
         WHERE workspace_id = ${workspace} AND actor_id = ${actorId}
           AND version = ${expectedVersion} RETURNING version`,
  );
  if (!saved) throw conflict("Social permissions changed.");
  await appendAudit(tx, {
    workspaceId: workspaceId(workspace),
    actorKind: "user",
    actorUserId: actor.userId,
    action: "identity.social_permissions.changed",
    targetType: "member",
    targetId: membershipId,
    metadata: { read, write, generate, version: saved.version },
  });
  return { version: saved.version };
}
