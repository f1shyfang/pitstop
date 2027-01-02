import { beforeEach, describe, expect, it, vi } from "vitest";
import { reindexCorpus } from "../scripts/dataset-reindex-corpus";

const mocks = vi.hoisted(() => ({
  stats: vi.fn(),
  index: vi.fn(),
  service: vi.fn(),
  config: vi.fn(),
}));
vi.mock("@repo/datasets-infrastructure", () => ({
  corpusStats: mocks.stats,
  indexCorpus: mocks.index,
  embeddingBatchLimit: (model: string) => (model === "mistral-embed" ? 32 : 64),
}));
vi.mock("@repo/env/datasets", () => ({ datasetConfiguration: mocks.config }));
vi.mock("../src/lib/dataset-composition", () => ({
  datasetService: mocks.service,
}));

const actor = "user_operator";
const workspace = "10000000-0000-4000-8000-000000000001";
const source = "10000000-0000-4000-8000-000000000002";
const args = ["--actor", actor, "--workspace", workspace, "--source", source];
const config = {
  provider: "mistral",
  mistralKey: "synthetic-secret",
  enabled: "true",
  embeddingModel: "mistral-embed",
};
const service = {
  embeddingModel: config.embeddingModel,
  ai: { pricingProvider: "mistral" },
};
const stats = {
  eligible: 37,
  indexed: 4,
  callLimit: 50,
  callsUsed: 12,
  sourceRef: "private-ref",
};

describe("existing Mistral corpus reindex", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.config.mockReturnValue(config);
    mocks.service.mockReturnValue(service);
    mocks.stats.mockResolvedValue(stats);
  });
  it("previews counts without exposing content or claiming work", async () => {
    expect(await reindexCorpus(args)).toEqual({
      mode: "dry-run",
      workspace,
      source,
      model: "mistral-embed",
      before: {
        eligible: 37,
        indexed: 4,
        pending: 33,
        estimatedBatches: 2,
        callsRemaining: 38,
      },
    });
    expect(mocks.service).toHaveBeenCalledWith(true);
    expect(mocks.stats).toHaveBeenCalledWith(service, actor, workspace, source);
    expect(mocks.index).not.toHaveBeenCalled();
  });
  it("delegates admission, spending and leases to indexCorpus and reads back the result", async () => {
    mocks.stats
      .mockResolvedValueOnce(stats)
      .mockResolvedValueOnce({ ...stats, indexed: 37 });
    mocks.index.mockResolvedValue({ indexed: 33, batches: 2 });
    expect(await reindexCorpus([...args, "--admit"])).toMatchObject({
      mode: "admitted",
      result: { indexed: 33, batches: 2 },
      after: { pending: 0 },
    });
    expect(mocks.index).toHaveBeenCalledExactlyOnceWith(
      service,
      actor,
      workspace,
      source,
      expect.any(AbortSignal),
    );
  });
  it.each([
    { enabled: "false" },
    { provider: "openai" },
    { mistralKey: undefined },
    { embeddingModel: "text-embedding-3-small" },
  ])("blocks incompatible settings %j", async (override) => {
    mocks.config.mockReturnValue({ ...config, ...override });
    await expect(reindexCorpus([...args, "--admit"])).rejects.toMatchObject({
      code: "MISTRAL_INDEX_NOT_CONFIGURED",
    });
    expect(mocks.service).not.toHaveBeenCalled();
  });
  it("rejects a mismatched cached service before accessing the corpus", async () => {
    mocks.service.mockReturnValue({
      ...service,
      embeddingModel: "text-embedding-3-small",
    });
    await expect(reindexCorpus([...args, "--admit"])).rejects.toMatchObject({
      code: "MISTRAL_INDEX_NOT_CONFIGURED",
    });
    expect(mocks.stats).not.toHaveBeenCalled();
  });
  it("rejects malformed scope and ambiguous consent before loading configuration", async () => {
    for (const invalid of [
      args.slice(0, -2),
      [...args.slice(0, -1), "invalid"],
      [...args, "--admit=false"],
    ]) {
      await expect(reindexCorpus(invalid)).rejects.toThrow();
    }
    expect(mocks.config).not.toHaveBeenCalled();
  });
  it("propagates denied admission without retrying", async () => {
    mocks.index.mockRejectedValue(new Error("CORPUS_UNAVAILABLE"));
    await expect(reindexCorpus([...args, "--admit"])).rejects.toThrow(
      "CORPUS_UNAVAILABLE",
    );
    expect(mocks.index).toHaveBeenCalledTimes(1);
    expect(mocks.stats).toHaveBeenCalledTimes(1);
  });
});
