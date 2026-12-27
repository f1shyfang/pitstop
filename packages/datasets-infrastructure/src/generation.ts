import { z } from "zod";
import {
  type Database,
  eligibleKeywordDocumentSql,
  eligibleSql,
  type Row,
} from "./db";

// Server-only data export, not an authorization boundary. The integrating
// Identity/Dataset adapter MUST hold current workspace/membership/source guards
// and pass its actual shared transaction. No connection or nested tx is opened.
export type GenerationReadTx = Pick<Database, "query">;
export const generationEligibleSql =
  eligibleSql +
  `
 AND EXISTS (SELECT 1 FROM dataset_workspaces gw WHERE gw.id=p.workspace_id AND gw.enabled)
 AND NOT EXISTS (
   SELECT 1 FROM dataset_evidence ge
   JOIN dataset_recordings gs ON gs.id=ge.recording_id AND gs.workspace_id=ge.workspace_id
   WHERE ge.post_id=p.id AND ge.workspace_id=p.workspace_id
   AND gs.permissions->>'externalModel' IS DISTINCT FROM 'allowed'
 )`;
const sourcePermissions = `(SELECT jsonb_agg(jsonb_build_object('recordingId', source.id, 'permissionVersion', source.permission_version) ORDER BY source.id) FROM
  (SELECT DISTINCT gs.id,gs.permission_version FROM dataset_evidence ge JOIN dataset_recordings gs ON gs.id=ge.recording_id AND gs.workspace_id=ge.workspace_id WHERE ge.post_id=e.id AND ge.workspace_id=e.workspace_id) source)`;
const socialPermissions = `(SELECT jsonb_agg(jsonb_build_object(
  'recordingId',r.id,'permissionVersion',r.permission_version,
  'recordingGeneration',r.generation,'evidenceId',s.id,'evidenceGeneration',s.generation)
  ORDER BY s.id) FROM dataset_evidence s JOIN dataset_recordings r
  ON r.workspace_id=s.workspace_id AND r.id=s.recording_id
  WHERE s.workspace_id=e.workspace_id AND s.post_id=e.id)`;
const scopeSchema = z.strictObject({
  workspaceId: z.uuid(),
  platform: z.enum(["linkedin", "x"]),
});
export async function loadGenerationExamples(
  tx: GenerationReadTx,
  raw: z.infer<typeof scopeSchema> & { postIds: string[] },
  options?: { social: true },
): Promise<Row[]> {
  const input = scopeSchema
    .extend({ postIds: z.array(z.uuid()).min(1).max(100) })
    .parse(raw);
  return tx.query(
    `WITH eligible AS (${options?.social ? socialEligibleSql : generationEligibleSql})
    SELECT e.*, ${options?.social ? socialPermissions : sourcePermissions} AS source_permissions FROM eligible e WHERE e.workspace_id=$1 AND e.observed->>'platform'=$2
    AND e.id IN (SELECT jsonb_array_elements_text($3::jsonb)::uuid) ORDER BY e.id`,
    [input.workspaceId, input.platform, JSON.stringify(input.postIds)],
  );
}
// Social preparation has a smaller body cap and requires a live semantic
// index. Keep the existing Dataset answer and corpus contracts independent.
const GENERATION_SOURCE_EVIDENCE_LIMIT = 100;
const socialEligibleSql =
  generationEligibleSql +
  `
 AND jsonb_typeof(r.observed->'body')='string'
 AND length(r.observed->>'body') <= 5000 AND btrim(r.observed->>'body') <> ''
 AND jsonb_typeof(r.patterns)='object'
 AND coalesce(jsonb_typeof(r.observed->'author'),'null') IN ('string','null')
 AND coalesce(jsonb_typeof(r.observed->'handle'),'null') IN ('string','null')
 AND NOT EXISTS (SELECT 1 FROM dataset_evidence se WHERE se.workspace_id=p.workspace_id AND se.post_id=p.id OFFSET ${GENERATION_SOURCE_EVIDENCE_LIMIT})
 AND NOT EXISTS (
   SELECT 1 FROM dataset_evidence se
   JOIN dataset_recordings sr ON sr.id=se.recording_id AND sr.workspace_id=se.workspace_id
   WHERE se.workspace_id=p.workspace_id AND se.post_id=p.id
     AND (sr.cancelled OR sr.generation <> se.generation OR se.generation<1 OR sr.permission_version<1)
 )`;
// PostgreSQL renders UUIDs in lowercase. Keep other source keys opaque.
const postId = z.uuid();
const excludedPosts = z
  .array(
    z
      .string()
      .min(1)
      .max(200)
      .transform((value) =>
        postId.safeParse(value).success ? value.toLowerCase() : value,
      ),
  )
  .max(100)
  .default([]);
const socialIndex = scopeSchema.extend({
  exclusions: excludedPosts,
  embeddingModel: z.string().trim().min(1).max(200),
  dimensions: z.number().int().min(1).max(10000),
});

// A positive norm alone does not guarantee usable pgvector cosine results.
// Extreme float32 values can yield NaN even for the self-distance.
const validCosine = "(b.vector <=> b.vector) BETWEEN 0 AND 2";

// Match Social's NFKC, ECMAScript whitespace and locale-independent lowercasing.
// Use the root Unicode collation for casing and byte equality for the key,
// regardless of the database's default locale.
const socialCandidates = String.raw`WITH eligible AS (${socialEligibleSql}), scoped AS (
  SELECT e.*, lower(btrim(regexp_replace(
    normalize(e.observed->>'body', NFKC) COLLATE "C",
    '[\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+',
    ' ', 'g')) COLLATE "unicode") COLLATE "C" AS body_key
  FROM eligible e WHERE e.workspace_id=$1 AND e.observed->>'platform'=$2
    AND NOT ($3::jsonb ? e.id::text)
), candidates AS (SELECT * FROM scoped WHERE body_key<>'')`;
const semanticIndex = `JOIN dataset_embeddings b
  ON b.workspace_id=e.workspace_id AND b.revision_id=e.revision_id
  AND b.model=$4 AND vector_dims(b.vector)=$5 AND ${validCosine}`;

// Probe only. The owner reserves a call atomically at the paid embedding step.
export async function socialRetrievalAvailable(
  tx: GenerationReadTx,
  raw: z.input<typeof socialIndex> & { callLimit: number },
): Promise<boolean> {
  const input = socialIndex
    .extend({ callLimit: z.number().int().positive() })
    .parse(raw);
  const [result] = await tx.query(
    `${socialCandidates}, indexed AS (
       SELECT e.body_key FROM candidates e ${semanticIndex} LIMIT 1
     )
     SELECT EXISTS (SELECT 1 FROM indexed i JOIN candidates c ON c.body_key<>i.body_key)
       AND NOT EXISTS (SELECT 1 FROM dataset_budget
         WHERE workspace_id=$1 AND calls>=least(call_limit,$6)) AS ready`,
    [
      input.workspaceId,
      input.platform,
      JSON.stringify(input.exclusions),
      input.embeddingModel,
      input.dimensions,
      input.callLimit,
    ],
  );
  return result?.ready === true;
}

type RankInput = z.infer<typeof scopeSchema> & {
  query: string;
  vector: number[];
  embeddingModel: string;
};

const rankingQuery = z.string().min(1).max(4000);
const rankingModel = z.string().min(1).max(200);

function requireRankingQuery(query: string) {
  if (Array.from(query).length > 2000 || !query.trim())
    throw new Error("INVALID_GENERATION_QUERY");
}

function parseRankInput(raw: RankInput) {
  const input = scopeSchema
    .extend({
      query: rankingQuery,
      vector: z.array(z.number().finite()).min(1).max(10000),
      embeddingModel: rankingModel,
    })
    .parse(raw);
  requireRankingQuery(input.query);
  if (!input.vector.some((n) => n !== 0))
    throw new Error("INVALID_GENERATION_VECTOR");
  return input;
}

export async function rankGenerationExamples(
  tx: GenerationReadTx,
  raw: RankInput,
) {
  const input = parseRankInput(raw);
  const base = `WITH eligible AS (${generationEligibleSql}) SELECT e.*, ${sourcePermissions} AS source_permissions FROM eligible e
    WHERE e.workspace_id=$1 AND e.observed->>'platform'=$2`;
  const keyword = await tx.query(
    `${base}
    AND ${eligibleKeywordDocumentSql} @@ plainto_tsquery('simple',$3)
    ORDER BY ts_rank(${eligibleKeywordDocumentSql},plainto_tsquery('simple',$3)) DESC,e.id LIMIT 100`,
    [input.workspaceId, input.platform, input.query],
  );
  const semantic = await tx.query(
    `${base}
    AND EXISTS (SELECT 1 FROM dataset_embeddings b WHERE b.revision_id=e.revision_id AND b.workspace_id=e.workspace_id AND b.model=$3 AND vector_dims(b.vector)=$5)
    ORDER BY (SELECT b.vector <=> $4::vector FROM dataset_embeddings b WHERE b.revision_id=e.revision_id AND b.workspace_id=e.workspace_id AND b.model=$3 AND vector_dims(b.vector)=$5),e.id LIMIT 100`,
    [
      input.workspaceId,
      input.platform,
      input.embeddingModel,
      JSON.stringify(input.vector),
      input.vector.length,
    ],
  );
  return fuse(keyword, semantic, "id");
}

const fitScope = socialIndex.extend({
  query: rankingQuery,
  embeddingModel: rankingModel,
});
export const socialFitCandidateLimit = 100;

// An optimistic fit bound before the paid query embedding. As in ranking,
// keyword-only rows are eligible. Equal normalized bodies can have different
// prompt costs. Collapse only exact payloads, which differ in fixed-width
// source refs, and let the caller require distinct bodies when testing pairs.
export async function socialFitCandidates(
  tx: GenerationReadTx,
  raw: z.infer<typeof fitScope>,
  after?: { bodyBytes: number; id: string },
) {
  const input = fitScope.parse(raw);
  requireRankingQuery(input.query);
  const rows = await tx.query(
    `${socialCandidates}, representatives AS (
      SELECT DISTINCT ON (e.observed,e.patterns) e.*, octet_length(e.observed->>'body') AS bytes
      FROM candidates e LEFT ${semanticIndex}
      WHERE b.revision_id IS NOT NULL
        OR ${eligibleKeywordDocumentSql} @@ plainto_tsquery('simple',$6)
      ORDER BY e.observed,e.patterns,e.id
    ), bounded AS (
      SELECT * FROM representatives
      WHERE $7::integer IS NULL OR (bytes,id) > ($7::integer,$8::uuid)
      ORDER BY bytes,id LIMIT ${socialFitCandidateLimit}
    )
    SELECT e.id,e.revision_id,e.observed,e.patterns,${socialPermissions} AS source_permissions
    FROM bounded e ORDER BY e.bytes,e.id`,
    [
      input.workspaceId,
      input.platform,
      JSON.stringify(input.exclusions),
      input.embeddingModel,
      input.dimensions,
      input.query,
      after?.bodyBytes ?? null,
      after?.id ?? null,
    ],
  );
  return fitRows.parse(rows);
}

export async function rankSocialGenerationExamples(
  tx: GenerationReadTx,
  raw: RankInput & { dimensions: number; exclusions?: string[] },
) {
  const { dimensions, exclusions, ...fields } = raw;
  if (!Number.isSafeInteger(dimensions) || dimensions !== fields.vector.length)
    throw new Error("INVALID_GENERATION_VECTOR");
  const input = parseRankInput(fields);
  const scope = [
    input.workspaceId,
    input.platform,
    JSON.stringify(excludedPosts.parse(exclusions)),
  ];
  // Keep the best permitted representative in each channel before limiting
  // either one. A keyword hit need not itself have an embedding.
  const keyword = await tx.query(
    `${socialCandidates}, ranked AS (
      SELECT DISTINCT ON (e.body_key) e.*, ts_rank(${eligibleKeywordDocumentSql},plainto_tsquery('simple',$4)) AS relevance
      FROM candidates e WHERE ${eligibleKeywordDocumentSql} @@ plainto_tsquery('simple',$4)
      ORDER BY e.body_key,relevance DESC,e.id
    ) SELECT e.*, ${socialPermissions} AS source_permissions FROM ranked e
      ORDER BY e.relevance DESC,e.id LIMIT 100`,
    [...scope, input.query],
  );
  const semantic = await tx.query(
    `${socialCandidates}, ranked AS (
      SELECT DISTINCT ON (e.body_key) e.*, b.vector <=> $6::vector AS distance
      FROM candidates e ${semanticIndex}
      WHERE ($6::vector <=> $6::vector) BETWEEN 0 AND 2
      ORDER BY e.body_key,distance,e.id
    ) SELECT e.*, ${socialPermissions} AS source_permissions FROM ranked e
      ORDER BY e.distance,e.id LIMIT 100`,
    [...scope, input.embeddingModel, dimensions, JSON.stringify(input.vector)],
  );
  if (!semantic.length) throw new Error("GENERATION_SEMANTIC_UNAVAILABLE");
  return fuse(keyword, semantic, "body_key");
}

// When different posts represent the same social body, retain the semantic
// hit's complete identity and permissions. Only the rank scores are combined.
function fuse(keyword: Row[], semantic: Row[], identity: "id" | "body_key") {
  const scores = new Map<string, { row: Row; score: number }>();
  for (const list of [keyword, semantic])
    list.forEach((row, index) => {
      const key = String(row[identity]);
      scores.set(key, {
        row,
        score: (scores.get(key)?.score ?? 0) + 1 / (60 + index + 1),
      });
    });
  return [...scores.values()].sort(
    (a, b) =>
      b.score - a.score || String(a.row.id).localeCompare(String(b.row.id)),
  );
}

export const GENERATION_SOURCE_POST_LIMIT = 5;
export const generationSourceIdentitySchema = z.strictObject({
  postId: z.uuid(),
  revisionId: z.uuid(),
  evidence: z
    .array(
      z.strictObject({
        evidenceId: z.uuid(),
        evidenceGeneration: z.number().int().positive(),
        recordingId: z.uuid(),
        recordingGeneration: z.number().int().positive(),
        permissionVersion: z.number().int().positive(),
      }),
    )
    .min(1)
    .max(GENERATION_SOURCE_EVIDENCE_LIMIT),
});
const fitRows = z
  .array(
    z.object({
      id: z.uuid(),
      revision_id: z.uuid(),
      observed: z.object({
        platform: scopeSchema.shape.platform,
        body: z.string().min(1),
        author: z.string().nullish(),
        handle: z.string().nullish(),
      }),
      patterns: z.record(z.string(), z.unknown()),
      source_permissions: generationSourceIdentitySchema.shape.evidence,
    }),
  )
  .max(socialFitCandidateLimit);

const generationSourceRowSchema = generationSourceIdentitySchema.extend({
  excerpt: z.string().min(1).max(8000),
});
const contextSelection = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("keyword"),
    workspaceId: z.uuid(),
    query: z.string().trim().min(1).max(2000),
  }),
  z.strictObject({
    kind: z.literal("posts"),
    workspaceId: z.uuid(),
    postIds: z.array(z.uuid()).min(1).max(GENERATION_SOURCE_POST_LIMIT),
  }),
]);

/** Uses model-eligible records and the Dataset keyword ranking within the
 * caller's authorized, workspace-locked transaction. */
export async function loadGenerationSourceContext(
  tx: GenerationReadTx,
  raw: z.input<typeof contextSelection>,
) {
  const input = contextSelection.parse(raw);
  const keyword = input.kind === "keyword";
  const predicate = keyword
    ? `${eligibleKeywordDocumentSql} @@ plainto_tsquery('simple',$2)`
    : "e.id=ANY($2::uuid[])";
  const rank = keyword
    ? `ts_rank(${eligibleKeywordDocumentSql},plainto_tsquery('simple',$2))`
    : "0";
  return z.array(generationSourceRowSchema).parse(
    await tx.query(
      `WITH eligible AS (${generationEligibleSql}), chosen AS (
        SELECT e.id, e.workspace_id, e.revision_id, left(e.observed->>'body',4000) AS excerpt, ${rank} AS rank
        FROM eligible e WHERE e.workspace_id=$1 AND ${predicate}
        ORDER BY rank DESC,e.id LIMIT ${GENERATION_SOURCE_POST_LIMIT}
      )
      SELECT c.id AS "postId",c.revision_id AS "revisionId",c.excerpt,
        (SELECT jsonb_agg(jsonb_build_object('evidenceId', e.id, 'evidenceGeneration',e.generation,
            'recordingId',r.id,'recordingGeneration',r.generation,'permissionVersion',r.permission_version) ORDER BY e.id)
         FROM (
           SELECT id,recording_id,generation FROM dataset_evidence
           WHERE workspace_id=c.workspace_id AND post_id=c.id ORDER BY id LIMIT ${GENERATION_SOURCE_EVIDENCE_LIMIT + 1}
         ) e JOIN dataset_recordings r ON r.workspace_id=c.workspace_id AND r.id=e.recording_id
        ) AS evidence
      FROM chosen c ORDER BY c.rank DESC,c.id`,
      [
        input.workspaceId,
        input.kind === "keyword" ? input.query : input.postIds,
      ],
    ),
  );
}
