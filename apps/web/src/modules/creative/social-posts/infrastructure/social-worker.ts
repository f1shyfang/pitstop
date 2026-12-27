import "server-only";
import { sql } from "drizzle-orm";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { createSocialSettlement } from "@/modules/billing/infrastructure/social-settlement";
import type {
  SocialMode,
  SocialOperationId,
  SocialSettlementLocator,
} from "../application/ports";
import { type Platform, SocialPostError } from "../domain/contracts";
import { advanceSocialWatchdog } from "../domain/operations";
import {
  checkSocialStorage,
  deployment,
  recordSocialHealth,
  socialHealthClock,
} from "./readiness";
import { socialWorkerRuntime } from "./runtime";
import { purgeSocialPartials } from "./social-cleanup";
import { historicalSocialReceipts } from "./social-receipts";
import {
  createSocialReconciler,
  expirePendingSocialEffect,
} from "./social-reconciliation";

type Scope = { workspaceId: string; platform: Platform; mode: SocialMode };
type Job = SocialOperationId &
  Scope & {
    version: number;
    expired: boolean;
    watchdog: boolean;
    pin: string | null;
    modelVersion: string;
    planVersion: string;
    reservationId: string;
  };
type Settlement = SocialSettlementLocator &
  Scope & {
    modelVersion: string;
    planVersion: string;
    settlementVersion: string;
    version: number;
    proof: boolean;
    expiredPending: boolean;
  };
type Services = ReturnType<typeof socialWorkerRuntime>;
type Runtime = Pick<
  Services,
  "policy" | "modeReady" | "settlementPolicyVersion"
> & {
  runner: Pick<Services["runner"], "runStep" | "reconcile">;
  model: Services["model"];
  settlement: Pick<Services["settlement"], "finish">;
  receipts: Services["receipts"];
};
type Boot = (service: ServiceCapability, platform: Platform) => Runtime;
const extraCandidates = 8;
const scopeKey = ({ workspaceId, platform, mode }: Scope) =>
  JSON.stringify([workspaceId, platform, mode]);

// A denied operation may outlive the process that saw it. Store only opaque
// positions with a short lifetime in a private cleanup namespace. A retry
// lowers priority, never blocks authorization, expiry or a new receipt.
type Retry = {
  workspace: string;
  kind: "worker_job" | "worker_receipt";
  id: string;
};
async function remember(tx: AppTx, retries: Retry[], limit: number) {
  await tx.execute(sql`DELETE FROM creative_social_cleanup WHERE (workspace_id,resource_type,resource_id) IN (
    SELECT workspace_id,resource_type,resource_id FROM creative_social_cleanup
    WHERE resource_type IN ('worker_job','worker_receipt') AND purge_at<=now()
    ORDER BY purge_at LIMIT ${6 * (limit + extraCandidates)} FOR UPDATE SKIP LOCKED)`);
  if (!retries.length) return;
  await tx.execute(sql`INSERT INTO creative_social_cleanup(workspace_id,resource_type,resource_id,purge_at)
    SELECT DISTINCT workspace,kind,id,now()+interval '10 minutes'
    FROM jsonb_to_recordset(${JSON.stringify(retries)}::jsonb) AS t(workspace uuid,kind text,id text)
    ORDER BY workspace,kind,id
    ON CONFLICT(workspace_id,resource_type,resource_id) DO UPDATE SET purge_at=excluded.purge_at`);
}

// Pending operations have already fenced provider submission. Their current
// signed receipt must remain stable while the separate settlement scan runs.
async function discover(tx: AppTx, limit: number, deploymentId?: string) {
  return Array.from(
    await tx.execute<Job>(sql`
 WITH due AS (
 SELECT o.workspace_id AS "workspaceId",o.actor_id AS "actorId",o.operation_id AS "operationId",
 b.platform,b.mode,b.model_manifest_version AS "modelVersion",b.stage_plan_version AS "planVersion",
 e.metadata->>'settlementPolicyVersion' AS pin, o.reservation_id AS "reservationId",(o.state->>'version')::integer AS version,
 (o.state->>'deadline')::bigint AS deadline, o.lease_until IS NOT NULL AS watchdog,
 (o.state->>'deadline')::bigint<=extract(epoch from now())*1000 AS expired,
 q.purge_at AS retry
 FROM creative_social_text_operations o
 JOIN creative_social_operation_bindings b USING(workspace_id,actor_id,operation_id,reservation_id)
 LEFT JOIN identity_audit_events e ON e.id=b.quote_id AND e.workspace_id=b.workspace_id
   AND e.actor_kind='system' AND e.action='creative.social_settlement_policy.pinned'
 LEFT JOIN creative_social_cleanup q ON q.workspace_id=o.workspace_id AND q.resource_type='worker_job' AND q.resource_id=o.reservation_id
 WHERE o.state->>'phase' IN ('queued','generating','validating')
 AND (o.lease_until IS NULL OR o.lease_until<=extract(epoch from now())*1000)
 AND (((o.state->>'deadline')::bigint<=extract(epoch from now())*1000 OR o.lease_until IS NOT NULL)
   AND (${deploymentId ?? null}::text IS NOT NULL OR e.metadata->>'settlementPolicyVersion' IS NOT NULL) OR EXISTS (
   SELECT 1 FROM creative_social_rollouts r WHERE r.workspace_id=o.workspace_id AND r.deployment_id=${deploymentId ?? null}
   AND r.approved_at<=now() AND ((b.mode='brand_only' AND r.brand_only) OR (b.mode='rag' AND r.rag))
 ))
 ), ranked AS (
 SELECT *,row_number() OVER (PARTITION BY "workspaceId"
 ORDER BY retry NULLS FIRST,expired DESC,deadline,"operationId") AS position FROM due
 ), candidates AS (
 SELECT *,row_number() OVER (PARTITION BY platform
 ORDER BY retry NULLS FIRST,expired DESC,position,deadline,"operationId") AS platform_rank FROM ranked
 )
 SELECT * FROM candidates WHERE platform_rank<=${limit + extraCandidates}
 ORDER BY retry NULLS FIRST,expired DESC,position,deadline,"operationId"`),
  );
}

async function outstanding(tx: AppTx, limit: number) {
  const expiredPending = sql`(o.state->>'phase'='reconciliation_pending' AND
    (o.state->>'deadline')::bigint<=extract(epoch from now())*1000)`;
  return Array.from(
    await tx.execute<Settlement>(sql`
 WITH candidates AS (
 SELECT r.created_at,row_number() OVER (PARTITION BY b.platform
 ORDER BY q.purge_at NULLS FIRST,(a.id IS NOT NULL) DESC,r.created_at,r.evidence_id) AS platform_rank,
 b.model_manifest_version AS "modelVersion",b.stage_plan_version AS "planVersion",b.mode,
 r.settlement_policy_version AS "settlementVersion",r.operation_version AS version,a.id IS NOT NULL AS proof,
 ${expiredPending} AS "expiredPending",
 o.workspace_id AS "workspaceId",o.actor_id AS "actorId",o.operation_id AS "operationId",
 b.platform,o.reservation_id AS "reservationId",r.evidence_id AS "evidenceId"
 FROM creative_social_text_operations o
 JOIN creative_social_operation_bindings b USING(workspace_id,actor_id,operation_id,reservation_id)
 JOIN creative_social_delivery_receipts r USING(workspace_id,actor_id,operation_id,reservation_id)
 JOIN billing_operations f ON f.id::text=o.reservation_id AND f.workspace_id=o.workspace_id::text
   AND f.actor_id=o.actor_id::text AND f.quote_id=b.quote_id
 LEFT JOIN creative_social_cleanup q ON q.workspace_id=o.workspace_id AND q.resource_type='worker_receipt' AND q.resource_id=r.evidence_id::text
 LEFT JOIN identity_audit_events a ON a.id=r.evidence_id AND a.workspace_id=o.workspace_id AND a.actor_kind='system'
   AND a.action='creative.social_late_evidence.received' AND a.target_type='social_operation' AND a.target_id=o.operation_id
   AND r.outcome='unknown' AND o.state#>>'{admitted,-1,outcome}'='provider_unknown'
 WHERE f.state='reserved' AND f.action LIKE 'creative.social.%'
 AND r.operation_version=(o.state->>'version')::integer
 AND (a.id IS NOT NULL OR ${expiredPending} OR f.reconciliation_reason IS NULL OR
     (r.outcome='confirmed_failure' AND o.state#>>'{admitted,-1,outcome}'='known_not_submitted'))
 AND o.state->>'phase' IN ('completed','expired','cancelled','failed','reconciliation_pending')
 )
 SELECT * FROM candidates WHERE platform_rank<=${limit + extraCandidates}
 ORDER BY platform_rank,created_at,"evidenceId"`),
  );
}

function settlementReady(runtime: Runtime, mode: SocialMode) {
  const { manifest } = runtime.policy;
  const same = (step: string, requested: string, served?: string) => {
    const pin = runtime.receipts.approvedModel(step);
    return pin.requested === requested && pin.served === served;
  };
  return (
    typeof runtime.settlement.finish === "function" &&
    runtime.settlementPolicyVersion === deployment().settlementPolicyVersion &&
    same(
      "generator:full",
      manifest.generationId,
      manifest.generationServedId,
    ) &&
    same("checker:prepare", manifest.checkerId, manifest.checkerServedId) &&
    (mode === "brand_only" ||
      same("embedding:query", manifest.embeddingId, manifest.embeddingServedId))
  );
}

// Each component owns its own observation time. A successful dispatch probe
// can neither clear a failed settlement nor vouch for another mode.
async function heartbeat(
  tx: AppTx,
  service: ServiceCapability,
  boot: (platform: Platform) => Runtime,
  limit: number,
  failed: Set<string>,
  settlementAt: number,
) {
  const cfg = deployment();
  const workerAt = Date.now();
  await checkSocialStorage(tx);
  const targets = await tx.execute<Scope>(sql`
 SELECT batch.* FROM (VALUES ${sql.join(
   (["x", "linkedin"] as const).flatMap((platform) =>
     (["brand_only", "rag"] as const).map(
       (mode) =>
         sql`(${platform},${mode},${socialHealthClock(cfg.deploymentId, platform, mode)})`,
     ),
   ),
   sql`,`,
 )}) AS p(platform,mode,clock)
 CROSS JOIN LATERAL (
   SELECT r.workspace_id AS "workspaceId",d.platform,p.mode FROM creative_social_rollouts r JOIN brand_social_defaults d USING(workspace_id)
   LEFT JOIN creative_social_health h ON h.workspace_id=r.workspace_id AND h.deployment_id=p.clock
   WHERE d.platform=p.platform AND r.deployment_id=${cfg.deploymentId} AND r.approved_at<=now()
   AND CASE WHEN p.mode='rag' THEN r.rag ELSE r.brand_only END
   ORDER BY least(h.worker_checked_at,h.settlement_checked_at) NULLS FIRST,r.workspace_id LIMIT ${limit} FOR SHARE OF r,d
 ) AS batch ORDER BY "workspaceId",platform,mode`);
  for (const target of targets) {
    for (const component of ["settlement", "worker"] as const) {
      let policy: Runtime["policy"] | undefined;
      try {
        const runtime = boot(target.platform);
        const ready =
          component === "worker"
            ? typeof runtime.runner.runStep === "function" &&
              runtime.modeReady(target.mode)
            : !failed.has(scopeKey(target)) &&
              settlementReady(runtime, target.mode);
        if (ready && runtime.policy.stagePlanVersion === cfg.stagePlanVersion)
          policy = runtime.policy;
      } catch {
        assertServiceCapability(service, "creative.jobs.run");
      }
      await recordSocialHealth(tx, service, {
        ...cfg,
        ...target,
        component,
        checkedAt: component === "worker" ? workerAt : settlementAt,
        ...(policy
          ? { healthy: true as const, policy }
          : { healthy: false as const }),
      });
    }
  }
}

// The current deployment can run an old watchdog transition only through
// OPS and the original audited policy. Never supply an authorization path
// to a fresh dispatch, reservation or lookup in this transaction.
async function historicalWatchdog(
  db: Pick<AppDb, "transaction">,
  service: ServiceCapability,
  job: Job,
) {
  const {
    workspaceId,
    actorId,
    operationId,
    platform,
    modelVersion,
    planVersion,
    pin,
  } = job;
  if (!pin || (!job.expired && !job.watchdog))
    throw new SocialPostError("SETTLEMENT_POLICY_UNAVAILABLE", 503);
  const receipts = historicalSocialReceipts(
    platform,
    modelVersion,
    planVersion,
    pin,
  );
  return db.transaction(async (tx) => {
    assertServiceCapability(service, "creative.jobs.run");
    const [approved] =
      await tx.execute(sql`SELECT 1 FROM creative_social_text_operations o
      JOIN creative_social_operation_bindings b USING(workspace_id,actor_id,operation_id,reservation_id)
      JOIN identity_audit_events e ON e.id=b.quote_id AND e.workspace_id=b.workspace_id
      WHERE o.workspace_id=${workspaceId} AND o.actor_id=${actorId} AND o.operation_id=${operationId}
      AND (o.state->>'version')::integer=${job.version} AND o.state->>'phase' IN ('queued','generating','validating')
      AND b.platform=${platform}
      AND e.actor_kind='system' AND e.action='creative.social_settlement_policy.pinned'
      AND e.target_type='social_operation' AND e.target_id=b.operation_id
      AND e.metadata=jsonb_build_object('actorId',b.actor_id,'inputHash',b.input_hash,'requestHash',b.request_hash,
        'modelManifestVersion',b.model_manifest_version,'stagePlanVersion',b.stage_plan_version,
        'settlementPolicyVersion',${pin}::text,'policyVersion',b.policy_version)
      FOR UPDATE OF o FOR SHARE OF b,e`);
    if (!approved) throw new SocialPostError("DISPATCH_DENIED", 403);
    return advanceSocialWatchdog(
      tx,
      service,
      { workspaceId, actorId, operationId },
      job.version,
      receipts,
    );
  });
}

function localFailure(error: unknown) {
  return (
    error instanceof SocialPostError &&
    (error.status < 500 ||
      [
        "SETTLEMENT_POLICY_UNAVAILABLE",
        "MODEL_POLICY_UNAVAILABLE",
        "RETRIEVAL_UNAVAILABLE",
      ].includes(error.code))
  );
}

export function createSocialWorker(
  db: Pick<AppDb, "transaction">,
  start: Boot,
) {
  return async function run(service: ServiceCapability, limit = 10) {
    assertServiceCapability(service, "creative.jobs.run");
    if (!Number.isInteger(limit) || limit < 1 || limit > 20)
      throw new SocialPostError("INVALID_LIMIT", 400);
    const configured = Boolean(process.env.SOCIAL_DEPLOYMENT_ID);
    const installed = await db.transaction(async (tx) => {
      let ready = true;
      if (!configured) {
        const [storage] = await tx.execute<{
          installed: boolean;
          queue: boolean;
        }>(
          sql`SELECT to_regclass('creative_social_text_operations') IS NOT NULL AS installed,
          to_regclass('creative_social_cleanup') IS NOT NULL AS queue`,
        );
        if (!storage.installed) return false;
        ready = storage.queue;
      }
      await purgeSocialPartials(tx, service, limit);
      if (ready && !configured && !process.env.SOCIAL_SETTLEMENT_HISTORY)
        await remember(tx, [], limit);
      return ready;
    });
    if (!installed || (!configured && !process.env.SOCIAL_SETTLEMENT_HISTORY))
      return { claimed: 0, completed: 0 };
    const deadline = performance.now() + 15000;
    const runtimes = new Map<Platform, Runtime>();
    function boot(platform: Platform) {
      assertServiceCapability(service, "creative.jobs.run");
      const runtime = runtimes.get(platform) ?? start(service, platform);
      runtimes.set(platform, runtime);
      return runtime;
    }
    const retries: Retry[] = [];
    const failedSettlements = new Set<string>(),
      failedWorkers = new Set<string>();
    let cfg: ReturnType<typeof deployment> | undefined;
    if (configured) {
      try {
        cfg = deployment();
      } catch (error) {
        if (
          !process.env.SOCIAL_SETTLEMENT_HISTORY ||
          !(error instanceof SocialPostError) ||
          error.code !== "FOUNDATION_UNAVAILABLE"
        )
          throw error;
      }
    }
    const reconcile = createSocialReconciler(db, service);
    let settled = 0;
    async function settle() {
      if (settled >= limit) return;
      const receipts = await db.transaction((tx) => outstanding(tx, limit));
      for (const row of receipts) {
        if (settled >= limit || performance.now() >= deadline) break;
        const {
          workspaceId,
          actorId,
          operationId,
          reservationId,
          evidenceId,
          platform,
          modelVersion,
          planVersion,
          settlementVersion,
        } = row;
        const locator = {
          workspaceId,
          actorId,
          operationId,
          reservationId,
          evidenceId,
        };
        let current = false;
        try {
          if (row.proof) {
            await reconcile({ workspaceId, actorId, operationId }, row.version);
            settled++;
            continue;
          }
          let runtime: Runtime | undefined;
          if (cfg)
            try {
              runtime = boot(platform);
            } catch {
              assertServiceCapability(service, "creative.jobs.run");
            }
          current =
            !!runtime &&
            runtime.model.manifest.version === modelVersion &&
            cfg?.stagePlanVersion === planVersion &&
            cfg.settlementPolicyVersion === settlementVersion;
          const receipts =
            current && runtime
              ? runtime.receipts
              : historicalSocialReceipts(
                  platform,
                  modelVersion,
                  planVersion,
                  settlementVersion,
                );
          if (row.expiredPending) {
            const expired = await db.transaction((tx) =>
              expirePendingSocialEffect(
                tx,
                service,
                locator,
                row.version,
                receipts,
              ),
            );
            if (expired) settled++;
            continue;
          }
          const settlement =
            current && runtime
              ? runtime.settlement
              : createSocialSettlement(receipts);
          const decision = await db.transaction((tx) =>
            settlement.finish(tx, service, locator),
          );
          if (decision !== "reconciliation_pending") {
            settled++;
            continue;
          }
        } catch (error) {
          assertServiceCapability(service, "creative.jobs.run");
          if (
            current &&
            (!localFailure(error) ||
              (error instanceof SocialPostError &&
                error.code === "SOCIAL_EVIDENCE_INVALID"))
          ) {
            failedSettlements.add(scopeKey(row));
            await invalidate(row, "settlement");
          }
        }
        retries.push({
          workspace: workspaceId,
          kind: "worker_receipt",
          id: evidenceId,
        });
      }
    }
    async function invalidate(
      { workspaceId, platform, mode }: Scope,
      component: "worker" | "settlement",
    ) {
      if (cfg)
        await db.transaction((tx) =>
          recordSocialHealth(tx, service, {
            ...cfg,
            workspaceId,
            platform,
            mode,
            component,
            checkedAt: Date.now(),
            healthy: false,
          }),
        );
    }
    const due = await db.transaction((tx) =>
      discover(tx, limit, cfg?.deploymentId),
    );
    const settlementAt = Date.now();
    await settle();
    if (cfg)
      await db.transaction((tx) =>
        heartbeat(tx, service, boot, limit, failedSettlements, settlementAt),
      );
    let claimed = 0,
      completed = 0;
    for (const job of due) {
      if (claimed >= limit || performance.now() >= deadline) break;
      const { workspaceId, actorId, operationId, platform, reservationId } =
        job;
      const key = scopeKey(job);
      if (
        (failedWorkers.has(key) || failedSettlements.has(key)) &&
        !job.expired &&
        !job.watchdog
      )
        continue;
      try {
        let runtime: Runtime | undefined;
        if (cfg) {
          try {
            runtime = boot(platform);
          } catch (error) {
            if (!job.pin || (!job.expired && !job.watchdog)) throw error;
            assertServiceCapability(service, "creative.jobs.run");
          }
        }
        const rotated =
          runtime &&
          (job.modelVersion !== runtime.model.manifest.version ||
            job.planVersion !== cfg?.stagePlanVersion ||
            (job.pin && job.pin !== runtime.settlementPolicyVersion));
        // BIND verifies the exact audit pin before dispatch and receipt issue.
        const next =
          !runtime || rotated
            ? await historicalWatchdog(db, service, job)
            : await runtime.runner.runStep({
                workspaceId,
                actorId,
                operationId,
              });
        if (next.version !== job.version) {
          claimed++;
          if (
            ["completed", "cancelled", "failed", "expired"].includes(next.phase)
          )
            completed++;
          continue;
        }
      } catch (error) {
        assertServiceCapability(service, "creative.jobs.run");
        if (!localFailure(error)) {
          failedWorkers.add(key);
          await invalidate(job, "worker");
        }
      }
      retries.push({
        workspace: workspaceId,
        kind: "worker_job",
        id: reservationId,
      });
    }
    if (claimed) await settle();
    await db.transaction((tx) => remember(tx, retries, limit));
    return { claimed, completed };
  };
}
export function runSocialBatch(service: ServiceCapability, limit = 10) {
  assertServiceCapability(service, "creative.jobs.run");
  return createSocialWorker(getDb(), socialWorkerRuntime)(service, limit);
}
