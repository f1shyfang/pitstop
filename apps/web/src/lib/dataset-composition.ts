import { DatasetError, type Intelligence } from "@repo/datasets";
import {
  connect,
  createIntelligence,
  DatasetService,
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
      "Configure AI Gateway authentication and dataset model IDs.",
    );
  };
  let ai: Intelligence = {
    extract: unavailable,
    classify: unavailable,
    embed: unavailable,
  };
  if (
    !options.cleanupOnly &&
    config.visionModel &&
    config.classificationModel &&
    config.embeddingModel
  ) {
    ai = createIntelligence({
      vision: config.visionModel,
      classification: config.classificationModel,
      embedding: config.embeddingModel,
      visionId: config.visionModel,
      classificationId: config.classificationModel,
      embeddingId: config.embeddingModel,
      enabled: Boolean(config.gatewayKey || config.oidcToken),
    });
  }
  const instance = new DatasetService(
    connect(
      useDirectConnection
        ? (env.DATABASE_URL_UNPOOLED ?? env.DATABASE_URL)
        : env.DATABASE_URL,
    ).db,
    storage,
    ai,
    config.embeddingModel ?? "",
    options.cleanupOnly ? 0 : config.maxAiCalls,
  );
  instances.set(key, instance);
  return instance;
}
