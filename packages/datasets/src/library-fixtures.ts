import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

export const frozenManifestSha256 =
  "7d9993c54bef6b5b09127017b77c8ab60b4f9a9ac27db2a9b218c526ce321947";
export const sha256 = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");
export function verifyFixtureHashes(
  files: Record<string, string>,
  expected: Record<string, string>,
) {
  if (!Object.keys(expected).length)
    throw new Error("Missing frozen fixture hashes");
  for (const [name, hash] of Object.entries(expected))
    if (
      !/^[a-f0-9]{64}$/.test(hash) ||
      files[name] === undefined ||
      sha256(files[name]) !== hash
    )
      throw new Error(`Frozen fixture SHA-256 mismatch: ${name}`);
}
/** Both entrypoints call this before reading human results or importing an adapter. */
export async function loadFrozenLibraryFixtures(base: string) {
  const manifestText = await readFile(resolve(base, "manifest.json"), "utf8");
  if (sha256(manifestText) !== frozenManifestSha256)
    throw new Error(
      "Frozen manifest SHA-256 mismatch; fixture changes require a versioned repin",
    );
  const manifest = JSON.parse(manifestText);
  const files: Record<string, string> = {};
  for (const name of Object.keys(manifest.fixtureFiles)) {
    if (name.includes("/") || name.includes("\\") || name === "manifest.json")
      throw new Error("Invalid frozen fixture filename");
    files[name] = await readFile(resolve(base, name), "utf8");
  }
  verifyFixtureHashes(files, manifest.fixtureFiles);
  const lines = (name: string): any[] =>
    files[name]
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const sources = lines("sources.jsonl"),
    corpus = lines("retrieval-corpus.jsonl"),
    queries = lines("queries.jsonl"),
    briefs = lines("briefs.jsonl");
  const equal = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  if (
    corpus.length !== 233 ||
    !equal(
      corpus.map((x) => x.id),
      manifest.retrievalCorpus.ids,
    ) ||
    new Set(corpus.map((x) => x.id)).size !== 233 ||
    corpus.some((x) => typeof x.body !== "string" || !x.body.trim())
  )
    throw new Error("Frozen retrieval corpus identities invalid");
  if (
    sources.length !== 80 ||
    !equal(
      Object.fromEntries(sources.map((x) => [x.id, x.body])),
      manifest.sourceBodies,
    ) ||
    sources.some((x) => corpus.find((c) => c.id === x.id)?.body !== x.body)
  )
    throw new Error("Frozen classification sources invalid");
  if (
    !equal(
      Object.fromEntries(queries.map((x) => [x.id, x.category])),
      manifest.queryCategories,
    ) ||
    !equal(
      queries.filter((x) => x.partition === "heldout").map((x) => x.id),
      manifest.evaluationPlan.heldoutQueryIds,
    ) ||
    !equal(
      queries.map((x) => x.id),
      manifest.evaluationPlan.allQueryIds,
    )
  )
    throw new Error("Frozen query identities/categories/partitions invalid");
  if (
    !equal(
      Object.fromEntries(briefs.map((x) => [x.id, x.sourcePostId])),
      manifest.briefAnchors,
    )
  )
    throw new Error("Frozen brief identities/anchors invalid");
  const annotations = lines("annotation-packet.jsonl"),
    relevance = lines("query-relevance-packet.jsonl"),
    reviews = lines("blind-review-packet.jsonl"),
    key = JSON.parse(files["blind-review-key.json"]);
  if (
    annotations.length !== 160 ||
    annotations.some(
      (x, i) =>
        x.sourceId !== sources[Math.floor(i / 2)].id ||
        x.annotatorId !==
          ["annotator-a-pending", "annotator-b-pending"][i % 2] ||
        x.annotationState !== "PENDING_INDEPENDENT_ANNOTATION",
    )
  )
    throw new Error("Frozen source annotation identity matrix invalid");
  if (
    relevance.length !== 120 ||
    relevance.some(
      (x, i) =>
        x.queryId !== queries[Math.floor(i / 2)].id ||
        x.annotatorId !==
          ["annotator-a-pending", "annotator-b-pending"][i % 2] ||
        x.annotationState !== "PENDING_INDEPENDENT_RELEVANCE_ANNOTATION",
    )
  )
    throw new Error("Frozen query annotation identity matrix invalid");
  const expected = new Set(
    briefs.flatMap((b) =>
      ["baseline", "reference"].flatMap((system) =>
        [1, 2, 3].map((v) => `${b.id}-${system}-${v}`),
      ),
    ),
  );
  if (
    key.items.length !== 180 ||
    new Set(key.items.map((x: any) => x.blindItemId)).size !== 180 ||
    new Set(key.items.map((x: any) => x.itemId)).size !== 180 ||
    key.items.some(
      (x: any) =>
        !expected.has(x.itemId) ||
        x.itemId !== `${x.briefId}-${x.system}-${x.variant}`,
    )
  )
    throw new Error("Frozen blind review key identity matrix invalid");
  const reviewKeys = new Set(
    reviews.map((x) => `${x.blindItemId}|${x.reviewerId}`),
  );
  if (
    reviews.length !== 360 ||
    reviewKeys.size !== 360 ||
    key.items.some((x: any) =>
      ["reviewer-a-pending", "reviewer-b-pending"].some(
        (r) => !reviewKeys.has(`${x.blindItemId}|${r}`),
      ),
    ) ||
    reviews.some((x) => x.adjudicationState !== "PENDING")
  )
    throw new Error("Frozen blind reviewer identity matrix invalid");
  let blob: Buffer | undefined;
  try {
    blob = execFileSync(
      "git",
      ["show", `${manifest.source.commit}:${manifest.source.path}`],
      {
        cwd: base,
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
  } catch {
    /* Offline/exported checkouts rely on the pinned manifest and exact file hashes above. */
  }
  if (blob) {
    if (
      sha256(blob) !== manifest.source.sha256 ||
      sha256(blob) !== manifest.retrievalCorpus.sha256
    )
      throw new Error("Pinned Git corpus blob SHA-256 mismatch");
    const seen = new Set();
    const derived = blob
      .toString("utf8")
      .trim()
      .split(/\r?\n/)
      .map((x) => JSON.parse(x))
      .filter(
        (x) =>
          x.observed?.platform === "x" &&
          x.observed?.completeness === "complete" &&
          !seen.has(x.postId) &&
          seen.add(x.postId),
      )
      .map((x) => ({ id: x.postId, body: x.observed.body }));
    if (
      !equal(derived, corpus) ||
      !equal(
        derived.slice(0, 80).map((x) => x.id),
        sources.map((x) => x.id),
      )
    )
      throw new Error("Frozen fixture differs from pinned Git corpus");
  }
  return { manifest, sources, corpus, queries, briefs };
}
