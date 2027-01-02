import { parseArgs } from "node:util";
import { type CorpusSummary, DatasetError } from "@repo/datasets";
import {
  corpusStats,
  embeddingBatchLimit,
  indexCorpus,
} from "@repo/datasets-infrastructure";
import { datasetConfiguration } from "@repo/env/datasets";
import { z } from "zod";

const model = "mistral-embed";
const usage =
  "Supply --actor user_ID --workspace UUID --source UUID [--admit].";

function counts(stats: CorpusSummary) {
  const pending = stats.eligible - stats.indexed;
  return {
    eligible: stats.eligible,
    indexed: stats.indexed,
    pending,
    estimatedBatches: Math.ceil(pending / embeddingBatchLimit(model)),
    callsRemaining: Math.max(0, stats.callLimit - stats.callsUsed),
  };
}

export async function reindexCorpus(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      actor: { type: "string" },
      workspace: { type: "string" },
      source: { type: "string" },
      admit: { type: "boolean", default: false },
    },
  });
  const { actor, workspace, source, admit } = values;
  if (
    !actor?.match(/^user_[\w]+$/) ||
    !workspace ||
    !source ||
    !z.uuid().safeParse(workspace).success ||
    !z.uuid().safeParse(source).success
  )
    throw new DatasetError("INVALID_ARGUMENTS", 400, usage);

  const config = datasetConfiguration();
  if (
    config.enabled !== "true" ||
    config.provider !== "mistral" ||
    !config.mistralKey ||
    config.embeddingModel !== model
  )
    throw new DatasetError(
      "MISTRAL_INDEX_NOT_CONFIGURED",
      503,
      "Enable Datasets and configure MISTRAL_API_KEY, DATASET_AI_PROVIDER=mistral and DATASET_EMBEDDING_MODEL=mistral-embed.",
    );

  const { datasetService } = await import("../src/lib/dataset-composition");
  const service = datasetService(true);
  if (
    service.embeddingModel !== model ||
    service.ai.pricingProvider !== "mistral"
  )
    throw new DatasetError(
      "MISTRAL_INDEX_NOT_CONFIGURED",
      503,
      "Expected a Mistral embedding service.",
    );

  const scope = [service, actor, workspace, source] as const;
  const before = counts(await corpusStats(...scope));
  const summary = { workspace, source, model, before };
  if (!admit) return { mode: "dry-run", ...summary };
  const result = await indexCorpus(...scope, AbortSignal.timeout(5 * 60_000));
  return {
    mode: "admitted",
    ...summary,
    result,
    after: counts(await corpusStats(...scope)),
  };
}

if (import.meta.main) {
  try {
    const report = await reindexCorpus(process.argv.slice(2));
    // The shared service owns a long-lived connection pool. Flush the report
    // before the one-shot process exits, after indexing has released its lease.
    process.stdout.write(`${JSON.stringify(report)}\n`, () => process.exit(0));
  } catch (error) {
    const code = error instanceof DatasetError ? error.code : "REINDEX_FAILED";
    const hint =
      error instanceof DatasetError &&
      ["INVALID_ARGUMENTS", "MISTRAL_INDEX_NOT_CONFIGURED"].includes(code)
        ? error.message
        : undefined;
    process.stderr.write(`${JSON.stringify({ code, hint })}\n`, () =>
      process.exit(1),
    );
  }
}
