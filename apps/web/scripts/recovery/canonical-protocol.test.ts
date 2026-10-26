import { describe, expect, it } from "vitest";
import {
  type AdoptionAttestation,
  buildExecutionRecord,
  CANONICAL_FILE_MANIFEST,
  CANONICAL_MANIFEST_SHA256,
  type InstallationLedger,
  installationOriginHash,
  stableJson,
  validateAdoptionAttestation,
  validateExecutionLedger,
  validateOriginalLedgerPrefix,
  validateProspectiveBoundary,
} from "./canonical-protocol";
import { RECOVERY_SOURCE, sha256 } from "./manifest";

function ledgerThrough(through: number): InstallationLedger {
  const installationId = "install-test-001";
  const executions = [];
  let previousExecutionSha256: string | null = installationOriginHash({
    installationId,
    manifestSha256: CANONICAL_MANIFEST_SHA256,
    origin: {
      kind: "fresh",
      throughOrdinal: -1,
      attestationSha256: null,
      originalLedgerSha256: "f".repeat(64),
    },
  });
  for (let ordinal = 0; ordinal <= through; ordinal += 1) {
    const file = CANONICAL_FILE_MANIFEST[ordinal];
    const execution = buildExecutionRecord({
      installationId,
      ordinal,
      filename: file.filename,
      fileSha256: file.sha256,
      previousExecutionSha256,
      backendPid: 22001,
      committedAt: `2026-10-26T00:00:${String(ordinal).padStart(2, "0")}.000Z`,
    });
    executions.push(execution);
    previousExecutionSha256 = execution.executionSha256;
  }
  return {
    installationId,
    manifestSha256: CANONICAL_MANIFEST_SHA256,
    origin: {
      kind: "fresh",
      throughOrdinal: -1,
      attestationSha256: null,
      originalLedgerSha256: "f".repeat(64),
    },
    executions,
  };
}

describe("canonical manifest and ledger protocol", () => {
  it("pins immutable names, hashes, and zero-based ordinals through 0012", () => {
    expect(CANONICAL_FILE_MANIFEST).toHaveLength(13);
    expect(CANONICAL_FILE_MANIFEST.map((file) => file.ordinal)).toEqual(
      Array.from({ length: 13 }, (_, index) => index),
    );
    expect(CANONICAL_FILE_MANIFEST.at(-1)?.filename).toBe(
      "0012_billing_resource_allocation_workspace_id_unique.sql",
    );
  });

  it("accepts an exact consecutive install and yields a deterministic chain digest", () => {
    const chain = validateExecutionLedger(ledgerThrough(2));
    expect(chain.throughOrdinal).toBe(2);
    expect(chain.chainSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(validateExecutionLedger(ledgerThrough(2))).toEqual(chain);
  });

  it.each([
    [
      "gap",
      (ledger: InstallationLedger) => {
        ledger.executions[1].ordinal = 2;
      },
    ],
    [
      "unknown hash",
      (ledger: InstallationLedger) => {
        ledger.executions[0].fileSha256 = "0".repeat(64);
      },
    ],
    [
      "tampered digest",
      (ledger: InstallationLedger) => {
        ledger.executions[0].executionSha256 = "0".repeat(64);
      },
    ],
    [
      "changed predecessor",
      (ledger: InstallationLedger) => {
        ledger.executions[1].previousExecutionSha256 = "0".repeat(64);
      },
    ],
    [
      "reserved ordinal 0013",
      (ledger: InstallationLedger) => {
        ledger.executions.push({
          ...ledger.executions[0],
          ordinal: 13,
          filename: "0013_publishing.sql",
        });
      },
    ],
  ])("rejects %s", (_name, mutate) => {
    const ledger = ledgerThrough(2);
    mutate(ledger);
    expect(() => validateExecutionLedger(ledger)).toThrow();
  });

  it("maps only an exact original prefix and preserves nullable and duplicate timestamps", () => {
    const rows = CANONICAL_FILE_MANIFEST.slice(0, 2).map((file, index) => ({
      id: index + 1,
      hash: file.sha256,
      createdAt: index === 0 ? null : "1580515200000",
    }));
    const schemaSha256 = "f".repeat(64);
    const prefix = validateOriginalLedgerPrefix({ schemaSha256, rows }, 1);
    expect(prefix.normalizedRows).toEqual(rows);
    expect(() =>
      validateOriginalLedgerPrefix({ schemaSha256, rows: [rows[0]] }, 1),
    ).toThrow(/row count/);
    expect(() =>
      validateOriginalLedgerPrefix(
        { schemaSha256, rows: [rows[0], { ...rows[1], hash: "0".repeat(64) }] },
        1,
      ),
    ).toThrow(/hash mismatch/);
  });

  it("preserves BIGINT epoch values exactly and rejects timestamp coercions", () => {
    const rows = CANONICAL_FILE_MANIFEST.slice(0, 2).map((file, index) => ({
      id: index + 1,
      hash: file.sha256,
      createdAt: index === 0 ? 9_007_199_254_740_991 : "9007199254740993123",
    }));
    const normalized = validateOriginalLedgerPrefix(
      { schemaSha256: "f".repeat(64), rows },
      1,
    ).normalizedRows;
    expect(normalized.map((row) => row.createdAt)).toEqual([
      "9007199254740991",
      "9007199254740993123",
    ]);
    expect(() =>
      validateOriginalLedgerPrefix(
        {
          schemaSha256: "f".repeat(64),
          rows: [
            { ...rows[0], createdAt: Number.MAX_SAFE_INTEGER + 1 },
            rows[1],
          ],
        },
        1,
      ),
    ).toThrow(/BIGINT epoch/);
    expect(() =>
      validateOriginalLedgerPrefix(
        {
          schemaSha256: "f".repeat(64),
          rows: [
            { ...rows[0], createdAt: "2020-01-01T00:00:00.000Z" },
            rows[1],
          ],
        },
        1,
      ),
    ).toThrow(/BIGINT epoch/);
  });

  it("accepts only an exact root-issued attestation bound to target, catalog, and original records", () => {
    const originalRows = CANONICAL_FILE_MANIFEST.slice(0, 2).map(
      (file, index) => ({
        id: index + 10,
        hash: file.sha256,
        createdAt: index ? "1580515200000" : null,
      }),
    );
    const originalLedgerSchemaSha256 = "f".repeat(64);
    const prefix = validateOriginalLedgerPrefix(
      { schemaSha256: originalLedgerSchemaSha256, rows: originalRows },
      1,
    );
    const attestation: AdoptionAttestation = {
      protocol: 1,
      databaseIdentitySha256: "1".repeat(64),
      manifestSha256: CANONICAL_MANIFEST_SHA256,
      sourceCommit: RECOVERY_SOURCE,
      throughOrdinal: 1,
      originalLedgerSchemaSha256,
      originalLedgerSha256: prefix.ledgerSha256,
      originalRows: prefix.normalizedRows,
      catalogSha256: "2".repeat(64),
      issuedBy: "root",
      issuedAt: "2026-10-26T12:00:00Z",
    };
    const grantHash = sha256(stableJson(attestation));
    expect(() =>
      validateAdoptionAttestation(attestation, {
        sha256: grantHash,
        databaseIdentitySha256: attestation.databaseIdentitySha256,
        catalogSha256: attestation.catalogSha256,
      }),
    ).not.toThrow();
    expect(() =>
      validateAdoptionAttestation(
        { ...attestation, catalogSha256: "3".repeat(64) },
        {
          sha256: grantHash,
          databaseIdentitySha256: attestation.databaseIdentitySha256,
          catalogSha256: "3".repeat(64),
        },
      ),
    ).toThrow(/exact root-granted digest/);
  });

  it("requires final canonical lineage and rejects reserved or unrooted future entries", () => {
    const canonicalLedger = ledgerThrough(12);
    const canonicalChainSha256 =
      validateExecutionLedger(canonicalLedger).chainSha256;
    const boundary = {
      canonicalThroughOrdinal: 12,
      canonicalManifestSha256: CANONICAL_MANIFEST_SHA256,
      canonicalChainSha256,
      adoptionAttestationSha256: null,
      prospectiveSourceSha256: "3".repeat(64),
      prospectiveManifestSha256: "4".repeat(64),
      catalogSha256: "5".repeat(64),
      laterMigrations: [],
    };
    expect(() =>
      validateProspectiveBoundary(boundary, {
        boundarySha256: sha256(stableJson(boundary)),
        canonicalLedger,
        catalogSha256: boundary.catalogSha256,
        prospectiveSourceSha256: boundary.prospectiveSourceSha256,
        prospectiveManifestSha256: boundary.prospectiveManifestSha256,
        adoptionAttestationSha256: null,
      }),
    ).not.toThrow();
    const future = {
      ...boundary,
      laterMigrations: [
        {
          ordinal: 14,
          filename: "0014_future.sql",
          sha256: "8".repeat(64),
          previousSha256: canonicalChainSha256,
          rootReservationSha256: "9".repeat(64),
        },
      ],
    };
    expect(() =>
      validateProspectiveBoundary(future, {
        boundarySha256: sha256(stableJson(future)),
        canonicalLedger,
        catalogSha256: boundary.catalogSha256,
        prospectiveSourceSha256: boundary.prospectiveSourceSha256,
        prospectiveManifestSha256: boundary.prospectiveManifestSha256,
        adoptionAttestationSha256: null,
      }),
    ).not.toThrow();
    const reserved = {
      ...boundary,
      laterMigrations: [
        {
          ordinal: 13,
          filename: "0013_publishing.sql",
          sha256: "6".repeat(64),
          previousSha256: CANONICAL_MANIFEST_SHA256,
          rootReservationSha256: "7".repeat(64),
        },
      ],
    };
    expect(() =>
      validateProspectiveBoundary(reserved, {
        boundarySha256: sha256(stableJson(reserved)),
        canonicalLedger,
        catalogSha256: boundary.catalogSha256,
        prospectiveSourceSha256: boundary.prospectiveSourceSha256,
        prospectiveManifestSha256: boundary.prospectiveManifestSha256,
        adoptionAttestationSha256: null,
      }),
    ).toThrow(/reserved/);
    const incomplete = { ...boundary, canonicalThroughOrdinal: 11 };
    expect(() =>
      validateProspectiveBoundary(incomplete, {
        boundarySha256: sha256(stableJson(incomplete)),
        canonicalLedger,
        catalogSha256: boundary.catalogSha256,
        prospectiveSourceSha256: boundary.prospectiveSourceSha256,
        prospectiveManifestSha256: boundary.prospectiveManifestSha256,
        adoptionAttestationSha256: null,
      }),
    ).toThrow(/incomplete/);
    expect(() =>
      validateProspectiveBoundary(
        { ...boundary, appliedAt: "2099-01-01" } as typeof boundary,
        {
          boundarySha256: sha256(
            stableJson({ ...boundary, appliedAt: "2099-01-01" }),
          ),
          canonicalLedger,
          catalogSha256: boundary.catalogSha256,
          prospectiveSourceSha256: boundary.prospectiveSourceSha256,
          prospectiveManifestSha256: boundary.prospectiveManifestSha256,
          adoptionAttestationSha256: null,
        },
      ),
    ).toThrow(/unknown or missing/);
  });
});
