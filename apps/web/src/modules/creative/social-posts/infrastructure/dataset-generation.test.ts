import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type { SocialDispatchAccess } from "../application/ports";
import { createSocialDatasetGeneration } from "./dataset-generation";

const access: SocialDispatchAccess = {
  workspaceId: "app",
  actorId: "actor",
  operationId: "operation",
  datasetWorkspaceId: "dataset",
  bindingVersion: 1,
  membershipVersion: 1,
  permission: "generate",
};
const selection = {
  platform: "x",
  subject: { brandId: "brand", productId: null, speakerId: null },
} as const;
const adapter = createSocialDatasetGeneration({
  embeddingServedId: "approved",
  dimensions: 3,
});
const execute = vi.fn();
const tx = { execute } as unknown as AppTx;
describe("social Dataset admission", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });
  it.each([
    ["false", "approved", "10"],
    ["true", "different", "10"],
    ["true", "approved", "0"],
    ["true", "approved", "-1"],
  ])(
    "fails closed before retrieving sources for enabled=%s model=%s allowance=%s",
    async (enabled, model, limit) => {
      vi.stubEnv("DATASETS_ENABLED", enabled);
      vi.stubEnv("DATASET_EMBEDDING_MODEL", model);
      vi.stubEnv("DATASET_MAX_AI_CALLS", limit);
      expect(await adapter.canRetrieve(tx, access, selection)).toBe(false);
      expect(execute).not.toHaveBeenCalled();
    },
  );
  it("rejects an incompatible embedding before any query", async () => {
    vi.stubEnv("DATASETS_ENABLED", "true");
    vi.stubEnv("DATASET_EMBEDDING_MODEL", "approved");
    vi.stubEnv("DATASET_MAX_AI_CALLS", "1");
    for (const [servedModelId, vector] of [
      ["other", [1, 0, 0]],
      ["approved", [1]],
    ] as const) {
      await expect(
        adapter.rank(tx, access, "x", {
          query: "hello",
          vector: [...vector],
          servedModelId,
        }),
      ).rejects.toMatchObject({ code: "MODEL_POLICY_UNAVAILABLE" });
    }
    expect(execute).not.toHaveBeenCalled();
  });
  it("stops before reading any source when the membership fence fails", async () => {
    execute.mockResolvedValue([]);
    await expect(
      adapter.reload(tx, access, "x", [
        { id: "post", revision: "r", contentHash: "h", permissionVersion: "v" },
      ]),
    ).rejects.toMatchObject({ code: "SOURCE_QUARANTINED" });
    expect(execute).toHaveBeenCalledTimes(1);
  });
});
