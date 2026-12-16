import "server-only";
import { sql } from "drizzle-orm";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import { loadInstagramDistributionTechnicalFactsInTransaction } from "@/modules/creative/infrastructure/instagram-distribution-media";
import type { InstagramReviewSelection } from "../application/instagram-review-contract";
import type { DuplicateRiskAcknowledgement } from "../application/pilot-publication-risk-contract";
import type { PlacementSnapshot } from "../contracts";
import { snapshotDigest } from "../domain/approval";
import { PublishingError } from "../domain/errors";
import { prepareDuplicateRiskReview } from "./pilot-publication-duplicate-risk";
export const INSTAGRAM_REVIEW_CONTEXT_KEY = "_slowlane_instagram_reels_v1";
export const INSTAGRAM_TECHNICAL_CONTEXT_KEY =
  "_slowlane_instagram_technical_v1";
export function withoutInstagramReviewContext(
  snapshot: PlacementSnapshot,
): PlacementSnapshot {
  const options = { ...snapshot.providerOptions };
  delete options[INSTAGRAM_REVIEW_CONTEXT_KEY];
  return { ...snapshot, providerOptions: options };
}
export function instagramMaterialDigest(snapshot: PlacementSnapshot) {
  return snapshotDigest(withoutInstagramReviewContext(snapshot));
}
export async function prepareInstagramMaterialInTransaction(
  tx: AppTx,
  current: WorkspaceContext,
  snapshot: PlacementSnapshot,
  selection: InstagramReviewSelection,
  ack?: DuplicateRiskAcknowledgement,
  excludePlacementId?: string,
  preserveApprovedRisk = false,
) {
  if (
    snapshot.mode !== "instagram_reels" ||
    snapshot.audience !== "public" ||
    !snapshot.campaignId ||
    !snapshot.campaignBriefId ||
    !snapshot.campaignVersion ||
    snapshot.mediaContentType !== "video/mp4" ||
    !snapshot.assetVersion ||
    snapshot.disclosures.length !== 1 ||
    snapshot.disclosures[0] !== "synthetic_media" ||
    !snapshot.caption.split(/\s+/u).includes(selection.selectedHashtag)
  )
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "Instagram Reels requires an approved campaign, an existing selected caption hashtag, a supported immutable MP4 copy and its synthetic-media disclosure.",
    );
  const technical = await loadInstagramDistributionTechnicalFactsInTransaction(
    tx,
    { kind: "user", actor: current.actor, workspace: current },
    {
      creativeVersionId: snapshot.creativeVersionId,
      assetId: snapshot.mediaId,
      assetVersion: snapshot.assetVersion,
      approvalId: selection.derivedApprovalId,
    },
  );
  if (
    technical.mediaId !== snapshot.mediaId ||
    technical.assetVersion !== snapshot.assetVersion ||
    technical.sha256 !== snapshot.mediaSha256 ||
    technical.byteLength !== snapshot.mediaBytes
  )
    throw new PublishingError(
      "CONFLICT",
      "The approved Instagram-compatible media copy changed.",
    );
  const [approvedCaption] = await tx.execute(
    sql`SELECT a.caption FROM creative_instagram_copy_approvals d JOIN creative_annotation_revisions a ON a.workspace_id=d.workspace_id AND a.variant_id=d.creative_version_id AND a.id=d.annotation_revision_id WHERE d.workspace_id=${current.workspaceId}::uuid AND d.id=${selection.derivedApprovalId}::uuid AND d.creative_version_id=${snapshot.creativeVersionId}::uuid AND d.media_id=${snapshot.mediaId}::uuid AND d.approval_digest=creative_instagram_derived_approval_digest(d)`,
  );
  if (
    typeof approvedCaption?.caption !== "string" ||
    approvedCaption.caption.normalize("NFC") !==
      snapshot.caption.normalize("NFC")
  )
    throw new PublishingError(
      "CONFLICT",
      "Use the current caption explicitly approved with this new Instagram copy. Edit and approve its Creative annotation before requesting publication review.",
    );
  const clean = withoutInstagramReviewContext(snapshot);
  const prepared = {
    ...clean,
    providerOptions: {
      ...clean.providerOptions,
      [INSTAGRAM_TECHNICAL_CONTEXT_KEY]: canonicalJson({
        receiptId: technical.receiptId,
        technicalDigest: technical.technicalDigest,
        policy: technical.policy,
        distributionProtocol: "creative_instagram_derived_v1",
        approvalId: selection.derivedApprovalId,
      }),
    },
  };
  return {
    snapshot: preserveApprovedRisk
      ? prepared
      : await prepareDuplicateRiskReview(
          tx,
          current,
          prepared,
          ack,
          excludePlacementId,
        ),
    technical,
  };
}
