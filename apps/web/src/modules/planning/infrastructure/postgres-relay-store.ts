import "server-only";
import { randomUUID } from "node:crypto";
import type {
  RelayJob,
  RelayJobStore,
  RelaySettlement,
  ValidatedRelayOutput,
} from "../application/relay-worker";
import type { PlanningSqlConnection } from "./postgres-repository";
import type { RelayOperation } from "./relay-gateway";

export type RelayJobCandidate = {
  requestId: string;
  workspaceId: string;
  initiatorId: string;
};

export type RelayAuditEvent = {
  workspaceId: string;
  actorUserId: string;
  targetRequestId: string;
  state:
    | "pending"
    | "running"
    | "succeeded"
    | "failed"
    | "unavailable"
    | "denied"
    | "cancelled";
  phase:
    | "prepared"
    | "dispatch_possible"
    | "completed"
    | "confirmed_no_execution"
    | "unknown"
    | "settlement_pending"
    | "settlement_captured"
    | "settlement_released";
};
export type RelayAuditState = RelayAuditEvent["state"];
export type RelayAuditAppender = (event: RelayAuditEvent) => Promise<void>;

/**
 * Adapter to Identity's service-job transaction. Candidate discovery is read-only;
 * every claim and subsequent mutation runs inside the initiating member's current
 * workspace fence and the supplied AppTx. Implementations must not open another DB
 * connection from inside `withServiceWorkspaceMutation`.
 */
export interface PlanningRelayDatabase {
  listCandidates(limit: number): Promise<RelayJobCandidate[]>;
  listSettlementCandidates(limit: number): Promise<RelayJobCandidate[]>;
  withServiceWorkspaceMutation<T>(
    scope: { workspaceId: string; initiatorUserId: string },
    run: (
      tx: PlanningSqlConnection,
      appendAudit: RelayAuditAppender,
    ) => Promise<T>,
  ): Promise<T>;
}

export type RelayJobAuthorizer = (
  tx: PlanningSqlConnection,
  job: RelayJob,
) => Promise<"allowed" | "denied" | "unavailable">;

type AttemptRow = {
  request_id: string;
  workspace_id: string;
  actor_id: string;
  kind: "chat" | "angle_suggestion";
  input: unknown;
  attempt: number;
  lease_token: string;
  lease_expires_at: Date | string;
  attempt_id: string;
  started_at: Date | string;
};

function asDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

export class PostgresRelayJobStore implements RelayJobStore {
  constructor(
    private readonly database: PlanningRelayDatabase,
    private readonly authorizeJob: RelayJobAuthorizer,
  ) {}

  async claim(limit: number, leaseMs: number): Promise<RelayJob[]> {
    const boundedLimit = Math.max(1, Math.min(Math.floor(limit), 5));
    const boundedLease = Math.max(
      5_000,
      Math.min(Math.floor(leaseMs), 120_000),
    );
    const candidates = await this.database.listCandidates(boundedLimit * 4);
    const jobs: RelayJob[] = [];
    for (const candidate of candidates) {
      if (jobs.length >= boundedLimit) break;
      const job = await this.database.withServiceWorkspaceMutation(
        {
          workspaceId: candidate.workspaceId,
          initiatorUserId: candidate.initiatorId,
        },
        async (tx, appendAudit) => {
          // Expired work is never dispatched again. A prepared attempt proves no
          // possible call; a dispatch marker is conservatively outcome-unknown.
          const expired = await tx.query<{
            phase: string | null;
            attempt_id: string | null;
            billing_reservation_id: string | null;
          }>(
            `WITH expired AS (
               SELECT r.id,r.workspace_id,r.lease_token,a.id AS attempt_id,a.phase,
                      a.billing_reservation_id
                 FROM planning_requests r
                 LEFT JOIN planning_request_attempts a
                   ON a.request_id=r.id AND a.workspace_id=r.workspace_id
                  AND a.lease_token=r.lease_token
                WHERE r.id=$1 AND r.workspace_id=$2 AND r.actor_id=$3
                  AND r.state='running' AND r.lease_expires_at<=clock_timestamp()
                FOR UPDATE OF r
             ), closed_attempt AS (
               UPDATE planning_request_attempts a
                  SET phase=CASE WHEN e.phase='prepared' THEN 'confirmed_no_execution' ELSE 'unknown' END,
                      safe_evidence='LEASE_EXPIRED_RECOVERY',ended_at=now()
                 FROM expired e WHERE a.id=e.attempt_id AND a.workspace_id=e.workspace_id
             )
             UPDATE planning_requests r
                SET state='failed',error_code=CASE
                      WHEN e.phase='prepared' THEN 'PROVIDER_FAILED'
                      ELSE 'OUTCOME_UNKNOWN' END,
                    lease_token=NULL,lease_expires_at=NULL,updated_at=now(),version=version+1
               FROM expired e
              WHERE r.id=e.id AND r.workspace_id=e.workspace_id
              RETURNING e.phase,e.attempt_id,e.billing_reservation_id`,
            [candidate.requestId, candidate.workspaceId, candidate.initiatorId],
          );
          for (const item of expired.rows) {
            await this.audit(
              appendAudit,
              candidate,
              "failed",
              item.phase === "prepared" ? "confirmed_no_execution" : "unknown",
            );
            if (item.attempt_id && item.billing_reservation_id) {
              await this.enqueueSettlement(
                tx,
                {
                  requestId: candidate.requestId,
                  workspaceId: candidate.workspaceId,
                  initiatorId: candidate.initiatorId,
                  attemptId: item.attempt_id,
                  attemptNumber: 1,
                  kind: "chat",
                  input: {},
                  leaseToken: "expired",
                  leaseExpiresAt: new Date(0),
                },
                item.phase === "prepared"
                  ? {
                      action: "release",
                      reservationId: item.billing_reservation_id,
                      reason: "CONFIRMED_NO_EXECUTION",
                    }
                  : {
                      action: "retain",
                      reservationId: item.billing_reservation_id,
                    },
                appendAudit,
              );
            }
          }
          const token = randomUUID();
          const claim = await tx.query<AttemptRow>(
            `UPDATE planning_requests r
                SET state='running', lease_token=$3,
                    lease_expires_at=clock_timestamp() + ($4::integer * interval '1 millisecond'),
                    error_code=NULL, version=version+1, updated_at=now()
              WHERE r.id=$1 AND r.workspace_id=$2 AND r.actor_id=$5
                AND r.state='pending' AND r.next_attempt_at <= now()
                AND r.cancel_requested_at IS NULL
                AND r.attempt BETWEEN 1 AND 3
              RETURNING r.id AS request_id, r.workspace_id, r.actor_id, r.kind,
                        CASE WHEN r.kind='chat' THEN
                          (SELECT jsonb_build_object('intent',m.intent,'text',m.text)
                             FROM planning_messages m WHERE m.workspace_id=r.workspace_id
                               AND m.request_id=r.id AND m.role='user' ORDER BY m.sequence LIMIT 1)
                          ELSE r.input END AS input,
                        r.attempt, r.lease_token, r.lease_expires_at`,
            [
              candidate.requestId,
              candidate.workspaceId,
              token,
              boundedLease,
              candidate.initiatorId,
            ],
          );
          const request = claim.rows[0];
          if (!request) return null;
          const attempt = await tx.query<{
            id: string;
            started_at: Date | string;
          }>(
            `INSERT INTO planning_request_attempts
               (workspace_id, request_id, ordinal, lease_token, phase)
             VALUES ($1,$2,$3,$4,'prepared')
             ON CONFLICT (workspace_id,request_id,ordinal) DO NOTHING
             RETURNING id, started_at`,
            [
              candidate.workspaceId,
              candidate.requestId,
              request.attempt,
              token,
            ],
          );
          let attemptId = attempt.rows[0]?.id;
          let startedAt = attempt.rows[0]?.started_at;
          if (!attemptId) {
            const existing = await tx.query<{
              id: string;
              started_at: Date | string;
            }>(
              `SELECT id,started_at FROM planning_request_attempts
                WHERE workspace_id=$1 AND request_id=$2 AND ordinal=$3
                  AND lease_token=$4 AND phase='prepared'`,
              [
                candidate.workspaceId,
                candidate.requestId,
                request.attempt,
                token,
              ],
            );
            attemptId = existing.rows[0]?.id;
            startedAt = existing.rows[0]?.started_at;
          }
          if (!attemptId || !startedAt)
            throw new Error("RELAY_ATTEMPT_CREATE_FAILED");
          await this.audit(appendAudit, candidate, "running", "prepared");
          return {
            request,
            attemptId,
            startedAt,
          };
        },
      );
      if (!job) continue;
      jobs.push({
        requestId: job.request.request_id,
        workspaceId: job.request.workspace_id,
        initiatorId: job.request.actor_id,
        attemptId: job.attemptId,
        attemptNumber: job.request.attempt,
        kind: job.request.kind,
        input: job.request.input,
        leaseToken: job.request.lease_token,
        leaseExpiresAt: asDate(job.request.lease_expires_at),
      });
    }
    return jobs;
  }

  async authorize(
    job: RelayJob,
  ): Promise<"allowed" | "denied" | "unavailable"> {
    return this.withJob(job, (tx) => this.authorizeJob(tx, job));
  }

  async claimReconciliation(
    limit: number,
    leaseMs: number,
  ): Promise<RelayJob[]> {
    const boundedLimit = Math.max(1, Math.min(Math.floor(limit), 5));
    const boundedLease = Math.max(
      5_000,
      Math.min(Math.floor(leaseMs), 120_000),
    );
    const candidates = await this.database.listCandidates(boundedLimit * 4);
    const jobs: RelayJob[] = [];
    for (const candidate of candidates) {
      if (jobs.length >= boundedLimit) break;
      const claimed = await this.database.withServiceWorkspaceMutation(
        {
          workspaceId: candidate.workspaceId,
          initiatorUserId: candidate.initiatorId,
        },
        async (tx, appendAudit) => {
          const token = randomUUID();
          const result = await tx.query<
            AttemptRow & { provider_operation_id: string }
          >(
            `UPDATE planning_requests r
                SET state='running',lease_token=$3,
                    lease_expires_at=clock_timestamp()+($4::integer*interval '1 millisecond'),
                    updated_at=now(),version=version+1
              WHERE r.id=$1 AND r.workspace_id=$2 AND r.actor_id=$5
                AND r.state='failed' AND r.error_code='OUTCOME_UNKNOWN'
                AND r.provider_operation_id IS NOT NULL AND r.next_attempt_at<=now()
                AND r.cancel_requested_at IS NULL
              RETURNING r.id AS request_id,r.workspace_id,r.actor_id,r.kind,
                        CASE WHEN r.kind='chat' THEN
                          (SELECT jsonb_build_object('intent',m.intent,'text',m.text)
                             FROM planning_messages m WHERE m.workspace_id=r.workspace_id
                               AND m.request_id=r.id AND m.role='user' ORDER BY m.sequence LIMIT 1)
                          ELSE r.input END AS input,
                        r.attempt,r.lease_token,r.lease_expires_at,r.provider_operation_id`,
            [
              candidate.requestId,
              candidate.workspaceId,
              token,
              boundedLease,
              candidate.initiatorId,
            ],
          );
          const request = result.rows[0];
          if (!request) return null;
          const attempt = await tx.query<{ id: string }>(
            `UPDATE planning_request_attempts SET lease_token=$3
              WHERE request_id=$1 AND workspace_id=$2 AND ordinal=$4 AND phase='unknown'
              RETURNING id`,
            [
              candidate.requestId,
              candidate.workspaceId,
              token,
              request.attempt,
            ],
          );
          const attemptId = attempt.rows[0]?.id;
          if (!attemptId) throw new Error("RELAY_RECOVERY_ATTEMPT_MISSING");
          await this.audit(appendAudit, candidate, "running", "unknown");
          return { request, attemptId };
        },
      );
      if (!claimed) continue;
      jobs.push({
        requestId: claimed.request.request_id,
        workspaceId: claimed.request.workspace_id,
        initiatorId: claimed.request.actor_id,
        attemptId: claimed.attemptId,
        attemptNumber: claimed.request.attempt,
        kind: claimed.request.kind,
        input: claimed.request.input,
        leaseToken: claimed.request.lease_token,
        leaseExpiresAt: asDate(claimed.request.lease_expires_at),
        providerOperationId: claimed.request.provider_operation_id,
      });
    }
    return jobs;
  }

  async recordReservation(
    job: RelayJob,
    reservationId: string,
  ): Promise<boolean> {
    return this.withJob(job, async (tx, appendAudit) => {
      if ((await this.authorizeJob(tx, job)) !== "allowed") return false;
      const result = await tx.query(
        `UPDATE planning_request_attempts a
            SET billing_reservation_id=$4, settlement_state='reserved'
           FROM planning_requests r
          WHERE a.id=$1 AND a.workspace_id=$2 AND a.request_id=$3
            AND a.lease_token=$5 AND a.phase='prepared'
            AND r.id=a.request_id AND r.workspace_id=a.workspace_id
            AND r.state='running' AND r.lease_token=$5
            AND r.lease_expires_at>clock_timestamp() AND r.cancel_requested_at IS NULL
            AND (a.billing_reservation_id IS NULL OR a.billing_reservation_id=$4)
          RETURNING a.id`,
        [
          job.attemptId,
          job.workspaceId,
          job.requestId,
          reservationId,
          job.leaseToken,
        ],
      );
      const changed = (result.rowCount ?? result.rows.length) === 1;
      if (changed)
        await this.auditForJob(appendAudit, job, "running", "prepared");
      return changed;
    });
  }

  async markDispatchPossible(job: RelayJob): Promise<boolean> {
    return this.withJob(job, async (tx, appendAudit) => {
      if ((await this.authorizeJob(tx, job)) !== "allowed") return false;
      const result = await tx.query(
        `UPDATE planning_request_attempts a
            SET phase='dispatch_possible', dispatch_marked_at=now()
           FROM planning_requests r
          WHERE a.id=$1 AND a.workspace_id=$2 AND a.request_id=$3
            AND a.lease_token=$4 AND a.phase='prepared'
            AND a.billing_reservation_id IS NOT NULL
            AND r.id=a.request_id AND r.workspace_id=a.workspace_id
            AND r.state='running' AND r.lease_token=$4
            AND r.lease_expires_at>clock_timestamp() AND r.cancel_requested_at IS NULL
          RETURNING a.id`,
        [job.attemptId, job.workspaceId, job.requestId, job.leaseToken],
      );
      const changed = (result.rowCount ?? result.rows.length) === 1;
      if (changed)
        await this.auditForJob(
          appendAudit,
          job,
          "running",
          "dispatch_possible",
        );
      return changed;
    });
  }

  async recordOperation(job: RelayJob, operationId: string): Promise<void> {
    await this.withJob(job, async (tx, appendAudit) => {
      const attempt = await tx.query<{ id: string }>(
        `UPDATE planning_request_attempts a
            SET remote_operation_id=$4
          WHERE a.id=$1 AND a.workspace_id=$2 AND a.request_id=$3
            AND a.lease_token=$5 AND a.phase='dispatch_possible'
          RETURNING a.id`,
        [
          job.attemptId,
          job.workspaceId,
          job.requestId,
          operationId,
          job.leaseToken,
        ],
      );
      const request = await tx.query<{ id: string }>(
        `UPDATE planning_requests SET provider_operation_id=$3, updated_at=now()
          WHERE id=$1 AND workspace_id=$2 AND lease_token=$4 AND state='running'
          RETURNING id`,
        [job.requestId, job.workspaceId, operationId, job.leaseToken],
      );
      if (attempt.rows.length) {
        const state = request.rows.length
          ? "running"
          : (
              await tx.query<{ state: RelayAuditState }>(
                `SELECT state FROM planning_requests WHERE id=$1 AND workspace_id=$2`,
                [job.requestId, job.workspaceId],
              )
            ).rows[0]?.state;
        if (!state) return;
        await this.auditForJob(appendAudit, job, state, "dispatch_possible");
      }
    });
  }

  async recordAttemptFailure(
    job: RelayJob,
    phase: "confirmed_no_execution" | "unknown",
    errorCode: string,
  ): Promise<void> {
    await this.withJob(job, async (tx, appendAudit) => {
      const attempt = await tx.query<{ id: string }>(
        `UPDATE planning_request_attempts a
            SET phase=$4, safe_evidence=$5, ended_at=now()
           FROM planning_requests r
          WHERE a.id=$1 AND a.workspace_id=$2 AND a.request_id=$3
            AND a.lease_token=$6 AND a.phase IN ('prepared','dispatch_possible','unknown')
            AND r.id=a.request_id AND r.workspace_id=a.workspace_id
            AND r.state='running' AND r.lease_token=$6
          RETURNING a.id`,
        [
          job.attemptId,
          job.workspaceId,
          job.requestId,
          phase,
          errorCode.slice(0, 500),
          job.leaseToken,
        ],
      );
      if (!attempt.rows.length) return;
      const request = await tx.query<{ id: string }>(
        `UPDATE planning_requests SET state='failed', error_code=$3,
            lease_token=NULL, lease_expires_at=NULL, updated_at=now(), version=version+1
          WHERE id=$1 AND workspace_id=$2 AND state='running' AND lease_token=$4`,
        [
          job.requestId,
          job.workspaceId,
          errorCode.slice(0, 64),
          job.leaseToken,
        ],
      );
      if (request.rows.length)
        await this.auditForJob(appendAudit, job, "failed", phase);
    });
  }

  async finish(
    job: RelayJob,
    operation: RelayOperation,
    validated: ValidatedRelayOutput,
  ): Promise<boolean> {
    return this.withJob(job, async (tx, appendAudit) => {
      if ((await this.authorizeJob(tx, job)) !== "allowed") return false;
      const request = await tx.query<{
        thread_id: string | null;
        actor_id: string;
      }>(
        `UPDATE planning_requests SET state='succeeded', lease_token=NULL,
            lease_expires_at=NULL, error_code=NULL, updated_at=now(), version=version+1
          WHERE id=$1 AND workspace_id=$2 AND state='running' AND lease_token=$3
            AND lease_expires_at>clock_timestamp() AND cancel_requested_at IS NULL
          RETURNING thread_id,actor_id`,
        [job.requestId, job.workspaceId, job.leaseToken],
      );
      const row = request.rows[0];
      if (!row) return false;
      const attemptUpdate = await tx.query<{ id: string }>(
        `UPDATE planning_request_attempts
            SET phase='completed', completed_at=now(), ended_at=now(),
                remote_operation_id=$3, delivery_reference=$4, billable_units=$5,
                validated_output=$6::text::jsonb, settlement_state='capture_pending'
          WHERE id=$1 AND workspace_id=$2 AND lease_token=$7
            AND phase IN ('dispatch_possible','unknown')
          RETURNING id`,
        [
          job.attemptId,
          job.workspaceId,
          operation.operationId,
          operation.billableDelivery?.reference ?? null,
          operation.billableDelivery?.units ?? null,
          JSON.stringify(validated),
          job.leaseToken,
        ],
      );
      if (!attemptUpdate.rows[0]) throw new Error("RELAY_ATTEMPT_FENCE_LOST");
      await this.auditForJob(appendAudit, job, "succeeded", "completed");
      if (job.kind === "chat") {
        if (!row.thread_id) throw new Error("RELAY_CHAT_THREAD_MISSING");
        const message = validated as Extract<
          ValidatedRelayOutput,
          { kind: "chat" }
        >;
        const sequence = await tx.query<{ sequence: number }>(
          `UPDATE planning_threads SET next_sequence=next_sequence+1, updated_at=now()
            WHERE id=$1 AND workspace_id=$2 RETURNING next_sequence-1 AS sequence`,
          [row.thread_id, job.workspaceId],
        );
        const allocated = sequence.rows[0]?.sequence;
        if (allocated === undefined) throw new Error("RELAY_THREAD_NOT_FOUND");
        const inserted = await tx.query<{ id: string }>(
          `INSERT INTO planning_messages
             (workspace_id,thread_id,sequence,role,text,intent,request_id,created_by)
           VALUES ($1,$2,$3,'assistant',$4,'general',$5,$6) RETURNING id`,
          [
            job.workspaceId,
            row.thread_id,
            allocated,
            message.text,
            job.requestId,
            row.actor_id,
          ],
        );
        if (message.proposal) {
          await tx.query(
            `INSERT INTO planning_proposals
               (workspace_id,thread_id,request_id,message_id,draft_payload,created_by)
             VALUES ($1,$2,$3,$4,$5::text::jsonb,$6)`,
            [
              job.workspaceId,
              row.thread_id,
              job.requestId,
              inserted.rows[0]?.id,
              JSON.stringify(message.proposal),
              row.actor_id,
            ],
          );
        }
      } else {
        const output = validated as Extract<
          ValidatedRelayOutput,
          { kind: "angle_suggestion" }
        >;
        if (!operation.adapterId || !operation.modelId)
          throw new Error("RELAY_PROVIDER_METADATA_MISSING");
        await tx.query(
          `INSERT INTO planning_suggestion_results
             (workspace_id,request_id,suggestions,adapter_id,model_id)
           VALUES ($1,$2,$3::text::jsonb,$4,$5)`,
          [
            job.workspaceId,
            job.requestId,
            JSON.stringify(output.suggestions),
            operation.adapterId,
            operation.modelId,
          ],
        );
      }
      if (operation.billableDelivery) {
        await this.enqueueSettlement(
          tx,
          job,
          {
            action: "capture",
            reservationId: "__attempt_reservation__",
            deliveryReference: operation.billableDelivery.reference,
            units: operation.billableDelivery.units,
          },
          appendAudit,
        );
      }
      return true;
    });
  }

  async scheduleReconcile(
    job: RelayJob,
    operationId: string,
    runAt: Date,
  ): Promise<void> {
    await this.withJob(job, async (tx, appendAudit) => {
      const changed = await tx.query<{
        attempt_updated: boolean;
        request_updated: boolean;
      }>(
        `WITH eligible AS (
           SELECT id,workspace_id FROM planning_requests
            WHERE id=$1 AND workspace_id=$2 AND state='running'
              AND lease_token=$5 AND lease_expires_at>clock_timestamp()
              AND cancel_requested_at IS NULL
            FOR UPDATE
         ), attempt AS (
           UPDATE planning_request_attempts a
              SET phase='unknown',remote_operation_id=$3,
                  safe_evidence='RECONCILIATION_SCHEDULED',ended_at=clock_timestamp()
             FROM eligible e
            WHERE a.id=$6 AND a.workspace_id=e.workspace_id
              AND a.request_id=e.id AND a.lease_token=$5
              AND a.phase IN ('dispatch_possible','unknown')
              AND (a.remote_operation_id IS NULL OR a.remote_operation_id=$3)
              AND EXISTS (SELECT 1 FROM planning_requests r
                WHERE r.id=e.id AND r.workspace_id=e.workspace_id
                  AND r.state='running' AND r.lease_token=$5
                  AND r.lease_expires_at>clock_timestamp()
                  AND r.cancel_requested_at IS NULL)
            RETURNING a.id
         ), request_update AS (
           UPDATE planning_requests SET provider_operation_id=$3,
             next_attempt_at=$4,state='failed',error_code='OUTCOME_UNKNOWN',
             lease_token=NULL,lease_expires_at=NULL,updated_at=clock_timestamp(),version=version+1
            WHERE id=$1 AND workspace_id=$2 AND state='running' AND lease_token=$5
              AND lease_expires_at>clock_timestamp() AND cancel_requested_at IS NULL
              AND (provider_operation_id IS NULL OR provider_operation_id=$3)
              AND EXISTS (SELECT 1 FROM attempt)
            RETURNING id
         )
         SELECT EXISTS (SELECT 1 FROM attempt) AS attempt_updated,
                EXISTS (SELECT 1 FROM request_update) AS request_updated`,
        [
          job.requestId,
          job.workspaceId,
          operationId,
          runAt,
          job.leaseToken,
          job.attemptId,
        ],
      );
      if (changed.rows[0]?.attempt_updated && !changed.rows[0]?.request_updated)
        throw new Error("RELAY_RECONCILE_REQUEST_MISSING");
      if (changed.rows[0]?.request_updated)
        await this.auditForJob(appendAudit, job, "failed", "unknown");
    });
  }

  async recordInvalidCompletion(
    job: RelayJob,
    operationId: string,
    errorCode: string,
  ): Promise<void> {
    await this.withJob(job, async (tx, appendAudit) => {
      const attempt = await tx.query<{ id: string }>(
        `UPDATE planning_request_attempts a SET phase='completed', completed_at=now(),
            ended_at=now(), remote_operation_id=$3, safe_evidence=$4, settlement_state='unknown'
          FROM planning_requests r
          WHERE a.id=$1 AND a.workspace_id=$2 AND a.request_id=$5 AND a.lease_token=$6
            AND r.id=a.request_id AND r.workspace_id=a.workspace_id
            AND r.state='running' AND r.lease_token=$6
          RETURNING a.id`,
        [
          job.attemptId,
          job.workspaceId,
          operationId,
          errorCode.slice(0, 500),
          job.requestId,
          job.leaseToken,
        ],
      );
      if (!attempt.rows.length) return;
      const request = await tx.query<{ id: string }>(
        `UPDATE planning_requests SET state='failed',error_code=$3,lease_token=NULL,
            lease_expires_at=NULL,updated_at=now(),version=version+1
          WHERE id=$1 AND workspace_id=$2 AND state='running' AND lease_token=$4`,
        [
          job.requestId,
          job.workspaceId,
          errorCode.slice(0, 64),
          job.leaseToken,
        ],
      );
      if (request.rows.length)
        await this.auditForJob(appendAudit, job, "failed", "completed");
    });
  }

  async setTerminal(
    job: RelayJob,
    state: "denied" | "unavailable",
    code: string,
  ): Promise<void> {
    await this.withJob(job, async (tx, appendAudit) => {
      const request = await tx.query<{ id: string }>(
        `UPDATE planning_requests SET state=$3,error_code=$4,lease_token=NULL,
            lease_expires_at=NULL,updated_at=now(),version=version+1
          WHERE id=$1 AND workspace_id=$2 AND state='running' AND lease_token=$5
            AND lease_expires_at>clock_timestamp() AND cancel_requested_at IS NULL
          RETURNING id`,
        [
          job.requestId,
          job.workspaceId,
          state,
          code.slice(0, 64),
          job.leaseToken,
        ],
      );
      const attempt = await tx.query<{ id: string }>(
        `UPDATE planning_request_attempts SET phase='confirmed_no_execution',
            safe_evidence=$3,ended_at=now()
          WHERE id=$1 AND workspace_id=$2 AND lease_token=$4 AND phase='prepared'
          RETURNING id`,
        [job.attemptId, job.workspaceId, code.slice(0, 500), job.leaseToken],
      );
      if (request.rows.length && attempt.rows.length)
        await this.auditForJob(
          appendAudit,
          job,
          state,
          "confirmed_no_execution",
        );
    });
  }

  async queueSettlement(
    job: RelayJob,
    input: Parameters<RelayJobStore["queueSettlement"]>[1],
  ): Promise<void> {
    await this.withJob(job, (tx, appendAudit) =>
      this.enqueueSettlement(tx, job, input, appendAudit),
    );
  }

  async pendingSettlements(limit: number): Promise<RelaySettlement[]> {
    const candidates = await this.database.listSettlementCandidates(
      Math.max(1, Math.min(limit, 10)) * 4,
    );
    const rows: RelaySettlement[] = [];
    for (const candidate of candidates) {
      if (rows.length >= limit) break;
      const found = await this.database.withServiceWorkspaceMutation(
        {
          workspaceId: candidate.workspaceId,
          initiatorUserId: candidate.initiatorId,
        },
        async (tx, appendAudit) => {
          const claimed = await tx.query<
            RelaySettlement & { requestState: RelayAuditState }
          >(
            `WITH selected AS (
               SELECT o.id,r.state AS request_state,r.actor_id AS initiator_id FROM planning_billing_settlement_outbox o
               JOIN planning_requests r ON r.id=o.request_id AND r.workspace_id=o.workspace_id
               WHERE o.workspace_id=$1 AND o.request_id=$2 AND r.actor_id=$3
                 AND (o.state='pending' OR (o.state='running' AND o.lease_expires_at < clock_timestamp()))
               ORDER BY o.created_at FOR UPDATE OF o SKIP LOCKED LIMIT $4
             )
             UPDATE planning_billing_settlement_outbox o
                SET state='running',lease_token=gen_random_uuid(),
                    lease_expires_at=clock_timestamp() + interval '60 seconds',
                    attempts=attempts+1,updated_at=now()
               FROM selected WHERE o.id=selected.id AND o.workspace_id=$1
             RETURNING o.id,selected.initiator_id AS "initiatorId",
                       selected.request_state AS "requestState",
                       o.workspace_id AS "workspaceId",o.request_id AS "requestId",
                       o.attempt_id AS "attemptId",o.reservation_id AS "reservationId",
                       o.action,o.delivery_reference AS "deliveryReference",o.units::float8 AS units,
                       o.reason,o.lease_token AS "leaseToken"`,
            [
              candidate.workspaceId,
              candidate.requestId,
              candidate.initiatorId,
              limit - rows.length,
            ],
          );
          for (const settlement of claimed.rows)
            await this.audit(
              appendAudit,
              candidate,
              settlement.requestState,
              "settlement_pending",
            );
          return claimed.rows;
        },
      );
      rows.push(...found);
    }
    return rows.slice(0, limit);
  }

  async finishSettlement(
    settlement: RelaySettlement,
    outcome: "succeeded" | "unknown",
  ): Promise<void> {
    await this.database.withServiceWorkspaceMutation(
      {
        workspaceId: settlement.workspaceId,
        initiatorUserId: settlement.initiatorId,
      },
      async (tx, appendAudit) => {
        const request = await tx.query<{ state: RelayAuditState }>(
          `SELECT state FROM planning_requests WHERE id=$1 AND workspace_id=$2 AND actor_id=$3`,
          [
            settlement.requestId,
            settlement.workspaceId,
            settlement.initiatorId,
          ],
        );
        if (!request.rows[0]) return;
        const changed = await tx.query<{ id: string }>(
          `UPDATE planning_billing_settlement_outbox SET state=$6::text,
              completed_at=CASE WHEN $6::text='succeeded' THEN clock_timestamp() ELSE NULL END,
              lease_token=NULL,lease_expires_at=NULL,updated_at=clock_timestamp()
            WHERE id=$1 AND workspace_id=$2 AND request_id=$3
              AND attempt_id=$4 AND reservation_id=$5 AND action=$9
              AND delivery_reference IS NOT DISTINCT FROM $10
              AND units IS NOT DISTINCT FROM $11 AND reason IS NOT DISTINCT FROM $12
              AND state='running' AND lease_token=$7 AND lease_expires_at>clock_timestamp()
              AND EXISTS (SELECT 1 FROM planning_request_attempts a
                WHERE a.id=$4 AND a.workspace_id=$2 AND a.request_id=$3
                  AND a.billing_reservation_id=$5)
              AND EXISTS (SELECT 1 FROM planning_requests r
                WHERE r.id=$3 AND r.workspace_id=$2 AND r.actor_id=$8)
          RETURNING id`,
          [
            settlement.id,
            settlement.workspaceId,
            settlement.requestId,
            settlement.attemptId,
            settlement.reservationId,
            outcome,
            settlement.leaseToken,
            settlement.initiatorId,
            settlement.action,
            settlement.deliveryReference,
            settlement.units,
            settlement.reason,
          ],
        );
        if (!changed.rows.length) return;
        const settlementState =
          outcome === "succeeded"
            ? settlement.action === "capture"
              ? "captured"
              : settlement.action === "release"
                ? "released"
                : "unknown"
            : "unknown";
        const updatedAttempt = await tx.query<{ id: string }>(
          `UPDATE planning_request_attempts SET settlement_state=$3
            WHERE id=$1 AND workspace_id=$2 AND request_id=$4 AND billing_reservation_id=$5
              AND ($6 <> 'capture' OR
                   (delivery_reference=$7 AND billable_units=$8))
          RETURNING id`,
          [
            settlement.attemptId,
            settlement.workspaceId,
            settlementState,
            settlement.requestId,
            settlement.reservationId,
            settlement.action,
            settlement.deliveryReference,
            settlement.units,
          ],
        );
        if (!updatedAttempt.rows.length)
          throw new Error("RELAY_SETTLEMENT_ATTEMPT_MISSING");
        if (request.rows[0]) {
          const phase =
            outcome !== "succeeded"
              ? "unknown"
              : settlement.action === "capture"
                ? "settlement_captured"
                : settlement.action === "release"
                  ? "settlement_released"
                  : "unknown";
          await this.audit(
            appendAudit,
            {
              requestId: settlement.requestId,
              workspaceId: settlement.workspaceId,
              initiatorId: settlement.initiatorId,
            },
            request.rows[0].state,
            phase,
          );
        }
      },
    );
  }

  private async enqueueSettlement(
    tx: PlanningSqlConnection,
    job: RelayJob,
    input: Parameters<RelayJobStore["queueSettlement"]>[1],
    appendAudit: RelayAuditAppender,
  ): Promise<void> {
    const action = input.action;
    const attempt = await tx.query<{ billing_reservation_id: string | null }>(
      `SELECT billing_reservation_id FROM planning_request_attempts
        WHERE id=$1 AND workspace_id=$2 AND request_id=$3`,
      [job.attemptId, job.workspaceId, job.requestId],
    );
    const reservationId =
      input.reservationId === "__attempt_reservation__"
        ? attempt.rows[0]?.billing_reservation_id
        : input.reservationId;
    if (!reservationId) return;
    const boundAttempt = await tx.query<{ id: string }>(
      `UPDATE planning_request_attempts
          SET billing_reservation_id=COALESCE(billing_reservation_id,$4),
              settlement_state=CASE WHEN billing_reservation_id IS NULL THEN 'reserved' ELSE settlement_state END
        WHERE id=$1 AND workspace_id=$2 AND request_id=$3
          AND (billing_reservation_id IS NULL OR billing_reservation_id=$4)
      RETURNING id`,
      [job.attemptId, job.workspaceId, job.requestId, reservationId],
    );
    if (!boundAttempt.rows.length) return;
    const inserted = await tx.query<{ id: string }>(
      `INSERT INTO planning_billing_settlement_outbox
         (workspace_id,request_id,attempt_id,reservation_id,action,delivery_reference,units,reason,idempotency_key,state)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending')
       ON CONFLICT (workspace_id,attempt_id,action) DO NOTHING
       RETURNING id`,
      [
        job.workspaceId,
        job.requestId,
        job.attemptId,
        reservationId,
        action,
        input.action === "capture" ? input.deliveryReference : null,
        input.action === "capture" ? input.units : null,
        input.action === "release" ? input.reason : null,
        `${job.attemptId}:${action}`,
      ],
    );
    if (!inserted.rows.length) {
      const existing = await tx.query<{
        request_id: string;
        reservation_id: string;
        action: string;
        delivery_reference: string | null;
        units: number | null;
        reason: string | null;
      }>(
        `SELECT request_id,reservation_id,action,delivery_reference,units::float8 AS units,reason
           FROM planning_billing_settlement_outbox
          WHERE workspace_id=$1 AND attempt_id=$2 AND action=$3`,
        [job.workspaceId, job.attemptId, action],
      );
      const row = existing.rows[0];
      if (
        !row ||
        row.request_id !== job.requestId ||
        row.reservation_id !== reservationId ||
        row.action !== action ||
        row.delivery_reference !==
          (input.action === "capture" ? input.deliveryReference : null) ||
        row.units !== (input.action === "capture" ? input.units : null) ||
        row.reason !== (input.action === "release" ? input.reason : null)
      )
        throw new Error("RELAY_SETTLEMENT_BINDING_CONFLICT");
      return;
    }
    const settlementState =
      action === "capture"
        ? "capture_pending"
        : action === "release"
          ? "release_pending"
          : "unknown";
    const attemptUpdate = await tx.query<{ id: string }>(
      `UPDATE planning_request_attempts SET settlement_state=$3,
          delivery_reference=$4,billable_units=$5
        WHERE id=$1 AND workspace_id=$2 AND billing_reservation_id=$6
        RETURNING id`,
      [
        job.attemptId,
        job.workspaceId,
        settlementState,
        input.action === "capture" ? input.deliveryReference : null,
        input.action === "capture" ? input.units : null,
        reservationId,
      ],
    );
    if (!attemptUpdate.rows.length)
      throw new Error("RELAY_SETTLEMENT_ATTEMPT_MISSING");
    const request = await tx.query<{ state: RelayAuditState }>(
      `SELECT state FROM planning_requests WHERE id=$1 AND workspace_id=$2`,
      [job.requestId, job.workspaceId],
    );
    if (request.rows[0]) {
      await this.auditForJob(
        appendAudit,
        job,
        request.rows[0].state,
        action === "capture" || action === "release"
          ? "settlement_pending"
          : "unknown",
      );
    }
  }

  private withJob<T>(
    job: RelayJob,
    run: (
      tx: PlanningSqlConnection,
      appendAudit: RelayAuditAppender,
    ) => Promise<T>,
  ): Promise<T> {
    return this.database.withServiceWorkspaceMutation(
      { workspaceId: job.workspaceId, initiatorUserId: job.initiatorId },
      run,
    );
  }

  private audit(
    appendAudit: RelayAuditAppender,
    candidate: RelayJobCandidate,
    state: RelayAuditState,
    phase: RelayAuditEvent["phase"],
  ): Promise<void> {
    return appendAudit({
      workspaceId: candidate.workspaceId,
      actorUserId: candidate.initiatorId,
      targetRequestId: candidate.requestId,
      state,
      phase,
    });
  }

  private auditForJob(
    appendAudit: RelayAuditAppender,
    job: RelayJob,
    state: RelayAuditState,
    phase: RelayAuditEvent["phase"],
  ): Promise<void> {
    return appendAudit({
      workspaceId: job.workspaceId,
      actorUserId: job.initiatorId,
      targetRequestId: job.requestId,
      state,
      phase,
    });
  }
}
