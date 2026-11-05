import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadFrozenLibraryFixtures } from "@repo/datasets/library-fixtures";

type Source = { id: string; body: string };
type Query = { id: string; partition: string; category: string; query: string };
type Mode = "keyword" | "semantic" | "hybrid";
type Adapter = {
  /** Keyword must use the real local production keyword engine, with no provider requests.
   * Each semantic/hybrid invocation may make one request, charged by the runner before entry.
   * Charge any extra requests through consumeAllowance BEFORE dispatch. Never retry uncharged.
   */
  retrieve(input: {
    query: Query;
    sources: Source[];
    mode: Mode;
    consumeAllowance: () => void;
  }): Promise<string[]>;
  /** Optional index setup: first request is charged before entry; charge extras explicitly. */
  prepare?: (input: {
    sources: Source[];
    consumeAllowance: () => void;
  }) => Promise<void>;
  close?: () => Promise<void>;
  modelVersion: string;
};
const fixtureRoot = resolve(
  import.meta.dirname,
  "../test-harness/post-library-evaluation",
);
const {
  manifest,
  corpus: sources,
  queries: allQueries,
} = await loadFrozenLibraryFixtures(fixtureRoot);
const queries = allQueries.filter((x) => x.partition === "heldout");
if (process.env.POST_LIBRARY_EVAL_PROVIDER_OPT_IN !== "true")
  throw new Error(
    "Provider execution blocked: set POST_LIBRARY_EVAL_PROVIDER_OPT_IN=true explicitly",
  );
const integerBudget = (name: string, max: number, fallback?: number) => {
  const raw = process.env[name];
  const value =
    raw === undefined && fallback !== undefined ? fallback : Number(raw);
  if (raw === "" || !Number.isSafeInteger(value) || value < 0 || value > max)
    throw new Error(`${name} must be an integer from 0 to ${max}`);
  return value;
};
const indexAllowance = integerBudget(
  "POST_LIBRARY_EVAL_INDEX_ALLOWANCE",
  sources.length,
  0,
);
const allowance = integerBudget(
  "POST_LIBRARY_EVAL_ALLOWANCE",
  queries.length * 2 + indexAllowance,
);
const adapterPath = process.env.POST_LIBRARY_RETRIEVAL_ADAPTER;
if (!adapterPath)
  throw new Error(
    "POST_LIBRARY_RETRIEVAL_ADAPTER must point to an isolated read-only adapter module",
  );
const adapterModule = (await import(
  pathToFileURL(resolve(adapterPath)).href
)) as { default?: Adapter; adapter?: Adapter };
const adapter = adapterModule.default ?? adapterModule.adapter;
if (
  !adapter ||
  typeof adapter.retrieve !== "function" ||
  typeof adapter.modelVersion !== "string" ||
  !adapter.modelVersion.trim()
)
  throw new Error(
    "Adapter must export retrieve and a pinned modelVersion; imports must not make provider calls",
  );
let consumed = 0,
  indexConsumed = 0;
const consumeAllowance = () => {
  if (consumed >= allowance)
    throw new Error(
      "Separate evaluation allowance exhausted before provider attempt",
    );
  consumed++;
};
const consumeIndex = () => {
  if (indexConsumed >= indexAllowance)
    throw new Error("Index allowance exhausted before provider attempt");
  consumeAllowance();
  indexConsumed++;
};
try {
  if (adapter.prepare) {
    consumeIndex();
    await adapter.prepare({ sources, consumeAllowance: consumeIndex });
  }
  const retrieval: { queryId: string; rankings: Record<Mode, string[]> }[] = [];
  for (const query of queries) {
    const rankings = {} as Record<Mode, string[]>;
    for (const mode of ["keyword", "semantic", "hybrid"] as const) {
      if (mode !== "keyword") consumeAllowance();
      const ids = await adapter.retrieve({
        query,
        sources,
        mode,
        consumeAllowance:
          mode === "keyword"
            ? () => {
                throw new Error(
                  "Keyword retrieval must use the local production engine",
                );
              }
            : consumeAllowance,
      });
      if (
        !Array.isArray(ids) ||
        ids.some((x) => typeof x !== "string") ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => !sources.some((source) => source.id === id))
      )
        throw new Error(
          `Invalid or out-of-corpus ${mode} ranking for ${query.id}`,
        );
      rankings[mode] = ids;
    }
    retrieval.push({ queryId: query.id, rankings });
  }
  const outPath = resolve(
    process.argv[2] ?? "post-library-retrieval-predictions.json",
  );
  if (outPath === fixtureRoot || outPath.startsWith(`${fixtureRoot}/`))
    throw new Error(
      "Output cannot overwrite frozen fixtures or adjudicated human artifacts",
    );
  const metadata = {
    fixtureVersion: manifest.fixtureVersion,
    corpusSha256: manifest.source.sha256,
    retrievalCorpusSha256: manifest.retrievalCorpus.sha256,
    modelVersion: adapter.modelVersion,
    providerCallsCharged: consumed,
    providerCallCap: allowance,
    indexCallsCharged: indexConsumed,
    indexCallCap: indexAllowance,
  };
  await writeFile(
    outPath,
    `${JSON.stringify({ retrieval, metadata }, null, 2)}\n`,
    { encoding: "utf8", flag: "wx" },
  );
  console.log(
    JSON.stringify(
      {
        status: "RETRIEVAL_RUN_COMPLETE",
        output: outPath,
        queryCount: queries.length,
        sourceCount: sources.length,
        modeCount: 3,
        ...metadata,
      },
      null,
      2,
    ),
  );
} finally {
  await adapter.close?.();
}
