import "server-only";
import { IdentityError } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import { getPilotStorageComposition } from "@/lib/pilot-storage-composition";
import type { PilotDecision } from "@/modules/billing/application/pilot-ports";
import {
  beginPilotEnrollmentInTransaction,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
  readPilotActorSlotsInTransaction,
} from "@/modules/billing/application/pilot-service";
import { PILOT_POLICY } from "@/modules/billing/domain/pilot-policy";
import { PilotPersistenceError } from "@/modules/billing/infrastructure/pilot-repository";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "../application/pilot-enrollment";

const enrollmentPolicy = {
  policyVersion: PILOT_POLICY_VERSION,
  policyHash: PILOT_POLICY_HASH,
  disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
} as const;

export type PilotOwnerEnrollmentResult = PilotDecision &
  Readonly<{
    enrollment: {
      disclosureVersion: typeof PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION;
      actorSlots: {
        used: number;
        remaining: number;
        limit: number;
      };
    };
  }>;

export async function enrollWorkspaceOwnerInFreePilot(
  actor: Actor,
  targetWorkspaceId: string,
  operationId: string,
) {
  const { pilot } = getPilotStorageComposition();
  return getDb().transaction(async (tx) => {
    const actorLock = await beginPilotEnrollmentInTransaction(tx, actor);
    const owner = await requireWorkspaceInTransaction(
      tx,
      actor,
      targetWorkspaceId,
      "owner",
    );
    await recordPilotOwnerEnrollmentIntentInTransaction(
      tx,
      actor,
      targetWorkspaceId,
      operationId,
      enrollmentPolicy,
    );
    const decision = await pilot.grantPilotWorkspaceInTransaction(
      tx,
      owner,
      { operationId, source: "owner_enrollment" },
      actorLock,
    );
    const slots = await readPilotActorSlotsInTransaction(tx, actor);
    return {
      ...decision,
      enrollment: {
        disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
        actorSlots: {
          used: slots.slotsUsed,
          remaining: slots.slotsRemaining,
          limit: PILOT_POLICY.enrollmentSlotsPerVerifiedActor,
        },
      },
    } satisfies PilotOwnerEnrollmentResult;
  });
}

export function pilotEnrollmentError(
  error: unknown,
  requestId: string,
  operation: "read" | "enroll",
): Response {
  const identity = error instanceof IdentityError ? error : null;
  const pilot = error instanceof PilotPersistenceError ? error : null;
  const status = identity?.status ?? (pilot ? 503 : 500);
  const code = identity?.code ?? pilot?.code ?? "INTERNAL_ERROR";
  const message =
    identity?.message ??
    (pilot
      ? "Pilot storage is unavailable."
      : operation === "enroll"
        ? "Pilot enrollment could not be completed."
        : "Pilot summary could not be read.");
  return Response.json(
    { error: { code, message, requestId } },
    { status, headers: { "cache-control": "private, no-store" } },
  );
}

export function parsePilotEnrollmentRequest(value: unknown): {
  operationId: string;
} {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !Object.hasOwn(value, "operationId")
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Enrollment request is invalid.",
    );
  const { operationId } = value as { operationId?: unknown };
  if (
    typeof operationId !== "string" ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      operationId,
    )
  )
    throw new IdentityError("VALIDATION_ERROR", "Operation id is invalid.");
  return { operationId };
}
