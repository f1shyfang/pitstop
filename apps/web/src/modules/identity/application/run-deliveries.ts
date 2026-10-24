import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import { appendAudit } from "@/lib/audit";
import { getDb } from "@/lib/db";
import {
  identityInvitationAttempts,
  identityInvitations,
} from "@/lib/db/schema";
import {
  type ServiceCapability,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import { sendClerkInvitation } from "@/modules/identity/infrastructure/clerk-invitation-adapter";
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
export async function runInvitationDeliveries(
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
  const limit = Math.max(1, Math.min(25, Math.floor(options.limit ?? 10))),
    budget = Math.max(1000, Math.min(20_000, options.budgetMs ?? 20_000)),
    started = Date.now();
  const stats = {
    claimed: 0,
    accepted: 0,
    failed: 0,
    unknown: 0,
    cancelled: 0,
    remaining: false,
  };
  const db = getDb();
  const candidates = (await db
    .select({
      attemptId: identityInvitationAttempts.id,
      invitationId: identityInvitations.id,
      workspaceId: identityInvitations.workspaceId,
      initiatorUserId: identityInvitationAttempts.requestedBy,
      email: identityInvitations.email,
      keyId: identityInvitations.keyId,
      nonce: identityInvitations.nonce,
      expiresAt: identityInvitations.expiresAt,
      status: identityInvitationAttempts.status,
    })
    .from(identityInvitationAttempts)
    .innerJoin(
      identityInvitations,
      eq(identityInvitations.id, identityInvitationAttempts.invitationId),
    )
    .where(inArray(identityInvitationAttempts.status, ["queued", "started"]))
    .orderBy(asc(identityInvitationAttempts.createdAt))
    .limit(limit)) as Candidate[];
  for (const candidate of candidates) {
    if (Date.now() - started >= budget) break;
    if (candidate.status === "started") {
      const expired = await withServiceWorkspaceMutation(
        capability,
        {
          workspaceId: candidate.workspaceId,
          initiatorUserId: candidate.initiatorUserId,
        },
        "owner",
        async (tx) => {
          const result = await tx.execute(
            sql`select id,status,lease_expires_at from identity_invitation_attempts where id=${candidate.attemptId} for update`,
          );
          const row = [...result][0] as
            | { id: string; status: string; lease_expires_at: Date | null }
            | undefined;
          if (
            row?.status !== "started" ||
            !row.lease_expires_at ||
            row.lease_expires_at > new Date()
          )
            return false;
          await tx
            .update(identityInvitationAttempts)
            .set({
              status: "unknown",
              outcomeCode: "lease_expired",
              updatedAt: new Date(),
            })
            .where(eq(identityInvitationAttempts.id, candidate.attemptId));
          await tx
            .update(identityInvitations)
            .set({ deliveryStatus: "unknown" })
            .where(eq(identityInvitations.id, candidate.invitationId));
          return true;
        },
      );
      if (expired) stats.unknown++;
      continue;
    }
    const leaseToken = randomUUID();
    const claim = await withServiceWorkspaceMutation(
      capability,
      {
        workspaceId: candidate.workspaceId,
        initiatorUserId: candidate.initiatorUserId,
      },
      "owner",
      async (tx) => {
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
        if (invite.status !== "pending" || invite.expiresAt <= new Date()) {
          await tx
            .update(identityInvitationAttempts)
            .set({
              status: "cancelled",
              outcomeCode: "invitation_inactive",
              updatedAt: new Date(),
            })
            .where(eq(identityInvitationAttempts.id, attempt.id));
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
          workspaceId: invite.workspaceId,
        };
      },
    );
    if (!claim) {
      stats.cancelled++;
      continue;
    }
    stats.claimed++;
    let providerId = "",
      outcome: "accepted" | "failed" | "unknown" = "accepted";
    try {
      const base = process.env.APP_ORIGIN;
      if (!base)
        throw new IdentityError(
          "PROVIDER_UNAVAILABLE",
          "Invitation delivery is not configured.",
        );
      const result = await sendClerkInvitation({
        emailAddress: claim.email,
        redirectUrl: `${base}/invitations/accept#token=${encodeURIComponent(claim.token)}`,
        expiresInDays: Math.max(
          1,
          Math.ceil((claim.expiresAt.getTime() - Date.now()) / 86_400_000),
        ),
      });
      providerId = result.invitationId;
    } catch {
      outcome = "unknown";
    }
    await withServiceWorkspaceMutation(
      capability,
      {
        workspaceId: candidate.workspaceId,
        initiatorUserId: candidate.initiatorUserId,
      },
      "owner",
      async (tx, ctx) => {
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
        if (!attempt || attempt.status !== "started") return;
        await tx
          .update(identityInvitationAttempts)
          .set({
            status: outcome,
            providerInvitationId: providerId || null,
            outcomeCode:
              outcome === "accepted" ? "provider_accepted" : "provider_unknown",
            updatedAt: new Date(),
          })
          .where(eq(identityInvitationAttempts.id, attempt.id));
        await tx
          .update(identityInvitations)
          .set({ deliveryStatus: outcome })
          .where(
            and(
              eq(identityInvitations.id, candidate.invitationId),
              eq(identityInvitations.attemptSequence, attempt.sequence),
            ),
          );
        await appendAudit(tx, {
          workspaceId: ctx.workspaceId,
          actorUserId: null,
          actorKind: "system",
          action: "identity.invitation.delivery",
          targetType: "invitation",
          targetId: candidate.invitationId,
          metadata: { outcome },
        });
      },
    );
    stats[outcome]++;
  }
  stats.remaining = !!(
    await db
      .select({ id: identityInvitationAttempts.id })
      .from(identityInvitationAttempts)
      .where(eq(identityInvitationAttempts.status, "queued"))
      .limit(1)
  )[0];
  return stats;
}
