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
  visionModel: optionalText,
  classificationModel: optionalText,
  embeddingModel: optionalText,
  answerModel: optionalText,
  maxAiCalls: z.coerce.number().int().min(0).max(100000).default(0),
});
export function datasetConfiguration() {
  return schema.parse({
    enabled: process.env.DATASETS_ENABLED,
    storage: process.env.DATASET_STORAGE,
    root: process.env.DATASET_STORAGE_ROOT,
    bucket: process.env.DATASET_S3_BUCKET,
    region: process.env.DATASET_S3_REGION,
    endpoint: process.env.DATASET_S3_ENDPOINT,
    openAiKey:
      process.env.DATASET_OPENAI_API_KEY?.trim() || process.env.OPENAI_API_KEY,
    visionModel: process.env.DATASET_VISION_MODEL,
    classificationModel: process.env.DATASET_CLASSIFICATION_MODEL,
    embeddingModel: process.env.DATASET_EMBEDDING_MODEL,
    answerModel:
      process.env.DATASET_ANSWER_MODEL ||
      process.env.DATASET_CLASSIFICATION_MODEL,
    maxAiCalls: process.env.DATASET_MAX_AI_CALLS,
  });
}
