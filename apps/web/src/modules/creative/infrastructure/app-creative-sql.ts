import "server-only";
import { sql as drizzleSql } from "drizzle-orm";
import { type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import { existingEffectIsEligible } from "../application/existing-effect-policy";
import { GenerationLeaseLostError } from "../application/generation-jobs";
import { appendCreativeAudit } from "./audit";
import { creativeSqlRows, creativeSqlStatement } from "./drizzle-sql-bridge";
import type {
  CreativeExistingEffect,
  CreativeSql,
  CreativeSqlTransaction,
} from "./postgres-creative-repository";

type Executor = Pick<AppTx, "execute">;

function bind(
  executor: Executor,
  scope?: { workspaceId: string; actorId: string },
): CreativeSqlTransaction {
  return {
    async unsafe<T extends Record<string, unknown>>(
      query: string,
      values: readonly unknown[] = [],
    ) {
      const rows = await executor.execute(creativeSqlStatement(query, values));
      return creativeSqlRows<T>(rows);
    },
    ...(scope
      ? {
          audit: (event: {
            action: string;
            targetType: string;
            targetId: string;
            metadata?: Record<string, unknown>;
          }) => appendCreativeAudit(executor as AppTx, { ...event, ...scope }),
        }
      : {}),
  };
}

/** Adapts the owned parameterized SQL repositories to the shared Drizzle AppDb. */
export function createAppCreativeSql(): CreativeSql {
  const database = getDb();
  const existingEffectCapability = () => {
    const capability = serviceCapabilityForCli("creative.jobs.run");
    assertServiceCapability(capability, "creative.jobs.run");
    return capability;
  };
  return {
    ...bind(database),
    async begin<T>(
      callback: (transaction: CreativeSqlTransaction) => Promise<T>,
    ) {
      return database.transaction((tx) => callback(bind(tx)));
    },
    async withServiceWorkspace<T>(
      workspaceId: string,
      actorId: string,
      callback: (transaction: CreativeSqlTransaction) => Promise<T>,
    ) {
      const capability = serviceCapabilityForCli("creative.jobs.run");
      return withServiceWorkspaceMutation(
        capability,
        { workspaceId, initiatorUserId: actorId },
        "member",
        (tx) => callback(bind(tx, { workspaceId, actorId })),
      );
    },
    async withExistingEffect<T>(
      jobId: string,
      leaseToken: string,
      effect: CreativeExistingEffect,
      callback: (transaction: CreativeSqlTransaction) => Promise<T>,
    ) {
      existingEffectCapability();
      const [scope] = await bind(database).unsafe<{
        workspace_id: string;
        actor_id: string;
      }>(`SELECT workspace_id,actor_id FROM creative_jobs WHERE id=$1`, [
        jobId,
      ]);
      if (!scope) throw new Error("Creative job not found.");
      return database.transaction(async (tx) => {
        const bound = bind(tx, {
          workspaceId: scope.workspace_id,
          actorId: scope.actor_id,
        });
        const [lockedWorkspace] = await bound.unsafe<{ id: string }>(
          `SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE`,
          [scope.workspace_id],
        );
        if (!lockedWorkspace) throw new Error("Creative workspace not found.");
        const [job] = await bound.unsafe<{
          id: string;
          workspace_id: string;
          actor_id: string;
          execution_state: string;
          settlement_state: string;
          provider_key: string | null;
          provider_external_id: string | null;
          reservation_id: string | null;
          generation_funding_protocol: string | null;
          pilot_action_operation_id: string | null;
          has_pilot_action_binding: boolean;
          has_captured_output_deletion: boolean;
          reserve_intent_at: Date | string | null;
          materialization_intents: Record<string, Record<string, unknown>>;
          output_quota_key: string | null;
          output_quota_reservation_id: string | null;
          output_quota_state: string;
          has_terminal_failure_receipt: boolean;
        }>(
          `SELECT id,workspace_id,actor_id,execution_state,settlement_state,provider_key,provider_external_id,reservation_id,to_jsonb(creative_jobs)->>'pilot_action_operation_id' AS pilot_action_operation_id,
              (SELECT to_jsonb(q)->>'generation_funding_protocol' FROM creative_quotes q WHERE q.workspace_id=creative_jobs.workspace_id AND q.id=creative_jobs.quote_id) AS generation_funding_protocol,
              CASE WHEN to_jsonb(creative_jobs)->>'pilot_action_operation_id' IS NULL THEN false ELSE billing_pilot_creative_assert_bound(workspace_id,(to_jsonb(creative_jobs)->>'pilot_action_operation_id')::uuid) END AS has_pilot_action_binding,
              creative_generated_output_deletion_is_bound(workspace_id,id) AS has_captured_output_deletion,
              reserve_intent_at,materialization_intents,output_quota_key,output_quota_reservation_id,output_quota_state,
              EXISTS (SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=creative_jobs.workspace_id
                AND r.job_id=creative_jobs.id AND (r.receipt_type IN ('never_dispatched','output_rejected') OR
                  (r.receipt_type='provider_observation' AND r.payload->>'authenticated'='true'
                    AND r.provider_key=creative_jobs.provider_key
                    AND r.provider_client_ref=creative_jobs.provider_client_ref
                    AND r.provider_external_id=creative_jobs.provider_external_id
                    AND r.payload->>'actorId'=creative_jobs.actor_id::text
                    AND r.payload->>'inputHash'=creative_jobs.input_hash
                    AND r.payload->>'modelVersion'=(SELECT q.capability_version FROM creative_quotes q
                      WHERE q.workspace_id=creative_jobs.workspace_id AND q.id=creative_jobs.quote_id)
                    AND EXISTS (SELECT 1 FROM creative_generation_receipts d
                      WHERE d.workspace_id=r.workspace_id AND d.job_id=r.job_id
                        AND d.receipt_type='dispatch_intent' AND d.provider_key=r.provider_key
                        AND d.provider_client_ref=r.provider_client_ref
                        AND d.payload->>'modelVersion'=r.payload->>'modelVersion')
                    AND (r.payload->>'status' IN ('failed','canceled') OR
                      (r.payload->>'status'='succeeded' AND r.payload->>'outputCount'='0'))))) AS has_terminal_failure_receipt
             FROM creative_jobs WHERE workspace_id=$1 AND actor_id=$2 AND id=$3
              AND lease_token=$4 AND lease_until>clock_timestamp() FOR UPDATE`,
          [scope.workspace_id, scope.actor_id, jobId, leaseToken],
        );
        if (!job) throw new GenerationLeaseLostError();
        const [work] = await bound.unsafe<{
          kind: string;
          operation_key: string;
        }>(
          `SELECT kind,operation_key FROM creative_outbox
            WHERE workspace_id=$1 AND job_id=$2 AND status='leased' AND lease_token=$3 AND lease_until>clock_timestamp()
            ORDER BY id LIMIT 1 FOR UPDATE`,
          [scope.workspace_id, jobId, leaseToken],
        );
        if (!work) throw new GenerationLeaseLostError();
        if (!existingEffectIsEligible(job, work, effect))
          throw new Error(
            "Creative job has no eligible prior external effect.",
          );
        return callback(bound);
      });
    },
    async claimExistingEffectWork(input) {
      existingEffectCapability();
      const [scope] = await bind(database).unsafe<{
        workspace_id: string;
        actor_id: string;
        job_id: string | null;
      }>(
        `SELECT o.workspace_id,j.actor_id,o.job_id FROM creative_outbox o
          LEFT JOIN creative_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id WHERE o.id=$1`,
        [input.workId],
      );
      if (!scope?.job_id || !scope.actor_id) return false;
      return database.transaction(async (tx) => {
        const bound = bind(tx, {
          workspaceId: scope.workspace_id,
          actorId: scope.actor_id,
        });
        const [lockedWorkspace] = await bound.unsafe<{ id: string }>(
          `SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE`,
          [scope.workspace_id],
        );
        if (!lockedWorkspace) return false;
        const [job] = await bound.unsafe<{
          id: string;
          execution_state: string;
          settlement_state: string;
          provider_key: string | null;
          provider_external_id: string | null;
          reservation_id: string | null;
          generation_funding_protocol: string | null;
          pilot_action_operation_id: string | null;
          has_pilot_action_binding: boolean;
          has_captured_output_deletion: boolean;
          lease_token: string | null;
          reserve_intent_at: Date | string | null;
          materialization_intents: Record<string, Record<string, unknown>>;
          output_quota_key: string | null;
          output_quota_reservation_id: string | null;
          output_quota_state: string;
          has_terminal_failure_receipt: boolean;
        }>(
          `SELECT id,execution_state,settlement_state,provider_key,provider_external_id,reservation_id,to_jsonb(creative_jobs)->>'pilot_action_operation_id' AS pilot_action_operation_id,
              (SELECT to_jsonb(q)->>'generation_funding_protocol' FROM creative_quotes q WHERE q.workspace_id=creative_jobs.workspace_id AND q.id=creative_jobs.quote_id) AS generation_funding_protocol,
              CASE WHEN to_jsonb(creative_jobs)->>'pilot_action_operation_id' IS NULL THEN false ELSE billing_pilot_creative_assert_bound(workspace_id,(to_jsonb(creative_jobs)->>'pilot_action_operation_id')::uuid) END AS has_pilot_action_binding,
              creative_generated_output_deletion_is_bound(workspace_id,id) AS has_captured_output_deletion,
              lease_token,reserve_intent_at,materialization_intents,output_quota_key,output_quota_reservation_id,output_quota_state,
              EXISTS (SELECT 1 FROM creative_generation_receipts r WHERE r.workspace_id=creative_jobs.workspace_id
                AND r.job_id=creative_jobs.id AND (r.receipt_type IN ('never_dispatched','output_rejected') OR
                  (r.receipt_type='provider_observation' AND r.payload->>'authenticated'='true'
                    AND r.provider_key=creative_jobs.provider_key
                    AND r.provider_client_ref=creative_jobs.provider_client_ref
                    AND r.provider_external_id=creative_jobs.provider_external_id
                    AND r.payload->>'actorId'=creative_jobs.actor_id::text
                    AND r.payload->>'inputHash'=creative_jobs.input_hash
                    AND r.payload->>'modelVersion'=(SELECT q.capability_version FROM creative_quotes q
                      WHERE q.workspace_id=creative_jobs.workspace_id AND q.id=creative_jobs.quote_id)
                    AND EXISTS (SELECT 1 FROM creative_generation_receipts d
                      WHERE d.workspace_id=r.workspace_id AND d.job_id=r.job_id
                        AND d.receipt_type='dispatch_intent' AND d.provider_key=r.provider_key
                        AND d.provider_client_ref=r.provider_client_ref
                        AND d.payload->>'modelVersion'=r.payload->>'modelVersion')
                    AND (r.payload->>'status' IN ('failed','canceled') OR
                      (r.payload->>'status'='succeeded' AND r.payload->>'outputCount'='0'))))) AS has_terminal_failure_receipt
             FROM creative_jobs WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 FOR UPDATE`,
          [scope.workspace_id, scope.actor_id, scope.job_id],
        );
        const [work] = await bound.unsafe<{
          id: string;
          kind: string;
          operation_key: string;
          status: string;
        }>(
          `SELECT id,kind,operation_key,status FROM creative_outbox
            WHERE id=$1 AND workspace_id=$2 AND job_id=$3 AND next_attempt_at<=now()
              AND (status='pending' OR (status='leased' AND lease_until<=now())) FOR UPDATE`,
          [input.workId, scope.workspace_id, scope.job_id],
        );
        if (
          !job ||
          !work ||
          (job.lease_token && work.status === "pending") ||
          !existingEffectIsEligible(job, work, "claim_existing_work")
        )
          return false;
        const [leasedJob] = await bound.unsafe<{ id: string }>(
          `UPDATE creative_jobs SET lease_token=$3,lease_until=$4,claim_fence=claim_fence+1,version=version+1,updated_at=now()
            WHERE workspace_id=$1 AND id=$2 AND (lease_token IS NULL OR lease_until<=now()) RETURNING id`,
          [
            scope.workspace_id,
            scope.job_id,
            input.leaseToken,
            input.leaseUntil,
          ],
        );
        if (!leasedJob) return false;
        const [leasedWork] = await bound.unsafe<{ id: string }>(
          `UPDATE creative_outbox SET status='leased',lease_token=$2,lease_until=$3,attempts=attempts+1,updated_at=now()
            WHERE id=$1 RETURNING id`,
          [input.workId, input.leaseToken, input.leaseUntil],
        );
        return Boolean(leasedWork);
      });
    },
  };
}
