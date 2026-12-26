import { expect, it } from "vitest";
import { hash, reviewedExamples } from "../domain/context";
import { preflightSocialFit } from "../infrastructure/ai";
import type { PreparationInput } from "../infrastructure/source-repository";
import { contextInput } from "../testing/fixtures";
import { fitRankedExamples, retrievalQuery } from "./rag-preparation";

const {
  confirmedAt: _at,
  generationAdmissionUntil: _until,
  examples: _examples,
  ...fields
} = contextInput();
const input: PreparationInput = { ...fields, mode: "rag", candidates: [] };
it("embeds only permitted brief terms and truncates Unicode at 2,000 code points", () => {
  expect(retrievalQuery(input)).toBe("Writing\nFounders\nTeach\nBe clear");
  const emoji = "🚢".repeat(1500);
  expect(
    Array.from(
      retrievalQuery({
        ...input,
        brief: { ...input.brief, topic: emoji, audience: emoji },
      }),
    ),
  ).toHaveLength(2000);
});
it("never embeds recovery, brand-only or already retrieved context", () => {
  expect(() =>
    retrievalQuery({ ...input, mode: "brand_only", candidates: [] }),
  ).toThrow("CONTEXT_USE_MISMATCH");
  expect(() => retrievalQuery({ ...input, use: "revision_recovery" })).toThrow(
    "CONTEXT_USE_MISMATCH",
  );
  expect(() =>
    retrievalQuery({
      ...input,
      mode: "rag",
      candidates: contextInput().examples,
    }),
  ).toThrow("CONTEXT_USE_MISMATCH");
});

const manifest = {
  version: "models-1",
  inputBudgetVersion: "utf8-bytes-v1",
  generationId: "fixture/generator",
  checkerId: "fixture/checker",
  embeddingId: "fixture/embedding",
  dimensions: 3,
  contextWindow: 32000,
  framingTokenReserve: 32,
};
const ranked = Array.from({ length: 10 }, (_, i) => ({
  ref: {
    id: String(i).padStart(36, "0"),
    revision: "r".repeat(36),
    contentHash: hash(i),
    permissionVersion: hash({ i }),
  },
  platform: "x" as const,
  body: String(i).padEnd(180, "a"),
  authorId: hash({ author: i }),
  canonicalId: hash({ post: i }),
  processing: "allowed" as const,
  publicOutput: "allowed" as const,
  patternIds: Array.from({ length: 11 }, (_, key) => hash({ i, key })),
}));
const measure = (examples: ReturnType<typeof fitRankedExamples>) => {
  const { brief, briefProcessing, facts, rules } = input;
  return preflightSocialFit(
    { brief, briefProcessing, facts, rules, examples },
    manifest,
  );
};
it("fits ten ranked 180-character posts with all eleven real-width pattern IDs before relevance review", () => {
  const before = structuredClone(ranked);
  expect(() => measure(ranked)).toThrow("CONTEXT_TOO_LARGE");
  const selected = fitRankedExamples(input, manifest, ranked);
  expect(selected.length).toBeGreaterThanOrEqual(2);
  expect(selected).toEqual(before.slice(0, selected.length));
  expect(ranked).toEqual(before);
  expect(Math.max(...Object.values(measure(selected)))).toBeLessThanOrEqual(
    16000,
  );
  expect(() => measure(ranked.slice(0, selected.length + 1))).toThrow(
    "CONTEXT_TOO_LARGE",
  );
  const review = (n: number) =>
    reviewedExamples(
      {
        conflictsCompleted: true,
        conflicts: [],
        relevanceCompleted: true,
        relevance: selected.map(({ ref }, i) => ({
          exampleId: ref.id,
          topic: i < n ? "direct" : "unrelated",
          objective: "same",
          audience: "same",
        })),
      },
      selected,
      input,
    );
  expect(() => review(1)).toThrow("INSUFFICIENT_EXAMPLES");
  expect(review(2)).toEqual(
    selected.slice(0, 2).map((item) => ({ ...item, relevant: true })),
  );
  expect(review(10)).toHaveLength(Math.min(selected.length, 5));
});
it("passes over oversized seeds, duplicates and exclusions without truncating sources", () => {
  const big = { ...ranked[0], body: "🚢".repeat(5000) };
  const duplicate = {
    ...ranked[1],
    ref: { ...ranked[1].ref, id: "duplicate" },
  };
  const filtered = { ...input, exclusions: [ranked[2].ref.id] };
  expect(
    fitRankedExamples(filtered, manifest, [
      big,
      ranked[1],
      duplicate,
      ranked[2],
      ranked[3],
    ]),
  ).toEqual([ranked[1], ranked[3]]);
  expect(() =>
    fitRankedExamples(filtered, manifest, [ranked[1], duplicate, ranked[2]]),
  ).toThrow("INSUFFICIENT_EXAMPLES");
  expect(() => fitRankedExamples(input, manifest, [big, ranked[1]])).toThrow(
    "CONTEXT_TOO_LARGE",
  );
  expect(() =>
    fitRankedExamples(
      input,
      { ...manifest, inputBudgetVersion: "unknown" },
      ranked,
    ),
  ).toThrow("MODEL_POLICY_UNAVAILABLE");
});
it("does not substitute text-only work when the LinkedIn checker cannot fit a pair", () => {
  const linkedin = {
    ...input,
    brief: { ...input.brief, platform: "linkedin" as const },
  };
  const posts = ranked.map((row) => ({
    ...row,
    platform: "linkedin" as const,
    body: "🚢".repeat(180),
  }));
  expect(() =>
    fitRankedExamples(
      linkedin,
      { ...manifest, promptVersion: "social-prompts-v2" },
      posts,
    ),
  ).toThrow("CONTEXT_TOO_LARGE");
});
