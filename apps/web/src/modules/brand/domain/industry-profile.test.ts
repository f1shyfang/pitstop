import { expect, it } from "vitest";
import { reviewCopy, suggestProfile } from "./industry-profile";

it("keeps template edits independent between workspaces", () => {
  const draft = suggestProfile("finance", { voice: "Measured", avoid: [] });
  draft.claimsToVerify.push("instant wealth");
  expect(reviewCopy("Instant wealth", draft)).toHaveLength(1);
  expect(reviewCopy("Instant wealth", suggestProfile("finance"))).toEqual([]);
  expect(suggestProfile("finance").voice).not.toEqual(draft.voice);
  expect(() => suggestProfile("software", { privateTerms: [" "] })).toThrow();
});

it("gives local, reviewable offsets without disclosing private terms", () => {
  const draft = suggestProfile("software", {
    privateTerms: ["Project [x]"],
    competitors: ["A+B"],
  });
  const copy = "📣 Obviously A+B is garbage. Project [X] gives 20% savings.";
  const advice = reviewCopy(copy, draft);
  expect(advice.map((a) => a.kind)).toEqual([
    "tone",
    "competitor",
    "confidentiality",
    "evidence",
  ]);
  expect(advice.map((a) => copy.slice(a.start, a.end))).toEqual([
    "Obviously",
    "A+B is garbage",
    "Project [X]",
    "20%",
  ]);
  expect(JSON.stringify(advice)).not.toContain("Project");
});

it("distinguishes neutral comparisons, unrelated sentences and substrings", () => {
  const draft = suggestProfile("healthcare", { competitors: ["Acme"] });
  expect(
    reviewCopy("Acme works. Recycle garbage. This secures data.", draft),
  ).toEqual([]);
  expect(
    reviewCopy("Useless Acme cures everything.", draft).map((a) => a.kind),
  ).toEqual(["competitor", "evidence"]);
  expect(reviewCopy("Cures", suggestProfile("general"))).toEqual([]);
});
