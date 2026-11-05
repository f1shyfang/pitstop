import "server-only";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import { appendAudit } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import { identityOperations } from "@/lib/db/schema";
import {
  workspaceId as toWorkspaceId,
  userId,
} from "@/modules/identity/domain/ids";

export const PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION =
  "current-competitor-capacity-v1" as const;
export const PILOT_COMPETITOR_RECOVERY_POLICY_VERSION =
  "mvp-free-pilot-v1" as const;

/** Internal Identity proof tuple assembled by Billing from its locked grant. */
export type PilotCompetitorRecoveryIdentity = Readonly<{
  actorUserId: string;
  operationId: string;
  workspaceId: string;
  grantId: string;
  policyVersion: typeof PILOT_COMPETITOR_RECOVERY_POLICY_VERSION;
  policyHash: string;
  disclosureVersion: typeof PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION;
}>;

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function payloadHash(identity: PilotCompetitorRecoveryIdentity): string {
  // Keep the canonical field order stable: this is a permanent operation identity.
  return createHash("sha256")
    .update(
      JSON.stringify({
        purpose: "pilot_competitor_recovery",
        actorUserId: identity.actorUserId,
        workspaceId: identity.workspaceId,
        grantId: identity.grantId,
        policyVersion: identity.policyVersion,
        policyHash: identity.policyHash,
        disclosureVersion: identity.disclosureVersion,
      }),
      "utf8",
    )
    .digest("hex");
}

function validIdentity(identity: PilotCompetitorRecoveryIdentity): boolean {
  return (
    uuid.test(identity.actorUserId) &&
    uuid.test(identity.operationId) &&
    uuid.test(identity.workspaceId) &&
    uuid.test(identity.grantId) &&
    identity.policyVersion === PILOT_COMPETITOR_RECOVERY_POLICY_VERSION &&
    /^[0-9a-f]{64}$/.test(identity.policyHash) &&
    identity.disclosureVersion === PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION
  );
}

/**
 * Persist the exact owner request in Billing's caller transaction. The caller
 * has already fenced the current workspace owner; this helper adds no slot or
 * grant authority of its own.
 */
export async function recordPilotCompetitorRecoveryIntentInTransaction(
  tx: AppTx,
  actor: Actor,
  identity: PilotCompetitorRecoveryIdentity,
): Promise<"recorded" | "reused"> {
  if (
    !uuid.test(identity.actorUserId) ||
    !uuid.test(identity.operationId) ||
    identity.actorUserId !== actor.userId
  )
    throw new IdentityError("VALIDATION_ERROR", "Recovery intent is invalid.");

  const [prior] = await tx
    .select({
      purpose: identityOperations.purpose,
      payloadHash: identityOperations.payloadHash,
      resultWorkspaceId: identityOperations.resultWorkspaceId,
    })
    .from(identityOperations)
    .where(
      and(
        eq(identityOperations.actorUserId, identity.actorUserId),
        eq(identityOperations.operationId, identity.operationId),
      ),
    )
    .limit(1);

  if (prior) {
    if (
      !validIdentity(identity) ||
      prior.purpose !== "pilot_competitor_recovery" ||
      prior.payloadHash !== payloadHash(identity) ||
      prior.resultWorkspaceId !== identity.workspaceId
    )
      throw new IdentityError("CONFLICT", "Operation key was already used.");
    return "reused";
  }

  if (!validIdentity(identity))
    throw new IdentityError("VALIDATION_ERROR", "Recovery intent is invalid.");
  const hash = payloadHash(identity);

  await tx.insert(identityOperations).values({
    actorUserId: identity.actorUserId,
    operationId: identity.operationId,
    purpose: "pilot_competitor_recovery",
    payloadHash: hash,
    resultWorkspaceId: identity.workspaceId,
  });
  await appendAudit(tx, {
    workspaceId: toWorkspaceId(identity.workspaceId),
    actorUserId: userId(identity.actorUserId),
    actorKind: "user",
    action: "identity.workspace.pilot_competitor_recovered",
    targetType: "workspace",
    targetId: identity.workspaceId,
    metadata: {},
  });
  return "recorded";
}

/** Billing independently verifies the same permanent tuple before acceptance or replay. */
export async function verifyPilotCompetitorRecoveryInTransaction(
  tx: AppTx,
  identity: PilotCompetitorRecoveryIdentity,
): Promise<boolean> {
  if (!validIdentity(identity)) return false;
  const [operation] = await tx
    .select({
      purpose: identityOperations.purpose,
      payloadHash: identityOperations.payloadHash,
      resultWorkspaceId: identityOperations.resultWorkspaceId,
    })
    .from(identityOperations)
    .where(
      and(
        eq(identityOperations.actorUserId, identity.actorUserId),
        eq(identityOperations.operationId, identity.operationId),
      ),
    )
    .limit(1);
  return Boolean(
    operation &&
      operation.purpose === "pilot_competitor_recovery" &&
      operation.resultWorkspaceId === identity.workspaceId &&
      operation.payloadHash === payloadHash(identity),
  );
}
