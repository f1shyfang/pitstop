import "server-only";
import { randomUUID } from "node:crypto";
import { IdentityError } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import { getPilotStorageComposition } from "@/lib/pilot-storage-composition";
import type { PilotCompetitorRecoveryResult } from "@/modules/billing/application/pilot-ports";
import { PilotPersistenceError } from "@/modules/billing/infrastructure/pilot-repository";
import { PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION } from "../application/pilot-recovery";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class WorkspaceBusyError extends IdentityError {
  constructor() {
    super("CONFLICT", "Workspace is busy. Retry the same recovery request.");
  }
}

function handleOwnerCheckFailure(error: unknown): never {
  // Drizzle wraps the original PostgreSQL lock timeout in its query error.
  const causes = [error, error instanceof Error ? error.cause : null];
  if (
    causes.some(
      (cause) =>
        cause instanceof Error && "code" in cause && cause.code === "55P03",
    )
  )
    throw new WorkspaceBusyError();
  throw error;
}

/** One Identity-owned transaction from current-owner fence to Billing's committed command. */
export async function recoverPilotCompetitorCapacity(
  actor: Actor,
  targetWorkspaceId: string,
  operationId: string,
): Promise<PilotCompetitorRecoveryResult> {
  const { pilot } = getPilotStorageComposition();
  const attempt = () =>
    getDb().transaction(async (tx) => {
      const owner = await requireWorkspaceInTransaction(
        tx,
        actor,
        targetWorkspaceId,
        "owner",
      ).catch(handleOwnerCheckFailure);
      return pilot.recoverPilotCompetitorCapacityInTransaction(tx, owner, {
        operationId,
        disclosureVersion: PILOT_COMPETITOR_RECOVERY_DISCLOSURE_VERSION,
      });
    });
  try {
    return await attempt();
  } catch (error) {
    // Only the owner check can raise this error, before Billing ran. Recheck
    // ownership in a fresh transaction after rollback, at most once.
    if (!(error instanceof WorkspaceBusyError)) throw error;
    return attempt();
  }
}

export function parsePilotCompetitorRecoveryRequest(value: unknown): {
  operationId: string;
} {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 1 ||
    !Object.hasOwn(value, "operationId")
  )
    throw new IdentityError("VALIDATION_ERROR", "Recovery request is invalid.");
  const { operationId } = value as { operationId?: unknown };
  if (typeof operationId !== "string" || !uuid.test(operationId))
    throw new IdentityError("VALIDATION_ERROR", "Operation id is invalid.");
  return { operationId };
}

export function pilotCompetitorRecoveryError(
  error: unknown,
  requestId = randomUUID(),
): Response {
  const identity = error instanceof IdentityError ? error : null;
  const pilot = error instanceof PilotPersistenceError ? error : null;
  const alreadyRecovered =
    pilot !== null &&
    (pilot.code as string) === "PILOT_RECOVERY_ALREADY_EXISTS";
  if (alreadyRecovered)
    return Response.json(
      {
        error: {
          code: "ALREADY_RECOVERED",
          message: "Competitor capacity was already recovered for this grant.",
          requestId,
        },
      },
      { status: 409, headers: { "cache-control": "private, no-store" } },
    );
  const status = identity?.status ?? (pilot ? 503 : 500);
  const code = identity?.code ?? pilot?.code ?? "INTERNAL_ERROR";
  const message =
    identity?.message ??
    (pilot
      ? "Competitor capacity is unavailable."
      : "Competitor capacity could not be recovered.");
  return Response.json(
    { error: { code, message, requestId } },
    { status, headers: { "cache-control": "private, no-store" } },
  );
}
