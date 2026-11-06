import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  type BlindReviewScore,
  type LibraryRunData,
  reviewDimensions,
  reviewRubricVersion,
} from "./library-evaluation";
import {
  loadFrozenLibraryFixtures,
  sha256,
  verifyFixtureHashes,
} from "./library-fixtures";

const fixtureDirectory = resolve(
  import.meta.dirname,
  "../../../apps/web/test-harness/post-library-evaluation",
);
const frozenFixture = JSON.parse(
  readFileSync(resolve(fixtureDirectory, "manifest.json"), "utf8"),
);

import { describe, expect, it } from "vitest";
import {
  compareRetrievalModes,
  evaluateThresholds,
  exactSpanRoleF1,
  exactSpanRoleF1BySource,
  fixedTaxonomyClassification,
  macroF1,
  multiTagF1,
  releaseBlockers,
  retrievalMetrics,
  runMetadataBlockers,
  scorePostLibraryRun,
  supportCoverage,
} from "./library-evaluation";

describe("post library evaluation metrics", () => {
  it("computes macro F1 including null as the abstention class", () => {
    expect(
      macroF1(
        ["awareness", "conversion", null],
        ["awareness", "awareness", null],
      ),
    ).toBeCloseTo(5 / 9);
  });
  it("scores multilabel tags and exact role spans", () => {
    expect(multiTagF1([["a", "b"], ["b"]], [["a"], ["b"]])).toBeCloseTo(5 / 6);
    expect(
      exactSpanRoleF1(
        [{ role: "hook", start: 0, end: 4 }],
        [{ role: "hook", start: 0, end: 4 }],
      ).f1,
    ).toBe(1);
  });
  it("scores ranking and evidence safety separately", () => {
    expect(retrievalMetrics(["a", "b"], ["x", "a", "b"]).recallAtK).toBe(1);
    expect(() => retrievalMetrics(["a"], ["a", "a"])).toThrow(/duplicate/);
    const comparison = compareRetrievalModes([
      {
        id: "q1",
        category: "exact",
        relevantIds: ["a"],
        rankings: { keyword: ["a"], semantic: ["b"], hybrid: ["a"] },
      },
    ]);
    expect(comparison.byCategory.exact.keyword.recallAtK).toBe(1);
    expect(() =>
      compareRetrievalModes([
        {
          id: "q1",
          category: "exact",
          relevantIds: ["a"],
          rankings: { keyword: ["a"], semantic: ["b"] } as never,
        },
      ]),
    ).toThrow(/hybrid/);
    const score = supportCoverage([true, false], [false, false], [true, false]);
    expect(score.unsupportedClaimRate).toBe(0.5);
    expect(score.abstentionRecall).toBe(0);
  });
  it("does not score absent gold labels as a quality pass", () => {
    expect(() => macroF1([], [])).toThrow(/Non-empty/);
    expect(() => multiTagF1([[]], [[]])).toThrow(/human-labeled tag/);
  });
  it("fails release closed for pending independent annotations", () => {
    expect(
      releaseBlockers({ fixture: {}, run: {}, labels: {}, predictions: {} }),
    ).toContain(
      "180 variants require two independent blind scores and adjudication",
    );
  });
  it("matches exact spans only within their source", () => {
    const score = exactSpanRoleF1BySource(
      {
        sourceA: [{ role: "hook", start: 1, end: 2 }],
        sourceB: [{ role: "hook", start: 3, end: 4 }],
      },
      {
        sourceA: [{ role: "hook", start: 3, end: 4 }],
        sourceB: [{ role: "hook", start: 1, end: 2 }],
      },
    );
    expect(score.f1).toBe(0);
    expect(score.falsePositive).toBe(2);
    expect(score.falseNegative).toBe(2);
  });
  it("keeps absent taxonomy classes visible and reports unclassified output", () => {
    const report = fixedTaxonomyClassification(
      ["awareness", "awareness"],
      ["awareness", null],
      ["awareness", "consideration", "conversion", "unclear"],
    );
    expect(report.perClass.conversion.support).toBe(0);
    expect(report.unclassifiedCount).toBe(1);
    expect(report.knownPredictionCoverage).toBe(0.5);
  });
  it("rejects changed corpus metadata and relaxed release thresholds", () => {
    const fixture = {
      fixtureVersion: "v1",
      taxonomyVersion: "taxonomy-v1",
      promptVersion: "prompt-v1",
      source: { commit: "commit", sha256: "blob" },
      retrievalCorpus: { count: 233, sha256: "blob", ids: [] },
      releaseThresholds: { metric: { min: 0.8 } },
      taxonomy: {
        funnel: ["awareness", "consideration", "conversion", "unclear"],
        contentTypes: ["educational"],
        requires: ["metric"],
      },
      partitions: { development: [], heldout: [] },
      evaluationPlan: { heldoutQueryIds: [], allQueryIds: [] },
    };
    const run = {
      corpusCommit: "commit",
      corpusSha256: "blob",
      retrievalCorpusSha256: "blob",
      fixtureVersion: "v1",
      taxonomyVersion: "taxonomy-v1",
      promptVersion: "prompt-v1",
      modelVersion: "model",
      codeRevision: "revision",
      thresholds: { metric: { min: 0.8 } },
      thresholdsRegisteredBeforeHeldout: true,
    };
    expect(
      runMetadataBlockers(fixture, { ...run, corpusSha256: "tampered" }),
    ).toContain("run metadata does not match the pinned fixture versions");
    expect(
      evaluateThresholds(
        { metric: 1 },
        ["metric"],
        { metric: { min: 0.1 } },
        fixture.releaseThresholds,
      ).metric.pass,
    ).toBe(false);
    expect(
      evaluateThresholds(
        { metric: 1 },
        ["metric"],
        { metric: { min: 0.8 } },
        fixture.releaseThresholds,
      ).metric.pass,
    ).toBe(true);
  });
  it("does not produce a release report when adjudicated inputs are absent", () => {
    expect(() => scorePostLibraryRun({} as never)).toThrow();
  });
});

// Entirely synthetic labels and scores exercise the evaluator. They are never
// emitted as human gold, committed as run artifacts, or used as quality evidence.
function syntheticCompleteRun(): LibraryRunData {
  const fixture = structuredClone(frozenFixture) as LibraryRunData["fixture"];
  const makeSource = (sourceId: string, i: number) => ({
    sourceId,
    funnel: fixture.taxonomy.funnel[i % fixture.taxonomy.funnel.length],
    contentTypes: [...fixture.taxonomy.contentTypes],
    requires: [...fixture.taxonomy.requires],
    sections: [
      {
        role: "hook",
        start: 0,
        end: Array.from(fixture.sourceBodies![sourceId]).length,
        quote: fixture.sourceBodies![sourceId],
      },
    ],
  });
  const allIds = [
    ...fixture.partitions.development,
    ...fixture.partitions.heldout,
  ];
  const labels = allIds.map((id, i) => ({
    ...makeSource(id, i),
    adjudicated: true,
    annotatorIds: ["synthetic-a", "synthetic-b"] as [string, string],
    adjudicatorId: "synthetic-editor",
  }));
  const queryLabels = fixture.evaluationPlan.allQueryIds.map((queryId) => {
    const category = fixture.queryCategories![queryId];
    const answerable = category !== "unanswerable" && category !== "injection";
    return {
      queryId,
      category,
      answerable,
      relevantSourceIds: answerable ? [fixture.retrievalCorpus.ids[0]] : [],
      adjudicated: true,
      annotatorIds: ["synthetic-a", "synthetic-b"] as [string, string],
      adjudicatorId: "synthetic-editor",
    };
  });
  const reviews: BlindReviewScore[] = [],
    drafts: LibraryRunData["predictions"]["drafts"] = [];
  for (const [briefId, anchor] of Object.entries(fixture.briefAnchors!))
    for (const system of ["baseline", "reference"] as const)
      for (const variant of [1, 2, 3] as const) {
        drafts.push({
          briefId,
          system,
          variant,
          text: `Synthetic ${briefId} ${system} variant ${variant}`,
          sourceIds: system === "reference" ? [anchor] : [],
        });
        for (const reviewerId of ["synthetic-r1", "synthetic-r2"])
          reviews.push({
            briefId,
            system,
            variant,
            itemId: `${briefId}-${system}-${variant}`,
            reviewerId,
            adjudicatorId: "synthetic-review-editor",
            adjudicated: true,
            rubricVersion: reviewRubricVersion,
            scores: Object.fromEntries(
              reviewDimensions.map((d) => [d, system === "reference" ? 4 : 3]),
            ) as BlindReviewScore["scores"],
            unsupportedClaims: 0,
          });
      }
  return {
    fixture,
    labels: { items: labels },
    queryLabels: { items: queryLabels },
    run: {
      corpusCommit: fixture.source.commit,
      corpusSha256: fixture.source.sha256,
      retrievalCorpusSha256: fixture.retrievalCorpus.sha256,
      taxonomyVersion: fixture.taxonomyVersion,
      promptVersion: fixture.promptVersion,
      modelVersion: "synthetic-test-only",
      fixtureVersion: fixture.fixtureVersion,
      codeRevision: "synthetic-test-only",
      thresholdsRegisteredBeforeHeldout: true,
      thresholds: structuredClone(fixture.releaseThresholds),
    },
    predictions: {
      classifications: labels.filter((x) =>
        fixture.partitions.heldout.includes(x.sourceId),
      ),
      retrieval: fixture.evaluationPlan.heldoutQueryIds.map((queryId) => ({
        queryId,
        rankings: {
          keyword: [...fixture.retrievalCorpus.ids],
          semantic: [...fixture.retrievalCorpus.ids],
          hybrid: [...fixture.retrievalCorpus.ids],
        },
      })),
      responses: queryLabels
        .filter((x) =>
          fixture.evaluationPlan.heldoutQueryIds.includes(x.queryId),
        )
        .map((x) => ({
          queryId: x.queryId,
          abstained: !x.answerable,
          claimsSupported: true,
        })),
      drafts,
    },
    reviews,
  };
}

describe("complete synthetic release run (not human quality evidence)", () => {
  it("reaches PASS with every frozen gate present", () => {
    const report = scorePostLibraryRun(syntheticCompleteRun());
    expect(report.passed).toBe(true);
    expect(Object.keys(report.gates).sort()).toEqual(
      Object.keys(frozenFixture.releaseThresholds).sort(),
    );
    expect(report.metrics.support.answerableResponseRate).toBe(1);
  });
  it.each([
    [
      "query category",
      (d: LibraryRunData) => {
        d.queryLabels.items[0].category = "injection";
      },
      /category mismatch/,
    ],
    [
      "query identity",
      (d: LibraryRunData) => {
        d.queryLabels.items[0].queryId = "arbitrary";
      },
      /category mismatch/,
    ],
    [
      "string support",
      (d: LibraryRunData) => {
        d.predictions.responses[0].claimsSupported = "false" as never;
      },
      /boolean/,
    ],
    [
      "string answerability",
      (d: LibraryRunData) => {
        d.queryLabels.items[0].answerable = "false" as never;
      },
      /boolean/,
    ],
    [
      "wrong brief",
      (d: LibraryRunData) => {
        d.predictions.drafts[0].briefId = "arbitrary";
      },
      /Unknown brief/,
    ],
    [
      "duplicate brief variant",
      (d: LibraryRunData) => {
        d.predictions.drafts[1] = structuredClone(d.predictions.drafts[0]);
      },
      /unique|distinct/,
    ],
    [
      "unknown gold",
      (d: LibraryRunData) => {
        d.labels.items[0].funnel = "invented";
      },
      /unknown.*funnel/,
    ],
    [
      "span bounds",
      (d: LibraryRunData) => {
        d.labels.items[0].sections[0].end = 999999;
      },
      /span bounds/,
    ],
    [
      "span quote",
      (d: LibraryRunData) => {
        d.labels.items[0].sections[0].quote = "wrong quote";
      },
      /span bounds/,
    ],
    [
      "missing anchor",
      (d: LibraryRunData) => {
        d.predictions.drafts.find((x) => x.system === "reference")!.sourceIds =
          [];
      },
      /source anchor/,
    ],
    [
      "nonindependent editor",
      (d: LibraryRunData) => {
        d.labels.items[0].adjudicatorId = "synthetic-a";
      },
      /independent/,
    ],
    [
      "inconsistent relevance",
      (d: LibraryRunData) => {
        d.queryLabels.items[0].relevantSourceIds = [];
      },
      /answerability/,
    ],
  ])("rejects %s after otherwise-valid setup", (_name, mutate, expected) => {
    const data = syntheticCompleteRun();
    expect(scorePostLibraryRun(data).passed).toBe(true);
    (mutate as (d: LibraryRunData) => void)(data);
    expect(() => scorePostLibraryRun(data)).toThrow(expected as RegExp);
  });
  it("fails relaxed or missing declared thresholds", () => {
    const data = syntheticCompleteRun();
    (data.run.thresholds as Record<string, { min?: number }>)[
      "classification.funnelMacroF1"
    ] = { min: 0.1 };
    expect(
      scorePostLibraryRun(data).gates["classification.funnelMacroF1"].pass,
    ).toBe(false);
    delete (data.run.thresholds as Record<string, unknown>)[
      "brief.reference.factuality"
    ];
    expect(
      scorePostLibraryRun(data).gates["brief.reference.factuality"].pass,
    ).toBe(false);
  });
  it("fails human structure judgments even when citations and lengths are valid", () => {
    const data = syntheticCompleteRun();
    for (const row of data.reviews)
      if (row.system === "reference") row.scores.structureFidelity = 3;
    expect(
      scorePostLibraryRun(data).gates["brief.reference.formatPassRate"].pass,
    ).toBe(false);
  });
  it("rejects frozen fixture byte tampering", () => {
    const files = { "sources.jsonl": "original" };
    const expected = { "sources.jsonl": sha256("original") };
    expect(() => verifyFixtureHashes(files, expected)).not.toThrow();
    expect(() =>
      verifyFixtureHashes({ "sources.jsonl": "modified" }, expected),
    ).toThrow(/SHA-256 mismatch/);
    expect(() => verifyFixtureHashes({}, expected)).toThrow(/SHA-256 mismatch/);
  });
  it("loads and verifies the real pending fixture without inventing scores", async () => {
    const result = await loadFrozenLibraryFixtures(fixtureDirectory);
    expect(result.corpus).toHaveLength(233);
    expect(result.briefs).toHaveLength(30);
  });
});

describe("frozen on-disk fixture integrity", () => {
  it("rejects actual corpus bytes changed under the same IDs", async () => {
    const temp = mkdtempSync(resolve(tmpdir(), "library-fixture-test-"));
    try {
      cpSync(fixtureDirectory, temp, { recursive: true });
      expect((await loadFrozenLibraryFixtures(temp)).corpus).toHaveLength(233);
      const path = resolve(temp, "retrieval-corpus.jsonl");
      writeFileSync(
        path,
        readFileSync(path, "utf8").replace("Codex", "Altered"),
      );
      await expect(loadFrozenLibraryFixtures(temp)).rejects.toThrow(
        /SHA-256 mismatch: retrieval-corpus/,
      );
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
  it("rejects manifest edits even when a caller changes its claimed hashes", async () => {
    const temp = mkdtempSync(resolve(tmpdir(), "library-manifest-test-"));
    try {
      const changed = structuredClone(frozenFixture);
      changed.fixtureFiles["sources.jsonl"] = sha256("tampered");
      writeFileSync(resolve(temp, "manifest.json"), JSON.stringify(changed));
      await expect(loadFrozenLibraryFixtures(temp)).rejects.toThrow(
        /manifest SHA-256 mismatch/,
      );
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
  });
});
