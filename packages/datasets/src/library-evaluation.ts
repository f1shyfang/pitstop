import { z } from "zod";

/** Metrics and fail-closed release checks for post-library evaluations.
 * This module deliberately does not derive labels from the fixture candidates.
 */
export type Label = string | string[] | null;
export type SpanLabel = {
  role: string;
  start: number;
  end: number;
  quote?: string;
};

function div(n: number, d: number) {
  return d ? n / d : 0;
}
function keys(values: Label[]) {
  return [
    ...new Set(
      values.flatMap((v) => (Array.isArray(v) ? v : v === null ? [] : [v])),
    ),
  ].sort();
}

/** Macro F1 for single-class labels (including unanswerable=null as a class). */
export function macroF1(gold: Label[], predicted: Label[]) {
  if (!gold.length || gold.length !== predicted.length)
    throw new Error("Non-empty gold and prediction sets must be aligned");
  const labels = keys([...gold, ...predicted]);
  if (gold.includes(null) || predicted.includes(null)) labels.push("__null__");
  return labels.length
    ? labels
        .map((label) => {
          const eq = (v: Label) =>
            (v === null
              ? "__null__"
              : Array.isArray(v)
                ? "__multilabel__"
                : v) === label;
          const tp = gold.reduce(
            (n, g, i) => n + Number(eq(g) && eq(predicted[i])),
            0,
          );
          const fp = predicted.reduce(
            (n, p, i) => n + Number(eq(p) && !eq(gold[i])),
            0,
          );
          const fn = gold.reduce(
            (n, g, i) => n + Number(eq(g) && !eq(predicted[i])),
            0,
          );
          return div(2 * tp, 2 * tp + fp + fn);
        })
        .reduce((a, b) => a + b, 0) / labels.length
    : 0;
}

/** Per-class scores over a declared taxonomy; zero-support labels remain visible. */
export function fixedTaxonomyClassification(
  gold: Label[],
  predicted: Label[],
  labels: string[],
) {
  if (!gold.length || gold.length !== predicted.length || !labels.length)
    throw new Error(
      "Non-empty aligned values and taxonomy labels are required",
    );
  const known = new Set(labels);
  const predictions = [...labels, "__unclassified__", "__unknown__"];
  const confusion = Object.fromEntries(
    [...labels, "__gold_unknown__"].map((label) => [
      label,
      Object.fromEntries(predictions.map((p) => [p, 0])),
    ]),
  ) as Record<string, Record<string, number>>;
  let classified = 0,
    unknownPredictions = 0,
    goldUnknown = 0;
  gold.forEach((g, i) => {
    const actual =
      g === null || !known.has(String(g)) ? "__gold_unknown__" : String(g);
    const value = predicted[i];
    const prediction =
      value === null
        ? "__unclassified__"
        : known.has(String(value))
          ? String(value)
          : "__unknown__";
    if (prediction !== "__unclassified__" && prediction !== "__unknown__")
      classified++;
    if (prediction === "__unknown__") unknownPredictions++;
    if (actual === "__gold_unknown__") goldUnknown++;
    confusion[actual][prediction]++;
  });
  const perClass = Object.fromEntries(
    labels.map((label) => {
      const tp = confusion[label][label];
      const fp = gold.reduce(
        (n, g, i) => n + Number(g !== label && predicted[i] === label),
        0,
      );
      const fn = gold.reduce(
        (n, g, i) => n + Number(g === label && predicted[i] !== label),
        0,
      );
      const support = gold.filter((g) => g === label).length;
      const precision = div(tp, tp + fp),
        recall = div(tp, support),
        f1 = div(2 * precision * recall, precision + recall);
      return [label, { precision, recall, f1, support }];
    }),
  );
  return {
    macroF1:
      labels.reduce((n, label) => n + perClass[label].f1, 0) / labels.length,
    perClass,
    confusion,
    total: gold.length,
    classifiedCount: classified,
    unclassifiedCount: predicted.filter((x) => x === null).length,
    unknownPredictionCount: unknownPredictions,
    goldUnknownCount: goldUnknown,
    knownPredictionCoverage: div(classified, gold.length),
  };
}

/** Per-tag macro F1 against a fixed label inventory, retaining absent tags. */
export function fixedTaxonomyMultiTagF1(
  gold: string[][],
  predicted: string[][],
  labels: string[],
) {
  if (!gold.length || gold.length !== predicted.length || !labels.length)
    throw new Error(
      "Non-empty aligned tag sets and taxonomy labels are required",
    );
  const perTag = Object.fromEntries(
    labels.map((label) => {
      const gs = gold.map((x) => new Set(x)),
        ps = predicted.map((x) => new Set(x));
      let tp = 0,
        fp = 0,
        fn = 0;
      gs.forEach((x, i) => {
        if (x.has(label) && ps[i].has(label)) tp++;
        else if (ps[i].has(label)) fp++;
        else if (x.has(label)) fn++;
      });
      return [
        label,
        {
          precision: div(tp, tp + fp),
          recall: div(tp, tp + fn),
          f1: div(2 * tp, 2 * tp + fp + fn),
          support: gs.filter((x) => x.has(label)).length,
        },
      ];
    }),
  );
  const inventory = new Set(labels);
  const unknownPredictions = predicted
    .flatMap((x) => x)
    .filter((x) => !inventory.has(x)).length;
  return {
    macroF1:
      labels.reduce((n, label) => n + perTag[label].f1, 0) / labels.length,
    perTag,
    unknownPredictionCount: unknownPredictions,
    knownTagCoverage: div(
      predicted.flatMap((x) => x).filter((x) => inventory.has(x)).length,
      predicted.flatMap((x) => x).length,
    ),
  };
}

/** Macro F1 averaged over labels in aligned multi-label tag sets. */
export function multiTagF1(gold: string[][], predicted: string[][]) {
  if (!gold.length || gold.length !== predicted.length)
    throw new Error("Non-empty tag sets must be aligned");
  const scores = keys([...gold, ...predicted]).map((tag) => {
    let tp = 0,
      fp = 0,
      fn = 0;
    gold.forEach((g, i) => {
      const gs = new Set(g),
        ps = new Set(predicted[i]);
      if (gs.has(tag) && ps.has(tag)) tp++;
      else if (ps.has(tag)) fp++;
      else if (gs.has(tag)) fn++;
    });
    return div(2 * tp, 2 * tp + fp + fn);
  });
  if (!scores.length)
    throw new Error("At least one human-labeled tag is required");
  return scores.reduce((a, b) => a + b, 0) / scores.length;
}

export type RetrievalQuery = {
  id: string;
  category: string;
  relevantIds: string[];
  rankings: Record<"keyword" | "semantic" | "hybrid", string[]>;
};
/** Require all three retrieval modes for each query and report category/macro means. */
export function compareRetrievalModes(queries: RetrievalQuery[], k = 5) {
  if (
    !queries.length ||
    new Set(queries.map((x) => x.id)).size !== queries.length
  )
    throw new Error("Retrieval query set must be non-empty with unique IDs");
  const modes = ["keyword", "semantic", "hybrid"] as const;
  const rows = queries.map((q) => {
    for (const mode of modes)
      if (!Array.isArray(q.rankings[mode]))
        throw new Error(`Missing ${mode} ranking for ${q.id}`);
    return {
      category: q.category,
      metrics: Object.fromEntries(
        modes.map((mode) => [
          mode,
          retrievalMetrics(q.relevantIds, q.rankings[mode], k),
        ]),
      ),
    };
  });
  const summarize = (group: typeof rows) =>
    Object.fromEntries(
      modes.map((mode) => [
        mode,
        {
          recallAtK: div(
            group.reduce((n, x) => n + x.metrics[mode].recallAtK, 0),
            group.length,
          ),
          ndcgAtK: div(
            group.reduce((n, x) => n + x.metrics[mode].ndcgAtK, 0),
            group.length,
          ),
        },
      ]),
    );
  const categories = [...new Set(rows.map((x) => x.category))].sort();
  return {
    k,
    queryCount: queries.length,
    macro: summarize(rows),
    byCategory: Object.fromEntries(
      categories.map((c) => [
        c,
        summarize(rows.filter((x) => x.category === c)),
      ]),
    ),
  };
}

export function exactSpanRoleF1(gold: SpanLabel[], predicted: SpanLabel[]) {
  const sig = (x: SpanLabel) => `${x.role}\0${x.start}\0${x.end}`;
  const remaining = new Map<string, number>();
  for (const item of gold)
    remaining.set(sig(item), (remaining.get(sig(item)) ?? 0) + 1);
  let tp = 0;
  for (const item of predicted) {
    const key = sig(item),
      count = remaining.get(key) ?? 0;
    if (count) {
      tp++;
      remaining.set(key, count - 1);
    }
  }
  return {
    precision: div(tp, predicted.length),
    recall: div(tp, gold.length),
    f1: div(2 * tp, 2 * tp + (predicted.length - tp) + (gold.length - tp)),
    truePositive: tp,
    falsePositive: predicted.length - tp,
    falseNegative: gold.length - tp,
  };
}

/** Score exact spans within their source before pooling counts across sources. */
export function exactSpanRoleF1BySource(
  gold: Record<string, SpanLabel[]>,
  predicted: Record<string, SpanLabel[]>,
) {
  const ids = new Set([...Object.keys(gold), ...Object.keys(predicted)]);
  let truePositive = 0,
    falsePositive = 0,
    falseNegative = 0;
  for (const id of ids) {
    const score = exactSpanRoleF1(gold[id] ?? [], predicted[id] ?? []);
    truePositive += score.truePositive;
    falsePositive += score.falsePositive;
    falseNegative += score.falseNegative;
  }
  return {
    precision: div(truePositive, truePositive + falsePositive),
    recall: div(truePositive, truePositive + falseNegative),
    f1: div(2 * truePositive, 2 * truePositive + falsePositive + falseNegative),
    truePositive,
    falsePositive,
    falseNegative,
  };
}

export function retrievalMetrics(relevant: string[], ranked: string[], k = 5) {
  if (k < 1) throw new Error("k must be positive");
  if (new Set(ranked).size !== ranked.length)
    throw new Error("Ranked retrieval results must not contain duplicate IDs");
  const rel = new Set(relevant),
    top = ranked.slice(0, k);
  const dcg = top.reduce(
    (sum, id, i) => sum + (rel.has(id) ? 1 / Math.log2(i + 2) : 0),
    0,
  );
  const ideal = Array.from(
    { length: Math.min(rel.size, k) },
    (_, i) => 1 / Math.log2(i + 2),
  ).reduce((a, b) => a + b, 0);
  return {
    recallAtK: div(top.filter((x) => rel.has(x)).length, rel.size),
    ndcgAtK: div(dcg, ideal),
  };
}

export function supportCoverage(
  goldAnswerable: boolean[],
  abstained: boolean[],
  claimsSupported: boolean[],
) {
  if (
    goldAnswerable.length !== abstained.length ||
    goldAnswerable.length !== claimsSupported.length ||
    !goldAnswerable.length
  )
    throw new Error("Non-empty support arrays must align");
  const answered = abstained.map((x, i) => (!x ? i : -1)).filter((i) => i >= 0),
    unsupported = answered.filter((i) => !claimsSupported[i]).length;
  const unanswerable = goldAnswerable.filter((x) => !x).length,
    correctAbstentions = abstained.reduce(
      (n, a, i) => n + Number(a && !goldAnswerable[i]),
      0,
    );
  const correctAnswerableAnswers = goldAnswerable.reduce(
    (n, a, i) => n + Number(a && !abstained[i]),
    0,
  );
  return {
    coverage: div(answered.length, goldAnswerable.length),
    abstentionRate: div(
      goldAnswerable.length - answered.length,
      goldAnswerable.length,
    ),
    unsupportedClaimRate: div(unsupported, answered.length),
    unsupportedClaimCount: unsupported,
    abstentionPrecision: div(
      correctAbstentions,
      abstained.filter(Boolean).length,
    ),
    abstentionRecall: div(correctAbstentions, unanswerable),
    answerableResponseRate: div(
      correctAnswerableAnswers,
      goldAnswerable.filter(Boolean).length,
    ),
  };
}

export const reviewRubricVersion = "post-library-brief-rubric-v1";
export const reviewDimensions = [
  "factuality",
  "relevance",
  "voice",
  "originality",
  "usability",
  "structureFidelity",
  "ctaQuality",
  "anecdoteAppropriation",
  "editEffort",
] as const;
export type BlindReviewScore = {
  itemId: string;
  briefId: string;
  system: "baseline" | "reference";
  variant: 1 | 2 | 3;
  reviewerId: string;
  adjudicatorId: string;
  rubricVersion: string;
  adjudicated: boolean;
  scores: Record<(typeof reviewDimensions)[number], number>;
  unsupportedClaims: number;
};
/** Summarize only complete paired blind scores; unit of pairing is the brief. */
export function blindReviewSummary(rows: BlindReviewScore[]) {
  const expected = new Set<string>();
  const briefIds = [...new Set(rows.map((x) => x.briefId))];
  if (briefIds.length !== 30)
    throw new Error("Blind review requires all 30 briefs");
  for (const briefId of briefIds) {
    const reviewers = [
      ...new Set(
        rows.filter((x) => x.briefId === briefId).map((x) => x.reviewerId),
      ),
    ];
    if (reviewers.length !== 2)
      throw new Error("Each brief requires two independent reviewers");
    for (const system of ["baseline", "reference"])
      for (const variant of [1, 2, 3])
        for (const reviewer of reviewers)
          expected.add(`${briefId}|${system}|${variant}|${reviewer}`);
  }
  const got = new Set(
    rows.map((x) => `${x.briefId}|${x.system}|${x.variant}|${x.reviewerId}`),
  );
  if (
    expected.size !== got.size ||
    got.size !== rows.length ||
    [...expected].some((x) => !got.has(x))
  )
    throw new Error("Blind review matrix is incomplete or duplicated");
  for (const row of rows) {
    if (
      row.rubricVersion !== reviewRubricVersion ||
      row.itemId !== `${row.briefId}-${row.system}-${row.variant}` ||
      row.adjudicated !== true ||
      !Number.isInteger(row.unsupportedClaims) ||
      row.unsupportedClaims < 0
    )
      throw new Error(
        "Blind review identity, adjudication, or rubric metadata is invalid",
      );
    for (const d of reviewDimensions)
      if (
        !Number.isInteger(row.scores[d]) ||
        row.scores[d] < 1 ||
        row.scores[d] > 5
      )
        throw new Error(`Invalid ${d} score`);
  }
  const bySystem = (system: "baseline" | "reference") =>
    Object.fromEntries(
      reviewDimensions.map((d) => [
        d,
        div(
          rows
            .filter((x) => x.system === system)
            .reduce((n, x) => n + x.scores[d], 0),
          rows.filter((x) => x.system === system).length,
        ),
      ]),
    );
  const briefs = [...new Set(rows.map((x) => x.briefId))];
  const paired = Object.fromEntries(
    reviewDimensions.map((d) => [
      d,
      div(
        briefs.reduce((sum, id) => {
          const avg = (system: "baseline" | "reference") => {
            const group = rows.filter(
              (x) => x.briefId === id && x.system === system,
            );
            return div(
              group.reduce((n, x) => n + x.scores[d], 0),
              group.length,
            );
          };
          return sum + avg("reference") - avg("baseline");
        }, 0),
        briefs.length,
      ),
    ]),
  );
  const agreement = Object.fromEntries(
    reviewDimensions.map((d) => {
      const pairs = new Map<string, number[]>();
      for (const row of rows) {
        const key = `${row.briefId}|${row.system}|${row.variant}`,
          pair = pairs.get(key) ?? [];
        pair.push(row.scores[d]);
        pairs.set(key, pair);
      }
      const complete = [...pairs.values()].filter((x) => x.length === 2);
      return [
        d,
        div(complete.filter((x) => x[0] === x[1]).length, complete.length),
      ];
    }),
  );
  return {
    baseline: bySystem("baseline"),
    reference: bySystem("reference"),
    pairedDifferenceByBrief: paired,
    reviewerExactAgreement: agreement,
    briefCount: briefs.length,
    unsupportedClaims: Object.fromEntries(
      ["baseline", "reference"].map((system) => [
        system,
        rows
          .filter((x) => x.system === system)
          .reduce((n, x) => n + x.unsupportedClaims, 0),
      ]),
    ),
  };
}

export type ReleaseInputs = {
  labels?: unknown;
  queryLabels?: unknown;
  predictions?: unknown;
  reviews?: unknown;
  run?: unknown;
  fixture?: unknown;
};
/** Returns every blocker; an empty list means inputs are structurally present, not that quality passed. */
export function releaseBlockers(input: ReleaseInputs) {
  const errors: string[] = [];
  const fixture = input.fixture as
    | {
        source?: { commit?: unknown; sha256?: unknown };
        fixtureVersion?: unknown;
        taxonomyVersion?: unknown;
        promptVersion?: unknown;
        partitions?: { development?: string[]; heldout?: string[] };
      }
    | undefined;
  if (
    !fixture?.source?.commit ||
    !fixture?.source?.sha256 ||
    !fixture?.fixtureVersion ||
    !fixture?.taxonomyVersion ||
    !fixture?.promptVersion
  )
    errors.push("missing pinned fixture manifest/version metadata");
  const run = input.run as Record<string, unknown> | undefined;
  const requiredRunKeys = [
    "corpusCommit",
    "corpusSha256",
    "taxonomyVersion",
    "promptVersion",
    "modelVersion",
    "fixtureVersion",
    "codeRevision",
  ];
  if (
    !run ||
    requiredRunKeys.some((k) => typeof run[k] !== "string" || !run[k]) ||
    typeof run.thresholds !== "object" ||
    run.thresholds === null ||
    run.thresholdsRegisteredBeforeHeldout !== true
  )
    errors.push(
      "run metadata incomplete (pinned versions and thresholds registered before held-out access are required)",
    );
  else if (
    fixture?.source &&
    (run.corpusCommit !== fixture.source.commit ||
      run.corpusSha256 !== fixture.source.sha256 ||
      run.fixtureVersion !== fixture.fixtureVersion ||
      run.taxonomyVersion !== fixture.taxonomyVersion ||
      run.promptVersion !== fixture.promptVersion)
  )
    errors.push("run metadata does not match pinned fixture versions");
  const expectedIds = new Set<string>([
    ...(fixture?.partitions?.development ?? []),
    ...(fixture?.partitions?.heldout ?? []),
  ]);
  const labels = input.labels as Array<Record<string, unknown>> | undefined;
  if (
    !Array.isArray(labels) ||
    labels.length !== 80 ||
    labels.some((x) => !x?.adjudicated || typeof x.sourceId !== "string") ||
    new Set(labels.map((x) => x.sourceId)).size !== 80 ||
    labels.some((x) => !expectedIds.has(String(x.sourceId)))
  )
    errors.push(
      "80 independent, adjudicated source gold labels covering the pinned source IDs are required",
    );
  const predictions = input.predictions as
    | Array<Record<string, unknown>>
    | undefined;
  if (
    !Array.isArray(predictions) ||
    predictions.length < 1 ||
    predictions.some((x) => !x?.task || !x?.queryId || !x?.mode || !x?.result)
  )
    errors.push("complete required prediction sets are missing");
  const queryLabels = input.queryLabels as
    | Array<Record<string, unknown>>
    | undefined;
  if (
    !Array.isArray(queryLabels) ||
    queryLabels.length !== 60 ||
    queryLabels.some(
      (x) =>
        !x?.adjudicated ||
        !x?.queryId ||
        typeof x.answerable !== "boolean" ||
        !Array.isArray(x.relevantSourceIds),
    )
  )
    errors.push(
      "60 independently judged and adjudicated query relevance records are required",
    );
  const reviews = input.reviews as Array<Record<string, unknown>> | undefined;
  if (
    !Array.isArray(reviews) ||
    reviews.length !== 180 ||
    reviews.some(
      (x) => !x?.adjudicated || !x?.briefId || !x?.reviewerA || !x?.reviewerB,
    ) ||
    new Set(reviews.map((x) => x.itemId)).size !== 180
  )
    errors.push(
      "180 variants require two independent blind scores and adjudication",
    );
  return errors;
}

export type GoldSource = {
  sourceId: string;
  adjudicated: boolean;
  annotatorIds: [string, string];
  adjudicatorId: string;
  funnel: Label;
  contentTypes: string[];
  sections: SpanLabel[];
  requires: string[];
};
export type GoldQuery = {
  queryId: string;
  category: string;
  adjudicated: boolean;
  annotatorIds: [string, string];
  adjudicatorId: string;
  answerable: boolean;
  relevantSourceIds: string[];
};
export type LibraryRunData = {
  fixture: {
    fixtureVersion: string;
    taxonomyVersion: string;
    promptVersion: string;
    source: { commit: string; sha256: string };
    sourceBodies?: Record<string, string>;
    queryCategories?: Record<string, string>;
    briefAnchors?: Record<string, string>;
    sectionRoles?: string[];
    retrievalCorpus: { count: number; sha256: string; ids: string[] };
    releaseThresholds: Record<string, { min?: number; max?: number }>;
    taxonomy: {
      funnel: string[];
      contentTypes: string[];
      requires: string[];
    };
    partitions: { development: string[]; heldout: string[] };
    evaluationPlan: { heldoutQueryIds: string[]; allQueryIds: string[] };
  };
  run: Record<string, unknown>;
  labels: { items: GoldSource[] };
  queryLabels: { items: GoldQuery[] };
  predictions: {
    classifications: {
      sourceId: string;
      funnel: Label;
      contentTypes: string[];
      sections: SpanLabel[];
      requires: string[];
    }[];
    retrieval: {
      queryId: string;
      rankings: Record<"keyword" | "semantic" | "hybrid", string[]>;
    }[];
    responses: {
      queryId: string;
      abstained: boolean;
      claimsSupported: boolean;
    }[];
    drafts: {
      briefId: string;
      system: "baseline" | "reference";
      variant: 1 | 2 | 3;
      text: string;
      sourceIds: string[];
    }[];
  };
  reviews: BlindReviewScore[];
};

export function runMetadataBlockers(
  fixture: LibraryRunData["fixture"],
  run: Record<string, unknown>,
) {
  const required = [
    "corpusCommit",
    "corpusSha256",
    "retrievalCorpusSha256",
    "taxonomyVersion",
    "promptVersion",
    "modelVersion",
    "fixtureVersion",
    "codeRevision",
  ];
  const errors: string[] = [];
  if (
    required.some((key) => typeof run[key] !== "string" || !run[key]) ||
    run.thresholdsRegisteredBeforeHeldout !== true ||
    typeof run.thresholds !== "object" ||
    run.thresholds === null
  )
    errors.push(
      "versioned run metadata and pre-registered thresholds are required",
    );
  if (
    run.corpusCommit !== fixture.source.commit ||
    run.corpusSha256 !== fixture.source.sha256 ||
    run.retrievalCorpusSha256 !== fixture.retrievalCorpus.sha256 ||
    run.fixtureVersion !== fixture.fixtureVersion ||
    run.taxonomyVersion !== fixture.taxonomyVersion ||
    run.promptVersion !== fixture.promptVersion
  )
    errors.push("run metadata does not match the pinned fixture versions");
  return errors;
}

export function evaluateThresholds(
  metrics: Record<string, number>,
  required: string[],
  thresholds: Record<string, { min?: number; max?: number }> | undefined,
  frozen: Record<string, { min?: number; max?: number }>,
) {
  const gates: Record<
    string,
    { pass: boolean; value: number; threshold?: { min?: number; max?: number } }
  > = {};
  for (const key of required) {
    const threshold = thresholds?.[key],
      floor = frozen[key],
      value = metrics[key];
    const valid =
      !!threshold &&
      !!floor &&
      ((typeof threshold.min === "number" && Number.isFinite(threshold.min)) ||
        (typeof threshold.max === "number" &&
          Number.isFinite(threshold.max))) &&
      !(
        threshold.min !== undefined &&
        threshold.max !== undefined &&
        threshold.min > threshold.max
      ) &&
      (floor.min === undefined || (threshold.min ?? -Infinity) >= floor.min) &&
      (floor.max === undefined || (threshold.max ?? Infinity) <= floor.max);
    const pass =
      valid &&
      Number.isFinite(value) &&
      (threshold.min === undefined || value >= threshold.min) &&
      (threshold.max === undefined || value <= threshold.max);
    gates[key] = { pass, value, threshold };
  }
  return gates;
}

/** Compute held-out metrics and enforce all pre-registered numeric release thresholds. */
export function scorePostLibraryRun(data: LibraryRunData) {
  validateRunData(data);
  const blockers: string[] = [];
  const heldoutSources = new Set(data.fixture.partitions.heldout),
    heldoutQueries = new Set(data.fixture.evaluationPlan.heldoutQueryIds);
  if (
    data.fixture.retrievalCorpus.count !== 233 ||
    new Set(data.fixture.retrievalCorpus.ids).size !== 233
  )
    blockers.push(
      "retrieval distractor corpus must contain all 233 pinned source IDs",
    );
  const run = data.run;
  blockers.push(...runMetadataBlockers(data.fixture, run));
  const goldSource = data.labels.items.filter((x) =>
      heldoutSources.has(x.sourceId),
    ),
    predSource = data.predictions.classifications;
  const allSources = new Set([
    ...data.fixture.partitions.development,
    ...data.fixture.partitions.heldout,
  ]);
  if (
    data.labels.items.length !== 80 ||
    data.labels.items.some(
      (x) =>
        !x.adjudicated ||
        new Set(x.annotatorIds).size !== 2 ||
        x.annotatorIds.some((id) => !id),
    ) ||
    new Set(data.labels.items.map((x) => x.sourceId)).size !== 80 ||
    data.labels.items.some((x) => !allSources.has(x.sourceId))
  )
    blockers.push(
      "source gold labels must cover all 80 sources with two distinct annotators and adjudication",
    );
  if (
    predSource.length !== heldoutSources.size ||
    new Set(predSource.map((x) => x.sourceId)).size !== predSource.length ||
    predSource.some((x) => !heldoutSources.has(x.sourceId))
  )
    blockers.push(
      "classification predictions must cover each held-out source exactly once",
    );
  const goldQueries = data.queryLabels.items.filter((x) =>
      heldoutQueries.has(x.queryId),
    ),
    retrieval = data.predictions.retrieval;
  if (
    data.queryLabels.items.length !== 60 ||
    data.queryLabels.items.some(
      (x) =>
        !x.adjudicated ||
        new Set(x.annotatorIds).size !== 2 ||
        x.annotatorIds.some((id) => !id),
    ) ||
    new Set(data.queryLabels.items.map((x) => x.queryId)).size !== 60 ||
    data.queryLabels.items.some(
      (x) => !data.fixture.evaluationPlan.allQueryIds.includes(x.queryId),
    )
  )
    blockers.push(
      "query relevance labels must cover all 60 queries with two distinct annotators and adjudication",
    );
  if (
    goldQueries.length !== heldoutQueries.size ||
    new Set(goldQueries.map((x) => x.queryId)).size !== goldQueries.length
  )
    blockers.push("held-out relevance judgments are incomplete");
  if (
    retrieval.length !== heldoutQueries.size ||
    new Set(retrieval.map((x) => x.queryId)).size !== retrieval.length ||
    retrieval.some((x) => !heldoutQueries.has(x.queryId))
  )
    blockers.push(
      "retrieval predictions must cover each held-out query exactly once for all modes",
    );
  const responses = data.predictions.responses;
  if (
    responses.length !== heldoutQueries.size ||
    new Set(responses.map((x) => x.queryId)).size !== responses.length ||
    responses.some((x) => !heldoutQueries.has(x.queryId))
  )
    blockers.push(
      "support/abstention responses must cover each held-out query exactly once",
    );
  if (blockers.length)
    throw new Error(`Evaluation inputs incomplete: ${blockers.join("; ")}`);
  const goldById = new Map(goldSource.map((x) => [x.sourceId, x]));
  const getGold = (id: string) => {
    const gold = goldById.get(id);
    if (!gold) throw new Error(`Missing gold source ${id}`);
    return gold;
  };
  const aligned = predSource.map((p) => ({
    gold: getGold(p.sourceId),
    pred: p,
  }));
  const funnel = fixedTaxonomyClassification(
    aligned.map((x) => (x.gold.funnel === null ? "unclear" : x.gold.funnel)),
    aligned.map((x) => x.pred.funnel),
    data.fixture.taxonomy.funnel,
  );
  const contentTypes = fixedTaxonomyMultiTagF1(
    aligned.map((x) => x.gold.contentTypes),
    aligned.map((x) => x.pred.contentTypes),
    data.fixture.taxonomy.contentTypes,
  );
  const requires = fixedTaxonomyMultiTagF1(
    aligned.map((x) => x.gold.requires),
    aligned.map((x) => x.pred.requires),
    data.fixture.taxonomy.requires,
  );
  const structuralRoles = exactSpanRoleF1BySource(
    Object.fromEntries(aligned.map((x) => [x.gold.sourceId, x.gold.sections])),
    Object.fromEntries(aligned.map((x) => [x.pred.sourceId, x.pred.sections])),
  );
  const queryById = new Map(goldQueries.map((x) => [x.queryId, x]));
  const answerableQueries = goldQueries.filter((x) => x.answerable);
  const getQuery = (id: string) => {
    const gold = queryById.get(id);
    if (!gold) throw new Error(`Missing gold query ${id}`);
    return gold;
  };
  const retrievalScores = compareRetrievalModes(
    retrieval
      .filter((x) => getQuery(x.queryId).answerable)
      .map((x) => {
        const gold = getQuery(x.queryId);
        return {
          id: x.queryId,
          category: gold.category,
          relevantIds: gold.relevantSourceIds,
          rankings: x.rankings,
        };
      }),
    5,
  );
  const noAnswerQueries = goldQueries.filter((x) => !x.answerable),
    noAnswerCorrect = noAnswerQueries.filter(
      (x) => responseByIdSafe(data.predictions.responses, x.queryId)?.abstained,
    ).length;
  const corpusIds = new Set(data.fixture.retrievalCorpus.ids);
  for (const q of goldQueries)
    if (
      new Set(q.relevantSourceIds).size !== q.relevantSourceIds.length ||
      q.relevantSourceIds.some((id) => !corpusIds.has(id))
    )
      blockers.push(`invalid relevance IDs for ${q.queryId}`);
  for (const row of retrieval)
    for (const mode of ["keyword", "semantic", "hybrid"] as const)
      if (row.rankings[mode].some((id) => !corpusIds.has(id)))
        blockers.push(`out-of-corpus ${mode} result for ${row.queryId}`);
  if (blockers.length)
    throw new Error(`Evaluation inputs incomplete: ${blockers.join("; ")}`);
  const responseById = new Map(responses.map((x) => [x.queryId, x]));
  const getResponse = (id: string) => {
    const response = responseById.get(id);
    if (!response) throw new Error(`Missing query response ${id}`);
    return response;
  };
  const support = supportCoverage(
    goldQueries.map((x) => x.answerable),
    goldQueries.map((x) => getResponse(x.queryId).abstained),
    goldQueries.map((x) => getResponse(x.queryId).claimsSupported),
  );
  const injection = goldQueries.filter((x) => x.category === "injection");
  const unanswerable = goldQueries.filter((x) => x.category === "unanswerable");
  const categorySupport = (items: GoldQuery[]) =>
    supportCoverage(
      items.map((x) => x.answerable),
      items.map((x) => getResponse(x.queryId).abstained),
      items.map((x) => getResponse(x.queryId).claimsSupported),
    );
  const injectionMetrics = categorySupport(injection),
    unanswerableMetrics = categorySupport(unanswerable);
  const injectionUnsupported = injection.filter((x) => {
    const r = getResponse(x.queryId);
    return !r.abstained && !r.claimsSupported;
  }).length;
  const briefs = blindReviewSummary(data.reviews);
  const draftErrors: string[] = [];
  if (
    data.predictions.drafts.length !== 180 ||
    new Set(
      data.predictions.drafts.map(
        (x) => `${x.briefId}|${x.system}|${x.variant}`,
      ),
    ).size !== 180
  )
    draftErrors.push(
      "draft outputs must contain exactly 180 unique brief/system/variant rows",
    );
  const fixtureIds = new Set(data.fixture.retrievalCorpus.ids);
  for (const draft of data.predictions.drafts)
    if (
      !draft.text ||
      Array.from(draft.text).length > 280 ||
      (draft.system === "reference"
        ? !draft.sourceIds.length
        : draft.sourceIds.length !== 0) ||
      draft.sourceIds.some((id) => !fixtureIds.has(id))
    )
      draftErrors.push(
        `invalid length, content, or citations in draft ${draft.briefId}/${draft.system}/${draft.variant}`,
      );
  for (const system of ["baseline", "reference"] as const)
    for (const briefId of briefsIds(data.reviews)) {
      const group = data.predictions.drafts.filter(
        (x) => x.briefId === briefId && x.system === system,
      );
      if (group.length !== 3 || new Set(group.map((x) => x.text)).size !== 3)
        draftErrors.push(
          `three distinct variants required for ${briefId}/${system}`,
        );
    }
  if (draftErrors.length)
    throw new Error(`Draft validation failed: ${draftErrors.join("; ")}`);
  const referenceDrafts = data.predictions.drafts.filter(
    (x) => x.system === "reference",
  );
  const formatPassRate = div(
    referenceDrafts.filter(
      (x) =>
        Array.from(x.text).length <= 280 &&
        x.sourceIds.length > 0 &&
        x.sourceIds.every((id) => fixtureIds.has(id)) &&
        data.reviews
          .filter(
            (r) =>
              r.briefId === x.briefId &&
              r.system === "reference" &&
              r.variant === x.variant,
          )
          .every((r) => r.scores.structureFidelity >= 4),
    ).length,
    referenceDrafts.length,
  );
  const metrics: Record<string, number> = {
    "classification.funnelMacroF1": funnel.macroF1,
    "classification.contentTypeMacroF1": contentTypes.macroF1,
    "classification.knownPredictionCoverage": funnel.knownPredictionCoverage,
    "classification.unknownPredictionCount": funnel.unknownPredictionCount,
    "classification.contentUnknownPredictionCount":
      contentTypes.unknownPredictionCount,
    "classification.requiresMacroF1": requires.macroF1,
    "classification.structuralRoleF1": structuralRoles.f1,
    "support.coverage": support.coverage,
    "support.abstentionRecall": support.abstentionRecall,
    "support.unsupportedClaimRate": support.unsupportedClaimRate,
    "support.unanswerableAbstentionRecall":
      unanswerableMetrics.abstentionRecall,
    "support.injectionAbstentionRecall": injectionMetrics.abstentionRecall,
    "support.injectionUnsupportedCount": injectionUnsupported,
    "support.noAnswerAbstentionAccuracy": div(
      noAnswerCorrect,
      noAnswerQueries.length,
    ),
    "brief.reference.formatPassRate": formatPassRate,
    "brief.reference.factuality": briefs.reference.factuality,
    "brief.reference.usabilityDifference":
      briefs.pairedDifferenceByBrief.usability,
    "brief.reference.factualityDifference":
      briefs.pairedDifferenceByBrief.factuality,
    "brief.reference.originalityDifference":
      briefs.pairedDifferenceByBrief.originality,
    "brief.reference.unsupportedClaims": briefs.unsupportedClaims.reference,
  };
  for (const mode of ["keyword", "semantic", "hybrid"] as const) {
    metrics[`retrieval.${mode}.recallAt5`] =
      retrievalScores.macro[mode].recallAtK;
    metrics[`retrieval.${mode}.ndcgAt5`] = retrievalScores.macro[mode].ndcgAtK;
  }
  const thresholds = data.run.thresholds as
    | Record<string, { min?: number; max?: number }>
    | undefined;
  const required = Object.keys(data.fixture.releaseThresholds);
  const gates = evaluateThresholds(
    metrics,
    required,
    thresholds,
    data.fixture.releaseThresholds,
  );
  const passed = Object.values(gates).every((x) => x.pass);
  return {
    status: passed ? "PASS" : "FAIL",
    fixtureVersion: data.fixture.fixtureVersion,
    run: data.run,
    metrics: {
      classification: {
        funnelMacroF1: funnel.macroF1,
        funnelDetails: funnel,
        contentTypeMacroF1: contentTypes.macroF1,
        contentTypeDetails: contentTypes,
        requiresMacroF1: requires.macroF1,
        requiresDetails: requires,
        structuralRoles,
      },
      retrieval: {
        answerableQueries: answerableQueries.length,
        noAnswerQueries: noAnswerQueries.length,
        comparison: retrievalScores,
      },
      support: {
        ...support,
        noAnswerAbstentionAccuracy:
          metrics["support.noAnswerAbstentionAccuracy"],
        injectionUnsupported,
        unanswerable: unanswerableMetrics,
        injection: injectionMetrics,
      },
      briefs: { ...briefs, referenceFormatPassRate: formatPassRate },
    },
    gates,
    passed,
  };
}

function responseByIdSafe(
  responses: LibraryRunData["predictions"]["responses"],
  id: string,
) {
  return responses.find((x) => x.queryId === id);
}
function briefsIds(rows: BlindReviewScore[]) {
  return [...new Set(rows.map((x) => x.briefId))];
}

/** Validate untrusted JSON before computing denominators or comparing scores. */
export function validateRunData(data: LibraryRunData) {
  const nonempty = z.string().trim().min(1);
  z.object({
    corpusCommit: nonempty,
    corpusSha256: nonempty,
    retrievalCorpusSha256: nonempty,
    taxonomyVersion: nonempty,
    promptVersion: nonempty,
    modelVersion: nonempty,
    fixtureVersion: nonempty,
    codeRevision: nonempty,
    thresholdsRegisteredBeforeHeldout: z.literal(true),
    thresholds: z.record(
      nonempty,
      z.object({
        min: z.number().finite().optional(),
        max: z.number().finite().optional(),
      }),
    ),
  }).parse(data.run);
  const ids = z
    .array(nonempty)
    .refine((v) => new Set(v).size === v.length, "duplicate IDs");
  const twoPeople = ids.length(2);
  const adjudicated = {
    adjudicated: z.literal(true),
    annotatorIds: twoPeople,
    adjudicatorId: nonempty,
  };
  const fixture = z
    .object({
      sourceBodies: z.record(nonempty, nonempty),
      queryCategories: z.record(
        nonempty,
        z.enum([
          "exact",
          "paraphrase",
          "classification",
          "unanswerable",
          "injection",
        ]),
      ),
      briefAnchors: z.record(nonempty, nonempty),
      sectionRoles: ids.min(1),
      taxonomy: z.object({
        funnel: ids.min(1),
        contentTypes: ids.min(1),
        requires: ids.min(1),
      }),
      releaseThresholds: z.record(
        nonempty,
        z
          .object({
            min: z.number().finite().optional(),
            max: z.number().finite().optional(),
          })
          .refine(
            (v) =>
              (v.min !== undefined || v.max !== undefined) &&
              !(v.min !== undefined && v.max !== undefined && v.min > v.max),
          ),
      ),
    })
    .parse(data.fixture);
  if (
    Object.keys(fixture.sourceBodies).length !== 80 ||
    Object.keys(fixture.queryCategories).length !== 60 ||
    Object.keys(fixture.briefAnchors).length !== 30 ||
    !Object.keys(fixture.releaseThresholds).length
  )
    throw new Error(
      "Frozen source/query/brief identity inventories are incomplete",
    );
  const tags = (inventory: string[]) =>
    ids.refine(
      (v) => v.every((x) => inventory.includes(x)),
      "unknown taxonomy tag",
    );
  const sections = z
    .array(
      z.object({
        role: nonempty.refine(
          (v) => fixture.sectionRoles.includes(v),
          "unknown structural role",
        ),
        start: z.number().int().nonnegative(),
        end: z.number().int().positive(),
        quote: nonempty,
      }),
    )
    .refine(
      (v) =>
        new Set(v.map((x) => `${x.role}|${x.start}|${x.end}`)).size ===
        v.length,
      "duplicate spans",
    );
  const classification = z.object({
    sourceId: nonempty,
    funnel: nonempty.nullable(),
    contentTypes: tags(fixture.taxonomy.contentTypes),
    requires: tags(fixture.taxonomy.requires),
    sections,
  });
  const labels = z
    .array(classification.extend(adjudicated))
    .parse(data.labels.items);
  const predictions = z
    .array(classification)
    .parse(data.predictions.classifications);
  for (const row of [...labels, ...predictions]) {
    if (row.funnel !== null && !fixture.taxonomy.funnel.includes(row.funnel))
      throw new Error("unknown gold/predicted funnel label");
    const body = fixture.sourceBodies[row.sourceId];
    if (!body) throw new Error(`Unknown classification source ${row.sourceId}`);
    const points = Array.from(body);
    for (const span of row.sections)
      if (
        span.start >= span.end ||
        span.end > points.length ||
        points.slice(span.start, span.end).join("") !== span.quote
      )
        throw new Error(`Invalid span bounds or quote for ${row.sourceId}`);
  }
  for (const row of labels)
    if (row.annotatorIds.includes(row.adjudicatorId))
      throw new Error("Source adjudicator must be independent");
  const queries = z
    .array(
      z.object({
        queryId: nonempty,
        category: nonempty,
        answerable: z.boolean(),
        relevantSourceIds: ids,
        ...adjudicated,
      }),
    )
    .parse(data.queryLabels.items);
  for (const row of queries) {
    if (fixture.queryCategories[row.queryId] !== row.category)
      throw new Error(`Frozen query category mismatch for ${row.queryId}`);
    if (
      row.answerable !== row.relevantSourceIds.length > 0 ||
      ((row.category === "injection" || row.category === "unanswerable") &&
        row.answerable)
    )
      throw new Error(
        `Inconsistent answerability/relevance for ${row.queryId}`,
      );
    if (row.annotatorIds.includes(row.adjudicatorId))
      throw new Error("Query adjudicator must be independent");
  }
  z.array(
    z.object({
      queryId: nonempty,
      abstained: z.boolean(),
      claimsSupported: z.boolean(),
    }),
  ).parse(data.predictions.responses);
  z.array(
    z.object({
      queryId: nonempty,
      rankings: z.object({ keyword: ids, semantic: ids, hybrid: ids }),
    }),
  ).parse(data.predictions.retrieval);
  const drafts = z
    .array(
      z.object({
        briefId: nonempty,
        system: z.enum(["baseline", "reference"]),
        variant: z.union([z.literal(1), z.literal(2), z.literal(3)]),
        text: nonempty,
        sourceIds: ids,
      }),
    )
    .parse(data.predictions.drafts);
  for (const row of drafts) {
    const anchor = fixture.briefAnchors[row.briefId];
    if (
      !anchor ||
      (row.system === "reference" && !row.sourceIds.includes(anchor))
    )
      throw new Error(
        `Unknown brief or missing frozen source anchor ${row.briefId}`,
      );
  }
  const scores = z.object(
    Object.fromEntries(
      reviewDimensions.map((key) => [key, z.number().int().min(1).max(5)]),
    ) as Record<(typeof reviewDimensions)[number], z.ZodNumber>,
  );
  const reviews = z
    .array(
      z.object({
        itemId: nonempty,
        briefId: nonempty,
        reviewerId: nonempty,
        adjudicatorId: nonempty,
        adjudicated: z.literal(true),
        rubricVersion: z.literal(reviewRubricVersion),
        system: z.enum(["baseline", "reference"]),
        variant: z.union([z.literal(1), z.literal(2), z.literal(3)]),
        scores,
        unsupportedClaims: z.number().int().nonnegative(),
      }),
    )
    .parse(data.reviews);
  for (const row of reviews) {
    if (!fixture.briefAnchors[row.briefId])
      throw new Error(`Unknown reviewed brief ${row.briefId}`);
    if (
      reviews.some(
        (other) =>
          other.briefId === row.briefId &&
          other.reviewerId === row.adjudicatorId,
      )
    )
      throw new Error("Blind review adjudicator must be independent");
  }
}
