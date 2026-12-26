import { expect, it } from "vitest";
import { contextInput, now } from "../testing/fixtures";
import { reviewedExamples, sealPreview } from "./context";
import type { Preparation } from "./contracts";

const {
  confirmedAt: _at,
  generationAdmissionUntil: _until,
  ...preview
} = contextInput();
const candidates = preview.examples.map(({ relevant: _r, ...e }) => e);
const review: Preparation = {
  conflictsCompleted: true,
  conflicts: [],
  relevanceCompleted: true,
  relevance: candidates.map((e) => ({
    exampleId: e.ref.id,
    topic: "direct",
    audience: "same",
    objective: "compatible",
  })),
};
it("shortens admission to the first fact expiry and never grants fresh generation to recovery", () => {
  const expiry = new Date(now + 60000).toISOString();
  const facts = preview.facts.map((f) => ({ ...f, validUntil: expiry }));
  expect(
    sealPreview({ ...preview, facts }, "confirmed", now)
      .generationAdmissionUntil,
  ).toBe(expiry);
  expect(() =>
    sealPreview({ ...preview, facts }, "confirmed", now + 60000),
  ).toThrow("FACT_EXPIRED");
  expect(
    sealPreview(
      {
        ...preview,
        use: "revision_recovery",
        target: {
          variantId: "v",
          revisionId: "r",
          textHash: "h",
          selectionVersion: 1,
        },
      },
      "confirmed",
      now,
    ).generationAdmissionUntil,
  ).toBeNull();
});
it("rejects unresolved conflict, exclusions, duplicates and insufficient relevance", () => {
  expect(reviewedExamples(review, candidates, preview)).toEqual(
    preview.examples,
  );
  expect(() =>
    reviewedExamples(
      {
        ...review,
        conflicts: [
          {
            factIds: [preview.facts[0].ref.id],
            reason: "unresolved",
            verdict: "uncertain",
          },
        ],
      },
      candidates,
      preview,
    ),
  ).toThrow("CONTEXT_CONFLICT");
  expect(() =>
    reviewedExamples(review, candidates, {
      ...preview,
      exclusions: [candidates[0].ref.id],
    }),
  ).toThrow("INVALID_EXAMPLE");
  expect(() =>
    reviewedExamples(
      review,
      candidates.map((e) => ({ ...e, canonicalId: "same" })),
      preview,
    ),
  ).toThrow("INSUFFICIENT_EXAMPLES");
  expect(() =>
    reviewedExamples(
      {
        ...review,
        relevance: review.relevance.map((r) => ({ ...r, topic: "unrelated" })),
      },
      candidates,
      preview,
    ),
  ).toThrow("INSUFFICIENT_EXAMPLES");
  expect(() =>
    reviewedExamples(review, candidates, { ...preview, mode: "brand_only" }),
  ).toThrow("INVALID_EXAMPLE");
});
