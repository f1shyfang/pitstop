import "server-only";
import { memberships, workspaces } from "@repo/datasets-infrastructure/schema";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { IdentityError, notFound } from "@/lib/api/errors";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import { users } from "@/lib/db/schema";
import { identityDatasetBindings as bindings } from "../infrastructure/dataset-bindings-schema";

registerAuditActions("identity", {
  "dataset_binding.updated": {
    targetType: "workspace",
    metadata: {
      version: { kind: "integer", min: 1, max: 2147483647 },
      enabled: { kind: "boolean" },
      dataset_workspace_id: { kind: "uuid" },
    },
  },
});
export const bindDatasetSchema = z.strictObject({
  datasetWorkspaceId: z.uuid(),
  expectedVersion: z.number().int().min(0).max(2147483646),
  enabled: z.boolean(),
});

async function datasetScope(
  tx: AppTx,
  actor: Actor,
  datasetWorkspaceId: string,
  owner: boolean,
) {
  const [mapped] = await tx
    .select({ clerkId: users.clerkUserId })
    .from(users)
    .where(eq(users.id, actor.userId));
  if (!mapped?.clerkId || mapped.clerkId !== actor.clerkUserId)
    throw notFound();
  // Dataset's membership/permission commands also lock this workspace first.
  await tx.execute(
    sql`select id from dataset_workspaces where id=${datasetWorkspaceId} for update`,
  );
  const [workspace] = await tx
    .select()
    .from(workspaces)
    .where(eq(workspaces.id, datasetWorkspaceId));
  const [member] = await tx
    .select()
    .from(memberships)
    .where(
      and(
        eq(memberships.workspaceId, datasetWorkspaceId),
        eq(memberships.userId, mapped.clerkId),
      ),
    );
  if (!workspace?.enabled || !member?.enabled) throw notFound();
  if (owner && member.role !== "administrator")
    throw new IdentityError(
      "FORBIDDEN",
      "Dataset administrator access required.",
    );
  if (!["consumer", "curator", "administrator"].includes(member.role))
    throw notFound();
  return member;
}

export async function bindDatasetWorkspaceWithDb(
  db: AppDb,
  actor: Actor,
  workspaceId: string,
  raw: z.infer<typeof bindDatasetSchema>,
) {
  const input = bindDatasetSchema.parse(raw);
  return db.transaction(async (tx) => {
    const scope = await requireWorkspaceInTransaction(
      tx,
      actor,
      workspaceId,
      "owner",
    );
    const [old] = await tx
      .select()
      .from(bindings)
      .where(eq(bindings.workspaceId, scope.workspaceId));
    // Stable global order for a rebind: Identity workspace, sorted old/new
    // Dataset workspaces. All competing bindings lock the same Dataset row.
    const targets = [
      ...new Set(
        [old?.datasetWorkspaceId, input.datasetWorkspaceId].filter(
          (id): id is string => !!id,
        ),
      ),
    ].sort();
    for (const target of targets)
      await tx.execute(
        sql`select id from dataset_workspaces where id=${target} for update`,
      );
    // Revocation is always allowed to the Identity owner. Granting/rebinding
    // still requires administrator authority in the destination Dataset scope.
    const revoking =
      !!old &&
      !input.enabled &&
      old.datasetWorkspaceId === input.datasetWorkspaceId;
    if (!revoking)
      await datasetScope(tx, actor, input.datasetWorkspaceId, true);
    if ((old?.version ?? 0) !== input.expectedVersion)
      throw new IdentityError("CONFLICT", "Workspace binding changed.");
    if (input.enabled) {
      const [other] = await tx
        .select()
        .from(bindings)
        .where(
          and(
            eq(bindings.datasetWorkspaceId, input.datasetWorkspaceId),
            eq(bindings.enabled, true),
          ),
        );
      if (other && other.workspaceId !== scope.workspaceId)
        throw new IdentityError(
          "CONFLICT",
          "Dataset workspace already has an active binding.",
        );
    }
    const version = (old?.version ?? 0) + 1;
    const value = {
      datasetWorkspaceId: input.datasetWorkspaceId,
      enabled: input.enabled,
      version,
      approvedBy: actor.userId,
      updatedAt: new Date(),
    };
    const [saved] = await tx
      .insert(bindings)
      .values({ workspaceId: scope.workspaceId, ...value })
      .onConflictDoUpdate({ target: bindings.workspaceId, set: value })
      .returning();
    await appendAudit(tx, {
      workspaceId: scope.workspaceId,
      actorUserId: actor.userId,
      actorKind: "user",
      action: "identity.dataset_binding.updated",
      targetType: "workspace",
      targetId: scope.workspaceId,
      metadata: {
        version,
        enabled: input.enabled,
        dataset_workspace_id: input.datasetWorkspaceId,
      },
    });
    return {
      workspaceId: saved.workspaceId,
      datasetWorkspaceId: saved.datasetWorkspaceId,
      enabled: saved.enabled,
      version: saved.version,
    };
  });
}
export const bindDatasetWorkspace = (
  actor: Actor,
  workspace: string,
  input: z.infer<typeof bindDatasetSchema>,
) => bindDatasetWorkspaceWithDb(getDb(), actor, workspace, input);

// The caller supplies the real Identity AppTx and holds it for subsequent reads.
// Never translate workspace names, IDs or caller roles into authority.
export async function resolveDatasetBindingInTransaction(
  tx: AppTx,
  actor: Actor,
  workspaceId: string,
) {
  const scope = await requireWorkspaceInTransaction(
    tx,
    actor,
    workspaceId,
    "member",
  );
  const [binding] = await tx
    .select()
    .from(bindings)
    .where(eq(bindings.workspaceId, scope.workspaceId));
  if (!binding?.enabled) throw notFound();
  const membership = await datasetScope(
    tx,
    actor,
    binding.datasetWorkspaceId,
    false,
  );
  return {
    workspaceId: scope.workspaceId,
    actorId: actor.userId,
    datasetWorkspaceId: binding.datasetWorkspaceId,
    bindingVersion: binding.version,
    datasetRole: membership.role,
    membershipVersion: membership.version,
  };
}
