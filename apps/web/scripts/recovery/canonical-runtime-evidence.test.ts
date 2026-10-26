import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { INSTALLER_BOOTSTRAP_DDL } from "./canonical-installer";
import { CANONICAL_FILE_MANIFEST, stableJson } from "./canonical-protocol";
import {
  canonicalInputPaths,
  observeRuntimeSource,
  parseRuntimeEvidenceManifest,
} from "./canonical-runtime-evidence";
import { sha256 } from "./manifest";

function validManifest() {
  let counter = 0;
  const ref = (name: string) => ({
    path: name,
    sha256: (counter++).toString(16).padStart(64, "0"),
  });
  const canonicalInputs = canonicalInputPaths().map((path) => {
    const filename = path.split("/").at(-1);
    const sql = CANONICAL_FILE_MANIFEST.find(
      (file) => file.filename === filename,
    );
    return { path, sha256: sql?.sha256 ?? "f".repeat(64) };
  });
  return {
    protocol: 1,
    purpose: "slowlane-canonical-metadata-runtime-evidence",
    p2NativeReceipt: ref("receipts/p2-native.json"),
    canonicalInputs,
    catalogReferences: [
      -1,
      ...Array.from({ length: 13 }, (_, index) => index),
    ].map((throughOrdinal) => ({
      throughOrdinal,
      inventory: ref(
        ["catalog", String(throughOrdinal), "inventory.json"].join("/"),
      ),
      supplemental: ref(
        ["catalog", String(throughOrdinal), "supplemental.json"].join("/"),
      ),
      receipt: ref(
        ["catalog", String(throughOrdinal), "receipt.json"].join("/"),
      ),
    })),
    installerInfrastructure: {
      ddlSha256: sha256(stableJson(INSTALLER_BOOTSTRAP_DDL)),
      inventory: ref("installer/inventory.json"),
      supplemental: ref("installer/supplemental.json"),
      receipt: ref("installer/receipt.json"),
    },
    admissibilityRecord: ref("admissibility.json"),
    projectionSpecification: ref("projection.json"),
  };
}

describe("runtime evidence manifest", () => {
  it("accepts the exact ratified Vitest include delta while pinning its loaded bytes", async () => {
    const webRoot = resolve(import.meta.dirname, "../..");
    const repoRoot = resolve(webRoot, "../..");
    const observed = await observeRuntimeSource({ cwd: repoRoot, webRoot });
    const config = observed.files.find(
      ({ path }) => path === "apps/web/scripts/recovery/vitest.config.ts",
    );
    expect(config?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(observed.p4TreeSha256).toBeDefined();
    expect(observed.p2TreeSha256).toBeDefined();
  });

  it("reaches the ordinal-set check when a valid reference set omits one prefix", () => {
    const manifest = validManifest();
    manifest.catalogReferences[5].throughOrdinal = 5;
    expect(() => parseRuntimeEvidenceManifest(manifest)).toThrow(
      /missing, duplicated, or reordered/,
    );
  });

  it("rejects traversal paths before reading an artifact", () => {
    const manifest = validManifest();
    manifest.p2NativeReceipt.path = "../native.json";
    expect(() => parseRuntimeEvidenceManifest(manifest)).toThrow(
      /traverses its evidence root/,
    );
  });

  it("rejects a canonical SQL hash mutation after all paths are complete", () => {
    const manifest = validManifest();
    const matching = manifest.canonicalInputs.find((input) =>
      input.path.startsWith("apps/web/drizzle/0012_"),
    );
    if (!matching) throw new Error("canonical SQL 0012 fixture is absent");
    matching.sha256 = "0".repeat(64);
    expect(() => parseRuntimeEvidenceManifest(manifest)).toThrow(
      /immutable manifest/,
    );
  });

  it("rejects a duplicate artifact path before following any receipt link", () => {
    const manifest = validManifest();
    manifest.catalogReferences[1].inventory.path =
      manifest.p2NativeReceipt.path;
    expect(() => parseRuntimeEvidenceManifest(manifest)).toThrow();
  });
});
