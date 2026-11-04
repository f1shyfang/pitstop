import "server-only";
import { randomUUID } from "node:crypto";
import { currentUser } from "@clerk/nextjs/server";
import { and, asc, desc, eq, gt, gte, sql } from "drizzle-orm";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import { appendAudit } from "@/lib/audit";
import { type Actor, requireActor } from "@/lib/auth/actor";
import {
  requireWorkspaceInTransaction,
  withWorkspaceMutation,
} from "@/lib/auth/workspace";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import {
  identityInvitationAttempts,
  identityInvitations,
  identityMemberPreferences,
  identityMemberships,
  identityWorkspaces,
  users,
} from "@/lib/db/schema";
import { decodeCursor, encodeCursor } from "@/modules/identity/domain/cursor";
import { userId, workspaceId } from "@/modules/identity/domain/ids";
import { isClerkInvitationConfigured } from "@/modules/identity/infrastructure/clerk-invitation-adapter";
import { hasVerifiedMemberEmail } from "@/modules/identity/infrastructure/clerk-member-email-reader";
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
  const status =
    row.status === "pending" && row.expiresAt <= new Date()
      ? "expired"
      : row.status;
  return {
    id: row.id,
    email: row.email,
    status,
    expiresAt: row.expiresAt.toISOString(),
    createdAt: row.createdAt.toISOString(),
    deliveryStatus: row.deliveryStatus,
  };
}
export async function createInvitation(
  actor: Actor,
  rawWorkspaceId: string,
  rawEmail: string,
  dependencies: {
    hasVerifiedMemberEmail?: typeof hasVerifiedMemberEmail;
  } = {},
) {
  const email = rawEmail.trim().toLowerCase();
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new IdentityError("VALIDATION_ERROR", "Enter a valid email address.");
  const readMemberEmail =
    dependencies.hasVerifiedMemberEmail ?? hasVerifiedMemberEmail;
  const initialSnapshot = await withWorkspaceMutation(
    actor,
    rawWorkspaceId,
    "owner",
    async (tx) => readMemberSnapshot(tx, rawWorkspaceId),
  );
  const memberMatch = await readMemberEmail(
    initialSnapshot.flatMap((entry) =>
      entry.clerkUserId === null ? [] : [entry.clerkUserId],
    ),
    email,
  );
  return withWorkspaceMutation(
    actor,
    rawWorkspaceId,
    "owner",
    async (tx, ctx) => {
      const currentSnapshot = await readMemberSnapshot(tx, rawWorkspaceId);
      if (!sameMemberSnapshot(initialSnapshot, currentSnapshot))
        throw conflict();
      if (memberMatch)
        return { invitation: null, outcome: "already_member" as const };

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

      const windowStart = new Date(now.getTime() - 60 * 60 * 1000);
      const recentCreations = await tx
        .select({ createdAt: identityInvitations.createdAt })
        .from(identityInvitations)
        .where(
          and(
            eq(identityInvitations.workspaceId, rawWorkspaceId),
            eq(identityInvitations.createdBy, actor.userId),
            gt(identityInvitations.createdAt, windowStart),
          ),
        )
        .orderBy(desc(identityInvitations.createdAt))
        .limit(20);
      if (recentCreations.length >= 20) {
        const retryAt = new Date(
          recentCreations[19].createdAt.getTime() + 60 * 60 * 1000,
        );
        throw new IdentityError(
          "RATE_LIMITED",
          "This workspace has reached its invitation limit. Try again later.",
          429,
          { retryAt: retryAt.toISOString() },
        );
      }
      if (prior)
        await tx
          .update(identityInvitations)
          .set({ status: "expired" })
          .where(eq(identityInvitations.id, prior.id));
      const id = randomUUID();
      const token = createInvitationToken(id);
      const createdAt = now;
      const expiresAt = new Date(
        createdAt.getTime() + 14 * 24 * 60 * 60 * 1000,
      );
      const deliveryAvailable = isClerkInvitationConfigured();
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
          createdAt,
          expiresAt,
          deliveryStatus: deliveryAvailable ? "queued" : "unavailable",
          attemptSequence: 1,
        })
        .returning();
      await tx.insert(identityInvitationAttempts).values({
        workspaceId: rawWorkspaceId,
        invitationId: id,
        sequence: 1,
        status: "queued",
        requestedBy: actor.userId,
      });
      if (!deliveryAvailable)
        await appendAudit(tx, {
          workspaceId: ctx.workspaceId,
          actorUserId: null,
          actorKind: "system",
          action: "identity.invitation.delivery",
          targetType: "invitation",
          targetId: id,
          metadata: { outcome: "unavailable" },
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

type MemberSnapshotEntry = {
  membershipId: string;
  userId: string;
  clerkUserId: string | null;
};

async function readMemberSnapshot(
  tx: AppTx,
  rawWorkspaceId: string,
): Promise<MemberSnapshotEntry[]> {
  const rows = await tx
    .select({
      membershipId: identityMemberships.id,
      userId: identityMemberships.userId,
      clerkUserId: users.clerkUserId,
    })
    .from(identityMemberships)
    .leftJoin(users, eq(users.id, identityMemberships.userId))
    .where(eq(identityMemberships.workspaceId, rawWorkspaceId))
    .orderBy(asc(identityMemberships.id));
  return rows.map((row) => ({
    membershipId: row.membershipId,
    userId: row.userId,
    clerkUserId: row.clerkUserId,
  }));
}

function sameMemberSnapshot(
  left: readonly MemberSnapshotEntry[],
  right: readonly MemberSnapshotEntry[],
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (entry, index) =>
        entry.membershipId === right[index]?.membershipId &&
        entry.userId === right[index]?.userId &&
        entry.clerkUserId === right[index]?.clerkUserId,
    )
  );
}
export async function listInvitations(
  actor: Actor,
  rawWorkspaceId: string,
  rawCursor?: string,
  pageLimit = 25,
): Promise<{ items: InvitationDto[]; nextCursor: string | null }> {
  return listInvitationsWithDb(
    getDb(),
    actor,
    rawWorkspaceId,
    rawCursor,
    pageLimit,
  );
}
export async function listInvitationsWithDb(
  db: AppDb,
  actor: Actor,
  rawWorkspaceId: string,
  rawCursor?: string,
  pageLimit = 25,
): Promise<{ items: InvitationDto[]; nextCursor: string | null }> {
  const cursor = decodeCursor(rawCursor, "invitations");
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        invitation: identityInvitations,
        cursorTime: sql<string>`to_char(${identityInvitations.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
      })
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
          ...(cursor
            ? [
                sql`(${identityInvitations.createdAt}, ${identityInvitations.id}) < (${cursor.t}::timestamptz, ${cursor.id}::uuid)`,
              ]
            : []),
        ),
      )
      .orderBy(
        desc(identityInvitations.createdAt),
        desc(identityInvitations.id),
      )
      .limit(pageLimit + 1);
    if (!rows.length) {
      const [access] = await tx
        .select({ ownerUserId: identityWorkspaces.ownerUserId })
        .from(identityWorkspaces)
        .innerJoin(
          identityMemberships,
          and(
            eq(identityMemberships.workspaceId, identityWorkspaces.id),
            eq(identityMemberships.userId, actor.userId),
          ),
        )
        .where(eq(identityWorkspaces.id, rawWorkspaceId))
        .limit(1);
      if (!access) throw notFound();
      if (access.ownerUserId !== actor.userId)
        throw new IdentityError(
          "FORBIDDEN",
          "Workspace owner access required.",
        );
    }
    const pageRows = rows.slice(0, pageLimit);
    return {
      items: pageRows.map((r) => dto(r.invitation)),
      nextCursor:
        rows.length > pageLimit
          ? encodeCursor(
              "invitations",
              pageRows.at(-1)!.cursorTime,
              pageRows.at(-1)!.invitation.id,
            )
          : null,
    };
  });
}
export async function revokeInvitation(
  actor: Actor,
  rawWorkspaceId: string,
  id: string,
) {
  return revokeInvitationWithDb(getDb(), actor, rawWorkspaceId, id);
}
export async function revokeInvitationWithDb(
  db: AppDb,
  actor: Actor,
  rawWorkspaceId: string,
  id: string,
) {
  return db.transaction(async (tx) => {
    const ctx = await requireWorkspaceInTransaction(
      tx,
      actor,
      rawWorkspaceId,
      "owner",
    );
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
    if (row.status === "pending" && row.expiresAt <= new Date()) {
      await tx
        .update(identityInvitations)
        .set({ status: "expired" })
        .where(eq(identityInvitations.id, id));
      await tx
        .update(identityInvitationAttempts)
        .set({
          status: "cancelled",
          outcomeCode: "invitation_expired",
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(identityInvitationAttempts.invitationId, id),
            eq(identityInvitationAttempts.status, "queued"),
          ),
        );
      return { invitation: { ...dto(row), status: "expired" } };
    }
    if (row.status === "revoked" || row.status === "expired")
      return { invitation: dto(row) };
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
  });
}
export async function resendInvitation(
  actor: Actor,
  rawWorkspaceId: string,
  id: string,
) {
  return resendInvitationWithDb(getDb(), actor, rawWorkspaceId, id);
}
export async function resendInvitationWithDb(
  db: AppDb,
  actor: Actor,
  rawWorkspaceId: string,
  id: string,
) {
  return db.transaction(async (tx) => {
    const ctx = await requireWorkspaceInTransaction(
      tx,
      actor,
      rawWorkspaceId,
      "owner",
    );
    const [invite] = await tx
      .select()
      .from(identityInvitations)
      .where(
        and(
          eq(identityInvitations.id, id),
          eq(identityInvitations.workspaceId, rawWorkspaceId),
        ),
      )
      .limit(1);
    if (!invite) throw notFound();
    if (invite.status !== "pending" || invite.expiresAt <= new Date())
      throw new IdentityError(
        "CONFLICT",
        "Only pending, unexpired invitations can be resent.",
      );
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const attempts = await tx
      .select()
      .from(identityInvitationAttempts)
      .where(
        and(
          eq(identityInvitationAttempts.invitationId, id),
          gte(identityInvitationAttempts.createdAt, since),
        ),
      )
      .orderBy(desc(identityInvitationAttempts.createdAt))
      .limit(6);
    if (
      attempts.some(
        (attempt) =>
          attempt.status === "queued" || attempt.status === "started",
      )
    )
      throw new IdentityError(
        "CONFLICT",
        "A delivery attempt is already in progress.",
      );
    if (attempts.length >= 5)
      throw new IdentityError(
        "RATE_LIMITED",
        "This invitation has reached its daily resend limit.",
      );
    const latest = attempts[0];
    if (latest && Date.now() - latest.createdAt.getTime() < 60_000)
      throw new IdentityError(
        "RATE_LIMITED",
        "Wait before requesting another invitation email.",
      );
    const sequence = invite.attemptSequence + 1;
    const deliveryAvailable = isClerkInvitationConfigured();
    await tx.insert(identityInvitationAttempts).values({
      workspaceId: rawWorkspaceId,
      invitationId: id,
      sequence,
      status: "queued",
      requestedBy: actor.userId,
    });
    const [updated] = await tx
      .update(identityInvitations)
      .set({
        attemptSequence: sequence,
        deliveryStatus: deliveryAvailable ? "queued" : "unavailable",
      })
      .where(eq(identityInvitations.id, id))
      .returning();
    await appendAudit(tx, {
      workspaceId: ctx.workspaceId,
      actorUserId: userId(actor.userId),
      actorKind: "user",
      action: "identity.invitation.delivery",
      targetType: "invitation",
      targetId: id,
      metadata: { outcome: deliveryAvailable ? "queued" : "unavailable" },
    });
    return {
      invitation: dto(updated),
      possibleDuplicate: attempts.some(
        (attempt) => attempt.status === "unknown",
      ),
    };
  });
}
export type InvitationAcceptanceProfile = Readonly<{
  id: string;
  emailAddresses: readonly {
    emailAddress: string;
    verification?: Readonly<{ status?: string | null }> | null;
  }[];
}>;

export async function acceptInvitation(token: string) {
  const actor = await requireActor();
  const profile = await currentUser();
  if (!profile)
    throw new IdentityError(
      "INVITATION_INVALID",
      "This invitation is invalid or expired.",
    );
  return acceptInvitationWithDb(getDb(), actor, profile, token);
}

export async function acceptInvitationWithDb(
  db: AppDb,
  actor: Actor,
  profile: InvitationAcceptanceProfile,
  token: string,
) {
  if (token.length > 512)
    throw new IdentityError(
      "INVITATION_INVALID",
      "This invitation is invalid or expired.",
    );
  if (profile.id !== actor.clerkUserId)
    throw new IdentityError(
      "INVITATION_INVALID",
      "This invitation is invalid or expired.",
    );
  const verifiedEmails = new Set(
    profile.emailAddresses
      .filter((item) => item.verification?.status === "verified")
      .map((item) => item.emailAddress.trim().toLowerCase()),
  );
  if (!verifiedEmails.size)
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
  const [invite] = await db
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
  return db
    .transaction(async (tx) => {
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
      if (!verifiedEmails.has(row.email))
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
        return existing
          ? {
              workspaceId: row.workspaceId,
              outcome: "already_accepted",
              membershipActive: true,
            }
          : { invalid: true as const };
      if (row.status !== "pending" || row.expiresAt <= new Date()) {
        if (row.status === "pending")
          await tx
            .update(identityInvitations)
            .set({ status: "expired" })
            .where(eq(identityInvitations.id, row.id));
        return { invalid: true as const };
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
        invalid: false as const,
        workspaceId: row.workspaceId,
        outcome: existing ? "already_member" : "joined",
        membershipActive: true,
      };
    })
    .then((result) => {
      if (result.invalid)
        throw new IdentityError(
          "INVITATION_INVALID",
          "This invitation is invalid or expired.",
        );
      const { invalid: _invalid, ...accepted } = result;
      return accepted;
    });
}
