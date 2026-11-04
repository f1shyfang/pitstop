import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, lte, notInArray, sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import { appendAudit } from "@/lib/audit";
import { type AppDb, getDb } from "@/lib/db";
import {
  identityInvitationAttempts,
  identityInvitations,
  identityWorkspaces,
} from "@/lib/db/schema";
import type { ServiceCapability } from "@/lib/jobs/service";
import {
  assertServiceCapability,
  tryWithServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import { workspaceId } from "@/modules/identity/domain/ids";
import {
  ClerkInvitationError,
  type ClerkInvitationInput,
  type ClerkInvitationResult,
  isClerkInvitationConfigured,
  sendClerkInvitation,
} from "@/modules/identity/infrastructure/clerk-invitation-adapter";
import { reconstructInvitationToken } from "@/modules/identity/infrastructure/invitation-token";

type Candidate = {
  attemptId: string;
  invitationId: string;
  workspaceId: string;
  initiatorUserId: string;
  email: string;
  keyId: string;
  nonce: string;
  expiresAt: Date;
  status: string;
};
type Outcome = "accepted" | "failed" | "unknown";
const INVITE_PURPOSE = "identity.jobs.run";
function assertIdentityCapability(capability: ServiceCapability): void {
  assertServiceCapability(capability, INVITE_PURPOSE);
}
async function lockWorkspaceIfAvailable(
  tx: Parameters<Parameters<AppDb["transaction"]>[0]>[0],
  rawWorkspaceId: string,
): Promise<boolean> {
  const [workspace] = await tx
    .select({ id: identityWorkspaces.id })
    .from(identityWorkspaces)
    .where(eq(identityWorkspaces.id, rawWorkspaceId))
    .for("update", { skipLocked: true })
    .limit(1);
  return !!workspace;
}
async function markCancelled(
  db: AppDb,
  candidate: Candidate,
  reason: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await lockWorkspaceIfAvailable(tx, candidate.workspaceId)))
      return false;
    await tx.execute(
      sql`select id from identity_invitations where id=${candidate.invitationId} for update`,
    );
    const [attempt] = await tx
      .select()
      .from(identityInvitationAttempts)
      .where(eq(identityInvitationAttempts.id, candidate.attemptId))
      .limit(1);
    if (!attempt || attempt.status !== "queued") return true;
    const [invite] = await tx
      .select()
      .from(identityInvitations)
      .where(eq(identityInvitations.id, candidate.invitationId))
      .limit(1);
    await tx
      .update(identityInvitationAttempts)
      .set({ status: "cancelled", outcomeCode: reason, updatedAt: new Date() })
      .where(eq(identityInvitationAttempts.id, attempt.id));
    if (invite?.status === "pending")
      await tx
        .update(identityInvitations)
        .set({ deliveryStatus: "unavailable" })
        .where(eq(identityInvitations.id, invite.id));
    await appendAudit(tx, {
      workspaceId: workspaceId(candidate.workspaceId),
      actorUserId: null,
      actorKind: "system",
      action: "identity.invitation.delivery",
      targetType: "invitation",
      targetId: candidate.invitationId,
      metadata: { outcome: "cancelled" },
    });
    return true;
  });
}
async function markUnavailable(
  db: AppDb,
  candidate: Candidate,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await lockWorkspaceIfAvailable(tx, candidate.workspaceId)))
      return false;
    await tx.execute(
      sql`select id from identity_invitations where id=${candidate.invitationId} for update`,
    );
    const [attempt] = await tx
      .select()
      .from(identityInvitationAttempts)
      .where(eq(identityInvitationAttempts.id, candidate.attemptId))
      .limit(1);
    if (!attempt || attempt.status !== "queued") return true;
    const [invite] = await tx
      .select()
      .from(identityInvitations)
      .where(eq(identityInvitations.id, candidate.invitationId))
      .limit(1);
    if (!invite || invite.status !== "pending") return true;
    if (invite.deliveryStatus === "unavailable") return true;
    await tx
      .update(identityInvitations)
      .set({ deliveryStatus: "unavailable" })
      .where(eq(identityInvitations.id, invite.id));
    await appendAudit(tx, {
      workspaceId: workspaceId(candidate.workspaceId),
      actorUserId: null,
      actorKind: "system",
      action: "identity.invitation.delivery",
      targetType: "invitation",
      targetId: candidate.invitationId,
      metadata: { outcome: "unavailable" },
    });
    return true;
  });
}
async function expireLease(db: AppDb, candidate: Candidate): Promise<boolean> {
  return db.transaction(async (tx) => {
    if (!(await lockWorkspaceIfAvailable(tx, candidate.workspaceId)))
      return false;
    await tx.execute(
      sql`select id from identity_invitations where id=${candidate.invitationId} for update`,
    );
    const [attempt] = await tx
      .select()
      .from(identityInvitationAttempts)
      .where(eq(identityInvitationAttempts.id, candidate.attemptId))
      .limit(1);
    if (
      !attempt ||
      attempt.status !== "started" ||
      !attempt.leaseExpiresAt ||
      attempt.leaseExpiresAt > new Date()
    )
      return false;
    await tx
      .update(identityInvitationAttempts)
      .set({
        status: "unknown",
        outcomeCode: "lease_expired",
        updatedAt: new Date(),
      })
      .where(eq(identityInvitationAttempts.id, attempt.id));
    const [invite] = await tx
      .select()
      .from(identityInvitations)
      .where(eq(identityInvitations.id, candidate.invitationId))
      .limit(1);
    if (invite?.attemptSequence === attempt.sequence)
      await tx
        .update(identityInvitations)
        .set({ deliveryStatus: "unknown" })
        .where(eq(identityInvitations.id, invite.id));
    await appendAudit(tx, {
      workspaceId: workspaceId(candidate.workspaceId),
      actorUserId: null,
      actorKind: "system",
      action: "identity.invitation.delivery",
      targetType: "invitation",
      targetId: candidate.invitationId,
      metadata: { outcome: "unknown" },
    });
    return true;
  });
}
async function reconcile(
  db: AppDb,
  capability: ServiceCapability,
  candidate: Candidate,
  leaseToken: string,
  outcome: Outcome,
  providerId: string,
): Promise<boolean> {
  assertIdentityCapability(capability);
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select id from identity_workspaces where id=${candidate.workspaceId} for update`,
    );
    await tx.execute(
      sql`select id from identity_invitations where id=${candidate.invitationId} for update`,
    );
    assertIdentityCapability(capability);
    const [attempt] = await tx
      .select()
      .from(identityInvitationAttempts)
      .where(
        and(
          eq(identityInvitationAttempts.id, candidate.attemptId),
          eq(identityInvitationAttempts.leaseToken, leaseToken),
        ),
      )
      .limit(1);
    if (
      !attempt ||
      !(attempt.status === "started" || attempt.status === "unknown")
    )
      return false;
    if (attempt.status === "unknown" && attempt.outcomeCode !== "lease_expired")
      return false;
    const [invite] = await tx
      .select()
      .from(identityInvitations)
      .where(eq(identityInvitations.id, candidate.invitationId))
      .limit(1);
    if (!invite) return false;
    await tx
      .update(identityInvitationAttempts)
      .set({
        status: outcome,
        providerInvitationId: providerId || null,
        outcomeCode:
          outcome === "accepted"
            ? "provider_accepted"
            : outcome === "failed"
              ? "provider_rejected"
              : "provider_unknown",
        updatedAt: new Date(),
      })
      .where(eq(identityInvitationAttempts.id, attempt.id));
    if (invite.attemptSequence === attempt.sequence)
      await tx
        .update(identityInvitations)
        .set({ deliveryStatus: outcome })
        .where(eq(identityInvitations.id, invite.id));
    await appendAudit(tx, {
      workspaceId: workspaceId(candidate.workspaceId),
      actorUserId: null,
      actorKind: "system",
      action: "identity.invitation.delivery",
      targetType: "invitation",
      targetId: candidate.invitationId,
      metadata: { outcome },
    });
    return true;
  });
}

export function runInvitationDeliveries(
  capability: ServiceCapability,
  options: { limit?: number; budgetMs?: number } = {},
): Promise<{
  claimed: number;
  accepted: number;
  failed: number;
  unknown: number;
  cancelled: number;
  remaining: boolean;
}> {
  return runInvitationDeliveriesWithDb(getDb(), capability, options, {
    configured: isClerkInvitationConfigured(),
    send: sendClerkInvitation,
  });
}

export async function runInvitationDeliveriesWithDb(
  db: AppDb,
  capability: ServiceCapability,
  options: { limit?: number; budgetMs?: number },
  provider: {
    configured: boolean;
    send(input: ClerkInvitationInput): Promise<ClerkInvitationResult>;
  },
): Promise<{
  claimed: number;
  accepted: number;
  failed: number;
  unknown: number;
  cancelled: number;
  remaining: boolean;
}> {
  assertIdentityCapability(capability);
  const limit = Math.max(1, Math.min(25, Math.floor(options.limit ?? 10)));
  const budget = Math.max(1_000, Math.min(20_000, options.budgetMs ?? 20_000));
  const started = Date.now();
  const stats = {
    claimed: 0,
    accepted: 0,
    failed: 0,
    unknown: 0,
    cancelled: 0,
    remaining: false,
  };
  const providerConfigured = provider.configured;
  const candidateColumns = {
    attemptId: identityInvitationAttempts.id,
    invitationId: identityInvitations.id,
    workspaceId: identityInvitations.workspaceId,
    initiatorUserId: identityInvitationAttempts.requestedBy,
    email: identityInvitations.email,
    keyId: identityInvitations.keyId,
    nonce: identityInvitations.nonce,
    expiresAt: identityInvitations.expiresAt,
    status: identityInvitationAttempts.status,
  };
  let processed = 0;
  const expiredSkippedWorkspaces: string[] = [];
  const expiredSeenAttempts: string[] = [];
  let expiredScanned = 0;
  while (
    processed < limit &&
    expiredScanned < Math.max(limit * 20, 100) &&
    Date.now() - started < budget
  ) {
    const expiredExclusions = [
      ...(expiredSkippedWorkspaces.length
        ? [
            notInArray(
              identityInvitations.workspaceId,
              expiredSkippedWorkspaces,
            ),
          ]
        : []),
      ...(expiredSeenAttempts.length
        ? [notInArray(identityInvitationAttempts.id, expiredSeenAttempts)]
        : []),
    ];
    const [candidate] = (await db
      .select(candidateColumns)
      .from(identityInvitationAttempts)
      .innerJoin(
        identityInvitations,
        eq(identityInvitations.id, identityInvitationAttempts.invitationId),
      )
      .where(
        and(
          eq(identityInvitationAttempts.status, "started"),
          lte(identityInvitationAttempts.leaseExpiresAt, new Date()),
          ...expiredExclusions,
        ),
      )
      .orderBy(asc(identityInvitationAttempts.leaseExpiresAt))
      .limit(1)) as Candidate[];
    if (!candidate) break;
    expiredScanned++;
    const recovered = await expireLease(db, candidate);
    if (recovered) {
      stats.unknown++;
      processed++;
    } else {
      expiredSeenAttempts.push(candidate.attemptId);
      expiredSkippedWorkspaces.push(candidate.workspaceId);
    }
  }
  const skippedWorkspaces: string[] = [];
  const seenAttempts: string[] = [];
  let scanned = 0;
  while (
    processed < limit &&
    scanned < Math.max(limit * 20, 100) &&
    Date.now() - started < budget
  ) {
    const exclusions = [
      ...(skippedWorkspaces.length
        ? [notInArray(identityInvitations.workspaceId, skippedWorkspaces)]
        : []),
      ...(seenAttempts.length
        ? [notInArray(identityInvitationAttempts.id, seenAttempts)]
        : []),
    ];
    const [candidate] = (await db
      .select(candidateColumns)
      .from(identityInvitationAttempts)
      .innerJoin(
        identityInvitations,
        eq(identityInvitations.id, identityInvitationAttempts.invitationId),
      )
      .where(
        and(eq(identityInvitationAttempts.status, "queued"), ...exclusions),
      )
      .orderBy(asc(identityInvitationAttempts.createdAt))
      .limit(1)) as Candidate[];
    if (!candidate) break;
    scanned++;
    seenAttempts.push(candidate.attemptId);
    if (!providerConfigured) {
      if (await markUnavailable(db, candidate)) processed++;
      else skippedWorkspaces.push(candidate.workspaceId);
      continue;
    }
    const leaseToken = randomUUID();
    let claim:
      | { email: string; token: string; expiresAt: Date }
      | null
      | undefined = null;
    try {
      claim = await tryWithServiceWorkspaceMutation(
        db,
        capability,
        {
          workspaceId: candidate.workspaceId,
          initiatorUserId: candidate.initiatorUserId,
        },
        "member",
        async (tx, ctx) => {
          await tx.execute(
            sql`select id from identity_invitations where id=${candidate.invitationId} for update`,
          );
          const [invite] = await tx
            .select()
            .from(identityInvitations)
            .where(eq(identityInvitations.id, candidate.invitationId))
            .limit(1);
          const [attempt] = await tx
            .select()
            .from(identityInvitationAttempts)
            .where(eq(identityInvitationAttempts.id, candidate.attemptId))
            .limit(1);
          if (!invite || !attempt || attempt.status !== "queued") return null;
          if (ctx.role !== "owner") {
            await tx
              .update(identityInvitationAttempts)
              .set({
                status: "cancelled",
                outcomeCode: "requester_not_owner",
                updatedAt: new Date(),
              })
              .where(eq(identityInvitationAttempts.id, attempt.id));
            await tx
              .update(identityInvitations)
              .set({ deliveryStatus: "unavailable" })
              .where(eq(identityInvitations.id, invite.id));
            await appendAudit(tx, {
              workspaceId: ctx.workspaceId,
              actorUserId: null,
              actorKind: "system",
              action: "identity.invitation.delivery",
              targetType: "invitation",
              targetId: invite.id,
              metadata: { outcome: "cancelled" },
            });
            return null;
          }
          if (invite.status !== "pending" || invite.expiresAt <= new Date()) {
            if (invite.status === "pending")
              await tx
                .update(identityInvitations)
                .set({ status: "expired" })
                .where(eq(identityInvitations.id, invite.id));
            await tx
              .update(identityInvitationAttempts)
              .set({
                status: "cancelled",
                outcomeCode: "invitation_inactive",
                updatedAt: new Date(),
              })
              .where(eq(identityInvitationAttempts.id, attempt.id));
            await tx
              .update(identityInvitations)
              .set({ deliveryStatus: "unavailable" })
              .where(eq(identityInvitations.id, invite.id));
            await appendAudit(tx, {
              workspaceId: ctx.workspaceId,
              actorUserId: null,
              actorKind: "system",
              action: "identity.invitation.delivery",
              targetType: "invitation",
              targetId: invite.id,
              metadata: { outcome: "cancelled" },
            });
            return null;
          }
          await tx
            .update(identityInvitationAttempts)
            .set({
              status: "started",
              leaseToken,
              leaseExpiresAt: new Date(Date.now() + 30_000),
              updatedAt: new Date(),
            })
            .where(eq(identityInvitationAttempts.id, attempt.id));
          return {
            email: invite.email,
            token: reconstructInvitationToken(
              invite.id,
              invite.keyId,
              invite.nonce,
            ),
            expiresAt: invite.expiresAt,
          };
        },
      );
    } catch (error) {
      if (error instanceof IdentityError && error.code === "NOT_FOUND") {
        if (await markCancelled(db, candidate, "requester_removed")) {
          stats.cancelled++;
          processed++;
        } else skippedWorkspaces.push(candidate.workspaceId);
        continue;
      }
      throw error;
    }
    if (claim === undefined) {
      skippedWorkspaces.push(candidate.workspaceId);
      continue;
    }
    if (!claim) {
      stats.cancelled++;
      processed++;
      continue;
    }
    processed++;
    stats.claimed++;
    let providerId = "",
      outcome: Outcome = "accepted";
    try {
      const base = process.env.APP_ORIGIN;
      if (!base)
        throw new ClerkInvitationError(
          "failed",
          "Application origin is not configured.",
        );
      const result = await provider.send({
        emailAddress: claim.email,
        redirectUrl: `${base}/invitations/accept#token=${encodeURIComponent(claim.token)}`,
        expiresInDays: Math.max(
          1,
          Math.ceil((claim.expiresAt.getTime() - Date.now()) / 86_400_000),
        ),
        timeoutMs: Math.max(
          1,
          Math.min(10_000, budget - (Date.now() - started)),
        ),
      });
      providerId = result.invitationId;
    } catch (error) {
      outcome =
        error instanceof ClerkInvitationError ? error.outcome : "unknown";
    }
    const saved = await reconcile(
      db,
      capability,
      candidate,
      leaseToken,
      outcome,
      providerId,
    );
    if (saved) stats[outcome]++;
  }
  stats.remaining = !!(
    await db
      .select({ id: identityInvitationAttempts.id })
      .from(identityInvitationAttempts)
      .where(inArray(identityInvitationAttempts.status, ["queued", "started"]))
      .limit(1)
  )[0];
  return stats;
}
