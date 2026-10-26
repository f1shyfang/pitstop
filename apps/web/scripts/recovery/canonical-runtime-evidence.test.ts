import { describe, expect, it } from "vitest";
import { parseRuntimeEvidenceManifest } from "./canonical-runtime-evidence";

describe("runtime evidence manifest", () => {
  it("rejects missing genuine prefix references instead of synthesizing them", () => {
    expect(() =>
      parseRuntimeEvidenceManifest({
        protocol: 1,
        purpose: "slowlane-canonical-metadata-runtime-evidence",
        p2NativeReceipt: { path: "native.json", sha256: "a".repeat(64) },
        canonicalInputs: [],
        catalogReferences: [],
        installerInfrastructure: {},
        admissibilityRecord: {},
        projectionSpecification: {},
      }),
    ).toThrow(/canonical evidence inventory must contain exactly 17 inputs/);
  });

  it("rejects traversal paths before reading an artifact", () => {
    expect(() =>
      parseRuntimeEvidenceManifest({
        protocol: 1,
        purpose: "slowlane-canonical-metadata-runtime-evidence",
        p2NativeReceipt: { path: "../native.json", sha256: "a".repeat(64) },
        canonicalInputs: [],
        catalogReferences: [],
        installerInfrastructure: {},
        admissibilityRecord: {},
        projectionSpecification: {},
      }),
    ).toThrow(/traverses its evidence root/);
  });
});
