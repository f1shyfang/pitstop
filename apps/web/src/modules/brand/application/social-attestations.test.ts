import { expect, it } from "vitest";
import { socialDecision, socialFields } from "./social-attestations";

const fact = {
  processing: "allowed",
  publicOutput: "denied",
  qualifiers: ["US only"],
  validFrom: "2026-01-01T00:00:00Z",
  validUntil: null,
};
const input = {
  action: "confirm",
  expectedVersion: 0,
  expectedRevision: 1,
  platform: "linkedin",
  productId: null,
  speakerId: null,
  modes: ["brand_only"],
  identity: fact,
  business_summary: fact,
  rules: [],
};

it("requires exact purpose decisions, validity and no caller-supplied authority", () => {
  expect(socialDecision.parse(input)).toMatchObject({
    identity: { ...fact, validFrom: "2026-01-01T00:00:00.000Z" },
  });
  for (const patch of [
    { actorId: "forged" },
    { identity: { ...fact, statement: "changed" } },
    { identity: { ...fact, publicOutput: undefined } },
    { business_summary: { ...fact, validUntil: fact.validFrom } },
    { modes: ["rag", "rag"] },
    { rules: undefined },
  ]) {
    expect(socialDecision.safeParse({ ...input, ...patch }).success).toBe(
      false,
    );
  }
  expect(() => socialFields({})).toThrow();
});
