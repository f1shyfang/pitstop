import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  type LibraryRunData,
  scorePostLibraryRun,
} from "@repo/datasets/library-evaluation";
import { loadFrozenLibraryFixtures } from "@repo/datasets/library-fixtures";

const base = resolve(
  import.meta.dirname,
  "../test-harness/post-library-evaluation",
);
const readJson = async (path: string) =>
  JSON.parse(await readFile(path, "utf8"));
const lines = async (path: string) =>
  (await readFile(path, "utf8"))
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((x) => JSON.parse(x));
const mode = process.argv[2] ?? "validate-fixtures";

async function main() {
  if (mode === "validate-fixtures") {
    const { manifest } = await loadFrozenLibraryFixtures(base);
    const [sources, queries, briefs, annotations, relevance, reviews] =
      await Promise.all(
        [
          "sources.jsonl",
          "queries.jsonl",
          "briefs.jsonl",
          "annotation-packet.jsonl",
          "query-relevance-packet.jsonl",
          "blind-review-packet.jsonl",
        ].map((x) => lines(resolve(base, x))),
      );
    const key: { items: { blindItemId: string }[] } = await readJson(
      resolve(base, "blind-review-key.json"),
    );
    const errors: string[] = [];
    if (
      sources.length !== 80 ||
      manifest.partitions.development.length !== 20 ||
      manifest.partitions.heldout.length !== 60
    )
      errors.push("source fixture counts/partitions invalid");
    const sourceIds = new Set(sources.map((x) => x.id));
    if (
      sourceIds.size !== 80 ||
      manifest.partitions.development.some((x: string) => !sourceIds.has(x)) ||
      manifest.partitions.heldout.some((x: string) => !sourceIds.has(x)) ||
      new Set([
        ...manifest.partitions.development,
        ...manifest.partitions.heldout,
      ]).size !== 80
    )
      errors.push(
        "source ID partitions do not exactly cover the frozen corpus",
      );
    if (queries.length !== 60)
      errors.push("expected exactly 60 query fixtures");
    if (briefs.length !== 30) errors.push("expected exactly 30 briefs");
    if (
      annotations.length !== 160 ||
      annotations.some(
        (x, i) =>
          x.annotationState !== "PENDING_INDEPENDENT_ANNOTATION" ||
          x.sourceId !== sources[Math.floor(i / 2)]?.id ||
          x.annotatorId !==
            ["annotator-a-pending", "annotator-b-pending"][i % 2],
      )
    )
      errors.push(
        "independent annotation packet incomplete, reordered, or altered",
      );
    if (
      relevance.length !== 120 ||
      relevance.some(
        (x, i) =>
          x.annotationState !== "PENDING_INDEPENDENT_RELEVANCE_ANNOTATION" ||
          x.queryId !== queries[Math.floor(i / 2)]?.id ||
          x.annotatorId !==
            ["annotator-a-pending", "annotator-b-pending"][i % 2],
      )
    )
      errors.push(
        "independent query relevance packet incomplete, reordered, or altered",
      );
    if (
      reviews.length !== 360 ||
      reviews.some((x) => x.adjudicationState !== "PENDING")
    )
      errors.push("blind review packet incomplete or altered");
    if (
      key.items.length !== 180 ||
      new Set(key.items.map((x) => x.blindItemId)).size !== 180
    )
      errors.push("blind review key must map all 180 variants");
    const qcats = new Set(queries.map((x) => x.category));
    for (const c of [
      "exact",
      "paraphrase",
      "classification",
      "unanswerable",
      "injection",
    ])
      if (!qcats.has(c)) errors.push(`missing query category ${c}`);
    if (errors.length) {
      console.error(
        JSON.stringify({ status: "INVALID_FIXTURES", errors }, null, 2),
      );
      process.exitCode = 1;
    } else
      console.log(
        JSON.stringify(
          {
            status: "FIXTURES_VALID_QUALITY_NOT_EVALUATED",
            fixtureVersion: manifest.fixtureVersion,
            sourceCount: sources.length,
            queryCount: queries.length,
            briefCount: briefs.length,
            reviewRows: reviews.length,
            sourceCommit: manifest.source.commit,
            requiredHumanWork:
              "160 independent source labels, 120 independent relevance judgments, and 360 blind variant scores remain pending",
          },
          null,
          2,
        ),
      );
  } else if (mode === "score" || mode === "release-check") {
    try {
      await loadFrozenLibraryFixtures(base);
      const [fixture, labels, queryLabels, predictions, reviews, run] =
        await Promise.all(
          [
            "manifest.json",
            "labels.json",
            "query-labels.json",
            "predictions.json",
            "reviews.json",
            "run.json",
          ].map((name) => readJson(resolve(base, name))),
        );
      const data = {
        fixture,
        labels,
        queryLabels,
        predictions,
        reviews,
        run,
      } as LibraryRunData;
      const report = scorePostLibraryRun(data);
      console.log(JSON.stringify(report, null, 2));
      if (!report.passed) process.exitCode = 2;
    } catch (error) {
      const blocker = error instanceof Error ? error.message : String(error);
      console.error(
        JSON.stringify({ status: "BLOCKED", blockers: [blocker] }, null, 2),
      );
      process.exitCode = 2;
    }
  } else {
    console.error("Usage: post-library-evaluate.ts [validate-fixtures|score]");
    process.exitCode = 64;
  }
}
main().catch((error: unknown) => {
  console.error(
    JSON.stringify(
      {
        status: "BLOCKED",
        blockers: [error instanceof Error ? error.message : String(error)],
      },
      null,
      2,
    ),
  );
  process.exitCode = 2;
});
