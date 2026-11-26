import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type { PrivateObjectStoragePort } from "@/modules/creative/application/media-service";
import {
  createDistributionMediaPort,
  DistributionMediaUnavailableError,
} from "@/modules/creative/infrastructure/distribution-media";
import { distributionDisclosurePolicy } from "@/modules/creative/infrastructure/publishing-media";
import type { PublishingOwnerContext } from "@/modules/publishing/application/ports";

export async function loadInstagramCopyParentInTransaction(
  tx: AppTx,
  context: PublishingOwnerContext,
  input: { creativeVersionId: string; assetId: string; assetVersion: string },
  storage: Pick<PrivateObjectStoragePort, "readRangeImmutable"> = {
    async readRangeImmutable() {
      throw new DistributionMediaUnavailableError();
    },
  },
) {
  const port = createDistributionMediaPort({
    storage,
    resolveEvidence: async (_tx, data) => ({
      sourceRevision: data.sourceRevision,
      mandatoryDisclosures: distributionDisclosurePolicy.mandatory,
      disclosurePolicyRevision: distributionDisclosurePolicy.revision,
    }),
  });
  const ready = await port.loadReadyVersion(tx, context, {
    ...input,
    requiredUsage: "publishing_video",
  });
  const [row] = await tx.execute(
    sql`SELECT j.input_snapshot->>'annotationRevisionId' AS annotation_revision_id FROM creative_jobs j JOIN creative_variants v ON v.workspace_id=j.workspace_id AND v.id=${input.creativeVersionId}::uuid WHERE j.workspace_id=${ready.workspaceId}::uuid AND j.id=${ready.provenance.sourceId}::uuid AND v.lifecycle<>'archived'`,
  );
  if (!row || typeof row.annotation_revision_id !== "string")
    throw new DistributionMediaUnavailableError();
  return Object.freeze({
    protocol: "creative_instagram_generated_parent_v1" as const,
    creativeVersionId: ready.creativeVersionId,
    sourceMediaId: ready.mediaId,
    sourceAssetVersion: ready.assetVersion,
    sourceJobId: ready.provenance.sourceId,
    quoteId: ready.executionApprovalId,
    quoteDigest: ready.provenance.approvalDigest,
    annotationRevisionId: row.annotation_revision_id,
    sourceRevision: ready.sourceRevision,
    mandatoryDisclosures: Object.freeze([...ready.mandatoryDisclosures]),
    disclosurePolicyRevision: ready.disclosurePolicyRevision,
    checksumSha256: ready.sha256,
    objectVersionDigest: createHash("sha256")
      .update(ready.immutableObjectVersion)
      .digest("hex"),
    byteSize: ready.byteLength,
  });
}
export type InstagramCopyParent = Awaited<
  ReturnType<typeof loadInstagramCopyParentInTransaction>
>;
