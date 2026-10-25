import type { CreativeSql, CreativeSqlTransaction } from "./postgres-creative-repository";
import type {
  GenerationJob,
  GenerationRepository,
  GenerationWorkItem,
} from "../application/generation-jobs";
import { GenerationConflictError } from "../application/generation-jobs";

type JobRow = {
  id: string;
  workspace_id: string;
  actor_id: string;
  quote_id: string;
  billing_quote_id: string;
  operation: string;
  input_snapshot: Record<string, unknown>;
  input_hash: string;
  provider_key: string | null;
  provider_client_ref: string;
  provider_external_id: string | null;
  reservation_id: string | null;
  execution_state: string;
  settlement_state: string;
};

function toJob(row: JobRow): GenerationJob {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    actorId: row.actor_id,
    quoteId: row.quote_id,
    billingQuoteId: row.billing_quote_id,
    operation: row.operation,
    inputSnapshot: row.input_snapshot,
    inputHash: row.input_hash,
    providerKey: row.provider_key,
    providerClientRef: row.provider_client_ref,
    providerExternalId: row.provider_external_id,
    reservationId: row.reservation_id,
    executionState: row.execution_state,
    settlementState: row.settlement_state,
  };
}

export function createPostgresGenerationRepository(sql: CreativeSql): GenerationRepository {
  async function jobScope(jobId: string) {
    const [scope] = await sql.unsafe<{ workspace_id: string; actor_id: string }>(
      `SELECT workspace_id,actor_id FROM creative_jobs WHERE id=$1`, [jobId],
    );
    if (!scope) throw new GenerationConflictError("Job not found.");
    return scope;
  }

  async function workScope(workId: string) {
    const [scope] = await sql.unsafe<{ workspace_id: string; actor_id: string; job_id: string | null }>(
      `SELECT o.workspace_id,j.actor_id,o.job_id FROM creative_outbox o
        LEFT JOIN creative_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id WHERE o.id=$1`, [workId],
    );
    if (!scope) throw new GenerationConflictError("Work item not found.");
    return scope;
  }

  async function inWorkspace<T>(workspaceId: string, actorId: string, run: (tx: CreativeSqlTransaction) => Promise<T>) {
    return sql.withServiceWorkspace
      ? sql.withServiceWorkspace(workspaceId, actorId, run)
      : sql.begin(run);
  }

  return {
    async saveQuote(input) {
      const [row] = await input.tx.unsafe<{ id: string }>(
        `INSERT INTO creative_quotes
          (workspace_id, actor_id, operation, input_snapshot, input_hash, capability_version, billing_quote_id, price, expires_at)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8::jsonb,$9)
         RETURNING id`,
        [input.workspaceId, input.actorId, input.operation, JSON.stringify(input.snapshot), input.inputHash, input.capabilityVersion, input.billingQuoteId, JSON.stringify(input.price), input.expiresAt],
      );
      return row;
    },

    async consumeQuoteAndEnqueue(input) {
      const tx = input.tx;
        const [existing] = await tx.unsafe<{ id: string; request_hash: string; execution_state: string }>(
          `SELECT id, request_hash, execution_state FROM creative_jobs
            WHERE workspace_id=$1 AND actor_id=$2 AND operation=(SELECT operation FROM creative_quotes WHERE workspace_id=$1 AND id=$3)
              AND idempotency_key=$4 FOR UPDATE`,
          [input.workspaceId, input.actorId, input.quoteId, input.idempotencyKey],
        );
        if (existing) {
          if (existing.request_hash !== input.requestHash) throw new GenerationConflictError("Idempotency key was already used for different input.");
          return { jobId: existing.id, state: existing.execution_state, reused: true };
        }
        const [quote] = await tx.unsafe<{
          operation: string;
          input_snapshot: Record<string, unknown>;
          input_hash: string;
          expires_at: Date | string;
          consumed_by_job_id: string | null;
          approved_at: Date | string | null;
        }>(
          `SELECT operation,input_snapshot,input_hash,expires_at,consumed_by_job_id,approved_at
             FROM creative_quotes
            WHERE workspace_id=$1 AND actor_id=$2 AND id=$3
            FOR UPDATE`,
          [input.workspaceId, input.actorId, input.quoteId],
        );
        if (!quote) throw new GenerationConflictError("Quote not found.");
        if (quote.consumed_by_job_id) {
          const [consumed] = await tx.unsafe<{ id: string; idempotency_key: string; request_hash: string; execution_state: string }>(
            `SELECT id,idempotency_key,request_hash,execution_state FROM creative_jobs
              WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
            [input.workspaceId, quote.consumed_by_job_id],
          );
          if (consumed?.idempotency_key === input.idempotencyKey && consumed.request_hash === input.requestHash) {
            return { jobId: consumed.id, state: consumed.execution_state, reused: true };
          }
          throw new GenerationConflictError("Quote has already been consumed.");
        }
        if (new Date(quote.expires_at) <= input.approvedAt) throw new GenerationConflictError("Quote has expired.");
        const [job] = await tx.unsafe<{ id: string }>(
          `INSERT INTO creative_jobs
            (workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,provider_client_ref)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,'pending') RETURNING id`,
          [input.workspaceId, input.actorId, input.quoteId, quote.operation, JSON.stringify(quote.input_snapshot), quote.input_hash, input.idempotencyKey, input.requestHash],
        );
        const clientRef = `creative:${job.id}`;
        await tx.unsafe(`UPDATE creative_jobs SET provider_client_ref=$2, version=version+1, updated_at=now() WHERE workspace_id=$1 AND id=$3`, [input.workspaceId, clientRef, job.id]);
        await tx.unsafe(
          `UPDATE creative_quotes SET approved_at=$4, consumed_by_job_id=$3 WHERE workspace_id=$1 AND id=$2 AND consumed_by_job_id IS NULL`,
          [input.workspaceId, input.quoteId, job.id, input.approvedAt],
        );
        await tx.unsafe(
          `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key,payload)
           VALUES ($1,$2,'reserve',$3,$4::jsonb)`,
          [input.workspaceId, job.id, `creative:${job.id}:reserve`, JSON.stringify({ quoteId: input.quoteId })],
        );
        await tx.unsafe(
          `INSERT INTO creative_job_events(workspace_id,job_id,event_type,metadata)
           VALUES ($1,$2,'approved',jsonb_build_object('quoteId',$3::text))`,
          [input.workspaceId, job.id, input.quoteId],
        );
        return { jobId: job.id, state: "reservation_pending", reused: false };
    },

    async getJobForWorkspace(input) {
      const [row] = await input.tx.unsafe<JobRow>(
        `SELECT j.*,q.billing_quote_id FROM creative_jobs j
          JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
          WHERE j.workspace_id=$1 AND j.actor_id=$2 AND j.id=$3`,
        [input.workspaceId, input.actorId, input.jobId],
      );
      return row ? toJob(row) : null;
    },

    async cancelQueuedJob(input) {
      const [job] = await input.tx.unsafe<{ id: string; reservation_id: string | null; settlement_state: string }>(
        `UPDATE creative_jobs SET execution_state='cancelled_confirmed',
           settlement_state=CASE WHEN reservation_id IS NULL THEN 'none' ELSE 'release_pending' END,
           version=version+1,updated_at=now()
          WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND execution_state='queued'
            AND provider_external_id IS NULL AND (lease_token IS NULL OR lease_until<=now())
          RETURNING id,reservation_id,settlement_state`,
        [input.workspaceId, input.actorId, input.jobId],
      );
      if (!job) throw new GenerationConflictError("Only an unclaimed queued job can be canceled.");
      if (job.reservation_id) {
        await input.tx.unsafe(
          `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
           VALUES ($1,$2,'release',$3) ON CONFLICT (operation_key) DO NOTHING`,
          [input.workspaceId, input.jobId, `creative:${input.jobId}:release`],
        );
      }
      await input.tx.unsafe(
        `INSERT INTO creative_job_events(workspace_id,job_id,event_type,metadata)
         VALUES ($1,$2,'cancelled',jsonb_build_object('actorId',$3::text))`,
        [input.workspaceId, input.jobId, input.actorId],
      );
      return { id: job.id, executionState: "cancelled_confirmed", settlementState: job.settlement_state };
    },

    async getDueWork(limit) {
      const rows = await sql.unsafe<GenerationWorkItem>(
        `SELECT id,workspace_id AS "workspaceId",job_id AS "jobId",kind
           FROM creative_outbox
          WHERE next_attempt_at<=now() AND (status='pending' OR (status='leased' AND lease_until<=now()))
          ORDER BY next_attempt_at,id LIMIT $1`,
        [limit],
      );
      return rows;
    },

    async claimWork(input) {
      const scope = await workScope(input.workId);
      if (!scope.job_id) return false;
      return inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const [work] = await tx.unsafe<{ id: string; workspace_id: string; job_id: string | null }>(
          `SELECT id,workspace_id,job_id FROM creative_outbox
            WHERE id=$1 AND workspace_id=$2 AND next_attempt_at<=now() AND (status='pending' OR (status='leased' AND lease_until<=now()))
            FOR UPDATE SKIP LOCKED`,
          [input.workId, scope.workspace_id],
        );
        if (!work) return false;
        if (work.job_id) {
          const [job] = await tx.unsafe<{ id: string }>(
            `UPDATE creative_jobs SET lease_token=$3,lease_until=$4,version=version+1,updated_at=now()
              WHERE workspace_id=$1 AND id=$2 AND (lease_token IS NULL OR lease_until<=now()) RETURNING id`,
            [work.workspace_id, work.job_id, input.leaseToken, input.leaseUntil],
          );
          if (!job) return false;
        }
        await tx.unsafe(
          `UPDATE creative_outbox SET status='leased',lease_token=$2,lease_until=$3,attempts=attempts+1,updated_at=now() WHERE id=$1`,
          [input.workId, input.leaseToken, input.leaseUntil],
        );
        return true;
      });
    },

    async finishWork(input) {
      const scope = await workScope(input.workId);
      if (!scope.job_id) throw new GenerationConflictError("Worker lease was lost.");
      await inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const [work] = await tx.unsafe<{ workspace_id: string; job_id: string | null }>(
          `UPDATE creative_outbox SET status='done',lease_token=NULL,lease_until=NULL,updated_at=now()
            WHERE id=$1 AND workspace_id=$3 AND status='leased' AND lease_token=$2 AND lease_until>now()
            RETURNING workspace_id,job_id`,
          [input.workId, input.leaseToken, scope.workspace_id],
        );
        if (!work) throw new GenerationConflictError("Worker lease was lost.");
        if (work.job_id) {
          await tx.unsafe(
            `UPDATE creative_jobs SET lease_token=NULL,lease_until=NULL,updated_at=now()
              WHERE workspace_id=$1 AND id=$2 AND lease_token=$3`,
            [work.workspace_id, work.job_id, input.leaseToken],
          );
        }
      });
    },

    async rescheduleWork(input) {
      const scope = await workScope(input.workId);
      if (!scope.job_id) throw new GenerationConflictError("Worker lease was lost.");
      await inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const [work] = await tx.unsafe<{ workspace_id: string; job_id: string | null }>(
          `UPDATE creative_outbox SET status='pending',lease_token=NULL,lease_until=NULL,
            next_attempt_at=now()+($3::text||' milliseconds')::interval,last_error_code=$4,updated_at=now()
            WHERE id=$1 AND workspace_id=$5 AND status='leased' AND lease_token=$2 AND lease_until>now()
            RETURNING workspace_id,job_id`,
          [input.workId, input.leaseToken, input.delayMs, input.errorCode, scope.workspace_id],
        );
        if (!work) throw new GenerationConflictError("Worker lease was lost.");
        if (work.job_id) {
          await tx.unsafe(
            `UPDATE creative_jobs SET lease_token=NULL,lease_until=NULL,updated_at=now()
              WHERE workspace_id=$1 AND id=$2 AND lease_token=$3`,
            [work.workspace_id, work.job_id, input.leaseToken],
          );
        }
      });
    },

    async getJob(jobId) {
      const scope = await jobScope(jobId);
      return inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const [row] = await tx.unsafe<JobRow>(
          `SELECT j.*,q.billing_quote_id FROM creative_jobs j
            JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
            WHERE j.workspace_id=$1 AND j.actor_id=$2 AND j.id=$3`,
          [scope.workspace_id, scope.actor_id, jobId],
        );
        return row ? toJob(row) : null;
      });
    },

    async markReserved(input) {
      const scope = await jobScope(input.jobId);
      await inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const [job] = await tx.unsafe<{ workspace_id: string }>(
          `UPDATE creative_jobs SET reservation_id=$2,execution_state='queued',settlement_state='reserved',version=version+1,updated_at=now()
            WHERE id=$1 AND lease_token=$3 AND lease_until>now() AND execution_state IN ('reservation_pending','reconciling') RETURNING workspace_id`,
          [input.jobId, input.reservationId, input.leaseToken],
        );
        if (!job) throw new GenerationConflictError("Job lease or state changed.");
        await tx.unsafe(
          `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
           VALUES ($1,$2,'dispatch',$3) ON CONFLICT (operation_key) DO NOTHING`,
          [job.workspace_id, input.jobId, `creative:${input.jobId}:dispatch`],
        );
      });
    },

    async markReserveUnknown(input) {
      const scope = await jobScope(input.jobId);
      await inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const [job] = await tx.unsafe<{ workspace_id: string }>(
          `UPDATE creative_jobs SET settlement_state='reconciling',version=version+1,updated_at=now()
            WHERE id=$1 AND lease_token=$2 AND lease_until>now() RETURNING workspace_id`,
          [input.jobId, input.leaseToken],
        );
        if (!job) throw new GenerationConflictError("Job lease or state changed.");
        await tx.unsafe(
          `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
           VALUES ($1,$2,'reconcile',$3) ON CONFLICT (operation_key) DO NOTHING`,
          [job.workspace_id, input.jobId, `creative:${input.jobId}:reconcile:reserve`],
        );
      });
    },

    async markProvider(input) {
      const scope = await jobScope(input.jobId);
      await inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const [job] = await tx.unsafe<{ workspace_id: string; reservation_id: string | null }>(
          `UPDATE creative_jobs SET execution_state=$3::varchar(24),
            provider_key=COALESCE(provider_key,'replicate'),provider_external_id=COALESCE($4,provider_external_id),
            error_code=CASE WHEN $3::text='failed_definitive' THEN 'PROVIDER_FAILED' ELSE error_code END,
            settlement_state=CASE
              WHEN $3::text='failed_definitive' AND reservation_id IS NULL THEN 'none'
              WHEN $3::text='failed_definitive' AND reservation_id IS NOT NULL THEN 'release_pending'
              ELSE settlement_state END,
            version=version+1,updated_at=now()
            WHERE id=$1 AND lease_token=$2 AND lease_until>now() RETURNING workspace_id,reservation_id`,
          [input.jobId, input.leaseToken, input.state, input.externalId ?? null],
        );
        if (!job) throw new GenerationConflictError("Job lease or state changed.");
        if (input.state === "failed_definitive" && job.reservation_id) {
          await tx.unsafe(
            `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
             VALUES ($1,$2,'release',$3) ON CONFLICT (operation_key) DO NOTHING`,
            [job.workspace_id, input.jobId, `creative:${input.jobId}:release`],
          );
        }
      });
    },

    async markVerifiedAndQueueCapture(input) {
      const scope = await jobScope(input.jobId);
      await inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const [job] = await tx.unsafe<{ workspace_id: string }>(
          `UPDATE creative_jobs SET execution_state='output_verified',settlement_state='capture_pending',result_manifest=$3::jsonb,
            version=version+1,updated_at=now()
            WHERE id=$1 AND lease_token=$2 AND lease_until>now() AND execution_state IN ('submitting','running','materializing','reconciling') RETURNING workspace_id`,
          [input.jobId, input.leaseToken, JSON.stringify(input.manifest)],
        );
        if (!job) throw new GenerationConflictError("Job lease or state changed.");
        await tx.unsafe(
          `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
           VALUES ($1,$2,'capture',$3) ON CONFLICT (operation_key) DO NOTHING`,
          [job.workspace_id, input.jobId, `creative:${input.jobId}:capture`],
        );
      });
    },

    async markCaptured(input) {
      const scope = await jobScope(input.jobId);
      await inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const rows = await tx.unsafe(
          `UPDATE creative_jobs SET settlement_state='captured',version=version+1,updated_at=now()
            WHERE workspace_id=$1 AND id=$2 AND lease_token=$3 AND lease_until>now() AND execution_state='output_verified' AND settlement_state IN ('capture_pending','reconciling') RETURNING id`,
          [scope.workspace_id, input.jobId, input.leaseToken],
        );
        if (!rows.length) throw new GenerationConflictError("Job lease or settlement state changed.");
      });
    },

    async markReleased(input) {
      const scope = await jobScope(input.jobId);
      await inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const rows = await tx.unsafe(
          `UPDATE creative_jobs SET settlement_state='released',version=version+1,updated_at=now()
            WHERE workspace_id=$1 AND id=$2 AND lease_token=$3 AND lease_until>now() AND execution_state IN ('failed_definitive','cancelled_confirmed') RETURNING id`,
          [scope.workspace_id, input.jobId, input.leaseToken],
        );
        if (!rows.length) throw new GenerationConflictError("Job lease or settlement state changed.");
      });
    },

    async markSettlementUnknown(input) {
      const scope = await jobScope(input.jobId);
      await inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const [job] = await tx.unsafe<{ workspace_id: string }>(
          `UPDATE creative_jobs SET settlement_state='reconciling',version=version+1,updated_at=now()
            WHERE id=$1 AND lease_token=$2 AND lease_until>now() RETURNING workspace_id`,
          [input.jobId, input.leaseToken],
        );
        if (!job) throw new GenerationConflictError("Job lease or settlement state changed.");
        await tx.unsafe(
          `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
           VALUES ($1,$2,'reconcile',$3) ON CONFLICT (operation_key) DO NOTHING`,
          [job.workspace_id, input.jobId, `creative:${input.jobId}:reconcile:settlement`],
        );
      });
    },
  };
}
