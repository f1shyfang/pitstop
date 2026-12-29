import { IdentityError } from "@/lib/api/errors";
import type {
  GenerationJob,
  GenerationRepository,
  GenerationWorkItem,
} from "../application/generation-jobs";
import {
  GenerationConflictError,
  GenerationLeaseLostError,
} from "../application/generation-jobs";
import {
  appendCreativeGenerationReceipt,
  type GenerationReceiptInsert,
} from "./generated-output-terminal-evidence";
import type {
  CreativeExistingEffect,
  CreativeSql,
  CreativeSqlTransaction,
} from "./postgres-creative-repository";

type JobRow = {
  id: string;
  workspace_id: string;
  actor_id: string;
  quote_id: string;
  billing_quote_id: string | null;
  pilot_action_operation_id?: string | null;
  operation: string;
  capability_version: string;
  input_snapshot: Record<string, unknown>;
  input_hash: string;
  provider_key: string | null;
  provider_client_ref: string;
  provider_external_id: string | null;
  reservation_id: string | null;
  execution_state: string;
  settlement_state: string;
  result_manifest: Record<string, unknown> | null;
  materialization_intents?: Record<string, Record<string, unknown>>;
  reserve_intent_at?: Date | string | null;
  output_quota_reservation_id?: string | null;
  output_quota_key?: string | null;
  output_quota_bytes?: number | string | null;
  output_quota_state?: string;
  claim_fence: number | string;
  has_terminal_failure_receipt?: boolean;
  output_read_allowed?: boolean;
  interrupted_dispatch_provider?: string | null;
};

function toJob(row: JobRow): GenerationJob {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    actorId: row.actor_id,
    quoteId: row.quote_id,
    billingQuoteId: row.billing_quote_id,
    pilotActionOperationId: row.pilot_action_operation_id ?? null,
    operation: row.operation,
    capabilityVersion: row.capability_version,
    inputSnapshot: row.input_snapshot,
    inputHash: row.input_hash,
    providerKey: row.provider_key,
    providerClientRef: row.provider_client_ref,
    providerExternalId: row.provider_external_id,
    reservationId: row.reservation_id,
    executionState: row.execution_state,
    settlementState: row.settlement_state,
    resultManifest: row.result_manifest,
    materializationIntents: row.materialization_intents ?? {},
    reserveIntentAt: row.reserve_intent_at ?? null,
    outputQuotaReservationId: row.output_quota_reservation_id ?? null,
    outputQuotaKey: row.output_quota_key ?? null,
    outputQuotaBytes:
      row.output_quota_bytes == null ? null : Number(row.output_quota_bytes),
    outputQuotaState: row.output_quota_state ?? "none",
    claimFence: Number(row.claim_fence),
    hasTerminalFailureReceipt: row.has_terminal_failure_receipt === true,
    outputReadAllowed: row.output_read_allowed === true,
  };
}

export function createPostgresGenerationRepository(
  sql: CreativeSql,
): GenerationRepository {
  async function jobScope(jobId: string) {
    const [scope] = await sql.unsafe<{
      workspace_id: string;
      actor_id: string;
    }>(`SELECT workspace_id,actor_id FROM creative_jobs WHERE id=$1`, [jobId]);
    if (!scope) throw new GenerationConflictError("Job not found.");
    return scope;
  }

  async function workScope(workId: string) {
    const [scope] = await sql.unsafe<{
      workspace_id: string;
      actor_id: string;
      job_id: string | null;
    }>(
      `SELECT o.workspace_id,j.actor_id,o.job_id FROM creative_outbox o
        LEFT JOIN creative_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id WHERE o.id=$1`,
      [workId],
    );
    if (!scope) throw new GenerationConflictError("Work item not found.");
    return scope;
  }

  async function inWorkspace<T>(
    workspaceId: string,
    actorId: string,
    run: (tx: CreativeSqlTransaction) => Promise<T>,
  ) {
    return sql.withServiceWorkspace
      ? sql.withServiceWorkspace(workspaceId, actorId, run)
      : sql.begin(run);
  }

  async function inExistingEffect<T>(
    jobId: string,
    leaseToken: string,
    effect: CreativeExistingEffect,
    run: (tx: CreativeSqlTransaction) => Promise<T>,
  ) {
    const scope = await jobScope(jobId);
    if (!sql.withExistingEffect)
      return inWorkspace(scope.workspace_id, scope.actor_id, run);
    try {
      return await inWorkspace(scope.workspace_id, scope.actor_id, run);
    } catch (error) {
      if (
        !(error instanceof IdentityError) ||
        !["NOT_FOUND", "FORBIDDEN"].includes(error.code)
      )
        throw error;
      return sql.withExistingEffect(jobId, leaseToken, effect, run);
    }
  }

  async function persistProvider(
    tx: CreativeSqlTransaction,
    input: Parameters<GenerationRepository["markProvider"]>[0],
    expectedExecutionState?: "queued",
  ) {
    const [job] = await tx.unsafe<{
      workspace_id: string;
      reservation_id: string | null;
      pilot_action_operation_id: string | null;
      output_quota_key: string | null;
      input_snapshot: Record<string, unknown>;
    }>(
      `UPDATE creative_jobs SET execution_state=$3::varchar(24),
        provider_key=CASE WHEN $3::text='failed_definitive' THEN provider_key ELSE COALESCE(provider_key,$5::text,'replicate') END,
        provider_external_id=COALESCE($4,provider_external_id),
        error_code=CASE WHEN $3::text='failed_definitive' THEN 'PROVIDER_FAILED' ELSE error_code END,
        settlement_state=CASE
          WHEN $3::text='failed_definitive' AND (reservation_id IS NULL AND to_jsonb(creative_jobs)->>'pilot_action_operation_id' IS NULL) THEN 'none'
          WHEN $3::text='failed_definitive' AND (reservation_id IS NOT NULL OR to_jsonb(creative_jobs)->>'pilot_action_operation_id' IS NOT NULL) THEN 'release_pending'
          ELSE settlement_state END,
        output_quota_state=CASE WHEN $3::text='failed_definitive' AND output_quota_key IS NOT NULL
          AND output_quota_key NOT LIKE 'creative:pilot-output:%' THEN 'release_pending' ELSE output_quota_state END,
        version=version+1,updated_at=now()
        WHERE id=$1 AND lease_token=$2 AND lease_until>clock_timestamp()
          AND ($5::text IS NULL OR provider_key IS NULL OR provider_key=$5::text)
          AND ($6::text IS NULL OR execution_state=$6::text)
        RETURNING workspace_id,reservation_id,to_jsonb(creative_jobs)->>'pilot_action_operation_id' AS pilot_action_operation_id,output_quota_key,input_snapshot`,
      [
        input.jobId,
        input.leaseToken,
        input.state,
        input.externalId ?? null,
        input.providerKey ?? null,
        expectedExecutionState ?? null,
      ],
    );
    if (!job) throw new GenerationConflictError("Job lease or state changed.");
    if (typeof job.input_snapshot.variantId === "string") {
      if (input.state === "submitting" || input.state === "running")
        await tx.unsafe(
          `UPDATE creative_variants SET lifecycle='running',version=version+1,updated_at=now()
          WHERE workspace_id=$1 AND id=$2 AND lifecycle='queued' AND submitted_input IS NOT NULL`,
          [job.workspace_id, job.input_snapshot.variantId],
        );
      else if (input.state === "failed_definitive")
        await tx.unsafe(
          `UPDATE creative_variants SET lifecycle='failed',version=version+1,updated_at=now()
          WHERE workspace_id=$1 AND id=$2 AND lifecycle IN ('queued','running') AND submitted_input IS NOT NULL`,
          [job.workspace_id, job.input_snapshot.variantId],
        );
    }
    if (input.state === "failed_definitive")
      await tx.audit?.({
        action: "job.failed",
        targetType: "job",
        targetId: input.jobId,
      });
    else if (input.state === "submitting")
      await tx.audit?.({
        action: "job.submission_started",
        targetType: "job",
        targetId: input.jobId,
      });
    else if (input.state === "reconciling")
      await tx.audit?.({
        action: "job.reconciling",
        targetType: "job",
        targetId: input.jobId,
      });
    if (
      input.state === "failed_definitive" &&
      (job.reservation_id || job.pilot_action_operation_id)
    ) {
      await tx.unsafe(
        `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
         VALUES ($1,$2,'release',$3) ON CONFLICT (operation_key) DO NOTHING`,
        [job.workspace_id, input.jobId, `creative:${input.jobId}:release`],
      );
    }
    if (input.state === "failed_definitive" && job.output_quota_key)
      await tx.unsafe(
        `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
       VALUES ($1,$2,'cleanup',$3) ON CONFLICT (operation_key) DO NOTHING`,
        [
          job.workspace_id,
          input.jobId,
          `creative:${input.jobId}:output-cleanup`,
        ],
      );
  }

  return {
    async recordEvidence(
      input: GenerationReceiptInsert & { leaseToken: string },
    ) {
      if (input.receiptType === "dispatch_intent") {
        const providerKey = input.providerKey;
        if (!providerKey || !/^[a-z][a-z0-9._-]{0,79}$/.test(providerKey))
          throw new GenerationConflictError("Provider identity is invalid.");
        const scope = await jobScope(input.jobId);
        return inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
          const receipt = await appendCreativeGenerationReceipt(tx, input);
          await persistProvider(
            tx,
            {
              jobId: input.jobId,
              leaseToken: input.leaseToken,
              state: "submitting",
              providerKey,
            },
            "queued",
          );
          return receipt;
        });
      }
      return inExistingEffect(
        input.jobId,
        input.leaseToken,
        input.receiptType === "never_dispatched"
          ? "terminal_failure"
          : input.receiptType.startsWith("output_delete")
            ? "output_cleanup"
            : "provider_result",
        async (tx) => appendCreativeGenerationReceipt(tx, input),
      );
    },
    async findEvidence(input) {
      return inExistingEffect(
        input.jobId,
        input.leaseToken,
        input.receiptType === "output_put_confirmed"
          ? "provider_result"
          : "output_cleanup",
        async (tx) => {
          const [claim] = await tx.unsafe<{ claim_fence: number | string }>(
            `SELECT claim_fence FROM creative_jobs
              WHERE workspace_id=$1 AND id=$2 AND lease_token=$3 AND lease_until>now()
              FOR UPDATE`,
            [input.workspaceId, input.jobId, input.leaseToken],
          );
          if (!claim || Number(claim.claim_fence) !== input.claimFence)
            throw new GenerationConflictError(
              "Generated-output receipt lookup has a stale claim fence.",
            );
          const [row] = await tx.unsafe<{
            id: string;
            receipt_hash: string;
            object_key: string | null;
            object_version: string | null;
            provider_request_id: string | null;
            payload: Record<string, unknown>;
          }>(
            `SELECT id,receipt_hash,object_key,object_version,provider_request_id,payload
              FROM creative_generation_receipts
              WHERE workspace_id=$1 AND job_id=$2 AND receipt_type=$3 AND attempt_key=$4
              FOR UPDATE`,
            [
              input.workspaceId,
              input.jobId,
              input.receiptType,
              input.attemptKey,
            ],
          );
          return row
            ? {
                id: row.id,
                receiptHash: row.receipt_hash,
                objectKey: row.object_key,
                objectVersion: row.object_version,
                providerRequestId: row.provider_request_id,
                payload: row.payload,
              }
            : null;
        },
      );
    },
    async recordTerminalFailure(input) {
      if (
        input.evidence.receiptType !== "never_dispatched" &&
        input.evidence.receiptType !== "output_rejected" &&
        input.evidence.receiptType !== "provider_observation"
      )
        throw new GenerationConflictError(
          "Only durable no-dispatch, rejected-output, or provider no-output evidence can fail terminally.",
        );
      const effect =
        input.evidence.receiptType === "never_dispatched"
          ? "terminal_failure"
          : "provider_result";
      if (
        input.evidence.receiptType === "provider_observation" &&
        (input.evidence.payload.authenticated !== true ||
          (input.evidence.payload.status !== "failed" &&
            input.evidence.payload.status !== "canceled" &&
            !(
              input.evidence.payload.status === "succeeded" &&
              input.evidence.payload.outputCount === 0
            )))
      )
        throw new GenerationConflictError(
          "Provider terminal failure requires authenticated no-output evidence.",
        );
      return inExistingEffect(
        input.evidence.jobId,
        input.evidence.leaseToken,
        effect,
        async (tx) => {
          const evidence = await appendCreativeGenerationReceipt(
            tx,
            input.evidence,
          );
          const [job] = await tx.unsafe<{
            workspace_id: string;
            reservation_id: string | null;
            pilot_action_operation_id: string | null;
            output_quota_key: string | null;
            materialization_intents: Record<string, Record<string, unknown>>;
            input_snapshot: Record<string, unknown>;
          }>(
            `UPDATE creative_jobs SET execution_state='failed_definitive',
              provider_key=COALESCE(provider_key,$5),
              provider_external_id=COALESCE(provider_external_id,$6),
              settlement_state=CASE WHEN (reservation_id IS NULL AND to_jsonb(creative_jobs)->>'pilot_action_operation_id' IS NULL) THEN 'none' ELSE 'release_pending' END,
              output_quota_state=CASE WHEN output_quota_key IS NOT NULL
                AND output_quota_key NOT LIKE 'creative:pilot-output:%' THEN 'release_pending' ELSE output_quota_state END,
              error_code=$3,error_detail='Provider output was rejected or dispatch was excluded.',
              materialization_intents=COALESCE((
                SELECT jsonb_object_agg(key,value || '{"cleanupState":"pending"}'::jsonb)
                  FROM jsonb_each(materialization_intents)
              ),'{}'::jsonb),version=version+1,updated_at=now()
            WHERE workspace_id=$1 AND id=$2 AND lease_token=$4 AND lease_until>now()
              AND execution_state IN ('queued','submitting','running','materializing','reconciling')
            RETURNING workspace_id,reservation_id,to_jsonb(creative_jobs)->>'pilot_action_operation_id' AS pilot_action_operation_id,output_quota_key,materialization_intents,input_snapshot`,
            [
              input.evidence.workspaceId,
              input.evidence.jobId,
              input.errorCode.slice(0, 80),
              input.evidence.leaseToken,
              input.evidence.providerKey ?? null,
              input.evidence.providerExternalId ?? null,
            ],
          );
          if (!job)
            throw new GenerationConflictError(
              "Job lease or state changed before terminal failure was recorded.",
            );
          if (typeof job.input_snapshot.variantId === "string")
            await tx.unsafe(
              `UPDATE creative_variants SET lifecycle='failed',version=version+1,updated_at=now()
                WHERE workspace_id=$1 AND id=$2 AND lifecycle IN ('queued','running') AND submitted_input IS NOT NULL`,
              [job.workspace_id, job.input_snapshot.variantId],
            );
          await tx.audit?.({
            action: "job.failed",
            targetType: "job",
            targetId: input.evidence.jobId,
          });
          if (job.reservation_id || job.pilot_action_operation_id)
            await tx.unsafe(
              `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
               VALUES ($1,$2,'release',$3) ON CONFLICT (operation_key) DO NOTHING`,
              [
                job.workspace_id,
                input.evidence.jobId,
                `creative:${input.evidence.jobId}:release`,
              ],
            );
          if (Object.keys(job.materialization_intents ?? {}).length)
            await tx.unsafe(
              `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
               VALUES ($1,$2,'cleanup',$3) ON CONFLICT (operation_key) DO NOTHING`,
              [
                job.workspace_id,
                input.evidence.jobId,
                `creative:${input.evidence.jobId}:output-cleanup`,
              ],
            );
          return evidence;
        },
      );
    },
    async findBrandPreparation(input) {
      const [row] = await input.tx.unsafe<{
        id: string;
        request_hash: string;
        input_snapshot: Record<string, unknown>;
        input_hash: string;
        capability_version: string;
        status: string;
        prep_expired: boolean;
        quote_id: string | null;
        quote_expired: boolean;
        price: Record<string, unknown> | null;
        quote_expires_at: Date | string | null;
      }>(
        `SELECT p.id,p.request_hash,p.input_snapshot,p.input_hash,p.capability_version,p.status,
                (p.expires_at<=now()) AS prep_expired,q.id AS quote_id,q.price,q.expires_at AS quote_expires_at,
                COALESCE(q.expires_at<=now(),false) AS quote_expired
           FROM creative_brand_preparations p
           LEFT JOIN creative_quotes q ON q.workspace_id=p.workspace_id AND q.brand_preparation_id=p.id
          WHERE p.workspace_id=$1 AND p.actor_id=$2 AND p.idempotency_key=$3 FOR UPDATE OF p`,
        [input.workspaceId, input.actorId, input.idempotencyKey],
      );
      if (!row) return null;
      if (row.request_hash !== input.requestHash)
        throw new GenerationConflictError(
          "Idempotency key was already used for different Brand input.",
        );
      if (row.status === "prepared") {
        const [expired] = await input.tx.unsafe<{ id: string }>(
          `UPDATE creative_brand_preparations SET status='expired',error_code='preparation_expired',updated_at=now()
            WHERE workspace_id=$1 AND id=$2 AND status='prepared' AND expires_at<=now() RETURNING id`,
          [input.workspaceId, row.id],
        );
        if (row.prep_expired || expired) row.status = "expired";
      }
      if (row.quote_id && row.quote_expired) {
        await input.tx.unsafe<{ id: string }>(
          `UPDATE creative_brand_preparations SET status='expired',error_code='quote_expired',updated_at=now()
            WHERE workspace_id=$1 AND id=$2 AND status='quoted' RETURNING id`,
          [input.workspaceId, row.id],
        );
        row.status = "expired";
      }
      return {
        id: row.id,
        snapshot: row.input_snapshot,
        inputHash: row.input_hash,
        capabilityVersion: row.capability_version,
        status: row.status,
        quote: row.quote_id
          ? {
              id: row.quote_id,
              price: row.price,
              expiresAt: row.quote_expires_at!,
            }
          : null,
      };
    },

    async getOrCreateBrandPreparation(input) {
      await input.tx.unsafe(
        `INSERT INTO creative_brand_preparations
          (workspace_id,actor_id,idempotency_key,request_hash,operation,input_snapshot,input_hash,capability_version,status,expires_at)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,'prepared',$9)
         ON CONFLICT (workspace_id,actor_id,idempotency_key) DO NOTHING`,
        [
          input.workspaceId,
          input.actorId,
          input.idempotencyKey,
          input.requestHash,
          input.operation,
          JSON.stringify(input.snapshot),
          input.inputHash,
          input.capabilityVersion,
          input.expiresAt,
        ],
      );
      const saved = await this.findBrandPreparation!({
        tx: input.tx,
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
      });
      if (!saved)
        throw new GenerationConflictError(
          "Brand preparation could not be stored.",
        );
      return saved;
    },

    async finalizeBrandPreparation(input) {
      const [prep] = await input.tx.unsafe<{
        request_hash: string;
        input_snapshot: Record<string, unknown>;
        input_hash: string;
        capability_version: string;
        status: string;
        expires_at: Date | string;
      }>(
        `SELECT request_hash,input_snapshot,input_hash,capability_version,status,expires_at FROM creative_brand_preparations
          WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 FOR UPDATE`,
        [input.workspaceId, input.actorId, input.preparationId],
      );
      if (!prep || prep.request_hash !== input.requestHash)
        throw new GenerationConflictError(
          "Brand preparation changed before quote finalization.",
        );
      const [existing] = await input.tx.unsafe<{
        id: string;
        price: Record<string, unknown> | null;
        expires_at: Date | string;
      }>(
        `SELECT id,price,expires_at FROM creative_quotes WHERE workspace_id=$1 AND brand_preparation_id=$2`,
        [input.workspaceId, input.preparationId],
      );
      if (existing)
        return {
          id: existing.id,
          price: existing.price ?? {},
          expiresAt: existing.expires_at,
        };
      if (prep.status === "expired") return { expired: true as const };
      if (prep.status !== "prepared")
        throw new GenerationConflictError(
          "Brand preparation is no longer available for quote finalization.",
        );
      const [expiredPreparation] = await input.tx.unsafe<{ id: string }>(
        `UPDATE creative_brand_preparations SET status='expired',error_code='preparation_expired',updated_at=now()
          WHERE workspace_id=$1 AND id=$2 AND status='prepared' AND expires_at<=now() RETURNING id`,
        [input.workspaceId, input.preparationId],
      );
      if (expiredPreparation) {
        return { expired: true as const };
      }
      const [expiredQuote] = await input.tx.unsafe<{ id: string }>(
        `UPDATE creative_brand_preparations SET status='expired',error_code='quote_expired',updated_at=now()
          WHERE workspace_id=$1 AND id=$2 AND $3::timestamptz<=now() RETURNING id`,
        [input.workspaceId, input.preparationId, input.expiresAt],
      );
      if (expiredQuote) {
        return { expired: true as const };
      }
      const [quote] = await input.tx.unsafe<{ id: string }>(
        `INSERT INTO creative_quotes
          (workspace_id,actor_id,brand_preparation_id,operation,input_snapshot,input_hash,capability_version,billing_quote_id,price,expires_at,generation_funding_protocol,pilot_grant_id,pilot_policy_version,pilot_policy_hash)
         SELECT $1,$2,$3,$4,input_snapshot,input_hash,capability_version,$5,$6::jsonb,$7,$8,$9::uuid,$10,$11
           FROM creative_brand_preparations WHERE workspace_id=$1 AND id=$3 RETURNING id`,
        [
          input.workspaceId,
          input.actorId,
          input.preparationId,
          input.operation,
          input.billingQuoteId,
          JSON.stringify(input.price),
          input.expiresAt,
          input.pilotFunding?.protocol ?? null,
          input.pilotFunding?.grantId ?? null,
          input.pilotFunding?.policyVersion ?? null,
          input.pilotFunding?.policyHash ?? null,
        ],
      );
      await input.tx.unsafe(
        `UPDATE creative_brand_preparations SET status='quoted',updated_at=now() WHERE workspace_id=$1 AND id=$2 AND status='prepared'`,
        [input.workspaceId, input.preparationId],
      );
      await input.tx.audit?.({
        action: "quote.created",
        targetType: "quote",
        targetId: quote.id,
      });
      return { id: quote.id, price: input.price, expiresAt: input.expiresAt };
    },

    async failBrandPreparation(input) {
      const errorCode =
        input.errorCode === "billing_quote_failed"
          ? input.errorCode
          : "billing_quote_failed";
      await input.tx.unsafe(
        `UPDATE creative_brand_preparations SET status='failed',error_code=$4,updated_at=now()
          WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND status='prepared'`,
        [input.workspaceId, input.actorId, input.preparationId, errorCode],
      );
    },

    async expireBrandPreparation(input) {
      const errorCode =
        input.errorCode === "quote_expired"
          ? input.errorCode
          : "preparation_expired";
      await input.tx.unsafe(
        `UPDATE creative_brand_preparations SET status='expired',error_code=$4,updated_at=now()
          WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND status IN ('prepared','quoted')`,
        [input.workspaceId, input.actorId, input.preparationId, errorCode],
      );
    },

    async saveQuote(input) {
      const [row] = await input.tx.unsafe<{ id: string }>(
        `INSERT INTO creative_quotes
          (workspace_id, actor_id, operation, input_snapshot, input_hash, capability_version, billing_quote_id, price, expires_at,generation_funding_protocol,pilot_grant_id,pilot_policy_version,pilot_policy_hash)
         VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8::jsonb,$9,$10,$11::uuid,$12,$13)
         RETURNING id`,
        [
          input.workspaceId,
          input.actorId,
          input.operation,
          JSON.stringify(input.snapshot),
          input.inputHash,
          input.capabilityVersion,
          input.billingQuoteId,
          JSON.stringify(input.price),
          input.expiresAt,
          input.pilotFunding?.protocol ?? null,
          input.pilotFunding?.grantId ?? null,
          input.pilotFunding?.policyVersion ?? null,
          input.pilotFunding?.policyHash ?? null,
        ],
      );
      await input.tx.audit?.({
        action: "quote.created",
        targetType: "quote",
        targetId: row.id,
      });
      return row;
    },

    async getQuoteForApproval(input) {
      const [quote] = await input.tx.unsafe<{
        operation: string;
        input_snapshot: Record<string, unknown>;
        input_hash: string;
        capability_version: string;
        billing_quote_id: string | null;
        generation_funding_protocol: string | null;
        pilot_grant_id: string | null;
        pilot_policy_version: string | null;
        pilot_policy_hash: string | null;
        expires_at: Date | string;
        brand_preparation_id: string | null;
      }>(
        `SELECT operation,input_snapshot,input_hash,capability_version,billing_quote_id,
                generation_funding_protocol,pilot_grant_id,pilot_policy_version,pilot_policy_hash,expires_at,brand_preparation_id
           FROM creative_quotes
          WHERE workspace_id=$1 AND actor_id=$2 AND id=$3
          FOR UPDATE`,
        [input.workspaceId, input.actorId, input.quoteId],
      );
      if (!quote) return null;
      const pilotFunding =
        quote.generation_funding_protocol === "pilot_creative_v1"
          ? {
              protocol: "pilot_creative_v1" as const,
              grantId: quote.pilot_grant_id!,
              policyVersion: quote.pilot_policy_version as "mvp-free-pilot-v1",
              policyHash: quote.pilot_policy_hash!,
              action:
                quote.operation === "video"
                  ? ("creative.video" as const)
                  : ("creative.static" as const),
              units: "1" as const,
            }
          : undefined;

      const [existingJob] = await input.tx.unsafe<{
        id: string;
        execution_state: string;
        request_hash: string;
      }>(
        `SELECT id,execution_state,request_hash FROM creative_jobs
          WHERE workspace_id=$1 AND actor_id=$2 AND quote_id=$3 AND idempotency_key=$4
          FOR UPDATE`,
        [input.workspaceId, input.actorId, input.quoteId, input.idempotencyKey],
      );
      if (existingJob)
        return {
          operation: quote.operation,
          snapshot: quote.input_snapshot,
          inputHash: quote.input_hash,
          capabilityVersion: quote.capability_version,
          billingQuoteId: quote.billing_quote_id,
          ...(pilotFunding ? { pilotFunding } : {}),
          expiresAt: quote.expires_at,
          existingJob: {
            id: existingJob.id,
            executionState: existingJob.execution_state,
            requestHash: existingJob.request_hash,
          },
        };

      let preparation: {
        status: string;
        inputHash: string;
        capabilityVersion: string;
        snapshot: Record<string, unknown>;
      } | null = null;
      if (quote.brand_preparation_id) {
        const [row] = await input.tx.unsafe<{
          status: string;
          input_hash: string;
          capability_version: string;
          input_snapshot: Record<string, unknown>;
        }>(
          `SELECT status,input_hash,capability_version,input_snapshot
             FROM creative_brand_preparations
            WHERE workspace_id=$1 AND actor_id=$2 AND id=$3
            FOR UPDATE`,
          [input.workspaceId, input.actorId, quote.brand_preparation_id],
        );
        if (!row)
          throw new GenerationConflictError(
            "The Brand quote preparation is unavailable.",
          );
        preparation = {
          status: row.status,
          inputHash: row.input_hash,
          capabilityVersion: row.capability_version,
          snapshot: row.input_snapshot,
        };
      }

      return {
        operation: quote.operation,
        snapshot: quote.input_snapshot,
        inputHash: quote.input_hash,
        capabilityVersion: quote.capability_version,
        billingQuoteId: quote.billing_quote_id,
        ...(pilotFunding ? { pilotFunding } : {}),
        expiresAt: quote.expires_at,
        preparation,
      };
    },

    async consumeQuoteAndEnqueue(input) {
      const tx = input.tx;
      const [existing] = await tx.unsafe<{
        id: string;
        request_hash: string;
        execution_state: string;
      }>(
        `SELECT id, request_hash, execution_state FROM creative_jobs
            WHERE workspace_id=$1 AND actor_id=$2 AND operation=(SELECT operation FROM creative_quotes WHERE workspace_id=$1 AND id=$3)
              AND idempotency_key=$4 FOR UPDATE`,
        [input.workspaceId, input.actorId, input.quoteId, input.idempotencyKey],
      );
      if (existing) {
        if (existing.request_hash !== input.requestHash)
          throw new GenerationConflictError(
            "Idempotency key was already used for different input.",
          );
        return {
          jobId: existing.id,
          state: existing.execution_state,
          reused: true,
        };
      }
      const [quote] = await tx.unsafe<{
        operation: string;
        input_snapshot: Record<string, unknown>;
        input_hash: string;
        expires_at: Date | string;
        consumed_by_job_id: string | null;
        approved_at: Date | string | null;
        generation_funding_protocol: string | null;
      }>(
        `SELECT operation,input_snapshot,input_hash,expires_at,consumed_by_job_id,approved_at,generation_funding_protocol
             FROM creative_quotes
            WHERE workspace_id=$1 AND actor_id=$2 AND id=$3
            FOR UPDATE`,
        [input.workspaceId, input.actorId, input.quoteId],
      );
      if (!quote) throw new GenerationConflictError("Quote not found.");
      const pilot = quote.generation_funding_protocol === "pilot_creative_v1";
      if (
        (pilot && input.billingReservationId !== null) ||
        (!pilot && !input.billingReservationId)
      )
        throw new GenerationConflictError(
          "Original generation funding differs from the quote.",
        );
      if (quote.consumed_by_job_id) {
        const [consumed] = await tx.unsafe<{
          id: string;
          idempotency_key: string;
          request_hash: string;
          execution_state: string;
        }>(
          `SELECT id,idempotency_key,request_hash,execution_state FROM creative_jobs
              WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
          [input.workspaceId, quote.consumed_by_job_id],
        );
        if (
          consumed?.idempotency_key === input.idempotencyKey &&
          consumed.request_hash === input.requestHash
        ) {
          return {
            jobId: consumed.id,
            state: consumed.execution_state,
            reused: true,
          };
        }
        throw new GenerationConflictError("Quote has already been consumed.");
      }
      if (new Date(quote.expires_at) <= input.approvedAt)
        throw new GenerationConflictError("Quote has expired.");
      const variantId =
        typeof quote.input_snapshot.variantId === "string"
          ? quote.input_snapshot.variantId
          : null;
      if (variantId) {
        const expectedVersion = Number(quote.input_snapshot.variantVersion);
        const expectedDraftHash = quote.input_snapshot.variantInputHash;
        const [variant] = await tx.unsafe<{
          id: string;
          version: number;
          lifecycle: string;
          draft_input_hash: string;
        }>(
          `SELECT id,version,lifecycle,draft_input_hash FROM creative_variants
              WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
          [input.workspaceId, variantId],
        );
        if (
          !variant ||
          variant.lifecycle !== "draft" ||
          Number(variant.version) !== expectedVersion ||
          variant.draft_input_hash !== expectedDraftHash
        ) {
          throw new GenerationConflictError(
            "The selected variant changed after the quote was created.",
          );
        }
        const frozen = await tx.unsafe<{ id: string }>(
          `UPDATE creative_variants SET submitted_input=$4::jsonb,input_hash=$5,lifecycle='queued',version=version+1,updated_at=now()
              WHERE workspace_id=$1 AND id=$2 AND version=$3 AND lifecycle='draft' RETURNING id`,
          [
            input.workspaceId,
            variantId,
            expectedVersion,
            JSON.stringify(quote.input_snapshot),
            quote.input_hash,
          ],
        );
        if (!frozen[0])
          throw new GenerationConflictError(
            "The selected variant changed after the quote was created.",
          );
      }
      const [job] = await tx.unsafe<{ id: string }>(
        `INSERT INTO creative_jobs
            (workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,idempotency_key,request_hash,
             reservation_id,execution_state,settlement_state,provider_client_ref)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,'queued','reserved','pending') RETURNING id`,
        [
          input.workspaceId,
          input.actorId,
          input.quoteId,
          quote.operation,
          JSON.stringify(quote.input_snapshot),
          quote.input_hash,
          input.idempotencyKey,
          input.requestHash,
          input.billingReservationId,
        ],
      );
      const clientRef = `creative:${job.id}`;
      await tx.unsafe(
        `UPDATE creative_jobs SET provider_client_ref=$2, version=version+1, updated_at=now() WHERE workspace_id=$1 AND id=$3`,
        [input.workspaceId, clientRef, job.id],
      );
      await tx.unsafe(
        `UPDATE creative_quotes SET approved_at=CASE WHEN $5::boolean THEN clock_timestamp() ELSE $4::timestamptz END, consumed_by_job_id=$3 WHERE workspace_id=$1 AND id=$2 AND consumed_by_job_id IS NULL`,
        [input.workspaceId, input.quoteId, job.id, input.approvedAt, pilot],
      );
      await tx.unsafe(
        `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
           VALUES ($1,$2,'dispatch',$3)`,
        [input.workspaceId, job.id, `creative:${job.id}:dispatch`],
      );
      await tx.unsafe(
        `INSERT INTO creative_job_events(workspace_id,job_id,event_type,metadata)
           VALUES ($1,$2,'approved',jsonb_build_object('quoteId',$3::text))`,
        [input.workspaceId, job.id, input.quoteId],
      );
      await tx.unsafe(
        `INSERT INTO creative_job_events(workspace_id,job_id,event_type,metadata)
           VALUES ($1,$2,'reserved',jsonb_build_object('reservationId',$3::text))`,
        [input.workspaceId, job.id, input.billingReservationId],
      );
      await tx.audit?.({
        action: "job.approved",
        targetType: "job",
        targetId: job.id,
      });
      await tx.audit?.({
        action: "job.reserved",
        targetType: "job",
        targetId: job.id,
      });
      return { jobId: job.id, state: "queued", reused: false };
    },

    async findPilotApprovalAuditId(input) {
      const rows = await input.tx.unsafe<{ id: string }>(
        `SELECT id FROM identity_audit_events
        WHERE workspace_id=$1 AND actor_user_id=$2 AND actor_kind='user' AND action='creative.job.approved'
        AND target_type='job' AND target_id=$3 AND metadata='{}'::jsonb`,
        [input.workspaceId, input.actorId, input.jobId],
      );
      return rows.length === 1 ? rows[0].id : null;
    },

    async getJobForWorkspace(input) {
      const [row] = await input.tx.unsafe<JobRow>(
        `SELECT j.*,q.billing_quote_id,q.capability_version,
            CASE WHEN jsonb_typeof(j.result_manifest->'objects')='array' THEN
              jsonb_array_length(j.result_manifest->'objects')>0
              AND NOT EXISTS (SELECT 1 FROM creative_generated_output_deletions d
                WHERE d.workspace_id=j.workspace_id AND d.source_job_id=j.id)
              AND NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(j.result_manifest->'objects') entry(value)
                LEFT JOIN creative_media m ON m.workspace_id=j.workspace_id AND m.id::text=entry.value->>'assetId'
                WHERE m.id IS NULL OR jsonb_typeof(entry.value) IS DISTINCT FROM 'object'
                  OR m.source_job_id IS DISTINCT FROM j.id
                  OR m.status IS DISTINCT FROM 'ready' OR m.quota_state IS DISTINCT FROM 'committed'
                  OR m.upload_state IS DISTINCT FROM 'complete' OR m.storage_version IS NULL
                  OR m.object_key IS DISTINCT FROM entry.value->>'objectKey'
                  OR m.storage_version IS DISTINCT FROM entry.value->>'objectVersion'
                  OR m.checksum_sha256 IS DISTINCT FROM entry.value->>'checksumSha256'
                  OR m.byte_size::text IS DISTINCT FROM entry.value->>'byteSize'
                  OR m.mime IS DISTINCT FROM entry.value->>'mime')
            ELSE false END AS output_read_allowed
          FROM creative_jobs j
          JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
          WHERE j.workspace_id=$1 AND j.actor_id=$2 AND j.id=$3`,
        [input.workspaceId, input.actorId, input.jobId],
      );
      return row ? toJob(row) : null;
    },

    async cancelQueuedJob(input) {
      const [job] = await input.tx.unsafe<{
        id: string;
        reservation_id: string | null;
        pilot_action_operation_id: string | null;
        settlement_state: string;
      }>(
        `UPDATE creative_jobs SET execution_state='cancelled_confirmed',
           settlement_state=CASE WHEN (reservation_id IS NULL AND to_jsonb(creative_jobs)->>'pilot_action_operation_id' IS NULL) THEN 'none' ELSE 'release_pending' END,
           version=version+1,updated_at=now()
          WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND execution_state='queued'
            AND provider_external_id IS NULL AND (lease_token IS NULL OR lease_until<=now())
            AND NOT EXISTS (
              SELECT 1 FROM creative_generation_receipts d
              WHERE d.workspace_id=creative_jobs.workspace_id AND d.job_id=creative_jobs.id
                AND d.receipt_type='dispatch_intent'
            )
          RETURNING id,reservation_id,to_jsonb(creative_jobs)->>'pilot_action_operation_id' AS pilot_action_operation_id,settlement_state`,
        [input.workspaceId, input.actorId, input.jobId],
      );
      if (!job)
        throw new GenerationConflictError(
          "Only an unclaimed queued job can be canceled.",
        );
      if (job.reservation_id || job.pilot_action_operation_id) {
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
      await input.tx.audit?.({
        action: "job.cancelled",
        targetType: "job",
        targetId: input.jobId,
      });
      return {
        id: job.id,
        executionState: "cancelled_confirmed",
        settlementState: job.settlement_state,
      };
    },

    async getDueWork(limit) {
      const rows = await sql.unsafe<GenerationWorkItem>(
        `SELECT id,workspace_id AS "workspaceId",job_id AS "jobId",kind,operation_key AS "operationKey"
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
      const claimWithMembership = () =>
        inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
          const [jobLock] = await tx.unsafe<{
            id: string;
            lease_token: string | null;
          }>(
            `SELECT id,lease_token FROM creative_jobs WHERE workspace_id=$1 AND id=$2 FOR UPDATE`,
            [scope.workspace_id, scope.job_id],
          );
          if (!jobLock) return false;
          const [work] = await tx.unsafe<{
            id: string;
            workspace_id: string;
            job_id: string | null;
          }>(
            `SELECT id,workspace_id,job_id FROM creative_outbox
            WHERE id=$1 AND workspace_id=$2 AND next_attempt_at<=now() AND (status='pending' OR (status='leased' AND lease_until<=now()))
              AND (kind<>'cleanup' OR NOT EXISTS (
                SELECT 1 FROM creative_jobs j WHERE j.workspace_id=creative_outbox.workspace_id
                  AND j.id=creative_outbox.job_id AND j.settlement_state='captured'
              ) OR (operation_key='creative:' || job_id::text || ':output-cleanup'
                AND creative_generated_output_deletion_is_bound(workspace_id,job_id)
                AND EXISTS (SELECT 1 FROM creative_jobs j
                  WHERE j.workspace_id=creative_outbox.workspace_id AND j.id=creative_outbox.job_id
                    AND j.materialization_intents->'0'->>'cleanupState' IN ('pending','complete'))))
            FOR UPDATE SKIP LOCKED`,
            [input.workId, scope.workspace_id],
          );
          if (!work) return false;
          if (work.job_id) {
            const [job] = await tx.unsafe<{ id: string }>(
              `UPDATE creative_jobs SET lease_token=$3,lease_until=$4,claim_fence=claim_fence+1,version=version+1,updated_at=now()
              WHERE workspace_id=$1 AND id=$2 AND (lease_token IS NULL OR lease_until<=now()) RETURNING id`,
              [
                work.workspace_id,
                work.job_id,
                input.leaseToken,
                input.leaseUntil,
              ],
            );
            if (!job) return false;
          }
          await tx.unsafe(
            `UPDATE creative_outbox SET status='leased',lease_token=$2,lease_until=$3,attempts=attempts+1,updated_at=now() WHERE id=$1`,
            [input.workId, input.leaseToken, input.leaseUntil],
          );
          return true;
        });
      try {
        return await claimWithMembership();
      } catch (error) {
        if (
          !(error instanceof IdentityError) ||
          !["NOT_FOUND", "FORBIDDEN"].includes(error.code) ||
          !sql.claimExistingEffectWork
        )
          throw error;
        return sql.claimExistingEffectWork(input);
      }
    },

    async finishWork(input) {
      const scope = await workScope(input.workId);
      if (!scope.job_id)
        throw new GenerationConflictError("Worker lease was lost.");
      await inExistingEffect(
        scope.job_id,
        input.leaseToken,
        "outbox_complete",
        async (tx) => {
          const [work] = await tx.unsafe<{
            workspace_id: string;
            job_id: string | null;
          }>(
            `UPDATE creative_outbox SET status='done',lease_token=NULL,lease_until=NULL,updated_at=now()
            WHERE id=$1 AND workspace_id=$3 AND status='leased' AND lease_token=$2 AND lease_until>now()
              AND (kind<>'cleanup' OR NOT EXISTS (
                SELECT 1 FROM creative_jobs j WHERE j.workspace_id=creative_outbox.workspace_id
                  AND j.id=creative_outbox.job_id AND j.settlement_state='captured'
              ) OR (operation_key='creative:' || job_id::text || ':output-cleanup'
                AND creative_generated_output_deletion_is_bound(workspace_id,job_id)
                AND EXISTS (SELECT 1 FROM creative_jobs j
                  WHERE j.workspace_id=creative_outbox.workspace_id AND j.id=creative_outbox.job_id
                    AND j.materialization_intents->'0'->>'cleanupState' IN ('pending','complete'))))
            RETURNING workspace_id,job_id`,
            [input.workId, input.leaseToken, scope.workspace_id],
          );
          if (!work)
            throw new GenerationConflictError("Worker lease was lost.");
          if (work.job_id) {
            await tx.unsafe(
              `UPDATE creative_jobs SET lease_token=NULL,lease_until=NULL,updated_at=now()
              WHERE workspace_id=$1 AND id=$2 AND lease_token=$3`,
              [work.workspace_id, work.job_id, input.leaseToken],
            );
          }
        },
      );
    },

    async rescheduleWork(input) {
      const scope = await workScope(input.workId);
      if (!scope.job_id)
        throw new GenerationConflictError("Worker lease was lost.");
      await inExistingEffect(
        scope.job_id,
        input.leaseToken,
        "outbox_complete",
        async (tx) => {
          const [work] = await tx.unsafe<{
            workspace_id: string;
            job_id: string | null;
          }>(
            `UPDATE creative_outbox SET status='pending',lease_token=NULL,lease_until=NULL,
            next_attempt_at=now()+($3::text||' milliseconds')::interval,last_error_code=$4,updated_at=now()
            WHERE id=$1 AND workspace_id=$5 AND status='leased' AND lease_token=$2 AND lease_until>clock_timestamp()
            RETURNING workspace_id,job_id`,
            [
              input.workId,
              input.leaseToken,
              input.delayMs,
              input.errorCode,
              scope.workspace_id,
            ],
          );
          if (!work) throw new GenerationLeaseLostError();
          if (work.job_id) {
            await tx.unsafe(
              `UPDATE creative_jobs SET lease_token=NULL,lease_until=NULL,updated_at=now()
              WHERE workspace_id=$1 AND id=$2 AND lease_token=$3`,
              [work.workspace_id, work.job_id, input.leaseToken],
            );
          }
        },
      );
    },

    async getJob(jobId) {
      const scope = await jobScope(jobId);
      return inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const [row] = await tx.unsafe<JobRow>(
          `SELECT j.*,q.billing_quote_id,q.capability_version,
              EXISTS (SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=j.workspace_id
                AND r.job_id=j.id AND (r.receipt_type IN ('never_dispatched','output_rejected') OR
                  (r.receipt_type='provider_observation' AND r.payload->>'authenticated'='true'
                    AND r.provider_key=j.provider_key
                    AND r.provider_client_ref=j.provider_client_ref
                    AND r.provider_external_id=j.provider_external_id
                    AND r.payload->>'actorId'=j.actor_id::text
                    AND r.payload->>'inputHash'=j.input_hash
                    AND r.payload->>'modelVersion'=(SELECT q.capability_version FROM creative_quotes q
                      WHERE q.workspace_id=j.workspace_id AND q.id=j.quote_id)
                    AND EXISTS (SELECT 1 FROM creative_generation_receipts d
                      WHERE d.workspace_id=r.workspace_id AND d.job_id=r.job_id
                        AND d.receipt_type='dispatch_intent' AND d.provider_key=r.provider_key
                        AND d.provider_client_ref=r.provider_client_ref
                        AND d.payload->>'modelVersion'=r.payload->>'modelVersion')
                    AND (r.payload->>'status' IN ('failed','canceled') OR
                      (r.payload->>'status'='succeeded' AND r.payload->>'outputCount'='0'))))) AS has_terminal_failure_receipt
             FROM creative_jobs j
            JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
            WHERE j.workspace_id=$1 AND j.actor_id=$2 AND j.id=$3`,
          [scope.workspace_id, scope.actor_id, jobId],
        );
        return row ? toJob(row) : null;
      });
    },

    async getClaimedJob(input) {
      const scope = await jobScope(input.jobId);
      const read = async (
        tx: CreativeSqlTransaction,
        runnerAuthority: "member" | "reconciliation",
      ) => {
        const [row] = await tx.unsafe<JobRow>(
          `SELECT j.*,q.billing_quote_id,q.capability_version,
              CASE WHEN j.execution_state='queued' AND j.settlement_state='reserved'
                AND j.provider_external_id IS NULL THEN
                (SELECT d.provider_key FROM creative_generation_receipts d
                 WHERE d.workspace_id=j.workspace_id AND d.job_id=j.id
                   AND d.receipt_type='dispatch_intent'
                   AND d.claim_fence<j.claim_fence
                   AND d.provider_client_ref=j.provider_client_ref
                   AND d.payload->>'modelVersion'=q.capability_version
                   AND d.payload->>'actorId'=j.actor_id::text
                   AND d.payload->>'inputHash'=j.input_hash
                   AND d.payload->>'operation'=j.operation)
              END AS interrupted_dispatch_provider,
              EXISTS (SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=j.workspace_id
                AND r.job_id=j.id AND (r.receipt_type IN ('never_dispatched','output_rejected') OR
                  (r.receipt_type='provider_observation' AND r.payload->>'authenticated'='true'
                    AND r.provider_key=j.provider_key
                    AND r.provider_client_ref=j.provider_client_ref
                    AND r.provider_external_id=j.provider_external_id
                    AND r.payload->>'actorId'=j.actor_id::text
                    AND r.payload->>'inputHash'=j.input_hash
                    AND r.payload->>'modelVersion'=(SELECT q.capability_version FROM creative_quotes q
                      WHERE q.workspace_id=j.workspace_id AND q.id=j.quote_id)
                    AND EXISTS (SELECT 1 FROM creative_generation_receipts d
                      WHERE d.workspace_id=r.workspace_id AND d.job_id=r.job_id
                        AND d.receipt_type='dispatch_intent' AND d.provider_key=r.provider_key
                        AND d.provider_client_ref=r.provider_client_ref
                        AND d.payload->>'modelVersion'=r.payload->>'modelVersion')
                    AND (r.payload->>'status' IN ('failed','canceled') OR
                      (r.payload->>'status'='succeeded' AND r.payload->>'outputCount'='0'))))) AS has_terminal_failure_receipt
             FROM creative_jobs j
            JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
            WHERE j.workspace_id=$1 AND j.actor_id=$2 AND j.id=$3 AND j.lease_token=$4 AND j.lease_until>now()`,
          [scope.workspace_id, scope.actor_id, input.jobId, input.leaseToken],
        );
        if (!row) return null;
        const providerKey = row.interrupted_dispatch_provider;
        if (providerKey) {
          await persistProvider(
            tx,
            {
              jobId: input.jobId,
              leaseToken: input.leaseToken,
              state: "reconciling",
              providerKey,
            },
            "queued",
          );
          return {
            ...toJob(row),
            executionState: "reconciling",
            providerKey,
            runnerAuthority,
          };
        }
        return { ...toJob(row), runnerAuthority };
      };
      try {
        return await inWorkspace(scope.workspace_id, scope.actor_id, (tx) =>
          read(tx, "member"),
        );
      } catch (error) {
        if (
          !(error instanceof IdentityError) ||
          !["NOT_FOUND", "FORBIDDEN"].includes(error.code) ||
          !sql.withExistingEffect
        )
          throw error;
        return sql.withExistingEffect(
          input.jobId,
          input.leaseToken,
          "worker_read",
          (tx) => read(tx, "reconciliation"),
        );
      }
    },

    async markReserveIntent(input) {
      const scope = await jobScope(input.jobId);
      await inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const [job] = await tx.unsafe<{ id: string }>(
          `UPDATE creative_jobs SET reserve_intent_at=COALESCE(reserve_intent_at,now()),version=version+1,updated_at=now()
            WHERE id=$1 AND lease_token=$2 AND lease_until>now() AND execution_state='reservation_pending'
            RETURNING id`,
          [input.jobId, input.leaseToken],
        );
        if (!job)
          throw new GenerationConflictError(
            "Job lease or reserve state changed.",
          );
        await tx.audit?.({
          action: "job.reserve_started",
          targetType: "job",
          targetId: input.jobId,
        });
      });
    },

    async markReserveDenied(input) {
      const scope = await jobScope(input.jobId);
      await inExistingEffect(
        input.jobId,
        input.leaseToken,
        "terminal_failure",
        async (tx) => {
          const [job] = await tx.unsafe<{
            id: string;
            input_snapshot: Record<string, unknown>;
          }>(
            `UPDATE creative_jobs SET execution_state='failed_definitive',settlement_state='none',error_code='RESERVATION_DENIED',
              error_detail='Credit reservation was denied.',version=version+1,updated_at=now()
            WHERE workspace_id=$1 AND id=$2 AND lease_token=$3 AND lease_until>now() AND (reservation_id IS NULL AND to_jsonb(creative_jobs)->>'pilot_action_operation_id' IS NULL)
              AND reserve_intent_at IS NOT NULL AND execution_state IN ('reservation_pending','reconciling')
            RETURNING id,input_snapshot`,
            [scope.workspace_id, input.jobId, input.leaseToken],
          );
          if (!job)
            throw new GenerationConflictError(
              "Job lease or reserve state changed.",
            );
          if (typeof job.input_snapshot.variantId === "string")
            await tx.unsafe(
              `UPDATE creative_variants SET lifecycle='failed',version=version+1,updated_at=now()
            WHERE workspace_id=$1 AND id=$2 AND lifecycle='queued' AND submitted_input IS NOT NULL`,
              [scope.workspace_id, job.input_snapshot.variantId],
            );
          await tx.audit?.({
            action: "job.failed",
            targetType: "job",
            targetId: input.jobId,
          });
        },
      );
    },

    async markReserved(input) {
      const scope = await jobScope(input.jobId);
      await inExistingEffect(
        input.jobId,
        input.leaseToken,
        "reserve_result",
        async (tx) => {
          const [job] = await tx.unsafe<{ workspace_id: string }>(
            `UPDATE creative_jobs SET reservation_id=$2,execution_state='queued',settlement_state='reserved',version=version+1,updated_at=now()
            WHERE id=$1 AND lease_token=$3 AND lease_until>now() AND reserve_intent_at IS NOT NULL AND execution_state IN ('reservation_pending','reconciling') RETURNING workspace_id`,
            [input.jobId, input.reservationId, input.leaseToken],
          );
          if (!job)
            throw new GenerationConflictError("Job lease or state changed.");
          await tx.audit?.({
            action: "job.reserved",
            targetType: "job",
            targetId: input.jobId,
          });
          await tx.unsafe(
            `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
           VALUES ($1,$2,'dispatch',$3) ON CONFLICT (operation_key) DO NOTHING`,
            [job.workspace_id, input.jobId, `creative:${input.jobId}:dispatch`],
          );
        },
      );
    },

    async markReserveUnknown(input) {
      const scope = await jobScope(input.jobId);
      await inExistingEffect(
        input.jobId,
        input.leaseToken,
        "reserve_result",
        async (tx) => {
          const [job] = await tx.unsafe<{ workspace_id: string }>(
            `UPDATE creative_jobs SET settlement_state='reconciling',version=version+1,updated_at=now()
            WHERE id=$1 AND lease_token=$2 AND lease_until>now() RETURNING workspace_id`,
            [input.jobId, input.leaseToken],
          );
          if (!job)
            throw new GenerationConflictError("Job lease or state changed.");
          await tx.audit?.({
            action: "job.reconciling",
            targetType: "job",
            targetId: input.jobId,
          });
          await tx.unsafe(
            `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
           VALUES ($1,$2,'reconcile',$3) ON CONFLICT (operation_key) DO NOTHING`,
            [
              job.workspace_id,
              input.jobId,
              `creative:${input.jobId}:reconcile:reserve`,
            ],
          );
        },
      );
    },

    async markProvider(input) {
      if (
        input.providerKey !== undefined &&
        !/^[a-z][a-z0-9._-]{0,79}$/.test(input.providerKey)
      )
        throw new GenerationConflictError("Provider identity is invalid.");
      const scope = await jobScope(input.jobId);
      if (input.state === "submitting")
        await inWorkspace(scope.workspace_id, scope.actor_id, (tx) =>
          persistProvider(tx, input),
        );
      else
        await inExistingEffect(
          input.jobId,
          input.leaseToken,
          input.state === "failed_definitive"
            ? "terminal_failure"
            : "provider_result",
          (tx) => persistProvider(tx, input),
        );
    },

    async markVerifiedAndQueueCapture(input) {
      const scope = await jobScope(input.jobId);
      await inExistingEffect(
        input.jobId,
        input.leaseToken,
        "provider_result",
        async (tx) => {
          const objects = input.manifest.objects;
          if (
            !Array.isArray(objects) ||
            objects.length < 1 ||
            objects.length > 10
          )
            throw new GenerationConflictError(
              "Verified output manifest is invalid.",
            );
          const [jobBeforeVerify] = await tx.unsafe<{
            input_snapshot: Record<string, unknown>;
            output_quota_reservation_id: string | null;
            output_quota_key: string | null;
            output_quota_state: string;
            workspace_id: string;
            actor_id: string;
            input_hash: string;
            output_quota_bytes: string | null;
          }>(
            `SELECT input_snapshot,output_quota_reservation_id,output_quota_key,output_quota_state,
                workspace_id,actor_id,input_hash,output_quota_bytes::text
              FROM creative_jobs
            WHERE id=$1 AND lease_token=$2 AND lease_until>now()
              AND execution_state IN ('submitting','running','materializing','reconciling') FOR UPDATE`,
            [input.jobId, input.leaseToken],
          );
          if (!jobBeforeVerify?.output_quota_reservation_id)
            throw new GenerationConflictError(
              "Job lease or output quota state changed.",
            );
          const pilotTerminal =
            jobBeforeVerify.output_quota_key ===
              `creative:pilot-output:${input.jobId}` &&
            jobBeforeVerify.output_quota_state === "reserved";
          if (pilotTerminal) {
            const [held] = await tx.unsafe<{ id: string }>(
              `SELECT id FROM billing_pilot_generated_output_allocations
                WHERE workspace_id=$1 AND job_id=$2 AND actor_id=$3 AND input_hash=$4
                  AND reservation_id::text=$5 AND requested_bytes=$6 AND state='held'
                FOR UPDATE`,
              [
                jobBeforeVerify.workspace_id,
                input.jobId,
                jobBeforeVerify.actor_id,
                jobBeforeVerify.input_hash,
                jobBeforeVerify.output_quota_reservation_id,
                jobBeforeVerify.output_quota_bytes,
              ],
            );
            if (!held)
              throw new GenerationConflictError(
                "Pilot output allocation is no longer held.",
              );
          } else if (jobBeforeVerify.output_quota_state !== "committed") {
            throw new GenerationConflictError(
              "Legacy output quota must be committed before verification.",
            );
          }
          const references = jobBeforeVerify.input_snapshot.references as
            | Record<string, unknown>
            | undefined;
          const brandSnapshot = references?.brand;
          const durableManifest = brandSnapshot
            ? { ...input.manifest, brandSnapshot }
            : input.manifest;
          const [job] = await tx.unsafe<{
            workspace_id: string;
            output_quota_reservation_id: string | null;
          }>(
            `UPDATE creative_jobs SET execution_state='output_verified',settlement_state='capture_pending',result_manifest=$3::jsonb,
            version=version+1,updated_at=now()
            WHERE id=$1 AND lease_token=$2 AND lease_until>now() AND output_quota_reservation_id IS NOT NULL
              AND (($4::boolean AND output_quota_state='reserved' AND output_quota_key='creative:pilot-output:' || id)
                OR (NOT $4::boolean AND output_quota_state='committed'))
              AND execution_state IN ('submitting','running','materializing','reconciling') RETURNING workspace_id,output_quota_reservation_id`,
            [
              input.jobId,
              input.leaseToken,
              JSON.stringify(durableManifest),
              pilotTerminal,
            ],
          );
          if (!job?.output_quota_reservation_id)
            throw new GenerationConflictError(
              "Job lease or output quota state changed.",
            );
          for (const raw of objects) {
            if (!raw || typeof raw !== "object")
              throw new GenerationConflictError(
                "Verified output manifest is invalid.",
              );
            const item = raw as Record<string, unknown>;
            if (
              typeof item.assetId !== "string" ||
              item.reservationId !== job.output_quota_reservation_id ||
              item.sourceJobId !== input.jobId ||
              typeof item.objectKey !== "string" ||
              typeof item.objectVersion !== "string" ||
              typeof item.mime !== "string" ||
              typeof item.checksumSha256 !== "string" ||
              !/^[0-9a-f]{64}$/.test(item.checksumSha256) ||
              !Number.isSafeInteger(item.byteSize) ||
              Number(item.byteSize) < 1 ||
              !Number.isSafeInteger(item.width) ||
              !Number.isSafeInteger(item.height)
            ) {
              throw new GenerationConflictError(
                "Verified output manifest is invalid.",
              );
            }
          }
          await tx.audit?.({
            action: "job.output_verified",
            targetType: "job",
            targetId: input.jobId,
          });
          await tx.unsafe(
            `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
           VALUES ($1,$2,'capture',$3) ON CONFLICT (operation_key) DO NOTHING`,
            [job.workspace_id, input.jobId, `creative:${input.jobId}:capture`],
          );
        },
      );
    },

    async recordMaterializationIntent(input) {
      if (
        !Number.isSafeInteger(input.index) ||
        input.index < 0 ||
        input.index >= 10
      )
        throw new GenerationConflictError("Output index is invalid.");
      const scope = await jobScope(input.jobId);
      await inExistingEffect(
        input.jobId,
        input.leaseToken,
        typeof input.intent.cleanupState === "string"
          ? "output_cleanup"
          : "provider_result",
        async (tx) => {
          const [job] = await tx.unsafe<{ workspace_id: string }>(
            `UPDATE creative_jobs
              SET execution_state=CASE WHEN $5::text IN ('pending','complete') THEN execution_state ELSE 'materializing' END,
                  materialization_intents=jsonb_set(materialization_intents,ARRAY[$3::text],$4::jsonb,true),
                  version=version+1,updated_at=now()
            WHERE id=$1 AND lease_token=$2 AND lease_until>now()
              AND ((execution_state IN ('running','submitting','materializing','reconciling') AND $5::text IS NULL)
                OR (execution_state IN ('failed_definitive','cancelled_confirmed') AND $5::text IN ('pending','complete'))
                OR (execution_state='output_verified' AND settlement_state='captured'
                  AND $3::text='0' AND $5::text IN ('pending','complete')
                  AND creative_generated_output_deletion_is_bound(workspace_id,id)))
            RETURNING workspace_id`,
            [
              input.jobId,
              input.leaseToken,
              String(input.index),
              JSON.stringify(input.intent),
              typeof input.intent.cleanupState === "string"
                ? input.intent.cleanupState
                : null,
            ],
          );
          if (!job)
            throw new GenerationConflictError("Job lease or state changed.");
          await tx.audit?.({
            action: "job.output_materializing",
            targetType: "job",
            targetId: input.jobId,
          });
        },
      );
    },

    async recordMaterializedOutput(input) {
      if (
        !Number.isSafeInteger(input.index) ||
        input.index < 0 ||
        input.index >= 10
      )
        throw new GenerationConflictError("Output index is invalid.");
      const scope = await jobScope(input.jobId);
      await inExistingEffect(
        input.jobId,
        input.leaseToken,
        "provider_result",
        async (tx) => {
          const [job] = await tx.unsafe<{ workspace_id: string }>(
            `UPDATE creative_jobs
              SET materialization_intents=jsonb_set(
                    materialization_intents, ARRAY[$3::text],
                    COALESCE(materialization_intents->$3::text,'{}'::jsonb) || jsonb_build_object('objectKey',$4::text,'objectVersion',$5::text), true),
                  version=version+1,updated_at=now()
            WHERE id=$1 AND lease_token=$2 AND lease_until>now()
              AND execution_state='materializing'
              AND materialization_intents ? $3::text
            RETURNING workspace_id`,
            [
              input.jobId,
              input.leaseToken,
              String(input.index),
              input.objectKey,
              input.objectVersion,
            ],
          );
          if (!job)
            throw new GenerationConflictError(
              "Output intent or job lease is missing.",
            );
          await tx.audit?.({
            action: "job.output_materializing",
            targetType: "job",
            targetId: input.jobId,
          });
        },
      );
    },

    async markOutputQuotaIntent(input) {
      const scope = await jobScope(input.jobId);
      if (
        !Number.isSafeInteger(input.reserveBytes) ||
        input.reserveBytes < 1 ||
        input.reserveBytes > 1_000_000_000 ||
        !/^creative:output:[0-9a-f-]{36}$/i.test(input.reservationKey)
      )
        throw new GenerationConflictError("Output quota intent is invalid.");
      await inWorkspace(scope.workspace_id, scope.actor_id, async (tx) => {
        const [job] = await tx.unsafe<{ id: string }>(
          `UPDATE creative_jobs SET output_quota_key=$3,output_quota_bytes=$4,output_quota_state='reserve_pending',output_quota_intent_at=COALESCE(output_quota_intent_at,now()),version=version+1,updated_at=now()
            WHERE workspace_id=$1 AND id=$2 AND lease_token=$5 AND lease_until>now() AND execution_state='queued' AND settlement_state='reserved'
              AND output_quota_state='none' AND output_quota_key IS NULL
            RETURNING id`,
          [
            scope.workspace_id,
            input.jobId,
            input.reservationKey,
            input.reserveBytes,
            input.leaseToken,
          ],
        );
        if (!job)
          throw new GenerationConflictError(
            "Job lease or output quota state changed.",
          );
        await tx.audit?.({
          action: "job.output_quota_reserved",
          targetType: "job",
          targetId: input.jobId,
        });
      });
    },

    async setOutputQuotaState(input) {
      const scope = await jobScope(input.jobId);
      const cleanup =
        input.state === "release_pending" || input.state === "released";
      await inExistingEffect(
        input.jobId,
        input.leaseToken,
        cleanup ? "output_cleanup" : "output_quota_result",
        async (tx) => {
          const allowedFrom = cleanup
            ? [
                "reserve_pending",
                "reserved",
                "unknown",
                "commit_pending",
                "committed",
                "release_pending",
                "released",
              ]
            : [
                "reserve_pending",
                "reserved",
                "unknown",
                "commit_pending",
                "committed",
              ];
          const [job] = await tx.unsafe<{ id: string }>(
            `UPDATE creative_jobs SET output_quota_state=$4,output_quota_reservation_id=COALESCE($5,output_quota_reservation_id),version=version+1,updated_at=now()
            WHERE workspace_id=$1 AND id=$2 AND lease_token=$3 AND lease_until>now() AND output_quota_key IS NOT NULL
              AND output_quota_state=ANY($6::text[])
              AND (($4 IN ('reserved','commit_pending','committed') AND COALESCE($5,output_quota_reservation_id) IS NOT NULL) OR $4 IN ('unknown','reserve_pending','release_pending','released'))
            RETURNING id`,
            [
              scope.workspace_id,
              input.jobId,
              input.leaseToken,
              input.state,
              input.reservationId ?? null,
              allowedFrom,
            ],
          );
          if (!job)
            throw new GenerationConflictError(
              "Job lease or output quota state changed.",
            );
          await tx.audit?.({
            action:
              input.state === "committed" || input.state === "released"
                ? "job.output_quota_settled"
                : "job.output_quota_reserved",
            targetType: "job",
            targetId: input.jobId,
          });
        },
      );
    },

    async markOutputFailed(input) {
      await inExistingEffect(
        input.jobId,
        input.leaseToken,
        "provider_result",
        async (tx) => {
          const [job] = await tx.unsafe<{
            workspace_id: string;
            reservation_id: string | null;
            pilot_action_operation_id: string | null;
            materialization_intents: Record<string, Record<string, unknown>>;
            output_quota_key: string | null;
            input_snapshot: Record<string, unknown>;
          }>(
            `UPDATE creative_jobs SET execution_state='failed_definitive',
              settlement_state=CASE WHEN (reservation_id IS NULL AND to_jsonb(creative_jobs)->>'pilot_action_operation_id' IS NULL) THEN 'none' ELSE 'release_pending' END,
              output_quota_state=CASE WHEN output_quota_key IS NOT NULL
                AND output_quota_key NOT LIKE 'creative:pilot-output:%' THEN 'release_pending' ELSE output_quota_state END,
              error_code=$3,error_detail='Verified provider output was rejected.',
              materialization_intents=COALESCE((
                SELECT jsonb_object_agg(key,value || '{"cleanupState":"pending"}'::jsonb)
                  FROM jsonb_each(materialization_intents)
              ),'{}'::jsonb),version=version+1,updated_at=now()
            WHERE id=$1 AND lease_token=$2 AND lease_until>now()
              AND execution_state IN ('submitting','running','materializing','reconciling')
            RETURNING workspace_id,reservation_id,to_jsonb(creative_jobs)->>'pilot_action_operation_id' AS pilot_action_operation_id,materialization_intents,output_quota_key,input_snapshot`,
            [input.jobId, input.leaseToken, input.errorCode.slice(0, 80)],
          );
          if (!job)
            throw new GenerationConflictError("Job lease or state changed.");
          if (typeof job.input_snapshot.variantId === "string")
            await tx.unsafe(
              `UPDATE creative_variants SET lifecycle='failed',version=version+1,updated_at=now()
            WHERE workspace_id=$1 AND id=$2 AND lifecycle IN ('queued','running') AND submitted_input IS NOT NULL`,
              [job.workspace_id, job.input_snapshot.variantId],
            );
          await tx.audit?.({
            action: "job.failed",
            targetType: "job",
            targetId: input.jobId,
          });
          if (job.reservation_id || job.pilot_action_operation_id)
            await tx.unsafe(
              `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
           VALUES ($1,$2,'release',$3) ON CONFLICT (operation_key) DO NOTHING`,
              [
                job.workspace_id,
                input.jobId,
                `creative:${input.jobId}:release`,
              ],
            );
          if (
            job.output_quota_key ||
            Object.keys(job.materialization_intents ?? {}).length
          )
            await tx.unsafe(
              `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
           VALUES ($1,$2,'cleanup',$3) ON CONFLICT (operation_key) DO NOTHING`,
              [
                job.workspace_id,
                input.jobId,
                `creative:${input.jobId}:output-cleanup`,
              ],
            );
        },
      );
    },

    async markCaptured(input) {
      const scope = await jobScope(input.jobId);
      const finish = async (
        tx: CreativeSqlTransaction,
        attachToLibrary: boolean,
      ) => {
        const [job] = await tx.unsafe<{
          workspace_id: string;
          actor_id: string;
          result_manifest: Record<string, unknown> | null;
          input_snapshot: Record<string, unknown>;
        }>(
          `UPDATE creative_jobs SET settlement_state='captured',version=version+1,updated_at=now()
            WHERE workspace_id=$1 AND id=$2 AND lease_token=$3 AND lease_until>now() AND execution_state='output_verified' AND settlement_state IN ('capture_pending','reconciling') RETURNING workspace_id,actor_id,result_manifest,input_snapshot`,
          [scope.workspace_id, input.jobId, input.leaseToken],
        );
        if (
          !job?.result_manifest ||
          !Array.isArray(job.result_manifest.objects)
        )
          throw new GenerationConflictError(
            "Verified output manifest is missing.",
          );
        if (!attachToLibrary) {
          await tx.audit?.({
            action: "job.output_quarantined",
            targetType: "job",
            targetId: input.jobId,
          });
          await tx.audit?.({
            action: "job.settled",
            targetType: "job",
            targetId: input.jobId,
          });
          return;
        }
        for (const raw of job.result_manifest.objects) {
          if (!raw || typeof raw !== "object")
            throw new GenerationConflictError(
              "Verified output manifest is invalid.",
            );
          const item = raw as Record<string, unknown>;
          if (
            typeof item.assetId !== "string" ||
            typeof item.reservationId !== "string" ||
            item.sourceJobId !== input.jobId ||
            typeof item.objectKey !== "string" ||
            typeof item.objectVersion !== "string" ||
            typeof item.mime !== "string" ||
            typeof item.checksumSha256 !== "string" ||
            !/^[0-9a-f]{64}$/.test(item.checksumSha256) ||
            !Number.isSafeInteger(item.byteSize) ||
            Number(item.byteSize) < 1 ||
            !Number.isSafeInteger(item.width) ||
            !Number.isSafeInteger(item.height)
          )
            throw new GenerationConflictError(
              "Verified output manifest is invalid.",
            );
          await tx.unsafe(
            `INSERT INTO creative_media
              (workspace_id,created_by,id,object_key,storage_version,source_job_id,reservation_id,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,duration_ms,status,upload_state,quota_state,multipart_state,expires_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'generated_output',$8,$8,$9,$10,$11,$12,$13,'ready','complete','committed','complete',now()+interval '100 years')
             ON CONFLICT (workspace_id,id) DO NOTHING`,
            [
              job.workspace_id,
              job.actor_id,
              item.assetId,
              item.objectKey,
              item.objectVersion,
              input.jobId,
              item.reservationId,
              item.byteSize,
              item.mime,
              item.checksumSha256,
              item.width,
              item.height,
              item.durationMs ?? null,
            ],
          );
          const [persisted] = await tx.unsafe<{
            object_key: string;
            storage_version: string;
            checksum_sha256: string;
            source_job_id: string;
          }>(
            `SELECT object_key,storage_version,checksum_sha256,source_job_id FROM creative_media WHERE workspace_id=$1 AND id=$2`,
            [job.workspace_id, item.assetId],
          );
          if (
            !persisted ||
            persisted.object_key !== item.objectKey ||
            persisted.storage_version !== item.objectVersion ||
            persisted.checksum_sha256 !== item.checksumSha256 ||
            persisted.source_job_id !== input.jobId
          )
            throw new GenerationConflictError(
              "Generated media asset conflicts with an existing record.",
            );
          await tx.audit?.({
            action: "media.generated",
            targetType: "media",
            targetId: item.assetId,
          });
        }
        if (typeof job.input_snapshot.variantId === "string") {
          const [variant] = await tx.unsafe<{ id: string }>(
            `UPDATE creative_variants SET lifecycle='ready',result_manifest=$4::jsonb,version=version+1,updated_at=now()
              WHERE workspace_id=$1 AND id=$2 AND lifecycle IN ('queued','running') AND submitted_input=$3::jsonb RETURNING id`,
            [
              job.workspace_id,
              job.input_snapshot.variantId,
              JSON.stringify(job.input_snapshot),
              JSON.stringify(job.result_manifest),
            ],
          );
          if (!variant)
            throw new GenerationConflictError(
              "The generated variant no longer matches its approved snapshot.",
            );
        }
        await tx.audit?.({
          action: "job.settled",
          targetType: "job",
          targetId: input.jobId,
        });
      };
      try {
        await inWorkspace(scope.workspace_id, scope.actor_id, (tx) =>
          finish(tx, true),
        );
      } catch (error) {
        if (
          !(error instanceof IdentityError) ||
          !["NOT_FOUND", "FORBIDDEN"].includes(error.code) ||
          !sql.withExistingEffect
        )
          throw error;
        await sql.withExistingEffect(
          input.jobId,
          input.leaseToken,
          "settlement",
          (tx) => finish(tx, false),
        );
      }
    },

    async markReleased(input) {
      const scope = await jobScope(input.jobId);
      await inExistingEffect(
        input.jobId,
        input.leaseToken,
        "settlement",
        async (tx) => {
          const rows = await tx.unsafe(
            `UPDATE creative_jobs SET settlement_state='released',version=version+1,updated_at=now()
            WHERE workspace_id=$1 AND id=$2 AND lease_token=$3 AND lease_until>now() AND execution_state IN ('failed_definitive','cancelled_confirmed') RETURNING id`,
            [scope.workspace_id, input.jobId, input.leaseToken],
          );
          if (!rows.length)
            throw new GenerationConflictError(
              "Job lease or settlement state changed.",
            );
          await tx.audit?.({
            action: "job.settled",
            targetType: "job",
            targetId: input.jobId,
          });
        },
      );
    },

    async markSettlementUnknown(input) {
      const scope = await jobScope(input.jobId);
      await inExistingEffect(
        input.jobId,
        input.leaseToken,
        "settlement",
        async (tx) => {
          const [job] = await tx.unsafe<{ workspace_id: string }>(
            `UPDATE creative_jobs SET settlement_state='reconciling',version=version+1,updated_at=now()
            WHERE id=$1 AND lease_token=$2 AND lease_until>now() RETURNING workspace_id`,
            [input.jobId, input.leaseToken],
          );
          if (!job)
            throw new GenerationConflictError(
              "Job lease or settlement state changed.",
            );
          await tx.audit?.({
            action: "job.reconciling",
            targetType: "job",
            targetId: input.jobId,
          });
          await tx.unsafe(
            `INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
           VALUES ($1,$2,'reconcile',$3) ON CONFLICT (operation_key) DO NOTHING`,
            [
              job.workspace_id,
              input.jobId,
              `creative:${input.jobId}:reconcile:settlement`,
            ],
          );
        },
      );
    },
  };
}
