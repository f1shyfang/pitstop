import "server-only";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { createPlanningSqlConnection } from "./planning-sql-connection";
import type {
  ObservedRelayJobCandidate,
  RelayAuditEvent,
} from "./postgres-relay-store";

type RevokedExpiryOutcome = "recovered" | "member" | "stale";

type LockedRequest = {
  id: string;
  workspace_id: string;
  actor_id: string;
  state: string;
  attempt: number;
  version: number;
  exact_observation: boolean;
};

type LockedAttempt = {
  id: string;
  phase: string;
  lease_token: string;
  billing_reservation_id: string | null;
  settlement_state: string;
  remote_operation_id: string | null;
};

/**
 * Records only a complete, still-current expired observation after the real
 * workspace fence shows that the persisted initiator is no longer a member.
 * The caller owns the AppTx and must keep the audit callback on that same tx.
 */
export async function recordRevokedExpiredExecution(input: {
  tx: AppTx;
  capability: ServiceCapability;
  candidate: ObservedRelayJobCandidate;
  appendAudit(event: RelayAuditEvent): Promise<void>;
}): Promise<RevokedExpiryOutcome> {
  const { tx, capability, candidate } = input;
  assertServiceCapability(capability, "planning.jobs.run");
  if (
    candidate.candidateClass !== "expired_execution" ||
    candidate.state !== "running" ||
    !candidate.requestId ||
    !candidate.workspaceId ||
    !candidate.initiatorId ||
    !Number.isInteger(candidate.attempt) ||
    candidate.attempt < 1 ||
    candidate.attempt > 3 ||
    typeof candidate.leaseToken !== "string" ||
    candidate.leaseToken.length === 0 ||
    !isTimestamp(candidate.nextAttemptAt) ||
    !isTimestamp(candidate.leaseExpiresAt) ||
    !isTimestamp(candidate.updatedAt)
  ) {
    return "stale";
  }

  const connection = createPlanningSqlConnection((statement) =>
    tx.execute(statement),
  );

  const workspace = await connection.query<{ id: string }>(
    `SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE`,
    [candidate.workspaceId],
  );
  assertServiceCapability(capability, "planning.jobs.run");
  if (workspace.rows.length !== 1) return "stale";

  const request = await connection.query<LockedRequest>(
    `SELECT r.id,r.workspace_id,r.actor_id,r.state,r.attempt,r.version,
            (r.state=$3 AND r.actor_id=$4 AND r.attempt=$5
             AND r.next_attempt_at IS NOT DISTINCT FROM $6::timestamptz
             AND r.lease_token IS NOT DISTINCT FROM $7::uuid
             AND r.lease_expires_at IS NOT DISTINCT FROM $8::timestamptz
             AND r.cancel_requested_at IS NOT DISTINCT FROM $9::timestamptz
             AND r.provider_operation_id IS NOT DISTINCT FROM $10
             AND r.updated_at IS NOT DISTINCT FROM $11::timestamptz) AS exact_observation
       FROM planning_requests r
      WHERE r.id=$1 AND r.workspace_id=$2
      FOR UPDATE OF r`,
    [
      candidate.requestId,
      candidate.workspaceId,
      candidate.state,
      candidate.initiatorId,
      candidate.attempt,
      candidate.nextAttemptAt,
      candidate.leaseToken,
      candidate.leaseExpiresAt,
      candidate.cancelRequestedAt,
      candidate.providerOperationId,
      candidate.updatedAt,
    ],
  );
  assertServiceCapability(capability, "planning.jobs.run");
  const lockedRequest = request.rows[0];
  if (!lockedRequest || !lockedRequest.exact_observation) return "stale";
  if (
    lockedRequest.state !== "running" ||
    lockedRequest.version < 1 ||
    lockedRequest.version >= 2_147_483_647
  ) {
    return "stale";
  }

  const attempt = await connection.query<LockedAttempt>(
    `SELECT a.id,a.phase,a.lease_token,a.billing_reservation_id,
            a.settlement_state,a.remote_operation_id
       FROM planning_request_attempts a
      WHERE a.workspace_id=$1 AND a.request_id=$2 AND a.ordinal=$3
        AND a.lease_token=$4::uuid
      FOR UPDATE OF a`,
    [
      candidate.workspaceId,
      candidate.requestId,
      candidate.attempt,
      candidate.leaseToken,
    ],
  );
  assertServiceCapability(capability, "planning.jobs.run");
  const lockedAttempt = attempt.rows[0];
  if (!lockedAttempt || lockedAttempt.lease_token !== candidate.leaseToken)
    return "stale";

  const membership = await connection.query<{ user_id: string }>(
    `SELECT user_id FROM identity_memberships
      WHERE workspace_id=$1 AND user_id=$2 LIMIT 1`,
    [candidate.workspaceId, candidate.initiatorId],
  );
  assertServiceCapability(capability, "planning.jobs.run");
  if (membership.rows.length > 0) return "member";

  if (
    !["prepared", "dispatch_possible", "unknown"].includes(
      lockedAttempt.phase,
    ) ||
    (candidate.providerOperationId !== null &&
      lockedAttempt.remote_operation_id !== null &&
      candidate.providerOperationId !== lockedAttempt.remote_operation_id)
  ) {
    return "stale";
  }

  const hasReservation =
    typeof lockedAttempt.billing_reservation_id === "string" &&
    lockedAttempt.billing_reservation_id.trim().length > 0;
  if (
    (!hasReservation &&
      (lockedAttempt.billing_reservation_id !== null ||
        lockedAttempt.settlement_state !== "not_reserved")) ||
    (hasReservation &&
      lockedAttempt.settlement_state !== "reserved" &&
      lockedAttempt.settlement_state !== "unknown")
  ) {
    return "stale";
  }

  assertServiceCapability(capability, "planning.jobs.run");
  const failedRequest = await connection.query<{ id: string }>(
    `UPDATE planning_requests r
        SET state='failed',error_code='OUTCOME_UNKNOWN',lease_token=NULL,
            lease_expires_at=NULL,updated_at=clock_timestamp(),version=version+1
      WHERE r.id=$1 AND r.workspace_id=$2 AND r.actor_id=$3
        AND r.state='running' AND r.attempt=$4
        AND r.next_attempt_at IS NOT DISTINCT FROM $5::timestamptz
        AND r.lease_token IS NOT DISTINCT FROM $6::uuid
        AND r.lease_expires_at IS NOT DISTINCT FROM $7::timestamptz
        AND r.cancel_requested_at IS NOT DISTINCT FROM $8::timestamptz
        AND r.provider_operation_id IS NOT DISTINCT FROM $9
        AND r.updated_at IS NOT DISTINCT FROM $10::timestamptz
        AND r.lease_expires_at<=clock_timestamp()
        AND r.next_attempt_at<=clock_timestamp()
        AND r.version=$11 AND r.version<2147483647
      RETURNING r.id`,
    [
      candidate.requestId,
      candidate.workspaceId,
      candidate.initiatorId,
      candidate.attempt,
      candidate.nextAttemptAt,
      candidate.leaseToken,
      candidate.leaseExpiresAt,
      candidate.cancelRequestedAt,
      candidate.providerOperationId,
      candidate.updatedAt,
      lockedRequest.version,
    ],
  );
  if (failedRequest.rows.length !== 1) return "stale";

  assertServiceCapability(capability, "planning.jobs.run");
  const unknownAttempt = await connection.query<{ id: string }>(
    `UPDATE planning_request_attempts a
        SET phase='unknown',safe_evidence='INITIATOR_REVOKED_EXPIRED',
            settlement_state=CASE WHEN a.billing_reservation_id IS NOT NULL
                                  THEN 'unknown' ELSE a.settlement_state END,
            ended_at=clock_timestamp()
      WHERE a.id=$1 AND a.workspace_id=$2 AND a.request_id=$3
        AND a.ordinal=$4 AND a.lease_token=$5::uuid
        AND a.phase=$6 AND a.billing_reservation_id IS NOT DISTINCT FROM $7
        AND a.settlement_state=$8
        AND a.remote_operation_id IS NOT DISTINCT FROM $9
        AND a.phase IN ('prepared','dispatch_possible','unknown')
        AND ((a.billing_reservation_id IS NULL AND a.settlement_state='not_reserved')
          OR (a.billing_reservation_id IS NOT NULL
              AND a.settlement_state IN ('reserved','unknown')))
      RETURNING a.id`,
    [
      lockedAttempt.id,
      candidate.workspaceId,
      candidate.requestId,
      candidate.attempt,
      candidate.leaseToken,
      lockedAttempt.phase,
      lockedAttempt.billing_reservation_id,
      lockedAttempt.settlement_state,
      lockedAttempt.remote_operation_id,
    ],
  );
  if (unknownAttempt.rows.length !== 1)
    throw new Error("REVOKED_EXPIRED_ATTEMPT_CHANGED");

  assertServiceCapability(capability, "planning.jobs.run");
  await input.appendAudit({
    workspaceId: candidate.workspaceId,
    actorUserId: candidate.initiatorId,
    targetRequestId: candidate.requestId,
    state: "failed",
    phase: "unknown",
  });
  return "recovered";
}

function isTimestamp(value: Date | string | null | undefined): boolean {
  if (value instanceof Date) return Number.isFinite(value.getTime());
  return (
    typeof value === "string" &&
    value.length > 0 &&
    Number.isFinite(Date.parse(value))
  );
}
