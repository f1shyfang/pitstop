import { expect, it } from "vitest";
import { datasetScorecard } from "./scorecard";

const occurrence = {
  id: "private-occurrence",
  canonicalId: "private-post",
  frameId: "private-frame",
  box: { x: 0, y: 0, width: 1, height: 1 },
  ranges: [{ start: 10, end: 500 }],
  text: "Abcd",
};
const reference = {
  ...occurrence,
  body: "readable",
  layout: "thread",
  scroll: "rapid",
};
const prediction = {
  ...occurrence,
  canonicalId: "private-group",
  adjudicatedId: reference.canonicalId,
  falseComplete: false,
  unsupported: false,
};
const row = {
  recordingId: "private-recording-1",
  platform: "x",
  durationMs: 60000,
  status: "processed",
  gold: [reference],
  predictions: [prediction],
  receipt: { currency: "USD", knownMicros: 3000, unresolvedAttempts: 0 },
};
function run(...recordings: unknown[]) {
  return datasetScorecard({ schemaVersion: 1, recordings });
}
it("keeps platform counts independent, includes misses and failures, and reweights by denominators", () => {
  const failed = {
    ...row,
    recordingId: "private-recording-2",
    status: "failed",
    predictions: [],
    gold: [
      reference,
      { ...reference, id: "second", canonicalId: "second", text: "12" },
      { ...reference, id: "blank", body: "empty", text: "" },
      {
        ...reference,
        id: "fragment",
        body: "collapsed",
        scroll: "slow",
        layout: "quote",
      },
      { ...reference, id: "hidden", body: "unreadable", text: null },
      { ...reference, id: "partial", body: "partial" },
      { ...reference, id: "unsupported", body: "unsupported" },
    ],
  };
  const processed = {
    ...row,
    predictions: [
      { ...prediction, text: "Abce" },
      {
        ...prediction,
        id: "extra",
        canonicalId: "other",
        adjudicatedId: null,
        unsupported: true,
        falseComplete: null,
      },
    ],
  };
  const linkedin = {
    ...row,
    recordingId: "other",
    platform: "linkedin",
    status: "truncated",
    receipt: null,
  };
  const report = run(processed, failed, linkedin);
  expect(report.x.scores).toEqual({
    gold: 8,
    predicted: 2,
    matched: 1,
    extra: 1,
    missed: 7,
    precision: 0.5,
    recall: 1 / 8,
    characters: 10,
    errors: 7,
    characterAccuracy: 1 - 7 / 10,
  });
  expect(report.x).toMatchObject({
    failed: 1,
    canonicalPosts: 2,
    repeatedAppearances: 6,
    unassignedPredictions: 1,
    perPostAccuracy: { count: 2, belowTarget: 2 },
    unsupported: { observed: 1, unchecked: 0 },
    falseComplete: { observed: 0, unchecked: 1 },
    coverage: {
      layout: { thread: 7, quote: 1 },
      scroll: { slow: 1, rapid: 7 },
      body: {
        readable: 3,
        empty: 1,
        partial: 1,
        unreadable: 1,
        collapsed: 1,
        unsupported: 1,
      },
    },
  });
  expect(report.linkedin).toMatchObject({
    truncated: 1,
    scores: {
      gold: 1,
      matched: 1,
      precision: 1,
      recall: 1,
      characterAccuracy: 1,
    },
    costs: { missingReceipts: 1, totalMicros: null },
  });
  expect(report.x.bootstrap95.precision).toBeNull();
  expect(report.x.bootstrap95.recall).toMatchObject({
    low: 0,
    high: 1,
    validReplicates: 2000,
  });
  expect(report.linkedin.bootstrap95.recall).toBeNull();
  expect(report).toEqual(run(linkedin, failed, processed));
  expect(JSON.stringify(report)).not.toMatch(/private|Abc/);
});

it("requires independent identity adjudication even for perfect spatial and temporal overlap", () => {
  const unmatched = run({
    ...row,
    predictions: [{ ...prediction, adjudicatedId: "different" }],
  });
  expect(unmatched.x.scores).toMatchObject({
    matched: 0,
    extra: 1,
    missed: 1,
    characterAccuracy: 0,
  });
  expect(unmatched.linkedin.scores).toMatchObject({
    precision: null,
    recall: null,
    characterAccuracy: null,
  });
  expect(unmatched.linkedin.costs.totalMicros).toBeNull();
});

it("counts repeated pairs across recordings, splits and merges without treating group names as identities", () => {
  const split = {
    ...row,
    recordingId: "b",
    predictions: [{ ...prediction, canonicalId: "new" }],
  };
  const merged = {
    ...row,
    recordingId: "c",
    gold: [{ ...reference, canonicalId: "second" }],
    predictions: [{ ...prediction, adjudicatedId: "second" }],
  };
  const repeat = { ...row, recordingId: "d" };
  expect(run(row, split, merged, repeat).x.duplicates).toEqual({
    goldPairs: 3,
    predictedPairs: 3,
    matchedPairs: 1,
    precision: 1 / 3,
    recall: 1 / 3,
    splits: 1,
    merges: 1,
  });
});

it("preserves unknown amounts and unresolved charges instead of reporting a final bill", () => {
  const second = {
    ...row,
    recordingId: "two",
    durationMs: 120000,
    receipt: { ...row.receipt, knownMicros: 6000 },
  };
  expect(run(row, second).x.costs).toMatchObject({
    knownMicros: 9000,
    totalMicros: 9000,
    sourceMinutes: 3,
    microsPerSourceMinute: 3000,
  });
  expect(run(row, { ...second, receipt: null }).x.costs).toMatchObject({
    missingReceipts: 1,
    totalMicros: null,
    knownMicros: 3000,
    microsPerSourceMinute: null,
  });
  expect(
    run(row, {
      ...second,
      receipt: { ...second.receipt, unresolvedAttempts: 2 },
    }).x.costs,
  ).toMatchObject({
    knownMicros: 9000,
    totalMicros: null,
    unresolvedAttempts: 2,
    microsPerSourceMinute: null,
  });
  expect(() =>
    run(row, { ...second, receipt: { ...second.receipt, currency: "GBP" } }),
  ).toThrow();
});

it("never grants approval even at perfect accuracy above the minimum sample size", () => {
  const recordings = Array.from({ length: 51 }, (_, i) => {
    const canonicalId = String(i % 50);
    return {
      ...row,
      recordingId: String(i),
      gold: [{ ...reference, canonicalId }],
      predictions: [{ ...prediction, canonicalId, adjudicatedId: canonicalId }],
    };
  });
  expect(run(...recordings).x).toMatchObject({
    decision: "hold",
    rights: "unverified",
    reviewerSignoff: "required",
    canonicalPosts: 50,
    repeatedAppearances: 1,
    scores: { precision: 1, recall: 1, characterAccuracy: 1 },
  });
  expect(() => run({ ...row, decision: "approved" })).toThrow();
});

it("rejects duplicate IDs, malformed ranges, invalid boxes, missing readable text and negative amounts", () => {
  expect(() => run(row, row)).toThrow();
  for (const bad of [
    { gold: [reference, reference] },
    { predictions: [prediction, prediction] },
    { gold: [{ ...reference, text: null }] },
    { gold: [{ ...reference, ranges: [{ start: 10, end: 10 }] }] },
    { gold: [{ ...reference, ranges: [{ start: 1, end: 60001 }] }] },
    { gold: [{ ...reference, box: { ...reference.box, x: 1 } }] },
    { receipt: { ...row.receipt, knownMicros: -1 } },
  ])
    expect(() => run({ ...row, ...bad })).toThrow();
});

it("micro-averages character errors within each canonical post before summarizing its distribution", () => {
  const missed = { ...row, recordingId: "missed", predictions: [] };
  expect(run(row, missed).x.perPostAccuracy).toEqual({
    count: 1,
    belowTarget: 1,
    p10: 0.5,
    p50: 0.5,
    p90: 0.5,
  });
  expect(run().linkedin.perPostAccuracy).toEqual({
    count: 0,
    belowTarget: 0,
    p10: null,
    p50: null,
    p90: null,
  });
});

it("breaks overlap ties consistently for distinct IDs with the same collation", () => {
  const good = { ...prediction, id: "e\u0301" };
  const bad = { ...prediction, id: "\u00e9", text: "xxxx" };
  const forward = run({ ...row, predictions: [good, bad] });
  const reversed = run({ ...row, predictions: [bad, good] });
  expect(reversed).toEqual(forward);
  expect(forward.x.scores.characterAccuracy).toBe(1);
});

it("throws when a platform cost total exceeds safe integer precision", () => {
  // Number.MAX_SAFE_INTEGER passes the z.int().nonnegative() receipt schema,
  // but summing two of them overflows the safe-integer check in sum().
  const maxed = { ...row.receipt, knownMicros: Number.MAX_SAFE_INTEGER };
  const a = { ...row, recordingId: "a", receipt: maxed };
  const b = { ...row, recordingId: "b", receipt: maxed };
  expect(() => run(a, b)).toThrow(
    "Scorecard total exceeds safe integer precision",
  );
});

it("rejects mixed currencies within one platform with the exact message", () => {
  const eur = {
    ...row,
    recordingId: "eur",
    receipt: { ...row.receipt, currency: "EUR" },
  };
  expect(() => run(row, eur)).toThrow(/^Mixed currencies within platform$/);
  // Different platforms may use different currencies without conflict.
  const linkedinEur = { ...eur, recordingId: "li", platform: "linkedin" };
  expect(run(row, linkedinEur).x.costs.currency).toBe("USD");
  expect(run(row, linkedinEur).linkedin.costs.currency).toBe("EUR");
});

it("reports null cost fields for missing receipts, unresolved attempts, and empty platforms", () => {
  // A missing receipt alongside a present one hides the final bill.
  const missing = { ...row, recordingId: "missing", receipt: null };
  expect(run(row, missing).x.costs).toEqual({
    sourceMinutes: 2,
    currency: "USD",
    missingReceipts: 1,
    unresolvedAttempts: 0,
    knownMicros: 3000,
    totalMicros: null,
    microsPerSourceMinute: null,
  });
  // Unresolved attempts also hide the final bill and the per-minute rate.
  const unresolved = {
    ...row,
    recordingId: "unresolved",
    receipt: { ...row.receipt, unresolvedAttempts: 3 },
  };
  expect(run(row, unresolved).x.costs).toEqual({
    sourceMinutes: 2,
    currency: "USD",
    missingReceipts: 0,
    unresolvedAttempts: 3,
    knownMicros: 6000,
    totalMicros: null,
    microsPerSourceMinute: null,
  });
  // A platform with no recordings at all has no receipts to summarize.
  expect(run().x.costs).toEqual({
    sourceMinutes: 0,
    currency: null,
    missingReceipts: 0,
    unresolvedAttempts: null,
    knownMicros: null,
    totalMicros: null,
    microsPerSourceMinute: null,
  });
  // A single recording without a receipt: receipts empty, rows present.
  expect(run(missing).x.costs).toEqual({
    sourceMinutes: 1,
    currency: null,
    missingReceipts: 1,
    unresolvedAttempts: null,
    knownMicros: null,
    totalMicros: null,
    microsPerSourceMinute: null,
  });
});
