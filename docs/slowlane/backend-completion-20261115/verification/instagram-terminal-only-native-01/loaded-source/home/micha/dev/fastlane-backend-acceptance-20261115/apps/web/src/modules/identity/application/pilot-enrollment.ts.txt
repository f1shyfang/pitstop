import "server-only";
import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import { appendAudit } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { identityOperations } from "@/lib/db/schema";
import {
  workspaceId as toWorkspaceId,
  userId,
} from "@/modules/identity/domain/ids";

export const PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION =
  "pilot-storage-1gib-two-slots-v1" as const;
export const PILOT_OWNER_ENROLLMENT_POLICY_VERSION =
  "mvp-free-pilot-v1" as const;

export type PilotOwnerEnrollmentPolicy = Readonly<{
  policyVersion: typeof PILOT_OWNER_ENROLLMENT_POLICY_VERSION;
  policyHash: string;
  disclosureVersion: typeof PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION;
}>;

export type PilotOwnerEnrollmentIdentity = Readonly<{
  actorUserId: string;
  operationId: string;
  workspaceId: string;
  policyVersion: typeof PILOT_OWNER_ENROLLMENT_POLICY_VERSION;
  policyHash: string;
  disclosureVersion: typeof PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION;
}>;

function operationPayloadHash(
  workspaceId: string,
  policy: PilotOwnerEnrollmentPolicy,
): string {
  const canonicalPayload = JSON.stringify({
    purpose: "pilot_owner_enrollment",
    workspaceId,
    policyVersion: policy.policyVersion,
    policyHash: policy.policyHash,
    disclosureVersion: policy.disclosureVersion,
  });
  return createHash("sha256").update(canonicalPayload, "utf8").digest("hex");
}

function validUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    value,
  );
}

function assertIntent(operationId: string, policy: PilotOwnerEnrollmentPolicy) {
  if (!validUuid(operationId))
    throw new IdentityError("VALIDATION_ERROR", "Operation id is invalid.");
  if (
    policy.policyVersion !== PILOT_OWNER_ENROLLMENT_POLICY_VERSION ||
    !/^[0-9a-f]{64}$/.test(policy.policyHash) ||
    policy.disclosureVersion !== PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Pilot enrollment policy is invalid.",
    );
}

/** Records the user's explicit, replayable owner-enrollment intent in the caller's transaction. */
export async function recordPilotOwnerEnrollmentIntentInTransaction(
  tx: AppTx,
  actor: Actor,
  targetWorkspaceId: string,
  operationId: string,
  policy: PilotOwnerEnrollmentPolicy,
): Promise<void> {
  assertIntent(operationId, policy);
  await requireWorkspaceInTransaction(tx, actor, targetWorkspaceId, "owner");

  const payloadHash = operationPayloadHash(targetWorkspaceId, policy);
  const [prior] = await tx
    .select()
    .from(identityOperations)
    .where(
      and(
        eq(identityOperations.actorUserId, actor.userId),
        eq(identityOperations.operationId, operationId),
      ),
    )
    .limit(1);
  if (prior) {
    if (
      prior.purpose !== "pilot_owner_enrollment" ||
      prior.payloadHash !== payloadHash ||
      prior.resultWorkspaceId !== targetWorkspaceId
    )
      throw new IdentityError("CONFLICT", "Operation key was already used.");
    return;
  }

  await tx.insert(identityOperations).values({
    actorUserId: actor.userId,
    operationId,
    purpose: "pilot_owner_enrollment",
    payloadHash,
    resultWorkspaceId: targetWorkspaceId,
  });
  await appendAudit(tx, {
    workspaceId: toWorkspaceId(targetWorkspaceId),
    actorUserId: userId(actor.userId),
    actorKind: "user",
    action: "identity.workspace.pilot_enrolled",
    targetType: "workspace",
    targetId: targetWorkspaceId,
    metadata: {},
  });
}

/** Lets Billing prove that its grant is backed by this exact Identity intent. */
export async function verifyPilotOwnerEnrollmentInTransaction(
  tx: AppTx,
  identity: PilotOwnerEnrollmentIdentity,
): Promise<boolean> {
  assertIntent(identity.operationId, identity);
  if (!validUuid(identity.actorUserId) || !validUuid(identity.workspaceId))
    return false;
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
      operation.purpose === "pilot_owner_enrollment" &&
      operation.resultWorkspaceId === identity.workspaceId &&
      operation.payloadHash ===
        operationPayloadHash(identity.workspaceId, identity),
  );
}
