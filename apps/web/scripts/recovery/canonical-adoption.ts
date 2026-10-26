import { mkdir, open, readFile, realpath } from "node:fs/promises";
import { basename, dirname, resolve, sep } from "node:path";
import type { CanonicalCatalogBinding } from "./canonical-installer";
import {
  type AdoptionAttestation,
  CANONICAL_MANIFEST_SHA256,
  type OriginalLedgerSnapshot,
  stableJson,
  validateAdoptionAttestation,
  validateOriginalLedgerPrefix,
} from "./canonical-protocol";
import { sha256 } from "./manifest";

export type AdoptionProposal = {
  formatVersion: 1;
  databaseIdentitySha256: string;
  throughOrdinal: number;
  manifestSha256: string;
  originalLedgerSchemaSha256: string;
  originalRows: AdoptionAttestation["originalRows"];
  originalLedgerSha256: string;
  catalogSha256: string;
  proposalSha256: string;
};

export type AdoptionCatalogReader = {
  binding: CanonicalCatalogBinding | null;
  query: (
    sql: string,
    parameters?: readonly unknown[],
  ) => Promise<Array<Record<string, unknown>>>;
};

function fail(message: string): never {
  throw new Error(`Canonical adoption rejected: ${message}`);
}

function assertHash(value: unknown, name: string): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
    fail(`${name} must be a lowercase SHA-256 digest`);
}

function assertExactKeys(
  value: unknown,
  keys: readonly string[],
  label: string,
): void {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    fail(`${label} must be an object`);
  const actual = Object.keys(value as Record<string, unknown>).sort();
  if (JSON.stringify(actual) !== JSON.stringify([...keys].sort()))
    fail(`${label} has unknown or missing fields`);
}

function requireBinding(
  binding: CanonicalCatalogBinding | null,
): CanonicalCatalogBinding {
  if (!binding) fail("complete P2 catalog binding is unavailable");
  return binding;
}

export async function proposeCanonicalAdoption(input: {
  databaseIdentitySha256: string;
  throughOrdinal: number;
  originalLedger: OriginalLedgerSnapshot;
  catalog: AdoptionCatalogReader;
}): Promise<AdoptionProposal> {
  assertHash(input.databaseIdentitySha256, "database identity");
  const binding = requireBinding(input.catalog.binding);
  const prefix = validateOriginalLedgerPrefix(
    input.originalLedger,
    input.throughOrdinal,
  );
  const inventory = await binding.captureCompleteCatalog(input.catalog.query);
  if (inventory?.formatVersion !== 2)
    fail("complete CatalogInventoryV2 evidence is missing");
  binding.assertCompleteCatalogV2(inventory);
  binding.assertInstallerInfrastructure(inventory, false);
  binding.assertCanonicalPrefix(inventory, input.throughOrdinal);
  const catalogSha256 = sha256(stableJson(inventory));
  const base = {
    formatVersion: 1 as const,
    databaseIdentitySha256: input.databaseIdentitySha256,
    throughOrdinal: input.throughOrdinal,
    manifestSha256: CANONICAL_MANIFEST_SHA256,
    originalLedgerSchemaSha256: input.originalLedger.schemaSha256,
    originalRows: prefix.normalizedRows,
    originalLedgerSha256: prefix.ledgerSha256,
    catalogSha256,
  };
  return { ...base, proposalSha256: sha256(stableJson(base)) };
}

export async function validateCanonicalAdoptionProposal(input: {
  proposal: AdoptionProposal;
  expectedDatabaseIdentitySha256: string;
  expectedCatalogSha256: string;
  originalLedger: OriginalLedgerSnapshot;
  catalog: AdoptionCatalogReader;
}): Promise<void> {
  const binding = requireBinding(input.catalog.binding);
  assertExactKeys(
    input.proposal,
    [
      "formatVersion",
      "databaseIdentitySha256",
      "throughOrdinal",
      "manifestSha256",
      "originalLedgerSchemaSha256",
      "originalRows",
      "originalLedgerSha256",
      "catalogSha256",
      "proposalSha256",
    ],
    "adoption proposal",
  );
  const { proposalSha256, ...base } = input.proposal;
  assertHash(proposalSha256, "proposal digest");
  if (sha256(stableJson(base)) !== proposalSha256)
    fail("proposal digest is corrupt");
  if (
    input.proposal.databaseIdentitySha256 !==
    input.expectedDatabaseIdentitySha256
  )
    fail("proposal target identity is stale");
  if (input.proposal.catalogSha256 !== input.expectedCatalogSha256)
    fail("proposal catalog digest is stale");
  if (input.proposal.manifestSha256 !== CANONICAL_MANIFEST_SHA256)
    fail("proposal canonical manifest differs");
  const ledger = validateOriginalLedgerPrefix(
    input.originalLedger,
    input.proposal.throughOrdinal,
  );
  if (ledger.ledgerSha256 !== input.proposal.originalLedgerSha256)
    fail("original ledger changed after proposal");
  const inventory = await binding.captureCompleteCatalog(input.catalog.query);
  binding.assertCompleteCatalogV2(inventory);
  binding.assertInstallerInfrastructure(inventory, false);
  binding.assertCanonicalPrefix(inventory, input.proposal.throughOrdinal);
  if (sha256(stableJson(inventory)) !== input.proposal.catalogSha256)
    fail("catalog changed after proposal");
}

export function validateRootAdoptionAttestation(input: {
  attestation: AdoptionAttestation;
  rootGrantedSha256: string;
  expectedDatabaseIdentitySha256: string;
  expectedCatalogSha256: string;
}): void {
  validateAdoptionAttestation(input.attestation, {
    sha256: input.rootGrantedSha256,
    databaseIdentitySha256: input.expectedDatabaseIdentitySha256,
    catalogSha256: input.expectedCatalogSha256,
  });
}

export async function writeOnceAdoptionAttestation(input: {
  webRoot: string;
  attestation: AdoptionAttestation;
  rootGrantedSha256: string;
  expectedDatabaseIdentitySha256: string;
  expectedCatalogSha256: string;
}): Promise<{ path: string; sha256: string }> {
  validateRootAdoptionAttestation(input);
  const webRoot = resolve(input.webRoot);
  const artifactDir = resolve(webRoot, ".work", "canonical-attestations");
  if (!artifactDir.startsWith(`${webRoot}${sep}`))
    fail("artifact directory escaped the web root");
  await mkdir(artifactDir, { recursive: true, mode: 0o700 });
  const realRoot = await realpath(webRoot);
  const realArtifactDir = await realpath(artifactDir);
  if (!realArtifactDir.startsWith(`${realRoot}${sep}`))
    fail("artifact directory resolves outside the web root");
  const artifactName = `attestation-${input.rootGrantedSha256}.json`;
  if (basename(artifactName) !== artifactName)
    fail("derived artifact name is invalid");
  const target = resolve(realArtifactDir, artifactName);
  if (dirname(target) !== realArtifactDir)
    fail("artifact path escaped its immutable directory");
  const bytes = `${stableJson(input.attestation)}\n`;
  const handle = await open(target, "wx", 0o600);
  try {
    await handle.writeFile(bytes, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  const persisted = await readFile(target, "utf8");
  if (persisted !== bytes)
    fail("persisted attestation differs from the authorized bytes");
  return { path: target, sha256: sha256(stableJson(input.attestation)) };
}
