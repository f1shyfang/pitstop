import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { inspiration } from "@repo/datasets";
import type { AnalysisPayload } from "@repo/datasets/analysis";
import { analysisPayloadSchema } from "@repo/datasets/analysis";
import { parseCorpus } from "@repo/datasets/corpus";
import {
  analysisEmbeddingText,
  createOpenAIIntelligence,
  type Database,
  DatasetService,
  librarySearch,
  localStore,
  type Row,
} from "@repo/datasets-infrastructure";

type Source = { id: string; body: string };
type Query = { id: string; partition: string; category: string; query: string };
type Mode = "keyword" | "semantic" | "hybrid";
type PreparedSource = ReturnType<typeof parseCorpus>[number];
type PgliteConnection = {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Row[] }>;
  transaction: <T>(fn: (tx: PgliteConnection) => Promise<T>) => Promise<T>;
};

const appRoot = resolve(import.meta.dirname, "..");
const fixtureRoot = resolve(appRoot, "test-harness/post-library-evaluation");
const userId = "post_library_eval_isolated_consumer";
const embeddingId = process.env.POST_LIBRARY_EMBEDDING_ID?.trim();
const modelVersion = process.env.POST_LIBRARY_MODEL_VERSION?.trim();
const apiKey = process.env.OPENAI_API_KEY?.trim();
const vectorDimensions = 1536;

if (!apiKey)
  throw new Error(
    "OPENAI_API_KEY is required for the authorized retrieval evaluation",
  );
if (embeddingId !== "text-embedding-3-small")
  throw new Error(
    "POST_LIBRARY_EMBEDDING_ID must be explicitly set to text-embedding-3-small",
  );
if (!modelVersion)
  throw new Error(
    "POST_LIBRARY_MODEL_VERSION must explicitly pin the evaluated model",
  );

const adapterModelVersion = `${modelVersion} (embedding=${embeddingId})`;
let pg: PGlite | undefined;
let service: DatasetService | undefined;
let workspaceId = "";
let orderedSourceIds: string[] = [];
let prepared = false;

function assertVector(vectorValue: number[], context: string) {
  if (
    vectorValue.length !== vectorDimensions ||
    vectorValue.some((value) => !Number.isFinite(value)) ||
    vectorValue.every((value) => value === 0)
  )
    throw new Error(
      `${context} must contain ${vectorDimensions} finite, nonzero text-embedding-3-small values`,
    );
}

function adaptDatabase(connection: {
  query: (sql: string, values?: unknown[]) => Promise<{ rows: Row[] }>;
  transaction: <T>(fn: (tx: PgliteConnection) => Promise<T>) => Promise<T>;
}): Database {
  return {
    query: async <T extends Row>(sql: string, values: unknown[] = []) =>
      (await connection.query(sql, values)).rows as T[],
    transaction: (fn) => connection.transaction((tx) => fn(adaptDatabase(tx))),
  };
}

async function loadOptionalAnalyses(sourceIds: Set<string>) {
  const artifactPath = process.env.POST_LIBRARY_ANALYSIS_FILE?.trim();
  if (!artifactPath) return new Map<string, AnalysisPayload>();
  const raw = JSON.parse(await readFile(resolve(artifactPath), "utf8")) as {
    classifications?: unknown;
  };
  if (!raw || !Array.isArray(raw.classifications))
    throw new Error(
      "POST_LIBRARY_ANALYSIS_FILE must contain { classifications: [{ sourceId, payload }] }",
    );
  const analyses = new Map<string, AnalysisPayload>();
  for (const entry of raw.classifications) {
    if (
      !entry ||
      typeof entry !== "object" ||
      !("sourceId" in entry) ||
      typeof entry.sourceId !== "string" ||
      !("payload" in entry)
    )
      throw new Error("Classification entries require sourceId and payload");
    if (!sourceIds.has(entry.sourceId))
      throw new Error(
        `Analysis artifact contains out-of-corpus source ${entry.sourceId}`,
      );
    if (analyses.has(entry.sourceId))
      throw new Error(`Analysis artifact repeats source ${entry.sourceId}`);
    analyses.set(entry.sourceId, analysisPayloadSchema.parse(entry.payload));
  }
  return analyses;
}

async function readPinnedCorpus(sources: Source[]) {
  const [manifest, rawCorpus, fixtureCorpus] = await Promise.all([
    readFile(resolve(fixtureRoot, "manifest.json"), "utf8").then(
      (x) =>
        JSON.parse(x) as {
          source?: { sha256?: string };
          retrievalCorpus?: { count?: number };
        },
    ),
    readFile(
      resolve(appRoot, ".dataset-storage/X_posts_only_complete_distinct.jsonl"),
      "utf8",
    ),
    readFile(resolve(fixtureRoot, "retrieval-corpus.jsonl"), "utf8"),
  ]);
  const hash = createHash("sha256").update(rawCorpus).digest("hex");
  if (hash !== manifest.source?.sha256)
    throw new Error(
      "Pinned source corpus does not match the frozen evaluation SHA-256",
    );
  const parsed = parseCorpus(rawCorpus);
  const frozen = fixtureCorpus
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Source);
  if (
    parsed.length !== manifest.retrievalCorpus?.count ||
    parsed.length !== 233 ||
    sources.length !== parsed.length ||
    frozen.length !== parsed.length
  )
    throw new Error("Expected the exact frozen 233-source post library corpus");
  const canonical = new Map(parsed.map((row) => [row.postId, row]));
  for (let index = 0; index < parsed.length; index++) {
    const input = sources[index];
    const fixture = frozen[index];
    const row = parsed[index];
    if (
      input?.id !== row.postId ||
      fixture?.id !== row.postId ||
      input.body !== row.observed.body ||
      fixture.body !== row.observed.body
    )
      throw new Error(
        `Frozen retrieval source mismatch at corpus position ${index}`,
      );
  }
  return { rows: parsed as PreparedSource[] };
}

async function seedSources(
  rows: PreparedSource[],
  analyses: Map<string, AnalysisPayload>,
) {
  if (!pg || !service) throw new Error("Adapter database is not initialized");
  const db = service.db;
  workspaceId = randomUUID();
  await db.query("INSERT INTO dataset_workspaces(id,name) VALUES($1,$2)", [
    workspaceId,
    "Isolated frozen post library evaluation",
  ]);
  await db.query(
    "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES($1,$2,'consumer')",
    [workspaceId, userId],
  );
  await db.query(
    "INSERT INTO dataset_analysis_allowance(workspace_id,used,limit_calls) VALUES($1,0,1000)",
    [workspaceId],
  );

  const recordingId = randomUUID();
  await db.query(
    "INSERT INTO dataset_recordings(id,workspace_id,uploader_id,filename,media_type,bytes,object_key,upload_state,permissions,declaration) VALUES($1,$2,$3,$4,'application/x-evaluation-fixture',1,$5,'ready',$6::jsonb,$7)",
    [
      recordingId,
      workspaceId,
      userId,
      "frozen-evaluation-corpus.jsonl",
      recordingId,
      JSON.stringify({
        internalReview: "allowed",
        externalModel: "allowed",
        downstreamUse: "allowed",
      }),
      "Synthetic isolated transport record for the explicitly authorized post-library retrieval evaluation. The indexed post observations and patterns are copied from the frozen source corpus; this transport record is not evidence of the original source permissions.",
    ],
  );

  orderedSourceIds = [];
  for (const row of rows) {
    const postId = row.postId;
    const revisionId = randomUUID();
    const observed = {
      ...row.observed,
      completeness: "complete",
    };
    const patterns = row.patterns ?? {};
    const artifact = analyses.get(postId);
    await db.query(
      "INSERT INTO dataset_posts(id,workspace_id,current_revision_id) VALUES($1,$2,$3)",
      [postId, workspaceId, revisionId],
    );
    await db.query(
      "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,model_versions,state,created_by) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,'approved',$7)",
      [
        revisionId,
        workspaceId,
        postId,
        JSON.stringify(observed),
        JSON.stringify(patterns),
        JSON.stringify({
          ...row.modelVersions,
          evaluationAdmission: "synthetic isolated fixture approval",
          sourceReviewState: row.reviewState,
        }),
        userId,
      ],
    );
    await db.query(
      "INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics) VALUES($1,$2,$3,1,$4,'[]'::jsonb,'[]'::jsonb)",
      [workspaceId, postId, recordingId, postId],
    );
    if (artifact) {
      const [analysis] = await db.query(
        "INSERT INTO dataset_post_analyses(workspace_id,post_id,revision_id,version,payload,origin,actor_id,model,prompt_version) VALUES($1,$2,$3,1,$4::jsonb,'model','frozen-analysis-artifact',$5,'post-library-eval-artifact-v1') RETURNING id",
        [
          workspaceId,
          postId,
          revisionId,
          JSON.stringify(artifact),
          process.env.POST_LIBRARY_ANALYSIS_MODEL_VERSION ??
            "unspecified-analysis-model",
        ],
      );
      if (!analysis?.id)
        throw new Error(`Failed to persist analysis for ${postId}`);
    }
    orderedSourceIds.push(postId);
  }
}

async function indexSources(
  rows: PreparedSource[],
  analyses: Map<string, AnalysisPayload>,
  consumeAllowance: () => void,
) {
  if (!service) throw new Error("Adapter service is not initialized");
  const inputs = rows.map((row) => {
    const payload = analyses.get(row.postId);
    return {
      row,
      text: payload
        ? analysisEmbeddingText(row.observed.body, row.patterns, payload)
        : inspiration(row.observed, row.patterns),
      payload,
    };
  });
  const batches: (typeof inputs)[] = [];
  for (let i = 0; i < inputs.length; ) {
    let end = i;
    let bytes = 0;
    while (end < inputs.length && end - i < 64) {
      const nextBytes = Buffer.byteLength(inputs[end].text, "utf8");
      if (end > i && bytes + nextBytes > 200_000) break;
      if (nextBytes > 200_000)
        throw new Error(
          `Source ${inputs[end].row.postId} exceeds the embedding batch limit`,
        );
      bytes += nextBytes;
      end++;
    }
    batches.push(inputs.slice(i, end));
    i = end;
  }
  const ai = service.ai;
  if (!ai.embedMany)
    throw new Error("OpenAI embedding batch support is unavailable");
  let dimensions: number | undefined;
  for (let batchIndex = 0; batchIndex < batches.length; batchIndex++) {
    if (batchIndex > 0) consumeAllowance();
    const batch = batches[batchIndex];
    const result = await ai.embedMany(batch.map((entry) => entry.text));
    if (result.model !== embeddingId || result.vectors.length !== batch.length)
      throw new Error(
        "Embedding response model or batch length did not match the request",
      );
    for (const embedding of result.vectors) {
      assertVector(embedding, "Source embedding");
      dimensions ??= embedding.length;
      if (embedding.length !== dimensions)
        throw new Error("Embedding dimension changed between source vectors");
    }
    for (let index = 0; index < batch.length; index++) {
      const entry = batch[index];
      const vectorValue = result.vectors[index];
      if (entry.payload) {
        const [analysis] = await service.db.query(
          "SELECT id FROM dataset_post_analyses WHERE workspace_id=$1 AND post_id=$2 AND version=1",
          [workspaceId, entry.row.postId],
        );
        const text = analysisEmbeddingText(
          entry.row.observed.body,
          entry.row.patterns,
          entry.payload,
        );
        const contentHash = createHash("sha256").update(text).digest("hex");
        await service.db.query(
          "INSERT INTO dataset_analysis_embeddings(workspace_id,analysis_id,model,content_hash,vector) VALUES($1,$2,$3,$4,$5::vector)",
          [
            workspaceId,
            analysis.id,
            embeddingId,
            contentHash,
            JSON.stringify(vectorValue),
          ],
        );
      } else {
        const text = inspiration(entry.row.observed, entry.row.patterns);
        const contentHash = createHash("sha256").update(text).digest("hex");
        await service.db.query(
          "INSERT INTO dataset_embeddings(workspace_id,revision_id,model,content_hash,vector) SELECT $1,r.id,$3,$4,$5::vector FROM dataset_revisions r WHERE r.workspace_id=$1 AND r.post_id=$2",
          [
            workspaceId,
            entry.row.postId,
            embeddingId,
            contentHash,
            JSON.stringify(vectorValue),
          ],
        );
      }
    }
  }
}

const adapter = {
  modelVersion: adapterModelVersion,
  async prepare(input: { sources: Source[]; consumeAllowance: () => void }) {
    if (prepared) throw new Error("Adapter prepare may only run once");
    const { rows } = await readPinnedCorpus(input.sources);
    const ids = new Set(rows.map((row) => row.postId));
    const analyses = await loadOptionalAnalyses(ids);
    const database = new PGlite({ extensions: { vector } });
    pg = database;
    await database.waitReady;
    await database.exec(
      await readFile(
        resolve(appRoot, "drizzle/0002_wakeful_mongu.sql"),
        "utf8",
      ),
    );
    await database.exec(
      await readFile(
        resolve(appRoot, "drizzle/0024_post_library_analysis.sql"),
        "utf8",
      ),
    );
    const db = adaptDatabase(database as unknown as PgliteConnection);
    const intelligence = createOpenAIIntelligence({
      apiKey: apiKey as string,
      visionId: "gpt-4.1-mini",
      classificationId: "gpt-4.1-mini",
      embeddingId: embeddingId as string,
      enabled: true,
    });
    service = new DatasetService(
      db,
      localStore(resolve(appRoot, ".post-library-eval-isolated-storage")),
      intelligence,
      embeddingId as string,
      1000,
    );
    await seedSources(rows, analyses);
    await indexSources(rows, analyses, input.consumeAllowance);
    prepared = true;
  },
  async retrieve(input: {
    query: Query;
    sources: Source[];
    mode: Mode;
    consumeAllowance: () => void;
  }) {
    if (!prepared || !service)
      throw new Error("Adapter prepare must complete before retrieval");
    if (input.sources.length !== orderedSourceIds.length)
      throw new Error("Retrieval source count changed after preparation");
    const result = await librarySearch(service, userId, {
      workspaceId,
      query: input.query.query,
      mode: input.mode,
      page: 1,
      pageSize: 50,
    });
    return result.items.map((item) => String(item.id));
  },
};

export async function close() {
  if (pg) {
    await pg.close();
    pg = undefined;
    service = undefined;
    prepared = false;
  }
}

export default { ...adapter, close };
