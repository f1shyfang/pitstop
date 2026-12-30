import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { parseCorpus } from "@repo/datasets/corpus";
import {
  assertPricedEmbedding,
  connect,
  corpusId,
  corpusStats,
  createDatasetIntelligence,
  DatasetService,
  DEFAULT_USD_LIMIT,
  digest,
  embeddingBatchLimit,
  importCorpus,
  indexCorpus,
  localStore,
  s3Store,
} from "@repo/datasets-infrastructure";
import { datasetConfiguration } from "@repo/env/datasets";

const { values } = parseArgs({
  options: {
    file: { type: "string" },
    actor: { type: "string" },
    workspace: { type: "string" },
    "create-workspace": { type: "string" },
    key: { type: "string", default: "x-posts-complete-v1" },
    "source-ref": { type: "string" },
    declaration: { type: "string" },
    admit: { type: "boolean", default: false },
    receipt: { type: "string" },
  },
});
if (!values.file)
  throw new Error(
    "Supply --file <corpus.jsonl>. Default mode only validates and reports planned work.",
  );
const text = await readFile(values.file, "utf8"),
  records = parseCorpus(text);
const config = datasetConfiguration();
const apiKey =
  config.provider === "mistral" ? config.mistralKey : config.openAiKey;
const plan = {
  records: records.length,
  sourceSha256: digest(text),
  maximumBatches: Math.ceil(
    records.length / embeddingBatchLimit(config.embeddingModel),
  ),
};
if (!values.admit) {
  console.log(JSON.stringify({ mode: "dry-run", ...plan }));
  process.exit(0);
}
if (
  !values.actor?.match(/^user_[\w]+$/) ||
  !values["source-ref"] ||
  !values.declaration ||
  (!values.workspace && !values["create-workspace"])
)
  throw new Error(
    "Admission needs --actor user_ID, --workspace UUID or --create-workspace NAME, --source-ref and --declaration.",
  );
if (!apiKey || !config.embeddingModel || !config.answerModel)
  throw new Error("Configure dataset embedding and answer models securely.");
assertPricedEmbedding(config.provider, config.embeddingModel, config.openAiKey);
const url =
  process.env.DATASET_TARGET_DATABASE_URL ??
  process.env.DATABASE_URL_UNPOOLED ??
  process.env.DATABASE_URL;
if (!url) throw new Error("Configure an explicit target database.");
const connection = connect(url);
const actor = values.actor;
try {
  const workspaceId =
    values.workspace ??
    corpusId("6ba7b810-9dad-11d1-80b4-00c04fd430c8", `${actor}:${values.key}`);
  if (values["create-workspace"]) {
    await connection.db.transaction(async (db) => {
      const [existing] = await db.query(
        "SELECT id FROM dataset_workspaces WHERE id=$1",
        [workspaceId],
      );
      if (existing) return;
      const [owner] = await db.query(
        "SELECT workspace_id FROM dataset_memberships WHERE user_id=$1 AND enabled AND role='administrator' LIMIT 1",
        [actor],
      );
      if (!owner)
        throw new Error(
          "An existing dataset administrator is required to initialize a corpus workspace.",
        );
      await db.query("INSERT INTO dataset_workspaces(id,name) VALUES($1,$2)", [
        workspaceId,
        values["create-workspace"],
      ]);
      await db.query(
        "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES($1,$2,'administrator')",
        [workspaceId, actor],
      );
    });
  }
  const storage =
    config.storage === "s3"
      ? s3Store({
          bucket: config.bucket as string,
          region: config.region,
          endpoint: config.endpoint,
        })
      : localStore(config.root);
  const ai = createDatasetIntelligence({
    apiKey,
    provider: config.provider,
    openAiEmbeddingKey: config.openAiKey,
    visionId: config.visionModel ?? "gpt-6-luna",
    classificationId: config.classificationModel ?? "gpt-6-luna",
    embeddingId: config.embeddingModel,
    answerId: config.answerModel,
    enabled: true,
    spending: { db: connection.db, ceilingMicrousd: DEFAULT_USD_LIMIT },
  });
  const service = new DatasetService(
    connection.db,
    storage,
    ai,
    config.embeddingModel,
    config.maxAiCalls,
  );
  const imported = await importCorpus(service, actor, {
    workspaceId,
    key: values.key,
    sourceRef: values["source-ref"],
    text,
    declaration: values.declaration,
    admit: true,
  });
  console.log(
    JSON.stringify({ phase: "admitted", workspaceId, ...plan, ...imported }),
  );
  const indexed = await indexCorpus(
    service,
    actor,
    workspaceId,
    imported.sourceId,
    AbortSignal.timeout(5 * 60 * 1000),
  );
  const stats = await corpusStats(
    service,
    actor,
    workspaceId,
    imported.sourceId,
  );
  const receipt = { workspaceId, ...imported, ...indexed, stats };
  if (values.receipt)
    await writeFile(values.receipt, JSON.stringify(receipt, null, 2), {
      mode: 0o600,
    });
  console.log(JSON.stringify({ phase: "indexed", ...receipt }));
} catch (error) {
  console.error(
    JSON.stringify({
      error: "Corpus import stopped",
      code: (error as { code?: string }).code ?? "IMPORT_FAILED",
    }),
  );
  process.exitCode = 1;
} finally {
  await connection.close();
}
