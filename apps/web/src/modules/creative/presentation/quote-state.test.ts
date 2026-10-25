import { describe, expect, it } from "vitest";
import {
  invalidateGenerationQuote,
  isQuoteResponseCurrent,
} from "./quote-state";

describe("generation quote state", () => {
  it("clears the current approval and saved variant when generation inputs change", () => {
    expect(
      invalidateGenerationQuote({
        inputRevision: 4,
        hasQuote: true,
        isQuoting: false,
        hasSavedVariant: true,
      }),
    ).toEqual({
      inputRevision: 5,
      clearQuote: true,
      clearPrice: true,
      clearIdempotencyKey: true,
      clearSavedVariant: true,
      message: "Inputs changed. Request a new quote after saving the draft.",
    });
  });

  it("rejects a quote response that finished after its inputs changed", () => {
    expect(isQuoteResponseCurrent(7, 8)).toBe(false);
    expect(isQuoteResponseCurrent(8, 8)).toBe(true);
  });
});
