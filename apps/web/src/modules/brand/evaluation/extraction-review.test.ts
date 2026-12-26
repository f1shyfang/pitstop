import { describe, expect, it } from "vitest";
import { pdfSuggestions, summarizeReviews } from "./extraction-review";

describe("Brand extraction review", () => {
  it("rejects ambiguous or empty input and ignores unknown instructions", () => {
    for (const text of [
      "",
      "Name: A\nName: B",
      "Voice:",
      `Name: ${"a".repeat(201)}`,
    ]) {
      expect(() => pdfSuggestions(text)).toThrow();
    }
    expect(
      pdfSuggestions(
        "Name: A\nPublish: all\n__proto__: injected\nSummary: A: B",
      ),
    ).toEqual({ name: "A", whatYouDo: "A: B" });
  });

  it("does not count blank proposals, unrelated approvals or unassessed drafts", () => {
    const row = {
      source: "pdf",
      proposed: { name: "Studio" },
      approved: { name: "Studio" },
      drafts: ["rewrite"],
    } as const;
    for (const invalid of [
      { proposed: { name: undefined } },
      { proposed: { name: " " } },
      { approved: { name: "Studio", voice: "Pre-existing rule" } },
      { drafts: ["rewrite", "unassessed"] },
    ]) {
      // Review records can be imported from local JSON.
      const imported = JSON.parse(JSON.stringify({ ...row, ...invalid }));
      expect(() => summarizeReviews("pdf", [imported])).toThrow();
    }
  });

  it("keeps source cohorts, rejected profiles and actual rewrite denominators separate", () => {
    const proposed = { name: "Private", whatYouDo: "We sell chairs" };
    expect(
      summarizeReviews("pdf", [
        { source: "pdf", proposed, approved: null, drafts: [] },
        {
          source: "pdf",
          proposed,
          approved: proposed,
          drafts: ["usable", "minor_edits", "rewrite"],
        },
        {
          source: "pdf",
          proposed,
          approved: { name: "Revised" },
          drafts: ["rewrite"],
        },
        { source: "website", proposed, approved: proposed, drafts: ["usable"] },
      ]),
    ).toEqual({
      source: "pdf",
      reviewed: 3,
      accepted: 2,
      unchanged: 1,
      acceptanceRate: 2 / 3,
      corrected: 1,
      omitted: 1,
      correctionsPerAcceptance: 0.5,
      drafts: 4,
      rewrites: 2,
      rewriteRate: 0.5,
    });
    expect(summarizeReviews("website", [])).toMatchObject({
      acceptanceRate: null,
      correctionsPerAcceptance: null,
      rewriteRate: null,
    });
    for (const approved of [null, {}])
      expect(() =>
        summarizeReviews("website", [
          { source: "website", proposed, approved, drafts: ["usable"] },
        ]),
      ).toThrow();
  });
});
