import { expect, it } from "vitest";
import type { PreparationInput } from "../infrastructure/source-repository";
import { contextInput } from "../testing/fixtures";
import { retrievalQuery } from "./rag-preparation";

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
