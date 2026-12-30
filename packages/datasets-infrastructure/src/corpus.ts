import { createHash, randomUUID } from "node:crypto";
import {
  type CorpusSummary,
  DatasetError,
  inspiration,
  type Observation,
  observationSchema,
  type Patterns,
  patternSchema,
} from "@repo/datasets";
import { parseCorpus } from "@repo/datasets/corpus";
import { z } from "zod";
import type { Database, Row } from "./db";
import { generationEligibleSql, loadGenerationExamples } from "./generation";
import { bump, type DatasetService, digest } from "./service";

const inputSchema = z.strictObject({
  workspaceId: z.uuid(),
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,99}$/),
  sourceRef: z.string().min(1).max(500),
  text: z.string(),
  declaration: z.string().min(10).max(4000),
  admit: z.literal(true),
});
export function corpusId(workspaceId: string, name: string) {
  const bytes = createHash("sha1")
    .update(Buffer.from(workspaceId.replaceAll("-", ""), "hex"))
    .update(name)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 80;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
async function source(db: Database, workspaceId: string, sourceId: string) {
  const [row] = await db.query(
    "SELECT *, COALESCE((metadata->'indexLease'->>'until')::timestamptz>now(),false) AS index_busy FROM dataset_recordings WHERE id=$1 AND workspace_id=$2",
    [sourceId, workspaceId],
  );
  if (
    !row ||
    row.deleted_at ||
    ((row.metadata as Row).kind !== "jsonl-corpus" &&
      row.media_type !== "video/mp4" &&
      row.media_type !== "video/quicktime")
  )
    throw new DatasetError("NOT_FOUND", 404, "Corpus source not found.");
  return row;
}
function allowed(row: Row) {
  const p = row.permissions as Record<string, string>;
  return (
    row.upload_state === "ready" &&
    p.internalReview === "allowed" &&
    p.externalModel === "allowed" &&
    p.downstreamUse === "allowed"
  );
}
export async function importCorpus(
  service: DatasetService,
  user: string,
  raw: z.infer<typeof inputSchema>,
) {
  const input = inputSchema.parse(raw),
    records = parseCorpus(input.text),
    hash = digest(input.text);
  const sourceId = corpusId(input.workspaceId, `corpus:${input.key}`);
  const objectKey = `${input.workspaceId}/${sourceId}/source-${hash}.jsonl`;
  const rows = records.map((record) => ({
    post_id: corpusId(input.workspaceId, `${input.key}:${record.postId}`),
    revision_id: corpusId(
      input.workspaceId,
      `${input.key}:${record.postId}:revision`,
    ),
    observed: record.observed,
    patterns: record.patterns,
    model_versions: {
      ...record.modelVersions,
      sourcePostId: record.postId,
      sourceReviewState: record.reviewState,
      sourceRecording: record.sourceRecording,
      sourceRef: input.sourceRef,
      sourceSha256: hash,
      corpusKey: input.key,
    },
  }));
  const changed = () =>
    new DatasetError(
      "CORPUS_CHANGED",
      409,
      "This corpus or its admitted posts changed. Import cannot replace or restore them automatically.",
    );
  const validate = async (db: Database) => {
    const [existing] = await db.query(
      "SELECT deleted_at,metadata,sha256,object_key,declaration FROM dataset_recordings WHERE workspace_id=$1 AND id=$2",
      [input.workspaceId, sourceId],
    );
    if (
      existing &&
      (existing.deleted_at ||
        (existing.metadata as Row).sourceSha256 !== hash ||
        (existing.metadata as Row).kind !== "jsonl-corpus" ||
        (existing.metadata as Row).key !== input.key ||
        (existing.metadata as Row).sourceRef !== input.sourceRef ||
        (existing.metadata as Row).count !== records.length ||
        existing.sha256 !== hash ||
        existing.object_key !== objectKey ||
        existing.declaration !== input.declaration)
    )
      throw changed();
    const current = await db.query(
      "SELECT p.id,p.deleted_at,p.suspended,p.canonical_id,p.current_revision_id,r.state,r.observed,r.patterns,r.model_versions FROM dataset_posts p LEFT JOIN dataset_revisions r ON r.id=p.current_revision_id AND r.workspace_id=p.workspace_id WHERE p.workspace_id=$1 AND p.id IN (SELECT jsonb_array_elements_text($2::jsonb)::uuid)",
      [input.workspaceId, JSON.stringify(rows.map((row) => row.post_id))],
    );
    if (
      current.some((post) => {
        const expected = rows.find((row) => row.post_id === post.id);
        return (
          !expected ||
          post.deleted_at ||
          post.suspended ||
          post.canonical_id ||
          post.current_revision_id !== expected.revision_id ||
          post.state !== "approved" ||
          digest(observationSchema.parse(post.observed)) !==
            digest(expected.observed) ||
          digest(patternSchema.parse(post.patterns)) !==
            digest(expected.patterns)
        );
      }) ||
      (existing && current.length !== rows.length) ||
      (!existing && current.length > 0)
    )
      throw changed();
    return Boolean(existing);
  };
  const exists = await service.scope(
    user,
    input.workspaceId,
    "administrator",
    validate,
  );
  if (
    exists &&
    digest(
      Buffer.from(await service.storage.bytes(objectKey)).toString("utf8"),
    ) !== hash
  )
    throw changed();
  if (!exists) {
    try {
      await service.storage.put(
        objectKey,
        Buffer.from(input.text),
        "application/x-ndjson",
      );
    } catch (error) {
      const existing = error as {
        code?: string;
        name?: string;
        $metadata?: { httpStatusCode?: number };
      };
      if (
        existing.code !== "EEXIST" &&
        existing.name !== "PreconditionFailed" &&
        existing.$metadata?.httpStatusCode !== 412
      )
        throw error;
      if (
        digest(
          Buffer.from(await service.storage.bytes(objectKey)).toString("utf8"),
        ) !== hash
      )
        throw changed();
    }
  }
  return service.scope(user, input.workspaceId, "administrator", async (db) => {
    if (await validate(db))
      return { sourceId, imported: 0, reused: rows.length, sourceSha256: hash };
    await db.query(
      "INSERT INTO dataset_recordings(id,workspace_id,uploader_id,filename,media_type,bytes,object_key,sha256,upload_state,permissions,metadata,declaration) VALUES($1,$2,$3,$4,'application/x-ndjson',$5,$6,$7,'ready',$8::jsonb,$9::jsonb,$10)",
      [
        sourceId,
        input.workspaceId,
        user,
        `${input.key}.jsonl`,
        Buffer.byteLength(input.text),
        objectKey,
        hash,
        JSON.stringify({
          internalReview: "allowed",
          externalModel: "allowed",
          downstreamUse: "allowed",
        }),
        JSON.stringify({
          kind: "jsonl-corpus",
          key: input.key,
          sourceRef: input.sourceRef,
          sourceSha256: hash,
          count: records.length,
          topics: [
            ...new Set(
              records
                .map((record) => record.patterns.topic)
                .filter((topic) => Boolean(topic)),
            ),
          ].slice(0, 50),
          admission:
            "user-authorized dataset use; source claims and extraction are not fact-verified",
        }),
        input.declaration,
      ],
    );
    const data = JSON.stringify(rows);
    await db.query(
      "INSERT INTO dataset_posts(id,workspace_id) SELECT x.post_id,$1 FROM jsonb_to_recordset($2::jsonb) AS x(post_id uuid)",
      [input.workspaceId, data],
    );
    await db.query(
      "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,model_versions,state,created_by) SELECT x.revision_id,$1,x.post_id,x.observed,x.patterns,x.model_versions,'approved',$3 FROM jsonb_to_recordset($2::jsonb) AS x(post_id uuid,revision_id uuid,observed jsonb,patterns jsonb,model_versions jsonb)",
      [input.workspaceId, data, user],
    );
    await db.query(
      "UPDATE dataset_posts p SET current_revision_id=x.revision_id FROM jsonb_to_recordset($2::jsonb) AS x(post_id uuid,revision_id uuid) WHERE p.workspace_id=$1 AND p.id=x.post_id",
      [input.workspaceId, data],
    );
    await db.query(
      "INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics) SELECT $1,x.post_id,$3,1,x.post_id::text,'[]'::jsonb,x.observed->'metrics' FROM jsonb_to_recordset($2::jsonb) AS x(post_id uuid,observed jsonb)",
      [input.workspaceId, data, sourceId],
    );
    await db.query(
      "INSERT INTO dataset_decisions(workspace_id,subject_id,revision_id,actor_id,action,reason) SELECT $1,x.post_id,x.revision_id,$3,'approve',$4 FROM jsonb_to_recordset($2::jsonb) AS x(post_id uuid,revision_id uuid)",
      [input.workspaceId, data, user, input.declaration],
    );
    await service.audit(
      db,
      user,
      input.workspaceId,
      sourceId,
      null,
      "corpus_admit",
      input.declaration,
    );
    await bump(db, input.workspaceId);
    return { sourceId, imported: rows.length, reused: 0, sourceSha256: hash };
  });
}
// Patterns contain only string/null values. Match JSON.stringify on the JSONB
// object returned by PostgreSQL so existing embedding hashes remain valid.
const corpusContentHash = `encode(sha256(convert_to(
  coalesce(e.observed->>'body','') || chr(10) ||
  (SELECT '{' || string_agg(to_json(k)::text || ':' || v::text, ',' ORDER BY octet_length(k), k COLLATE "C") || '}' FROM jsonb_each(e.patterns) AS pattern(k,v)),
  'UTF8')), 'hex')`;
const corpusSelection = `e.workspace_id=$1 AND EXISTS (
  SELECT 1 FROM dataset_evidence s WHERE s.workspace_id=e.workspace_id AND s.post_id=e.id AND s.recording_id=$2
)`;
// Validated client imports serialize keys in schema order; PostgreSQL JSONB
// uses length/name ordering. Recognize both real embedding inputs without
// rewriting hashes or repeating model calls.
const schemaPatternKeys = Object.keys(patternSchema.shape)
  .map((key) => `'${key.replaceAll("'", "''")}'`)
  .join(",");
const schemaContentHash = `encode(sha256(convert_to(
  coalesce(e.observed->>'body','') || chr(10) ||
  (SELECT '{' || string_agg(to_json(k)::text || ':' || v::text, ',' ORDER BY array_position(ARRAY[${schemaPatternKeys}]::text[],k)) || '}' FROM jsonb_each(e.patterns) AS pattern(k,v)),
  'UTF8')), 'hex')`;
const currentEmbedding = `EXISTS (
  SELECT 1 FROM dataset_embeddings b WHERE b.workspace_id=e.workspace_id AND b.revision_id=e.revision_id AND b.model=$3 AND b.content_hash IN (${corpusContentHash},${schemaContentHash})
)`;

export async function corpusStats(
  service: DatasetService,
  user: string,
  workspaceId: string,
  sourceId: string,
): Promise<CorpusSummary> {
  z.uuid().parse(sourceId);
  z.uuid().parse(workspaceId);
  return service.readScope(user, workspaceId, "consumer", async (db) => {
    const original = await source(db, workspaceId, sourceId);
    const [count] = await db.query(
      "SELECT count(DISTINCT p.id)::int AS n FROM dataset_posts p JOIN dataset_evidence e ON e.post_id=p.id AND e.workspace_id=p.workspace_id WHERE p.workspace_id=$1 AND e.recording_id=$2 AND p.deleted_at IS NULL",
      [workspaceId, sourceId],
    );
    const [counts] = await db.query(
      `WITH eligible AS (${generationEligibleSql}) SELECT count(*)::int AS eligible, count(*) FILTER (WHERE ${currentEmbedding})::int AS indexed FROM eligible e WHERE ${corpusSelection}`,
      [workspaceId, sourceId, service.embeddingModel],
    );
    const [budget] = await db.query(
      "SELECT calls,call_limit FROM dataset_budget WHERE workspace_id=$1",
      [workspaceId],
    );
    return {
      sourceId,
      name: String(original.filename),
      imported: Number(count.n),
      eligible: Number(counts.eligible),
      indexed: Number(counts.indexed),
      indexingModel: service.embeddingModel,
      callsUsed: Number(budget?.calls ?? 0),
      callLimit: Math.min(
        Number(budget?.call_limit ?? service.callLimit),
        service.callLimit,
      ),
      sourceRef: String((original.metadata as Row).sourceRef ?? sourceId),
    };
  });
}
export async function indexCorpus(
  service: DatasetService,
  user: string,
  workspaceId: string,
  sourceId: string,
  signal?: AbortSignal,
) {
  z.uuid().parse(sourceId);
  z.uuid().parse(workspaceId);
  if (!service.ai.embedMany)
    throw new DatasetError(
      "AI_NOT_CONFIGURED",
      503,
      "Configure batch embeddings before indexing a corpus.",
    );
  const token = randomUUID();
  const leaseLost = () =>
    new DatasetError(
      "INDEX_STALE",
      409,
      "Corpus indexing ownership expired. Resume indexing to continue.",
    );
  const ownsLease = (row: Row) =>
    row.index_busy &&
    ((row.metadata as Row).indexLease as Row | undefined)?.token === token;
  await service.scope(user, workspaceId, "administrator", async (db) => {
    const original = await source(db, workspaceId, sourceId);
    if (!allowed(original))
      throw new DatasetError(
        "CORPUS_UNAVAILABLE",
        409,
        "Corpus source permission is unavailable.",
      );
    if (original.index_busy)
      throw new DatasetError(
        "CORPUS_INDEXING",
        409,
        "This corpus is already being indexed.",
      );
    await db.query(
      "UPDATE dataset_recordings SET metadata=metadata||jsonb_build_object('indexLease',jsonb_build_object('token',$3::text,'until',now()+interval '120 seconds')) WHERE id=$1 AND workspace_id=$2",
      [sourceId, workspaceId, token],
    );
  });
  let indexed = 0,
    batches = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const batch = await service.scope(
        user,
        workspaceId,
        "administrator",
        async (db) => {
          const original = await source(db, workspaceId, sourceId);
          if (!ownsLease(original)) throw leaseLost();
          if (!allowed(original))
            throw new DatasetError(
              "CORPUS_UNAVAILABLE",
              409,
              "Corpus source permission is unavailable.",
            );
          const pending = await db.query(
            `WITH eligible AS (${generationEligibleSql}) SELECT e.* FROM eligible e WHERE ${corpusSelection} AND NOT ${currentEmbedding} ORDER BY e.id LIMIT $4`,
            [
              workspaceId,
              sourceId,
              service.embeddingModel,
              embeddingBatchLimit(service.embeddingModel),
            ],
          );
          let bytes = 0;
          const count = pending.findIndex((row) => {
            bytes += Buffer.byteLength(
              inspiration(
                row.observed as Observation,
                row.patterns as Patterns,
              ),
            );
            return bytes > 200000;
          });
          if (count === 0)
            throw new DatasetError(
              "INVALID_BATCH",
              422,
              "A corpus post exceeds the embedding input limit.",
            );
          if (count > 0) pending.splice(count);
          if (!pending.length) return null;
          await service.reserveCall(db, workspaceId);
          await db.query(
            "UPDATE dataset_recordings SET metadata=jsonb_set(metadata,'{indexLease,until}',to_jsonb(now()+interval '120 seconds')) WHERE id=$1 AND workspace_id=$2",
            [sourceId, workspaceId],
          );
          return {
            rows: pending,
            sourceVersion: original.permission_version,
            sourceGeneration: original.generation,
          };
        },
      );
      if (!batch) return { indexed, batches, remaining: 0 };
      const texts = batch.rows.map((row) =>
        inspiration(row.observed as Observation, row.patterns as Patterns),
      );
      const requestSignal = AbortSignal.any([
        signal ?? new AbortController().signal,
        AbortSignal.timeout(60000),
      ]);
      const result = await service
        .intelligence(workspaceId)
        .embedMany?.(texts, requestSignal);
      if (!result)
        throw new DatasetError(
          "AI_NOT_CONFIGURED",
          503,
          "Batch embedding is unavailable.",
        );
      if (
        result.model !== service.embeddingModel ||
        result.vectors.length !== texts.length ||
        result.vectors.some(
          (v) =>
            !v.length ||
            v.length > 10000 ||
            v.length !== result.vectors[0].length ||
            !v.some((n) => n !== 0) ||
            v.some((n) => !Number.isFinite(n)),
        )
      )
        throw new DatasetError(
          "INVALID_VECTOR",
          502,
          "Embedding batch returned invalid vectors or model identity.",
        );
      signal?.throwIfAborted();
      await service.scope(user, workspaceId, "administrator", async (db) => {
        const original = await source(db, workspaceId, sourceId);
        if (!ownsLease(original)) throw leaseLost();
        const current: Row[] = [];
        for (const platform of ["x", "linkedin"] as const) {
          const postIds = batch.rows
            .filter(
              (row) => (row.observed as Observation).platform === platform,
            )
            .map((row) => String(row.id));
          if (postIds.length)
            current.push(
              ...(await loadGenerationExamples(db, {
                workspaceId,
                platform,
                postIds,
              })),
            );
        }
        if (
          !allowed(original) ||
          original.permission_version !== batch.sourceVersion ||
          original.generation !== batch.sourceGeneration ||
          current.length !== batch.rows.length ||
          batch.rows.some(
            (row) =>
              !current.some(
                (c) =>
                  c.id === row.id &&
                  c.revision_id === row.revision_id &&
                  digest(
                    inspiration(
                      c.observed as Observation,
                      c.patterns as Patterns,
                    ),
                  ) ===
                    digest(
                      inspiration(
                        row.observed as Observation,
                        row.patterns as Patterns,
                      ),
                    ),
              ),
          )
        )
          throw new DatasetError(
            "INDEX_STALE",
            409,
            "Corpus changed while indexing. Current content was not replaced.",
          );
        const entries = batch.rows.map((row, index) => ({
          revision_id: row.revision_id,
          content_hash: digest(texts[index]),
          vector: JSON.stringify(result.vectors[index]),
        }));
        await db.query(
          "INSERT INTO dataset_embeddings(workspace_id,revision_id,model,content_hash,vector) SELECT $1,x.revision_id,$3,x.content_hash,x.vector::vector FROM jsonb_to_recordset($2::jsonb) AS x(revision_id uuid,content_hash text,vector text) ON CONFLICT(revision_id,model) DO UPDATE SET content_hash=excluded.content_hash,vector=excluded.vector",
          [workspaceId, JSON.stringify(entries), service.embeddingModel],
        );
      });
      indexed += batch.rows.length;
      batches++;
    }
  } finally {
    await service.db.query(
      "UPDATE dataset_recordings SET metadata=metadata-'indexLease' WHERE id=$1 AND workspace_id=$2 AND metadata->'indexLease'->>'token'=$3",
      [sourceId, workspaceId, token],
    );
  }
}

// Match the SDK batch limit so one call reservation always covers one dispatch.
export function embeddingBatchLimit(embeddingModel?: string) {
  return embeddingModel === "mistral-embed" ? 32 : 64;
}
