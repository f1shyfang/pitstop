import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { parseCorpus } from "@repo/datasets/corpus";
import {
  corpusId,
  lyraCorpora,
  reconstructLyraSource,
} from "@repo/datasets-infrastructure";

const root = ".dataset-storage/lyra-supabase-ops";
const source = JSON.parse(await readFile(`${root}/source.json`, "utf8")),
  plan = JSON.parse(await readFile(`${root}/retrieval-plan.json`, "utf8"));
const pg = new PGlite();
await pg.waitReady;
const hash = (s: string | Uint8Array) =>
  createHash("sha256").update(s).digest("hex");
const checks = [];
try {
  for (const corpus of lyraCorpora(
    source.commit,
    source.posts,
    source.comments,
  )) {
    const sha = hash(corpus.text),
      sourceRef = `https://github.com/f1shyfang/lyra_hackathon/tree/${source.commit}/data#${corpus.key}`;
    const rows = parseCorpus(corpus.text).map((record) => ({
      post_id: corpusId(plan.workspace, `${corpus.key}:${record.postId}`),
      revision_id: corpusId(
        plan.workspace,
        `${corpus.key}:${record.postId}:revision`,
      ),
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
    const canonical = await pg.query<{ record: string }>(
      "SELECT value::text AS record FROM jsonb_array_elements($1::jsonb) value ORDER BY value->>'post_id'",
      [JSON.stringify(rows)],
    );
    const digest = hash(canonical.rows.map((row) => hash(row.record)).join(""));
    const reconstructed = reconstructLyraSource(
      canonical.rows.map((row) => ({ record: JSON.parse(row.record) })),
    );
    if (hash(reconstructed) !== sha || reconstructed.toString() !== corpus.text)
      throw new Error("Canonical source reconstruction mismatch");
    checks.push({
      key: corpus.key,
      records: rows.length,
      sourceSha256: sha,
      recordDigest: digest,
    });
  }
  const quote = (s: string) => `'${s.replaceAll("'", "''")}'`;
  const values = checks
    .map((c) => `(${quote(c.key)},${quote(c.recordDigest)},${c.records})`)
    .join(",");
  const query = `WITH expected(corpus_key,digest,n) AS(VALUES${values}),actual AS(SELECT corpus_key,count(*) AS n,encode(extensions.digest(string_agg(encode(extensions.digest(record::text,'sha256'),'hex'),'' ORDER BY post_id),'sha256'),'hex') AS digest FROM lyra_import.corpus_rows GROUP BY corpus_key) SELECT jsonb_build_object('corpora',count(*),'matching',count(*) FILTER(WHERE expected.digest=actual.digest AND expected.n=actual.n),'mismatches',jsonb_agg(expected.corpus_key) FILTER(WHERE expected.digest IS DISTINCT FROM actual.digest OR expected.n IS DISTINCT FROM actual.n)) AS verification FROM expected LEFT JOIN actual USING(corpus_key);`;
  await writeFile(`${root}/verify-records.json`, JSON.stringify({ query }));
  await writeFile(
    `${root}/source-integrity.json`,
    `${JSON.stringify({ corpora: checks.length, records: checks.reduce((n, c) => n + c.records, 0), checks }, null, 2)}\n`,
  );
  console.log(
    JSON.stringify({
      verifiedSourceCorpora: checks.length,
      verifiedObservations: checks.reduce((n, c) => n + c.records, 0),
    }),
  );
} finally {
  await pg.close();
}
