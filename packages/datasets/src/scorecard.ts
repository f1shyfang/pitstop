import { z } from "zod";
import { evaluate } from "./evaluation";

const id = z.string().trim().min(1);
const count = z.int().nonnegative();
const platforms = ["x", "linkedin"] as const;
const layouts = ["standard", "quote", "thread", "article", "other"] as const;
const speeds = ["slow", "rapid", "other"] as const;
const bodies = [
  "readable",
  "empty",
  "partial",
  "collapsed",
  "unreadable",
  "unsupported",
] as const;
const occurrence = z.strictObject({
  id,
  canonicalId: id,
  frameId: id,
  box: z
    .strictObject({
      x: z.number().nonnegative(),
      y: z.number().nonnegative(),
      width: z.number().positive(),
      height: z.number().positive(),
    })
    .refine((b) => b.x + b.width <= 1 && b.y + b.height <= 1),
  ranges: z
    .array(
      z
        .strictObject({ start: count, end: count })
        .refine((s) => s.end > s.start),
    )
    .min(1),
  text: z.string().nullable(),
});
const gold = occurrence
  .extend({
    body: z.enum(bodies),
    layout: z.enum(layouts),
    scroll: z.enum(speeds),
  })
  .refine((g) => g.body !== "readable" || !!g.text?.trim());
const prediction = occurrence.extend({
  adjudicatedId: id.nullable(),
  unsupported: z.boolean().nullable(),
  falseComplete: z.boolean().nullable(),
});
const recording = z
  .strictObject({
    recordingId: id,
    platform: z.enum(platforms),
    durationMs: z.int().positive(),
    status: z.enum(["processed", "truncated", "failed"]),
    gold: z.array(gold).max(500),
    predictions: z.array(prediction).max(500),
    receipt: z
      .strictObject({
        currency: z.string().regex(/^[A-Z]{3}$/),
        knownMicros: count,
        unresolvedAttempts: count,
      })
      .nullable(),
  })
  .refine((r) =>
    [r.gold, r.predictions].every(
      (rows) =>
        new Set(rows.map((row) => row.id)).size === rows.length &&
        rows.every((row) =>
          row.ranges.every((span) => span.end <= r.durationMs),
        ),
    ),
  );
const manifest = z
  .strictObject({
    schemaVersion: z.literal(1),
    recordings: z.array(recording).max(1000),
  })
  .refine(
    (m) =>
      new Set(m.recordings.map((r) => r.recordingId)).size ===
      m.recordings.length,
  );
type Recording = z.infer<typeof recording>;

function ratio(n: number, d: number) {
  return d ? n / d : null;
}
function sum(values: number[]) {
  const total = values.reduce((a, b) => a + b, 0);
  if (!Number.isSafeInteger(total))
    throw new Error("Scorecard total exceeds safe integer precision");
  return total;
}
function costs(rows: Recording[]) {
  const receipts = rows.flatMap((r) => (r.receipt ? [r.receipt] : []));
  const currencies = new Set(receipts.map((r) => r.currency));
  if (currencies.size > 1) throw new Error("Mixed currencies within platform");
  const missingReceipts = rows.length - receipts.length;
  const unresolvedAttempts = receipts.length
    ? sum(receipts.map((r) => r.unresolvedAttempts))
    : null;
  const knownMicros = receipts.length
    ? sum(receipts.map((r) => r.knownMicros))
    : null;
  const totalMicros =
    !missingReceipts && unresolvedAttempts === 0 ? knownMicros : null;
  const sourceMinutes = sum(rows.map((r) => r.durationMs)) / 60000;
  return {
    sourceMinutes,
    currency: receipts[0]?.currency ?? null,
    missingReceipts,
    unresolvedAttempts,
    knownMicros,
    totalMicros,
    microsPerSourceMinute:
      totalMicros === null ? null : ratio(totalMicros, sourceMinutes),
  };
}

function match(row: Recording) {
  const goldById = new Map(row.gold.map((g) => [g.id, g.canonicalId]));
  const bodyScores: {
    canonicalId: string;
    errors: number;
    characters: number;
  }[] = [];
  // Require the independently annotated identity in addition to frame and
  // overlap. The model's own grouping only counts towards deduplication.
  const result = evaluate(
    row.gold.map((p) => ({
      ...p,
      platform: row.platform,
      readable: p.body === "readable",
      frameId: JSON.stringify([p.frameId, p.canonicalId]),
    })),
    row.predictions.map((p) => ({
      ...p,
      platform: row.platform,
      readable: !!p.text,
      frameId: JSON.stringify([p.frameId, p.adjudicatedId]),
    })),
    (id, score) => {
      const canonicalId = goldById.get(id);
      if (!canonicalId) throw new Error("Unrecognized body score");
      bodyScores.push({ canonicalId, ...score });
    },
  );
  const predictedById = new Map(
    row.predictions.map((p) => [p.id, p.canonicalId]),
  );
  const groups = result.matches.map((m) => {
    const reference = goldById.get(m.goldId);
    const candidate = predictedById.get(m.predictionId);
    if (!reference || !candidate) throw new Error("Unrecognized match");
    return [reference, candidate] as const;
  });
  return {
    gold: row.gold.length,
    predicted: row.predictions.length,
    matched: result.truePositives,
    errors: result.characterErrors,
    characters: result.goldCharacters,
    bodyScores,
    groups,
  };
}
type Score = ReturnType<typeof match>;
function rates(rows: Score[]) {
  const matched = sum(rows.map((r) => r.matched)),
    gold = sum(rows.map((r) => r.gold)),
    predicted = sum(rows.map((r) => r.predicted));
  const errors = sum(rows.map((r) => r.errors)),
    characters = sum(rows.map((r) => r.characters));
  return {
    matched,
    gold,
    predicted,
    missed: gold - matched,
    extra: predicted - matched,
    precision: ratio(matched, predicted),
    recall: ratio(matched, gold),
    errors,
    characters,
    characterAccuracy: characters ? Math.max(0, 1 - errors / characters) : null,
  };
}

function perPostAccuracy(rows: Score[]) {
  const posts = new Map<string, { errors: number; characters: number }>();
  for (const row of rows) {
    for (const body of row.bodyScores) {
      const post = posts.get(body.canonicalId) ?? { errors: 0, characters: 0 };
      post.errors += body.errors;
      post.characters += body.characters;
      posts.set(body.canonicalId, post);
    }
  }
  const scores = [...posts.values()]
    .map((p) => Math.max(0, 1 - p.errors / p.characters))
    .sort((a, b) => a - b);
  const percentile = (q: number) =>
    scores[Math.floor((scores.length - 1) * q)] ?? null;
  return {
    count: scores.length,
    belowTarget: scores.filter((s) => s < 0.95).length,
    p10: percentile(0.1),
    p50: percentile(0.5),
    p90: percentile(0.9),
  };
}

function intervals(rows: Score[]) {
  const seed = 2501,
    replicates = 2000;
  let state = seed;
  function draw() {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return rows[Math.floor((state / 2 ** 32) * rows.length)];
  }
  // Resample entire recordings, never individual appearances or frames.
  const samples =
    rows.length < 2
      ? []
      : Array.from({ length: replicates }, () => rates(rows.map(draw)));
  function interval(metric: "precision" | "recall" | "characterAccuracy") {
    if (rows.filter((r) => rates([r])[metric] !== null).length < 2) return null;
    const values = samples
      .flatMap((r) => r[metric] ?? [])
      .sort((a, b) => a - b);
    if (!values.length) return null;
    return {
      validReplicates: values.length,
      low: values[Math.floor(0.025 * (values.length - 1))],
      high: values[Math.floor(0.975 * (values.length - 1))],
    };
  }
  return {
    seed,
    replicates,
    precision: interval("precision"),
    recall: interval("recall"),
    characterAccuracy: interval("characterAccuracy"),
  };
}
function pairs(ids: string[]) {
  const counts = new Map<string, number>();
  for (const key of ids) counts.set(key, (counts.get(key) ?? 0) + 1);
  return [...counts.values()].reduce((n, k) => n + (k * (k - 1)) / 2, 0);
}
function fragmentation(groups: Score["groups"], side: 0 | 1) {
  const edges = new Map<string, Set<string>>();
  for (const pair of groups) {
    const targets = edges.get(pair[side]) ?? new Set<string>();
    targets.add(pair[1 - side]);
    edges.set(pair[side], targets);
  }
  return [...edges.values()].filter((set) => set.size > 1).length;
}
function summarize(rows: Recording[]) {
  const gold = rows.flatMap((r) => r.gold),
    predictions = rows.flatMap((r) => r.predictions);
  const scores = rows.map(match);
  const groups = scores.flatMap((r) => r.groups);
  const canonicalPosts = new Set(gold.map((g) => g.canonicalId)).size;
  const goldPairs = pairs(gold.map((g) => g.canonicalId)),
    predictedPairs = pairs(predictions.map((p) => p.canonicalId));
  const matchedPairs = pairs(groups.map((pair) => JSON.stringify(pair)));
  function coverage(
    field: "layout" | "body" | "scroll",
    keys: readonly string[],
  ) {
    return Object.fromEntries(
      keys.map((key) => [key, gold.filter((g) => g[field] === key).length]),
    );
  }
  function defects(field: "unsupported" | "falseComplete") {
    return {
      observed: predictions.filter((p) => p[field] === true).length,
      unchecked: predictions.filter((p) => p[field] === null).length,
    };
  }
  return {
    decision: "hold",
    rights: "unverified",
    reviewerSignoff: "required",
    recordings: rows.length,
    failed: rows.filter((r) => r.status === "failed").length,
    truncated: rows.filter((r) => r.status === "truncated").length,
    canonicalPosts,
    repeatedAppearances: gold.length - canonicalPosts,
    coverage: {
      layout: coverage("layout", layouts),
      scroll: coverage("scroll", speeds),
      body: coverage("body", bodies),
    },
    scores: rates(scores),
    perPostAccuracy: perPostAccuracy(scores),
    unassignedPredictions: predictions.filter((p) => p.adjudicatedId === null)
      .length,
    bootstrap95: intervals(scores),
    duplicates: {
      goldPairs,
      predictedPairs,
      matchedPairs,
      precision: ratio(matchedPairs, predictedPairs),
      recall: ratio(matchedPairs, goldPairs),
      splits: fragmentation(groups, 0),
      merges: fragmentation(groups, 1),
    },
    unsupported: defects("unsupported"),
    falseComplete: defects("falseComplete"),
    costs: costs(rows),
  } as const;
}

/** Aggregate only. Never emit identifiers, source text, or an approval. */
export function datasetScorecard(input: unknown) {
  const { recordings } = manifest.parse(input);
  recordings.sort((a, b) =>
    a.recordingId < b.recordingId ? -1 : a.recordingId > b.recordingId ? 1 : 0,
  );
  return {
    schemaVersion: 1,
    x: summarize(recordings.filter((r) => r.platform === "x")),
    linkedin: summarize(recordings.filter((r) => r.platform === "linkedin")),
  };
}
