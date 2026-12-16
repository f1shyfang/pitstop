import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { AppDb } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
} from "@/lib/jobs/service";
import {
  loadPostSnapshot,
  type PostOperation,
} from "@/modules/publishing/infrastructure/pilot-publication-repository";
import { publicationCardinalityAnomaly } from "@/modules/publishing/infrastructure/publication-cardinality";
import { approvedTikTokContext } from "@/modules/publishing/infrastructure/tiktok-publication-context";
import type { PrivateObjectStoragePort } from "../application/media-service";
import { createDistributionMediaPort } from "./distribution-media";
import type { MediaReadBudget } from "./media/read-budget";
import { providerFetchConfiguration } from "./provider-fetch-configuration";
import {
  type ProviderFetchAuthority,
  readProviderFetchAuthority,
} from "./provider-fetch-token";
import { distributionDisclosurePolicy } from "./publishing-media";

function denied(): never {
  throw new IdentityError(
    "UNAUTHENTICATED",
    "Provider media authorization is unavailable.",
  );
}
function remaining(budget: MediaReadBudget) {
  const n = budget.deadlineAtMs - Date.now();
  if (
    !Number.isSafeInteger(budget.deadlineAtMs) ||
    budget.signal?.aborted ||
    n <= 0
  )
    throw new Error("provider_fetch_budget_exhausted");
  return Math.floor(n);
}
/** This is a distinct original-init fetch authority. It does not widen the
 * existing live-job openMediaRange facade to accept an old job fence. */
export function createProviderFetchMediaReader(
  db: AppDb,
  storage: Pick<PrivateObjectStoragePort, "readRangeImmutable">,
) {
  const creative = createDistributionMediaPort({
    storage,
    resolveEvidence: async (_tx, data) => ({
      sourceRevision: data.sourceRevision,
      mandatoryDisclosures: distributionDisclosurePolicy.mandatory,
      disclosurePolicyRevision: distributionDisclosurePolicy.revision,
    }),
  });
  async function authorize(
    cap: ServiceCapability,
    handle: ProviderFetchAuthority,
    budget: MediaReadBudget,
  ) {
    assertServiceCapability(cap, "publishing.jobs.run");
    const { claims, tokenDigest } = readProviderFetchAuthority(handle);
    const configuration = providerFetchConfiguration();
    if (
      !configuration ||
      configuration.origin !== claims.origin ||
      configuration.urlPropertyRevision !== claims.urlPropertyRevision
    )
      return denied();
    remaining(budget);
    return db.transaction(async (tx) => {
      const ms = remaining(budget);
      await tx.execute(
        sql`SELECT set_config('statement_timeout',${String(ms)},true),set_config('lock_timeout',${String(Math.min(ms, 1000))},true)`,
      );
      await tx.execute(
        sql`SELECT id FROM identity_workspaces WHERE id=${claims.workspaceId}::uuid FOR UPDATE`,
      );
      remaining(budget);
      if (await publicationCardinalityAnomaly(tx, claims.workspaceId))
        return denied();
      const [row] = await tx.execute(
        sql`SELECT o.*,o.account_revision::text,o.version::text,p.job_fence::text FROM publishing_pilot_post_operations o JOIN publishing_pilot_post_phases p ON p.workspace_id=o.workspace_id AND p.operation_id=o.id AND p.id=${claims.phaseId}::uuid JOIN publishing_jobs j ON j.workspace_id=o.workspace_id AND j.id=o.job_id JOIN billing_pilot_grants g ON g.workspace_id=o.workspace_id AND g.id=o.grant_id JOIN billing_pilot_reservations r ON r.workspace_id=o.workspace_id AND r.id=o.reservation_id JOIN publishing_accounts a ON a.workspace_id=o.workspace_id AND a.id=o.account_id JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=a.credential_id WHERE o.workspace_id=${claims.workspaceId}::uuid AND o.id=${claims.operationId}::uuid AND o.protocol='pilot_publishing_post_v2' AND o.provider='tiktok' AND o.observer_user_id IS NULL AND o.job_id=${claims.jobId}::uuid AND o.placement_id=${claims.placementId}::uuid AND o.placement_revision=${claims.placementRevision} AND p.kind='initialize' AND p.protocol=o.protocol AND p.job_fence=${claims.jobFence}::bigint AND p.fetch_token_hash=${tokenDigest} AND p.fetch_expires_at>clock_timestamp() AND (extract(epoch FROM p.fetch_expires_at)*1000)::bigint=${claims.expiresAtMs}::bigint AND p.operation_version<=o.version AND (o.final_outcome_id IS NULL OR o.state='published') AND g.state='active' AND g.policy_hash=o.policy_hash AND r.state IN ('held','captured') AND a.provider='tiktok' AND a.status='connected' AND a.revision=o.account_revision AND a.provider_subject=o.provider_subject AND a.credential_id=o.credential_id AND a.granted_scopes @> ARRAY['video.publish']::text[] AND v.purpose='publishing' AND v.provider='tiktok' AND v.subject_ref=o.account_id::text AND v.revoked_at IS NULL AND v.expires_at>clock_timestamp() AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_outcomes x WHERE x.workspace_id=p.workspace_id AND x.operation_id=o.id AND x.phase_id=p.id AND x.kind='nonsubmitted') FOR SHARE OF o,p,j,g,r,a,v`,
      );
      if (!row) return denied();
      const operation = row as PostOperation,
        context = await requireServiceWorkspaceInTransaction(
          tx,
          cap,
          {
            workspaceId: claims.workspaceId,
            initiatorUserId: operation.initiator_user_id,
          },
          "member",
        );
      remaining(budget);
      const snapshot = await loadPostSnapshot(tx, operation);
      if (
        approvedTikTokContext(snapshot).urlPropertyRevision !==
        claims.urlPropertyRevision
      )
        return denied();
      if (
        snapshot.mode !== claims.provider ||
        snapshot.mediaId !== claims.mediaId ||
        snapshot.assetVersion !== claims.assetVersion ||
        snapshot.mediaSha256 !== claims.checksumSha256 ||
        snapshot.mediaBytes !== claims.byteSize ||
        !snapshot.immutableObjectVersion ||
        createHash("sha256")
          .update(snapshot.immutableObjectVersion)
          .digest("hex") !== claims.objectVersionDigest
      )
        return denied();
      const ready = await creative.loadReadyVersion(
        tx,
        {
          kind: "service",
          capability: cap,
          workspace: context,
          persistedJob: { jobId: claims.jobId, fence: Number(claims.jobFence) },
        },
        {
          creativeVersionId: snapshot.creativeVersionId,
          assetId: claims.mediaId,
          assetVersion: claims.assetVersion,
          requiredUsage: "publishing_video",
        },
      );
      if (
        ready.sha256 !== claims.checksumSha256 ||
        ready.byteLength !== claims.byteSize ||
        ready.immutableObjectVersion !== snapshot.immutableObjectVersion ||
        ready.executionApprovalId !== snapshot.executionApprovalId ||
        ready.sourceRevision !== snapshot.sourceRevision ||
        ready.disclosurePolicyRevision !== snapshot.disclosurePolicyRevision ||
        ready.provenance.approvalDigest !== snapshot.provenanceApprovalDigest ||
        ready.mandatoryDisclosures.some(
          (value) => !snapshot.disclosures.includes(value),
        )
      )
        return denied();
      const [retention] = await tx.execute(
        sql`SELECT t.object_key,t.object_version FROM creative_distribution_retentions t JOIN publishing_placements p ON p.workspace_id=t.workspace_id AND p.id=t.placement_id JOIN publishing_reviews r ON r.workspace_id=t.workspace_id AND r.placement_id=t.placement_id AND r.revision=t.placement_revision WHERE t.workspace_id=${claims.workspaceId}::uuid AND t.placement_id=${claims.placementId}::uuid AND t.placement_revision=${claims.placementRevision} AND t.media_id=${claims.mediaId}::uuid AND t.media_version::text=${claims.assetVersion} AND t.released_at IS NULL AND t.checksum_sha256=${claims.checksumSha256} AND t.byte_size=${claims.byteSize} AND t.content_type='video/mp4' AND t.object_version=${snapshot.immutableObjectVersion} AND t.execution_approval_id=${snapshot.executionApprovalId}::uuid AND p.current_revision=t.placement_revision AND p.approved_digest=${operation.snapshot_digest} AND p.state IN ('scheduled','dispatching','processing','outcome_unknown','published') AND NOT p.automation_requested AND r.approved_digest=p.approved_digest FOR SHARE OF t,p,r`,
      );
      if (!retention) return denied();
      remaining(budget);
      readProviderFetchAuthority(handle);
      return {
        workspaceId: claims.workspaceId,
        objectKey: String(retention.object_key),
        objectVersion: String(retention.object_version),
        checksumSha256: claims.checksumSha256,
        byteSize: claims.byteSize,
      };
    });
  }
  return Object.freeze({
    authorize,
    async read(
      cap: ServiceCapability,
      handle: ProviderFetchAuthority,
      start: number,
      endExclusive: number,
      budget: MediaReadBudget,
    ) {
      if (
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(endExclusive) ||
        start < 0 ||
        endExclusive <= start ||
        endExclusive - start > 8 * 1024 * 1024
      )
        return denied();
      const facts = await authorize(cap, handle, budget);
      if (endExclusive > facts.byteSize) return denied();
      remaining(budget);
      readProviderFetchAuthority(handle);
      const result = await storage.readRangeImmutable({
        workspaceId: facts.workspaceId,
        objectKey: facts.objectKey,
        objectVersion: facts.objectVersion,
        start,
        endExclusive,
        maxBytes: 8 * 1024 * 1024,
        expectedChecksumSha256: facts.checksumSha256,
        budget,
      });
      remaining(budget);
      readProviderFetchAuthority(handle);
      if (
        result.start !== start ||
        result.endInclusive !== endExclusive - 1 ||
        result.totalBytes !== facts.byteSize ||
        result.checksumSha256 !== facts.checksumSha256 ||
        result.objectVersion !== facts.objectVersion ||
        result.bytes.byteLength !== endExclusive - start
      )
        return denied();
      return result.bytes;
    },
  });
}
