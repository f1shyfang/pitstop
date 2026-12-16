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
const scopeSchema = z.strictObject({
  workspaceId: z.uuid(),
  platform: z.enum(["linkedin", "x"]),
});
export async function loadGenerationExamples(
  tx: GenerationReadTx,
  raw: z.infer<typeof scopeSchema> & { postIds: string[] },
): Promise<Row[]> {
  const input = scopeSchema
    .extend({ postIds: z.array(z.uuid()).min(1).max(100) })
    .parse(raw);
  return tx.query(
    `WITH eligible AS (${generationEligibleSql})
    SELECT e.*, ${sourcePermissions} AS source_permissions FROM eligible e WHERE e.workspace_id=$1 AND e.observed->>'platform'=$2
    AND e.id IN (SELECT jsonb_array_elements_text($3::jsonb)::uuid) ORDER BY e.id`,
    [input.workspaceId, input.platform, JSON.stringify(input.postIds)],
  );
}
export async function rankGenerationExamples(
  tx: GenerationReadTx,
  raw: z.infer<typeof scopeSchema> & {
    query: string;
    vector: number[];
    embeddingModel: string;
  },
): Promise<Array<{ row: Row; score: number }>> {
  const input = scopeSchema
    .extend({
      query: z.string().min(1).max(4000),
      vector: z.array(z.number().finite()).min(1).max(10000),
      embeddingModel: z.string().min(1).max(200),
    })
    .parse(raw);
  if (Array.from(input.query).length > 2000 || !input.query.trim())
    throw new Error("INVALID_GENERATION_QUERY");
  if (!input.vector.some((n) => n !== 0))
    throw new Error("INVALID_GENERATION_VECTOR");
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
  const scores = new Map<string, { row: Row; score: number }>();
  for (const list of [keyword, semantic])
    list.forEach((row, index) => {
      const key = String(row.id);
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
const GENERATION_SOURCE_EVIDENCE_LIMIT = 100;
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
