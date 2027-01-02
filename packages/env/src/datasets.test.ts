import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { datasetConfiguration } from "./datasets";

beforeEach(() => {
  vi.stubEnv("MISTRAL_API_KEY", "");
  vi.stubEnv("DATASET_AI_PROVIDER", "");
});
afterEach(() => vi.unstubAllEnvs());
describe("dataset model configuration", () => {
  it("uses shared credentials and classification model when optional overrides are blank", () => {
    vi.stubEnv("DATASET_OPENAI_API_KEY", "");
    vi.stubEnv("OPENAI_API_KEY", "fixture/shared-key");
    vi.stubEnv("DATASET_ANSWER_MODEL", "");
    vi.stubEnv("DATASET_CLASSIFICATION_MODEL", "fixture/text-model");
    expect(datasetConfiguration()).toMatchObject({
      openAiKey: "fixture/shared-key",
      answerModel: "fixture/text-model",
    });
  });
  it("isolates an explicitly configured dataset key and answer model", () => {
    vi.stubEnv("DATASET_OPENAI_API_KEY", "fixture/dataset-key");
    vi.stubEnv("OPENAI_API_KEY", "fixture/shared-key");
    vi.stubEnv("DATASET_ANSWER_MODEL", "fixture/answer-model");
    expect(datasetConfiguration()).toMatchObject({
      openAiKey: "fixture/dataset-key",
      answerModel: "fixture/answer-model",
    });
  });
});

it("uses Mistral for all dataset tasks without an OpenAI key", () => {
  vi.stubEnv("MISTRAL_API_KEY", " fixture/mistral ");
  vi.stubEnv("OPENAI_API_KEY", "");
  vi.stubEnv("DATASET_OPENAI_API_KEY", "");
  vi.stubEnv("DATASET_EMBEDDING_MODEL", "text-embedding-3-small");
  vi.stubEnv("DATASET_CLASSIFICATION_MODEL", "gpt-6-luna");
  expect(datasetConfiguration()).toMatchObject({
    provider: "mistral",
    mistralKey: "fixture/mistral",
    embeddingModel: "mistral-embed",
    visionModel: "mistral-small-2603",
    classificationModel: "mistral-small-2603",
    answerModel: "mistral-small-2603",
  });
});
it("preserves a configured OpenAI index and respects explicit provider selection", () => {
  vi.stubEnv("MISTRAL_API_KEY", "fixture/mistral");
  vi.stubEnv("OPENAI_API_KEY", "fixture/shared");
  vi.stubEnv("DATASET_EMBEDDING_MODEL", "text-embedding-3-small");
  expect(datasetConfiguration()).toMatchObject({
    provider: "mistral",
    embeddingModel: "text-embedding-3-small",
  });
  vi.stubEnv("DATASET_AI_PROVIDER", "openai");
  expect(datasetConfiguration().provider).toBe("openai");
});
