import { writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { parseCorpus } from "@repo/datasets/corpus";
import {
  connect,
  corpusStats,
  createOpenAIIntelligence,
  DatasetService,
  DEFAULT_USD_LIMIT,
  importCorpus,
  indexCorpus,
  type LyraComment,
  type LyraPost,
  localStore,
  lyraCorpora,
} from "@repo/datasets-infrastructure";
import { cloudflareStore } from "../../../ops/lyra-data/cloudflare-store";

const { values } = parseArgs({
  options: {
    actor: { type: "string" },
    workspace: { type: "string" },
    commit: {
      type: "string",
      default: "cfd8cd45039d1f5982cb8af0d7569ffc9b12a414",
    },
    admit: { type: "boolean", default: false },
    index: { type: "boolean", default: false },
    receipt: { type: "string" },
    "storage-root": { type: "string" },
    "r2-account": { type: "string" },
    "r2-bucket": { type: "string" },
    "wrangler-login": { type: "string" },
  },
});
const url = process.env.LYRA_DATABASE_URL;
if (!url)
  throw new Error("Set LYRA_DATABASE_URL to the explicit target database");
const connection = connect(url);
try {
  const posts = (await connection.db.query(
    "SELECT * FROM lyra_import.posts WHERE commit_sha=$1 ORDER BY company,post_url",
    [values.commit],
  )) as unknown as LyraPost[];
  const comments = (await connection.db.query(
    "SELECT * FROM lyra_import.comments WHERE commit_sha=$1 ORDER BY company,post_url,source_data::text",
    [values.commit],
  )) as unknown as LyraComment[];
  if (!posts.length || !comments.length)
    throw new Error("The pinned source import is missing");
  const corpora = lyraCorpora(values.commit, posts, comments);
  for (const corpus of corpora) parseCorpus(corpus.text);
  const plan = {
    commit: values.commit,
    posts: posts.length,
    comments: comments.length,
    corpora: corpora.length,
    maximumEmbeddingBatches: corpora.reduce(
      (n, c) => n + Math.ceil(c.count / 64),
      0,
    ),
  };
  if (!values.admit) {
    console.log(JSON.stringify({ mode: "dry-run", ...plan }));
  } else {
    const actor = values.actor,
      workspace = values.workspace;
    if (!actor?.match(/^user_[\w]+$/) || !workspace?.match(/^[a-f0-9-]{36}$/))
      throw new Error("Admission requires an existing actor and workspace");
    if (
      !values["storage-root"] &&
      (!values["r2-account"] ||
        !values["r2-bucket"] ||
        !values["wrangler-login"])
    )
      throw new Error("Choose explicit private source storage");
    if (values.index && !process.env.OPENAI_API_KEY)
      throw new Error("The existing OpenAI key is required for indexing");
    const storage = values["storage-root"]
      ? localStore(values["storage-root"])
      : await cloudflareStore(
          values["r2-account"] as string,
          values["r2-bucket"] as string,
          values["wrangler-login"] as string,
          workspace,
        );
    const unavailable = async (): Promise<never> => {
      throw new Error("Model access is unavailable in admission-only mode");
    };
    const ai = values.index
      ? createOpenAIIntelligence({
          apiKey: process.env.OPENAI_API_KEY as string,
          visionId: process.env.DATASET_VISION_MODEL || "gpt-6-luna",
          classificationId:
            process.env.DATASET_CLASSIFICATION_MODEL || "gpt-6-luna",
          embeddingId: "text-embedding-3-small",
          answerId: process.env.DATASET_ANSWER_MODEL || "gpt-6-luna",
          enabled: true,
          spending: { db: connection.db, ceilingMicrousd: DEFAULT_USD_LIMIT },
        })
      : { extract: unavailable, classify: unavailable, embed: unavailable };
    const service = new DatasetService(
      connection.db,
      storage,
      ai,
      "text-embedding-3-small",
      250,
    );
    await service.scope(
      actor,
      workspace,
      "administrator",
      async () => undefined,
    );
    const results = [];
    for (const corpus of corpora) {
      const admitted = await importCorpus(service, actor, {
        workspaceId: workspace,
        key: corpus.key,
        text: corpus.text,
        sourceRef: `https://github.com/f1shyfang/lyra_hackathon/tree/${values.commit}/data#${corpus.key}`,
        declaration:
          "User requested connecting the Lyra repository posts and comments to app search and Relay, reusing existing keys. Source text and CSV annotations are admitted for retrieval and model use; labels and claims remain unverified.",
        admit: true,
      });
      console.log(
        JSON.stringify({ phase: "admitted", key: corpus.key, ...admitted }),
      );
      const indexed = values.index
        ? await indexCorpus(service, actor, workspace, admitted.sourceId)
        : null;
      const stats = await corpusStats(
        service,
        actor,
        workspace,
        admitted.sourceId,
      );
      results.push({ key: corpus.key, ...admitted, indexed, stats });
      if (values.receipt)
        await writeFile(
          values.receipt,
          JSON.stringify(
            { workspaceId: workspace, ...plan, results },
            null,
            2,
          ) + "\n",
          { mode: 0o600 },
        );
      console.log(
        JSON.stringify({
          phase: "verified",
          key: corpus.key,
          imported: stats.imported,
          indexed: stats.indexed,
        }),
      );
    }
  }
} catch (error) {
  console.error(
    JSON.stringify({
      error: "Lyra connection stopped",
      code: (error as { code?: string }).code ?? "CONNECTION_FAILED",
      message:
        error instanceof Error
          ? error.message.split("\n")[0].slice(0, 200)
          : "Unknown error",
    }),
  );
  process.exitCode = 1;
} finally {
  await connection.close();
}
