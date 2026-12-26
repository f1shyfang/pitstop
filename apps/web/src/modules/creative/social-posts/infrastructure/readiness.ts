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
  freshness: z.coerce.number().int().positive().safe(),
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
  await tx.execute(sql`SELECT b.brief_id,c.signature,w.work,o.input_hash,
 a.attempt_id,d.evidence_id,v.revision_id,s.version
 FROM creative_social_briefs b, creative_social_contexts c, creative_social_operation_work w,
 creative_social_operation_bindings o,creative_social_attempt_receipts a,
 creative_social_delivery_receipts d,creative_social_revisions v,creative_social_selections s LIMIT 0`);
}
