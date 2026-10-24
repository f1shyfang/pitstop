import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { IdentityError, notFound } from "@/lib/api/errors";
import { appendAudit } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import {
  identityAuditEvents,
  identityMemberships,
  identityWorkspaces,
  users,
} from "@/lib/db/schema";
import { userId } from "@/modules/identity/domain/ids";
export async function getWorkspace(actor: Actor, id: string) {
  const [row] = await getDb()
    .select({
      id: identityWorkspaces.id,
      name: identityWorkspaces.name,
      owner: identityWorkspaces.ownerUserId,
      version: identityWorkspaces.version,
      joinedAt: identityMemberships.joinedAt,
    })
    .from(identityMemberships)
    .innerJoin(
      identityWorkspaces,
      eq(identityWorkspaces.id, identityMemberships.workspaceId),
    )
    .where(
      and(
        eq(identityMemberships.workspaceId, id),
        eq(identityMemberships.userId, actor.userId),
      ),
    )
    .limit(1);
  if (!row) throw notFound();
  return {
    workspace: {
      id: row.id,
      name: row.name,
      role: row.owner === actor.userId ? "owner" : "member",
      joinedAt: row.joinedAt.toISOString(),
    },
    version: row.version,
  };
}
export async function renameWorkspace(
  actor: Actor,
  id: string,
  input: { name: string; version: number },
) {
  const name = input.name.trim().normalize("NFC");
  if (
    !name ||
    [...name].length > 80 ||
    [...name].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Workspace name must contain 1–80 visible characters.",
    );
  return withWorkspaceMutation(actor, id, "owner", async (tx, ctx) => {
    const [row] = await tx
      .update(identityWorkspaces)
      .set({ name, version: input.version + 1, updatedAt: new Date() })
      .where(
        and(
          eq(identityWorkspaces.id, id),
          eq(identityWorkspaces.version, input.version),
        ),
      )
      .returning();
    if (!row)
      throw new IdentityError(
        "CONFLICT",
        "Workspace changed. Refresh and try again.",
      );
    await appendAudit(tx, {
      workspaceId: ctx.workspaceId,
      actorUserId: userId(actor.userId),
      actorKind: "user",
      action: "identity.workspace.renamed",
      targetType: "workspace",
      targetId: id,
      metadata: { fields: ["name"] },
    });
    return {
      workspace: {
        id: row.id,
        name: row.name,
        role: "owner" as const,
        joinedAt: row.createdAt.toISOString(),
      },
      version: row.version,
    };
  });
}
export async function listMembers(actor: Actor, id: string) {
  return getDb().transaction(async (tx) => {
    const exists = await tx.execute(
      sql`select w.id from identity_workspaces w join identity_memberships m on m.workspace_id=w.id where w.id=${id} and m.user_id=${actor.userId} limit 1`,
    );
    if (![...exists].length) throw notFound();
    const rows = await tx
      .select({
        userId: users.id,
        displayName: users.displayName,
        email: users.email,
        owner: identityWorkspaces.ownerUserId,
        joinedAt: identityMemberships.joinedAt,
      })
      .from(identityMemberships)
      .innerJoin(users, eq(users.id, identityMemberships.userId))
      .innerJoin(
        identityWorkspaces,
        eq(identityWorkspaces.id, identityMemberships.workspaceId),
      )
      .where(eq(identityMemberships.workspaceId, id))
      .orderBy(asc(identityMemberships.joinedAt), asc(identityMemberships.id))
      .limit(100);
    return {
      items: rows.map((r) => ({
        id: r.userId,
        userId: r.userId,
        displayName: r.displayName,
        email: r.email,
        role: r.owner === r.userId ? "owner" : "member",
        joinedAt: r.joinedAt.toISOString(),
      })),
      nextCursor: null,
    };
  });
}
export async function removeMember(actor: Actor, id: string, target: string) {
  return withWorkspaceMutation(actor, id, "owner", async (tx, ctx) => {
    if (target === actor.userId)
      throw new IdentityError(
        "CONFLICT",
        "The owner cannot be removed from their workspace.",
      );
    const [ws] = await tx
      .select({ owner: identityWorkspaces.ownerUserId })
      .from(identityWorkspaces)
      .where(eq(identityWorkspaces.id, id))
      .limit(1);
    if (!ws) throw notFound();
    const [membership] = await tx
      .select({ id: identityMemberships.id })
      .from(identityMemberships)
      .where(
        and(
          eq(identityMemberships.workspaceId, id),
          eq(identityMemberships.userId, target),
        ),
      )
      .limit(1);
    if (!membership) return { removed: false };
    await tx
      .delete(identityMemberships)
      .where(eq(identityMemberships.id, membership.id));
    await appendAudit(tx, {
      workspaceId: ctx.workspaceId,
      actorUserId: userId(actor.userId),
      actorKind: "user",
      action: "identity.member.removed",
      targetType: "member",
      targetId: target,
      metadata: {},
    });
    return { removed: true };
  });
}
export async function leaveWorkspace(actor: Actor, id: string) {
  return withWorkspaceMutation(actor, id, "member", async (tx, ctx) => {
    if (ctx.role === "owner")
      throw new IdentityError(
        "CONFLICT",
        "Transfer ownership before leaving this workspace.",
      );
    const [membership] = await tx
      .select({ id: identityMemberships.id })
      .from(identityMemberships)
      .where(
        and(
          eq(identityMemberships.workspaceId, id),
          eq(identityMemberships.userId, actor.userId),
        ),
      )
      .limit(1);
    if (!membership) return { left: false };
    await tx
      .delete(identityMemberships)
      .where(eq(identityMemberships.id, membership.id));
    await appendAudit(tx, {
      workspaceId: ctx.workspaceId,
      actorUserId: userId(actor.userId),
      actorKind: "user",
      action: "identity.member.left",
      targetType: "member",
      targetId: actor.userId,
      metadata: {},
    });
    return { left: true };
  });
}
export async function transferOwnership(
  actor: Actor,
  id: string,
  target: string,
  version: number,
) {
  return withWorkspaceMutation(actor, id, "owner", async (tx, ctx) => {
    const [ws] = await tx
      .select()
      .from(identityWorkspaces)
      .where(eq(identityWorkspaces.id, id))
      .limit(1);
    if (!ws) throw notFound();
    if (ws.version !== version)
      throw new IdentityError(
        "CONFLICT",
        "Workspace changed. Refresh and try again.",
      );
    const [targetMembership] = await tx
      .select({ id: identityMemberships.id })
      .from(identityMemberships)
      .where(
        and(
          eq(identityMemberships.workspaceId, id),
          eq(identityMemberships.userId, target),
        ),
      )
      .limit(1);
    if (!targetMembership)
      throw new IdentityError("NOT_FOUND", "Workspace member not found.");
    if (target === actor.userId)
      return { workspaceId: id, ownerUserId: target, version };
    const [updated] = await tx
      .update(identityWorkspaces)
      .set({ ownerUserId: target, version: version + 1, updatedAt: new Date() })
      .where(
        and(
          eq(identityWorkspaces.id, id),
          eq(identityWorkspaces.version, version),
        ),
      )
      .returning();
    if (!updated)
      throw new IdentityError(
        "CONFLICT",
        "Workspace changed. Refresh and try again.",
      );
    await appendAudit(tx, {
      workspaceId: ctx.workspaceId,
      actorUserId: userId(actor.userId),
      actorKind: "user",
      action: "identity.ownership.transferred",
      targetType: "workspace",
      targetId: id,
      metadata: {},
    });
    return { workspaceId: id, ownerUserId: target, version: updated.version };
  });
}
export async function listAudit(actor: Actor, id: string) {
  return getDb().transaction(async (tx) => {
    const rows = await tx
      .select({
        id: identityAuditEvents.id,
        action: identityAuditEvents.action,
        targetType: identityAuditEvents.targetType,
        targetId: identityAuditEvents.targetId,
        actorId: identityAuditEvents.actorUserId,
        actorKind: identityAuditEvents.actorKind,
        metadata: identityAuditEvents.metadata,
        createdAt: identityAuditEvents.createdAt,
        actorName: users.displayName,
      })
      .from(identityAuditEvents)
      .innerJoin(
        identityMemberships,
        and(
          eq(identityMemberships.workspaceId, identityAuditEvents.workspaceId),
          eq(identityMemberships.userId, actor.userId),
        ),
      )
      .leftJoin(users, eq(users.id, identityAuditEvents.actorUserId))
      .where(eq(identityAuditEvents.workspaceId, id))
      .orderBy(
        desc(identityAuditEvents.createdAt),
        desc(identityAuditEvents.id),
      )
      .limit(100);
    if (!rows.length) {
      const [membership] = await tx
        .select({ id: identityMemberships.id })
        .from(identityMemberships)
        .where(
          and(
            eq(identityMemberships.workspaceId, id),
            eq(identityMemberships.userId, actor.userId),
          ),
        )
        .limit(1);
      if (!membership) throw notFound();
    }
    return {
      items: rows.map((r) => ({
        id: r.id,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        actor: r.actorId ? { id: r.actorId, displayName: r.actorName } : null,
        actorKind: r.actorKind,
        metadata: r.metadata,
        createdAt: r.createdAt.toISOString(),
      })),
      nextCursor: null,
    };
  });
}
