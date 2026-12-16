import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type {
  PilotCreativeActionFactory,
  PilotCreativeApprovalLocator,
  PreparedPilotCreativeAction,
} from "../application/pilot-creative-action-contract";
import { PilotAccountingError } from "../domain/pilot-accounting";
import { canonicalJson } from "../domain/pilot-policy";
import {
  assertActivePilotCreativeAdmission,
  invalidCreativeAction,
  lockPilotCreativeAdmissionPrelude,
} from "./pilot-creative-action-repository";
import { reservePilotActionInTransaction } from "./pilot-repository";

const locator = z
  .object({ quoteId: z.uuid(), jobId: z.uuid(), auditId: z.uuid() })
  .strict();
const replayLocator = z
  .object({ quoteId: z.uuid(), idempotencyKey: z.string().min(8).max(200) })
  .strict();
type AdmissionFactory = Pick<
  PilotCreativeActionFactory,
  "withAdmissionInTransaction"
>;

/** Admission only. Terminal evidence/settlement is a separate unfinished successor slice. */
export function createPilotCreativeAdmissionFactory(): AdmissionFactory {
  return Object.freeze({
    async withAdmissionInTransaction<T>(
      tx: AppTx,
      current: WorkspaceContext,
      run: Parameters<AdmissionFactory["withAdmissionInTransaction"]>[2],
    ): Promise<T> {
      const original = canonicalJson(current);
      const prefix = await lockPilotCreativeAdmissionPrelude(tx, current);
      let live = true;
      let poisoned = false;
      let failure: unknown;
      const tasks = new Set<Promise<unknown>>();
      const outstanding = new Set<object>();
      const handles = new WeakMap<
        object,
        {
          operationId: string;
          reservationId: string;
          input: PilotCreativeApprovalLocator;
        }
      >();
      function call<R>(
        actualTx: AppTx,
        actual: WorkspaceContext,
        action: () => Promise<R>,
      ) {
        const task = (async () => {
          if (
            !live ||
            actualTx !== tx ||
            actual !== current ||
            canonicalJson(current) !== original
          )
            return invalidCreativeAction();
          return action();
        })().catch((error) => {
          if (!poisoned) {
            poisoned = true;
            failure = error;
          }
          throw error;
        });
        tasks.add(task);
        void task.then(
          () => tasks.delete(task),
          () => tasks.delete(task),
        );
        return task;
      }
      let result: unknown;
      try {
        result = await run(
          Object.freeze({
            lookupExistingReplayInTransaction(
              actualTx: AppTx,
              actual: WorkspaceContext,
              raw: Readonly<{ quoteId: string; idempotencyKey: string }>,
            ) {
              return call(actualTx, actual, async () => {
                const input = replayLocator.parse(raw);
                await requireWorkspaceInTransaction(
                  tx,
                  current.actor,
                  current.workspaceId,
                  "member",
                );
                const expectedHash = createHash("sha256")
                  .update(
                    canonicalJson({ quoteId: input.quoteId, approved: true }),
                  )
                  .digest("hex");
                const [original] =
                  await tx.execute(sql`SELECT j.id,j.execution_state,j.request_hash,
                  billing_pilot_creative_assert_bound(o.workspace_id,o.id) AS bound,
                  billing_pilot_creative_assert_projection(o.workspace_id,o.id) AS projected
                  FROM creative_jobs j JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
                  JOIN billing_pilot_creative_operations o ON o.workspace_id=j.workspace_id AND o.id=j.pilot_action_operation_id AND o.job_id=j.id AND o.quote_id=q.id
                  WHERE j.workspace_id=${current.workspaceId}::uuid AND j.actor_id=${current.actor.userId}::uuid
                    AND j.quote_id=${input.quoteId}::uuid AND j.idempotency_key=${input.idempotencyKey}
                    AND q.actor_id=j.actor_id AND q.generation_funding_protocol='pilot_creative_v1'
                    AND q.billing_quote_id IS NULL AND j.reservation_id IS NULL FOR UPDATE OF j,q`);
                if (!original) return null;
                if (
                  original.bound !== true ||
                  original.projected !== true ||
                  original.request_hash !== expectedHash ||
                  typeof original.id !== "string" ||
                  typeof original.execution_state !== "string"
                )
                  return invalidCreativeAction();
                return Object.freeze({
                  jobId: original.id,
                  state: original.execution_state,
                  reused: true as const,
                });
              });
            },
            prepareInTransaction(
              actualTx: AppTx,
              actual: WorkspaceContext,
              raw: PilotCreativeApprovalLocator,
            ) {
              return call(actualTx, actual, async () => {
                const input = locator.parse(raw);
                const grant = await assertActivePilotCreativeAdmission(
                  tx,
                  prefix,
                );
                const [job] =
                  await tx.execute(sql`SELECT j.id,j.actor_id,j.operation,j.input_hash,j.pilot_action_operation_id,
                q.capability_version,q.pilot_grant_id,q.pilot_policy_version,q.pilot_policy_hash,
                billing_pilot_creative_assert_admission(${current.workspaceId}::uuid,${current.actor.userId}::uuid,${input.jobId}::uuid,${input.quoteId}::uuid,${input.auditId}::uuid) AS valid
                FROM creative_jobs j JOIN creative_quotes q ON q.workspace_id=j.workspace_id AND q.id=j.quote_id
                WHERE j.workspace_id=${current.workspaceId}::uuid AND j.id=${input.jobId}::uuid AND q.id=${input.quoteId}::uuid FOR UPDATE OF j,q`);
                if (
                  !job ||
                  job.valid !== true ||
                  job.pilot_action_operation_id !== null ||
                  job.actor_id !== current.actor.userId ||
                  job.pilot_grant_id !== grant.grantId ||
                  job.pilot_policy_version !== grant.policyVersion ||
                  job.pilot_policy_hash !== grant.policyHash
                )
                  return invalidCreativeAction();
                const action =
                  job.operation === "video"
                    ? "creative.video"
                    : "creative.static";
                const operationId = randomUUID();
                const intent = canonicalJson({
                  protocol: "pilot_creative_v1",
                  workspaceId: current.workspaceId,
                  actorId: current.actor.userId,
                  operationId,
                  jobId: input.jobId,
                  quoteId: input.quoteId,
                  inputHash: job.input_hash,
                  capabilityVersion: job.capability_version,
                  action,
                  auditId: input.auditId,
                });
                let held: Awaited<
                  ReturnType<typeof reservePilotActionInTransaction>
                >;
                try {
                  held = await reservePilotActionInTransaction(tx, current, {
                    operationId,
                    producer: "creative",
                    jobOrResourceId: input.jobId,
                    idempotencyKey: `creative:pilot-action:${input.jobId}`,
                    canonicalIntent: intent,
                    lines: [{ meter: action, units: "1" }],
                  });
                } catch (error) {
                  if (
                    error instanceof PilotAccountingError &&
                    error.code === "admission_denied"
                  )
                    throw new IdentityError(
                      "RATE_LIMITED",
                      "The included Pilot Creative allowance is already used or held.",
                    );
                  throw error;
                }
                if (
                  held.state !== "held" ||
                  held.policyHash !== grant.policyHash
                )
                  return invalidCreativeAction();
                const changed =
                  await tx.execute(sql`UPDATE creative_jobs SET pilot_action_operation_id=${operationId}::uuid,version=version+1,updated_at=clock_timestamp()
                WHERE workspace_id=${current.workspaceId}::uuid AND id=${input.jobId}::uuid AND pilot_action_operation_id IS NULL
                AND reservation_id IS NULL AND execution_state='queued' AND settlement_state='reserved' RETURNING id`);
                if (changed.length !== 1) return invalidCreativeAction();
                await tx.execute(sql`INSERT INTO billing_pilot_creative_operations
                (id,workspace_id,job_id,quote_id,actor_id,grant_id,reservation_id,protocol,action,units,input_hash,capability_version,policy_version,policy_hash,intent_hash,audit_id)
                VALUES(${operationId}::uuid,${current.workspaceId}::uuid,${input.jobId}::uuid,${input.quoteId}::uuid,${current.actor.userId}::uuid,
                ${grant.grantId}::uuid,${held.reservationId}::uuid,'pilot_creative_v1',${action},1,${job.input_hash},${job.capability_version},
                ${grant.policyVersion},${grant.policyHash},${held.intentHash},${input.auditId}::uuid)`);
                const prepared = Object.freeze({
                  operationId,
                  reservationId: held.reservationId,
                }) as PreparedPilotCreativeAction;
                handles.set(prepared, {
                  operationId,
                  reservationId: held.reservationId,
                  input,
                });
                outstanding.add(prepared);
                return prepared;
              });
            },
            commitInTransaction(
              actualTx: AppTx,
              actual: WorkspaceContext,
              prepared: PreparedPilotCreativeAction,
            ) {
              return call(actualTx, actual, async () => {
                await assertActivePilotCreativeAdmission(tx, prefix);
                const record = handles.get(prepared);
                if (!record || !outstanding.has(prepared))
                  return invalidCreativeAction();
                const [proof] = await tx.execute(
                  sql`SELECT billing_pilot_creative_assert_bound(${current.workspaceId}::uuid,${record.operationId}::uuid) AS valid`,
                );
                if (proof?.valid !== true) return invalidCreativeAction();
                outstanding.delete(prepared);
              });
            },
          }),
        );
      } catch (error) {
        if (!poisoned) {
          poisoned = true;
          failure = error;
        }
      }
      live = false;
      await Promise.allSettled([...tasks]);
      if (poisoned) throw failure;
      if (outstanding.size) return invalidCreativeAction();
      return result as T;
    },
  });
}
