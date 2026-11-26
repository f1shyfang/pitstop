/** Operator preparation for a scoped SQL connector; no database credentials. */
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { inspiration } from "@repo/datasets";
import { parseCorpus } from "@repo/datasets/corpus";
import {
  corpusId,
  generationEligibleSql,
  type LyraComment,
  type LyraPost,
  lyraCorpora,
} from "@repo/datasets-infrastructure";

const root = ".dataset-storage/lyra-supabase-ops";
const source = JSON.parse(await readFile(`${root}/source.json`, "utf8")) as {
  commit: string;
  posts: LyraPost[];
  comments: LyraComment[];
};
const actor = "user_3LOLPjZ4ASpBsnGtGn1Gcr6yGIq";
const namespace = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
const workspace = corpusId(
  namespace,
  `${actor}:supabase-lyra-${source.commit}`,
);
const q = (value: string) => `'${value.replaceAll("'", "''")}'`;
const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");
const emit = async (name: string, value: unknown) => {
  const json = JSON.stringify(value);
  await writeFile(`${root}/${name}.json`, json);
  await writeFile(`${root}/${name}.b64`, gzipSync(json).toString("base64"));
};
await mkdir(root, { recursive: true });
const corpora = lyraCorpora(source.commit, source.posts, source.comments);
const manifests = [];
const stageQueries: string[] = [];
const declaration =
  "User authorized importing Lyra posts and comments into Slowlane Supabase, app search, and Relay with existing keys. Source text and automated CSV labels remain unverified.";
let admission = `BEGIN; SELECT pg_advisory_xact_lock(hashtext('lyra-supabase-admission')); DO $g$ BEGIN IF NOT EXISTS(SELECT 1 FROM dataset_memberships m JOIN dataset_workspaces w ON w.id=m.workspace_id WHERE m.user_id=${q(actor)} AND m.role='administrator' AND m.enabled AND w.enabled) THEN RAISE EXCEPTION 'Administrator authority missing'; END IF; END $g$; INSERT INTO dataset_workspaces(id,name) VALUES(${q(workspace)},'LinkedIn post library') ON CONFLICT DO NOTHING; INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES(${q(workspace)},${q(actor)},'administrator') ON CONFLICT DO NOTHING; SELECT id FROM dataset_workspaces WHERE id=${q(workspace)} FOR UPDATE; DO $g$ BEGIN IF NOT EXISTS(SELECT 1 FROM dataset_memberships m JOIN dataset_workspaces w ON w.id=m.workspace_id WHERE w.id=${q(workspace)} AND m.user_id=${q(actor)} AND m.role='administrator' AND m.enabled AND w.enabled) THEN RAISE EXCEPTION 'Workspace authority missing'; END IF; END $g$;`;
const indexBatches = [];
for (const corpus of corpora) {
  const records = parseCorpus(corpus.text);
  const sha = hash(corpus.text),
    sourceId = corpusId(workspace, `corpus:${corpus.key}`);
  const objectKey = `${workspace}/${sourceId}/database-source-${sha}.jsonl`;
  const sourceRef = `https://github.com/f1shyfang/lyra_hackathon/tree/${source.commit}/data#${corpus.key}`;
  const rows = records.map((record) => ({
    post_id: corpusId(workspace, `${corpus.key}:${record.postId}`),
    revision_id: corpusId(workspace, `${corpus.key}:${record.postId}:revision`),
    observed: record.observed,
    patterns: record.patterns,
    model_versions: {
      ...record.modelVersions,
      sourcePostId: record.postId,
      sourceReviewState: record.reviewState,
      sourceRecording: record.sourceRecording,
      sourceRef,
      sourceSha256: sha,
      corpusKey: corpus.key,
    },
  }));
  for (let start = 0; start < rows.length; start += 150) {
    const values = rows
      .slice(start, start + 150)
      .map(
        (row) =>
          `(${q(corpus.key)},${q(row.post_id)},${q(row.revision_id)},${q(JSON.stringify(row))}::jsonb)`,
      )
      .join(",");
    stageQueries.push(
      `INSERT INTO lyra_import.corpus_rows VALUES ${values} ON CONFLICT(corpus_key,post_id) DO UPDATE SET record=CASE WHEN lyra_import.corpus_rows.record=EXCLUDED.record THEN EXCLUDED.record ELSE NULL END;`,
    );
  }
  const metadata = {
    kind: "jsonl-corpus",
    key: corpus.key,
    count: rows.length,
    sourceRef,
    sourceSha256: sha,
    platform: "linkedin",
    sourceStorage: "database",
    topics: [
      ...new Set(
        records.map((record) => record.patterns.topic).filter(Boolean),
      ),
    ].slice(0, 50),
    admission:
      "user-authorized dataset use; source claims and extraction are not fact-verified",
  };
  const selection = `SELECT * FROM lyra_import.corpus_rows WHERE corpus_key=${q(corpus.key)}`;
  admission += `DO $source$ BEGIN
 IF (SELECT count(*) FROM lyra_import.corpus_rows WHERE corpus_key=${q(corpus.key)})<>${rows.length} THEN RAISE EXCEPTION 'Incomplete staged corpus'; END IF;
 IF EXISTS(SELECT 1 FROM dataset_recordings WHERE id=${q(sourceId)}) THEN
  IF NOT EXISTS(SELECT 1 FROM dataset_recordings WHERE id=${q(sourceId)} AND workspace_id=${q(workspace)} AND deleted_at IS NULL AND sha256=${q(sha)} AND metadata->>'key'=${q(corpus.key)}) OR (SELECT count(*) FROM dataset_evidence WHERE recording_id=${q(sourceId)})<>${rows.length} OR EXISTS(SELECT 1 FROM (${selection}) x LEFT JOIN dataset_posts p ON p.id=x.post_id AND p.workspace_id=${q(workspace)} LEFT JOIN dataset_revisions r ON r.id=p.current_revision_id AND r.workspace_id=p.workspace_id WHERE p.id IS NULL OR p.deleted_at IS NOT NULL OR p.suspended OR p.canonical_id IS NOT NULL OR p.current_revision_id<>x.revision_id OR r.state<>'approved' OR r.observed IS DISTINCT FROM x.record->'observed' OR r.patterns IS DISTINCT FROM x.record->'patterns') THEN RAISE EXCEPTION 'Admitted corpus changed'; END IF;
 ELSE
  IF EXISTS(SELECT 1 FROM (${selection}) x JOIN dataset_posts p ON p.id=x.post_id) THEN RAISE EXCEPTION 'Post identity conflict'; END IF;
  INSERT INTO dataset_recordings(id,workspace_id,uploader_id,filename,media_type,bytes,object_key,sha256,upload_state,permissions,metadata,declaration) VALUES(${q(sourceId)},${q(workspace)},${q(actor)},${q(`${corpus.key}.jsonl`)},'application/x-ndjson',${Buffer.byteLength(corpus.text)},${q(objectKey)},${q(sha)},'ready','{"internalReview":"allowed","externalModel":"allowed","downstreamUse":"allowed"}',${q(JSON.stringify(metadata))}::jsonb,${q(declaration)});
  INSERT INTO dataset_posts(id,workspace_id) SELECT post_id,${q(workspace)} FROM (${selection}) x;
  INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,model_versions,state,created_by) SELECT revision_id,${q(workspace)},post_id,record->'observed',record->'patterns',record->'model_versions','approved',${q(actor)} FROM (${selection}) x;
  UPDATE dataset_posts p SET current_revision_id=x.revision_id FROM (${selection}) x WHERE p.workspace_id=${q(workspace)} AND p.id=x.post_id;
  INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics) SELECT ${q(workspace)},post_id,${q(sourceId)},1,post_id::text,'[]'::jsonb,record->'observed'->'metrics' FROM (${selection}) x;
  INSERT INTO dataset_decisions(workspace_id,subject_id,revision_id,actor_id,action,reason) SELECT ${q(workspace)},post_id,revision_id,${q(actor)},'approve',${q(declaration)} FROM (${selection}) x;
 END IF; END $source$;`;
  await writeFile(`${root}/${corpus.key}.jsonl`, corpus.text, { mode: 0o600 });
  manifests.push({
    key: corpus.key,
    sourceId,
    objectKey,
    sha,
    count: rows.length,
    localFile: `${root}/${corpus.key}.jsonl`,
  });
  let start = 0;
  while (start < rows.length) {
    const batch = [];
    let bytes = 0;
    while (start < rows.length && batch.length < 64) {
      const row = rows[start],
        text = inspiration(row.observed, row.patterns),
        size = Buffer.byteLength(text);
      if (batch.length && bytes + size > 200000) break;
      if (size > 200000) throw new Error("Oversized embedding observation");
      batch.push({
        postId: row.post_id,
        revisionId: row.revision_id,
        text,
        contentHash: hash(text),
      });
      bytes += size;
      start++;
    }
    const batchIndex: number = indexBatches.length;
    const requestId = corpusId(
      workspace,
      `embedding:${sha}:${batch.map((r) => r.revisionId).join(":")}`,
    );
    const postIds = batch.map((r) => q(r.postId)).join(",");
    const revisions = batch.map((r) => q(r.revisionId)).join(",");
    const guards = `SELECT id FROM dataset_workspaces WHERE id=${q(workspace)} FOR UPDATE; DO $g$ BEGIN IF NOT EXISTS(SELECT 1 FROM dataset_workspaces w JOIN dataset_memberships m ON m.workspace_id=w.id WHERE w.id=${q(workspace)} AND w.enabled AND m.user_id=${q(actor)} AND m.role='administrator' AND m.enabled) THEN RAISE EXCEPTION 'Workspace authority changed'; END IF; IF (WITH eligible AS (${generationEligibleSql}) SELECT count(*) FROM eligible e WHERE e.workspace_id=${q(workspace)} AND e.id IN (${postIds}) AND e.revision_id IN (${revisions}))<>${batch.length} THEN RAISE EXCEPTION 'Corpus permissions or revisions changed'; END IF; END $g$;`;
    const reserve = `BEGIN; ${guards} DO $budget$ BEGIN IF NOT EXISTS(SELECT 1 FROM dataset_pricing_validation WHERE policy='relay-low-cost-2026-11-04' AND status='verified' AND valid_until>now()) THEN RAISE EXCEPTION 'Pricing verification expired'; END IF; IF EXISTS(SELECT 1 FROM dataset_spending_requests WHERE id=${q(requestId)}) THEN RAISE EXCEPTION 'Batch already reserved; inspect saved result before retry'; END IF; INSERT INTO dataset_budget(workspace_id,calls,call_limit) VALUES(${q(workspace)},0,250) ON CONFLICT DO NOTHING; UPDATE dataset_budget SET calls=calls+1 WHERE workspace_id=${q(workspace)} AND calls<LEAST(call_limit,250); IF NOT FOUND THEN RAISE EXCEPTION 'AI call allowance exhausted'; END IF; INSERT INTO dataset_spending(workspace_id,limit_microusd) VALUES(${q(workspace)},5000000) ON CONFLICT DO NOTHING; UPDATE dataset_spending SET committed_microusd=committed_microusd+6600 WHERE workspace_id=${q(workspace)} AND committed_microusd+6600<=LEAST(limit_microusd,5000000); IF NOT FOUND THEN RAISE EXCEPTION 'AI dollar allowance exhausted'; END IF; INSERT INTO dataset_spending_requests(id,workspace_id,reserved_microusd) VALUES(${q(requestId)},${q(workspace)},6600); END $budget$; COMMIT;`;
    await emit(`index-${String(batchIndex).padStart(3, "0")}`, {
      batchIndex,
      workspace,
      sourceId,
      requestId,
      guards,
      rows: batch,
    });
    await emit(`reserve-${String(batchIndex).padStart(3, "0")}`, {
      query: reserve,
    });
    indexBatches.push({ batchIndex, count: batch.length, requestId });
  }
}
admission += `UPDATE dataset_workspaces SET epoch=epoch+1 WHERE id=${q(workspace)}; UPDATE dataset_exports SET status='stale' WHERE workspace_id=${q(workspace)} AND status IN ('ready','pending'); COMMIT;`;
await emit("admission", { query: admission });
let packet = "",
  stage = 0;
for (const query of stageQueries) {
  if (packet && packet.length + query.length > 900000) {
    await emit(`stage-${String(stage++).padStart(3, "0")}`, {
      query: `BEGIN;SET LOCAL standard_conforming_strings=on;${packet}COMMIT;`,
    });
    packet = "";
  }
  packet += query;
}
if (packet)
  await emit(`stage-${String(stage++).padStart(3, "0")}`, {
    query: `BEGIN;SET LOCAL standard_conforming_strings=on;${packet}COMMIT;`,
  });
await emit("retrieval-plan", {
  commit: source.commit,
  workspace,
  actor,
  posts: source.posts.length,
  comments: source.comments.length,
  stagePackets: stage,
  manifests,
  indexBatches,
});
console.log(
  JSON.stringify({
    workspace,
    posts: source.posts.length,
    comments: source.comments.length,
    stagePackets: stage,
    indexBatches: indexBatches.length,
  }),
);
