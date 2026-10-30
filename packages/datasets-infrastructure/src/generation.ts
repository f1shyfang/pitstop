import { z } from "zod";
import { type Database, eligibleSql, type Row } from "./db";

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
    AND to_tsvector('simple',coalesce(e.observed->>'author','')||' '||coalesce(e.observed->>'handle','')||' '||coalesce(e.observed->>'body','')||' '||e.patterns::text) @@ plainto_tsquery('simple',$3)
    ORDER BY ts_rank(to_tsvector('simple',coalesce(e.observed->>'author','')||' '||coalesce(e.observed->>'handle','')||' '||coalesce(e.observed->>'body','')||' '||e.patterns::text),plainto_tsquery('simple',$3)) DESC,e.id LIMIT 100`,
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
