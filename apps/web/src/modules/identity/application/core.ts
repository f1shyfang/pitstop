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
import { getDb } from "@/lib/db";
import {
  identityMemberships,
  identityPreferences,
  identityWorkspaces,
  users,
} from "@/lib/db/schema";
import { userId, workspaceId } from "@/modules/identity/domain/ids";

export async function bootstrap(): Promise<BootstrapDto> {
  const actor = await provisionActor();
  const db = getDb();
  return db.transaction(async (tx) => {
    await tx
      .insert(identityPreferences)
      .values({ userId: actor.userId })
      .onConflictDoNothing();
    const memberships = await tx
      .select({
        id: identityWorkspaces.id,
        name: identityWorkspaces.name,
        roleOwner: identityWorkspaces.ownerUserId,
        joinedAt: identityMemberships.joinedAt,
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
        ? encodeCursor(memberships[99].joinedAt, memberships[99].id)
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
function encodeCursor(date: Date, id: string) {
  return Buffer.from(
    JSON.stringify({ v: 1, kind: "workspaces", t: date.toISOString(), id }),
  ).toString("base64url");
}
export async function listWorkspaces(
  actor: Actor,
  cursor?: string,
): Promise<Page<WorkspaceSummary>> {
  const db = getDb();
  const params = cursor ? decodeCursor(cursor) : null;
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
    })
    .from(identityMemberships)
    .innerJoin(
      identityWorkspaces,
      eq(identityMemberships.workspaceId, identityWorkspaces.id),
    )
    .where(where)
    .orderBy(asc(identityMemberships.joinedAt), asc(identityWorkspaces.id))
    .limit(101);
  const items = rows.slice(0, 100).map(
    (r): WorkspaceSummary => ({
      id: r.id,
      name: r.name,
      role: r.ownerUserId === actor.userId ? "owner" : "member",
      joinedAt: r.joinedAt.toISOString(),
    }),
  );
  const nextCursor =
    rows.length > 100 ? encodeCursor(rows[99].joinedAt, rows[99].id) : null;
  return { items, nextCursor };
}
function decodeCursor(raw: string) {
  if (raw.length > 256)
    throw new IdentityError("VALIDATION_ERROR", "Invalid cursor.");
  try {
    const c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (
      c.v !== 1 ||
      c.kind !== "workspaces" ||
      !Number.isFinite(Date.parse(c.t)) ||
      !/^[0-9a-f-]{36}$/i.test(c.id)
    )
      throw Error();
    return { t: new Date(c.t).toISOString(), id: c.id as string };
  } catch {
    throw new IdentityError("VALIDATION_ERROR", "Invalid cursor.");
  }
}
export async function createWorkspace(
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
  return getDb().transaction(async (tx) => {
    await tx
      .insert(identityPreferences)
      .values({ userId: actor.userId })
      .onConflictDoNothing();
    await tx.execute(
      sql`select user_id from identity_preferences where user_id = ${actor.userId} for update`,
    );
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
      if (prior.payloadHash !== hash || !prior.resultWorkspaceId)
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
    return {
      id: ws.id,
      name: ws.name,
      role: "owner",
      joinedAt: membership.joinedAt.toISOString(),
    };
  });
}

import {
  identityMemberPreferences,
  identityOperations,
  identityWorkspacePreferences,
} from "@/lib/db/schema";
