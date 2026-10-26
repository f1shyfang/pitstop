import { describe, expect, it, vi } from "vitest";
import type { ProviderResult } from "./providers/shared";
import { commitDiscoveredResearch } from "./worker-runtime";

const result: ProviderResult = {
  provider: "meta_ad_library",
  version: "v1",
  observations: [],
  outcome: "succeeded",
};

describe("worker runtime settlement routing", () => {
  it.each([
    ["no usage for valid zero results", [], 0],
    ["valid result without usage", [], 1],
    ["one reference without a metering proof", ["usage-1"], 1],
    ["multiple provider references", ["usage-1", "usage-2"], 1],
    ["multiple references for multiple results", ["usage-1", "usage-2"], 2],
    ["malformed usage reference", [""], 1],
    ["oversized usage reference", ["x".repeat(257)], 1],
  ])(
    "routes %s to unknown without financial settlement",
    async (_name, refs, resultCount) => {
      const unknown = vi.fn(async () => true);
      const saved = await commitDiscoveredResearch({
        async discover() {
          return {
            results: Array.from({ length: resultCount as number }, () => ({
              result,
            })),
            verifiedUsageReferences: refs as string[],
          };
        },
        commitUnknown: unknown,
      });
      expect(saved).toBe(true);
      expect(unknown).toHaveBeenCalledTimes(1);
    },
  );

  it("does not turn provider failure into an unknown-output commit", async () => {
    const unknown = vi.fn(async () => true);
    await expect(
      commitDiscoveredResearch({
        async discover() {
          throw new Error("provider failed");
        },
        commitUnknown: unknown,
      }),
    ).rejects.toThrow("provider failed");
    expect(unknown).not.toHaveBeenCalled();
  });
});
