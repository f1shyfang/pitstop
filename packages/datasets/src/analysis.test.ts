import { describe, expect, it } from "vitest";
import {
  analysisPayloadSchema,
  groundAnalysisSpans,
  validateAnalysisSpans,
} from "./analysis";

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

it("grounds unique exact quotes without accepting invented or ambiguous passages", () => {
  const make = (quote: string) =>
    ({
      funnel: {
        stage: "awareness",
        explanation: "Reason",
        evidence: [{ start: 0, end: 1, quote }],
      },
      contentTypes: [],
      sections: [],
      requires: [],
      schemaVersion: 1,
      taxonomyVersion: "post-library-v1",
    }) as import("./analysis").AnalysisPayload;
  const unique = groundAnalysisSpans(make("lesson"), "😀 A lesson.");
  expect(unique.funnel.evidence[0]).toEqual({
    start: 4,
    end: 10,
    quote: "lesson",
  });
  expect(
    groundAnalysisSpans(make("lesson"), "A lesson, another lesson").funnel
      .evidence[0].end,
  ).toBe(1);
  expect(
    groundAnalysisSpans(make("invented"), "A lesson").funnel.evidence[0].end,
  ).toBe(1);
});
