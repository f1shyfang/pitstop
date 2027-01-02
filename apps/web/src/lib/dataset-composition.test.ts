import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@repo/env/server", () => ({
  env: {
    DATABASE_URL: "postgres://test:test@127.0.0.1:1/review",
    DATABASE_URL_UNPOOLED: "postgres://test:test@127.0.0.1:1/direct",
  },
}));
vi.mock("@repo/datasets-infrastructure", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@repo/datasets-infrastructure")>()),
  connect: vi.fn(() => ({ db: {} })),
}));

import { connect } from "@repo/datasets-infrastructure";
import { datasetService } from "./dataset-composition";

afterEach(() => vi.unstubAllEnvs());
describe("dataset cleanup composition", () => {
  it("starts cleanup while disabled without enabling web access or external AI", async () => {
    vi.stubEnv("DATASETS_ENABLED", "false");
    vi.stubEnv("DATASET_STORAGE", "local");
    vi.stubEnv("DATASET_MAX_AI_CALLS", "100");
    vi.stubEnv("DATASET_VISION_MODEL", "test/vision");
    vi.stubEnv("DATASET_CLASSIFICATION_MODEL", "test/classify");
    vi.stubEnv("DATASET_EMBEDDING_MODEL", "test/embed");
    vi.stubEnv("OPENAI_API_KEY", "test-key");
    expect(() => datasetService(true)).toThrowError(
      expect.objectContaining({ code: "DATASETS_DISABLED" }),
    );
    const cleanup = datasetService(true, { cleanupOnly: true });
    expect(connect).toHaveBeenCalledWith(
      "postgres://test:test@127.0.0.1:1/direct",
    );
    expect(cleanup.callLimit).toBe(0);
    await expect(cleanup.ai.embed("text")).rejects.toMatchObject({
      code: "AI_NOT_CONFIGURED",
    });
    expect(() => datasetService()).toThrowError(
      expect.objectContaining({ code: "DATASETS_DISABLED" }),
    );
    expect(() => datasetService(true)).toThrowError(
      expect.objectContaining({ code: "DATASETS_DISABLED" }),
    );
    expect(datasetService(true, { cleanupOnly: true })).toBe(cleanup);
    vi.stubEnv("DATASETS_ENABLED", "true");
    const normal = datasetService(true);
    expect(normal).not.toBe(cleanup);
    expect(normal.callLimit).toBe(100);
    vi.stubEnv("DATASETS_ENABLED", "false");
    expect(() => datasetService(true)).toThrowError(
      expect.objectContaining({ code: "DATASETS_DISABLED" }),
    );
  });
});

it("composes metered Mistral for the web library with only its key", async () => {
  vi.stubEnv("DATASETS_ENABLED", "true");
  vi.stubEnv("DATASET_STORAGE", "local");
  vi.stubEnv("DATASET_AI_PROVIDER", "");
  vi.stubEnv("MISTRAL_API_KEY", "fixture-mistral");
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubEnv("DATASET_OPENAI_API_KEY", "");
  vi.stubEnv("DATASET_EMBEDDING_MODEL", "text-embedding-3-small");
  const service = datasetService();
  expect(service.embeddingModel).toBe("mistral-embed");
  expect(service.ai.pricingProvider).toBe("mistral");
  expect(service.ai.forWorkspace).toBeTypeOf("function");
  await expect(service.ai.planChat?.("hello")).rejects.toThrow();
});
