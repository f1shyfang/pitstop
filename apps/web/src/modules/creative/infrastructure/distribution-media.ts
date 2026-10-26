import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { assertServiceCapability, withServiceWorkspaceMutation } from "@/lib/jobs/service";
import type { WorkspaceId } from "@/modules/identity/domain/ids";
import type {
  CreativePort,
  CreativeReadyMedia,
  PublishingOwnerContext,
} from "@/modules/publishing/application/ports";
import type { PrivateObjectStoragePort } from "../application/media-service";
import { createS3PrivateMediaStorageFromEnv } from "./media/s3-private-storage";
import {
  APPROVED_DISTRIBUTION_POLICY_ENV,
  DistributionPolicyConfigurationError,
  findApprovedDistributionRule,
  parseApprovedDistributionPolicy,
  type ApprovedDistributionPolicy,
} from "./distribution-policy";
import { createMetaReadyImageReader } from "@/modules/advertising/infrastructure/meta-media";
import type { MetaReadyImageReader } from "@/modules/advertising/infrastructure/meta-provider";
import {
  type CreativeReadyAsset,
  createCreativeAssetPort,
} from "./creative-asset";

const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_RANGE_BYTES = 8 * 1024 * 1024;
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256 = /^[a-f0-9]{64}$/;
const READ_PURPOSES = new Set(["publishing.jobs.run"]);

type DistributionEvidence = Readonly<{
  sourceRevision: number;
  mandatoryDisclosures: readonly string[];
  disclosurePolicyRevision: number;
  policyApprovalReference: string;
}>;

type ProvenanceRow = {
  workspace_id: string;
  variant_id: string;
  creative_id: string;
  source_job_id: string;
  quote_id: string;
  approval_digest: string;
  execution_state: string;
  settlement_state: string;
  approved_at: Date | string | null;
  consumed_by_job_id: string | null;
  input_snapshot: Record<string, unknown>;
  result_manifest: Record<string, unknown>;
};

type AnnotationRevisionRow = { id: string; revision: number | string };
type DistributionPolicyFactRow = {
  variant_id: string;
  creative_id: string;
  media_source_job_id: string;
  source_job_id: string;
  job_operation: string;
  job_execution_state: string;
  job_settlement_state: string;
  job_input_hash: string;
  job_input_snapshot: Record<string, unknown>;
  quote_id: string;
  quote_input_hash: string;
  quote_approved_at: Date | string | null;
  quote_consumed_by_job_id: string | null;
  annotation_revision_id: string;
  annotation_revision: number | string;
};
type RetentionRow = {
  workspace_id: string;
  placement_id: string;
  placement_revision: number | string;
  media_id: string;
  creative_version_id: string;
  media_version: number | string;
  source_job_id: string;
  execution_approval_id: string;
  source_revision: number | string;
  disclosure_policy_revision: number | string;
  mandatory_disclosures: unknown;
  object_key: string;
  object_version: string;
  checksum_sha256: string;
  byte_size: number | string;
  content_type: string;
  released_at?: Date | string | null;
};

type CurrentReadRow = RetentionRow & {
  media_status: string;
  media_upload_state: string;
  media_quota_state: string;
  current_media_version: number | string;
  current_source_job_id: string;
  job_quote_id: string;
  job_execution_state: string;
  job_settlement_state: string;
  quote_approved_at: Date | string | null;
  quote_consumed_by_job_id: string | null;
  approval_digest: string;
  annotation_revision: number | string;
  annotation_revision_id: string;
  job_input_snapshot: Record<string, unknown>;
  effect_placement_id: string;
  effect_fence: number | string;
  placement_snapshot_digest: string;
  placement_approved_digest: string;
  review_approved_digest: string;
};

export class DistributionMediaUnavailableError extends Error {
  readonly code = "DISTRIBUTION_MEDIA_UNAVAILABLE";
  constructor() {
    super(
      "The selected media does not have verified, approved distribution provenance.",
    );
    this.name = "DistributionMediaUnavailableError";
  }
}

export class DistributionReadDeniedError extends Error {
  readonly code = "DISTRIBUTION_READ_DENIED";
  constructor() {
    super(
      "This media range is not authorized for the active distribution effect.",
    );
    this.name = "DistributionReadDeniedError";
  }
}

export type DistributionMediaDependencies = {
  storage: Pick<PrivateObjectStoragePort, "readRangeImmutable">;
  /** Resolve policy from authoritative server state; do not synthesize disclosures. */
  resolveEvidence: (
    tx: AppTx,
    data: {
      workspaceId: string;
      creativeVersionId: string;
      mediaId: string;
      sourceJobId: string;
      executionApprovalId: string;
      annotationRevisionId: string;
      sourceRevision: number;
      inputSnapshot: Record<string, unknown>;
    },
  ) => Promise<DistributionEvidence | null>;
};

export type DistributionMediaPort = CreativePort;

export type DistributionMediaFactoryOptions = Readonly<{
  storage?: PrivateObjectStoragePort;
  approvedPolicyConfiguration?: string;
}>;

/** Production Publishing binding with real private storage and approved policy configuration. */
export function createPublishingDistributionMediaPortFromEnvironment(
  options: DistributionMediaFactoryOptions = {},
): DistributionMediaPort {
  const storage = options.storage ?? createS3PrivateMediaStorageFromEnv();
  if (!storage) {
    throw new DistributionMediaConfigurationError(
      "Private Creative media storage is not configured.",
    );
  }
  const policy = parseApprovedDistributionPolicy(
    options.approvedPolicyConfiguration ??
      process.env[APPROVED_DISTRIBUTION_POLICY_ENV],
  );
  return createDistributionMediaPort({
    storage,
    resolveEvidence: createPersistedDistributionEvidenceResolver(policy),
  });
}

/** Production Advertising binding for its exact MetaReadyImageReader port. */
export function createAdvertisingMetaReadyImageReaderFromEnvironment(
  storageOverride?: PrivateObjectStoragePort,
): MetaReadyImageReader {
  const storage = storageOverride ?? createS3PrivateMediaStorageFromEnv();
  if (!storage) {
    throw new DistributionMediaConfigurationError(
      "Private Creative media storage is not configured.",
    );
  }
  return createMetaReadyImageReader(storage);
}

export class DistributionMediaConfigurationError extends Error {
  readonly code = "DISTRIBUTION_MEDIA_UNAVAILABLE";
  constructor(message: string) {
    super(message);
    this.name = "DistributionMediaConfigurationError";
  }
}

/** Server-only adapter. All writes are performed through the Publishing caller's AppTx. */
export function createDistributionMediaPort(
  input: DistributionMediaDependencies,
): DistributionMediaPort {
  const assets = createCreativeAssetPort();

  function workspaceIdFor(context: PublishingOwnerContext): string {
    const workspaceId = context.workspace.workspaceId as string;
    if (!UUID.test(workspaceId)) throw new DistributionMediaUnavailableError();
    if (context.kind === "user") {
      if (context.workspace.actor.userId !== context.actor.userId)
        throw new DistributionMediaUnavailableError();
      return workspaceId;
    }
    if (
      !READ_PURPOSES.has(context.capability.purpose) ||
      context.workspace.service !== context.capability ||
      context.persistedJob.jobId.length === 0 ||
      !Number.isSafeInteger(context.persistedJob.fence) ||
      context.persistedJob.fence < 1
    )
      throw new DistributionMediaUnavailableError();
    assertServiceCapability(context.capability, context.capability.purpose);
    return workspaceId;
  }

  async function withReady<T>(
    tx: AppTx,
    context: PublishingOwnerContext,
    request: {
      creativeVersionId: string;
      assetId: string;
      assetVersion: string;
      requiredUsage: "publishing_video";
    },
    run: (
      workspaceId: string,
      ready: CreativeReadyAsset<"publishing_video">,
    ) => Promise<T>,
  ): Promise<T> {
    const workspaceId = workspaceIdFor(context);
    if (
      !UUID.test(request.creativeVersionId) ||
      !UUID.test(request.assetId) ||
      !/^[1-9][0-9]{0,9}$/.test(request.assetVersion) ||
      request.requiredUsage !== "publishing_video"
    )
      throw new DistributionMediaUnavailableError();
    return assets.withReadyAssets(
      tx,
      [
        {
          workspaceId: workspaceId as WorkspaceId,
          assetId: request.assetId,
          expectedVersion: request.assetVersion,
          usage: "publishing_video" as const,
          constraints: {
            allowedMimeTypes: ["video/mp4"],
            maxBytes: MAX_VIDEO_BYTES,
            maxDurationMs: 10 * 60 * 1000,
          },
        },
      ],
      async ([ready]) => run(workspaceId, ready),
    );
  }

  async function resolveProvenance(
    tx: AppTx,
    workspaceId: string,
    creativeVersionId: string,
    mediaId: string,
    ready: CreativeReadyAsset<string>,
  ): Promise<{
    row: ProvenanceRow;
    evidence: DistributionEvidence;
    annotationRevisionId: string;
  }> {
    const [row] = Array.from(
      (await tx.execute(sql`
      SELECT v.id AS variant_id, v.creative_id, m.workspace_id, m.source_job_id,
             j.quote_id, q.input_hash AS approval_digest, j.execution_state, j.settlement_state,
             j.input_snapshot, j.result_manifest, q.approved_at, q.consumed_by_job_id
        FROM creative_variants v
        JOIN creative_media m ON m.workspace_id = v.workspace_id AND m.id = ${mediaId}
        JOIN creative_jobs j ON j.workspace_id = m.workspace_id AND j.id = m.source_job_id
        JOIN creative_quotes q ON q.workspace_id = j.workspace_id AND q.id = j.quote_id
       WHERE v.workspace_id = ${workspaceId} AND v.id = ${creativeVersionId}
         AND m.workspace_id = ${workspaceId}
       FOR SHARE OF v, m, j, q
    `)) as unknown as Iterable<ProvenanceRow>,
    );
    if (
      !row ||
      row.variant_id !== creativeVersionId ||
      row.execution_state !== "output_verified" ||
      row.settlement_state !== "captured" ||
      !row.approved_at ||
      row.consumed_by_job_id !== row.source_job_id ||
      !SHA256.test(row.approval_digest) ||
      row.input_snapshot?.variantId !== creativeVersionId ||
      row.input_snapshot?.creativeId !== row.creative_id ||
      !manifestContains(row.result_manifest, ready)
    )
      throw new DistributionMediaUnavailableError();

    const annotationRevisionId = row.input_snapshot.annotationRevisionId;
    if (
      typeof annotationRevisionId !== "string" ||
      !UUID.test(annotationRevisionId)
    )
      throw new DistributionMediaUnavailableError();
    const [annotation] = Array.from(
      (await tx.execute(sql`
      SELECT id, revision FROM creative_annotation_revisions
       WHERE workspace_id = ${workspaceId} AND variant_id = ${creativeVersionId} AND id = ${annotationRevisionId}
       FOR SHARE
    `)) as unknown as Iterable<AnnotationRevisionRow>,
    );
    if (
      !annotation ||
      !Number.isSafeInteger(Number(annotation.revision)) ||
      Number(annotation.revision) < 1
    ) {
      throw new DistributionMediaUnavailableError();
    }
    const evidence = await input.resolveEvidence(tx, {
      workspaceId,
      creativeVersionId,
      mediaId,
      sourceJobId: row.source_job_id,
      executionApprovalId: row.quote_id,
      annotationRevisionId,
      sourceRevision: Number(annotation.revision),
      inputSnapshot: row.input_snapshot,
    });
    if (
      !validEvidence(evidence) ||
      evidence.sourceRevision !== Number(annotation.revision)
    ) {
      throw new DistributionMediaUnavailableError();
    }
    return { row, evidence, annotationRevisionId };
  }

  return {
    async loadReadyVersion(tx, context, request): Promise<CreativeReadyMedia> {
      return withReady(tx, context, request, async (workspaceId, ready) => {
        const { row, evidence } = await resolveProvenance(
          tx,
          workspaceId,
          request.creativeVersionId,
          request.assetId,
          ready,
        );
        return {
          workspaceId,
          creativeVersionId: request.creativeVersionId,
          mediaId: request.assetId,
          sha256: ready.checksumSha256,
          byteLength: ready.measuredBytes,
          contentType: "video/mp4",
          sourceRevision: evidence.sourceRevision,
          mandatoryDisclosures: evidence.mandatoryDisclosures,
          disclosurePolicyRevision: evidence.disclosurePolicyRevision,
          executionApprovalId: row.quote_id,
          assetVersion: ready.version,
          immutableObjectVersion: ready.objectVersion,
          provenance: {
            sourceId: row.source_job_id,
            sourceRevision: evidence.sourceRevision,
            approvalId: row.quote_id,
            approvalDigest: row.approval_digest,
          },
        };
      });
    },

    async retain(tx, context, request) {
      const workspaceId = workspaceIdFor(context);
      if (
        !UUID.test(request.placementId) ||
        !Number.isSafeInteger(request.revision) ||
        request.revision < 1
      ) {
        throw new DistributionMediaUnavailableError();
      }
      // The immutable Publishing snapshot supplies the exact Creative variant for this revision.
      const variant = async () => {
        const [snapshot] = Array.from(
          (await tx.execute(sql`
          SELECT s.creative_version_id, s.media_id, s.media_sha256, s.media_bytes,
                 s.media_content_type, s.source_revision, s.disclosures,
                 s.disclosure_policy_revision, s.snapshot_digest
            FROM publishing_placement_snapshots s
            JOIN publishing_placements p ON p.workspace_id = s.workspace_id AND p.id = s.placement_id
            JOIN publishing_reviews r ON r.workspace_id = s.workspace_id AND r.placement_id = s.placement_id
             AND r.revision = s.revision
           WHERE s.workspace_id = ${workspaceId} AND s.placement_id = ${request.placementId}
             AND s.revision = ${request.revision} AND s.media_id = ${request.assetId}
             AND p.current_revision = s.revision AND p.approved_digest = s.snapshot_digest
             AND r.approved_digest = s.snapshot_digest
           FOR SHARE OF s, p, r
        `)) as unknown as Iterable<{
            creative_version_id: string;
            media_id: string;
            media_sha256: string;
            media_bytes: number | string;
            media_content_type: string;
            source_revision: number | string;
            disclosures: unknown;
            disclosure_policy_revision: number | string;
            snapshot_digest: string;
          }>,
        );
        if (!snapshot) throw new DistributionMediaUnavailableError();
        return snapshot;
      };
      // Since retain's contract has no creativeVersionId, resolve it from the exact snapshot first.
      const snapshot = await variant();
      await withReady(
        tx,
        context,
        {
          creativeVersionId: snapshot.creative_version_id,
          assetId: request.assetId,
          assetVersion: request.assetVersion,
          requiredUsage: "publishing_video",
        },
        async (currentWorkspaceId, ready) => {
          const { row, evidence } = await resolveProvenance(
            tx,
            currentWorkspaceId,
            snapshot.creative_version_id,
            request.assetId,
            ready,
          );
          if (
            snapshot.media_content_type !== "video/mp4" ||
            Number(snapshot.media_bytes) !== ready.measuredBytes ||
            snapshot.media_sha256 !== ready.checksumSha256 ||
            Number(snapshot.source_revision) !== evidence.sourceRevision ||
            Number(snapshot.disclosure_policy_revision) !==
              evidence.disclosurePolicyRevision ||
            !satisfiesMandatoryDisclosures(
              snapshot.disclosures,
              evidence.mandatoryDisclosures,
            ) ||
            !SHA256.test(snapshot.snapshot_digest)
          )
            throw new DistributionMediaUnavailableError();
          await tx.execute(sql`
          INSERT INTO creative_distribution_retentions (
            workspace_id, placement_id, placement_revision, media_id, creative_version_id, media_version,
            source_job_id, execution_approval_id, source_revision, disclosure_policy_revision,
            mandatory_disclosures, object_key, object_version, checksum_sha256, byte_size, content_type
          ) VALUES (
            ${workspaceId}, ${request.placementId}, ${request.revision}, ${request.assetId}, ${snapshot.creative_version_id}, ${Number(ready.version)},
            ${row.source_job_id}, ${row.quote_id}, ${evidence.sourceRevision}, ${evidence.disclosurePolicyRevision},
            ${JSON.stringify(evidence.mandatoryDisclosures)}::jsonb, ${ready.objectKey}, ${ready.objectVersion},
            ${ready.checksumSha256}, ${ready.measuredBytes}, 'video/mp4'
          ) ON CONFLICT (workspace_id, placement_id, placement_revision, media_id) DO NOTHING
        `);
          const [retained] = Array.from(
            (await tx.execute(sql`
          SELECT * FROM creative_distribution_retentions
           WHERE workspace_id = ${workspaceId} AND placement_id = ${request.placementId}
             AND placement_revision = ${request.revision} AND media_id = ${request.assetId}
           FOR UPDATE
        `)) as unknown as Iterable<RetentionRow>,
          );
          if (
            !retained ||
            retained.released_at ||
            !retentionMatches(retained, ready, row, evidence, {
              workspaceId,
              placementId: request.placementId,
              placementRevision: request.revision,
              creativeVersionId: snapshot.creative_version_id,
              mediaId: request.assetId,
            })
          )
            throw new DistributionMediaUnavailableError();
        },
      );
    },

    async release(tx, context, request) {
      const workspaceId = workspaceIdFor(context);
      if (
        !UUID.test(request.placementId) ||
        !UUID.test(request.assetId) ||
        !Number.isSafeInteger(request.revision) ||
        request.revision < 1 ||
        !/^[1-9][0-9]{0,9}$/.test(request.assetVersion)
      )
        throw new DistributionMediaUnavailableError();
      await tx.execute(sql`
        UPDATE creative_distribution_retentions SET released_at = now()
         WHERE workspace_id = ${workspaceId} AND placement_id = ${request.placementId}
           AND placement_revision = ${request.revision} AND media_id = ${request.assetId}
           AND media_version = ${Number(request.assetVersion)} AND released_at IS NULL
      `);
    },

    async openMediaRange(context, request) {
      if (context.kind !== "service") throw new DistributionReadDeniedError();
      const scope = serviceScope(context);
      if (
        !scope ||
        !UUID.test(request.assetId) ||
        !/^[1-9][0-9]{0,9}$/.test(request.assetVersion) ||
        !Number.isSafeInteger(request.start) ||
        !Number.isSafeInteger(request.endExclusive) ||
        request.start < 0 ||
        request.endExclusive <= request.start ||
        request.endExclusive - request.start > MAX_RANGE_BYTES
      ) {
        throw new DistributionReadDeniedError();
      }
      const prepared = await withServiceWorkspaceMutation(
        context.capability,
        {
          workspaceId: scope.workspaceId,
          initiatorUserId: context.workspace.initiatorUserId,
        },
        "member",
        async (tx) => {
        const [row] = Array.from(
          (await tx.execute(sql`
          SELECT r.*, m.status AS media_status, m.upload_state AS media_upload_state,
                 m.quota_state AS media_quota_state, m.version AS current_media_version,
                 m.source_job_id AS current_source_job_id, j.quote_id AS job_quote_id,
                 j.execution_state AS job_execution_state, j.settlement_state AS job_settlement_state,
                 q.approved_at AS quote_approved_at, q.consumed_by_job_id AS quote_consumed_by_job_id,
                 q.input_hash AS approval_digest, a.revision AS annotation_revision,
                 a.id AS annotation_revision_id,
                 j.input_snapshot AS job_input_snapshot,
                 pj.placement_id AS effect_placement_id, pj.fence AS effect_fence,
                 ps.snapshot_digest AS placement_snapshot_digest,
                 pp.approved_digest AS placement_approved_digest,
                 pr.approved_digest AS review_approved_digest
            FROM creative_distribution_retentions r
            JOIN creative_media m ON m.workspace_id = r.workspace_id AND m.id = r.media_id
            JOIN creative_jobs j ON j.workspace_id = r.workspace_id AND j.id = r.source_job_id
            JOIN creative_quotes q ON q.workspace_id = j.workspace_id AND q.id = j.quote_id
            JOIN creative_variants v ON v.workspace_id = r.workspace_id AND v.id = r.creative_version_id
            JOIN publishing_jobs pj ON pj.workspace_id = r.workspace_id AND pj.placement_id = r.placement_id
            JOIN publishing_placements pp ON pp.workspace_id = r.workspace_id AND pp.id = r.placement_id
            JOIN publishing_placement_snapshots ps
              ON ps.workspace_id = r.workspace_id AND ps.placement_id = r.placement_id
             AND ps.revision = r.placement_revision
            JOIN publishing_reviews pr
              ON pr.workspace_id = ps.workspace_id AND pr.placement_id = ps.placement_id
             AND pr.revision = ps.revision
            JOIN creative_annotation_revisions a
              ON a.workspace_id = v.workspace_id AND a.variant_id = v.id
             AND a.id::text = j.input_snapshot->>'annotationRevisionId'
           WHERE r.workspace_id = ${scope.workspaceId} AND r.media_id = ${request.assetId}
             AND r.media_version = ${Number(request.assetVersion)} AND r.released_at IS NULL
             AND pj.id = ${context.persistedJob.jobId} AND pj.fence = ${context.persistedJob.fence}
             AND pj.initiator_user_id = ${context.workspace.initiatorUserId}
             AND pj.status = 'leased' AND pj.lease_until > now() AND pj.effect_started_at IS NOT NULL
             AND pp.current_revision = ps.revision AND pp.approved_digest = ps.snapshot_digest
             AND pr.approved_digest = ps.snapshot_digest
             AND ps.media_id = r.media_id AND ps.creative_version_id = r.creative_version_id
             AND ps.media_sha256 = r.checksum_sha256 AND ps.media_bytes = r.byte_size
             AND ps.media_content_type = r.content_type AND ps.source_revision = r.source_revision
             AND ps.disclosure_policy_revision = r.disclosure_policy_revision
             AND r.mandatory_disclosures <@ ps.disclosures
           FOR SHARE OF r, m, j, q, v, a, pj, pp, ps, pr
        `)) as unknown as Iterable<CurrentReadRow>,
        );
        if (
          !row ||
          row.effect_placement_id !== row.placement_id ||
          Number(row.effect_fence) !== context.persistedJob.fence ||
          row.placement_snapshot_digest !== row.placement_approved_digest ||
          row.placement_snapshot_digest !== row.review_approved_digest ||
          !validCurrentRead(row) ||
          request.endExclusive > Number(row.byte_size) ||
          row.annotation_revision_id !== row.job_input_snapshot.annotationRevisionId
        )
          return null;
        const currentEvidence = await input.resolveEvidence(tx, {
          workspaceId: row.workspace_id,
          creativeVersionId: row.creative_version_id,
          mediaId: row.media_id,
          sourceJobId: row.source_job_id,
          executionApprovalId: row.execution_approval_id,
          annotationRevisionId: row.annotation_revision_id,
          sourceRevision: Number(row.annotation_revision),
          inputSnapshot: row.job_input_snapshot,
        });
        if (
          !validEvidence(currentEvidence) ||
          currentEvidence.sourceRevision !== Number(row.source_revision) ||
          currentEvidence.disclosurePolicyRevision !==
            Number(row.disclosure_policy_revision) ||
          JSON.stringify(currentEvidence.mandatoryDisclosures) !==
            JSON.stringify(row.mandatory_disclosures)
        )
          return null;
        return row;
      },
      );
      if (!prepared) throw new DistributionReadDeniedError();
      const result = await input.storage.readRangeImmutable({
        workspaceId: prepared.workspace_id,
        objectKey: prepared.object_key,
        objectVersion: prepared.object_version,
        start: request.start,
        endExclusive: request.endExclusive,
        maxBytes: MAX_RANGE_BYTES,
        expectedChecksumSha256: prepared.checksum_sha256,
      });
      if (
        result.start !== request.start ||
        result.endInclusive !== request.endExclusive - 1 ||
        result.totalBytes !== Number(prepared.byte_size) ||
        result.objectVersion !== prepared.object_version ||
        result.checksumSha256 !== prepared.checksum_sha256 ||
        result.bytes.byteLength !== request.endExclusive - request.start
      )
        throw new DistributionReadDeniedError();
      return {
        bytes: result.bytes,
        totalBytes: Number(prepared.byte_size),
        checksumSha256: prepared.checksum_sha256,
        contentType: "video/mp4",
      };
    },
  } satisfies CreativePort;
}

function createPersistedDistributionEvidenceResolver(
  policy: ApprovedDistributionPolicy,
): DistributionMediaDependencies["resolveEvidence"] {
  return async (tx, input) => {
    if (
      !UUID.test(input.workspaceId) ||
      !UUID.test(input.creativeVersionId) ||
      !UUID.test(input.mediaId) ||
      !UUID.test(input.sourceJobId) ||
      !UUID.test(input.executionApprovalId) ||
      !UUID.test(input.annotationRevisionId)
    )
      return null;

    const [row] = Array.from(
      (await tx.execute(sql`
        SELECT v.id AS variant_id, v.creative_id,
               m.source_job_id AS media_source_job_id,
               j.id AS source_job_id, j.operation AS job_operation,
               j.execution_state AS job_execution_state,
               j.settlement_state AS job_settlement_state,
               j.input_hash AS job_input_hash,
               j.input_snapshot AS job_input_snapshot,
               q.id AS quote_id, q.input_hash AS quote_input_hash,
               q.approved_at AS quote_approved_at,
               q.consumed_by_job_id AS quote_consumed_by_job_id,
               a.id AS annotation_revision_id,
               a.revision AS annotation_revision
          FROM creative_variants v
          JOIN creative_media m
            ON m.workspace_id = v.workspace_id AND m.id = ${input.mediaId}
          JOIN creative_jobs j
            ON j.workspace_id = m.workspace_id AND j.id = m.source_job_id
          JOIN creative_quotes q
            ON q.workspace_id = j.workspace_id AND q.id = j.quote_id
          JOIN creative_annotation_revisions a
            ON a.workspace_id = v.workspace_id AND a.variant_id = v.id
           AND a.id = ${input.annotationRevisionId}
         WHERE v.workspace_id = ${input.workspaceId}
           AND v.id = ${input.creativeVersionId}
           AND j.id = ${input.sourceJobId}
           AND q.id = ${input.executionApprovalId}
         FOR SHARE OF v, m, j, q, a
      `)) as unknown as Iterable<DistributionPolicyFactRow>,
    );
    if (
      !row ||
      row.variant_id !== input.creativeVersionId ||
      row.media_source_job_id !== input.sourceJobId ||
      row.source_job_id !== input.sourceJobId ||
      row.quote_id !== input.executionApprovalId ||
      row.annotation_revision_id !== input.annotationRevisionId ||
      Number(row.annotation_revision) !== input.sourceRevision ||
      row.job_operation !== "video" ||
      row.job_execution_state !== "output_verified" ||
      row.job_settlement_state !== "captured" ||
      !row.quote_approved_at ||
      row.quote_consumed_by_job_id !== input.sourceJobId ||
      !SHA256.test(row.job_input_hash) ||
      row.job_input_hash !== row.quote_input_hash
    )
      return null;

    const snapshot = row.job_input_snapshot;
    if (
      !snapshot ||
      snapshot.variantId !== input.creativeVersionId ||
      snapshot.creativeId !== row.creative_id ||
      snapshot.annotationRevisionId !== input.annotationRevisionId ||
      snapshot.operation !== row.job_operation ||
      snapshot.annotationRevisionId !== input.inputSnapshot.annotationRevisionId ||
      snapshot.variantId !== input.inputSnapshot.variantId ||
      snapshot.formatKey !== input.inputSnapshot.formatKey ||
      snapshot.modeKey !== input.inputSnapshot.modeKey
    )
      return null;

    const rule = findApprovedDistributionRule(policy, {
      operation: row.job_operation,
      formatKey: snapshot.formatKey,
      modeKey: snapshot.modeKey,
    });
    if (!rule) return null;
    return {
      sourceRevision: input.sourceRevision,
      mandatoryDisclosures: rule.mandatoryDisclosures,
      disclosurePolicyRevision: policy.revision,
      policyApprovalReference: policy.approvalReference,
    };
  };
}

function satisfiesMandatoryDisclosures(
  snapshotDisclosures: unknown,
  mandatoryDisclosures: readonly string[],
): boolean {
  if (!isDisclosureArray(snapshotDisclosures)) return false;
  const snapshot = new Set(snapshotDisclosures);
  return mandatoryDisclosures.every((disclosure) => snapshot.has(disclosure));
}

function isDisclosureArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= 64 &&
    value.every(
      (item) =>
        typeof item === "string" && item.trim().length > 0 && item.length <= 500,
    )
  );
}

function serviceScope(
  context: PublishingOwnerContext,
): { workspaceId: string } | null {
  if (context.kind !== "service") return null;
  const { capability, workspace, persistedJob } = context;
  if (
    !READ_PURPOSES.has(capability.purpose) ||
    workspace.service !== capability ||
    !UUID.test(workspace.workspaceId) ||
    !UUID.test(workspace.initiatorUserId) ||
    !UUID.test(persistedJob.jobId) ||
    !Number.isSafeInteger(persistedJob.fence) ||
    persistedJob.fence < 1
  )
    return null;
  try {
    assertServiceCapability(capability, capability.purpose);
  } catch {
    return null;
  }
  return { workspaceId: workspace.workspaceId };
}

function validEvidence(
  value: DistributionEvidence | null,
): value is DistributionEvidence {
  return Boolean(
    value &&
      Number.isSafeInteger(value.sourceRevision) &&
      value.sourceRevision > 0 &&
      Number.isSafeInteger(value.disclosurePolicyRevision) &&
      value.disclosurePolicyRevision > 0 &&
      typeof value.policyApprovalReference === "string" &&
      value.policyApprovalReference.length > 0 &&
      value.policyApprovalReference.length <= 256 &&
      isDisclosureArray(value.mandatoryDisclosures),
  );
}

function manifestContains(
  manifest: Record<string, unknown>,
  ready: CreativeReadyAsset<string>,
): boolean {
  const objects = manifest?.objects;
  if (!Array.isArray(objects)) return false;
  return objects.some((value) => {
    if (!value || typeof value !== "object") return false;
    const object = value as Record<string, unknown>;
    return (
      object.assetId === ready.assetId &&
      object.objectKey === ready.objectKey &&
      object.objectVersion === ready.objectVersion &&
      object.mime === "video/mp4" &&
      Number(object.byteSize) === ready.measuredBytes &&
      object.checksumSha256 === ready.checksumSha256
    );
  });
}

function retentionMatches(
  retained: RetentionRow,
  ready: CreativeReadyAsset<string>,
  source: ProvenanceRow,
  evidence: DistributionEvidence,
  ids: {
    workspaceId: string;
    placementId: string;
    placementRevision: number;
    creativeVersionId: string;
    mediaId: string;
  },
): boolean {
  return (
    retained.workspace_id === ids.workspaceId &&
    retained.placement_id === ids.placementId &&
    Number(retained.placement_revision) === ids.placementRevision &&
    retained.media_id === ids.mediaId &&
    retained.creative_version_id === ids.creativeVersionId &&
    Number(retained.media_version) === Number(ready.version) &&
    retained.source_job_id === source.source_job_id &&
    retained.execution_approval_id === source.quote_id &&
    Number(retained.source_revision) === evidence.sourceRevision &&
    Number(retained.disclosure_policy_revision) ===
      evidence.disclosurePolicyRevision &&
    isDisclosureArray(retained.mandatory_disclosures) &&
    JSON.stringify(retained.mandatory_disclosures) ===
      JSON.stringify(evidence.mandatoryDisclosures) &&
    retained.object_key === ready.objectKey &&
    retained.object_version === ready.objectVersion &&
    retained.checksum_sha256 === ready.checksumSha256 &&
    Number(retained.byte_size) === ready.measuredBytes &&
    retained.content_type === "video/mp4" &&
    SHA256.test(retained.checksum_sha256)
  );
}

function validCurrentRead(row: CurrentReadRow): boolean {
  return (
    row.media_status === "ready" &&
    row.media_upload_state === "complete" &&
    row.media_quota_state === "committed" &&
    Number(row.current_media_version) === Number(row.media_version) &&
    row.current_source_job_id === row.source_job_id &&
    row.job_quote_id === row.execution_approval_id &&
    row.job_execution_state === "output_verified" &&
    row.job_settlement_state === "captured" &&
    Boolean(row.quote_approved_at) &&
    row.quote_consumed_by_job_id === row.source_job_id &&
    Number(row.annotation_revision) === Number(row.source_revision) &&
    Number(row.disclosure_policy_revision) > 0 &&
    isDisclosureArray(row.mandatory_disclosures) &&
    SHA256.test(row.approval_digest) &&
    row.content_type === "video/mp4" &&
    SHA256.test(row.checksum_sha256) &&
    Number(row.byte_size) > 0 &&
    Number(row.byte_size) <= MAX_VIDEO_BYTES &&
    typeof row.object_key === "string" &&
    row.object_key.length > 0 &&
    typeof row.object_version === "string" &&
    row.object_version.length > 0
  );
}
