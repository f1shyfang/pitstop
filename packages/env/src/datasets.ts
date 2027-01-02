import { z } from "zod";

const optionalText = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);
const schema = z.object({
  enabled: z.enum(["true", "false"]).default("false"),
  storage: z.enum(["local", "s3"]).default("local"),
  root: z.string().default(".dataset-storage"),
  bucket: optionalText,
  region: z.string().default("us-east-1"),
  endpoint: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.url().optional(),
  ),
  openAiKey: optionalText,
  mistralKey: optionalText,
  provider: z.enum(["openai", "mistral"]),
  visionModel: optionalText,
  classificationModel: optionalText,
  embeddingModel: optionalText,
  answerModel: optionalText,
  maxAiCalls: z.coerce.number().int().min(0).max(100000).default(0),
});
function datasetCredentials(env: NodeJS.ProcessEnv) {
  const mistralKey = env.MISTRAL_API_KEY?.trim();
  const openAiKey =
    env.DATASET_OPENAI_API_KEY?.trim() || env.OPENAI_API_KEY?.trim();
  const provider =
    env.DATASET_AI_PROVIDER?.trim() || (mistralKey ? "mistral" : "openai");
  return { provider, mistralKey, openAiKey };
}

export function datasetEmbeddingModel(env: NodeJS.ProcessEnv = process.env) {
  const { provider, openAiKey } = datasetCredentials(env);
  // Keep an explicitly configured OpenAI index usable when that key is present.
  // Never label Mistral vectors as belonging to an OpenAI embedding space.
  const embeddingModel = env.DATASET_EMBEDDING_MODEL?.trim();
  const retainIndex = openAiKey && embeddingModel === "text-embedding-3-small";
  return provider === "mistral" && !retainIndex
    ? "mistral-embed"
    : embeddingModel;
}

export function datasetConfiguration() {
  const { provider, mistralKey, openAiKey } = datasetCredentials(process.env);
  const useMistral = provider === "mistral";
  return schema.parse({
    provider,
    mistralKey,
    openAiKey,
    enabled: process.env.DATASETS_ENABLED,
    storage: process.env.DATASET_STORAGE,
    root: process.env.DATASET_STORAGE_ROOT,
    bucket: process.env.DATASET_S3_BUCKET,
    region: process.env.DATASET_S3_REGION,
    endpoint: process.env.DATASET_S3_ENDPOINT,
    visionModel: useMistral
      ? "mistral-small-2603"
      : process.env.DATASET_VISION_MODEL,
    classificationModel: useMistral
      ? "mistral-small-2603"
      : process.env.DATASET_CLASSIFICATION_MODEL,
    embeddingModel: datasetEmbeddingModel(),
    answerModel: useMistral
      ? "mistral-small-2603"
      : process.env.DATASET_ANSWER_MODEL ||
        process.env.DATASET_CLASSIFICATION_MODEL,
    maxAiCalls: process.env.DATASET_MAX_AI_CALLS,
  });
}
