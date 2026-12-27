import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type {
  SocialHealth,
  SocialMode,
  SocialModeHealth,
} from "../application/ports";
import type { SourcePolicy } from "../application/source-authorization";
import {
  type Platform,
  platformSchema,
  SocialPostError,
} from "../domain/contracts";
import { socialModelIdentity } from "../domain/model-identity";
import { socialHealthScope } from "./schema";

const version = z.string().regex(/^[\w./:-]{1,200}$/);
const approval = z.object({
  deploymentId: version,
  settlementPolicyVersion: version,
  policyVersion: version,
  freshness: z.coerce.number().int().positive().max(2_147_483_647),
});
export function deployment() {
  const config = approval.safeParse({
    deploymentId: process.env.SOCIAL_DEPLOYMENT_ID,
    settlementPolicyVersion: process.env.SOCIAL_SETTLEMENT_POLICY_VERSION,
    policyVersion: process.env.SOCIAL_POLICY_VERSION,
    freshness: process.env.SOCIAL_HEALTH_MAX_AGE_SECONDS,
  });
  if (!config.success) throw new SocialPostError("FOUNDATION_UNAVAILABLE", 503);
  return { ...config.data, stagePlanVersion: "social-text-v1" };
}

type Policy = Pick<SourcePolicy, "manifest" | "pins">;
type Check = Pick<
  ReturnType<typeof deployment>,
  "deploymentId" | "stagePlanVersion" | "settlementPolicyVersion"
> & {
  workspaceId: string;
  platform: Platform;
  mode: SocialMode;
  component: "worker" | "settlement";
  // Capture when the independent check starts, not when its report arrives.
  checkedAt: number;
} & ({ healthy: true; policy: Policy } | { healthy: false });

// 0061 has no nullable timestamps. A component that hasn't passed uses the
// Unix epoch, which the reader always rejects. Keep a per-mode clock as well:
// a worker losing its embedding configuration must be able to invalidate RAG
// even when it can no longer construct the old model key. The clock can only
// veto evidence, never stand in for an exact model proof.
export function socialHealthClock(
  deploymentId: string,
  platform: Platform,
  mode: SocialMode,
) {
  return JSON.stringify([
    "latest",
    deploymentId,
    platformSchema.parse(platform),
    z.enum(["brand_only", "rag"]).parse(mode),
  ]);
}

function modeIdentity(policy: Policy, mode: SocialMode) {
  try {
    return socialModelIdentity(policy.manifest, mode, policy.pins);
  } catch (error) {
    if (
      error instanceof SocialPostError &&
      error.code === "MODEL_POLICY_UNAVAILABLE"
    )
      return null;
    throw error;
  }
}

// Record one check in the caller's transaction. Return false for rejected
// observations, including a claimed success with incomplete model pins. Such
// a claim is recorded as a failure so a worker losing its index fails closed.
export async function recordSocialHealth(
  tx: AppTx,
  service: ServiceCapability,
  report: Check,
): Promise<boolean> {
  assertServiceCapability(service, "creative.jobs.run");
  const cfg = deployment();
  const { workspaceId, platform, mode, component, checkedAt, healthy } = report;
  if (
    report.deploymentId !== cfg.deploymentId ||
    report.stagePlanVersion !== cfg.stagePlanVersion ||
    report.settlementPolicyVersion !== cfg.settlementPolicyVersion ||
    !Number.isSafeInteger(checkedAt) ||
    checkedAt <= 0 ||
    (component !== "worker" && component !== "settlement") ||
    typeof healthy !== "boolean"
  )
    return false;
  const key = socialHealthClock(cfg.deploymentId, platform, mode);
  const identity = report.healthy ? modeIdentity(report.policy, mode) : null;
  const isWorker = component === "worker";
  const approved = mode === "rag" ? sql`r.rag` : sql`r.brand_only`;
  const at = sql`to_timestamp(${checkedAt}::double precision / 1000)`;
  const interval = sql`${cfg.freshness}::integer * interval '1 second'`;
  const stamp = isWorker ? sql`worker_checked_at` : sql`settlement_checked_at`;
  const other = isWorker ? sql`settlement_checked_at` : sql`worker_checked_at`;
  const label = isWorker
    ? sql`stage_plan_version`
    : sql`settlement_policy_version`;
  // The independent clock updates serialize concurrent workers. At equal
  // observation times failure wins, including a delayed failure report.
  const outcome = identity
    ? isWorker
      ? cfg.stagePlanVersion
      : cfg.settlementPolicyVersion
    : "!";
  const written = await tx.execute(sql`
    INSERT INTO creative_social_health AS c
      (workspace_id,deployment_id,model_manifest_version,stage_plan_version,settlement_policy_version,
       worker_checked_at,settlement_checked_at,expires_at)
    SELECT r.workspace_id,${key},'latest',${isWorker ? outcome : "!"},${isWorker ? "!" : outcome},
      ${isWorker ? at : sql`'epoch'::timestamptz`},${isWorker ? sql`'epoch'::timestamptz` : at},${at}+${interval}
    FROM creative_social_rollouts r
    WHERE r.workspace_id=${workspaceId} AND r.deployment_id=${cfg.deploymentId}
      AND r.approved_at<=clock_timestamp() AND ${approved}
      AND ${at}<=clock_timestamp() AND ${at}>clock_timestamp()-${interval}
    FOR SHARE OF r
    ON CONFLICT(workspace_id,deployment_id) DO UPDATE SET
      ${stamp}=excluded.${stamp}, ${label}=excluded.${label},
      expires_at=greatest(c.${other},excluded.${stamp})+${interval}
    WHERE excluded.${stamp}>c.${stamp} OR (excluded.${stamp}=c.${stamp} AND ${!identity})
    RETURNING 1`);
  if (!written.length) return false;
  if (!report.healthy) return true;
  if (!identity) return false;
  const { manifest } = report.policy;
  const scope = socialHealthScope({
    deploymentId: cfg.deploymentId,
    platform,
    identity,
  });
  // A rotated plan or policy needs two new checks. The untouched component
  // retains its actual time only under the exact same unexpired contract.
  const keep = sql`h.model_manifest_version=excluded.model_manifest_version AND
      h.stage_plan_version=excluded.stage_plan_version AND
      h.settlement_policy_version=excluded.settlement_policy_version AND h.expires_at>clock_timestamp()`;
  await tx.execute(sql`
    INSERT INTO creative_social_health AS h
      (workspace_id,deployment_id,model_manifest_version,stage_plan_version,settlement_policy_version,
       worker_checked_at,settlement_checked_at,expires_at)
    VALUES(${workspaceId},${scope},${manifest.version},${cfg.stagePlanVersion},${cfg.settlementPolicyVersion},
      ${isWorker ? at : sql`'epoch'::timestamptz`},${isWorker ? sql`'epoch'::timestamptz` : at},${at}+${interval})
    ON CONFLICT(workspace_id,deployment_id) DO UPDATE SET
      model_manifest_version=excluded.model_manifest_version,
      stage_plan_version=excluded.stage_plan_version,
      settlement_policy_version=excluded.settlement_policy_version,
      ${stamp}=excluded.${stamp}, ${other}=CASE WHEN ${keep} THEN h.${other} ELSE 'epoch' END,
      expires_at=greatest(h.${other},excluded.${stamp})+${interval}`);
  return true;
}

export async function socialModeHealth(
  tx: AppTx,
  workspaceId: string,
  platform: Platform,
  mode: SocialMode,
  policy: Policy,
  now = Date.now(),
): Promise<SocialModeHealth | null> {
  const cfg = deployment();
  const identity = modeIdentity(policy, mode);
  if (!identity) return null;
  const key = socialHealthScope({
    deploymentId: cfg.deploymentId,
    platform,
    identity,
  });
  const clock = socialHealthClock(cfg.deploymentId, platform, mode);
  const health = await readHealth(
    tx,
    workspaceId,
    policy.manifest.version,
    now,
    cfg,
    { key, clock, mode },
  );
  if (!health?.enabledModes.includes(mode)) return null;
  const { enabledModes: _modes, ...proof } = health;
  return { ...proof, platform, identity };
}

// Compatibility for the unscoped v1 runtime only. Never use this path as
// a fallback for a missing v2 proof.
export async function socialHealth(
  tx: AppTx,
  workspaceId: string,
  modelManifestVersion: string,
  now = Date.now(),
): Promise<SocialHealth | null> {
  if (!Number.isSafeInteger(now) || now <= 0) return null;
  const cfg = deployment();
  return readHealth(tx, workspaceId, modelManifestVersion, now, cfg);
}

async function readHealth(
  tx: AppTx,
  workspaceId: string,
  modelManifestVersion: string,
  now: number,
  cfg: ReturnType<typeof deployment>,
  scope?: { key: string; clock: string; mode: SocialMode },
): Promise<SocialHealth | null> {
  if (!Number.isSafeInteger(now) || now <= 0) return null;
  const [row] = await tx.execute<{
    workspace: string;
    deployment: string;
    model: string;
    plan: string;
    settlement: string;
    worker: string;
    consumer: string;
    expires: string;
    approved: string;
    text: boolean;
    rag: boolean;
  }>(sql`
 SELECT h.workspace_id AS workspace,r.deployment_id AS deployment,h.model_manifest_version AS model,
 h.stage_plan_version AS plan,h.settlement_policy_version AS settlement,
 extract(epoch from h.worker_checked_at)*1000 AS worker,
 extract(epoch from h.settlement_checked_at)*1000 AS consumer,
 extract(epoch from h.expires_at)*1000 AS expires,
 extract(epoch from r.approved_at)*1000 AS approved,r.brand_only AS text,r.rag
 FROM creative_social_rollouts r
 ${
   scope
     ? sql`JOIN creative_social_health c ON c.workspace_id=r.workspace_id
   AND c.deployment_id=${scope.clock} AND c.model_manifest_version='latest'`
     : sql``
 }
 JOIN creative_social_health h ON h.workspace_id=r.workspace_id
 ${
   scope
     ? sql`AND c.stage_plan_version=h.stage_plan_version AND c.settlement_policy_version=h.settlement_policy_version
   AND c.worker_checked_at=h.worker_checked_at AND c.settlement_checked_at=h.settlement_checked_at
   AND c.expires_at>to_timestamp(${now}::double precision / 1000)
   -- A signed re-enable invalidates only that mode. approved_at also
   -- changes for sibling stops, which must leave healthy text online.
   AND NOT EXISTS (
     SELECT 1 FROM identity_audit_events a
     WHERE a.workspace_id=r.workspace_id
       AND a.created_at>=least(h.worker_checked_at,h.settlement_checked_at)
       AND a.action='creative.social_rollout.changed'
       AND a.metadata->>'deployment'=r.deployment_id
       AND a.metadata->>'mode'=${scope.mode} AND a.metadata->>'action'='enable'
   )`
     : sql``
 }
 WHERE h.workspace_id=${workspaceId} AND r.deployment_id=${cfg.deploymentId}
 AND h.deployment_id=${scope?.key ?? cfg.deploymentId}
 FOR SHARE OF r,${scope ? sql`c,` : sql``}h`);
  if (
    !row ||
    row.workspace !== workspaceId ||
    row.deployment !== cfg.deploymentId ||
    row.model !== modelManifestVersion ||
    row.plan !== cfg.stagePlanVersion ||
    row.settlement !== cfg.settlementPolicyVersion
  )
    return null;
  const workerCheckedAt = Number(row.worker),
    settlementCheckedAt = Number(row.consumer),
    expiresAt = Number(row.expires);
  if (
    ![
      workerCheckedAt,
      settlementCheckedAt,
      expiresAt,
      Number(row.approved),
    ].every((n) => Number.isFinite(n) && n > 0) ||
    Number(row.approved) > now ||
    expiresAt <= now ||
    [workerCheckedAt, settlementCheckedAt].some(
      (n) => n > now || now - n >= cfg.freshness * 1000,
    )
  )
    return null;
  const enabledModes: SocialMode[] = [];
  if (row.text === true) enabledModes.push("brand_only");
  if (row.rag === true) enabledModes.push("rag");
  return {
    workspaceId,
    deploymentId: cfg.deploymentId,
    stagePlanVersion: cfg.stagePlanVersion,
    settlementPolicyVersion: cfg.settlementPolicyVersion,
    modelManifestVersion,
    workerCheckedAt,
    settlementCheckedAt,
    expiresAt: Math.min(
      expiresAt,
      Math.min(workerCheckedAt, settlementCheckedAt) + cfg.freshness * 1000,
    ),
    enabledModes,
  };
}

// Parse the actual column references even in an empty workspace. Missing
// migrations and missing read privileges must fail on the first request.
export async function checkSocialStorage(tx: AppTx) {
  await tx.execute(sql`
 SELECT brief_id FROM creative_social_briefs
 UNION ALL SELECT head_version::text FROM creative_social_brief_versions
 UNION ALL SELECT signature FROM creative_social_contexts
 UNION ALL SELECT work::text FROM creative_social_operation_work
 UNION ALL SELECT input_hash FROM creative_social_operation_bindings
 UNION ALL SELECT attempt_id::text FROM creative_social_attempt_receipts
 UNION ALL SELECT evidence_id::text FROM creative_social_delivery_receipts
 UNION ALL SELECT attempt_id::text FROM creative_social_delivery_attempts
 UNION ALL SELECT revision_id FROM creative_social_revisions
 UNION ALL SELECT version::text FROM creative_social_selections
 UNION ALL SELECT set_id FROM creative_social_draft_sets
 UNION ALL SELECT validation_id FROM creative_social_validations
 UNION ALL SELECT acceptance_id FROM creative_social_acceptances
 UNION ALL SELECT input_hash FROM creative_social_replay_tombstones
 UNION ALL SELECT lease_until::text FROM creative_social_text_operations
 UNION ALL SELECT purge_at::text FROM creative_social_cleanup
 LIMIT 0`);
}
