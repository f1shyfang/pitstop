import { CANONICAL_MIGRATIONS, RECOVERY_SOURCE, sha256 } from "./manifest";

export const CANONICAL_PROTOCOL_VERSION = 1 as const;
export const CANONICAL_INSTALLER_SCHEMA = "slowlane_install" as const;
export const CANONICAL_LOCK_KEY = "slowlane:canonical-metadata:v1" as const;
export const RESERVED_PUBLISHING_0013 = "0013_publishing.sql" as const;

export type CanonicalFile = {
  ordinal: number;
  filename: string;
  sha256: string;
};

export const CANONICAL_FILE_MANIFEST: readonly CanonicalFile[] =
  CANONICAL_MIGRATIONS.map(([filename, hash], ordinal) => ({
    ordinal,
    filename,
    sha256: hash,
  }));

export const CANONICAL_MANIFEST_SHA256 = sha256(
  stableJson({
    protocol: CANONICAL_PROTOCOL_VERSION,
    source: RECOVERY_SOURCE,
    files: CANONICAL_FILE_MANIFEST,
  }),
);

export type AppliedExecution = {
  installationId: string;
  ordinal: number;
  filename: string;
  fileSha256: string;
  previousExecutionSha256: string | null;
  executionSha256: string;
  backendPid: number;
  committedAt: string;
};

export type InstallationLedger = {
  installationId: string;
  manifestSha256: string;
  origin: {
    kind: "fresh" | "adopted-prefix";
    throughOrdinal: number;
    attestationSha256: string | null;
    originalLedgerSha256: string | null;
  };
  executions: AppliedExecution[];
};

export type OriginalLedgerRow = {
  id: unknown;
  hash: unknown;
  createdAt: unknown;
};

export type OriginalLedgerSnapshot = {
  schemaSha256: string;
  rows: OriginalLedgerRow[];
};

export type AdoptionAttestation = {
  protocol: 1;
  databaseIdentitySha256: string;
  manifestSha256: string;
  sourceCommit: string;
  throughOrdinal: number;
  originalLedgerSchemaSha256: string;
  originalLedgerSha256: string;
  originalRows: Array<{
    id: string | number;
    hash: string;
    createdAt: string | null;
  }>;
  catalogSha256: string;
  issuedBy: "root";
  issuedAt: string;
};

export type ProspectiveBoundary = {
  canonicalThroughOrdinal: number;
  canonicalManifestSha256: string;
  canonicalChainSha256: string;
  adoptionAttestationSha256: string | null;
  prospectiveSourceSha256: string;
  prospectiveManifestSha256: string;
  catalogSha256: string;
  laterMigrations: Array<{
    ordinal: number;
    filename: string;
    sha256: string;
    previousSha256: string;
    rootReservationSha256: string;
  }>;
};

export function stableJson(value: unknown): string {
  return JSON.stringify(sortJson(value));
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime()))
      fail("invalid Date cannot be encoded");
    return value.toISOString();
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, sortJson(record[key])]),
    );
  }
  return value;
}

function isHash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function assertExactKeys(
  value: unknown,
  expected: readonly string[],
  label: string,
): void {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    fail(`${label} must be an object`);
  const actual = Object.keys(value as Record<string, unknown>).sort();
  if (JSON.stringify(actual) !== JSON.stringify([...expected].sort()))
    fail(`${label} has unknown or missing fields`);
}

function fail(message: string): never {
  throw new Error(`Canonical protocol rejected input: ${message}`);
}

export function executionRecordHash(
  record: Omit<AppliedExecution, "executionSha256">,
): string {
  return sha256(stableJson(record));
}

export function installationOriginHash(
  ledger: Pick<
    InstallationLedger,
    "installationId" | "manifestSha256" | "origin"
  >,
): string {
  return sha256(
    stableJson({
      installationId: ledger.installationId,
      manifestSha256: ledger.manifestSha256,
      origin: ledger.origin,
    }),
  );
}

export function validateExecutionLedger(ledger: InstallationLedger): {
  throughOrdinal: number;
  chainSha256: string;
} {
  if (!ledger || typeof ledger !== "object") fail("missing execution ledger");
  assertExactKeys(
    ledger,
    ["installationId", "manifestSha256", "origin", "executions"],
    "execution ledger",
  );
  assertExactKeys(
    ledger.origin,
    ["kind", "throughOrdinal", "attestationSha256", "originalLedgerSha256"],
    "installation origin",
  );
  if (!Array.isArray(ledger.executions))
    fail("execution ledger rows must be an array");
  if (
    !ledger.installationId ||
    ledger.manifestSha256 !== CANONICAL_MANIFEST_SHA256
  )
    fail("installation identity or canonical manifest differs");
  if (
    !Number.isInteger(ledger.origin.throughOrdinal) ||
    ledger.origin.throughOrdinal < -1 ||
    ledger.origin.throughOrdinal >= CANONICAL_FILE_MANIFEST.length
  )
    fail("origin ordinal is outside canonical range");
  if (
    ledger.origin.kind === "fresh" &&
    (ledger.origin.throughOrdinal !== -1 ||
      ledger.origin.attestationSha256 !== null ||
      !isHash(ledger.origin.originalLedgerSha256))
  )
    fail("fresh installation lacks its immutable original-ledger baseline");
  if (ledger.origin.kind === "adopted-prefix") {
    if (
      ledger.origin.throughOrdinal < 0 ||
      !isHash(ledger.origin.attestationSha256) ||
      !isHash(ledger.origin.originalLedgerSha256)
    )
      fail("adopted origin lacks exact attestation and original-ledger hashes");
  }
  const expectedFirst = ledger.origin.throughOrdinal + 1;
  let previousHash: string | null = installationOriginHash(ledger);
  for (let index = 0; index < ledger.executions.length; index += 1) {
    const row = ledger.executions[index];
    assertExactKeys(
      row,
      [
        "installationId",
        "ordinal",
        "filename",
        "fileSha256",
        "previousExecutionSha256",
        "executionSha256",
        "backendPid",
        "committedAt",
      ],
      "execution row",
    );
    const ordinal = expectedFirst + index;
    const canonical = CANONICAL_FILE_MANIFEST[ordinal];
    if (!canonical || row.ordinal !== ordinal)
      fail("execution rows are gapped, duplicated, or exceed canonical 0012");
    if (
      row.installationId !== ledger.installationId ||
      row.filename !== canonical.filename ||
      row.fileSha256 !== canonical.sha256
    )
      fail(`execution identity/hash mismatch at ordinal ${ordinal}`);
    if (row.previousExecutionSha256 !== previousHash)
      fail(`execution predecessor mismatch at ordinal ${ordinal}`);
    if (!Number.isInteger(row.backendPid) || row.backendPid <= 0)
      fail(`invalid backend PID at ordinal ${ordinal}`);
    if (!Number.isFinite(Date.parse(row.committedAt)))
      fail(`invalid server commit time at ordinal ${ordinal}`);
    const { executionSha256, ...unsigned } = row;
    const expectedHash = executionRecordHash(unsigned);
    if (executionSha256 !== expectedHash)
      fail(`execution record digest mismatch at ordinal ${ordinal}`);
    previousHash = executionSha256;
  }
  const lastExecution = ledger.executions.at(-1);
  const chainSha256 =
    previousHash ?? fail("execution chain has no origin anchor");
  return {
    throughOrdinal: lastExecution?.ordinal ?? ledger.origin.throughOrdinal,
    chainSha256,
  };
}

export function buildExecutionRecord(
  input: Omit<AppliedExecution, "executionSha256">,
): AppliedExecution {
  return { ...input, executionSha256: executionRecordHash(input) };
}

export function validateOriginalLedgerPrefix(
  snapshot: OriginalLedgerSnapshot,
  throughOrdinal: number,
): {
  normalizedRows: AdoptionAttestation["originalRows"];
  ledgerSha256: string;
} {
  assertExactKeys(
    snapshot,
    ["schemaSha256", "rows"],
    "original ledger snapshot",
  );
  const { rows } = snapshot;
  if (!isHash(snapshot.schemaSha256))
    fail("original ledger schema/order fingerprint is missing or malformed");
  if (
    !Number.isInteger(throughOrdinal) ||
    throughOrdinal < 0 ||
    throughOrdinal >= CANONICAL_FILE_MANIFEST.length
  )
    fail("adoption prefix must be a canonical ordinal from 0000 through 0012");
  if (rows.length !== throughOrdinal + 1)
    fail("original ledger row count does not match claimed prefix");
  const normalizedRows = rows.map((row, index) => {
    assertExactKeys(
      row,
      ["id", "hash", "createdAt"],
      `original ledger row ${index}`,
    );
    const canonical = CANONICAL_FILE_MANIFEST[index];
    if (!canonical || row.hash !== canonical.sha256)
      fail(`original ledger hash mismatch at ordinal ${index}`);
    if (
      !(
        typeof row.id === "string" ||
        (typeof row.id === "number" && Number.isFinite(row.id))
      )
    )
      fail(`invalid original ledger id at ordinal ${index}`);
    const createdAt =
      row.createdAt === null
        ? null
        : typeof row.createdAt === "number" &&
            Number.isSafeInteger(row.createdAt)
          ? String(row.createdAt)
          : typeof row.createdAt === "string" &&
              /^-?(0|[1-9][0-9]*)$/.test(row.createdAt)
            ? row.createdAt
            : fail(`invalid BIGINT epoch timestamp at ordinal ${index}`);
    return { id: row.id, hash: row.hash, createdAt };
  });
  const identities = new Set(
    normalizedRows.map((row) => `${typeof row.id}:${String(row.id)}`),
  );
  if (identities.size !== normalizedRows.length)
    fail("duplicate original ledger ids");
  return {
    normalizedRows,
    ledgerSha256: sha256(
      stableJson({ schemaSha256: snapshot.schemaSha256, rows: normalizedRows }),
    ),
  };
}

export function validateAdoptionAttestation(
  attestation: AdoptionAttestation,
  expected: {
    sha256: string;
    databaseIdentitySha256: string;
    catalogSha256: string;
  },
): void {
  assertExactKeys(
    attestation,
    [
      "protocol",
      "databaseIdentitySha256",
      "manifestSha256",
      "sourceCommit",
      "throughOrdinal",
      "originalLedgerSchemaSha256",
      "originalLedgerSha256",
      "originalRows",
      "catalogSha256",
      "issuedBy",
      "issuedAt",
    ],
    "adoption attestation",
  );
  for (let index = 0; index < attestation.originalRows.length; index += 1)
    assertExactKeys(
      attestation.originalRows[index],
      ["id", "hash", "createdAt"],
      `attestation row ${index}`,
    );
  if (
    !isHash(expected.sha256) ||
    sha256(stableJson(attestation)) !== expected.sha256
  )
    fail("attestation does not match the exact root-granted digest");
  if (
    attestation.protocol !== CANONICAL_PROTOCOL_VERSION ||
    attestation.issuedBy !== "root"
  )
    fail("attestation is not root-issued for this protocol");
  if (
    attestation.databaseIdentitySha256 !== expected.databaseIdentitySha256 ||
    attestation.catalogSha256 !== expected.catalogSha256
  )
    fail("attestation target or catalog is stale");
  if (
    attestation.manifestSha256 !== CANONICAL_MANIFEST_SHA256 ||
    attestation.sourceCommit !== RECOVERY_SOURCE
  )
    fail("attestation source/manifest differs");
  if (
    !isHash(attestation.originalLedgerSha256) ||
    !isHash(attestation.catalogSha256) ||
    !isHash(attestation.databaseIdentitySha256)
  )
    fail("attestation contains malformed hashes");
  if (!isHash(attestation.originalLedgerSchemaSha256))
    fail("attestation lacks the original ledger schema/order fingerprint");
  const prefix = validateOriginalLedgerPrefix(
    {
      schemaSha256: attestation.originalLedgerSchemaSha256,
      rows: attestation.originalRows.map((row) => ({
        id: row.id,
        hash: row.hash,
        createdAt: row.createdAt,
      })),
    },
    attestation.throughOrdinal,
  );
  if (prefix.ledgerSha256 !== attestation.originalLedgerSha256)
    fail("attestation original ledger digest is inconsistent");
  if (!Number.isFinite(Date.parse(attestation.issuedAt)))
    fail("attestation issue time is invalid");
}

export function validateProspectiveBoundary(
  boundary: ProspectiveBoundary,
  expected: {
    boundarySha256: string;
    canonicalLedger: InstallationLedger;
    catalogSha256: string;
    prospectiveSourceSha256: string;
    prospectiveManifestSha256: string;
    adoptionAttestationSha256: string | null;
  },
): void {
  assertExactKeys(
    boundary,
    [
      "canonicalThroughOrdinal",
      "canonicalManifestSha256",
      "canonicalChainSha256",
      "adoptionAttestationSha256",
      "prospectiveSourceSha256",
      "prospectiveManifestSha256",
      "catalogSha256",
      "laterMigrations",
    ],
    "prospective boundary",
  );
  if (
    !isHash(expected.boundarySha256) ||
    sha256(stableJson(boundary)) !== expected.boundarySha256
  )
    fail("boundary does not match the exact root-granted digest");
  const canonicalLedger = validateExecutionLedger(expected.canonicalLedger);
  if (boundary.canonicalThroughOrdinal !== CANONICAL_FILE_MANIFEST.length - 1)
    fail("canonical 0000–0012 chain is incomplete");
  if (boundary.canonicalManifestSha256 !== CANONICAL_MANIFEST_SHA256)
    fail("canonical lineage differs");
  if (
    canonicalLedger.throughOrdinal !== CANONICAL_FILE_MANIFEST.length - 1 ||
    boundary.canonicalChainSha256 !== canonicalLedger.chainSha256
  )
    fail("canonical execution/adoption origin chain differs");
  if (
    boundary.catalogSha256 !== expected.catalogSha256 ||
    boundary.prospectiveSourceSha256 !== expected.prospectiveSourceSha256 ||
    boundary.prospectiveManifestSha256 !== expected.prospectiveManifestSha256 ||
    boundary.adoptionAttestationSha256 !== expected.adoptionAttestationSha256
  )
    fail("prospective boundary evidence is stale or mismatched");
  if (
    ![
      boundary.catalogSha256,
      boundary.prospectiveSourceSha256,
      boundary.prospectiveManifestSha256,
    ].every(isHash)
  )
    fail("prospective boundary contains malformed hashes");
  let previousSha256 = boundary.canonicalChainSha256;
  let previousOrdinal = CANONICAL_FILE_MANIFEST.length - 1;
  for (const migration of boundary.laterMigrations) {
    assertExactKeys(
      migration,
      [
        "ordinal",
        "filename",
        "sha256",
        "previousSha256",
        "rootReservationSha256",
      ],
      "future migration reservation",
    );
    const expectedOrdinal = previousOrdinal === 12 ? 14 : previousOrdinal + 1;
    if (
      !Number.isInteger(migration.ordinal) ||
      migration.ordinal !== expectedOrdinal ||
      migration.ordinal === 13
    )
      fail(
        "later migration ordinal is reserved, repeated, gapped, or out of order",
      );
    if (
      migration.filename === RESERVED_PUBLISHING_0013 ||
      /^0013_/.test(migration.filename)
    )
      fail("reserved Publishing 0013 cannot cross the canonical boundary");
    if (
      !migration.filename.startsWith(
        `${String(migration.ordinal).padStart(4, "0")}_`,
      )
    )
      fail("future migration filename does not match its reserved ordinal");
    if (
      !isHash(migration.sha256) ||
      !isHash(migration.rootReservationSha256) ||
      migration.previousSha256 !== previousSha256
    )
      fail("later migration lacks a valid root reservation/hash chain");
    previousOrdinal = migration.ordinal;
    previousSha256 = migration.sha256;
  }
}
