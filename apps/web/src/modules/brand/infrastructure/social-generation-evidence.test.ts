import { expect, it } from "vitest";
import { ruleInstruction } from "../application/social-attestations";

it("retains rule polarity for external semantic instructions", () => {
  expect(ruleInstruction({ kind: "do", text: "write clearly" })).toBe(
    "Do: write clearly",
  );
  expect(ruleInstruction({ kind: "dont", text: "promise refunds" })).toBe(
    "Do not: promise refunds",
  );
});
