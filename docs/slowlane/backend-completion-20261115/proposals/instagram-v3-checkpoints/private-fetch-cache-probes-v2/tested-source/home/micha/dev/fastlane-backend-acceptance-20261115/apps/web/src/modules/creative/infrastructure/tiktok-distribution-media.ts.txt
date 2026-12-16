import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type { PublishingOwnerContext } from "@/modules/publishing/application/ports";
import { DistributionMediaUnavailableError } from "./distribution-media";
import { createPublishingMediaPort } from "./publishing-media";

/** TikTok's creator-specific duration gate reads actual approved media. First
 * execute the genuine current user/service provenance and retention checks;
 * then read the duration only from that same tenant and asset version. Missing
 * duration is unavailable, never a value accepted from a schedule request. */
export async function loadTikTokDistributionDurationInTransaction(
  tx: AppTx,
  context: PublishingOwnerContext,
  input: { creativeVersionId: string; assetId: string; assetVersion: string },
): Promise<number> {
  const creative = createPublishingMediaPort();
  if (!creative) throw new DistributionMediaUnavailableError();
  const ready = await creative.loadReadyVersion(tx, context, {
    ...input,
    requiredUsage: "publishing_video",
  });
  const [row] = await tx.execute(
    sql`SELECT duration_ms FROM creative_media WHERE workspace_id=${ready.workspaceId}::uuid AND id=${ready.mediaId}::uuid AND version::text=${ready.assetVersion} AND mime='video/mp4' AND status='ready' AND upload_state='complete' AND quota_state='committed' AND checksum_sha256=${ready.sha256} AND byte_size=${ready.byteLength}`,
  );
  const duration = row?.duration_ms;
  if (
    typeof duration !== "number" ||
    !Number.isSafeInteger(duration) ||
    duration < 1
  )
    throw new DistributionMediaUnavailableError();
  return duration;
}
