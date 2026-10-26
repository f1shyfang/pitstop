import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type AdoptionCatalogReader,
  proposeCanonicalAdoption,
  validateCanonicalAdoptionProposal,
  validateRootAdoptionAttestation,
  writeOnceAdoptionAttestation,
} from "./canonical-adoption";
import type {
  CanonicalCatalogBinding,
  CompleteCatalogInventoryV2,
} from "./canonical-installer";
import {
  type AdoptionAttestation,
  CANONICAL_FILE_MANIFEST,
  CANONICAL_MANIFEST_SHA256,
  stableJson,
} from "./canonical-protocol";
import { RECOVERY_SOURCE, sha256 } from "./manifest";

const root = "1".repeat(64);
const catalogHash = "2".repeat(64);
const ledgerSchemaHash = "3".repeat(64);
const tempPaths: string[] = [];

function inventory(): CompleteCatalogInventoryV2 {
  return {
    formatVersion: 2,
    sections: {
      schemas: [{ name: "public" }],
      routines: [],
      extensionMembership: [],
      triggers: [],
    },
  };
}

function binding(): CanonicalCatalogBinding {
  return {
    async captureCompleteCatalog() {
      return inventory();
    },
    assertCompleteCatalogV2(value) {
      if (value.formatVersion !== 2) throw new Error("incomplete inventory");
    },
    assertCanonicalPrefix() {},
    assertInstallerInfrastructure(_value, present) {
      if (present) throw new Error("installer infrastructure exists");
    },
    assertFreshTargetEmpty() {},
    assertCanonicalFileAdmissible() {},
  };
}

function catalogReader(): AdoptionCatalogReader {
  return { binding: binding(), query: async () => [] };
}

function prefixRows(count: number) {
  return CANONICAL_FILE_MANIFEST.slice(0, count).map((file, index) => ({
    id: index + 100,
    hash: file.sha256,
    createdAt: index === 0 ? null : "2021-03-04T05:06:07.000Z",
  }));
}

afterEach(async () => {
  await Promise.all(
    tempPaths
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("canonical adoption boundary", () => {
  it("fails closed when the P2 complete catalog binding is unavailable", async () => {
    await expect(
      proposeCanonicalAdoption({
        databaseIdentitySha256: root,
        throughOrdinal: 1,
        originalLedger: { schemaSha256: ledgerSchemaHash, rows: prefixRows(2) },
        catalog: { binding: null, query: async () => [] },
      }),
    ).rejects.toThrow(/P2 catalog binding/);
  });

  it("creates a read-only proposal from exact original prefix rows and complete catalog evidence", async () => {
    const proposal = await proposeCanonicalAdoption({
      databaseIdentitySha256: root,
      throughOrdinal: 1,
      originalLedger: { schemaSha256: ledgerSchemaHash, rows: prefixRows(2) },
      catalog: catalogReader(),
    });
    expect(proposal.throughOrdinal).toBe(1);
    expect(proposal.manifestSha256).toBe(CANONICAL_MANIFEST_SHA256);
    expect(proposal.originalRows).toEqual(prefixRows(2));
    expect(proposal.proposalSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("revalidates immutable ledger records and the full catalog before admission", async () => {
    const proposal = await proposeCanonicalAdoption({
      databaseIdentitySha256: root,
      throughOrdinal: 1,
      originalLedger: { schemaSha256: ledgerSchemaHash, rows: prefixRows(2) },
      catalog: catalogReader(),
    });
    await expect(
      validateCanonicalAdoptionProposal({
        proposal,
        expectedDatabaseIdentitySha256: root,
        expectedCatalogSha256: proposal.catalogSha256,
        originalLedger: { schemaSha256: ledgerSchemaHash, rows: prefixRows(2) },
        catalog: catalogReader(),
      }),
    ).resolves.toBeUndefined();
    await expect(
      validateCanonicalAdoptionProposal({
        proposal,
        expectedDatabaseIdentitySha256: "3".repeat(64),
        expectedCatalogSha256: proposal.catalogSha256,
        originalLedger: { schemaSha256: ledgerSchemaHash, rows: prefixRows(2) },
        catalog: catalogReader(),
      }),
    ).rejects.toThrow(/target identity is stale/);
    await expect(
      validateCanonicalAdoptionProposal({
        proposal,
        expectedDatabaseIdentitySha256: root,
        expectedCatalogSha256: proposal.catalogSha256,
        originalLedger: {
          schemaSha256: ledgerSchemaHash,
          rows: [
            { ...prefixRows(2)[0], hash: "0".repeat(64) },
            prefixRows(2)[1],
          ],
        },
        catalog: catalogReader(),
      }),
    ).rejects.toThrow(/hash mismatch/);
  });

  it("writes only the exact root-attested bytes once under the fixed artifact directory", async () => {
    const rows = prefixRows(2);
    const originalLedgerSchemaSha256 = ledgerSchemaHash;
    const originalLedgerSha256 = sha256(
      stableJson({ schemaSha256: originalLedgerSchemaSha256, rows }),
    );
    const attestation: AdoptionAttestation = {
      protocol: 1,
      databaseIdentitySha256: root,
      manifestSha256: CANONICAL_MANIFEST_SHA256,
      sourceCommit: RECOVERY_SOURCE,
      throughOrdinal: 1,
      originalLedgerSchemaSha256,
      originalLedgerSha256,
      originalRows: rows,
      catalogSha256: catalogHash,
      issuedBy: "root",
      issuedAt: "2026-10-26T12:00:00.000Z",
    };
    const grantSha256 = sha256(stableJson(attestation));
    const dir = await mkdtemp(resolve(tmpdir(), "canonical-adoption-test-"));
    tempPaths.push(dir);
    const written = await writeOnceAdoptionAttestation({
      webRoot: dir,
      attestation,
      rootGrantedSha256: grantSha256,
      expectedDatabaseIdentitySha256: root,
      expectedCatalogSha256: catalogHash,
    });
    expect(written.path).toContain(
      "/.work/canonical-attestations/attestation-",
    );
    expect(await readFile(written.path, "utf8")).toBe(
      `${stableJson(attestation)}\n`,
    );
    await expect(
      writeOnceAdoptionAttestation({
        webRoot: dir,
        attestation,
        rootGrantedSha256: grantSha256,
        expectedDatabaseIdentitySha256: root,
        expectedCatalogSha256: catalogHash,
      }),
    ).rejects.toThrow();
    expect(() =>
      validateRootAdoptionAttestation({
        attestation,
        rootGrantedSha256: "f".repeat(64),
        expectedDatabaseIdentitySha256: root,
        expectedCatalogSha256: catalogHash,
      }),
    ).toThrow(/exact root-granted digest/);
  });
});
