import { createHash } from "node:crypto";
import type { PlacementSnapshot } from "../contracts";
import { PublishingError } from "./errors";

export function canonicalSnapshot(snapshot: PlacementSnapshot): string {
  return JSON.stringify({
    creativeVersionId: snapshot.creativeVersionId,
    mediaId: snapshot.mediaId,
    mediaSha256: snapshot.mediaSha256.toLowerCase(),
    accountId: snapshot.accountId,
    mode: snapshot.mode,
    caption: snapshot.caption.normalize("NFC"),
    audience: snapshot.audience,
    disclosures: [...new Set(snapshot.disclosures)].sort(),
    scheduledAt: new Date(snapshot.scheduledAt).toISOString(),
    timeZone: snapshot.timeZone,
  });
}

export function snapshotDigest(snapshot: PlacementSnapshot): string {
  return createHash("sha256").update(canonicalSnapshot(snapshot)).digest("hex");
}

export function assertPlacementCanBeApproved(snapshot: PlacementSnapshot): void {
  if (snapshot.audience === "inbox_user_choice") {
    if (snapshot.mode !== "tiktok_inbox")
      throw new PublishingError("VALIDATION_ERROR", "Inbox audience is only valid for TikTok inbox handoff.");
    return;
  }
  if (snapshot.audience !== "public")
    throw new PublishingError("VALIDATION_ERROR", "Direct publishing requires an explicitly public audience.");
}

export function assertApprovalMatches(
  approvedDigest: string | null,
  current: PlacementSnapshot,
): void {
  if (!approvedDigest || approvedDigest !== snapshotDigest(current))
    throw new PublishingError("CONFLICT", "Placement changed after approval. Review and approve it again.");
}
