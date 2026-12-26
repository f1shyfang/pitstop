import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import type { SocialHealth, SocialMode } from "../application/ports";
import { SocialPostError } from "../domain/contracts";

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

export async function socialHealth(
  tx: AppTx,
  workspaceId: string,
  modelManifestVersion: string,
  now = Date.now(),
): Promise<SocialHealth | null> {
  if (!Number.isSafeInteger(now) || now <= 0) return null;
  const cfg = deployment();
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
 SELECT h.workspace_id AS workspace,h.deployment_id AS deployment,h.model_manifest_version AS model,
 h.stage_plan_version AS plan,h.settlement_policy_version AS settlement,
 extract(epoch from h.worker_checked_at)*1000 AS worker,
 extract(epoch from h.settlement_checked_at)*1000 AS consumer,
 extract(epoch from h.expires_at)*1000 AS expires,
 extract(epoch from r.approved_at)*1000 AS approved,r.brand_only AS text,r.rag
 FROM creative_social_health h JOIN creative_social_rollouts r USING(workspace_id,deployment_id)
 WHERE h.workspace_id=${workspaceId} AND h.deployment_id=${cfg.deploymentId}
 FOR SHARE OF h,r`);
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
    expiresAt,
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
