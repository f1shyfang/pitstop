import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
} from "@/lib/jobs/service";
import {
  canonicalJson,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/domain/pilot-policy";
import type { PublishingOwnerContext } from "@/modules/publishing/application/ports";
import {
  instagramReviewedUseConfiguration,
  instagramReviewedUseHashInTransaction,
} from "@/modules/publishing/infrastructure/instagram-publication-configuration";
import { publicationCardinalityAnomaly } from "@/modules/publishing/infrastructure/publication-cardinality";

import { instagramFetchConfiguration } from "./instagram-provider-fetch-configuration";
import {
  type InstagramProviderFetchAuthority,
  readInstagramProviderFetchAuthority,
} from "./instagram-provider-fetch-token";

function denied(): never {
  throw new IdentityError(
    "UNAUTHENTICATED",
    "The original Instagram media fetch is unavailable.",
  );
}
export function assertInstagramFetchUseStillCurrent(expectedCanonical: string) {
  const current = instagramReviewedUseConfiguration();
  if (!current || canonicalJson(current) !== expectedCanonical) denied();
}
export async function authorizeOriginalInstagramInitFetchInTransaction(
  tx: AppTx,
  cap: ServiceCapability,
  handle: InstagramProviderFetchAuthority,
) {
  assertServiceCapability(cap, "publishing.jobs.run");
  const { claims: c, tokenDigest } =
      readInstagramProviderFetchAuthority(handle),
    config = instagramFetchConfiguration();
  if (
    !config ||
    config.origin !== c.origin ||
    config.policyRevision !== c.fetchPolicyRevision
  )
    denied();
  await tx.execute(
    sql`SELECT id FROM identity_workspaces WHERE id=${c.workspaceId}::uuid FOR UPDATE`,
  );
  if (await publicationCardinalityAnomaly(tx, c.workspaceId)) denied();
  const use = await instagramReviewedUseHashInTransaction(tx);
  if (!use) denied();
  const reviewedUseCanonical = canonicalJson(use.manifest);
  const [row] =
    await tx.execute(sql`SELECT o.initiator_user_id,s.provenance_source_id,s.provenance_approval_digest,s.source_revision,t.object_key,t.object_version,t.snapshot_digest,t.derived_approval_id FROM publishing_pilot_post_operations o
 JOIN publishing_pilot_post_phases p ON p.workspace_id=o.workspace_id AND p.operation_id=o.id AND p.id=${c.phaseId}::uuid
 JOIN publishing_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id
 JOIN publishing_instagram_review_receipts ir ON ir.workspace_id=o.workspace_id AND ir.id=o.instagram_review_id
 JOIN billing_pilot_grants g ON g.workspace_id=o.workspace_id AND g.id=o.grant_id
 JOIN billing_pilot_reservations r ON r.workspace_id=o.workspace_id AND r.id=o.reservation_id
 JOIN publishing_accounts a ON a.workspace_id=o.workspace_id AND a.id=o.account_id
 JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=a.credential_id
 JOIN publishing_placement_snapshots s ON s.workspace_id=o.workspace_id AND s.placement_id=o.placement_id AND s.revision=o.placement_revision
 JOIN publishing_placements pl ON pl.workspace_id=s.workspace_id AND pl.id=s.placement_id
 JOIN publishing_reviews pr ON pr.workspace_id=s.workspace_id AND pr.placement_id=s.placement_id AND pr.revision=s.revision
 JOIN creative_instagram_copy_retentions t ON t.workspace_id=s.workspace_id AND t.placement_id=s.placement_id AND t.placement_revision=s.revision AND t.media_id=s.media_id
 WHERE o.workspace_id=${c.workspaceId}::uuid AND o.id=${c.operationId}::uuid AND o.protocol='pilot_publishing_post_v3' AND o.provider='instagram' AND o.observer_user_id IS NULL
 AND o.job_id=${c.jobId}::uuid AND o.placement_id=${c.placementId}::uuid AND o.placement_revision=${c.placementRevision} AND o.snapshot_digest=${c.snapshotDigest}
 AND o.account_id=${c.accountId}::uuid AND o.account_revision::text=${c.accountRevision} AND o.provider_subject=${c.professionalSubject} AND o.credential_id=${c.credentialId}::uuid AND o.policy_hash=${c.policyHash}
 AND p.protocol=o.protocol AND p.kind='initialize' AND p.job_fence::text=${c.jobFence} AND p.operation_version<=o.version
 AND p.fetch_token_hash=${tokenDigest} AND p.fetch_expires_at>clock_timestamp() AND p.fetch_expires_at<=p.created_at+interval '24 hours' AND floor(extract(epoch FROM p.fetch_expires_at)*1000)::bigint=${c.expiresAtMs}
 AND (o.final_outcome_id IS NULL OR o.state='published') AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_outcomes x WHERE x.workspace_id=p.workspace_id AND x.operation_id=o.id AND x.phase_id=p.id AND x.kind='nonsubmitted')
 AND g.state='active' AND g.revoked_at IS NULL AND g.policy_hash=o.policy_hash AND g.policy_hash=${PILOT_POLICY_HASH} AND g.policy_version=${PILOT_POLICY_VERSION} AND r.grant_id=g.id AND r.producer='publishing' AND r.job_or_resource_id=o.job_id::text AND r.intent_hash=o.intent_hash AND r.state IN('held','captured')
 AND a.provider='instagram' AND a.status='connected' AND a.revision=o.account_revision AND a.provider_subject=o.provider_subject AND a.credential_id=o.credential_id
 AND a.granted_scopes @> ARRAY['instagram_basic','instagram_content_publish','pages_show_list','pages_read_engagement']::text[]
 AND v.purpose='publishing' AND v.provider='instagram' AND v.subject_ref=o.account_id::text AND v.revoked_at IS NULL AND v.expires_at>clock_timestamp() AND v.revision=p.observed_credential_revision AND encode(digest(v.sealed_payload,'sha256'),'hex')=p.observed_credential_fingerprint
 AND ir.protocol='instagram_reels_review_v1' AND ir.actor_user_id=o.initiator_user_id AND ir.account_id=o.account_id AND ir.account_revision=o.account_revision AND ir.credential_id=o.credential_id AND ir.professional_subject=o.provider_subject AND ir.user_expires_at>clock_timestamp()
 AND ir.app_id=${use.manifest.appId} AND ir.graph_version=${use.manifest.graphVersion} AND ir.use_manifest_hash=${use.hash} AND ir.contract_revision=${use.manifest.graphContractSha256}
 AND s.mode='instagram_reels' AND s.media_id=${c.mediaId}::uuid AND s.creative_version_id=${c.creativeVersionId}::uuid AND s.asset_version=${c.assetVersion} AND s.media_sha256=${c.checksumSha256} AND s.media_bytes=${c.byteSize} AND s.media_content_type='video/mp4' AND s.execution_approval_id=${c.executionApprovalId}::uuid
 AND encode(digest(s.immutable_object_version,'sha256'),'hex')=${c.objectVersionDigest} AND s.snapshot_digest=o.snapshot_digest
 AND t.released_at IS NULL AND t.media_version::text=${c.assetVersion} AND t.snapshot_digest=o.snapshot_digest AND t.derived_approval_id=s.execution_approval_id AND t.technical_receipt_id=${c.technicalReceiptId}::uuid AND t.technical_digest=${c.technicalDigest} AND t.object_version=s.immutable_object_version AND t.checksum_sha256=s.media_sha256 AND t.byte_size=s.media_bytes
 AND pl.current_revision=s.revision AND pl.approved_digest=s.snapshot_digest AND pr.approved_digest=s.snapshot_digest AND pl.state IN('scheduled','dispatching','processing','outcome_unknown','published') AND NOT pl.automation_requested
 FOR SHARE OF o,p,j,ir,g,r,a,v,s,pl,pr,t`);
  if (!row) denied();
  const provenanceDigest = createHash("sha256")
    .update(
      canonicalJson({
        sourceId: row.provenance_source_id,
        sourceRevision: Number(row.source_revision),
        approvalId: c.executionApprovalId,
        approvalDigest: row.provenance_approval_digest,
      }),
    )
    .digest("hex");
  if (provenanceDigest !== c.provenanceDigest) denied();
  const workspace = await requireServiceWorkspaceInTransaction(
    tx,
    cap,
    {
      workspaceId: c.workspaceId,
      initiatorUserId: String(row.initiator_user_id),
    },
    "member",
  );
  const context: Extract<PublishingOwnerContext, { kind: "service" }> = {
    kind: "service",
    capability: cap,
    workspace,
    persistedJob: { jobId: c.jobId, fence: Number(c.jobFence) },
  };
  readInstagramProviderFetchAuthority(handle);
  assertInstagramFetchUseStillCurrent(reviewedUseCanonical);
  return {
    reviewedUseCanonical,
    claims: c,
    context,
    objectKey: String(row.object_key),
    objectVersion: String(row.object_version),
  };
}
