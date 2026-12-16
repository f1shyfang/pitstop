import { expect, it } from "vitest";
import { publicInstagramReviewResponse } from "./instagram-review-response";

it("projects only actual safe review fields and strips secret/proof/object references recursively", () => {
  const id = "10000000-0000-4000-8000-000000000001";
  const response = publicInstagramReviewResponse({
    placementId: id,
    revision: 1,
    digest: "a".repeat(64),
    expiresAt: "2026-11-17T00:00:00.123456Z",
    accountLabel: "Actual account",
    credentialId: id,
    sessionHash: "private",
    fence: 1,
    snapshot: {
      creativeVersionId: id,
      mediaId: id,
      assetVersion: "1",
      mediaContentType: "video/mp4",
      mediaBytes: 40,
      accountId: id,
      mode: "instagram_reels",
      caption: "Approved #Campaign",
      audience: "public",
      disclosures: ["synthetic_media"],
      providerOptions: {
        shareToFeed: true,
        _slowlane_instagram_reels_v1: "private",
        userAccessToken: "private",
      },
      scheduledAt: "2026-11-17T01:00:00Z",
      timeZone: "UTC",
      chosenOffset: "+00:00",
      campaignId: id,
      immutableObjectVersion: "private",
      executionApprovalId: id,
      provenanceApprovalDigest: "private",
      accountSourceVersion: "private",
    },
  });
  expect(response.snapshot.providerOptions).toEqual({ shareToFeed: true });
  expect(JSON.stringify(response)).not.toContain("private");
  expect(Object.keys(response)).toEqual([
    "placementId",
    "revision",
    "digest",
    "expiresAt",
    "accountLabel",
    "snapshot",
  ]);
  expect(response.snapshot).not.toHaveProperty("executionApprovalId");
});
