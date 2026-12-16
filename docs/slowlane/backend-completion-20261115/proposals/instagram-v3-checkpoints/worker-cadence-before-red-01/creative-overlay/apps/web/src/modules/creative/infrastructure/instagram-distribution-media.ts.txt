import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import { DistributionMediaUnavailableError } from "@/modules/creative/infrastructure/distribution-media";
import { loadReadyInstagramCopyInTransaction } from "./instagram-derived-distribution";

export {
  createInstagramPublishingMediaPort,
  listInstagramPublishingMediaOptionsInTransaction,
  loadReadyInstagramCopyInTransaction,
  releaseOriginalInstagramCopyRetentionInTransaction,
} from "./instagram-derived-distribution";

import type { PublishingOwnerContext } from "@/modules/publishing/application/ports";

export async function loadInstagramDistributionTechnicalFactsInTransaction(
  tx: AppTx,
  context: PublishingOwnerContext,
  input: {
    creativeVersionId: string;
    assetId: string;
    assetVersion: string;
    approvalId: string;
  },
) {
  const ready = await loadReadyInstagramCopyInTransaction(tx, context, input);
  const objectDigest = createHash("sha256")
    .update(ready.immutableObjectVersion)
    .digest("hex");
  const [row] = await tx.execute(
    sql`SELECT r.id,r.technical_digest,r.technical_facts FROM creative_instagram_technical_receipts r JOIN creative_media m ON m.workspace_id=r.workspace_id AND m.id=r.media_id AND m.version=r.media_version WHERE r.workspace_id=${ready.workspaceId}::uuid AND r.media_id=${ready.mediaId}::uuid AND r.media_version::text=${ready.assetVersion} AND r.object_version_digest=${objectDigest} AND r.checksum_sha256=${ready.sha256} AND r.byte_size=${ready.byteLength} AND r.encoder_policy='creative-instagram-h264-copy-v1' AND m.status='ready' AND m.upload_state='complete' AND m.quota_state='committed' AND m.mime='video/mp4' AND m.storage_version=${ready.immutableObjectVersion} AND m.checksum_sha256=r.checksum_sha256 AND m.byte_size=r.byte_size AND r.technical_digest=encode(digest(r.technical_facts::text,'sha256'),'hex') AND creative_instagram_facts_valid(r.technical_facts,r.source_checksum_sha256,r.checksum_sha256,r.byte_size)`,
  );
  if (!row || !row.technical_facts || typeof row.technical_facts !== "object")
    throw new DistributionMediaUnavailableError();
  const facts = row.technical_facts as Record<string, unknown>;
  return Object.freeze({
    receiptId: String(row.id),
    executionApprovalId: ready.executionApprovalId,
    provenanceDigest: createHash("sha256")
      .update(canonicalJson(ready.provenance))
      .digest("hex"),
    technicalDigest: String(row.technical_digest),
    policy: "creative-instagram-h264-copy-v1" as const,
    mediaId: ready.mediaId,
    assetVersion: ready.assetVersion,
    sha256: ready.sha256,
    byteLength: ready.byteLength,
    objectVersionDigest: objectDigest,
    width: 720 as const,
    height: 1280 as const,
    durationMs: Number(facts.durationMs),
    videoCodec: "h264" as const,
    pixelFormat: "yuv420p" as const,
    frameRateNumerator: 30 as const,
    frameRateDenominator: 1 as const,
    audioCodec: "aac" as const,
    audioSampleRate: 48000 as const,
    audioChannels: 2 as const,
  });
}
