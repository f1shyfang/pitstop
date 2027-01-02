import { DatasetError, type Intelligence } from "@repo/datasets";
import {
  connect,
  createDatasetIntelligence,
  DatasetService,
  DEFAULT_USD_LIMIT,
  databaseCorpusStore,
  localStore,
  s3Store,
} from "@repo/datasets-infrastructure";
import { datasetConfiguration } from "@repo/env/datasets";
import { env } from "@repo/env/server";

const instances = new Map<string, DatasetService>();
export function datasetService(
  useDirectConnection = false,
  options: { cleanupOnly?: boolean } = {},
) {
  const config = datasetConfiguration();
  const apiKey =
    config.provider === "mistral" ? config.mistralKey : config.openAiKey;
  if (config.enabled !== "true" && !options.cleanupOnly)
    throw new DatasetError(
      "DATASETS_DISABLED",
      503,
      "Dataset processing is not enabled on this deployment.",
    );
  if (config.storage === "s3" && !config.bucket)
    throw new DatasetError(
      "STORAGE_NOT_CONFIGURED",
      503,
      "Configure the private dataset bucket.",
    );
  const key = `${useDirectConnection}:${Boolean(options.cleanupOnly)}`;
  const cached = instances.get(key);
  if (cached) return cached;
  const storage =
    config.storage === "s3"
      ? s3Store({
          bucket: config.bucket as string,
          region: config.region,
          endpoint: config.endpoint,
        })
      : localStore(config.root);
  const unavailable = async (): Promise<never> => {
    throw new DatasetError(
      "AI_NOT_CONFIGURED",
      503,
      "Configure provider authentication and dataset model IDs.",
    );
  };
  let ai: Intelligence = {
    extract: unavailable,
    classify: unavailable,
    embed: unavailable,
  };
  const { db } = connect(
    useDirectConnection
      ? (env.DATABASE_URL_UNPOOLED ?? env.DATABASE_URL)
      : env.DATABASE_URL,
  );
  if (
    !options.cleanupOnly &&
    apiKey &&
    config.visionModel &&
    config.classificationModel &&
    config.embeddingModel
  ) {
    ai = createDatasetIntelligence({
      apiKey,
      provider: config.provider,
      openAiEmbeddingKey: config.openAiKey,
      visionId: config.visionModel,
      classificationId: config.classificationModel,
      embeddingId: config.embeddingModel,
      answerId: config.answerModel,
      enabled: true,
      spending: { db, ceilingMicrousd: DEFAULT_USD_LIMIT },
    });
  }
  const instance = new DatasetService(
    db,
    databaseCorpusStore(db, storage),
    ai,
    config.embeddingModel ?? "",
    options.cleanupOnly ? 0 : config.maxAiCalls,
  );
  instances.set(key, instance);
  return instance;
}
