import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  openTikTokPublicationLocator,
  sealTikTokPublicationLocator,
} from "./tiktok-publication-secret";

const binding = {
    workspaceId: "owned-workspace",
    operationId: "original-operation",
    snapshotDigest: "a".repeat(64),
  },
  value = {
    publishId: "original-publish",
    sourceTokenDigest: "b".repeat(64),
    sourceExpiresAtMs: Date.now() + 900000,
  };
describe("original TikTok pull-operation secret binding", () => {
  it("uses the retained original key and rejects operation/workspace/snapshot substitution", async () => {
    const old = randomBytes(32),
      fresh = randomBytes(32),
      keys = {
        getKey: async (id: string) =>
          id === "old" ? old : id === "fresh" ? fresh : null,
      };
    const sealed = await sealTikTokPublicationLocator(
      keys,
      "old",
      binding,
      value,
    );
    expect(Buffer.from(sealed).toString("utf8")).not.toContain("secret");
    expect(
      await openTikTokPublicationLocator(keys, "old", binding, sealed),
    ).toEqual(value);
    for (const change of [
      { workspaceId: "foreign" },
      { operationId: "foreign" },
      { snapshotDigest: "b".repeat(64) },
    ])
      await expect(
        openTikTokPublicationLocator(
          keys,
          "old",
          { ...binding, ...change },
          sealed,
        ),
      ).rejects.toThrow();
    await expect(
      openTikTokPublicationLocator(keys, "fresh", binding, sealed),
    ).rejects.toThrow();
    await expect(
      openTikTokPublicationLocator(
        { getKey: async () => null },
        "old",
        binding,
        sealed,
      ),
    ).rejects.toThrow("tiktok_original_key_unavailable");
  });
  it("rejects malformed original pull proof and envelopes before sealing", async () => {
    const keys = { getKey: async () => randomBytes(32) };
    await expect(
      sealTikTokPublicationLocator(keys, "old", binding, {
        ...value,
        sourceTokenDigest: "invalid",
      }),
    ).rejects.toThrow("Invalid");
    await expect(
      openTikTokPublicationLocator(keys, "old", binding, new Uint8Array(28)),
    ).rejects.toThrow("tiktok_original_locator_unavailable");
  });
});
