import { describe, expect, it } from "vitest";
import { assertApprovalMatches, snapshotDigest } from "../domain/approval";
import { canAutomationExecute } from "../domain/policy";

const base = {
  creativeVersionId: "version-1",
  mediaId: "media-1",
  mediaSha256: "b".repeat(64),
  mediaBytes: 5_000_000,
  mediaContentType: "video/mp4",
  accountId: "account-1",
  mode: "tiktok_direct" as const,
  caption: "A reviewed caption",
  audience: "public" as const,
  disclosures: ["ai_generated"],
  disclosurePolicyRevision: 3,
  sourceRevision: 4,
  providerOptions: {
    privacyLevel: "PUBLIC_TO_EVERYONE",
    disableDuet: true,
    disableStitch: true,
  },
  scheduledAt: "2026-12-01T12:00:00.000Z",
  timeZone: "Australia/Sydney",
  chosenOffset: "+11:00",
};

describe("human placement approval is the authorization unit", () => {
  it("invalidates approval for each provider-affecting placement field", () => {
    const digest = snapshotDigest(base);
    const changed = [
      { ...base, creativeVersionId: "version-2" },
      { ...base, mediaId: "media-2" },
      { ...base, mediaSha256: "c".repeat(64) },
      { ...base, accountId: "account-2" },
      { ...base, mode: "tiktok_inbox" as const },
      { ...base, caption: "Changed caption" },
      { ...base, audience: "private" as const },
      { ...base, disclosures: ["ai_generated", "commercial"] },
      { ...base, scheduledAt: "2026-12-02T12:00:00.000Z" },
      { ...base, timeZone: "UTC" },
      {
        ...base,
        providerOptions: { ...base.providerOptions, disableDuet: false },
      },
      { ...base, sourceRevision: 5 },
      { ...base, disclosurePolicyRevision: 4 },
      { ...base, chosenOffset: "+10:00" },
    ];
    expect(
      changed.every((snapshot) => snapshotDigest(snapshot) !== digest),
    ).toBe(true);
    expect(() => assertApprovalMatches(digest, changed[0] ?? base)).toThrow();
  });

  it("requires the independently approved snapshot even when automation is enabled", () => {
    const digest = snapshotDigest(base);
    expect(
      canAutomationExecute({
        enabled: true,
        approvedDigest: digest,
        snapshotDigest: digest,
        allowanceAvailable: true,
      }),
    ).toBe(true);
    expect(
      canAutomationExecute({
        enabled: true,
        approvedDigest: digest,
        snapshotDigest: snapshotDigest({ ...base, caption: "changed" }),
        allowanceAvailable: true,
      }),
    ).toBe(false);
    expect(
      canAutomationExecute({
        enabled: true,
        approvedDigest: digest,
        snapshotDigest: digest,
        allowanceAvailable: false,
      }),
    ).toBe(false);
  });
});
