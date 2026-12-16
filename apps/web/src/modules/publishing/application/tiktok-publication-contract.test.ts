import { describe, expect, it } from "vitest";
import {
  assertTikTokCreatorConsent,
  type TikTokCreatorInfo,
  tiktokDirectConsentSchema,
  tiktokStatusReceiptSchema,
} from "./tiktok-publication-contract";

const creator: TikTokCreatorInfo = {
  username: "actual_creator",
  nickname: "Actual creator",
  privacyLevelOptions: ["PUBLIC_TO_EVERYONE"],
  commentDisabled: false,
  duetDisabled: true,
  stitchDisabled: false,
  maxVideoPostDurationSec: 60,
};
const consent = {
  creatorReceiptId: "3b28e95e-0dd5-4beb-bdb8-6c25085dfc9c",
  creatorReceiptDigest: "a".repeat(64),
  privacyLevel: "PUBLIC_TO_EVERYONE" as const,
  allowComment: false,
  allowDuet: false,
  allowStitch: false,
  commercialContent: false,
  brandOrganic: false,
  brandContent: false,
  musicUsageConfirmed: true as const,
  brandedContentTermsConfirmed: false,
};
describe("TikTok direct explicit consent and exact read contracts", () => {
  it("has no audience, interaction or terms defaults", () => {
    expect(tiktokDirectConsentSchema.parse(consent)).toEqual(consent);
    for (const key of Object.keys(consent)) {
      const missing = { ...consent } as Record<string, unknown>;
      delete missing[key];
      expect(tiktokDirectConsentSchema.safeParse(missing).success).toBe(false);
    }
  });
  it("requires actual creator public option, duration and interaction eligibility", () => {
    expect(() =>
      assertTikTokCreatorConsent(creator, consent, 60_000),
    ).not.toThrow();
    for (const duration of [null, NaN, Infinity, 0, 60_001, 1.5])
      expect(() =>
        assertTikTokCreatorConsent(creator, consent, duration as number),
      ).toThrow("tiktok_video_duration_unavailable");
    expect(() =>
      assertTikTokCreatorConsent(
        { ...creator, privacyLevelOptions: ["SELF_ONLY"] },
        consent,
        1000,
      ),
    ).toThrow("tiktok_public_privacy_unavailable");
    expect(() =>
      assertTikTokCreatorConsent(
        creator,
        { ...consent, allowDuet: true },
        1000,
      ),
    ).toThrow("tiktok_interaction_permission_changed");
  });
  it("binds genuine commercial choices and explicit branded-content acknowledgement", () => {
    for (const change of [
      { commercialContent: true },
      { brandOrganic: true },
      { commercialContent: true, brandContent: true },
    ])
      expect(
        tiktokDirectConsentSchema.safeParse({ ...consent, ...change }).success,
      ).toBe(false);
    expect(
      tiktokDirectConsentSchema.safeParse({
        ...consent,
        commercialContent: true,
        brandContent: true,
        brandedContentTermsConfirmed: true,
      }).success,
    ).toBe(true);
  });
  it("preserves all lossless public IDs and keeps absent public evidence distinct", () => {
    const receipt = {
      protocol: "tiktok_direct_status_v1",
      publishId: "exact-original",
      status: "PUBLISH_COMPLETE",
      uploadedBytes: 50,
      downloadedBytes: null,
      publicIds: ["9007199254740993", "9007199254740995"],
      failureReason: null,
    };
    expect(tiktokStatusReceiptSchema.parse(receipt).publicIds).toEqual(
      receipt.publicIds,
    );
    expect(
      tiktokStatusReceiptSchema.safeParse({
        ...receipt,
        status: "PROCESSING_UPLOAD",
      }).success,
    ).toBe(false);
    expect(
      tiktokStatusReceiptSchema.safeParse({
        ...receipt,
        publicIds: [Number("9007199254740993")],
      }).success,
    ).toBe(false);
    expect(
      tiktokStatusReceiptSchema.safeParse({ ...receipt, publicIds: ["1", "1"] })
        .success,
    ).toBe(false);
    expect(
      tiktokStatusReceiptSchema.parse({ ...receipt, publicIds: [] }).publicIds,
    ).toEqual([]);
  });
});
