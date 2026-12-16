/** One operator-authorized embedding batch after its Supabase reservation. */
import { readFile, writeFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { createOpenAI } from "@ai-sdk/openai";
import { embedMany } from "ai";

const { values } = parseArgs({
  options: { batch: { type: "string" }, reserved: { type: "string" } },
});
const number = Number(values.batch);
if (!Number.isInteger(number) || number < 0 || number > 999)
  throw new Error("Choose an explicit batch");
const root = ".dataset-storage/lyra-supabase-ops",
  id = String(number).padStart(3, "0");
const input = JSON.parse(await readFile(`${root}/index-${id}.json`, "utf8"));
if (values.reserved !== input.requestId)
  throw new Error("A matching Supabase batch reservation is required");
const q = (s: string) => `'${s.replaceAll("'", "''")}'`;
try {
  let result: { embeddings: number[][]; tokens: number };
  try {
    result = JSON.parse(await readFile(`${root}/vectors-${id}.json`, "utf8"));
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") throw error;
    if (!process.env.OPENAI_API_KEY)
      throw new Error("The existing OpenAI key is required");
    if (
      input.rows.length > 64 ||
      input.rows.reduce(
        (n: number, r: { text: string }) => n + Buffer.byteLength(r.text),
        0,
      ) > 200000
    )
      throw new Error("Embedding batch exceeds its reviewed limit");
    const response = await embedMany({
      model: createOpenAI({
        apiKey: process.env.OPENAI_API_KEY,
      }).embeddingModel("text-embedding-3-small"),
      values: input.rows.map((r: { text: string }) => r.text),
      maxRetries: 0,
      maxParallelCalls: 1,
      abortSignal: AbortSignal.timeout(60000),
    });
    result = { embeddings: response.embeddings, tokens: response.usage.tokens };
    await writeFile(`${root}/vectors-${id}.json`, JSON.stringify(result), {
      mode: 0o600,
    });
  }
  if (
    !Number.isSafeInteger(result.tokens) ||
    result.tokens < 0 ||
    result.tokens > 300000 ||
    result.embeddings.length !== input.rows.length ||
    result.embeddings.some(
      (v) =>
        v.length !== 1536 ||
        !v.some((n) => n !== 0) ||
        v.some((n) => !Number.isFinite(n)),
    )
  )
    throw new Error("Embedding response failed validation");
  const charged = Math.ceil(result.tokens * 0.022);
  const entries = input.rows.map(
    (r: { revisionId: string; contentHash: string }, n: number) => ({
      revision_id: r.revisionId,
      content_hash: r.contentHash,
      // pgvector stores float32: shorten decimal text only when it round-trips
      // to the exact same float32 value. Provider results remain cached intact.
      vector: result.embeddings[n].map((value) => {
        const compact = Number(value.toPrecision(8));
        if (Math.fround(compact) === Math.fround(value)) return compact;
        const precise = Number(value.toPrecision(9));
        if (Math.fround(precise) !== Math.fround(value))
          throw new Error("Float32 round-trip failed");
        return precise;
      }),
    }),
  );
  const query = `BEGIN; ${input.guards} INSERT INTO dataset_embeddings(workspace_id,revision_id,model,content_hash,vector) SELECT ${q(input.workspace)},x.revision_id,'text-embedding-3-small',x.content_hash,x.vector::text::extensions.vector FROM jsonb_to_recordset(${q(JSON.stringify(entries))}::jsonb) x(revision_id uuid,content_hash text,vector jsonb) ON CONFLICT(revision_id,model) DO UPDATE SET content_hash=EXCLUDED.content_hash,vector=EXCLUDED.vector; DO $settle$ DECLARE reserved bigint; BEGIN SELECT reserved_microusd INTO reserved FROM dataset_spending_requests WHERE id=${q(input.requestId)} AND workspace_id=${q(input.workspace)} AND charged_microusd IS NULL AND reserved_microusd>=${charged} FOR UPDATE; IF FOUND THEN UPDATE dataset_spending_requests SET charged_microusd=${charged} WHERE id=${q(input.requestId)}; UPDATE dataset_spending SET committed_microusd=committed_microusd-(reserved-${charged}) WHERE workspace_id=${q(input.workspace)}; ELSIF NOT EXISTS(SELECT 1 FROM dataset_spending_requests WHERE id=${q(input.requestId)} AND workspace_id=${q(input.workspace)} AND charged_microusd=${charged}) THEN RAISE EXCEPTION 'Spending reservation missing'; END IF; END $settle$; COMMIT;`;
  const payload = JSON.stringify({ query });
  const encoded = gzipSync(payload).toString("base64");
  await writeFile(`${root}/commit-${id}.b64`, encoded, { mode: 0o600 });
  console.log(
    JSON.stringify({
      batch: number,
      requestId: input.requestId,
      records: entries.length,
      tokens: result.tokens,
      chargedMicrousd: charged,
      packetBytes: encoded.length,
    }),
  );
} catch (error) {
  console.error(
    JSON.stringify({
      error: "Embedding batch stopped",
      batch: number,
      message:
        error instanceof Error
          ? error.message.split("\n")[0].slice(0, 200)
          : "Unknown error",
    }),
  );
  process.exitCode = 1;
}
