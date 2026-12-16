import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type { PublicationPhase } from "../application/pilot-publication-contract";
import type { PlacementSnapshot } from "../contracts";
import { snapshotDigest } from "../domain/approval";
import { publishingPlacementSnapshots } from "./schema";

export type PostOperation = {
  id: string;
  protocol: string;
  provider?: "youtube" | "tiktok" | "instagram";
  provider_operation_id?: string | null;
  creator_receipt_id?: string | null;
  instagram_review_id?: string | null;
  instagram_container_outcome_id?: string | null;
  instagram_media_outcome_id?: string | null;
  workspace_id: string;
  placement_id: string;
  placement_revision: number;
  job_id: string;
  initiator_user_id: string;
  account_id: string;
  account_revision: string;
  provider_subject: string;
  credential_id: string;
  snapshot_digest: string;
  reservation_id: string;
  grant_id: string;
  intent_hash: string;
  version: string;
  state: string;
  next_offset: number;
  current_phase_id: string | null;
  final_outcome_id: string | null;
  remote_id: string | null;
  sealed_session: Buffer | null;
  session_key_id: string | null;
  observer_user_id: string | null;
};
export async function loadPostOperation(
  tx: AppTx,
  workspaceId: string,
  operationId: string,
  lock = true,
) {
  const [row] = await tx.execute(
    sql`SELECT *,account_revision::text,version::text FROM publishing_pilot_post_operations WHERE workspace_id=${workspaceId}::uuid AND id=${operationId}::uuid ${lock ? sql`FOR UPDATE` : sql``}`,
  );
  return row as PostOperation | undefined;
}
export async function loadPostSnapshot(
  tx: AppTx,
  operation: PostOperation,
): Promise<PlacementSnapshot> {
  const [row] = await tx
    .select()
    .from(publishingPlacementSnapshots)
    .where(
      and(
        eq(publishingPlacementSnapshots.workspaceId, operation.workspace_id),
        eq(publishingPlacementSnapshots.placementId, operation.placement_id),
        eq(publishingPlacementSnapshots.revision, operation.placement_revision),
      ),
    );
  if (
    !row?.assetVersion ||
    !row.immutableObjectVersion ||
    !row.executionApprovalId ||
    !row.provenanceSourceId ||
    !row.provenanceApprovalDigest ||
    !row.accountSourceVersion
  )
    throw new Error("publication_snapshot_unavailable");
  const value: PlacementSnapshot = {
    creativeVersionId: row.creativeVersionId,
    mediaId: row.mediaId,
    mediaSha256: row.mediaSha256,
    mediaBytes: Number(row.mediaBytes),
    mediaContentType: row.mediaContentType,
    accountId: row.accountId,
    mode: row.mode as PlacementSnapshot["mode"],
    caption: row.caption,
    audience: row.audience as PlacementSnapshot["audience"],
    disclosures: row.disclosures as string[],
    disclosurePolicyRevision: row.disclosurePolicyRevision,
    sourceRevision: row.sourceRevision,
    providerOptions:
      row.providerOptions as PlacementSnapshot["providerOptions"],
    scheduledAt: row.scheduledAt.toISOString(),
    timeZone: row.timeZone,
    chosenOffset: row.chosenOffset,
    assetVersion: row.assetVersion,
    immutableObjectVersion: row.immutableObjectVersion,
    executionApprovalId: row.executionApprovalId,
    provenanceSourceId: row.provenanceSourceId,
    provenanceApprovalDigest: row.provenanceApprovalDigest,
    accountSourceVersion: row.accountSourceVersion,
    campaignId: row.campaignId,
    campaignVersion: row.campaignVersion,
    campaignBriefId: row.campaignBriefId,
    ...(row.distributionRevisionId
      ? {
          distributionRevisionId: row.distributionRevisionId,
          distributionContentDigest: row.distributionContentDigest!,
        }
      : {}),
  };
  if (
    snapshotDigest(value) !== operation.snapshot_digest ||
    row.snapshotDigest !== operation.snapshot_digest
  )
    throw new Error("publication_snapshot_mismatch");
  return value;
}
/** No phase creation authority: chooses which exact persisted action still needs
 * authorization. Lost initialize has no safe lookup and can never initialize twice. */
export function nextPostPhase(
  operation: PostOperation,
): PublicationPhase | null {
  if (operation.final_outcome_id) return null;
  if (operation.remote_id) return "verify";
  if (operation.sealed_session)
    return operation.state === "unknown" || operation.state === "dispatched"
      ? "probe"
      : "upload";
  return operation.state === "ready" ? "initialize" : null;
}
