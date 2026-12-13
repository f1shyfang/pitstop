import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { PlacementSnapshot } from "../contracts";
import { canonicalSnapshot, snapshotDigest } from "./approval";

const legacy: PlacementSnapshot = {
  creativeVersionId: "creative",
  mediaId: "media",
  mediaSha256: "A".repeat(64),
  mediaBytes: 42,
  mediaContentType: "video/mp4",
  accountId: "account",
  mode: "youtube_shorts",
  caption: "e\u0301",
  audience: "public",
  disclosures: ["z", "a", "z"],
  disclosurePolicyRevision: 1,
  sourceRevision: 1,
  providerOptions: { z: false, a: true },
  scheduledAt: "2026-12-12T00:00:00Z",
  timeZone: "UTC",
  chosenOffset: "+00:00",
};
const pair = {
  distributionRevisionId: "10000000-0000-4000-8000-000000000001",
  distributionContentDigest: "b".repeat(64),
};
describe("distribution snapshot canonical binding", () => {
  it("preserves exact legacy bytes and digest without new null fields", () => {
    const expected =
      '{"creativeVersionId":"creative","mediaId":"media","mediaSha256":"' +
      "a".repeat(64) +
      '","mediaBytes":42,"mediaContentType":"video/mp4","accountId":"account","mode":"youtube_shorts","caption":"é","audience":"public","disclosures":["a","z"],"disclosurePolicyRevision":1,"sourceRevision":1,"providerOptions":{"a":true,"z":false},"scheduledAt":"2026-12-12T00:00:00.000Z","timeZone":"UTC","chosenOffset":"+00:00"}';
    expect(canonicalSnapshot(legacy)).toBe(expected);
    expect(snapshotDigest(legacy)).toBe(
      createHash("sha256").update(expected).digest("hex"),
    );
  });
  it("binds exact selected caption bytes and both identity fields", () => {
    const selected = { ...legacy, ...pair };
    expect(JSON.parse(canonicalSnapshot(selected)).caption).toBe("e\u0301");
    expect(snapshotDigest(selected)).not.toBe(
      snapshotDigest({ ...selected, caption: "é" }),
    );
    expect(snapshotDigest(selected)).not.toBe(
      snapshotDigest({
        ...selected,
        distributionContentDigest: "c".repeat(64),
      }),
    );
  });
  it("binds TikTok Direct to the exact revision caption bytes without changing legacy TikTok snapshots", () => {
    const selected = { ...legacy, ...pair, mode: "tiktok_direct" as const };
    const serialized = canonicalSnapshot(selected);
    expect(JSON.parse(serialized)).toMatchObject({
      mode: "tiktok_direct",
      caption: "e\u0301",
      ...pair,
    });
    expect(snapshotDigest(selected)).not.toBe(
      snapshotDigest({ ...selected, caption: "é" }),
    );
    const oldTikTok = canonicalSnapshot({ ...legacy, mode: "tiktok_direct" });
    expect(oldTikTok).toBe(
      canonicalSnapshot(legacy).replace('"youtube_shorts"', '"tiktok_direct"'),
    );
  });
  it("rejects partial, malformed and unsupported bindings", () => {
    for (const extra of [
      { distributionRevisionId: pair.distributionRevisionId },
      { distributionContentDigest: pair.distributionContentDigest },
      { ...pair, distributionContentDigest: "bad" },
      { ...pair, mode: "instagram_reels" },
      { ...pair, mode: "tiktok_inbox" },
      { ...pair, mode: "linkedin_video" },
      { ...pair, distributionRevisionId: null },
    ])
      expect(() =>
        canonicalSnapshot({ ...legacy, ...extra } as PlacementSnapshot),
      ).toThrow("binding");
  });
});
