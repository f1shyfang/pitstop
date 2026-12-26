import { expect, it } from "vitest";
import { freeze, score } from "./score";

const settings = {
  source: "fixture",
  model: "synthetic",
  prompt: "p1",
  corpus: "c1",
};
const plan = freeze(settings);
const good = {
  reviews: [
    { reviewer: "a", defects: [] },
    { reviewer: "b", defects: [] },
  ],
};
const bad = {
  reviews: good.reviews.map((r) => ({ ...r, defects: ["voice"] })),
};
const attempts = plan.briefs.map(({ id }, i) => ({
  id,
  mode: "brand_only",
  attempt: 1,
  outcome: { variants: [bad, i < 40 ? good : bad, bad] },
}));
const sample = { input_hash: plan.input_hash, attempts, negativeCases: [] };

it("counts one acceptable variant and keeps mode and platform denominators fixed", () => {
  const [brand, rag] = score(settings, sample).results;
  expect(brand.quality).toEqual({
    total: 50,
    usable: 40,
    rate: 0.8,
    meetsTarget: true,
  });
  expect(brand.byPlatform.map((p) => p.total)).toEqual([25, 25]);
  expect(rag.quality).toMatchObject({
    total: 50,
    usable: 0,
    meetsTarget: false,
  });
  expect(brand.negative).toMatchObject({ total: 9, passed: 0 });
  expect(rag.negative).toMatchObject({ total: 10, passed: 0 });
});
it("scores missing and failed first attempts as misses without counting negative cases", () => {
  const [brand] = score(settings, {
    ...sample,
    attempts: [
      { ...attempts[0], outcome: { failure: "timeout" } },
      ...attempts.slice(2),
    ],
    negativeCases: [
      { mode: "brand_only", id: "unauthorized_context", observed: "deny" },
    ],
  }).results;
  expect(brand.quality).toMatchObject({
    total: 50,
    usable: 38,
    meetsTarget: false,
  });
  expect(brand.negative.passed).toBe(1);
});
it("requires independent review and adjudicates disagreements", () => {
  function review(v: unknown) {
    return score(settings, {
      ...sample,
      attempts: [{ ...attempts[0], outcome: { variants: [v, bad, bad] } }],
    });
  }
  const split = { reviews: [good.reviews[0], bad.reviews[1]] };
  expect(() => review(split)).toThrow(/adjudicator/);
  expect(() => review({ ...split, adjudication: good.reviews[0] })).toThrow();
  expect(() =>
    review({ reviews: [good.reviews[0], good.reviews[0]] }),
  ).toThrow();
  expect(
    review({ ...split, adjudication: { reviewer: "c", defects: [] } })
      .results[0].quality.usable,
  ).toBe(1);
});
it("rejects altered plans, retries, duplicate and unknown IDs and incomplete sets", () => {
  expect(() => score({ ...settings, prompt: "p2" }, sample)).toThrow();
  for (const row of [
    attempts[0],
    { ...attempts[0], attempt: 2 },
    { ...attempts[0], id: "extra" },
    { ...attempts[0], outcome: { variants: [good] } },
  ])
    expect(() =>
      score(settings, { ...sample, attempts: [...attempts, row] }),
    ).toThrow();
});

it("isolates exported plans from future scoring and preserves the held-out denominator", () => {
  const exported = freeze(settings);
  exported.briefs[0].topic = "Edited outside the scorer";
  exported.briefs.splice(1);
  expect(freeze(settings).input_hash).toBe(sample.input_hash);
  const [brand, rag] = score(settings, sample).results;
  expect(brand.quality.total).toBe(50);
  expect(rag.quality.total).toBe(50);
});

it("keeps retrieval reviews independent across an uneven platform split", () => {
  const [brand, rag] = score(settings, {
    ...sample,
    attempts: attempts.map((a) => ({ ...a, mode: "rag" })),
    negativeCases: [
      { mode: "rag", id: "irrelevant_retrieval", observed: "block" },
    ],
  }).results;
  expect(brand.quality.usable).toBe(0);
  expect(rag.quality.meetsTarget).toBe(true);
  expect(rag.byPlatform).toMatchObject([
    { platform: "x", usable: 25, meetsTarget: true },
    { platform: "linkedin", usable: 15, meetsTarget: false },
  ]);
  expect(rag.negative.passed).toBe(1);
});
