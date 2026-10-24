import "server-only";
import { randomUUID } from "node:crypto";
import { currentUser } from "@clerk/nextjs/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { IdentityError, notFound } from "@/lib/api/errors";
import { appendAudit } from "@/lib/audit";
import { type Actor, requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import {
  identityInvitationAttempts,
  identityInvitations,
  identityMemberships,
  identityWorkspaces,
  users,
} from "@/lib/db/schema";
import { userId, workspaceId } from "@/modules/identity/domain/ids";
import {
  createInvitationToken,
  verifyInvitationToken,
} from "@/modules/identity/infrastructure/invitation-token";

export type InvitationDto = {
  id: string;
  email: string;
  status: string;
  expiresAt: string;
  createdAt: string;
  deliveryStatus: string;
};
function dto(row: typeof identityInvitations.$inferSelect): InvitationDto {
  return {
    id: row.id,
    email: row.email,
    status: row.status,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    deliveryStatus: row.deliveryStatus,
  };
}
export async function createInvitation(
  actor: Actor,
  rawWorkspaceId: string,
  rawEmail: string,
) {
  const email = rawEmail.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new IdentityError("VALIDATION_ERROR", "Enter a valid email address.");
  const tokenReady = createInvitationToken(
    "00000000-0000-4000-8000-000000000000",
  ); // Fail closed on absent signing configuration before a row is created.
  void tokenReady;
  return withWorkspaceMutation(
    actor,
    rawWorkspaceId,
    "owner",
    async (tx, ctx) => {
      const now = new Date();
      const [prior] = await tx
        .select()
        .from(identityInvitations)
        .where(
          and(
            eq(identityInvitations.workspaceId, rawWorkspaceId),
            eq(identityInvitations.email, email),
            eq(identityInvitations.status, "pending"),
          ),
        )
        .limit(1);
      if (prior && prior.expiresAt > now)
        return { invitation: dto(prior), outcome: "existing_pending" as const };
      if (prior)
        await tx
          .update(identityInvitations)
          .set({ status: "expired" })
          .where(eq(identityInvitations.id, prior.id));
      const [matched] = await tx
        .select({ userId: users.id })
        .from(users)
        .where(
          and(eq(users.email, email), sql`${users.clerkUserId} is not null`),
        )
        .limit(1);
      if (matched) {
        const [membership] = await tx
          .select({ id: identityMemberships.id })
          .from(identityMemberships)
          .where(
            and(
              eq(identityMemberships.workspaceId, rawWorkspaceId),
              eq(identityMemberships.userId, matched.userId),
            ),
          )
          .limit(1);
        if (membership)
          return { invitation: null, outcome: "already_member" as const };
      }
      const id = randomUUID();
      const token = createInvitationToken(id);
      const now2 = new Date();
      const expiresAt = new Date(now2.getTime() + 14 * 24 * 60 * 60 * 1000);
      const [row] = await tx
        .insert(identityInvitations)
        .values({
          id,
          workspaceId: rawWorkspaceId,
          email,
          createdBy: actor.userId,
          keyId: token.keyId,
          nonce: token.nonce,
          tokenHash: token.tokenHash,
          status: "pending",
          expiresAt,
          deliveryStatus: "queued",
          attemptSequence: 1,
        })
        .returning();
      await tx
        .insert(identityInvitationAttempts)
        .values({
          workspaceId: rawWorkspaceId,
          invitationId: id,
          sequence: 1,
          status: "queued",
          requestedBy: actor.userId,
        });
      await appendAudit(tx, {
        workspaceId: ctx.workspaceId,
        actorUserId: userId(actor.userId),
        actorKind: "user",
        action: "identity.invitation.created",
        targetType: "invitation",
        targetId: id,
        metadata: { outcome: "created" },
      });
      return { invitation: dto(row), outcome: "created" as const };
    },
  );
}
export async function listInvitations(
  actor: Actor,
  rawWorkspaceId: string,
): Promise<InvitationDto[]> {
  return getDb().transaction(async (tx) => {
    const rows = await tx
      .select({ invitation: identityInvitations })
      .from(identityInvitations)
      .innerJoin(
        identityMemberships,
        and(
          eq(identityMemberships.workspaceId, identityInvitations.workspaceId),
          eq(identityMemberships.userId, actor.userId),
        ),
      )
      .innerJoin(
        identityWorkspaces,
        eq(identityWorkspaces.id, identityInvitations.workspaceId),
      )
      .where(
        and(
          eq(identityInvitations.workspaceId, rawWorkspaceId),
          eq(identityWorkspaces.ownerUserId, actor.userId),
        ),
      )
      .orderBy(desc(identityInvitations.createdAt))
      .limit(50);
    if (!rows.length) {
      const [ws] = await tx
        .select({ id: identityWorkspaces.id })
        .from(identityWorkspaces)
        .innerJoin(
          identityMemberships,
          eq(identityMemberships.workspaceId, identityWorkspaces.id),
        )
        .where(
          and(
            eq(identityWorkspaces.id, rawWorkspaceId),
            eq(identityMemberships.userId, actor.userId),
          ),
        )
        .limit(1);
      if (!ws) throw notFound();
      throw new IdentityError("FORBIDDEN", "Workspace owner access required.");
    }
    return rows.map((r) => dto(r.invitation));
  });
}
export async function revokeInvitation(
  actor: Actor,
  rawWorkspaceId: string,
  id: string,
) {
  return withWorkspaceMutation(
    actor,
    rawWorkspaceId,
    "owner",
    async (tx, ctx) => {
      const [row] = await tx
        .select()
        .from(identityInvitations)
        .where(
          and(
            eq(identityInvitations.workspaceId, rawWorkspaceId),
            eq(identityInvitations.id, id),
          ),
        )
        .limit(1);
      if (!row) throw notFound();
      if (row.status === "accepted")
        throw new IdentityError(
          "CONFLICT",
          "Accepted invitations cannot be revoked.",
        );
      if (row.status !== "revoked") {
        await tx
          .update(identityInvitations)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(eq(identityInvitations.id, id));
        await tx
          .update(identityInvitationAttempts)
          .set({
            status: "cancelled",
            outcomeCode: "revoked",
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(identityInvitationAttempts.invitationId, id),
              eq(identityInvitationAttempts.status, "queued"),
            ),
          );
        await appendAudit(tx, {
          workspaceId: ctx.workspaceId,
          actorUserId: userId(actor.userId),
          actorKind: "user",
          action: "identity.invitation.revoked",
          targetType: "invitation",
          targetId: id,
          metadata: {},
        });
      }
      return { invitation: { ...dto(row), status: "revoked" } };
    },
  );
}
export async function acceptInvitation(token: string) {
  if (token.length > 512)
    throw new IdentityError(
      "INVITATION_INVALID",
      "This invitation is invalid or expired.",
    );
  const actor = await requireActor();
  const profile = await currentUser();
  const verified = profile?.emailAddresses
    .find(
      (item) =>
        item.id === profile.primaryEmailAddressId &&
        item.verification?.status === "verified",
    )
    ?.emailAddress.toLowerCase();
  if (!verified)
    throw new IdentityError(
      "INVITATION_INVALID",
      "Verify your email address before accepting.",
    );
  const parts = token.split(".");
  if (
    parts.length !== 4 ||
    parts[0] !== "v1" ||
    !/^[0-9a-f-]{36}$/i.test(parts[2])
  )
    throw new IdentityError(
      "INVITATION_INVALID",
      "This invitation is invalid or expired.",
    );
  const [invite] = await getDb()
    .select()
    .from(identityInvitations)
    .where(eq(identityInvitations.id, parts[2]))
    .limit(1);
  if (
    !invite ||
    !verifyInvitationToken(
      token,
      invite.id,
      invite.keyId,
      invite.nonce,
      invite.tokenHash,
    )
  )
    throw new IdentityError(
      "INVITATION_INVALID",
      "This invitation is invalid or expired.",
    );
  return getDb().transaction(async (tx) => {
    await tx.execute(
      sql`select id from identity_workspaces where id = ${invite.workspaceId} for update`,
    );
    const [row] = await tx
      .select()
      .from(identityInvitations)
      .where(
        and(
          eq(identityInvitations.id, invite.id),
          eq(identityInvitations.workspaceId, invite.workspaceId),
        ),
      )
      .limit(1);
    if (!row)
      throw new IdentityError(
        "INVITATION_INVALID",
        "This invitation is invalid or expired.",
      );
    if (row.email !== verified)
      throw new IdentityError(
        "INVITATION_INVALID",
        "This invitation is invalid or expired.",
      );
    const [existing] = await tx
      .select({ id: identityMemberships.id })
      .from(identityMemberships)
      .where(
        and(
          eq(identityMemberships.workspaceId, row.workspaceId),
          eq(identityMemberships.userId, actor.userId),
        ),
      )
      .limit(1);
    if (row.status === "accepted" && row.acceptedBy === actor.userId)
      return {
        workspaceId: row.workspaceId,
        outcome: "already_accepted",
        membershipActive: !!existing,
      };
    if (row.status !== "pending" || row.expiresAt <= new Date()) {
      if (row.status === "pending")
        await tx
          .update(identityInvitations)
          .set({ status: "expired" })
          .where(eq(identityInvitations.id, row.id));
      throw new IdentityError(
        "INVITATION_INVALID",
        "This invitation is invalid or expired.",
      );
    }
    if (!existing)
      await tx
        .insert(identityMemberships)
        .values({ workspaceId: row.workspaceId, userId: actor.userId })
        .onConflictDoNothing();
    await tx
      .insert(identityMemberPreferences)
      .values({ workspaceId: row.workspaceId, userId: actor.userId })
      .onConflictDoNothing();
    await tx
      .update(identityInvitations)
      .set({
        status: "accepted",
        acceptedBy: actor.userId,
        acceptedAt: new Date(),
      })
      .where(eq(identityInvitations.id, row.id));
    await appendAudit(tx, {
      workspaceId: workspaceId(row.workspaceId),
      actorUserId: userId(actor.userId),
      actorKind: "user",
      action: "identity.invitation.accepted",
      targetType: "invitation",
      targetId: row.id,
      metadata: {},
    });
    return {
      workspaceId: row.workspaceId,
      outcome: existing ? "already_member" : "joined",
      membershipActive: true,
    };
  });
}

import { identityMemberPreferences } from "@/lib/db/schema";
