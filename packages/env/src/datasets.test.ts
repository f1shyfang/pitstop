import { afterEach, describe, expect, it, vi } from "vitest";
import { datasetConfiguration } from "./datasets";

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
