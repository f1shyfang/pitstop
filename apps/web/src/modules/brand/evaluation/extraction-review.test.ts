import { describe, expect, it } from "vitest";
import { pdfCandidates } from "../domain/pdf-kit";
import {
  pdfSuggestions,
  summarizePdfPilot,
  summarizeReviews,
} from "./extraction-review";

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

it("counts conflicting labels separately from corrected values, rejected profiles and unreadable documents", () => {
  const candidates = pdfCandidates(
    "Brand name: Old\nName: Actual\nName: Actual\nTarget AUDIENCE: Editors",
  );
  const report = summarizePdfPilot([
    { status: "unsupported" },
    {
      status: "reviewed",
      candidates,
      approved: { name: "Actual", whoBuys: "Editors" },
      drafts: ["usable", "minor_edits"],
    },
    {
      status: "reviewed",
      candidates: pdfCandidates("Colors: Teal\fTone of voice: Loud"),
      approved: { voice: "Quiet" },
      drafts: ["rewrite"],
    },
    {
      status: "reviewed",
      candidates: pdfCandidates("Products: Unverified line"),
      approved: null,
      drafts: [],
    },
  ]);
  expect(report).toMatchObject({
    attempted: 4,
    unsupported: 1,
    coverage: 0.75,
    conflicts: 1,
    reviewed: 3,
    accepted: 2,
    acceptanceRate: 2 / 3,
    unchanged: 1,
    corrected: 1,
    omitted: 1,
    rewrites: 1,
    rewriteRate: 1 / 3,
  });
  expect(JSON.stringify(report)).not.toContain("Actual");
  expect(summarizePdfPilot([{ status: "unsupported" }])).toMatchObject({
    coverage: 0,
    acceptanceRate: null,
  });
  expect(() => pdfCandidates("Name: Hidden\u202Etext")).toThrow();
  expect(() =>
    pdfCandidates(
      Array.from({ length: 6 }, (_, i) => `Name: Alias ${i}`).join("\n"),
    ),
  ).toThrow();
});
