import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import type { PrivateObjectStoragePort } from "@/modules/creative/application/media-service";
import {
  DistributionMediaUnavailableError,
  DistributionReadDeniedError,
} from "@/modules/creative/infrastructure/distribution-media";
import { createR2PrivateMediaStorageFromEnv } from "@/modules/creative/infrastructure/media/r2-private-storage";
import type {
  CreativePort,
  CreativeReadyMedia,
  PublishingOwnerContext,
} from "@/modules/publishing/application/ports";
import {
  createInstagramCopyBudget,
  withInstagramCopyTransaction,
} from "./instagram-copy-budget";
import { loadInstagramCopyParentInTransaction } from "./instagram-copy-parent";
import {
  assertInstagramFetchUseStillCurrent,
  authorizeOriginalInstagramInitFetchInTransaction,
} from "./instagram-provider-fetch-authorization";
import type { InstagramProviderFetchAuthority } from "./instagram-provider-fetch-token";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const fail = (): never => {
  throw new DistributionMediaUnavailableError();
};
export type InstagramDerivedMedia = CreativeReadyMedia &
  Readonly<{
    distributionProtocol: "creative_instagram_derived_v1";
    derivedApprovalId: string;
    technicalReceiptId: string;
    technicalDigest: string;
    approvedCaptionSha256: string;
  }>;
async function currentContext(tx: AppTx, context: PublishingOwnerContext) {
  const wid = String(context.workspace.workspaceId);
  if (!uuid.test(wid)) fail();
  if (context.kind === "user") {
    if (context.workspace.actor !== context.actor) fail();
    await requireWorkspaceInTransaction(tx, context.actor, wid, "member");
    return wid;
  }
  assertServiceCapability(context.capability, "publishing.jobs.run");
  if (
    context.workspace.service !== context.capability ||
    !uuid.test(context.persistedJob.jobId) ||
    !Number.isSafeInteger(context.persistedJob.fence) ||
    context.persistedJob.fence < 1
  )
    fail();
  await requireServiceWorkspaceInTransaction(
    tx,
    context.capability,
    { workspaceId: wid, initiatorUserId: context.workspace.initiatorUserId },
    "member",
  );
  const [job] = await tx.execute(
    sql`SELECT j.id FROM publishing_jobs j JOIN publishing_pilot_post_operations o ON o.workspace_id=j.workspace_id AND o.job_id=j.id WHERE j.workspace_id=${wid}::uuid AND j.id=${context.persistedJob.jobId}::uuid AND j.fence=${context.persistedJob.fence} AND j.initiator_user_id=${context.workspace.initiatorUserId}::uuid AND j.status='leased' AND j.lease_until>clock_timestamp() AND o.protocol='pilot_publishing_post_v3' AND o.provider='instagram' FOR SHARE OF j,o`,
  );
  if (!job) fail();
  return wid;
}
async function readReadyCopy(
  tx: AppTx,
  wid: string,
  context: PublishingOwnerContext,
  input: {
    creativeVersionId: string;
    assetId: string;
    assetVersion: string;
    approvalId: string;
  },
): Promise<InstagramDerivedMedia> {
  if (
    !uuid.test(input.creativeVersionId) ||
    !uuid.test(input.assetId) ||
    !uuid.test(input.approvalId) ||
    !/^\d{1,10}$/.test(input.assetVersion)
  )
    fail();
  const [row] = await tx.execute(
    sql`SELECT a.*,p.parent_provenance,p.source_media_id,p.source_media_version,p.parent_creative_version_id,m.object_key,m.storage_version,m.checksum_sha256,m.byte_size::text,m.duration_ms,t.object_version_digest,creative_instagram_copy_material(a.workspace_id,a.media_id,a.creative_version_id) AS current_material FROM creative_instagram_copy_approvals a JOIN identity_memberships am ON am.workspace_id=a.workspace_id AND am.user_id=a.actor_user_id JOIN creative_instagram_copy_preparations p ON p.workspace_id=a.workspace_id AND p.id=a.preparation_id JOIN creative_media m ON m.workspace_id=a.workspace_id AND m.id=a.media_id AND m.version=a.media_version JOIN creative_instagram_technical_receipts t ON t.workspace_id=a.workspace_id AND t.id=a.technical_receipt_id WHERE a.workspace_id=${wid}::uuid AND a.id=${input.approvalId}::uuid AND a.creative_version_id=${input.creativeVersionId}::uuid AND a.media_id=${input.assetId}::uuid AND a.media_version::text=${input.assetVersion} AND a.protocol='creative_instagram_derived_approval_v1' AND a.approval_digest=creative_instagram_derived_approval_digest(a) AND a.source_version=encode(digest(creative_instagram_copy_material(a.workspace_id,a.media_id,a.creative_version_id)::text,'sha256'),'hex') AND a.technical_digest=t.technical_digest AND a.parent_provenance_digest=p.parent_provenance_digest FOR SHARE OF a,p,m,t,am`,
  );
  if (!row?.current_material || !row.parent_provenance) fail();
  const actual = await loadInstagramCopyParentInTransaction(tx, context, {
    creativeVersionId: String(row.parent_creative_version_id),
    assetId: String(row.source_media_id),
    assetVersion: String(row.source_media_version),
  });
  if (canonicalJson(actual) !== canonicalJson(row.parent_provenance)) fail();
  const material = row.current_material as Record<string, unknown>,
    disclosures = row.mandatory_disclosures;
  if (
    !Array.isArray(disclosures) ||
    disclosures.some((s) => typeof s !== "string")
  )
    fail();
  return Object.freeze({
    workspaceId: wid,
    creativeVersionId: String(row.creative_version_id),
    mediaId: String(row.media_id),
    sha256: String(row.checksum_sha256),
    byteLength: Number(row.byte_size),
    contentType: "video/mp4",
    sourceRevision: Number(row.annotation_revision),
    mandatoryDisclosures: Object.freeze(disclosures as string[]),
    disclosurePolicyRevision: Number(row.disclosure_policy_revision),
    executionApprovalId: String(row.id),
    assetVersion: input.assetVersion,
    immutableObjectVersion: String(row.storage_version),
    provenance: Object.freeze({
      sourceId: String(row.preparation_id),
      sourceRevision: Number(row.annotation_revision),
      approvalId: String(row.id),
      approvalDigest: String(row.approval_digest),
    }),
    distributionProtocol: "creative_instagram_derived_v1",
    derivedApprovalId: String(row.id),
    technicalReceiptId: String(row.technical_receipt_id),
    technicalDigest: String(row.technical_digest),
    approvedCaptionSha256: String(material.captionSha256),
  });
}
export async function loadReadyInstagramCopyInTransaction(
  tx: AppTx,
  context: PublishingOwnerContext,
  input: {
    creativeVersionId: string;
    assetId: string;
    assetVersion: string;
    approvalId: string;
  },
): Promise<InstagramDerivedMedia> {
  const wid = await currentContext(tx, context);
  return readReadyCopy(tx, wid, context, input);
}
export async function loadInstagramOriginalFetchCopyInTransaction(
  tx: AppTx,
  cap: ServiceCapability,
  handle: InstagramProviderFetchAuthority,
) {
  const original = await authorizeOriginalInstagramInitFetchInTransaction(
      tx,
      cap,
      handle,
    ),
    c = original.claims;
  const ready = await readReadyCopy(tx, c.workspaceId, original.context, {
    creativeVersionId: c.creativeVersionId,
    assetId: c.mediaId,
    assetVersion: c.assetVersion,
    approvalId: c.executionApprovalId,
  });
  if (
    ready.sha256 !== c.checksumSha256 ||
    ready.byteLength !== c.byteSize ||
    sha(ready.immutableObjectVersion) !== c.objectVersionDigest ||
    ready.technicalReceiptId !== c.technicalReceiptId ||
    ready.technicalDigest !== c.technicalDigest ||
    ready.immutableObjectVersion !== original.objectVersion
  )
    fail();
  assertInstagramFetchUseStillCurrent(original.reviewedUseCanonical);
  return {
    reviewedUseCanonical: original.reviewedUseCanonical,
    workspaceId: c.workspaceId,
    objectKey: original.objectKey,
    objectVersion: original.objectVersion,
    checksumSha256: ready.sha256,
    byteSize: ready.byteLength,
  };
}
export async function listInstagramPublishingMediaOptionsInTransaction(
  tx: AppTx,
  context: Extract<PublishingOwnerContext, { kind: "user" }>,
  input: { creativeVersionId: string },
) {
  const wid = await currentContext(tx, context);
  if (!uuid.test(input.creativeVersionId)) fail();
  const rows = await tx.execute(
    sql`SELECT a.id,a.media_id,a.media_version,m.byte_size::text,m.duration_ms FROM creative_instagram_copy_approvals a JOIN identity_memberships am ON am.workspace_id=a.workspace_id AND am.user_id=a.actor_user_id JOIN creative_media m ON m.workspace_id=a.workspace_id AND m.id=a.media_id AND m.version=a.media_version WHERE a.workspace_id=${wid}::uuid AND a.creative_version_id=${input.creativeVersionId}::uuid AND a.source_version=encode(digest(creative_instagram_copy_material(a.workspace_id,a.media_id,a.creative_version_id)::text,'sha256'),'hex') AND a.approval_digest=creative_instagram_derived_approval_digest(a) ORDER BY a.media_id,a.id LIMIT 100`,
  );
  return rows.map((row) =>
    Object.freeze({
      id: String(row.media_id),
      assetVersion: String(row.media_version),
      mime: "video/mp4" as const,
      byteSize: Number(row.byte_size),
      durationMs: Number(row.duration_ms),
      derivedApprovalId: String(row.id),
    }),
  );
}
async function terminalRetentionRelease(
  tx: AppTx,
  workspaceId: string,
  operationId: string,
) {
  const [operation] = await tx.execute(
    sql`SELECT o.placement_id,o.placement_revision,s.media_id,s.asset_version,t.released_at FROM publishing_pilot_post_operations o JOIN publishing_pilot_post_outcomes x ON x.workspace_id=o.workspace_id AND x.operation_id=o.id AND x.id=o.final_outcome_id JOIN billing_pilot_reservations r ON r.workspace_id=o.workspace_id AND r.id=o.reservation_id JOIN publishing_placement_snapshots s ON s.workspace_id=o.workspace_id AND s.placement_id=o.placement_id AND s.revision=o.placement_revision JOIN creative_instagram_copy_retentions t ON t.workspace_id=s.workspace_id AND t.placement_id=s.placement_id AND t.placement_revision=s.revision AND t.media_id=s.media_id WHERE o.workspace_id=${workspaceId}::uuid AND o.id=${operationId}::uuid AND o.protocol='pilot_publishing_post_v3' AND o.provider='instagram' AND t.snapshot_digest=o.snapshot_digest AND t.derived_approval_id=s.execution_approval_id AND ((x.kind='nonsubmitted' AND r.state='released') OR (x.kind IN('cancelled','unsent') AND x.phase_id IS NULL AND r.state='released' AND ((x.kind='cancelled' AND x.reason='cancelled_before_content') OR (x.kind='unsent' AND x.reason IN('authority_revoked','grant_revoked','schedule_overdue'))) AND NOT EXISTS(SELECT 1 FROM publishing_pilot_post_phases cp WHERE cp.workspace_id=o.workspace_id AND cp.operation_id=o.id AND cp.kind IN('initialize','publish'))) OR (x.kind='public' AND r.state='captured' AND o.state='published')) FOR SHARE OF o,x,r,s,t`,
  );
  if (!operation) fail();
  if (operation.released_at) return;
  await tx.execute(
    sql`UPDATE creative_instagram_copy_retentions SET released_at=clock_timestamp() WHERE workspace_id=${workspaceId}::uuid AND placement_id=${operation.placement_id}::uuid AND placement_revision=${Number(operation.placement_revision)} AND media_id=${operation.media_id}::uuid AND media_version::text=${String(operation.asset_version)} AND released_at IS NULL`,
  );
}
export async function releaseOriginalInstagramCopyRetentionInTransaction(
  tx: AppTx,
  capability: ServiceCapability,
  input: { operationId: string },
) {
  assertServiceCapability(capability, "publishing.jobs.run");
  if (!uuid.test(input.operationId)) fail();
  const [locator] = await tx.execute(
    sql`SELECT workspace_id FROM publishing_pilot_post_operations WHERE id=${input.operationId}::uuid AND protocol='pilot_publishing_post_v3' AND provider='instagram'`,
  );
  if (!locator) fail();
  await tx.execute(
    sql`SELECT id FROM identity_workspaces WHERE id=${locator.workspace_id}::uuid FOR UPDATE`,
  );
  await terminalRetentionRelease(
    tx,
    String(locator.workspace_id),
    input.operationId,
  );
}
export function createInstagramPublishingMediaPort(
  options: {
    approvalId?: string;
    db?: AppDb;
    storage?: Pick<
      PrivateObjectStoragePort,
      "readRangeImmutable" | "readImmutable"
    >;
    storageFactory?: (
      budget: ReturnType<typeof createInstagramCopyBudget>,
    ) => Pick<PrivateObjectStoragePort, "readRangeImmutable" | "readImmutable">;
  } = {},
): CreativePort {
  const db = () => options.db ?? getDb();
  async function retained(
    tx: AppTx,
    context: PublishingOwnerContext,
    input: { assetId: string; assetVersion: string },
  ) {
    const wid = await currentContext(tx, context);
    if (context.kind !== "service") throw new DistributionReadDeniedError();
    const [row] = await tx.execute(
      sql`SELECT t.*,j.id AS job_id,j.fence FROM creative_instagram_copy_retentions t JOIN publishing_jobs j ON j.workspace_id=t.workspace_id AND j.placement_id=t.placement_id JOIN publishing_placements p ON p.workspace_id=t.workspace_id AND p.id=t.placement_id JOIN publishing_reviews r ON r.workspace_id=t.workspace_id AND r.placement_id=t.placement_id AND r.revision=t.placement_revision WHERE t.workspace_id=${wid}::uuid AND t.media_id=${input.assetId}::uuid AND t.media_version::text=${input.assetVersion} AND t.released_at IS NULL AND j.id=${context.persistedJob.jobId}::uuid AND j.fence=${context.persistedJob.fence} AND p.current_revision=t.placement_revision AND p.approved_digest=t.snapshot_digest AND r.approved_digest=t.snapshot_digest AND p.state IN('scheduled','dispatching','processing','outcome_unknown','published') AND NOT p.automation_requested FOR SHARE OF t,j,p,r`,
    );
    if (!row) throw new DistributionReadDeniedError();
    const ready = await loadReadyInstagramCopyInTransaction(tx, context, {
      creativeVersionId: String(row.creative_version_id),
      assetId: input.assetId,
      assetVersion: input.assetVersion,
      approvalId: String(row.derived_approval_id),
    });
    if (
      ready.sha256 !== row.checksum_sha256 ||
      ready.byteLength !== Number(row.byte_size) ||
      ready.immutableObjectVersion !== row.object_version ||
      ready.technicalDigest !== row.technical_digest
    )
      throw new DistributionReadDeniedError();
    return row;
  }
  return {
    loadReadyVersion(tx, context, input) {
      if (input.requiredUsage !== "publishing_video")
        throw new DistributionMediaUnavailableError();
      const approvalId = options.approvalId;
      if (typeof approvalId !== "string")
        throw new DistributionMediaUnavailableError();
      return loadReadyInstagramCopyInTransaction(tx, context, {
        ...input,
        approvalId,
      });
    },
    async retain(tx, context, input) {
      const wid = await currentContext(tx, context);
      const [snapshot] = await tx.execute(
        sql`SELECT s.*,m.object_key FROM publishing_placement_snapshots s JOIN publishing_placements p ON p.workspace_id=s.workspace_id AND p.id=s.placement_id JOIN publishing_reviews r ON r.workspace_id=s.workspace_id AND r.placement_id=s.placement_id AND r.revision=s.revision JOIN creative_media m ON m.workspace_id=s.workspace_id AND m.id=s.media_id WHERE s.workspace_id=${wid}::uuid AND s.placement_id=${input.placementId}::uuid AND s.revision=${input.revision} AND s.media_id=${input.assetId}::uuid AND s.asset_version=${input.assetVersion} AND s.mode='instagram_reels' AND p.current_revision=s.revision AND p.approved_digest=s.snapshot_digest AND r.approved_digest=s.snapshot_digest FOR SHARE OF s,p,r,m`,
      );
      if (!snapshot) fail();
      const ready = await loadReadyInstagramCopyInTransaction(tx, context, {
        creativeVersionId: String(snapshot.creative_version_id),
        assetId: input.assetId,
        assetVersion: input.assetVersion,
        approvalId: String(snapshot.execution_approval_id),
      });
      if (
        snapshot.media_sha256 !== ready.sha256 ||
        Number(snapshot.media_bytes) !== ready.byteLength ||
        snapshot.immutable_object_version !== ready.immutableObjectVersion ||
        snapshot.provenance_source_id !== ready.provenance.sourceId ||
        snapshot.provenance_approval_digest !== ready.provenance.approvalDigest
      )
        fail();
      await tx.execute(
        sql`INSERT INTO creative_instagram_copy_retentions(workspace_id,placement_id,placement_revision,media_id,media_version,creative_version_id,derived_approval_id,technical_receipt_id,technical_digest,snapshot_digest,source_revision,disclosure_policy_revision,mandatory_disclosures,object_key,object_version,checksum_sha256,byte_size,content_type) VALUES(${wid}::uuid,${input.placementId}::uuid,${input.revision},${input.assetId}::uuid,${Number(input.assetVersion)},${ready.creativeVersionId}::uuid,${ready.derivedApprovalId}::uuid,${ready.technicalReceiptId}::uuid,${ready.technicalDigest},${String(snapshot.snapshot_digest)},${ready.sourceRevision},${ready.disclosurePolicyRevision},${JSON.stringify(ready.mandatoryDisclosures)}::jsonb,${String(snapshot.object_key)},${ready.immutableObjectVersion},${ready.sha256},${ready.byteLength},'video/mp4') ON CONFLICT DO NOTHING`,
      );
      const [binding] = await tx.execute(
        sql`SELECT * FROM creative_instagram_copy_retentions WHERE workspace_id=${wid}::uuid AND placement_id=${input.placementId}::uuid AND placement_revision=${input.revision} AND media_id=${input.assetId}::uuid FOR SHARE`,
      );
      if (
        !binding ||
        binding.released_at ||
        binding.derived_approval_id !== ready.derivedApprovalId ||
        binding.snapshot_digest !== snapshot.snapshot_digest ||
        binding.checksum_sha256 !== ready.sha256 ||
        Number(binding.byte_size) !== ready.byteLength ||
        binding.object_version !== ready.immutableObjectVersion
      )
        fail();
    },
    async release(tx, context, input) {
      const wid = await currentContext(tx, context);
      const [op] = await tx.execute(
        sql`SELECT o.id FROM publishing_pilot_post_operations o JOIN publishing_placement_snapshots s ON s.workspace_id=o.workspace_id AND s.placement_id=o.placement_id AND s.revision=o.placement_revision WHERE o.workspace_id=${wid}::uuid AND o.placement_id=${input.placementId}::uuid AND o.placement_revision=${input.revision} AND o.protocol='pilot_publishing_post_v3' AND s.media_id=${input.assetId}::uuid AND s.asset_version=${input.assetVersion}`,
      );
      if (!op) fail();
      await terminalRetentionRelease(tx, wid, String(op.id));
    },
    async openMediaRange(context, input) {
      if (
        context.kind !== "service" ||
        !Number.isSafeInteger(input.start) ||
        !Number.isSafeInteger(input.endExclusive) ||
        input.start < 0 ||
        input.endExclusive <= input.start ||
        input.endExclusive - input.start > 8 * 1024 * 1024
      )
        throw new DistributionReadDeniedError();
      const limit = input.budget
          ? input.budget.deadlineAtMs - Date.now()
          : 25000,
        budget = createInstagramCopyBudget(
          input.budget?.signal,
          Math.min(25000, limit),
        );
      const before = await withInstagramCopyTransaction(db(), budget, (tx) =>
        retained(tx, context, input),
      );
      if (input.endExclusive > Number(before.byte_size))
        throw new DistributionReadDeniedError();
      const storage =
        options.storageFactory?.(budget) ??
        options.storage ??
        createR2PrivateMediaStorageFromEnv(process.env, {
          deadlineAtMs: Date.now() + budget.remaining(),
          signal: budget.signal,
        });
      if (!storage) throw new DistributionMediaUnavailableError();
      const whole = await storage.readImmutable({
        workspaceId: String(before.workspace_id),
        objectKey: String(before.object_key),
        objectVersion: String(before.object_version),
        maxBytes: Number(before.byte_size),
      });
      budget.remaining();
      if (
        whole.byteLength !== Number(before.byte_size) ||
        createHash("sha256").update(whole).digest("hex") !==
          before.checksum_sha256
      )
        throw new DistributionReadDeniedError();
      const bytes = whole.slice(input.start, input.endExclusive);
      budget.remaining();
      const after = await withInstagramCopyTransaction(db(), budget, (tx) =>
        retained(tx, context, input),
      );
      if (
        after.object_version !== before.object_version ||
        after.checksum_sha256 !== before.checksum_sha256 ||
        bytes.byteLength !== input.endExclusive - input.start
      )
        throw new DistributionReadDeniedError();
      return {
        bytes,
        totalBytes: Number(before.byte_size),
        checksumSha256: String(before.checksum_sha256),
        contentType: "video/mp4",
      };
    },
  };
}
