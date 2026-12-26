import "server-only";
import { sql } from "drizzle-orm";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { createSocialSettlement } from "@/modules/billing/infrastructure/social-settlement";
import type {
  SocialOperationId,
  SocialSettlementLocator,
} from "../application/ports";
import { type Platform, SocialPostError } from "../domain/contracts";
import { checkSocialStorage, deployment } from "./readiness";
import { socialWorkerRuntime } from "./runtime";
import { purgeSocialPartials } from "./social-cleanup";
import { historicalSocialReceipts } from "./social-receipts";

type Job = SocialOperationId & {
  platform: Platform;
  version: number;
  phase: string;
  expired: boolean;
};
type Settlement = SocialSettlementLocator & {
  platform: Platform;
  modelVersion: string;
  planVersion: string;
  settlementVersion: string;
};
type SettlementCursors = Map<Platform, string>;

// Scan past denied or failed candidates, independently of the claim budget.
const extraCandidates = 8;

// Discover only immutable locators. Identity, source, lease and Billing
// authorization belong to the owner's transaction and cannot survive it.
async function discover(tx: AppTx, limit: number) {
  // Filter stopped modes before ranking so they cannot occupy a live
  // dispatch slot. Watchdog and reconciliation work remains eligible.
  const { deploymentId } = deployment();
  const rows = await tx.execute<Job>(sql`
 WITH due AS (
 SELECT o.workspace_id AS "workspaceId",o.actor_id AS "actorId",o.operation_id AS "operationId",
 b.platform,(o.state->>'version')::integer AS version,o.state->>'phase' AS phase,
 (o.state->>'deadline')::bigint AS deadline,
 (o.state->>'deadline')::bigint<=extract(epoch from now())*1000 AS expired
 FROM creative_social_text_operations o
 JOIN creative_social_operation_bindings b USING (workspace_id,actor_id,operation_id,reservation_id)
 WHERE o.state->>'phase' IN ('queued','generating','validating','reconciliation_pending')
 AND (o.lease_until IS NULL OR o.lease_until<=extract(epoch from now())*1000)
 AND (
   (o.state->>'deadline')::bigint<=extract(epoch from now())*1000
   OR o.lease_until IS NOT NULL
   OR o.state->>'phase'='reconciliation_pending'
   OR EXISTS (
     SELECT 1 FROM creative_social_rollouts r
     WHERE r.workspace_id=o.workspace_id AND r.deployment_id=${deploymentId}
     AND r.approved_at<=now()
     AND ((b.mode='brand_only' AND r.brand_only) OR (b.mode='rag' AND r.rag))
   )
 )
 ), ranked AS (
 SELECT *,row_number() OVER (PARTITION BY "workspaceId"
 ORDER BY expired DESC,(phase='reconciliation_pending'),deadline,"operationId") AS position FROM due
 ), candidates AS (
 SELECT *,row_number() OVER (PARTITION BY platform
 ORDER BY expired DESC,(phase='reconciliation_pending'),position,deadline,"operationId") AS platform_rank
 FROM ranked
 )
 SELECT "workspaceId","actorId","operationId",platform,version,phase,expired
 FROM candidates WHERE platform_rank<=${limit + extraCandidates}
 ORDER BY expired DESC,(phase='reconciliation_pending'),position,deadline,"operationId"`);
  return Array.from(rows);
}

// A pending hold with an unknown receipt has already been marked for
// reconciliation. Only the next fenced receipt can make it actionable again.
async function outstanding(
  tx: AppTx,
  limit: number,
  cursors: SettlementCursors,
) {
  // Resume after unverifiable evidence, wrapping once per platform. The
  // cursor only changes ordering. Owner checks still run for every receipt.
  const cursor = sql`CASE b.platform WHEN 'x' THEN ${cursors.get("x") ?? null}::uuid ELSE ${cursors.get("linkedin") ?? null}::uuid END`;
  return Array.from(
    await tx.execute<Settlement>(sql`
 WITH candidates AS (
 SELECT r.created_at,row_number() OVER (PARTITION BY b.platform
 ORDER BY (r.evidence_id <= ${cursor}), r.evidence_id) AS platform_rank,
 b.model_manifest_version AS "modelVersion", b.stage_plan_version AS "planVersion",
 r.settlement_policy_version AS "settlementVersion",
 o.workspace_id AS "workspaceId",o.actor_id AS "actorId",o.operation_id AS "operationId",
 b.platform,o.reservation_id AS "reservationId",r.evidence_id AS "evidenceId"
 FROM creative_social_text_operations o
 JOIN creative_social_operation_bindings b USING(workspace_id,actor_id,operation_id,reservation_id)
 JOIN creative_social_delivery_receipts r USING(workspace_id,actor_id,operation_id,reservation_id)
 JOIN billing_operations f ON f.id::text=o.reservation_id AND f.workspace_id=o.workspace_id::text
 AND f.actor_id=o.actor_id::text AND f.quote_id=b.quote_id
 WHERE f.state='reserved' AND f.action LIKE 'creative.social.%'
 AND r.operation_version=(o.state->>'version')::integer
 AND (r.outcome<>'unknown' OR f.reconciliation_reason IS NULL)
 AND o.state->>'phase' IN ('completed','expired','cancelled','failed','reconciliation_pending')
 )
 SELECT "workspaceId","actorId","operationId",platform,"reservationId","evidenceId","modelVersion","planVersion","settlementVersion"
 FROM candidates WHERE platform_rank<=${limit + extraCandidates} ORDER BY platform_rank,created_at,"evidenceId"`),
  );
}

type Runtime = {
  runner: Pick<
    ReturnType<typeof socialWorkerRuntime>["runner"],
    "runStep" | "reconcile"
  >;
  model: Pick<
    ReturnType<typeof socialWorkerRuntime>["model"],
    "manifest" | "available"
  >;
  settlement: Pick<
    ReturnType<typeof socialWorkerRuntime>["settlement"],
    "finish"
  >;
};
type Boot = (service: ServiceCapability, platform: Platform) => Runtime;

// Issue short-lived evidence only after successful queue discovery, schema
// checks and a settlement sweep. Never create or change a rollout approval.
async function heartbeat(
  tx: AppTx,
  boot: (platform: Platform) => Runtime,
  limit: number,
  failed: Set<string>,
) {
  const cfg = deployment();
  await checkSocialStorage(tx);
  const excludeFailures = failed.size
    ? sql`AND r.workspace_id NOT IN (${sql.join(
        [...failed].map((id) => sql`${id}::uuid`),
        sql`,`,
      )})`
    : sql.empty();
  const workspaces = await tx.execute<{
    workspaceId: string;
    platform: Platform;
  }>(sql`
 SELECT batch.* FROM (VALUES ('x'),('linkedin')) AS p(platform)
 CROSS JOIN LATERAL (
 SELECT r.workspace_id AS "workspaceId",d.platform
 FROM creative_social_rollouts r JOIN brand_social_defaults d USING(workspace_id)
 LEFT JOIN creative_social_health h USING(workspace_id,deployment_id)
 WHERE d.platform=p.platform AND r.deployment_id=${cfg.deploymentId}
 AND r.approved_at<=now() AND (r.brand_only OR r.rag) ${excludeFailures}
 ORDER BY h.worker_checked_at NULLS FIRST,r.workspace_id LIMIT ${limit} FOR SHARE OF r,d
 ) AS batch`);
  for (const { workspaceId, platform } of workspaces) {
    if (failed.has(workspaceId)) continue;
    let runtime: Runtime;
    try {
      runtime = boot(platform);
      if (
        !runtime.model.available(platform, "brand_only") ||
        typeof runtime.runner.runStep !== "function" ||
        typeof runtime.settlement.finish !== "function"
      )
        throw new SocialPostError("FOUNDATION_UNAVAILABLE", 503);
    } catch {
      failed.add(workspaceId);
      continue;
    }
    await tx.execute(sql`
 INSERT INTO creative_social_health(workspace_id,deployment_id,model_manifest_version,stage_plan_version,
 settlement_policy_version,worker_checked_at,settlement_checked_at,expires_at)
 VALUES (${workspaceId},${cfg.deploymentId},${runtime.model.manifest.version},${cfg.stagePlanVersion},
 ${cfg.settlementPolicyVersion},now(),now(),now()+${cfg.freshness}::integer*interval '1 second')
 ON CONFLICT(workspace_id,deployment_id) DO UPDATE SET model_manifest_version=excluded.model_manifest_version,
 stage_plan_version=excluded.stage_plan_version,settlement_policy_version=excluded.settlement_policy_version,
 worker_checked_at=excluded.worker_checked_at,settlement_checked_at=excluded.settlement_checked_at,
 expires_at=excluded.expires_at`);
  }
}

export function createSocialWorker(
  db: Pick<AppDb, "transaction">,
  start: Boot,
  cursors: SettlementCursors = new Map(),
) {
  return async function run(service: ServiceCapability, limit = 10) {
    assertServiceCapability(service, "creative.jobs.run");
    if (!Number.isInteger(limit) || limit < 1 || limit > 20)
      throw new SocialPostError("INVALID_LIMIT", 400);
    const configured = Boolean(process.env.SOCIAL_DEPLOYMENT_ID);
    await db.transaction(async (tx) => {
      // The shared Creative runner also runs during upgrades from before 0060.
      // A stopped deployment still needs cleanup once the table exists.
      if (!configured) {
        const [storage] = await tx.execute<{ installed: boolean }>(
          sql`SELECT to_regclass('creative_social_text_operations') IS NOT NULL AS installed`,
        );
        if (!storage.installed) return;
      }
      await purgeSocialPartials(tx, service, limit);
    });
    if (!configured) return { claimed: 0, completed: 0 };
    const deadline = performance.now() + 15000;
    // Discovery can return spare candidates for each supported platform.
    // A failed configuration must not occupy the only slot across every batch.
    // The claim and settlement budgets remain shared across both platforms.
    const runtimes = new Map<Platform, Runtime>();
    function boot(platform: Platform) {
      assertServiceCapability(service, "creative.jobs.run");
      const runtime = runtimes.get(platform) ?? start(service, platform);
      runtimes.set(platform, runtime);
      return runtime;
    }
    const failed = new Set<string>();
    async function settle() {
      const cfg = deployment();
      const receipts = await db.transaction((tx) =>
        outstanding(tx, limit, cursors),
      );
      let settled = 0;
      for (const {
        platform,
        modelVersion,
        planVersion,
        settlementVersion,
        ...locator
      } of receipts) {
        if (settled >= limit) break;
        try {
          // Historical settlement needs signed evidence, not a live model.
          // Do not fall back after a verifier has rejected a receipt.
          let runtime: Runtime | undefined;
          try {
            runtime = boot(platform);
          } catch {
            assertServiceCapability(service, "creative.jobs.run");
          }
          const settlement =
            runtime?.model.manifest.version === modelVersion &&
            cfg.stagePlanVersion === planVersion &&
            cfg.settlementPolicyVersion === settlementVersion
              ? runtime.settlement
              : createSocialSettlement(
                  historicalSocialReceipts(
                    platform,
                    modelVersion,
                    planVersion,
                    settlementVersion,
                  ),
                );
          await db.transaction((tx) => settlement.finish(tx, service, locator));
          settled++;
        } catch {
          cursors.set(platform, locator.evidenceId);
          failed.add(locator.workspaceId);
        }
      }
    }
    const due = await db.transaction((tx) => discover(tx, limit));
    await settle();
    await db.transaction((tx) => heartbeat(tx, boot, limit, failed));
    let claimed = 0,
      completed = 0;
    for (const job of due) {
      if (claimed >= limit || performance.now() >= deadline) break;
      const { workspaceId, actorId, operationId, platform } = job;
      const id = { workspaceId, actorId, operationId };
      if (failed.has(workspaceId) && !job.expired) continue;
      try {
        const { runner } = boot(platform);
        const next =
          job.phase === "reconciliation_pending" && !job.expired
            ? await runner.reconcile(id)
            : await runner.runStep(id);
        if (next.version !== job.version) {
          claimed++;
          if (
            ["completed", "cancelled", "failed", "expired"].includes(next.phase)
          )
            completed++;
        }
      } catch (error) {
        // Leave a revoked initiator's job for expiry without suppressing
        // other actors. Service and policy outages still invalidate health.
        if (
          error instanceof SocialPostError &&
          error.code === "DISPATCH_DENIED"
        )
          continue;
        failed.add(workspaceId);
      }
    }
    if (claimed) await settle();
    if (failed.size) {
      for (const workspace of failed) {
        await db.transaction((tx) =>
          tx.execute(
            sql`DELETE FROM creative_social_health WHERE workspace_id=${workspace} AND deployment_id=${deployment().deploymentId}`,
          ),
        );
      }
    }
    return { claimed, completed };
  };
}

// At most one opaque position per platform, shared across warm requests.
const settlementCursors: SettlementCursors = new Map();

export function runSocialBatch(service: ServiceCapability, limit = 10) {
  assertServiceCapability(service, "creative.jobs.run");
  return createSocialWorker(
    getDb(),
    socialWorkerRuntime,
    settlementCursors,
  )(service, limit);
}
