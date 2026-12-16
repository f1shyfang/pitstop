import { describe, expect, it } from "vitest";
import {
  distributionRevisionInputSchema,
  distributionRevisionRequestDigest,
} from "./distribution-content-revisions";

const input = {
  requestKey: "10000000-0000-4000-8000-000000000001",
  creativeVersionId: "20000000-0000-4000-8000-000000000001",
  mediaId: "30000000-0000-4000-8000-000000000001",
  annotationRevisionId: "40000000-0000-4000-8000-000000000001",
  assetVersion: "1",
};
describe("generated distribution command", () => {
  it("rejects caller content, proofs and noncanonical versions", () => {
    for (const extra of [
      { caption: "untrusted" },
      { contentDigest: "a".repeat(64) },
      { mandatoryFacts: {} },
      { objectKey: "private" },
      { assetVersion: "01" },
      { assetVersion: 1 },
    ])
      expect(
        distributionRevisionInputSchema.safeParse({ ...input, ...extra })
          .success,
      ).toBe(false);
    expect(distributionRevisionInputSchema.parse(input)).toEqual(input);
  });
  it("binds the actor, tenant and exact immutable intent independently of command key", () => {
    const digest = distributionRevisionRequestDigest(
      "workspace",
      "actor",
      input,
    );
    expect(
      distributionRevisionRequestDigest("workspace", "actor", {
        ...input,
        requestKey: "50000000-0000-4000-8000-000000000001",
      }),
    ).toBe(digest);
    for (const next of [
      { ...input, assetVersion: "2" },
      {
        ...input,
        annotationRevisionId: "40000000-0000-4000-8000-000000000002",
      },
    ])
      expect(
        distributionRevisionRequestDigest("workspace", "actor", next),
      ).not.toBe(digest);
    expect(distributionRevisionRequestDigest("other", "actor", input)).not.toBe(
      digest,
    );
    expect(
      distributionRevisionRequestDigest("workspace", "other", input),
    ).not.toBe(digest);
  });
});
