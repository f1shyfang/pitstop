import "server-only";
import { createHash } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import type {
  ActorDto,
  BootstrapDto,
  Page,
  WorkspaceSummary,
} from "@/lib/api/contracts";
import { IdentityError } from "@/lib/api/errors";
import { appendAudit } from "@/lib/audit";
import { type Actor, provisionActor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import { type AppDb, getDb } from "@/lib/db";
import {
  identityMemberPreferences,
  identityMemberships,
  identityOperations,
  identityPreferences,
  identityWorkspacePreferences,
  identityWorkspaces,
  users,
} from "@/lib/db/schema";
import { getPilotStorageComposition } from "@/lib/pilot-storage-composition";
import { beginPilotEnrollmentInTransaction } from "@/modules/billing/application/pilot-service";
import { decodeCursor, encodeCursor } from "@/modules/identity/domain/cursor";
import { userId, workspaceId } from "@/modules/identity/domain/ids";

export async function bootstrap(): Promise<BootstrapDto> {
  const actor = await provisionActor();
  return bootstrapWithDb(getDb(), actor);
}

export async function bootstrapWithDb(
  db: AppDb,
  actor: Actor,
): Promise<BootstrapDto> {
  return db.transaction(async (tx) => {
    await tx
      .insert(identityPreferences)
      .values({ userId: actor.userId })
      .onConflictDoNothing();
    await tx.execute(
      sql`select user_id from identity_preferences where user_id = ${actor.userId} for update`,
    );
    const memberships = await tx
      .select({
        id: identityWorkspaces.id,
        name: identityWorkspaces.name,
        roleOwner: identityWorkspaces.ownerUserId,
        joinedAt: identityMemberships.joinedAt,
        cursorTime: sql<string>`to_char(${identityMemberships.joinedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
      .from(identityMemberships)
      .innerJoin(
        identityWorkspaces,
        eq(identityMemberships.workspaceId, identityWorkspaces.id),
      )
      .where(eq(identityMemberships.userId, actor.userId))
      .orderBy(asc(identityMemberships.joinedAt), asc(identityWorkspaces.id))
      .limit(101);
    const [prefs] = await tx
      .select()
      .from(identityPreferences)
      .where(eq(identityPreferences.userId, actor.userId))
      .limit(1);
    let selectedSummary = prefs?.selectedWorkspaceId
      ? (
          await tx
            .select({
              id: identityWorkspaces.id,
              name: identityWorkspaces.name,
              roleOwner: identityWorkspaces.ownerUserId,
              joinedAt: identityMemberships.joinedAt,
              cursorTime: sql<string>`to_char(${identityMemberships.joinedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
            })
            .from(identityMemberships)
            .innerJoin(
              identityWorkspaces,
              eq(identityMemberships.workspaceId, identityWorkspaces.id),
            )
            .where(
              and(
                eq(identityMemberships.userId, actor.userId),
                eq(identityWorkspaces.id, prefs.selectedWorkspaceId),
              ),
            )
            .limit(1)
        )[0]
      : undefined;
    if (!selectedSummary) selectedSummary = memberships[0];
    const selectedId = selectedSummary?.id ?? null;
    let preferenceVersion = prefs?.version ?? 1;
    if (selectedId !== prefs?.selectedWorkspaceId) {
      const [updatedPrefs] = await tx
        .update(identityPreferences)
        .set({
          selectedWorkspaceId: selectedId,
          version: (prefs?.version ?? 1) + 1,
          updatedAt: new Date(),
        })
        .where(eq(identityPreferences.userId, actor.userId))
        .returning({ version: identityPreferences.version });
      preferenceVersion = updatedPrefs?.version ?? preferenceVersion + 1;
    }
    const [profile] = await tx
      .select({
        id: users.id,
        displayName: users.displayName,
        imageUrl: users.imageUrl,
        email: users.email,
      })
      .from(users)
      .where(eq(users.id, actor.userId))
      .limit(1);
    const rows = memberships.slice(0, 100).map(
      (m): WorkspaceSummary => ({
        id: m.id,
        name: m.name,
        role: m.roleOwner === actor.userId ? "owner" : "member",
        joinedAt: m.joinedAt.toISOString(),
      }),
    );
    if (selectedId && !rows.some((m) => m.id === selectedId)) {
      const selected = selectedSummary;
      if (selected)
        rows.push({
          id: selected.id,
          name: selected.name,
          role: selected.roleOwner === actor.userId ? "owner" : "member",
          joinedAt: selected.joinedAt.toISOString(),
        });
    }
    const dto: ActorDto = {
      id: profile.id,
      displayName: profile.displayName,
      imageUrl: profile.imageUrl,
      email: profile.email,
      timezone: prefs?.timezone ?? "UTC",
      region: prefs?.region ?? null,
    };
    const next =
      memberships.length > 100
        ? encodeCursor(
            "workspaces",
            memberships[99].cursorTime,
            memberships[99].id,
          )
        : null;
    return {
      actor: dto,
      workspaces: rows,
      selectedWorkspaceId: selectedId,
      preferenceVersion,
      nextWorkspaceCursor: next,
    };
  });
}
export async function listWorkspaces(
  actor: Actor,
  cursor?: string,
  pageLimit = 25,
): Promise<Page<WorkspaceSummary>> {
  return listWorkspacesWithDb(getDb(), actor, cursor, pageLimit);
}

export async function listWorkspacesWithDb(
  db: AppDb,
  actor: Actor,
  cursor?: string,
  pageLimit = 25,
): Promise<Page<WorkspaceSummary>> {
  const params = decodeCursor(cursor, "workspaces");
  const where = params
    ? and(
        eq(identityMemberships.userId, actor.userId),
        sql`(${identityMemberships.joinedAt}, ${identityWorkspaces.id}) > (${params.t}::timestamptz, ${params.id}::uuid)`,
      )
    : eq(identityMemberships.userId, actor.userId);
  const rows = await db
    .select({
      id: identityWorkspaces.id,
      name: identityWorkspaces.name,
      ownerUserId: identityWorkspaces.ownerUserId,
      joinedAt: identityMemberships.joinedAt,
      cursorTime: sql<string>`to_char(${identityMemberships.joinedAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
    .from(identityMemberships)
    .innerJoin(
      identityWorkspaces,
      eq(identityMemberships.workspaceId, identityWorkspaces.id),
    )
    .where(where)
    .orderBy(asc(identityMemberships.joinedAt), asc(identityWorkspaces.id))
    .limit(pageLimit + 1);
  const items = rows.slice(0, pageLimit).map(
    (r): WorkspaceSummary => ({
      id: r.id,
      name: r.name,
      role: r.ownerUserId === actor.userId ? "owner" : "member",
      joinedAt: r.joinedAt.toISOString(),
    }),
  );
  const nextCursor =
    rows.length > pageLimit
      ? encodeCursor(
          "workspaces",
          rows[pageLimit - 1].cursorTime,
          rows[pageLimit - 1].id,
        )
      : null;
  return { items, nextCursor };
}
export async function createWorkspace(
  actor: Actor,
  input: { name: string; operationId: string },
): Promise<WorkspaceSummary> {
  return createWorkspaceWithDb(getDb(), actor, input);
}

export async function createWorkspaceWithDb(
  db: AppDb,
  actor: Actor,
  input: { name: string; operationId: string },
): Promise<WorkspaceSummary> {
  const normalized = input.name.trim().normalize("NFC");
  if (
    !normalized ||
    [...normalized].length > 80 ||
    [...normalized].some(
      (char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127,
    )
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Workspace name must contain 1–80 visible characters.",
    );
  const hash = createHash("sha256").update(normalized).digest("hex");
  const { pilot } = getPilotStorageComposition();
  return db.transaction(async (tx) => {
    const actorLock = await beginPilotEnrollmentInTransaction(tx, actor);
    const [prior] = await tx
      .select()
      .from(identityOperations)
      .where(
        and(
          eq(identityOperations.actorUserId, actor.userId),
          eq(identityOperations.operationId, input.operationId),
        ),
      )
      .limit(1);
    if (prior) {
      if (
        prior.purpose !== "workspace_create" ||
        prior.payloadHash !== hash ||
        !prior.resultWorkspaceId
      )
        throw new IdentityError("CONFLICT", "Operation key was already used.");
      const [ws] = await tx
        .select({
          id: identityWorkspaces.id,
          name: identityWorkspaces.name,
          ownerUserId: identityWorkspaces.ownerUserId,
          joinedAt: identityMemberships.joinedAt,
        })
        .from(identityWorkspaces)
        .innerJoin(
          identityMemberships,
          and(
            eq(identityMemberships.workspaceId, identityWorkspaces.id),
            eq(identityMemberships.userId, actor.userId),
          ),
        )
        .where(eq(identityWorkspaces.id, prior.resultWorkspaceId))
        .limit(1);
      if (!ws)
        throw new IdentityError("CONFLICT", "Operation result is unavailable.");
      return {
        id: ws.id,
        name: ws.name,
        role: ws.ownerUserId === actor.userId ? "owner" : "member",
        joinedAt: ws.joinedAt.toISOString(),
      };
    }
    const [ws] = await tx
      .insert(identityWorkspaces)
      .values({ name: normalized, ownerUserId: actor.userId })
      .returning();
    const [membership] = await tx
      .insert(identityMemberships)
      .values({ workspaceId: ws.id, userId: actor.userId })
      .returning();
    await tx
      .insert(identityWorkspacePreferences)
      .values({ workspaceId: ws.id });
    await tx
      .insert(identityMemberPreferences)
      .values({ workspaceId: ws.id, userId: actor.userId });
    await tx.insert(identityOperations).values({
      actorUserId: actor.userId,
      operationId: input.operationId,
      purpose: "workspace_create",
      payloadHash: hash,
      resultWorkspaceId: ws.id,
    });
    await appendAudit(tx, {
      workspaceId: workspaceId(ws.id),
      actorUserId: userId(actor.userId),
      actorKind: "user",
      action: "identity.workspace.created",
      targetType: "workspace",
      targetId: ws.id,
      metadata: {},
    });
    const owner = await requireWorkspaceInTransaction(
      tx,
      actor,
      ws.id,
      "owner",
    );
    await pilot.grantPilotWorkspaceInTransaction(
      tx,
      owner,
      { operationId: input.operationId, source: "workspace_create" },
      actorLock,
    );
    return {
      id: ws.id,
      name: ws.name,
      role: "owner",
      joinedAt: membership.joinedAt.toISOString(),
    };
  });
}
