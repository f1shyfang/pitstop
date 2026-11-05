import { describe, expect, it } from "vitest";
import { analysisPayloadSchema, validateAnalysisSpans } from "./analysis";

const payload = {
  schemaVersion: 1 as const,
  taxonomyVersion: "post-library-v1" as const,
  funnel: {
    stage: "awareness" as const,
    explanation: "Introduces a topic.",
    evidence: [{ start: 0, end: 4, quote: "👋 Hi" }],
  },
  contentTypes: [
    {
      type: "informative" as const,
      explanation: "Shares context.",
      evidence: [{ start: 4, end: 9, quote: " café" }],
    },
  ],
  sections: [
    {
      id: "hook",
      role: "hook" as const,
      start: 0,
      end: 4,
      quote: "👋 Hi",
      purpose: "Open the post.",
      format: "line" as const,
    },
  ],
  requires: [],
};

describe("analysis payload", () => {
  it("validates exact Unicode code point spans", () => {
    const parsed = analysisPayloadSchema.parse(payload);
    expect(validateAnalysisSpans(parsed, "👋 Hi café")).toBe(true);
    expect(validateAnalysisSpans(parsed, "👋 Hey café")).toBe(false);
  });

  it("rejects out of bounds or empty spans", () => {
    expect(
      analysisPayloadSchema.safeParse({
        ...payload,
        sections: [{ ...payload.sections[0], end: 0 }],
      }).success,
    ).toBe(false);
    const parsed = analysisPayloadSchema.parse({
      ...payload,
      sections: [{ ...payload.sections[0], end: 40 }],
    });
    expect(validateAnalysisSpans(parsed, "👋 Hi café")).toBe(false);
  });
});
