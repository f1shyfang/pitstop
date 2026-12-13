import { createHash } from "node:crypto";
import type { PlacementSnapshot, PublishingMode } from "../contracts";
import { PublishingError } from "./errors";

export function supportsDistributionRevisionMode(
  mode: PublishingMode,
): boolean {
  return mode === "youtube_shorts" || mode === "tiktok_direct";
}

export function canonicalSnapshot(snapshot: PlacementSnapshot): string {
  const hasRevision = snapshot.distributionRevisionId !== undefined;
  const hasDigest = snapshot.distributionContentDigest !== undefined;
  if (
    hasRevision !== hasDigest ||
    (hasRevision &&
      (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        snapshot.distributionRevisionId ?? "",
      ) ||
        !/^[0-9a-f]{64}$/.test(snapshot.distributionContentDigest ?? "") ||
        !supportsDistributionRevisionMode(snapshot.mode)))
  )
    throw new PublishingError(
      "CONFLICT",
      "Distribution content revision binding is invalid.",
    );
  return JSON.stringify({
    creativeVersionId: snapshot.creativeVersionId,
    mediaId: snapshot.mediaId,
    mediaSha256: snapshot.mediaSha256.toLowerCase(),
    mediaBytes: snapshot.mediaBytes,
    mediaContentType: snapshot.mediaContentType,
    accountId: snapshot.accountId,
    mode: snapshot.mode,
    caption: hasRevision ? snapshot.caption : snapshot.caption.normalize("NFC"),
    audience: snapshot.audience,
    disclosures: [...new Set(snapshot.disclosures)].sort(),
    disclosurePolicyRevision: snapshot.disclosurePolicyRevision,
    sourceRevision: snapshot.sourceRevision,
    providerOptions: Object.fromEntries(
      Object.entries(snapshot.providerOptions).sort(([a], [b]) =>
        a.localeCompare(b),
      ),
    ),
    scheduledAt: new Date(snapshot.scheduledAt).toISOString(),
    timeZone: snapshot.timeZone,
    chosenOffset: snapshot.chosenOffset,
    assetVersion: snapshot.assetVersion,
    immutableObjectVersion: snapshot.immutableObjectVersion,
    executionApprovalId: snapshot.executionApprovalId,
    provenanceSourceId: snapshot.provenanceSourceId,
    provenanceApprovalDigest: snapshot.provenanceApprovalDigest,
    accountSourceVersion: snapshot.accountSourceVersion,
    campaignId: snapshot.campaignId,
    campaignVersion: snapshot.campaignVersion,
    campaignBriefId: snapshot.campaignBriefId,
    ...(snapshot.distributionRevisionId !== undefined ||
    snapshot.distributionContentDigest !== undefined
      ? {
          distributionRevisionId: snapshot.distributionRevisionId,
          distributionContentDigest: snapshot.distributionContentDigest,
        }
      : {}),
  });
}

export function snapshotDigest(snapshot: PlacementSnapshot): string {
  return createHash("sha256").update(canonicalSnapshot(snapshot)).digest("hex");
}

export function assertPlacementCanBeApproved(
  snapshot: PlacementSnapshot,
): void {
  if (snapshot.audience === "inbox_user_choice") {
    if (snapshot.mode !== "tiktok_inbox")
      throw new PublishingError(
        "VALIDATION_ERROR",
        "Inbox audience is only valid for TikTok inbox handoff.",
      );
    return;
  }
  if (snapshot.audience !== "public")
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Direct publishing requires an explicitly public audience.",
    );
}

export function assertApprovalMatches(
  approvedDigest: string | null,
  current: PlacementSnapshot,
): void {
  if (!approvedDigest || approvedDigest !== snapshotDigest(current))
    throw new PublishingError(
      "CONFLICT",
      "Placement changed after approval. Review and approve it again.",
    );
}
