import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath } from "node:fs/promises";
import { isIP } from "node:net";
import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  captureSupplementalCatalog,
  type SupplementalCatalogInventory,
} from "./canonical-catalog-binding";
import {
  acquirePostgresJsReservedSession,
  assertLocalTargetUrl,
  type CanonicalSession,
  type DriverBudgets,
  type PostgresJsFactory,
  readPinnedBackendPid,
  type TransactionSession,
  withExplicitTransaction,
} from "./canonical-driver";
import { createCanonicalLedgerReaders } from "./canonical-ledger-reader";
import { CANONICAL_FILE_MANIFEST, stableJson } from "./canonical-protocol";
import {
  assertCanonicalReferenceRelationshipClosure,
  assertIndependentCanonicalReferenceRelationships,
  CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES,
  type CanonicalReferenceRelationshipInventory,
  canonicalReferenceRelationshipSha256,
  captureCanonicalReferenceRelationships,
} from "./canonical-reference-relationships";
import {
  P2_SOURCE_COMMIT,
  runtimeDatabaseIdentitySha256,
} from "./canonical-runtime-evidence";
import {
  assertCompleteCatalogV2,
  type CompleteCatalogInventoryV2,
  captureCompleteCatalog,
} from "./catalog";
import { CANONICAL_MIGRATIONS, sha256 } from "./manifest";

export const REFERENCE_FIXTURE_PURPOSE =
  "slowlane-metadata-prefix-relationship-fixture" as const;
export const REFERENCE_FIXTURE_PLAN_SHA256 =
  "fe49795bc26c48a900838264b9f7ec08483f51d039dde01066a6ad15150a3739" as const;
export const REFERENCE_FIXTURE_BASE_COMMIT =
  "2cd585f953f0ece5a73b8095004550f55f396dfd" as const;
export const REFERENCE_NATIVE_COLLECTOR_COMMIT =
  "714096ce604cead515df68f392733a3efe33282c" as const;
export const REFERENCE_NATIVE_RECEIPT_SHA256 =
  "92eaaedacece136a1f351685f0182803bb951044627afd46773801cb5072bfee" as const;
export const REFERENCE_TARGET = {
  host: "127.0.0.1",
  port: 55432,
  databaseName: "slowlane_metadata_prefix_relationships_20261026",
  role: "slowlane_test",
  databaseOwner: "slowlane_test",
  serverVersionNum: "180006",
  pgcryptoAvailableVersion: "1.4",
  plpgsqlVersion: "1.0",
} as const;
export const REFERENCE_FIXTURE_BUDGET_CAPS = {
  connectMs: 10_000,
  lockMs: 3_000,
  statementMs: 15_000,
  fileMs: 90_000,
  captureMs: 30_000,
  overallMs: 240_000,
  cleanupMs: 20_000,
} as const;
export const CANONICAL_UNIT_COUNT = 63 as const;
export const CANONICAL_UNIT_INVENTORY_SHA256 =
  "938f2d27a72cde13e003c56ed19172118f2680d16b23fa7efc4263f54dad98af" as const;
export const CANONICAL_UNIT_COUNTS_BY_FILE = [
  1, 1, 51, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
] as const;
export const FIXTURE_SOURCE_PATHS = [
  "apps/web/scripts/recovery/canonical-reference-relationships.ts",
  "apps/web/scripts/recovery/canonical-reference-relationships.test.ts",
  "apps/web/scripts/recovery/canonical-reference-fixture.ts",
  "apps/web/scripts/recovery/canonical-reference-fixture.test.ts",
  "apps/web/scripts/recovery/canonical-reference.postgres.integration.test.ts",
  "apps/web/scripts/recovery/vitest.canonical-reference.config.ts",
] as const;
export const FIXTURE_DEPENDENCY_PATHS = [
  "apps/web/scripts/recovery/canonical-catalog-binding.ts",
  "apps/web/scripts/recovery/canonical-driver.ts",
  "apps/web/scripts/recovery/canonical-ledger-reader.ts",
  "apps/web/scripts/recovery/canonical-protocol.ts",
  "apps/web/scripts/recovery/canonical-runtime-evidence.ts",
  "apps/web/scripts/recovery/canonical-grant.ts",
  "apps/web/scripts/recovery/canonical-installer.ts",
  "apps/web/scripts/recovery/catalog.ts",
  "apps/web/scripts/recovery/unsupported-semantics.ts",
  "apps/web/scripts/recovery/manifest.ts",
] as const;
const ARTIFACT_ROOT_RELATIVE =
  "apps/web/scripts/recovery/.work/canonical-runtime-relationship-evidence";
const FIXTURE_GRANT_ROOT_RELATIVE =
  "apps/web/scripts/recovery/.work/canonical-reference-relationship-grants";
const STATEMENT_BREAKPOINT = "--> statement-breakpoint";
const EMPTY_ORIGINAL_LEDGER_SHAPE_SHA256 = sha256(
  stableJson({
    protocol: 1,
    namespacePresent: false,
    shape: { namespace: [], relations: [], columns: [], constraints: [] },
  }),
);
const EXPECTED_CANONICAL_INPUTS = CANONICAL_FILE_MANIFEST.map((file) => ({
  ...file,
  path: `apps/web/drizzle/${file.filename}`,
}));

export type ReferenceFixtureBudgets = {
  connectMs: number;
  lockMs: number;
  statementMs: number;
  fileMs: number;
  captureMs: number;
  overallMs: number;
  cleanupMs: number;
};

export type ReferenceFixtureGrant = {
  protocol: 1;
  purpose: typeof REFERENCE_FIXTURE_PURPOSE;
  issuedBy: "root";
  runId: string;
  issuedAt: string;
  expiresAt: string;
  cleanupExpiresAt: string;
  sourceCommit: string;
  sourceFiles: Array<{ path: string; sha256: string }>;
  dependencyFiles: Array<{ path: string; sha256: string }>;
  relationshipQueryHashes: Array<{ name: string; sha256: string }>;
  planSha256: typeof REFERENCE_FIXTURE_PLAN_SHA256;
  p2CollectorCommit: typeof P2_SOURCE_COMMIT;
  nativeCollectorCommit: typeof REFERENCE_NATIVE_COLLECTOR_COMMIT;
  nativeReceiptSha256: typeof REFERENCE_NATIVE_RECEIPT_SHA256;
  canonicalInputs: Array<{ ordinal: number; filename: string; sha256: string }>;
  budgets: ReferenceFixtureBudgets;
  target: {
    host: typeof REFERENCE_TARGET.host;
    port: typeof REFERENCE_TARGET.port;
    databaseName: typeof REFERENCE_TARGET.databaseName;
    databaseOid: string;
    role: typeof REFERENCE_TARGET.role;
    databaseOwner: typeof REFERENCE_TARGET.databaseOwner;
    serverAddress: string;
    serverPort: number;
    serverVersionNum: typeof REFERENCE_TARGET.serverVersionNum;
    postmasterStart: string;
    serverIdentityAttestationSha256: string;
    emptyBaselineInventorySha256: string;
    emptyBaselineSupplementalSha256: string;
    emptyBaselineRelationshipsSha256: string;
    pgcryptoAvailableVersion: typeof REFERENCE_TARGET.pgcryptoAvailableVersion;
    plpgsqlVersion: typeof REFERENCE_TARGET.plpgsqlVersion;
  };
};

export type CanonicalStatementUnit = {
  globalOrdinal: number;
  fileOrdinal: number;
  filename: string;
  fileSha256: string;
  unitOrdinal: number;
  unitSha256: string;
  sql: string;
};

export type CanonicalInputBytes = {
  ordinal: number;
  filename: string;
  path: string;
  sha256: string;
  sql: string;
};

export type ReferenceFixtureRuntime = {
  repoRoot: string;
  webRoot: string;
  grant: ReferenceFixtureGrant;
  grantBytes: string;
  grantSha256: string;
  connectionString: string;
  factory: PostgresJsFactory;
  clock?: () => number;
  wallClock?: () => number;
};

export type ReferenceFixtureSummary = {
  runId: string;
  outcome: "observed-unreviewed";
  evidenceRoot: string;
  completedThroughOrdinal: number;
  captures: number;
  executedUnits: number;
  grantSha256: string;
  artifactIndexSha256: string;
};

function isValidServerAddress(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = value.split("/");
  if (parts.length < 1 || parts.length > 2) return false;
  const family = isIP(parts[0]);
  if (family === 0) return false;
  if (parts.length === 1) return true;
  if (!/^(0|[1-9][0-9]*)$/.test(parts[1])) return false;
  const prefix = Number(parts[1]);
  return prefix <= (family === 4 ? 32 : 128);
}

type Profile = {
  databaseOid: string;
  databaseName: string;
  sessionUser: string;
  role: string;
  databaseOwner: string;
  serverAddress: string;
  serverPort: number;
  serverVersionNum: string;
  postmasterStart: string;
  pgcryptoAvailableVersion: string;
  pgcryptoInstalledVersion: string | null;
  plpgsqlVersion: string;
};

type LedgerSnapshot = Awaited<
  ReturnType<
    ReturnType<typeof createCanonicalLedgerReaders>["readOriginalLedger"]
  >
>;

type ArtifactEntry = { path: string; sha256: string; bytes: number };

function fail(message: string): never {
  throw new Error(`Canonical prefix reference fixture HOLD: ${message}`);
}

function exactKeys(
  value: unknown,
  expected: readonly string[],
  label: string,
): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail(`${label} must be an object`);
  if (
    JSON.stringify(Object.keys(value).sort()) !==
    JSON.stringify([...expected].sort())
  )
    fail(`${label} has unknown or missing properties`);
}

function hash(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value))
    fail(`${label} must be a lowercase SHA-256 digest`);
}

function safeRunId(value: unknown): asserts value is string {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/.test(value) ||
    value === "." ||
    value === ".."
  )
    fail("run ID is malformed or unsafe");
}

function exactCanonicalInputs(
  value: unknown,
): asserts value is ReferenceFixtureGrant["canonicalInputs"] {
  if (
    !Array.isArray(value) ||
    value.length !== EXPECTED_CANONICAL_INPUTS.length
  )
    fail("root grant must pin exactly the immutable 13 canonical inputs");
  for (const [index, row] of value.entries()) {
    exactKeys(
      row,
      ["ordinal", "filename", "sha256"],
      `canonical input ${index}`,
    );
    const expected = EXPECTED_CANONICAL_INPUTS[index];
    if (
      row.ordinal !== expected.ordinal ||
      row.filename !== expected.filename ||
      row.sha256 !== expected.sha256
    )
      fail(
        `canonical input ${index} differs from the immutable 13-file manifest`,
      );
  }
}

export function canonicalStatementUnits(
  inputs: readonly CanonicalInputBytes[],
): CanonicalStatementUnit[] {
  if (inputs.length !== EXPECTED_CANONICAL_INPUTS.length)
    fail("statement inventory requires exactly 13 immutable canonical inputs");
  const result: CanonicalStatementUnit[] = [];
  for (const [index, input] of inputs.entries()) {
    const expected = EXPECTED_CANONICAL_INPUTS[index];
    if (
      input.ordinal !== index ||
      input.filename !== expected.filename ||
      input.path !== expected.path ||
      input.sha256 !== expected.sha256 ||
      sha256(input.sql) !== expected.sha256
    )
      fail(`canonical SQL input ${index} is not the exact hash-pinned file`);
    const statements = input.sql
      .split(STATEMENT_BREAKPOINT)
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    if (statements.length !== CANONICAL_UNIT_COUNTS_BY_FILE[index])
      fail(
        `canonical SQL input ${index} differs from observed native unit count`,
      );
    for (const [unitIndex, sql] of statements.entries()) {
      result.push({
        globalOrdinal: result.length + 1,
        fileOrdinal: index,
        filename: input.filename,
        fileSha256: input.sha256,
        unitOrdinal: unitIndex + 1,
        unitSha256: sha256(sql),
        sql,
      });
    }
  }
  if (result.length !== CANONICAL_UNIT_COUNT)
    fail(
      "canonical unit inventory differs from the 63-unit native observation",
    );
  if (canonicalUnitInventorySha256(result) !== CANONICAL_UNIT_INVENTORY_SHA256)
    fail(
      "canonical statement identities differ from the hash-pinned native 63-unit inventory",
    );
  return result;
}

export function canonicalUnitInventorySha256(
  units: readonly CanonicalStatementUnit[],
): string {
  return sha256(
    stableJson(
      units.map(
        ({
          globalOrdinal,
          fileOrdinal,
          filename,
          fileSha256,
          unitOrdinal,
          unitSha256,
        }) => ({
          globalOrdinal,
          fileOrdinal,
          filename,
          fileSha256,
          unitOrdinal,
          unitSha256,
        }),
      ),
    ),
  );
}

export function validateReferenceFixtureGrant(
  value: unknown,
  input: {
    now?: number;
    currentSourceCommit: string;
    currentSourceFiles: Array<{ path: string; sha256: string }>;
    currentDependencyFiles: Array<{ path: string; sha256: string }>;
  },
): asserts value is ReferenceFixtureGrant {
  exactKeys(
    value,
    [
      "protocol",
      "purpose",
      "issuedBy",
      "runId",
      "issuedAt",
      "expiresAt",
      "cleanupExpiresAt",
      "sourceCommit",
      "sourceFiles",
      "dependencyFiles",
      "relationshipQueryHashes",
      "planSha256",
      "p2CollectorCommit",
      "nativeCollectorCommit",
      "nativeReceiptSha256",
      "canonicalInputs",
      "budgets",
      "target",
    ],
    "root fixture grant",
  );
  const grant = value as ReferenceFixtureGrant;
  const now = input.now ?? Date.now();
  if (
    grant.protocol !== 1 ||
    grant.purpose !== REFERENCE_FIXTURE_PURPOSE ||
    grant.issuedBy !== "root" ||
    grant.planSha256 !== REFERENCE_FIXTURE_PLAN_SHA256 ||
    grant.p2CollectorCommit !== P2_SOURCE_COMMIT ||
    grant.nativeCollectorCommit !== REFERENCE_NATIVE_COLLECTOR_COMMIT ||
    grant.nativeReceiptSha256 !== REFERENCE_NATIVE_RECEIPT_SHA256
  )
    fail("root grant purpose, plan, or reviewed source prerequisites differ");
  safeRunId(grant.runId);
  if (
    typeof grant.issuedAt !== "string" ||
    typeof grant.expiresAt !== "string" ||
    typeof grant.cleanupExpiresAt !== "string"
  )
    fail("root grant timestamps are malformed");
  const issuedAt = Date.parse(grant.issuedAt);
  const expiresAt = Date.parse(grant.expiresAt);
  const cleanupExpiresAt = Date.parse(grant.cleanupExpiresAt);
  if (
    !Number.isFinite(issuedAt) ||
    !Number.isFinite(expiresAt) ||
    !Number.isFinite(cleanupExpiresAt) ||
    issuedAt > now ||
    expiresAt <= now ||
    cleanupExpiresAt <= expiresAt
  )
    fail("root grant is expired or has an invalid cleanup window");
  if (
    grant.sourceCommit !== input.currentSourceCommit ||
    stableJson(grant.sourceFiles) !== stableJson(input.currentSourceFiles)
  )
    fail("root grant is not bound to the clean exact source checkout");
  if (
    stableJson(grant.dependencyFiles) !==
    stableJson(input.currentDependencyFiles)
  )
    fail(
      "root grant inherited dependency hashes differ from exact loaded files",
    );
  const validatePathPins = (
    pins: Array<{ path: string; sha256: string }>,
    paths: readonly string[],
    label: string,
  ) => {
    if (
      !Array.isArray(pins) ||
      pins.length !== paths.length ||
      pins.some((pin, index) => pin.path !== paths[index])
    )
      fail(
        `root grant ${label} path set differs from the exact reviewed inventory`,
      );
    for (const [index, pin] of pins.entries()) {
      exactKeys(pin, ["path", "sha256"], `${label} ${index}`);
      hash(pin.sha256, `${label} ${index} hash`);
    }
  };
  validatePathPins(grant.sourceFiles, FIXTURE_SOURCE_PATHS, "source file");
  validatePathPins(
    grant.dependencyFiles,
    FIXTURE_DEPENDENCY_PATHS,
    "inherited dependency",
  );
  if (
    stableJson(grant.relationshipQueryHashes) !==
    stableJson(CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES)
  )
    fail("root grant relationship query hashes differ from fixed query source");
  exactCanonicalInputs(grant.canonicalInputs);
  exactKeys(
    grant.budgets,
    [
      "connectMs",
      "lockMs",
      "statementMs",
      "fileMs",
      "captureMs",
      "overallMs",
      "cleanupMs",
    ],
    "root fixture budgets",
  );
  for (const [key, cap] of Object.entries(REFERENCE_FIXTURE_BUDGET_CAPS)) {
    const budget = grant.budgets[key as keyof ReferenceFixtureBudgets];
    if (
      typeof budget !== "number" ||
      !Number.isSafeInteger(budget) ||
      budget <= 0 ||
      budget > cap
    )
      fail(`root fixture budget ${key} is invalid or exceeds its hard cap`);
  }
  exactKeys(
    grant.target,
    [
      "host",
      "port",
      "databaseName",
      "databaseOid",
      "role",
      "databaseOwner",
      "serverAddress",
      "serverPort",
      "serverVersionNum",
      "postmasterStart",
      "serverIdentityAttestationSha256",
      "emptyBaselineInventorySha256",
      "emptyBaselineSupplementalSha256",
      "emptyBaselineRelationshipsSha256",
      "pgcryptoAvailableVersion",
      "plpgsqlVersion",
    ],
    "root-attested fixture target",
  );
  if (
    grant.target.host !== REFERENCE_TARGET.host ||
    grant.target.port !== REFERENCE_TARGET.port ||
    grant.target.databaseName !== REFERENCE_TARGET.databaseName ||
    grant.target.role !== REFERENCE_TARGET.role ||
    grant.target.databaseOwner !== REFERENCE_TARGET.databaseOwner ||
    !isValidServerAddress(grant.target.serverAddress) ||
    !Number.isSafeInteger(grant.target.serverPort) ||
    grant.target.serverPort < 1 ||
    grant.target.serverPort > 65_535 ||
    grant.target.serverVersionNum !== REFERENCE_TARGET.serverVersionNum ||
    !/^[a-f0-9]{64}$/.test(grant.target.serverIdentityAttestationSha256) ||
    !/^[a-f0-9]{64}$/.test(grant.target.emptyBaselineInventorySha256) ||
    !/^[a-f0-9]{64}$/.test(grant.target.emptyBaselineSupplementalSha256) ||
    !/^[a-f0-9]{64}$/.test(grant.target.emptyBaselineRelationshipsSha256) ||
    grant.target.pgcryptoAvailableVersion !==
      REFERENCE_TARGET.pgcryptoAvailableVersion ||
    grant.target.plpgsqlVersion !== REFERENCE_TARGET.plpgsqlVersion
  )
    fail(
      "root-attested fixture target differs from the fixed local PG18 profile",
    );
  if (!/^[1-9][0-9]*$/.test(grant.target.databaseOid))
    fail("root-attested fixture database OID must be positive decimal text");
  const postmaster = Date.parse(grant.target.postmasterStart);
  if (!Number.isFinite(postmaster) || postmaster > now)
    fail("root-attested postmaster start time is malformed or in the future");
}

function expectedSourceFiles(
  repoRoot: string,
): Array<{ path: string; sha256: string }> {
  return FIXTURE_SOURCE_PATHS.map((path) => ({
    path,
    sha256: sha256(
      execFileSync("git", ["show", `HEAD:${path}`], {
        cwd: repoRoot,
        timeout: 5_000,
      }),
    ),
  }));
}

function expectedDependencyFiles(
  repoRoot: string,
): Array<{ path: string; sha256: string }> {
  return FIXTURE_DEPENDENCY_PATHS.map((path) => {
    const baseline = execFileSync(
      "git",
      ["show", `${REFERENCE_FIXTURE_BASE_COMMIT}:${path}`],
      { cwd: repoRoot, timeout: 5_000 },
    );
    const current = execFileSync("git", ["show", `HEAD:${path}`], {
      cwd: repoRoot,
      timeout: 5_000,
    });
    if (!current.equals(baseline))
      fail(
        `inherited dependency ${path} differs from the reviewed Stage A base`,
      );
    return { path, sha256: sha256(baseline) };
  });
}

function currentCommit(repoRoot: string): string {
  return execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 5_000,
  }).trim();
}

function requireCleanSource(repoRoot: string): string {
  const status = execFileSync(
    "git",
    ["status", "--porcelain", "--untracked-files=all"],
    { cwd: repoRoot, encoding: "utf8", timeout: 5_000 },
  );
  if (status !== "") fail("source checkout has tracked or untracked drift");
  const commit = currentCommit(repoRoot);
  execFileSync(
    "git",
    ["merge-base", "--is-ancestor", REFERENCE_FIXTURE_BASE_COMMIT, "HEAD"],
    { cwd: repoRoot, stdio: "ignore", timeout: 5_000 },
  );
  const committedPaths = execFileSync(
    "git",
    ["diff", "--name-only", `${REFERENCE_FIXTURE_BASE_COMMIT}...HEAD`],
    { cwd: repoRoot, encoding: "utf8", timeout: 5_000 },
  )
    .split("\n")
    .filter(Boolean);
  const allowedPaths = new Set<string>(FIXTURE_SOURCE_PATHS);
  const outOfScopePaths = committedPaths.filter(
    (path) => !allowedPaths.has(path),
  );
  if (outOfScopePaths.length !== 0)
    fail(
      `committed source changes exceed the six-file fixture scope: ${outOfScopePaths.join(", ")}`,
    );
  return commit;
}

export function validateReferenceFixturePreflight(input: {
  repoRoot: string;
  grant: ReferenceFixtureGrant;
  grantBytes: string;
  grantSha256: string;
  now?: number;
}): {
  sourceCommit: string;
  sourceFiles: Array<{ path: string; sha256: string }>;
  dependencyFiles: Array<{ path: string; sha256: string }>;
} {
  const sourceCommit = requireCleanSource(input.repoRoot);
  const sourceFiles = expectedSourceFiles(input.repoRoot);
  const dependencyFiles = expectedDependencyFiles(input.repoRoot);
  validateReferenceFixtureGrant(input.grant, {
    now: input.now,
    currentSourceCommit: sourceCommit,
    currentSourceFiles: sourceFiles,
    currentDependencyFiles: dependencyFiles,
  });
  hash(input.grantSha256, "root grant digest");
  let parsedGrant: unknown;
  try {
    parsedGrant = JSON.parse(input.grantBytes) as unknown;
  } catch {
    fail("root grant bytes are not valid JSON");
  }
  if (
    sha256(input.grantBytes) !== input.grantSha256 ||
    stableJson(parsedGrant) !== stableJson(input.grant)
  )
    fail(
      "root grant bytes differ from the reviewed grant digest or parsed grant",
    );
  return { sourceCommit, sourceFiles, dependencyFiles };
}

async function readCanonicalInputs(
  webRoot: string,
  deadlineAt: number,
  clock: () => number,
): Promise<CanonicalInputBytes[]> {
  const inputs: CanonicalInputBytes[] = [];
  for (const [
    index,
    [filename, expectedSha256],
  ] of CANONICAL_MIGRATIONS.entries()) {
    assertTimeRemaining(deadlineAt, clock, "canonical input verification");
    const remaining = Math.max(1, Math.floor(deadlineAt - clock()));
    const controller = new AbortController();
    const fileRead = readFile(resolve(webRoot, "drizzle", filename), {
      encoding: "utf8",
      signal: controller.signal,
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sql: string;
    try {
      sql = await Promise.race([
        fileRead,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            controller.abort();
            reject(new Error("canonical input verification deadline expired"));
          }, remaining);
        }),
      ]);
    } catch (error) {
      void fileRead.catch(() => undefined);
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
    const actualSha256 = sha256(sql);
    if (actualSha256 !== expectedSha256)
      fail(`canonical input ${filename} differs from its fixed SHA-256`);
    inputs.push({
      ordinal: index,
      filename,
      path: `apps/web/drizzle/${filename}`,
      sha256: actualSha256,
      sql,
    });
  }
  return inputs;
}

function assertGrantActive(
  grant: ReferenceFixtureGrant,
  wallClock: () => number,
): void {
  if (wallClock() >= Date.parse(grant.expiresAt))
    fail("root grant expired; stop all further fixture work");
}

function assertTimeRemaining(
  deadlineAt: number,
  clock: () => number,
  label: string,
): void {
  if (clock() >= deadlineAt) fail(`${label} deadline expired`);
}

function asRows(value: unknown, label: string): Array<Record<string, unknown>> {
  if (
    !Array.isArray(value) ||
    !value.every((row) => row && typeof row === "object" && !Array.isArray(row))
  )
    fail(`${label} query did not return row objects`);
  return value as Array<Record<string, unknown>>;
}

function assertTargetProfile(
  profile: Profile,
  grant: ReferenceFixtureGrant,
  throughOrdinal: number,
): void {
  const target = grant.target;
  if (
    profile.databaseOid !== target.databaseOid ||
    profile.databaseName !== target.databaseName ||
    profile.sessionUser !== target.role ||
    profile.role !== target.role ||
    profile.databaseOwner !== target.databaseOwner ||
    profile.serverAddress !== target.serverAddress ||
    profile.serverPort !== target.serverPort ||
    profile.serverVersionNum !== target.serverVersionNum ||
    profile.postmasterStart !== target.postmasterStart ||
    profile.pgcryptoAvailableVersion !== target.pgcryptoAvailableVersion ||
    profile.plpgsqlVersion !== target.plpgsqlVersion
  )
    fail(
      "live server/database identity differs from the independent root attestation",
    );
  const expectedPgcryptoVersion = throughOrdinal >= 9 ? "1.4" : null;
  if (profile.pgcryptoInstalledVersion !== expectedPgcryptoVersion)
    fail(
      `pgcrypto installed state is not truthful at prefix ${throughOrdinal}`,
    );
}

function parseProfile(
  targetRows: unknown,
  availabilityRows: unknown,
  extensionRows: unknown,
): Profile {
  const target = asRows(targetRows, "live target identity");
  const available = asRows(availabilityRows, "pgcrypto availability");
  const extensions = asRows(extensionRows, "installed extensions");
  if (target.length !== 1 || available.length !== 1)
    fail(
      "target identity or pgcrypto availability query returned unexpected row count",
    );
  exactKeys(
    target[0],
    [
      "database_oid",
      "database_name",
      "session_user",
      "role",
      "database_owner",
      "server_address",
      "server_port",
      "server_version_num",
      "postmaster_start",
    ],
    "live target identity row",
  );
  exactKeys(
    available[0],
    ["name", "default_version", "installed_version"],
    "pgcrypto availability row",
  );
  if (
    available[0].name !== "pgcrypto" ||
    available[0].default_version !== REFERENCE_TARGET.pgcryptoAvailableVersion
  )
    fail("pgcrypto availability differs from the root-attested version");
  const profileRows = extensions.map((row, index) => {
    exactKeys(
      row,
      ["name", "version", "schema"],
      `installed extension ${index}`,
    );
    return { name: row.name, version: row.version, schema: row.schema };
  });
  const byName = new Map(profileRows.map((row) => [row.name, row]));
  if (
    profileRows.length < 1 ||
    [...byName.keys()].some(
      (name) => !["plpgsql", "pgcrypto"].includes(String(name)),
    ) ||
    byName.get("plpgsql")?.version !== REFERENCE_TARGET.plpgsqlVersion ||
    byName.get("plpgsql")?.schema !== "pg_catalog" ||
    (byName.has("pgcrypto") &&
      (byName.get("pgcrypto")?.version !==
        REFERENCE_TARGET.pgcryptoAvailableVersion ||
        byName.get("pgcrypto")?.schema !== "public"))
  )
    fail("installed extensions differ from the fixed plpgsql/pgcrypto profile");
  if (
    [...byName.keys()].length !== profileRows.length ||
    profileRows.some((row) => !byName.has(row.name))
  )
    fail("installed extension inventory contains duplicate names");
  const installedPgcryptoVersion = byName.get("pgcrypto")?.version;
  const pgcryptoInstalledVersion =
    typeof installedPgcryptoVersion === "string"
      ? installedPgcryptoVersion
      : null;
  if (available[0].installed_version !== pgcryptoInstalledVersion)
    fail("pgcrypto availability and installed extension rows disagree");
  const databaseOid = String(target[0].database_oid ?? "");
  const serverPort = Number(target[0].server_port);
  const serverVersionNum = String(target[0].server_version_num ?? "");
  const postmasterStart = target[0].postmaster_start;
  if (
    !/^[1-9][0-9]*$/.test(databaseOid) ||
    !Number.isSafeInteger(serverPort) ||
    !/^\d+$/.test(serverVersionNum) ||
    typeof postmasterStart !== "string"
  )
    fail("live server identity values are malformed");
  return {
    databaseOid,
    databaseName: String(target[0].database_name ?? ""),
    sessionUser: String(target[0].session_user ?? ""),
    role: String(target[0].role ?? ""),
    databaseOwner: String(target[0].database_owner ?? ""),
    serverAddress: String(target[0].server_address ?? ""),
    serverPort,
    serverVersionNum,
    postmasterStart,
    pgcryptoAvailableVersion: String(available[0].default_version),
    pgcryptoInstalledVersion,
    plpgsqlVersion: String(byName.get("plpgsql")?.version ?? ""),
  };
}

const PROFILE_SQL = {
  target: `
    SELECT d.oid::text AS database_oid, current_database() AS database_name,
           session_user AS session_user, current_user AS role,
           pg_get_userbyid(d.datdba) AS database_owner,
           inet_server_addr()::text AS server_address,
           inet_server_port() AS server_port,
           current_setting('server_version_num') AS server_version_num,
           pg_postmaster_start_time()::text AS postmaster_start
      FROM pg_database d WHERE d.datname = current_database()
  `,
  availableExtension: `
    SELECT name, default_version, installed_version
      FROM pg_available_extensions WHERE name = 'pgcrypto'
  `,
  extensions: `
    SELECT e.extname AS name, e.extversion AS version, n.nspname AS schema
      FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
     ORDER BY e.extname
  `,
} as const;

function assertExtensionMembership(
  inventory: CompleteCatalogInventoryV2,
  throughOrdinal: number,
): void {
  const memberships = inventory.sections.extensionMembership;
  const expectedExtensions =
    throughOrdinal >= 9
      ? [
          { name: "pgcrypto", version: "1.4", schema: "public" },
          { name: "plpgsql", version: "1.0", schema: "pg_catalog" },
        ]
      : [{ name: "plpgsql", version: "1.0", schema: "pg_catalog" }];
  if (
    stableJson(inventory.sections.extensions) !== stableJson(expectedExtensions)
  )
    fail(`installed extension profile differs from prefix ${throughOrdinal}`);
  const allowedNames = new Set(expectedExtensions.map(({ name }) => name));
  const routineMembers = new Map<string, (typeof memberships)[number]>();
  for (const membership of memberships) {
    const expectedExtension = expectedExtensions.find(
      ({ name }) => name === membership.extension_name,
    );
    if (
      !expectedExtension ||
      membership.extension_version !== expectedExtension.version ||
      membership.extension_schema !== expectedExtension.schema
    )
      fail(
        `captured extension membership has an unexpected ${membership.extension_name} identity at prefix ${throughOrdinal}`,
      );
    if (membership.object_class === "pg_proc") {
      if (routineMembers.has(membership.object_oid))
        fail("extension routine membership repeats a routine OID");
      routineMembers.set(membership.object_oid, membership);
    }
    if (!allowedNames.has(membership.extension_name))
      fail(
        "extension membership names an extension outside the installed profile",
      );
  }
  for (const routine of inventory.sections.routines) {
    if (routine.schema === "pg_catalog") {
      const membership = routineMembers.get(String(routine.routine_oid));
      if (
        membership?.extension_name !== "plpgsql" ||
        membership?.object_schema !== routine.schema ||
        membership?.object_name !== routine.name
      )
        fail("catalog routine lacks exact root-profile extension membership");
    }
  }
  for (const membership of routineMembers.values()) {
    const routine = inventory.sections.routines.find(
      ({ routine_oid }) => String(routine_oid) === membership.object_oid,
    );
    if (
      !routine ||
      routine.schema !== membership.object_schema ||
      routine.name !== membership.object_name
    )
      fail("extension membership lacks its exact captured routine closure");
  }
}

function assertNoInstallerInfrastructure(
  inventory: CompleteCatalogInventoryV2,
  supplemental: SupplementalCatalogInventory,
): void {
  if (
    inventory.sections.drizzleInfrastructure.length !== 0 ||
    supplemental.namespaces.some((row) =>
      ["drizzle", "slowlane_install"].includes(String(row.name)),
    ) ||
    supplemental.relations.some((row) =>
      ["drizzle", "slowlane_install"].includes(String(row.schema)),
    )
  )
    fail(
      "target already contains the original Drizzle or installer infrastructure profile",
    );
}

function assertEmptyBaseline(
  inventory: CompleteCatalogInventoryV2,
  supplemental: SupplementalCatalogInventory,
  relationships: CanonicalReferenceRelationshipInventory,
  ledger: LedgerSnapshot,
  grant: ReferenceFixtureGrant,
): void {
  if (
    relationships.triggers.length !== 0 ||
    relationships.foreignKeys.length !== 0 ||
    relationships.dependencies.length !== 0 ||
    stableJson(inventory.sections.schemas.map((row) => row.name)) !==
      stableJson(["public"]) ||
    stableJson(supplemental.namespaces.map((row) => row.name).sort()) !==
      stableJson(["public"]) ||
    ledger.rows.length !== 0
  )
    fail(
      "target is not a genuine empty application database with no original ledger",
    );
  const expectedExtensionMembership = inventory.sections.extensionMembership;
  const rootProfileRoutineIds = new Set(
    expectedExtensionMembership
      .filter(
        (member) =>
          member.extension_name === "plpgsql" &&
          member.object_class === "pg_proc",
      )
      .map((member) => member.object_oid),
  );
  if (
    inventory.sections.extensions.length !== 1 ||
    inventory.sections.extensions[0].name !== "plpgsql" ||
    inventory.sections.extensions[0].version !== "1.0" ||
    inventory.sections.extensions[0].schema !== "pg_catalog" ||
    expectedExtensionMembership.some(
      (member) => member.extension_name !== "plpgsql",
    ) ||
    inventory.sections.routines.some(
      (routine) =>
        routine.schema !== "pg_catalog" ||
        !rootProfileRoutineIds.has(String(routine.routine_oid)),
    )
  )
    fail("empty target does not match the exact root-attested plpgsql closure");
  for (const [section, rows] of Object.entries(inventory.sections)) {
    if (
      section === "schemas" ||
      section === "extensions" ||
      section === "extensionMembership" ||
      section === "routines"
    )
      continue;
    if (!Array.isArray(rows) || rows.length !== 0)
      fail(`empty target contains application catalog objects in ${section}`);
  }
  if (
    sha256(stableJson(inventory)) !==
      grant.target.emptyBaselineInventorySha256 ||
    sha256(stableJson(supplemental)) !==
      grant.target.emptyBaselineSupplementalSha256 ||
    canonicalReferenceRelationshipSha256(relationships) !==
      grant.target.emptyBaselineRelationshipsSha256
  )
    fail(
      "empty target catalog closure differs from the root-attested baseline hashes",
    );
  for (const section of Object.keys(supplemental) as Array<
    keyof SupplementalCatalogInventory
  >) {
    if (
      section === "protocol" ||
      section === "target" ||
      section === "namespaces"
    )
      continue;
    const rows = supplemental[section];
    if (!Array.isArray(rows) || rows.length !== 0)
      fail(`empty target contains supplemental catalog objects in ${section}`);
  }
}

function transactionBudgets(
  grant: ReferenceFixtureGrant,
  cleanupRemainingMs: number,
): DriverBudgets {
  return {
    statementMs: grant.budgets.statementMs,
    inspectionMs: Math.min(grant.budgets.statementMs, grant.budgets.captureMs),
    cleanupMs: Math.max(
      1,
      Math.min(grant.budgets.cleanupMs, cleanupRemainingMs),
    ),
  };
}

function createObservedSession(
  session: CanonicalSession,
  transaction: Record<string, unknown>,
  wallClock: () => number,
): CanonicalSession {
  return {
    query(sql, parameters) {
      const boundary = /^\s*(BEGIN|COMMIT|ROLLBACK)\s*$/i
        .exec(sql)?.[1]
        ?.toUpperCase();
      const attempts = transaction.boundaryAttempts;
      const attempt = boundary
        ? {
            boundary,
            status: "dispatched",
            startedAt: new Date(wallClock()).toISOString(),
            acknowledgedAt: null as string | null,
            errorName: null as string | null,
          }
        : null;
      if (attempt && Array.isArray(attempts)) attempts.push(attempt);
      const pending = session.query(sql, parameters);
      return pending.then(
        (rows) => {
          if (/^\s*SELECT\s+pg_backend_pid\(\)\s+AS\s+pid\s*$/i.test(sql)) {
            const observed = Number(rows[0]?.pid);
            const pids = transaction.backendPids;
            if (Array.isArray(pids)) pids.push(observed);
          }
          if (attempt) {
            attempt.status = "acknowledged";
            attempt.acknowledgedAt = new Date(wallClock()).toISOString();
            transaction[`${boundary?.toLowerCase()}AcknowledgedAt`] =
              attempt.acknowledgedAt;
          }
          return rows;
        },
        (error: unknown) => {
          if (attempt) {
            attempt.status = "rejected-or-outcome-uncertain";
            attempt.errorName =
              error && typeof error === "object" && "name" in error
                ? String(error.name)
                : "QueryFailure";
          }
          throw error;
        },
      ) as CanonicalSession["query"] extends (...args: never[]) => infer R
        ? R
        : never;
    },
    release: () => session.release(),
    discard: () => session.discard(),
    cancelCurrent: () => session.cancelCurrent(),
  };
}

function assertTransactionPids(
  transaction: Record<string, unknown>,
  expectedPid: number,
): void {
  const pids = transaction.backendPids;
  if (
    !Array.isArray(pids) ||
    pids.length < 3 ||
    pids.some((pid) => pid !== expectedPid)
  )
    fail(
      "physical backend PID continuity was not established for a transaction",
    );
}

function artifactJson(value: unknown): string {
  return `${stableJson(value)}\n`;
}

function sha256Buffer(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function boundedWriteOnce(
  evidenceRoot: string,
  relativePath: string,
  content: string,
  deadlineAt: number,
  clock: () => number,
): Promise<ArtifactEntry> {
  if (
    relativePath.startsWith("/") ||
    relativePath
      .split("/")
      .some((part) => part === "" || part === "." || part === "..") ||
    relativePath.includes("\\")
  )
    fail("fixture artifact path is unsafe");
  assertTimeRemaining(deadlineAt, clock, "artifact write");
  const destination = resolve(evidenceRoot, ...relativePath.split("/"));
  const parent = resolve(destination, "..");
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const physicalParent = await realpath(parent);
  const physicalRoot = await realpath(evidenceRoot);
  const containment = relative(physicalRoot, physicalParent);
  if (
    containment === ".." ||
    containment.startsWith(`..${sep}`) ||
    isAbsolute(containment)
  )
    fail("fixture artifact path escaped its unique evidence directory");
  const controller = new AbortController();
  const remaining = Math.max(1, Math.floor(deadlineAt - clock()));
  const timer = setTimeout(() => controller.abort(), remaining);
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    handle = await open(destination, "wx", 0o600);
    const write = handle.writeFile(content, { signal: controller.signal });
    let writeTimer: ReturnType<typeof setTimeout> | undefined;
    const settled = await Promise.race([
      write.then(() => true),
      new Promise<false>((resolve) => {
        writeTimer = setTimeout(
          () => resolve(false),
          Math.max(1, Math.floor(deadlineAt - clock())),
        );
      }),
    ]);
    if (writeTimer) clearTimeout(writeTimer);
    if (!settled) {
      controller.abort();
      void write.catch(() => undefined);
      fail(
        "fixture artifact write did not settle before its absolute deadline",
      );
    }
    assertTimeRemaining(deadlineAt, clock, "artifact fsync");
    const sync = handle.sync();
    let syncTimer: ReturnType<typeof setTimeout> | undefined;
    const syncCompleted = await Promise.race([
      sync.then(() => true),
      new Promise<false>((resolve) => {
        syncTimer = setTimeout(
          () => resolve(false),
          Math.max(1, Math.floor(deadlineAt - clock())),
        );
      }),
    ]);
    if (syncTimer) clearTimeout(syncTimer);
    if (!syncCompleted) {
      void sync.catch(() => undefined);
      fail(
        "fixture artifact fsync did not settle before its absolute deadline",
      );
    }
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "EEXIST"
    )
      fail(`fixture artifact collision is forbidden: ${relativePath}`);
    throw error;
  } finally {
    clearTimeout(timer);
    if (handle) {
      const close = handle.close();
      let closeTimer: ReturnType<typeof setTimeout> | undefined;
      const closed = await Promise.race([
        close.then(() => true),
        new Promise<false>((resolve) => {
          closeTimer = setTimeout(
            () => resolve(false),
            Math.max(1, Math.floor(deadlineAt - clock())),
          );
        }),
      ]);
      if (closeTimer) clearTimeout(closeTimer);
      if (!closed) {
        void close.catch(() => undefined);
        fail(
          "fixture artifact handle close did not settle before its deadline",
        );
      }
    }
  }
  const bytes = Buffer.byteLength(content, "utf8");
  return { path: relativePath, sha256: sha256Buffer(content), bytes };
}

export const writeReferenceArtifactOnce = boundedWriteOnce;

async function makeEvidenceRoot(
  repoRoot: string,
  runId: string,
): Promise<string> {
  const physicalRepo = await realpath(repoRoot);
  const parent = resolve(physicalRepo, ARTIFACT_ROOT_RELATIVE);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const physicalParent = await realpath(parent);
  if (physicalParent !== parent)
    fail("fixture artifact root must not traverse symlinks");
  const root = resolve(parent, runId);
  await mkdir(root, { recursive: false, mode: 0o700 });
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    fail("fixture run directory is not a physical directory");
  return root;
}

async function boundedDiscard(
  session: CanonicalSession,
  cleanupDeadlineAt: number,
  clock: () => number,
): Promise<void> {
  const remaining = Math.floor(cleanupDeadlineAt - clock());
  if (remaining <= 0)
    fail("root-granted cleanup window expired before session discard");
  const operation = session.discard();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const completed = await Promise.race([
      operation.then(() => true),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), remaining);
      }),
    ]);
    if (!completed) {
      void operation.catch(() => undefined);
      fail(
        "dedicated postgres-js client discard did not settle within the cleanup grant",
      );
    }
    if (clock() >= cleanupDeadlineAt)
      fail(
        "dedicated postgres-js client discard completed after its shared cleanup deadline",
      );
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function makeLedgerQuery(
  transaction: TransactionSession,
  checkBeforeQuery?: () => void,
) {
  return async (sql: string, parameters: readonly unknown[] = []) => {
    checkBeforeQuery?.();
    return transaction.query(sql, parameters);
  };
}

export async function executeCanonicalFileTransaction(input: {
  session: CanonicalSession;
  grant: ReferenceFixtureGrant;
  expectedBackendPid: number;
  file: CanonicalInputBytes;
  units: readonly CanonicalStatementUnit[];
  deadlineAt: number;
  clock?: () => number;
  wallClock?: () => number;
  onTransaction?: (transaction: Record<string, unknown>) => void;
}): Promise<Record<string, unknown>> {
  const clock = input.clock ?? (() => performance.now());
  const wallClock = input.wallClock ?? (() => Date.now());
  const canonical = CANONICAL_FILE_MANIFEST[input.file.ordinal];
  if (
    !canonical ||
    canonical.filename !== input.file.filename ||
    canonical.sha256 !== input.file.sha256 ||
    sha256(input.file.sql) !== input.file.sha256 ||
    input.units.length !== CANONICAL_UNIT_COUNTS_BY_FILE[input.file.ordinal]
  )
    fail(
      "file transaction is not bound to an exact canonical input and unit count",
    );
  const expectedStatements = input.file.sql
    .split(STATEMENT_BREAKPOINT)
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0);
  const expectedGlobalStart = CANONICAL_UNIT_COUNTS_BY_FILE.slice(
    0,
    input.file.ordinal,
  ).reduce((total, count) => total + count, 0);
  for (const [index, unit] of input.units.entries()) {
    if (
      unit.fileOrdinal !== input.file.ordinal ||
      unit.filename !== input.file.filename ||
      unit.fileSha256 !== input.file.sha256 ||
      unit.unitOrdinal !== index + 1 ||
      unit.globalOrdinal !== expectedGlobalStart + index + 1 ||
      unit.sql !== expectedStatements[index] ||
      sha256(unit.sql) !== unit.unitSha256
    )
      fail(
        "file transaction unit identity or SQL hash differs from the fixed inventory",
      );
  }
  const overallDeadlineAt = input.deadlineAt;
  assertGrantActive(input.grant, wallClock);
  assertTimeRemaining(
    overallDeadlineAt,
    clock,
    `canonical file ${input.file.ordinal}`,
  );
  const transaction: Record<string, unknown> = {
    purpose: "canonical-file-execution",
    ordinal: input.file.ordinal,
    filename: input.file.filename,
    fileSha256: input.file.sha256,
    unitCount: input.units.length,
    backendPids: [],
    boundaryAttempts: [],
    unitAcknowledgements: [],
    executionAttempts: [],
    beginAcknowledgedAt: null,
    commitAcknowledgedAt: null,
    rollbackAcknowledgedAt: null,
  };
  input.onTransaction?.(transaction);
  const cleanupRemaining = Math.min(
    input.grant.budgets.cleanupMs,
    Date.parse(input.grant.cleanupExpiresAt) - wallClock(),
  );
  if (cleanupRemaining <= 0) fail("separate root cleanup window is expired");
  const budgets = transactionBudgets(input.grant, cleanupRemaining);
  await withExplicitTransaction({
    session: createObservedSession(input.session, transaction, wallClock),
    budgets,
    deadlineAt: overallDeadlineAt,
    clock,
    beforeCommit: () => {
      assertGrantActive(input.grant, wallClock);
      assertTimeRemaining(
        overallDeadlineAt,
        clock,
        `canonical file ${input.file.ordinal}`,
      );
    },
    work: async (tx) => {
      await tx.query("SELECT set_config('lock_timeout', $1, true)", [
        `${input.grant.budgets.lockMs}ms`,
      ]);
      for (const unit of input.units) {
        assertGrantActive(input.grant, wallClock);
        assertTimeRemaining(
          overallDeadlineAt,
          clock,
          `canonical file ${input.file.ordinal}`,
        );
        const startedAt = new Date(wallClock()).toISOString();
        const attempt: Record<string, unknown> = {
          globalOrdinal: unit.globalOrdinal,
          fileOrdinal: unit.fileOrdinal,
          filename: unit.filename,
          fileSha256: unit.fileSha256,
          unitOrdinal: unit.unitOrdinal,
          unitSha256: unit.unitSha256,
          startedAt,
          status: "dispatched",
          acknowledgedAt: null,
          errorName: null,
        };
        (transaction.executionAttempts as Array<Record<string, unknown>>).push(
          attempt,
        );
        try {
          await tx.query(unit.sql, []);
        } catch (error) {
          attempt.status = "rejected-or-outcome-uncertain";
          attempt.errorName =
            error && typeof error === "object" && "name" in error
              ? String(error.name)
              : "QueryFailure";
          throw error;
        }
        attempt.status = "acknowledged";
        attempt.acknowledgedAt = new Date(wallClock()).toISOString();
        (
          transaction.unitAcknowledgements as Array<Record<string, unknown>>
        ).push({
          globalOrdinal: unit.globalOrdinal,
          fileOrdinal: unit.fileOrdinal,
          filename: unit.filename,
          fileSha256: unit.fileSha256,
          unitOrdinal: unit.unitOrdinal,
          unitSha256: unit.unitSha256,
          startedAt,
          acknowledgedAt: attempt.acknowledgedAt,
        });
      }
    },
  });
  assertTransactionPids(transaction, input.expectedBackendPid);
  if (
    transaction.beginAcknowledgedAt === null ||
    transaction.commitAcknowledgedAt === null ||
    (transaction.unitAcknowledgements as unknown[]).length !==
      input.units.length
  )
    fail("file transaction lacks acknowledged BEGIN, all SQL units, or COMMIT");
  return transaction;
}

function isPositiveOid(value: string): boolean {
  return /^[1-9][0-9]*$/.test(value);
}

export async function runCanonicalReferenceFixture(
  input: ReferenceFixtureRuntime,
): Promise<ReferenceFixtureSummary> {
  const clock = input.clock ?? (() => performance.now());
  const wallClock = input.wallClock ?? (() => Date.now());
  const overallStarted = clock();
  const preflightWallStarted = wallClock();
  const { sourceCommit, sourceFiles, dependencyFiles } =
    validateReferenceFixturePreflight({
      repoRoot: input.repoRoot,
      grant: input.grant,
      grantBytes: input.grantBytes,
      grantSha256: input.grantSha256,
      now: preflightWallStarted,
    });
  assertLocalTargetUrl({
    connectionString: input.connectionString,
    role: REFERENCE_TARGET.role,
    databaseName: REFERENCE_TARGET.databaseName,
    host: `${REFERENCE_TARGET.host}:${REFERENCE_TARGET.port}`,
  });
  if (!isPositiveOid(input.grant.target.databaseOid))
    fail("root grant database OID is not positive");
  const grantExpiresAt = Date.parse(input.grant.expiresAt);
  const overallDeadlineAt = Math.min(
    overallStarted + input.grant.budgets.overallMs,
    overallStarted + Math.max(0, grantExpiresAt - preflightWallStarted),
  );
  const inputs = await readCanonicalInputs(
    input.webRoot,
    overallDeadlineAt,
    clock,
  );
  const units = canonicalStatementUnits(inputs);
  const cleanupExpiresAt = Date.parse(input.grant.cleanupExpiresAt);
  if (wallClock() >= grantExpiresAt)
    fail("root grant expired before fixture start");
  const evidenceRoot = await makeEvidenceRoot(
    input.repoRoot,
    input.grant.runId,
  );
  const artifactEntries: ArtifactEntry[] = [];
  const observed = {
    phase: "source-inputs",
    completedThroughOrdinal: -1,
    captures: 0,
    executedUnits: 0,
    backendPid: null as number | null,
    ledgerSchemaSha256: null as string | null,
    transactions: [] as Array<Record<string, unknown>>,
  };
  let session: CanonicalSession | null = null;
  let artifactDeadlineAt = overallDeadlineAt;
  let terminalFailure: unknown = null;
  let lastCapture: {
    inventory: CompleteCatalogInventoryV2;
    supplemental: SupplementalCatalogInventory;
    relationships: CanonicalReferenceRelationshipInventory;
    ledger: LedgerSnapshot;
    profile: Profile;
  } | null = null;
  const appendArtifact = async (
    path: string,
    value: unknown,
    deadlineOverride?: number,
  ) => {
    const entry = await boundedWriteOnce(
      evidenceRoot,
      path,
      artifactJson(value),
      deadlineOverride ?? Math.min(artifactDeadlineAt, overallDeadlineAt),
      clock,
    );
    artifactEntries.push(entry);
    return entry;
  };
  try {
    assertGrantActive(input.grant, wallClock);
    assertTimeRemaining(overallDeadlineAt, clock, "overall fixture");
    observed.phase = "preflight-complete";
    await appendArtifact("source-and-inputs.json", {
      evidenceClassification: "observed-unreviewed",
      purpose: REFERENCE_FIXTURE_PURPOSE,
      runId: input.grant.runId,
      planSha256: REFERENCE_FIXTURE_PLAN_SHA256,
      sourceCommit,
      sourceFiles,
      dependencyFiles,
      relationshipQueryHashes: CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES,
      grantSha256: input.grantSha256,
      p2CollectorCommit: P2_SOURCE_COMMIT,
      nativeCollectorCommit: REFERENCE_NATIVE_COLLECTOR_COMMIT,
      nativeReceiptSha256: REFERENCE_NATIVE_RECEIPT_SHA256,
      canonicalInputs: inputs.map(
        ({ ordinal, filename, path, sha256: digest }) => ({
          ordinal,
          filename,
          path,
          sha256: digest,
        }),
      ),
      splitMethod: "exact literal marker, trim each unit, discard empty units",
      canonicalUnitCount: units.length,
      canonicalUnits: units.map(
        ({
          globalOrdinal,
          fileOrdinal,
          filename,
          fileSha256,
          unitOrdinal,
          unitSha256,
        }) => ({
          globalOrdinal,
          fileOrdinal,
          filename,
          fileSha256,
          unitOrdinal,
          unitSha256,
        }),
      ),
      nativeUnitInventoryDigest: canonicalUnitInventorySha256(units),
      targetGrantDigest: input.grantSha256,
      emptyBaselinePrerequisite: {
        binding: "root-grant-provided-raw-catalog-hashes",
        collection:
          "separate-read-only-P2-and-supplemental-capture-before-grant-issuance",
        inventorySha256: input.grant.target.emptyBaselineInventorySha256,
        supplementalSha256: input.grant.target.emptyBaselineSupplementalSha256,
        relationshipsSha256:
          input.grant.target.emptyBaselineRelationshipsSha256,
        syntheticValuesAccepted: false,
      },
    });

    assertGrantActive(input.grant, wallClock);
    observed.phase = "connect";
    const activeSession = await acquirePostgresJsReservedSession({
      connectionString: input.connectionString,
      target: {
        role: REFERENCE_TARGET.role,
        databaseName: REFERENCE_TARGET.databaseName,
        host: `${REFERENCE_TARGET.host}:${REFERENCE_TARGET.port}`,
      },
      connectTimeoutMs: input.grant.budgets.connectMs,
      cleanupMs: input.grant.budgets.cleanupMs,
      verifiedPackageVersion: "3.4.9",
      factory: input.factory,
    });
    session = activeSession;
    const backendPid = await readPinnedBackendPid({
      session: activeSession,
      budgetMs: Math.min(
        input.grant.budgets.statementMs,
        input.grant.budgets.connectMs,
      ),
      cleanupMs: input.grant.budgets.cleanupMs,
    });
    observed.backendPid = backendPid;
    const readers = createCanonicalLedgerReaders({
      expectedOwner: input.grant.target.databaseOwner,
    });
    const transactionBudgetsAt = (clockLimit: number) => {
      const cleanupRemaining = Math.min(
        input.grant.budgets.cleanupMs,
        cleanupExpiresAt - wallClock(),
      );
      if (cleanupRemaining <= 0)
        fail("separate root cleanup window is expired");
      const budgets = transactionBudgets(input.grant, cleanupRemaining);
      return {
        budgets,
        deadlineAt: Math.min(clockLimit, overallDeadlineAt),
      };
    };
    const capturePrefix = async (throughOrdinal: number) => {
      assertGrantActive(input.grant, wallClock);
      assertTimeRemaining(overallDeadlineAt, clock, "overall fixture");
      const captureStarted = clock();
      const captureDeadlineAt = Math.min(
        captureStarted + input.grant.budgets.captureMs,
        overallDeadlineAt,
      );
      artifactDeadlineAt = captureDeadlineAt;
      observed.phase = `capture-${throughOrdinal}`;
      const transaction: Record<string, unknown> = {
        purpose: "read-only-prefix-capture",
        throughOrdinal,
        backendPids: [],
        boundaryAttempts: [],
        beginAcknowledgedAt: null,
        commitAcknowledgedAt: null,
        rollbackAcknowledgedAt: null,
      };
      observed.transactions.push(transaction);
      const observedSession = createObservedSession(
        activeSession,
        transaction,
        wallClock,
      );
      const bounded = transactionBudgetsAt(captureDeadlineAt);
      const assertCaptureLive = () => {
        assertGrantActive(input.grant, wallClock);
        assertTimeRemaining(
          captureDeadlineAt,
          clock,
          `prefix capture ${throughOrdinal}`,
        );
      };
      const captured = await withExplicitTransaction({
        session: observedSession,
        budgets: bounded.budgets,
        deadlineAt: bounded.deadlineAt,
        clock,
        beforeCommit: assertCaptureLive,
        work: async (tx) => {
          const query = makeLedgerQuery(tx, assertCaptureLive);
          await query("SELECT set_config('lock_timeout', $1, true)", [
            `${input.grant.budgets.lockMs}ms`,
          ]);
          const targetRows = await query(PROFILE_SQL.target);
          const availableRows = await query(PROFILE_SQL.availableExtension);
          const extensionRows = await query(PROFILE_SQL.extensions);
          const profile = parseProfile(
            targetRows,
            availableRows,
            extensionRows,
          );
          assertTargetProfile(profile, input.grant, throughOrdinal);
          const inventory = await captureCompleteCatalog(query);
          assertCompleteCatalogV2(inventory);
          const supplemental = await captureSupplementalCatalog(query);
          const relationships =
            await captureCanonicalReferenceRelationships(query);
          assertCanonicalReferenceRelationshipClosure(
            relationships,
            inventory,
            supplemental,
          );
          await assertIndependentCanonicalReferenceRelationships(
            query,
            relationships,
          );
          const ledger = await readers.readOriginalLedger(query);
          if (
            ledger.rows.length !== 0 ||
            ledger.schemaSha256 !== EMPTY_ORIGINAL_LEDGER_SHAPE_SHA256
          )
            fail(
              "original Drizzle ledger is not physically absent with zero rows",
            );
          if (
            observed.ledgerSchemaSha256 !== null &&
            ledger.schemaSha256 !== observed.ledgerSchemaSha256
          )
            fail(
              "original Drizzle absence shape drifted across captured prefixes",
            );
          if (observed.ledgerSchemaSha256 === null)
            observed.ledgerSchemaSha256 = ledger.schemaSha256;
          assertNoInstallerInfrastructure(inventory, supplemental);
          assertExtensionMembership(inventory, throughOrdinal);
          if (throughOrdinal === -1)
            assertEmptyBaseline(
              inventory,
              supplemental,
              relationships,
              ledger,
              input.grant,
            );
          return { inventory, supplemental, relationships, ledger, profile };
        },
      });
      assertTransactionPids(transaction, backendPid);
      const { inventory, supplemental, relationships, ledger, profile } =
        captured;
      const targetIdentity = {
        databaseName: profile.databaseName,
        databaseOid: profile.databaseOid,
        databaseOwner: profile.databaseOwner,
        role: profile.role,
        sessionUser: profile.sessionUser,
        clientHost: input.grant.target.host,
        clientPort: input.grant.target.port,
        serverAddress: profile.serverAddress,
        serverPort: profile.serverPort,
        serverVersionNum: profile.serverVersionNum,
        serverIdentityAttestationSha256:
          input.grant.target.serverIdentityAttestationSha256,
        databaseIdentitySha256: "",
      };
      targetIdentity.databaseIdentitySha256 =
        runtimeDatabaseIdentitySha256(targetIdentity);
      const targetIdentitySha256 = targetIdentity.databaseIdentitySha256;
      const inventorySha256 = sha256(stableJson(inventory));
      const supplementalSha256 = sha256(stableJson(supplemental));
      const relationshipsSha256 =
        canonicalReferenceRelationshipSha256(relationships);
      const ledgerSha256 = sha256(stableJson(ledger));
      const prefix = String(throughOrdinal);
      artifactDeadlineAt = Math.min(captureDeadlineAt, overallDeadlineAt);
      await appendArtifact(`catalog/${prefix}/inventory.json`, inventory);
      await appendArtifact(`catalog/${prefix}/supplemental.json`, supplemental);
      await appendArtifact(
        `catalog/${prefix}/relationships.json`,
        relationships,
      );
      await appendArtifact(`catalog/${prefix}/original-ledger-absence.json`, {
        evidenceClassification: "observed-unreviewed",
        namespacePresent: false,
        shapeSha256: ledger.schemaSha256,
        rowsSha256: sha256(stableJson(ledger.rows)),
        rowCount: ledger.rows.length,
        rows: ledger.rows,
      });
      const captureReceipt = {
        evidenceClassification: "observed-unreviewed",
        throughOrdinal,
        predecessorThroughOrdinal:
          throughOrdinal < 0 ? null : throughOrdinal - 1,
        sourceCommit,
        sourceFiles,
        dependencyFiles,
        relationshipQueryHashes: CANONICAL_REFERENCE_RELATIONSHIP_QUERY_HASHES,
        p2CollectorCommit: P2_SOURCE_COMMIT,
        nativeCollectorCommit: REFERENCE_NATIVE_COLLECTOR_COMMIT,
        nativeReceiptSha256: REFERENCE_NATIVE_RECEIPT_SHA256,
        grantSha256: input.grantSha256,
        targetIdentitySha256,
        inventorySha256,
        supplementalSha256,
        relationshipsSha256,
        originalLedgerSha256: ledgerSha256,
        canonicalInputInventorySha256: sha256(
          stableJson(
            inputs.map(({ ordinal, filename, path, sha256: digest }) => ({
              ordinal,
              filename,
              path,
              sha256: digest,
            })),
          ),
        ),
        canonicalUnitInventorySha256: canonicalUnitInventorySha256(units),
        emptyBaselinePrerequisite:
          throughOrdinal === -1
            ? {
                binding: "root-grant-provided-raw-catalog-hashes",
                collection:
                  "separate-read-only-P2-and-supplemental-capture-before-grant-issuance",
                inventorySha256:
                  input.grant.target.emptyBaselineInventorySha256,
                supplementalSha256:
                  input.grant.target.emptyBaselineSupplementalSha256,
                relationshipsSha256:
                  input.grant.target.emptyBaselineRelationshipsSha256,
              }
            : null,
        profile,
        transaction,
        reviewed: false,
        rootRatified: false,
      };
      await appendArtifact(`catalog/${prefix}/receipt.json`, captureReceipt);
      observed.captures += 1;
      observed.completedThroughOrdinal = throughOrdinal;
      lastCapture = {
        inventory,
        supplemental,
        relationships,
        ledger,
        profile,
      };
      return captureReceipt;
    };

    await capturePrefix(-1);
    for (const inputFile of inputs) {
      assertGrantActive(input.grant, wallClock);
      const fileStarted = clock();
      const fileDeadlineAt = Math.min(
        fileStarted + input.grant.budgets.fileMs,
        overallDeadlineAt,
      );
      artifactDeadlineAt = fileDeadlineAt;
      assertTimeRemaining(fileDeadlineAt, clock, "canonical file");
      const inputReadRemaining = Math.max(
        1,
        Math.floor(fileDeadlineAt - clock()),
      );
      const inputReadController = new AbortController();
      const inputRead = readFile(
        resolve(input.webRoot, "drizzle", inputFile.filename),
        { encoding: "utf8", signal: inputReadController.signal },
      );
      let inputReadTimer: ReturnType<typeof setTimeout> | undefined;
      let currentSql: string;
      try {
        currentSql = await Promise.race([
          inputRead,
          new Promise<never>((_, reject) => {
            inputReadTimer = setTimeout(() => {
              inputReadController.abort();
              reject(new Error("canonical file read deadline expired"));
            }, inputReadRemaining);
          }),
        ]);
      } catch (error) {
        void inputRead.catch(() => undefined);
        throw error;
      } finally {
        if (inputReadTimer) clearTimeout(inputReadTimer);
      }
      if (sha256(currentSql) !== inputFile.sha256)
        fail(
          `canonical file ${inputFile.filename} changed before its execution transaction`,
        );
      const unitsForFile = units.filter(
        (unit) => unit.fileOrdinal === inputFile.ordinal,
      );
      if (
        unitsForFile.length !== CANONICAL_UNIT_COUNTS_BY_FILE[inputFile.ordinal]
      )
        fail(
          `canonical file ${inputFile.filename} no longer binds to its fixed unit inventory`,
        );
      observed.phase = `execute-${inputFile.ordinal}`;
      const transaction = await executeCanonicalFileTransaction({
        session: activeSession,
        grant: input.grant,
        expectedBackendPid: backendPid,
        file: inputFile,
        units: unitsForFile,
        deadlineAt: fileDeadlineAt,
        clock,
        wallClock,
        onTransaction: (attempt) => observed.transactions.push(attempt),
      });
      observed.executedUnits += unitsForFile.length;
      await appendArtifact(`executions/${inputFile.ordinal}/receipt.json`, {
        evidenceClassification: "observed-unreviewed",
        status: "committed-and-acknowledged",
        transaction,
        reviewed: false,
        rootRatified: false,
      });
      await capturePrefix(inputFile.ordinal);
    }
    if (
      observed.completedThroughOrdinal !== CANONICAL_FILE_MANIFEST.length - 1 ||
      observed.captures !== CANONICAL_FILE_MANIFEST.length + 1 ||
      observed.executedUnits !== CANONICAL_UNIT_COUNT ||
      !lastCapture
    )
      fail(
        "fixture did not complete the exact empty plus thirteen-prefix observation set",
      );
  } catch (error) {
    terminalFailure = error;
  }

  let cleanupConfirmed = false;
  let cleanupFailure: unknown = null;
  const cleanupStartedAt = clock();
  const cleanupWallStartedAt = wallClock();
  const cleanupDeadlineAt = Math.min(
    cleanupStartedAt + input.grant.budgets.cleanupMs,
    cleanupStartedAt + Math.max(0, cleanupExpiresAt - cleanupWallStartedAt),
  );
  const cleanupRemainingMs = Math.max(0, cleanupDeadlineAt - cleanupStartedAt);
  const artifactReserveMs = Math.min(5_000, Math.floor(cleanupRemainingMs / 2));
  const discardDeadlineAt = cleanupDeadlineAt - artifactReserveMs;
  if (session) {
    try {
      await boundedDiscard(session, discardDeadlineAt, clock);
      cleanupConfirmed = true;
    } catch (error) {
      cleanupFailure = error;
    }
  } else {
    cleanupConfirmed = true;
  }

  artifactDeadlineAt = cleanupDeadlineAt;
  if (terminalFailure || cleanupFailure) {
    let artifactFailure: unknown = null;
    try {
      await appendArtifact(
        "failure.json",
        {
          evidenceClassification: "observed-unreviewed",
          outcome: "HOLD",
          phase: observed.phase,
          completedThroughOrdinal: observed.completedThroughOrdinal,
          captures: observed.captures,
          executedUnits: observed.executedUnits,
          backendPid: observed.backendPid,
          transactions: observed.transactions,
          cleanupConfirmed,
          errorName:
            terminalFailure &&
            typeof terminalFailure === "object" &&
            "name" in terminalFailure
              ? String(terminalFailure.name)
              : "FixtureFailure",
          errorMessage:
            terminalFailure instanceof Error
              ? terminalFailure.message
              : String(terminalFailure ?? "unknown fixture failure"),
          cleanupErrorName:
            cleanupFailure &&
            typeof cleanupFailure === "object" &&
            "name" in cleanupFailure
              ? String(cleanupFailure.name)
              : null,
          grantSha256: input.grantSha256,
        },
        cleanupDeadlineAt,
      );
    } catch (error) {
      artifactFailure = error;
    }
    if (!cleanupConfirmed)
      fail(
        `fixture failed and owned postgres-js session cleanup is uncertain${artifactFailure ? `; failure artifact also failed: ${artifactFailure instanceof Error ? artifactFailure.message : String(artifactFailure)}` : ""}`,
      );
    if (artifactFailure)
      fail(
        `fixture stopped at ${observed.phase}; terminal failure artifact could not be written: ${artifactFailure instanceof Error ? artifactFailure.message : String(artifactFailure)}`,
      );
    if (terminalFailure instanceof Error)
      fail(
        `fixture stopped at ${observed.phase}; no blind retry is permitted (${terminalFailure.name}: ${terminalFailure.message})`,
      );
    fail(`fixture stopped at ${observed.phase}; no blind retry is permitted`);
  }
  if (!cleanupConfirmed)
    fail("successful fixture did not confirm dedicated session discard");
  const terminalArtifact = await appendArtifact(
    "terminal.json",
    {
      evidenceClassification: "observed-unreviewed",
      outcome: "observed-unreviewed",
      runId: input.grant.runId,
      completedThroughOrdinal: observed.completedThroughOrdinal,
      captures: observed.captures,
      executedUnits: observed.executedUnits,
      backendPid: observed.backendPid,
      transactions: observed.transactions,
      cleanupConfirmed,
      reviewed: false,
      rootRatified: false,
    },
    cleanupDeadlineAt,
  );
  const indexArtifact = await appendArtifact(
    "artifact-index.json",
    {
      evidenceClassification: "observed-unreviewed",
      includesIndexItself: false,
      artifacts: artifactEntries,
      terminalArtifactSha256: terminalArtifact.sha256,
      reviewed: false,
      rootRatified: false,
    },
    cleanupDeadlineAt,
  );
  return {
    runId: input.grant.runId,
    outcome: "observed-unreviewed",
    evidenceRoot,
    completedThroughOrdinal: observed.completedThroughOrdinal,
    captures: observed.captures,
    executedUnits: observed.executedUnits,
    grantSha256: input.grantSha256,
    artifactIndexSha256: indexArtifact.sha256,
  };
}

export const referenceFixtureGrantPath = (
  webRoot: string,
  runId: string,
): string => {
  safeRunId(runId);
  return resolve(
    webRoot,
    FIXTURE_GRANT_ROOT_RELATIVE.replace("apps/web/", ""),
    `${runId}.json`,
  );
};
