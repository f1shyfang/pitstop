import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { isIP } from "node:net";
import { dirname, relative, resolve, sep } from "node:path";
import {
  captureSupplementalCatalog,
  type SupplementalCatalogInventory,
} from "./canonical-catalog-binding";
import {
  acquirePostgresJsReservedSession,
  assertLocalTargetUrl,
  type CancelableQuery,
  type CanonicalSession,
  PINNED_POSTGRES_JS_VERSION,
  type PostgresJsFactory,
} from "./canonical-driver";
import { createCanonicalLedgerReaders } from "./canonical-ledger-reader";
import {
  CANONICAL_FILE_MANIFEST,
  CANONICAL_MANIFEST_SHA256,
  stableJson,
} from "./canonical-protocol";
import {
  canonicalStatementUnits,
  canonicalUnitInventorySha256,
} from "./canonical-reference-fixture";
import {
  assertCanonicalReferenceRelationshipClosure,
  type CanonicalReferenceRelationshipInventory,
  canonicalReferenceRelationshipSha256,
  captureCanonicalReferenceRelationships,
} from "./canonical-reference-relationships";
import {
  observeRuntimeSource,
  RUNTIME_BINDING_PATHS,
  type RuntimeSourceObservation,
} from "./canonical-runtime-evidence";
import type { CompleteCatalogInventoryV2 } from "./catalog";
import { assertCompleteCatalogV2, captureCompleteCatalog } from "./catalog";
import { CANONICAL_MIGRATIONS, INHERITED_METADATA_SHA256 } from "./manifest";

export const WHOLEFILE_FIXTURE_PLAN_SHA256 =
  "14572a2f35d4534812c0ce37fd6ca9857de4c2b7570b031363fdfcfd3577690b" as const;
export const WHOLEFILE_CONSTRUCTION_PURPOSE =
  "slowlane-metadata-wholefile-prefix-construction" as const;
export const WHOLEFILE_TRIAL_PURPOSE =
  "slowlane-metadata-wholefile-rollback-observation" as const;
export const WHOLEFILE_CONTROL_PURPOSE =
  "slowlane-metadata-wholefile-negative-control" as const;
export const WHOLEFILE_RUN_ENABLE_VALUE =
  "run-root-issued-wholefile-phase" as const;

export const WHOLEFILE_TARGET_PROFILE = Object.freeze({
  clientHost: "127.0.0.1",
  clientPort: 55432,
  role: "slowlane_test",
  databaseOwner: "slowlane_test",
  serverVersionNum: "180006",
  plpgsqlVersion: "1.0",
  pgcryptoVersion: "1.4",
  postgresVersion: "3.4.9",
  drizzleKitVersion: "0.31.11",
  drizzleOrmVersion: "0.44.7",
  nodeVersion: "24.22.1",
  pnpmVersion: "12.14.0",
});

export const WHOLEFILE_TARGETS = Object.freeze(
  [
    ...Array.from({ length: 13 }, (_, candidateOrdinal) => ({
      targetId: `candidate-${String(candidateOrdinal).padStart(2, "0")}`,
      kind: "candidate" as const,
      databaseName: `slowlane_metadata_wholefile_20261026_${String(candidateOrdinal).padStart(2, "0")}`,
      candidateOrdinal,
      predecessorThroughOrdinal: candidateOrdinal - 1,
      constructionFileCount: candidateOrdinal,
    })),
    {
      targetId: "control-post-file-error-0002",
      kind: "control" as const,
      controlKind: "post-file-error-0002" as const,
      databaseName: "slowlane_metadata_wholefile_error_20261026_02",
      candidateOrdinal: 2,
      predecessorThroughOrdinal: 1,
      constructionFileCount: 2,
    },
    {
      targetId: "control-pgcrypto-present-before-0009",
      kind: "control" as const,
      controlKind: "pgcrypto-present-before-0009" as const,
      databaseName: "slowlane_metadata_wholefile_extension_20261026_09",
      candidateOrdinal: 9,
      predecessorThroughOrdinal: 8,
      constructionFileCount: 9,
    },
  ].map((target) => Object.freeze(target)),
);

export const WHOLEFILE_BUDGET_CAPS = Object.freeze({
  connectMs: 10_000,
  lockMs: 3_000,
  statementMs: 90_000,
  fileMs: 90_000,
  captureMs: 30_000,
  artifactMs: 10_000,
  constructionOverallMs: 600_000,
  trialOverallMs: 180_000,
  cleanupMs: 20_000,
});
const WHOLEFILE_CLEANUP_DISCARD_RESERVE_MS = 4_000;
const WHOLEFILE_CLEANUP_TERMINAL_RESERVE_MS = 1_000;

export const WHOLEFILE_UNIT_COUNT = 63 as const;
export const WHOLEFILE_UNIT_INVENTORY_SHA256 =
  "938f2d27a72cde13e003c56ed19172118f2680d16b23fa7efc4263f54dad98af" as const;
export const WHOLEFILE_UNIT_COUNTS_BY_FILE = Object.freeze([
  1, 1, 51, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
] as const);

export const WHOLEFILE_SOURCE_PATHS = Object.freeze([
  "apps/web/scripts/recovery/canonical-wholefile-fixture.ts",
  "apps/web/scripts/recovery/canonical-wholefile-fixture.test.ts",
  "apps/web/scripts/recovery/canonical-wholefile.postgres.integration.test.ts",
  "apps/web/scripts/recovery/vitest.canonical-wholefile.config.ts",
] as const);

export const WHOLEFILE_EXTRA_DEPENDENCY_PATHS = Object.freeze([
  "apps/web/scripts/recovery/canonical-reference-fixture.ts",
  "apps/web/scripts/recovery/canonical-reference-relationships.ts",
  "apps/web/scripts/recovery/canonical-installer.ts",
  "apps/web/scripts/recovery/canonical-driver.ts",
  "apps/web/scripts/recovery/canonical-catalog-binding.ts",
  "apps/web/scripts/recovery/canonical-ledger-reader.ts",
  "apps/web/scripts/recovery/canonical-protocol.ts",
  "apps/web/scripts/recovery/canonical-runtime-evidence.ts",
  "apps/web/scripts/recovery/catalog.ts",
  "apps/web/scripts/recovery/unsupported-semantics.ts",
  "apps/web/scripts/recovery/manifest.ts",
  "pnpm-lock.yaml",
] as const);
export const WHOLEFILE_INHERITED_INPUTS = Object.freeze(
  Object.entries(INHERITED_METADATA_SHA256).map(([path, digest]) =>
    Object.freeze({ path: `apps/web/drizzle/${path}`, sha256: digest }),
  ),
);

export const WHOLEFILE_REVIEW_TABLE = Object.freeze(
  CANONICAL_FILE_MANIFEST.map((file, ordinal) =>
    Object.freeze({
      ordinal,
      filename: file.filename,
      sha256: file.sha256,
      evidenceClass: "source-bound-static-finding-review-required" as const,
      transactionControl: "no-top-level-transaction-boundary" as const,
      sequenceEffect: "no-sequence-allocation-or-mutation" as const,
      concurrentOrNontransactionalDdl: false,
      topLevelDataMutation: false,
      extensionOperation:
        ordinal === 9 ? "CREATE EXTENSION pgcrypto" : ("none" as const),
      staticReviewIsAdmission: false as const,
    }),
  ),
);

export type WholefileControlKind =
  | "post-file-error-0002"
  | "pgcrypto-present-before-0009";
export type WholefileTarget = (typeof WHOLEFILE_TARGETS)[number];
export type WholefileBudgets = {
  connectMs: number;
  lockMs: number;
  statementMs: number;
  fileMs: number;
  captureMs: number;
  artifactMs: number;
  overallMs: number;
  cleanupMs: number;
};

export type WholefileBaseline = {
  catalogSha256: string;
  supplementalSha256: string;
  relationshipsSha256: string;
  originalLedgerSha256: string;
  installationLedgerSha256: string;
  tablesSha256: string;
  rowCountsSha256: string;
  sequencesSha256: string;
};

export type WholefileExtensionProvenance = {
  extensionName: "pgcrypto";
  version: "1.4";
  schema: "public";
  extensionControlFileSha256: string;
  installationScriptSha256: string;
  binaryPackageSha256: string;
  privilegeReviewId: string;
  privilegeProfile: {
    roleIsSuperuser: boolean;
    databaseCreate: boolean;
    extensionRequiresSuperuser: boolean;
    extensionTrusted: boolean;
    extensionRequires: string[];
  };
};

type WholefileGrantCommon = {
  protocol: 1;
  issuedBy: "root";
  runId: string;
  issuedAt: string;
  expiresAt: string;
  cleanupExpiresAt: string;
  planSha256: typeof WHOLEFILE_FIXTURE_PLAN_SHA256;
  stageBRootReceiptSha256: string;
  sourceCommit: string;
  sourceTreeSha256: string;
  sourceFiles: Array<{ path: string; sha256: string }>;
  dependencyFiles: Array<{ path: string; sha256: string }>;
  canonicalInputs: Array<{ ordinal: number; filename: string; sha256: string }>;
  inheritedInputs: Array<{ path: string; sha256: string }>;
  canonicalManifestSha256: string;
  unitCount: typeof WHOLEFILE_UNIT_COUNT;
  unitInventorySha256: typeof WHOLEFILE_UNIT_INVENTORY_SHA256;
  runtime: {
    nodeVersion: string;
    pnpmVersion: string;
    postgresVersion: string;
    drizzleKitVersion: string;
    drizzleOrmVersion: string;
    lockfileSha256: string;
  };
  budgets: WholefileBudgets;
  target: {
    targetId: string;
    databaseName: string;
    databaseOid: string;
    host: typeof WHOLEFILE_TARGET_PROFILE.clientHost;
    port: typeof WHOLEFILE_TARGET_PROFILE.clientPort;
    role: typeof WHOLEFILE_TARGET_PROFILE.role;
    databaseOwner: typeof WHOLEFILE_TARGET_PROFILE.databaseOwner;
    serverAddress: string;
    serverPort: number;
    serverVersionNum: typeof WHOLEFILE_TARGET_PROFILE.serverVersionNum;
    postmasterStart: string;
    identityAttestationSha256: string;
    predecessorThroughOrdinal: number;
    baseline: WholefileBaseline;
    pgcryptoInstalledVersion: string | null;
    pgcryptoSchema: string | null;
    plpgsqlVersion: typeof WHOLEFILE_TARGET_PROFILE.plpgsqlVersion;
  };
  extensionProvenance: WholefileExtensionProvenance;
  allowedPhases: string[];
};

export type WholefilePrefixConstructionGrant = WholefileGrantCommon & {
  purpose: typeof WHOLEFILE_CONSTRUCTION_PURPOSE;
  phase: "prefix-construction";
  targetKind: "candidate" | "control";
  controlKind?: WholefileControlKind;
  candidateOrdinal: number;
  constructionFileCount: number;
};

export type WholefileRollbackGrant = WholefileGrantCommon & {
  purpose: typeof WHOLEFILE_TRIAL_PURPOSE;
  phase: "rollback-observation";
  targetKind: "candidate";
  candidateOrdinal: number;
  constructionReceiptSha256: string;
};

export type WholefileControlGrant = WholefileGrantCommon & {
  purpose: typeof WHOLEFILE_CONTROL_PURPOSE;
  phase: "negative-control";
  targetKind: "control";
  controlKind: WholefileControlKind;
  candidateOrdinal: number;
  constructionReceiptSha256: string;
  controlPreparationReceiptSha256: string | null;
};

export type WholefileGrant =
  | WholefilePrefixConstructionGrant
  | WholefileRollbackGrant
  | WholefileControlGrant;

export type WholefilePhaseResult = {
  runId: string;
  phase: WholefileGrant["phase"];
  targetId: string;
  candidateOrdinal: number;
  status:
    | "constructed-prefix"
    | "observed-unreviewed"
    | "expected-control-observed-unreviewed"
    | "HOLD";
  artifactRoot: string;
  canonicalFileDispatchCount: number;
  ddlAcknowledgements: number;
  beginAcknowledged: boolean;
  commitAcknowledgements: number;
  rollbackAcknowledged: boolean;
  discardAcknowledged: boolean;
  independentRootReview: "required-after-fixture-session-close";
  metadataAdmission: false;
  rootRatified: false;
};

export type WholefileSqlFile = {
  ordinal: number;
  filename: string;
  path: string;
  sha256: string;
  bytes: number;
  sql: string;
};

type WholefileSnapshot = {
  identity: TargetIdentity;
  catalog: CompleteCatalogInventoryV2;
  supplemental: SupplementalCatalogInventory;
  relationships: CanonicalReferenceRelationshipInventory;
  originalLedger: Awaited<
    ReturnType<
      ReturnType<typeof createCanonicalLedgerReaders>["readOriginalLedger"]
    >
  >;
  installationLedger: unknown;
  tables: Array<{ schema: string; name: string; kind: string }>;
  rowCounts: Array<{ schema: string; name: string; count: string }>;
  sequences: Array<Record<string, unknown>>;
  sequenceDefaults: Array<Record<string, unknown>>;
  pgcryptoInstalledVersion: string | null;
  pgcryptoSchema: string | null;
  hashes: WholefileBaseline;
};

type TargetIdentity = {
  databaseOid: string;
  databaseName: string;
  sessionUser: string;
  role: string;
  databaseOwner: string;
  serverAddress: string;
  serverPort: number;
  serverVersionNum: string;
  postmasterStart: string;
  plpgsqlVersion: string;
  pgcryptoAvailableVersion: string;
  roleIsSuperuser: boolean;
  databaseCreate: boolean;
  pgcryptoRequiresSuperuser: boolean;
  pgcryptoTrusted: boolean;
  pgcryptoRequires: string[];
  pgcryptoInstalledVersion: string | null;
  pgcryptoSchema: string | null;
};

export function sha256WholefileGrant(bytes: string | Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function fail(message: string): never {
  throw new Error(`Canonical whole-file fixture HOLD: ${message}`);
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
    fail(`${label} has unknown or missing fields`);
}

function isHash(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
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

function assertWholefileUnitInventory(
  inputs: Parameters<typeof canonicalStatementUnits>[0],
): void {
  const units = canonicalStatementUnits(inputs);
  const counts = WHOLEFILE_UNIT_COUNTS_BY_FILE.map(
    (_, ordinal) => units.filter((unit) => unit.fileOrdinal === ordinal).length,
  );
  if (
    units.length !== WHOLEFILE_UNIT_COUNT ||
    canonicalUnitInventorySha256(units) !== WHOLEFILE_UNIT_INVENTORY_SHA256 ||
    JSON.stringify(counts) !== JSON.stringify(WHOLEFILE_UNIT_COUNTS_BY_FILE)
  )
    fail(
      "provenance-only marker-split inventory differs from the fixed 63-unit profile",
    );
}

function expectedTarget(
  targetId: unknown,
  candidateOrdinal: unknown,
  targetKind: unknown,
  controlKind?: unknown,
): WholefileTarget {
  const target = WHOLEFILE_TARGETS.find((item) => item.targetId === targetId);
  if (!target) fail("targetId is not in the closed root-owned mapping");
  if (
    target.candidateOrdinal !== candidateOrdinal ||
    target.kind !== targetKind ||
    (target.kind === "control" && target.controlKind !== controlKind) ||
    (target.kind === "candidate" && controlKind !== undefined)
  )
    fail("target, candidate ordinal, or control enum mapping differs");
  return target;
}

function exactHashList(
  value: unknown,
  expected: readonly { path: string; sha256: string }[],
  label: string,
): void {
  if (!Array.isArray(value) || value.length !== expected.length)
    fail(`${label} path inventory is incomplete`);
  for (const [index, row] of value.entries()) {
    exactKeys(row, ["path", "sha256"], `${label} ${index}`);
    if (
      row.path !== expected[index]?.path ||
      row.sha256 !== expected[index]?.sha256 ||
      !isHash(row.sha256)
    )
      fail(`${label} ${index} differs from its exact reviewed source pin`);
  }
}

function exactBaseline(
  value: unknown,
  label: string,
): asserts value is WholefileBaseline {
  exactKeys(
    value,
    [
      "catalogSha256",
      "supplementalSha256",
      "relationshipsSha256",
      "originalLedgerSha256",
      "installationLedgerSha256",
      "tablesSha256",
      "rowCountsSha256",
      "sequencesSha256",
    ],
    label,
  );
  for (const [key, digest] of Object.entries(value))
    if (!isHash(digest)) fail(`${label}.${key} is not a SHA-256 digest`);
}

function assertWholefileConnectionUrl(
  connectionString: string,
  target: WholefileTarget,
): void {
  assertLocalTargetUrl({
    connectionString,
    role: WHOLEFILE_TARGET_PROFILE.role,
    databaseName: target.databaseName,
    host: `${WHOLEFILE_TARGET_PROFILE.clientHost}:${WHOLEFILE_TARGET_PROFILE.clientPort}`,
  });
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    fail("connection URL is malformed");
  }
  if (
    url.username !== WHOLEFILE_TARGET_PROFILE.role ||
    url.password !== "" ||
    (url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
    url.hostname !== WHOLEFILE_TARGET_PROFILE.clientHost ||
    url.port !== String(WHOLEFILE_TARGET_PROFILE.clientPort) ||
    url.pathname !== `/${target.databaseName}` ||
    url.search !== "" ||
    url.hash !== ""
  )
    fail(
      "connection URL must be the exact passwordless literal loopback target without query or fragment",
    );
}

function exactExtensionProvenance(
  value: unknown,
): asserts value is WholefileExtensionProvenance {
  exactKeys(
    value,
    [
      "extensionName",
      "version",
      "schema",
      "extensionControlFileSha256",
      "installationScriptSha256",
      "binaryPackageSha256",
      "privilegeReviewId",
      "privilegeProfile",
    ],
    "pgcrypto root provenance",
  );
  const record = value as Record<string, unknown>;
  const privilege = record.privilegeProfile;
  exactKeys(
    privilege,
    [
      "roleIsSuperuser",
      "databaseCreate",
      "extensionRequiresSuperuser",
      "extensionTrusted",
      "extensionRequires",
    ],
    "pgcrypto role privilege profile",
  );
  const privilegeRecord = privilege as Record<string, unknown>;
  if (
    record.extensionName !== "pgcrypto" ||
    record.version !== WHOLEFILE_TARGET_PROFILE.pgcryptoVersion ||
    record.schema !== "public" ||
    !isHash(record.extensionControlFileSha256) ||
    !isHash(record.installationScriptSha256) ||
    !isHash(record.binaryPackageSha256) ||
    typeof record.privilegeReviewId !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/.test(record.privilegeReviewId)
  )
    fail("pgcrypto host package/control-file/privilege provenance is absent");
  if (
    typeof privilegeRecord.roleIsSuperuser !== "boolean" ||
    typeof privilegeRecord.databaseCreate !== "boolean" ||
    typeof privilegeRecord.extensionRequiresSuperuser !== "boolean" ||
    typeof privilegeRecord.extensionTrusted !== "boolean" ||
    !Array.isArray(privilegeRecord.extensionRequires) ||
    !privilegeRecord.extensionRequires.every(
      (item) => typeof item === "string" && /^[a-z][a-z0-9_]*$/.test(item),
    ) ||
    new Set(privilegeRecord.extensionRequires).size !==
      privilegeRecord.extensionRequires.length ||
    JSON.stringify(privilegeRecord.extensionRequires) !==
      JSON.stringify([...privilegeRecord.extensionRequires].sort())
  )
    fail("pgcrypto role and host extension prerequisite facts are malformed");
}

function validServerAddress(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const parts = value.split("/");
  if (parts.length > 2 || isIP(parts[0] ?? "") === 0) return false;
  if (parts.length === 1) return true;
  if (!/^(0|[1-9][0-9]*)$/.test(parts[1] ?? "")) return false;
  const family = isIP(parts[0] ?? "");
  return Number(parts[1]) <= (family === 4 ? 32 : 128);
}

function assertTargetObject(
  value: unknown,
  expected: WholefileTarget,
  phase: WholefileGrant["phase"],
): void {
  exactKeys(
    value,
    [
      "targetId",
      "databaseName",
      "databaseOid",
      "host",
      "port",
      "role",
      "databaseOwner",
      "serverAddress",
      "serverPort",
      "serverVersionNum",
      "postmasterStart",
      "identityAttestationSha256",
      "predecessorThroughOrdinal",
      "baseline",
      "pgcryptoInstalledVersion",
      "pgcryptoSchema",
      "plpgsqlVersion",
    ],
    "root-attested target",
  );
  const target = value as Record<string, unknown>;
  if (
    target.targetId !== expected.targetId ||
    target.databaseName !== expected.databaseName ||
    target.predecessorThroughOrdinal !== expected.predecessorThroughOrdinal ||
    target.host !== WHOLEFILE_TARGET_PROFILE.clientHost ||
    target.port !== WHOLEFILE_TARGET_PROFILE.clientPort ||
    target.role !== WHOLEFILE_TARGET_PROFILE.role ||
    target.databaseOwner !== WHOLEFILE_TARGET_PROFILE.databaseOwner ||
    !/^[1-9][0-9]*$/.test(String(target.databaseOid ?? "")) ||
    !validServerAddress(target.serverAddress) ||
    !Number.isSafeInteger(target.serverPort) ||
    Number(target.serverPort) < 1 ||
    Number(target.serverPort) > 65_535 ||
    target.serverVersionNum !== WHOLEFILE_TARGET_PROFILE.serverVersionNum ||
    typeof target.postmasterStart !== "string" ||
    !Number.isFinite(Date.parse(target.postmasterStart)) ||
    Date.parse(target.postmasterStart) > Date.now() ||
    !isHash(target.identityAttestationSha256) ||
    (target.pgcryptoInstalledVersion !== null &&
      target.pgcryptoInstalledVersion !==
        WHOLEFILE_TARGET_PROFILE.pgcryptoVersion) ||
    (target.pgcryptoSchema !== null && target.pgcryptoSchema !== "public") ||
    (target.pgcryptoInstalledVersion === null) !==
      (target.pgcryptoSchema === null) ||
    target.plpgsqlVersion !== WHOLEFILE_TARGET_PROFILE.plpgsqlVersion
  )
    fail("target does not match the fixed root-owned PG18 loopback profile");
  exactBaseline(target.baseline, "root-attested target baseline");
  const shouldHavePgcrypto =
    (expected.kind === "control" &&
      expected.controlKind === "pgcrypto-present-before-0009") ||
    (phase === "rollback-observation" &&
      expected.kind === "candidate" &&
      expected.candidateOrdinal >= 10);
  if (shouldHavePgcrypto !== (target.pgcryptoInstalledVersion !== null))
    fail("target pgcrypto state differs from the phase-specific fixed profile");
}

function exactCanonicalInputs(value: unknown): void {
  if (!Array.isArray(value) || value.length !== CANONICAL_FILE_MANIFEST.length)
    fail("grant must pin exactly the13 canonical file inputs");
  for (const [ordinal, row] of value.entries()) {
    exactKeys(
      row,
      ["ordinal", "filename", "sha256"],
      `canonical file ${ordinal}`,
    );
    const expected = CANONICAL_FILE_MANIFEST[ordinal];
    if (
      !expected ||
      row.ordinal !== ordinal ||
      row.filename !== expected.filename ||
      row.sha256 !== expected.sha256
    )
      fail(`canonical input ${ordinal} differs from the immutable manifest`);
  }
}

function exactInheritedInputs(value: unknown): void {
  if (
    !Array.isArray(value) ||
    value.length !== WHOLEFILE_INHERITED_INPUTS.length
  )
    fail("grant must pin exactly all four inherited Drizzle metadata inputs");
  for (const [index, row] of value.entries()) {
    exactKeys(row, ["path", "sha256"], `inherited metadata input ${index}`);
    const expected = WHOLEFILE_INHERITED_INPUTS[index];
    if (row.path !== expected?.path || row.sha256 !== expected?.sha256)
      fail(`inherited metadata input ${index} differs from its immutable hash`);
  }
}

function validateBudgets(
  value: unknown,
  construction: boolean,
): asserts value is WholefileBudgets {
  exactKeys(
    value,
    [
      "connectMs",
      "lockMs",
      "statementMs",
      "fileMs",
      "captureMs",
      "artifactMs",
      "overallMs",
      "cleanupMs",
    ],
    "whole-file budgets",
  );
  const budgets = value as Record<string, unknown>;
  const caps = {
    connectMs: WHOLEFILE_BUDGET_CAPS.connectMs,
    lockMs: WHOLEFILE_BUDGET_CAPS.lockMs,
    statementMs: WHOLEFILE_BUDGET_CAPS.statementMs,
    fileMs: WHOLEFILE_BUDGET_CAPS.fileMs,
    captureMs: WHOLEFILE_BUDGET_CAPS.captureMs,
    artifactMs: WHOLEFILE_BUDGET_CAPS.artifactMs,
    overallMs: construction
      ? WHOLEFILE_BUDGET_CAPS.constructionOverallMs
      : WHOLEFILE_BUDGET_CAPS.trialOverallMs,
    cleanupMs: WHOLEFILE_BUDGET_CAPS.cleanupMs,
  };
  for (const [key, cap] of Object.entries(caps)) {
    const amount = budgets[key];
    if (
      typeof amount !== "number" ||
      !Number.isSafeInteger(amount) ||
      amount <= 0 ||
      amount > cap
    )
      fail(`budget ${key} is invalid or exceeds its finite hard cap`);
  }
}

function validateCommonGrant(
  value: unknown,
  now: number,
): WholefileGrantCommon {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("whole-file root grant must be an object");
  const grant = value as WholefileGrantCommon & Record<string, unknown>;
  if (
    grant.protocol !== 1 ||
    grant.issuedBy !== "root" ||
    grant.planSha256 !== WHOLEFILE_FIXTURE_PLAN_SHA256 ||
    !isHash(grant.stageBRootReceiptSha256) ||
    !/^[a-f0-9]{40}$/.test(grant.sourceCommit) ||
    !isHash(grant.sourceTreeSha256)
  )
    fail("grant purpose, plan, Stage B closure, or source identity differs");
  safeRunId(grant.runId);
  const issuedAt = Date.parse(grant.issuedAt);
  const expiresAt = Date.parse(grant.expiresAt);
  const cleanupExpiresAt = Date.parse(grant.cleanupExpiresAt);
  if (
    !Number.isFinite(issuedAt) ||
    !Number.isFinite(expiresAt) ||
    !Number.isFinite(cleanupExpiresAt) ||
    new Date(issuedAt).toISOString() !== grant.issuedAt ||
    new Date(expiresAt).toISOString() !== grant.expiresAt ||
    new Date(cleanupExpiresAt).toISOString() !== grant.cleanupExpiresAt ||
    issuedAt > now ||
    expiresAt <= now ||
    cleanupExpiresAt <= expiresAt ||
    cleanupExpiresAt - expiresAt > WHOLEFILE_BUDGET_CAPS.cleanupMs
  )
    fail("grant has expired or has a malformed work/cleanup window");
  exactCanonicalInputs(grant.canonicalInputs);
  exactInheritedInputs(grant.inheritedInputs);
  if (
    grant.canonicalManifestSha256 !== CANONICAL_MANIFEST_SHA256 ||
    grant.unitCount !== WHOLEFILE_UNIT_COUNT ||
    grant.unitInventorySha256 !== WHOLEFILE_UNIT_INVENTORY_SHA256
  )
    fail("canonical manifest or provenance-only unit inventory differs");
  const runtime = grant.runtime as Record<string, unknown>;
  exactKeys(
    runtime,
    [
      "nodeVersion",
      "pnpmVersion",
      "postgresVersion",
      "drizzleKitVersion",
      "drizzleOrmVersion",
      "lockfileSha256",
    ],
    "runtime toolchain pins",
  );
  if (
    runtime.nodeVersion !== WHOLEFILE_TARGET_PROFILE.nodeVersion ||
    runtime.pnpmVersion !== WHOLEFILE_TARGET_PROFILE.pnpmVersion ||
    runtime.postgresVersion !== PINNED_POSTGRES_JS_VERSION ||
    runtime.drizzleKitVersion !== WHOLEFILE_TARGET_PROFILE.drizzleKitVersion ||
    runtime.drizzleOrmVersion !== WHOLEFILE_TARGET_PROFILE.drizzleOrmVersion ||
    !isHash(runtime.lockfileSha256)
  )
    fail("toolchain pins differ from the finite source observation profile");
  exactExtensionProvenance(grant.extensionProvenance);
  if (
    !Array.isArray(grant.allowedPhases) ||
    grant.allowedPhases.some((phase: unknown) => typeof phase !== "string")
  )
    fail("grant phase allowlist is malformed");
  return grant;
}

export function validateWholefileGrant(
  value: unknown,
  now = Date.now(),
): asserts value is WholefileGrant {
  if (!value || typeof value !== "object" || Array.isArray(value))
    fail("whole-file root grant must be an object");
  const purpose = (value as Record<string, unknown>).purpose;
  const common = [
    "protocol",
    "issuedBy",
    "runId",
    "issuedAt",
    "expiresAt",
    "cleanupExpiresAt",
    "planSha256",
    "stageBRootReceiptSha256",
    "sourceCommit",
    "sourceTreeSha256",
    "sourceFiles",
    "dependencyFiles",
    "canonicalInputs",
    "inheritedInputs",
    "canonicalManifestSha256",
    "unitCount",
    "unitInventorySha256",
    "runtime",
    "budgets",
    "target",
    "extensionProvenance",
    "allowedPhases",
  ] as const;
  if (purpose === WHOLEFILE_CONSTRUCTION_PURPOSE) {
    const targetKind = (value as Record<string, unknown>).targetKind;
    exactKeys(
      value,
      targetKind === "control"
        ? [
            ...common,
            "purpose",
            "phase",
            "targetKind",
            "controlKind",
            "candidateOrdinal",
            "constructionFileCount",
          ]
        : [
            ...common,
            "purpose",
            "phase",
            "targetKind",
            "candidateOrdinal",
            "constructionFileCount",
          ],
      "prefix construction grant",
    );
  } else if (purpose === WHOLEFILE_TRIAL_PURPOSE)
    exactKeys(
      value,
      [
        ...common,
        "purpose",
        "phase",
        "targetKind",
        "candidateOrdinal",
        "constructionReceiptSha256",
      ],
      "rollback observation grant",
    );
  else if (purpose === WHOLEFILE_CONTROL_PURPOSE)
    exactKeys(
      value,
      [
        ...common,
        "purpose",
        "phase",
        "targetKind",
        "controlKind",
        "candidateOrdinal",
        "constructionReceiptSha256",
        "controlPreparationReceiptSha256",
      ],
      "negative control grant",
    );
  else fail("grant purpose is not a supported Stage C phase");
  const grant = validateCommonGrant(value, now) as WholefileGrant &
    Record<string, unknown>;
  if (grant.purpose === WHOLEFILE_CONSTRUCTION_PURPOSE) {
    if (
      grant.phase !== "prefix-construction" ||
      grant.allowedPhases.length !== 1 ||
      grant.allowedPhases[0] !== "prefix-construction" ||
      !Number.isInteger(grant.constructionFileCount) ||
      grant.constructionFileCount !== grant.candidateOrdinal
    )
      fail("prefix construction grant has a phase/count mismatch");
  } else if (grant.purpose === WHOLEFILE_TRIAL_PURPOSE) {
    if (
      grant.phase !== "rollback-observation" ||
      grant.targetKind !== "candidate" ||
      grant.allowedPhases.length !== 1 ||
      grant.allowedPhases[0] !== "rollback-observation" ||
      !isHash(grant.constructionReceiptSha256)
    )
      fail(
        "positive rollback grant has a phase or construction history mismatch",
      );
  } else if (grant.purpose === WHOLEFILE_CONTROL_PURPOSE) {
    if (
      grant.phase !== "negative-control" ||
      grant.targetKind !== "control" ||
      grant.allowedPhases.length !== 1 ||
      grant.allowedPhases[0] !== "negative-control" ||
      !isHash(grant.constructionReceiptSha256) ||
      (grant.controlKind === "pgcrypto-present-before-0009"
        ? !isHash(grant.controlPreparationReceiptSha256)
        : grant.controlPreparationReceiptSha256 !== null)
    )
      fail("negative-control grant has a phase or preparation mismatch");
  } else fail("grant purpose is not a supported Stage C phase");
  const mapped = expectedTarget(
    grant.target.targetId,
    grant.candidateOrdinal,
    grant.targetKind,
    grant.controlKind ?? undefined,
  );
  if (
    grant.target.databaseName !== mapped.databaseName ||
    grant.targetKind !== mapped.kind ||
    grant.target.predecessorThroughOrdinal !== mapped.predecessorThroughOrdinal
  )
    fail(
      "target name/kind/candidate/predecessor differs from the closed mapping",
    );
  assertTargetObject(grant.target, mapped, grant.phase);
  const construction = grant.phase === "prefix-construction";
  validateBudgets(grant.budgets, construction);
  if (
    Date.parse(grant.expiresAt) - Date.parse(grant.issuedAt) >
    grant.budgets.overallMs
  )
    fail("root grant work expiry exceeds its single absolute phase budget");
}

export function wholefileGrantPath(webRoot: string, runId: string): string {
  safeRunId(runId);
  return resolve(
    webRoot,
    "scripts/recovery/.work/canonical-wholefile-grants",
    `${runId}.json`,
  );
}

function gitBytes(repoRoot: string, args: string[]): Buffer {
  return execFileSync("git", args, {
    cwd: repoRoot,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5_000,
  });
}

function gitText(repoRoot: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5_000,
  }).trim();
}

function committedPins(
  repoRoot: string,
  commit: string,
  paths: readonly string[],
): Array<{ path: string; sha256: string }> {
  return paths.map((path) => ({
    path,
    sha256: sha256WholefileGrant(
      gitBytes(repoRoot, ["show", `${commit}:${path}`]),
    ),
  }));
}

export async function observeWholefileSource(input: {
  repoRoot: string;
  webRoot: string;
}): Promise<{
  commit: string;
  treeSha256: string;
  sourceFiles: Array<{ path: string; sha256: string }>;
  dependencyFiles: Array<{ path: string; sha256: string }>;
  runtime: RuntimeSourceObservation;
}> {
  const status = gitText(input.repoRoot, [
    "status",
    "--porcelain",
    "--untracked-files=all",
  ]);
  if (status) fail("source checkout has tracked or untracked drift");
  const commit = gitText(input.repoRoot, ["rev-parse", "HEAD"]);
  gitBytes(input.repoRoot, [
    "merge-base",
    "--is-ancestor",
    "950e1a258bd05fbfafd27eb3454172d951a858c5",
    "HEAD",
  ]);
  const changed = gitText(input.repoRoot, [
    "diff",
    "--name-only",
    "950e1a258bd05fbfafd27eb3454172d951a858c5...HEAD",
  ])
    .split("\n")
    .filter(Boolean);
  if (
    changed.length !== WHOLEFILE_SOURCE_PATHS.length ||
    changed.some(
      (path) => !(WHOLEFILE_SOURCE_PATHS as readonly string[]).includes(path),
    )
  )
    fail("committed Stage C delta differs from the exact four-file allowlist");
  const sourceFiles = committedPins(
    input.repoRoot,
    commit,
    WHOLEFILE_SOURCE_PATHS,
  );
  const runtime = await observeRuntimeSource({
    cwd: input.repoRoot,
    webRoot: input.webRoot,
  });
  const extraPaths = [
    ...new Set([...RUNTIME_BINDING_PATHS, ...WHOLEFILE_EXTRA_DEPENDENCY_PATHS]),
  ]
    .filter((path) => !WHOLEFILE_SOURCE_PATHS.includes(path as never))
    .sort();
  const dependencyFiles = committedPins(input.repoRoot, commit, extraPaths);
  const treeSha256 = sha256WholefileGrant(stableJson(sourceFiles));
  if (runtime.commit !== commit || !isHash(treeSha256))
    fail("source observer returned a different checkout identity");
  return { commit, treeSha256, sourceFiles, dependencyFiles, runtime };
}

export async function validateWholefilePreflight(input: {
  repoRoot: string;
  webRoot: string;
  grant: WholefileGrant;
  grantBytes: string;
  grantSha256: string;
  now?: number;
}): Promise<{
  sourceCommit: string;
  sourceTreeSha256: string;
  canonicalInputHashes: Array<{
    ordinal: number;
    filename: string;
    sha256: string;
  }>;
  unitCount: number;
  unitInventorySha256: string;
}> {
  const source = await observeWholefileSource({
    repoRoot: input.repoRoot,
    webRoot: input.webRoot,
  });
  validateWholefileGrant(input.grant, input.now ?? Date.now());
  if (
    input.grant.sourceCommit !== source.commit ||
    input.grant.sourceTreeSha256 !== source.treeSha256
  )
    fail("grant is not bound to the exact four-file committed source tree");
  exactHashList(
    input.grant.sourceFiles,
    source.sourceFiles,
    "owned source pin",
  );
  exactHashList(
    input.grant.dependencyFiles,
    source.dependencyFiles,
    "dependency pin",
  );
  if (
    stableJson(input.grant.runtime) !==
    stableJson({
      nodeVersion: source.runtime.nodeVersion,
      pnpmVersion: source.runtime.pnpmVersion,
      postgresVersion: source.runtime.postgresVersion,
      drizzleKitVersion: source.runtime.drizzleKitVersion,
      drizzleOrmVersion: source.runtime.drizzleOrmVersion,
      lockfileSha256: source.runtime.lockfileSha256,
    })
  )
    fail(
      "grant toolchain evidence differs from exact installed/committed bytes",
    );
  const grantDigest = sha256WholefileGrant(input.grantBytes);
  if (!isHash(input.grantSha256) || grantDigest !== input.grantSha256)
    fail("root grant bytes do not match their supplied SHA-256");
  let parsed: unknown;
  try {
    parsed = JSON.parse(input.grantBytes) as unknown;
  } catch {
    fail("root grant bytes are not strict JSON");
  }
  if (stableJson(parsed) !== stableJson(input.grant))
    fail("parsed root grant differs from the validated grant object");
  const verifiedInputs = await verifyWholefileInputs(input.webRoot);
  return {
    sourceCommit: source.commit,
    sourceTreeSha256: source.treeSha256,
    ...verifiedInputs,
  };
}

export async function verifyWholefileInputs(webRoot: string): Promise<{
  canonicalInputHashes: Array<{
    ordinal: number;
    filename: string;
    sha256: string;
  }>;
  unitCount: number;
  unitInventorySha256: string;
}> {
  const inputs: Array<{
    ordinal: number;
    filename: string;
    path: string;
    sha256: string;
    sql: string;
  }> = [];
  for (const [
    ordinal,
    [filename, expectedHash],
  ] of CANONICAL_MIGRATIONS.entries()) {
    const path = resolve(webRoot, "drizzle", filename);
    const raw = await readFile(path);
    const actualHash = sha256WholefileGrant(raw);
    if (
      actualHash !== expectedHash ||
      actualHash !== CANONICAL_FILE_MANIFEST[ordinal]?.sha256
    )
      fail(`canonical file ${ordinal} differs from its immutable hash`);
    const sql = raw.toString("utf8");
    if (!Buffer.from(sql, "utf8").equals(raw))
      fail(`canonical file ${ordinal} is not lossless UTF-8`);
    inputs.push({
      ordinal,
      filename,
      path: `apps/web/drizzle/${filename}`,
      sha256: actualHash,
      sql,
    });
  }
  for (const [path, expectedHash] of Object.entries(
    INHERITED_METADATA_SHA256,
  )) {
    const raw = await readFile(resolve(webRoot, "drizzle", path));
    if (sha256WholefileGrant(raw) !== expectedHash)
      fail(
        `inherited Drizzle metadata ${path} differs from its immutable hash`,
      );
  }
  assertWholefileUnitInventory(inputs);
  return {
    canonicalInputHashes: inputs.map(
      ({ ordinal, filename, sha256: digest }) => ({
        ordinal,
        filename,
        sha256: digest,
      }),
    ),
    unitCount: WHOLEFILE_UNIT_COUNT,
    unitInventorySha256: WHOLEFILE_UNIT_INVENTORY_SHA256,
  };
}

export function wholefileStaticReviewSummary(): typeof WHOLEFILE_REVIEW_TABLE {
  if (WHOLEFILE_REVIEW_TABLE.length !== 13)
    fail("static review matrix is not finite13");
  for (const [ordinal, row] of WHOLEFILE_REVIEW_TABLE.entries())
    if (
      row.ordinal !== ordinal ||
      row.filename !== CANONICAL_FILE_MANIFEST[ordinal]?.filename ||
      row.sha256 !== CANONICAL_FILE_MANIFEST[ordinal]?.sha256 ||
      row.staticReviewIsAdmission !== false
    )
      fail(
        `static finding ${ordinal} is not bound to the canonical file manifest`,
      );
  return WHOLEFILE_REVIEW_TABLE;
}

export function installWholefileEgressGuard(): {
  restore: () => void;
  targetConnectCalls: () => number;
  socketAttempts: () => number;
  fetchAttempts: () => number;
} {
  const require = createRequire(import.meta.url);
  const net = require("node:net") as Record<string, unknown> & {
    Socket: { prototype: Record<string, unknown> };
  };
  const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  const connectDescriptors = ["connect", "createConnection"].map((key) => ({
    object: net,
    key,
    descriptor: Object.getOwnPropertyDescriptor(net, key),
  }));
  const socketDescriptor = Object.getOwnPropertyDescriptor(
    net.Socket.prototype,
    "connect",
  );
  if (
    !fetchDescriptor?.configurable ||
    connectDescriptors.some((entry) => !entry.descriptor?.configurable) ||
    !socketDescriptor?.configurable
  )
    fail("could not install reversible complete outbound-call guards");

  let targetConnectCalls = 0;
  let socketAttempts = 0;
  let fetchAttempts = 0;
  const verifyTargetArgs = (args: unknown[]): void => {
    socketAttempts += 1;
    const first = args[0];
    let host: unknown;
    let port: unknown;
    if (typeof first === "number") {
      port = first;
      host = typeof args[1] === "string" ? args[1] : "localhost";
    } else if (first && typeof first === "object" && !Array.isArray(first)) {
      const options = first as Record<string, unknown>;
      host = options.host;
      port = options.port;
      if (Object.keys(options).some((key) => !["host", "port"].includes(key)))
        fail("socket connect options exceed the exact literal target profile");
    } else {
      fail("Unix socket, path, or unsupported connect overload is forbidden");
    }
    if (
      host !== WHOLEFILE_TARGET_PROFILE.clientHost ||
      port !== WHOLEFILE_TARGET_PROFILE.clientPort
    )
      fail(
        "all socket connect overloads are restricted to literal 127.0.0.1:55432",
      );
    targetConnectCalls += 1;
  };
  const wrapConnect = (original: unknown) => {
    if (typeof original !== "function")
      fail("required socket connect method is unavailable");
    return function guardedConnect(this: unknown, ...args: unknown[]): unknown {
      verifyTargetArgs(args);
      return Reflect.apply(original, this, args);
    };
  };
  const blockedFetch = async (): Promise<never> => {
    fetchAttempts += 1;
    return fail(
      "fetch/provider/network HTTP calls are forbidden in this fixture",
    );
  };
  try {
    Object.defineProperty(globalThis, "fetch", {
      ...fetchDescriptor,
      value: blockedFetch,
    });
    for (const entry of connectDescriptors)
      Object.defineProperty(entry.object, entry.key, {
        ...entry.descriptor,
        value: wrapConnect(entry.descriptor?.value),
      });
    Object.defineProperty(net.Socket.prototype, "connect", {
      ...socketDescriptor,
      value: wrapConnect(socketDescriptor.value),
    });
  } catch (error) {
    Object.defineProperty(globalThis, "fetch", fetchDescriptor);
    for (const entry of connectDescriptors)
      if (entry.descriptor)
        Object.defineProperty(entry.object, entry.key, entry.descriptor);
    Object.defineProperty(net.Socket.prototype, "connect", socketDescriptor);
    throw error;
  }
  let restored = false;
  return {
    targetConnectCalls: () => targetConnectCalls,
    socketAttempts: () => socketAttempts,
    fetchAttempts: () => fetchAttempts,
    restore: () => {
      if (restored) return;
      Object.defineProperty(globalThis, "fetch", fetchDescriptor);
      for (const entry of connectDescriptors)
        if (entry.descriptor)
          Object.defineProperty(entry.object, entry.key, entry.descriptor);
      Object.defineProperty(net.Socket.prototype, "connect", socketDescriptor);
      restored = true;
    },
  };
}

function asRows(value: unknown, label: string): Array<Record<string, unknown>> {
  if (
    !Array.isArray(value) ||
    !value.every((row) => row && typeof row === "object" && !Array.isArray(row))
  )
    fail(`${label} result is not a finite array of objects`);
  return value as Array<Record<string, unknown>>;
}

function expectedIdentity(grant: WholefileGrant): TargetIdentity {
  return {
    databaseOid: grant.target.databaseOid,
    databaseName: grant.target.databaseName,
    sessionUser: grant.target.role,
    role: grant.target.role,
    databaseOwner: grant.target.databaseOwner,
    serverAddress: grant.target.serverAddress,
    serverPort: grant.target.serverPort,
    serverVersionNum: grant.target.serverVersionNum,
    postmasterStart: grant.target.postmasterStart,
    plpgsqlVersion: WHOLEFILE_TARGET_PROFILE.plpgsqlVersion,
    pgcryptoAvailableVersion: WHOLEFILE_TARGET_PROFILE.pgcryptoVersion,
    roleIsSuperuser: grant.extensionProvenance.privilegeProfile.roleIsSuperuser,
    databaseCreate: grant.extensionProvenance.privilegeProfile.databaseCreate,
    pgcryptoRequiresSuperuser:
      grant.extensionProvenance.privilegeProfile.extensionRequiresSuperuser,
    pgcryptoTrusted:
      grant.extensionProvenance.privilegeProfile.extensionTrusted,
    pgcryptoRequires:
      grant.extensionProvenance.privilegeProfile.extensionRequires,
    pgcryptoInstalledVersion: grant.target.pgcryptoInstalledVersion,
    pgcryptoSchema: grant.target.pgcryptoSchema,
  };
}

const PROFILE_SQL = Object.freeze({
  identity: `
    SELECT d.oid::text AS database_oid, current_database() AS database_name,
           session_user AS session_user, current_user AS role,
           pg_get_userbyid(d.datdba) AS database_owner,
           inet_server_addr()::text AS server_address,
           inet_server_port() AS server_port,
           current_setting('server_version_num') AS server_version_num,
           pg_postmaster_start_time()::text AS postmaster_start
      FROM pg_database d WHERE d.datname = current_database()
  `,
  extensionAvailability: `
    SELECT name, default_version, installed_version
      FROM pg_available_extensions WHERE name = 'pgcrypto'
  `,
  extensionPrivilege: `
    SELECT r.rolsuper AS role_is_superuser,
           has_database_privilege(current_user, current_database(), 'CREATE') AS database_create,
           v.superuser AS extension_requires_superuser,
           v.trusted AS extension_trusted,
           array_to_json(COALESCE(v.requires::text[], ARRAY[]::text[]))::text AS extension_requires_json
      FROM pg_roles r
      JOIN pg_available_extension_versions v
        ON v.name = 'pgcrypto' AND v.version = $1
     WHERE r.rolname = current_user
     ORDER BY v.schema NULLS FIRST
  `,
  extensions: `
    SELECT e.extname AS name, e.extversion AS version, n.nspname AS schema
      FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
     ORDER BY e.extname
  `,
  applicationTables: `
    SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p')
       AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%'
       AND n.nspname NOT LIKE 'pg_temp_%'
     ORDER BY n.nspname, c.relname
  `,
  sequences: `
    SELECT n.nspname AS schema, s.relname AS name,
           pg_get_userbyid(s.relowner) AS owner,
           owner_ns.nspname AS owned_table_schema,
           owner_table.relname AS owned_table,
           owner_column.attname AS owned_column,
           dep.deptype AS dependency_type,
           format_type(seq.seqtypid, NULL) AS data_type,
           seq.seqstart AS start_value, seq.seqincrement AS increment_by,
           seq.seqmax AS max_value, seq.seqmin AS min_value,
           seq.seqcache AS cache_size, seq.seqcycle AS cycle
      FROM pg_class s JOIN pg_namespace n ON n.oid = s.relnamespace
      JOIN pg_sequence seq ON seq.seqrelid = s.oid
      LEFT JOIN pg_depend dep ON dep.objid = s.oid AND dep.classid = 'pg_class'::regclass
                           AND dep.refclassid = 'pg_class'::regclass AND dep.deptype IN ('a', 'i')
      LEFT JOIN pg_class owner_table ON owner_table.oid = dep.refobjid
      LEFT JOIN pg_namespace owner_ns ON owner_ns.oid = owner_table.relnamespace
      LEFT JOIN pg_attribute owner_column ON owner_column.attrelid = owner_table.oid AND owner_column.attnum = dep.refobjsubid
     WHERE s.relkind = 'S' AND n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%'
     ORDER BY n.nspname, s.relname
  `,
  sequenceDefaults: `
    SELECT n.nspname AS schema, c.relname AS table_name, a.attname AS column_name,
           a.attidentity AS identity_kind, pg_get_expr(d.adbin, d.adrelid) AS default_expr,
           seq_ns.nspname AS sequence_schema, seq.relname AS sequence_name,
           dep.deptype AS dependency_type
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
      LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
      LEFT JOIN pg_depend dep ON dep.classid = 'pg_attrdef'::regclass
                           AND dep.objid = d.oid AND dep.refclassid = 'pg_class'::regclass
      LEFT JOIN pg_class seq ON seq.oid = dep.refobjid AND seq.relkind = 'S'
      LEFT JOIN pg_namespace seq_ns ON seq_ns.oid = seq.relnamespace
     WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
       AND n.nspname NOT LIKE 'pg_toast%' AND n.nspname NOT LIKE 'pg_temp_%'
       AND (a.attidentity <> '' OR seq.oid IS NOT NULL)
     ORDER BY n.nspname, c.relname, a.attnum
  `,
  otherSessions: `
    SELECT pid::text AS pid, application_name, state, backend_start::text AS backend_start
      FROM pg_stat_activity
     WHERE datid = (SELECT oid FROM pg_database WHERE datname = current_database())
       AND pid <> pg_backend_pid()
     ORDER BY pid
  `,
});

async function readIdentity(
  query: (
    sql: string,
    params?: readonly unknown[],
  ) => Promise<Array<Record<string, unknown>>>,
  grant: WholefileGrant,
  expectedPgcrypto: string | null = grant.target.pgcryptoInstalledVersion,
): Promise<TargetIdentity> {
  const identityRows = asRows(
    await query(PROFILE_SQL.identity),
    "target identity",
  );
  const availabilityRows = asRows(
    await query(PROFILE_SQL.extensionAvailability),
    "pgcrypto availability",
  );
  const privilegeRows = asRows(
    await query(PROFILE_SQL.extensionPrivilege, [
      WHOLEFILE_TARGET_PROFILE.pgcryptoVersion,
    ]),
    "pgcrypto privilege profile",
  );
  const extensionRows = asRows(
    await query(PROFILE_SQL.extensions),
    "installed extensions",
  );
  if (
    identityRows.length !== 1 ||
    availabilityRows.length !== 1 ||
    privilegeRows.length !== 1
  )
    fail("target profile query returned an unexpected row count");
  exactKeys(
    identityRows[0],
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
    "target identity row",
  );
  exactKeys(
    privilegeRows[0],
    [
      "role_is_superuser",
      "database_create",
      "extension_requires_superuser",
      "extension_trusted",
      "extension_requires_json",
    ],
    "pgcrypto privilege profile row",
  );
  exactKeys(
    availabilityRows[0],
    ["name", "default_version", "installed_version"],
    "pgcrypto availability row",
  );
  const available = availabilityRows[0];
  const privilege = privilegeRows[0];
  if (
    available.name !== "pgcrypto" ||
    available.default_version !== WHOLEFILE_TARGET_PROFILE.pgcryptoVersion
  )
    fail("pgcrypto host availability row differs from root provenance");
  let extensionRequires: unknown;
  try {
    extensionRequires = JSON.parse(
      String(privilege.extension_requires_json),
    ) as unknown;
  } catch {
    fail("pgcrypto extension prerequisite list is malformed");
  }
  if (
    typeof privilege.role_is_superuser !== "boolean" ||
    typeof privilege.database_create !== "boolean" ||
    typeof privilege.extension_requires_superuser !== "boolean" ||
    typeof privilege.extension_trusted !== "boolean" ||
    !Array.isArray(extensionRequires) ||
    !extensionRequires.every((item) => typeof item === "string")
  )
    fail("pgcrypto role privilege query returned unexpected values");
  const extensions = extensionRows.map((row, index) => {
    exactKeys(row, ["name", "version", "schema"], `extension row ${index}`);
    return { name: row.name, version: row.version, schema: row.schema };
  });
  const byName = new Map(extensions.map((row) => [row.name, row]));
  if (
    extensions.length < 1 ||
    byName.size !== extensions.length ||
    [...byName.keys()].some(
      (name) => !["plpgsql", "pgcrypto"].includes(String(name)),
    ) ||
    byName.get("plpgsql")?.version !==
      WHOLEFILE_TARGET_PROFILE.plpgsqlVersion ||
    byName.get("plpgsql")?.schema !== "pg_catalog" ||
    (byName.has("pgcrypto") &&
      (byName.get("pgcrypto")?.version !==
        WHOLEFILE_TARGET_PROFILE.pgcryptoVersion ||
        byName.get("pgcrypto")?.schema !== "public"))
  )
    fail(
      "installed extension inventory differs from the exact plpgsql/pgcrypto profile",
    );
  const pgcryptoInstalledVersion = byName.get("pgcrypto")?.version ?? null;
  const pgcryptoSchema = byName.get("pgcrypto")?.schema ?? null;
  if (available.installed_version !== pgcryptoInstalledVersion)
    fail("pgcrypto availability and installed extension inventories disagree");
  const row = identityRows[0];
  const identity: TargetIdentity = {
    databaseOid: String(row.database_oid ?? ""),
    databaseName: String(row.database_name ?? ""),
    sessionUser: String(row.session_user ?? ""),
    role: String(row.role ?? ""),
    databaseOwner: String(row.database_owner ?? ""),
    serverAddress: String(row.server_address ?? ""),
    serverPort: Number(row.server_port),
    serverVersionNum: String(row.server_version_num ?? ""),
    postmasterStart: String(row.postmaster_start ?? ""),
    plpgsqlVersion: String(byName.get("plpgsql")?.version ?? ""),
    pgcryptoAvailableVersion: String(available.default_version),
    roleIsSuperuser: privilege.role_is_superuser,
    databaseCreate: privilege.database_create,
    pgcryptoRequiresSuperuser: privilege.extension_requires_superuser,
    pgcryptoTrusted: privilege.extension_trusted,
    pgcryptoRequires: extensionRequires,
    pgcryptoInstalledVersion:
      typeof pgcryptoInstalledVersion === "string"
        ? pgcryptoInstalledVersion
        : null,
    pgcryptoSchema: typeof pgcryptoSchema === "string" ? pgcryptoSchema : null,
  };
  const expected = expectedIdentity(grant);
  expected.pgcryptoInstalledVersion = expectedPgcrypto;
  expected.pgcryptoSchema = expectedPgcrypto === null ? null : "public";
  if (stableJson(identity) !== stableJson(expected))
    fail(
      "live target identity or extension state differs from root attestation",
    );
  return identity;
}

function quoteIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function snapshotHashes(
  snapshot: Omit<WholefileSnapshot, "hashes">,
): WholefileBaseline {
  const installationLedgerSha256 = sha256WholefileGrant(
    stableJson(snapshot.installationLedger),
  );
  return {
    catalogSha256: sha256WholefileGrant(stableJson(snapshot.catalog)),
    supplementalSha256: sha256WholefileGrant(stableJson(snapshot.supplemental)),
    relationshipsSha256: canonicalReferenceRelationshipSha256(
      snapshot.relationships,
    ),
    originalLedgerSha256: sha256WholefileGrant(
      stableJson(snapshot.originalLedger),
    ),
    installationLedgerSha256,
    tablesSha256: sha256WholefileGrant(stableJson(snapshot.tables)),
    rowCountsSha256: sha256WholefileGrant(stableJson(snapshot.rowCounts)),
    sequencesSha256: sha256WholefileGrant(
      stableJson({
        sequences: snapshot.sequences,
        defaults: snapshot.sequenceDefaults,
      }),
    ),
  };
}

async function captureWholefileSnapshot(input: {
  query: (
    sql: string,
    params?: readonly unknown[],
    deadlineAt?: number,
  ) => Promise<Array<Record<string, unknown>>>;
  grant: WholefileGrant;
  deadlineAt: number;
  clock: () => number;
  expectedPgcrypto?: string | null;
}): Promise<WholefileSnapshot> {
  if (input.clock() >= input.deadlineAt)
    fail("catalog capture deadline expired before dispatch");
  const query = (sql: string, params?: readonly unknown[]) =>
    input.query(sql, params, input.deadlineAt);
  const identity = await readIdentity(
    query,
    input.grant,
    input.expectedPgcrypto,
  );
  const otherSessions = asRows(
    await query(PROFILE_SQL.otherSessions),
    "other sessions",
  );
  if (otherSessions.length !== 0)
    fail("unexpected concurrent target session is present");
  const catalog = await captureCompleteCatalog(query);
  assertCompleteCatalogV2(catalog);
  const supplemental = await captureSupplementalCatalog(query);
  const relationships = await captureCanonicalReferenceRelationships(query);
  assertCanonicalReferenceRelationshipClosure(
    relationships,
    catalog,
    supplemental,
  );
  const readers = createCanonicalLedgerReaders({
    expectedOwner: identity.databaseOwner,
  });
  const originalLedger = await readers.readOriginalLedger(query);
  const installationLedger = await readers.readInstallationLedger(query);
  if (installationLedger !== null)
    fail("installer ledger is present in a whole-file reference target");
  const tables = asRows(
    await query(PROFILE_SQL.applicationTables),
    "application table inventory",
  ).map((row, index) => {
    exactKeys(row, ["schema", "name", "kind"], `application table ${index}`);
    if (
      typeof row.schema !== "string" ||
      typeof row.name !== "string" ||
      !["r", "p"].includes(String(row.kind))
    )
      fail(`application table ${index} has an unsupported identity`);
    return {
      schema: row.schema as string,
      name: row.name as string,
      kind: row.kind as string,
    };
  });
  const p2Tables = new Set(
    catalog.sections.tablesAndColumns.map(
      (row) => `${String(row.schema)}.${String(row.table_name)}`,
    ),
  );
  const actualTableNames = new Set(
    tables.map((row) => `${row.schema}.${row.name}`),
  );
  if (
    p2Tables.size !== actualTableNames.size ||
    [...p2Tables].some((key) => !actualTableNames.has(key))
  )
    fail(
      "ordinary relation identity coverage differs between whole-table and P2 inventories",
    );
  const rowCounts: WholefileSnapshot["rowCounts"] = [];
  for (const table of tables) {
    if (input.clock() >= input.deadlineAt)
      fail("per-table emptiness inspection exceeded capture deadline");
    const rows = asRows(
      await query(
        `SELECT count(*)::text AS count FROM ${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}`,
      ),
      `row count ${table.schema}.${table.name}`,
    );
    if (rows.length !== 1)
      fail(
        `row count query for ${table.schema}.${table.name} returned a non-singleton result`,
      );
    exactKeys(rows[0], ["count"], `row count ${table.schema}.${table.name}`);
    if (
      typeof rows[0].count !== "string" ||
      !/^(0|[1-9][0-9]*)$/.test(rows[0].count)
    )
      fail(`row count for ${table.schema}.${table.name} is malformed`);
    rowCounts.push({
      schema: table.schema,
      name: table.name,
      count: rows[0].count,
    });
  }
  const sequences = asRows(
    await query(PROFILE_SQL.sequences),
    "sequence inventory",
  );
  const sequenceDefaults = asRows(
    await query(PROFILE_SQL.sequenceDefaults),
    "sequence/default dependencies",
  );
  if (sequences.length !== 0 || sequenceDefaults.length !== 0)
    fail(
      "application sequence or identity/default dependency is outside the empty no-sequence profile",
    );
  if (rowCounts.some((row) => row.count !== "0"))
    fail(
      "a candidate application table is nonempty; fixture will preserve and HOLD",
    );
  if (originalLedger.rows.length !== 0)
    fail("original Drizzle ledger is not absent/empty");
  const snapshotWithoutHashes = {
    identity,
    catalog,
    supplemental,
    relationships,
    originalLedger,
    installationLedger,
    tables,
    rowCounts,
    sequences,
    sequenceDefaults,
    pgcryptoInstalledVersion: identity.pgcryptoInstalledVersion,
    pgcryptoSchema: identity.pgcryptoSchema,
  };
  return {
    ...snapshotWithoutHashes,
    hashes: snapshotHashes(snapshotWithoutHashes),
  };
}

function assertSnapshotBaseline(
  snapshot: WholefileSnapshot,
  baseline: WholefileBaseline,
  label: string,
): void {
  if (stableJson(snapshot.hashes) !== stableJson(baseline))
    fail(
      `${label} raw catalog/relationship/ledger/table/sequence hashes differ from independent root baseline`,
    );
  if (snapshot.rowCounts.some((row) => row.count !== "0"))
    fail(`${label} application rows are not empty`);
  if (snapshot.sequences.length !== 0 || snapshot.sequenceDefaults.length !== 0)
    fail(`${label} application sequence coverage is not empty`);
}

export function evaluateWholefileCandidatePrecondition(
  ordinal: number,
  pgcryptoInstalledVersion: string | null,
):
  | { ready: true }
  | {
      ready: false;
      code: "pgcrypto-must-be-absent-before-0009";
      observedVersion: string;
    } {
  if (ordinal === 9 && pgcryptoInstalledVersion !== null)
    return {
      ready: false,
      code: "pgcrypto-must-be-absent-before-0009",
      observedVersion: pgcryptoInstalledVersion,
    };
  return { ready: true };
}

export function assertWholefilePgcryptoPrivilege(input: {
  roleIsSuperuser: boolean;
  databaseCreate: boolean;
  pgcryptoRequiresSuperuser: boolean;
  pgcryptoTrusted: boolean;
}): void {
  if (
    (input.pgcryptoRequiresSuperuser && !input.roleIsSuperuser) ||
    (!input.roleIsSuperuser &&
      (!input.pgcryptoTrusted || !input.databaseCreate))
  )
    fail(
      "current role cannot create the reviewed pgcrypto extension under the live trusted/superuser/database privilege profile",
    );
}

function expectedCandidatePostExtension(
  snapshot: WholefileSnapshot,
  ordinal: number,
): void {
  const expected =
    ordinal >= 9
      ? WHOLEFILE_TARGET_PROFILE.pgcryptoVersion
      : snapshot.pgcryptoInstalledVersion;
  if (snapshot.pgcryptoInstalledVersion !== expected)
    fail(
      `candidate${String(ordinal).padStart(4, "0")} post-file extension membership differs from expected source profile`,
    );
}

function wallExpiry(grant: WholefileGrant): number {
  return Date.parse(grant.cleanupExpiresAt);
}

class WholefileController {
  readonly events: Array<Record<string, unknown>> = [];
  initialPid: number | null = null;
  private busy = false;
  private current: CancelableQuery | null = null;
  private discardPromise: Promise<void> | null = null;
  private discarded = false;
  private state:
    | "idle"
    | "transaction"
    | "committed"
    | "commit-uncertain"
    | "rollback-uncertain"
    | "rolled-back"
    | "discarded" = "idle";
  private cleanupDeadlineAt: number | null = null;
  discardAcknowledged = false;
  discardErrorName: string | null = null;
  beginAcknowledged = false;
  beginAcknowledgements = 0;
  rollbackAcknowledged = false;
  rollbackAttempted = false;
  commitAcknowledgements = 0;
  canonicalDispatchCount = 0;
  canonicalSettlementAcknowledgements = 0;
  constructor(
    private readonly session: CanonicalSession,
    private readonly grant: WholefileGrant,
    private readonly clock: () => number,
    private readonly wallClock: () => number,
    private readonly workDeadlineAt: number,
  ) {}
  startCleanupWindow(): number {
    if (this.cleanupDeadlineAt !== null) return this.cleanupDeadlineAt;
    const at = this.clock();
    this.cleanupDeadlineAt = Math.min(
      at + this.grant.budgets.cleanupMs,
      at + Math.max(0, wallExpiry(this.grant) - this.wallClock()),
    );
    return this.cleanupDeadlineAt;
  }
  get cleanupDeadline(): number | null {
    return this.cleanupDeadlineAt;
  }
  get cleanupInspectionDeadline(): number {
    return Math.max(
      this.clock(),
      (this.cleanupDeadlineAt ?? this.startCleanupWindow()) -
        WHOLEFILE_CLEANUP_DISCARD_RESERVE_MS -
        WHOLEFILE_CLEANUP_TERMINAL_RESERVE_MS,
    );
  }
  get hasPendingOperation(): boolean {
    return this.busy || this.current !== null;
  }
  get stateName(): string {
    return this.state;
  }
  private remaining(deadlineAt: number, cap: number, label: string): number {
    const remaining = Math.min(cap, Math.floor(deadlineAt - this.clock()));
    if (remaining <= 0)
      throw new Error(`${label} deadline expired before SQL dispatch`);
    if (
      this.wallClock() >= Date.parse(this.grant.expiresAt) &&
      deadlineAt === this.workDeadlineAt
    )
      throw new Error(`${label} grant expired before SQL dispatch`);
    return remaining;
  }
  async query(
    sql: string,
    parameters: readonly unknown[] = [],
    options: {
      phase: "work" | "cleanup";
      inspection?: boolean;
      wholefile?: WholefileSqlFile;
      deadlineAt?: number;
    } = { phase: "work" },
  ): Promise<Array<Record<string, unknown>>> {
    if (this.busy)
      throw new Error(
        "overlapping operations on the reserved target session are forbidden",
      );
    if (this.discarded)
      throw new Error("discarded target session cannot be reused");
    const cleanup = options.phase === "cleanup";
    const deadline = cleanup
      ? Math.min(
          this.startCleanupWindow() -
            WHOLEFILE_CLEANUP_DISCARD_RESERVE_MS -
            WHOLEFILE_CLEANUP_TERMINAL_RESERVE_MS,
          options.deadlineAt ?? Number.POSITIVE_INFINITY,
        )
      : Math.min(
          this.workDeadlineAt,
          options.deadlineAt ?? this.workDeadlineAt,
        );
    const cap = options.inspection
      ? this.grant.budgets.captureMs
      : this.grant.budgets.statementMs;
    const budget = this.remaining(
      deadline,
      cap,
      options.inspection ? "catalog inspection" : "statement",
    );
    this.busy = true;
    let settled = false;
    let dispatched = false;
    let operation: CancelableQuery | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (this.wallClock() >= Date.parse(this.grant.expiresAt) && !cleanup)
        throw new Error("root grant expired immediately before SQL dispatch");
      if (this.clock() >= deadline)
        throw new Error(
          "absolute work deadline expired immediately before SQL dispatch",
        );
      operation = this.session.query(sql, parameters);
      this.current = operation;
      dispatched = true;
      const executionBudget = Math.min(
        budget,
        Math.floor(deadline - this.clock()),
      );
      if (executionBudget <= 0)
        throw new Error(
          "query dispatch consumed the remaining absolute phase budget",
        );
      void operation.then(
        () => {
          settled = true;
          if (this.current === operation) this.current = null;
        },
        () => {
          settled = true;
          if (this.current === operation) this.current = null;
        },
      );
      if (options.wholefile) {
        this.canonicalDispatchCount += 1;
        this.events.push({
          event: "wholefile-dispatched",
          ordinal: options.wholefile.ordinal,
          filename: options.wholefile.filename,
          sha256: options.wholefile.sha256,
          bytes: options.wholefile.bytes,
          at: this.clock(),
        });
      }
      const bounded = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("query exceeded its absolute phase deadline")),
          executionBudget,
        );
      });
      const result = await Promise.race([operation, bounded]);
      if (options.wholefile)
        this.events.push({
          event: "wholefile-settlement-acknowledged",
          ordinal: options.wholefile.ordinal,
          sha256: options.wholefile.sha256,
          at: this.clock(),
        });
      if (options.wholefile) this.canonicalSettlementAcknowledgements += 1;
      return result;
    } catch (error) {
      if (operation && dispatched && !settled) {
        let cancelFailure: unknown = null;
        try {
          this.session.cancelCurrent();
        } catch (cancelError) {
          cancelFailure = cancelError;
          this.events.push({
            event: "cancel-request-failed",
            errorName:
              cancelError instanceof Error ? cancelError.name : "UnknownError",
            at: this.clock(),
          });
        }
        this.events.push({
          event: "cancel-requested",
          phase: options.phase,
          at: this.clock(),
        });
        const cleanupDeadlineAt = this.startCleanupWindow();
        const drainBudget = Math.floor(
          cleanupDeadlineAt -
            WHOLEFILE_CLEANUP_DISCARD_RESERVE_MS -
            this.clock(),
        );
        if (drainBudget <= 0) {
          await this.discard(cleanupDeadlineAt, true);
          const timeoutError = new Error(
            "owned query did not settle within the shared cleanup deadline",
            { cause: error },
          );
          throw cancelFailure
            ? new AggregateError([timeoutError, cancelFailure])
            : timeoutError;
        }
        let drainTimer: ReturnType<typeof setTimeout> | undefined;
        const settledInCleanup = await Promise.race([
          operation.then(
            () => true,
            () => true,
          ),
          new Promise<boolean>((resolvePromise) => {
            drainTimer = setTimeout(() => resolvePromise(false), drainBudget);
          }),
        ]);
        if (drainTimer) clearTimeout(drainTimer);
        if (!settledInCleanup) {
          await this.discard(cleanupDeadlineAt, true);
          const timeoutError = new Error(
            "owned query settlement is uncertain after cancellation",
            { cause: error },
          );
          throw cancelFailure
            ? new AggregateError([timeoutError, cancelFailure])
            : timeoutError;
        }
        if (cancelFailure)
          throw new AggregateError(
            [error, cancelFailure],
            "query failed and cancellation acknowledgement failed",
          );
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      this.busy = false;
      if (settled && this.current === operation) this.current = null;
    }
  }
  async pinPid(): Promise<number> {
    const rows = asRows(
      await this.query("SELECT pg_backend_pid() AS pid", [], {
        phase: "work",
        inspection: true,
      }),
      "backend PID",
    );
    if (rows.length !== 1)
      fail("backend PID query returned unexpected row count");
    exactKeys(rows[0], ["pid"], "backend PID row");
    const pid = Number(rows[0].pid);
    if (!Number.isSafeInteger(pid) || pid <= 0)
      fail("backend PID value is invalid");
    this.initialPid = pid;
    this.events.push({ event: "backend-pid-pinned", pid, at: this.clock() });
    return pid;
  }
  async assertPid(phase: "work" | "cleanup" = "work"): Promise<void> {
    if (this.initialPid === null)
      fail("backend PID continuity was requested before initial PID pinning");
    const rows = asRows(
      await this.query("SELECT pg_backend_pid() AS pid", [], {
        phase,
        inspection: true,
      }),
      "backend PID continuity",
    );
    const pid = Number(rows[0]?.pid);
    if (pid !== this.initialPid)
      fail(
        `reserved-session backend PID changed from ${this.initialPid} to ${pid}`,
      );
  }
  async begin(): Promise<void> {
    if (this.state !== "idle")
      fail("BEGIN is not valid in the current phase state");
    await this.query("BEGIN", [], { phase: "work" });
    this.beginAcknowledged = true;
    this.beginAcknowledgements += 1;
    this.state = "transaction";
    this.events.push({ event: "begin-acknowledged", at: this.clock() });
    await this.assertPid();
  }
  async commitConstruction(): Promise<void> {
    if (
      this.state !== "transaction" ||
      this.grant.phase !== "prefix-construction"
    )
      fail("COMMIT is available only to the prefix-construction phase");
    await this.assertPid();
    try {
      await this.query("COMMIT", [], { phase: "work" });
    } catch (error) {
      this.state = "commit-uncertain";
      this.events.push({ event: "commit-outcome-uncertain", at: this.clock() });
      throw error;
    }
    this.state = "committed";
    this.commitAcknowledgements += 1;
    this.events.push({ event: "commit-acknowledged", at: this.clock() });
    await this.assertPid();
    this.state = "idle";
  }
  async rollback(): Promise<void> {
    if (this.state !== "transaction")
      fail("private ROLLBACK requested without an open fixture transaction");
    if (this.rollbackAttempted)
      fail(
        "private ROLLBACK is write-once; prior attempt has no acknowledged outcome",
      );
    this.rollbackAttempted = true;
    const deadlineAt = this.startCleanupWindow();
    this.events.push({ event: "rollback-attempted", at: this.clock() });
    try {
      await this.query("ROLLBACK", [], { phase: "cleanup" });
    } catch (error) {
      this.state = "rollback-uncertain";
      this.events.push({
        event: "rollback-outcome-uncertain",
        at: this.clock(),
      });
      throw error;
    }
    this.state = "rolled-back";
    this.rollbackAcknowledged = true;
    this.events.push({ event: "rollback-acknowledged", at: this.clock() });
    await this.assertPid("cleanup");
    if (this.clock() > deadlineAt)
      fail("rollback exceeded its shared cleanup deadline");
  }
  async discard(
    deadlineAt = this.startCleanupWindow(),
    allowPendingOperation = false,
  ): Promise<void> {
    if (this.discardPromise) {
      await this.discardPromise;
      return;
    }
    if (this.discarded) return;
    if ((this.busy || this.current) && !allowPendingOperation)
      fail("cannot dispose session while an operation is still owned");
    const effectiveDeadlineAt = Math.min(
      deadlineAt,
      this.startCleanupWindow() - WHOLEFILE_CLEANUP_TERMINAL_RESERVE_MS,
    );
    const remaining = Math.floor(effectiveDeadlineAt - this.clock());
    if (remaining <= 0)
      fail("shared cleanup deadline expired before session disposal");
    this.discarded = true;
    this.events.push({ event: "discard-attempted", at: this.clock() });
    try {
      this.discardPromise = Promise.resolve(this.session.discard());
    } catch (error) {
      this.discardPromise = Promise.reject(error);
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.discardPromise,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  "reserved-session disposal exceeded cleanup deadline",
                ),
              ),
            remaining,
          );
        }),
      ]);
      this.discardAcknowledged = true;
      this.state = "discarded";
      this.events.push({ event: "discard-acknowledged", at: this.clock() });
    } catch (error) {
      this.discardErrorName =
        error instanceof Error ? error.name : "UnknownError";
      void this.discardPromise.catch(() => undefined);
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

export async function runWholefileControllerPureControl(
  control:
    | "deadline-before-dispatch"
    | "overlap-rejected"
    | "rollback-and-close"
    | "rollback-lost-ack"
    | "failed-discard-latched"
    | "cancel-drain-shutdown"
    | "wholefile-exact-string",
): Promise<Record<string, unknown>> {
  const grant = {
    phase: "prefix-construction",
    expiresAt: "2030-01-01T00:00:00.000Z",
    cleanupExpiresAt: "2030-01-01T00:00:20.000Z",
    budgets: {
      statementMs: control === "cancel-drain-shutdown" ? 1 : 100,
      captureMs: 100,
      cleanupMs: control === "cancel-drain-shutdown" ? 4_000 : 20_000,
    },
  } as unknown as WholefileGrant;
  const calls: Array<{ sql: string; parameters: readonly unknown[] }> = [];
  let discardCalls = 0;
  let cancelCalls = 0;
  const pendingControl: {
    settle?: (rows: Array<Record<string, unknown>>) => void;
  } = {};
  const session: CanonicalSession = {
    query(sql, parameters = []) {
      calls.push({ sql, parameters });
      if (
        (control === "overlap-rejected" && sql === "SELECT pure-pending") ||
        (control === "cancel-drain-shutdown" &&
          sql === "SELECT pure-uncooperative")
      )
        return new Promise((resolve) => {
          pendingControl.settle = resolve;
        }) as CancelableQuery;
      if (sql === "SELECT pg_backend_pid() AS pid")
        return Promise.resolve([{ pid: 71 }]) as CancelableQuery;
      if (control === "rollback-lost-ack" && sql === "ROLLBACK")
        return Promise.reject(
          new Error("pure rollback acknowledgement lost"),
        ) as CancelableQuery;
      return Promise.resolve([]) as CancelableQuery;
    },
    async release() {},
    async discard() {
      discardCalls += 1;
      if (control === "failed-discard-latched")
        throw new Error("pure shutdown failure");
    },
    cancelCurrent() {
      cancelCalls += 1;
    },
  };
  const clock = () => 0;
  const wallClock = () => Date.parse("2026-10-27T00:00:00.000Z");
  const deadline = control === "deadline-before-dispatch" ? -1 : 200;
  const controller = new WholefileController(
    session,
    grant,
    clock,
    wallClock,
    deadline,
  );
  if (control === "deadline-before-dispatch") {
    try {
      await controller.query("SELECT pure-boundary", [], { phase: "work" });
    } catch {}
  } else if (control === "overlap-rejected") {
    const first = controller.query("SELECT pure-pending", [], {
      phase: "work",
    });
    let overlapRejected = false;
    try {
      await controller.query("SELECT pure-overlap", [], { phase: "work" });
    } catch {
      overlapRejected = true;
    }
    pendingControl.settle?.([{ ok: 1 }]);
    await first;
    return {
      overlapRejected,
      calls,
      pendingAfterSettlement: controller.hasPendingOperation,
    };
  } else if (control === "rollback-and-close") {
    await controller.pinPid();
    await controller.begin();
    await controller.rollback();
    await controller.discard();
  } else if (control === "rollback-lost-ack") {
    await controller.pinPid();
    await controller.begin();
    try {
      await controller.rollback();
    } catch {}
    try {
      await controller.rollback();
    } catch {}
    await controller.discard();
    return {
      calls,
      rollbackAcknowledged: controller.rollbackAcknowledged,
      rollbackAttempted: controller.rollbackAttempted,
      discardAcknowledged: controller.discardAcknowledged,
      events: controller.events,
    };
  } else if (control === "failed-discard-latched") {
    try {
      await controller.discard();
    } catch {}
    try {
      await controller.discard();
    } catch {}
  } else if (control === "cancel-drain-shutdown") {
    try {
      await controller.query("SELECT pure-uncooperative", [], {
        phase: "work",
      });
    } catch {}
    return {
      calls,
      cancelCalls,
      discardCalls,
      discardAcknowledged: controller.discardAcknowledged,
      pendingAfterShutdown: controller.hasPendingOperation,
      state: controller.stateName,
      events: controller.events,
    };
  } else {
    const sql =
      "CREATE TABLE pure_control (id int);\n--> statement-breakpoint\nCREATE INDEX pure_control_id ON pure_control (id);";
    const file: WholefileSqlFile = {
      ordinal: 4,
      filename: "0004_pure_control.sql",
      path: "apps/web/drizzle/0004_pure_control.sql",
      sha256: sha256WholefileGrant(sql),
      bytes: Buffer.byteLength(sql),
      sql,
    };
    await controller.query(sql, [], { phase: "work", wholefile: file });
    return {
      calls,
      dispatchCount: controller.canonicalDispatchCount,
      events: controller.events,
    };
  }
  return {
    calls,
    beginAcknowledged: controller.beginAcknowledged,
    rollbackAcknowledged: controller.rollbackAcknowledged,
    discardAcknowledged: controller.discardAcknowledged,
    discardCalls,
    events: controller.events,
    state: controller.stateName,
  };
}

const EVIDENCE_ROOT =
  "apps/web/scripts/recovery/.work/canonical-wholefile-evidence";
const GRANT_ROOT = "apps/web/scripts/recovery/.work/canonical-wholefile-grants";

function withinRoot(root: string, path: string): boolean {
  const physicalRoot = resolve(root);
  const physicalPath = resolve(path);
  const rel = relative(physicalRoot, physicalPath);
  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith(`..${sep}`) &&
    physicalPath.startsWith(`${physicalRoot}${sep}`)
  );
}

async function ensurePrivateDirectory(
  root: string,
  repoRoot: string,
): Promise<string> {
  const absolute = resolve(repoRoot, root);
  const repo = await realpath(repoRoot);
  if (!withinRoot(repo, absolute))
    fail("artifact path escapes the physical repository root");
  await mkdir(absolute, { recursive: true, mode: 0o700 });
  const stat = await lstat(absolute);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
    fail("artifact/grant root must be a private nonsymlink directory");
  const actual = await realpath(absolute);
  if (actual !== absolute) fail("artifact/grant root traverses a symlink");
  return absolute;
}

async function writeOnceArtifact(input: {
  root: string;
  path: string;
  value: unknown;
  deadlineAt: number;
  clock: () => number;
  artifactMs: number;
}): Promise<{ path: string; sha256: string; bytes: number }> {
  const relativePath = input.path;
  if (
    relativePath.startsWith("/") ||
    relativePath.split(/[\\/]/).some((part) => part === ".." || part === "")
  )
    fail("artifact path is not a safe relative write-once name");
  const deadline = Math.min(input.deadlineAt, input.clock() + input.artifactMs);
  if (input.clock() >= deadline)
    fail("artifact write deadline expired before dispatch");
  const path = resolve(input.root, relativePath);
  if (!withinRoot(input.root, path))
    fail("artifact path escapes the private run root");
  const parent = dirname(path);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const parentStat = await lstat(parent);
  if (
    !parentStat.isDirectory() ||
    parentStat.isSymbolicLink() ||
    (parentStat.mode & 0o077) !== 0 ||
    (await realpath(parent)) !== parent
  )
    fail(
      "artifact parent must remain a private nonsymlink directory beneath the run root",
    );
  const contents = `${stableJson(input.value)}\n`;
  const bytes = Buffer.from(contents, "utf8");
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(path, "wx", 0o600);
    if (input.clock() >= deadline)
      fail("artifact write deadline expired before bytes");
    await handle.writeFile(bytes);
    await handle.sync();
    return {
      path: relative(input.root, path),
      sha256: sha256WholefileGrant(bytes),
      bytes: bytes.byteLength,
    };
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "EEXIST"
    )
      fail(`write-once artifact collision at ${relative(input.root, path)}`);
    throw error;
  } finally {
    await handle?.close();
  }
}

function readClock(): { monotonic: () => number; wall: () => number } {
  return { monotonic: () => performance.now(), wall: () => Date.now() };
}

async function readCanonicalSqlFiles(
  webRoot: string,
  deadlineAt: number,
  clock: () => number,
): Promise<WholefileSqlFile[]> {
  const result: WholefileSqlFile[] = [];
  for (const [
    ordinal,
    [filename, expectedHash],
  ] of CANONICAL_MIGRATIONS.entries()) {
    if (clock() >= deadlineAt)
      fail("canonical file read exceeded work deadline");
    const path = resolve(webRoot, "drizzle", filename);
    const raw = await readFile(path);
    const digest = sha256WholefileGrant(raw);
    if (
      digest !== expectedHash ||
      digest !== CANONICAL_FILE_MANIFEST[ordinal]?.sha256
    )
      fail(`canonical file ${filename} differs from its exact frozen SHA-256`);
    const sql = raw.toString("utf8");
    if (!Buffer.from(sql, "utf8").equals(raw))
      fail(`${filename} does not round-trip as exact UTF-8`);
    result.push({
      ordinal,
      filename,
      path: `apps/web/drizzle/${filename}`,
      sha256: digest,
      bytes: raw.byteLength,
      sql,
    });
  }
  for (const [path, expectedHash] of Object.entries(
    INHERITED_METADATA_SHA256,
  )) {
    const bytes = await readFile(resolve(webRoot, "drizzle", path));
    if (sha256WholefileGrant(bytes) !== expectedHash)
      fail(`inherited metadata ${path} changed`);
  }
  assertWholefileUnitInventory(result);
  return result;
}

function validateGrantBytes(
  grant: WholefileGrant,
  bytes: string,
  digest: string,
): void {
  if (!isHash(digest) || sha256WholefileGrant(bytes) !== digest)
    fail("grant file byte digest differs");
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes) as unknown;
  } catch {
    fail("grant file is not valid JSON");
  }
  if (stableJson(parsed) !== stableJson(grant))
    fail("grant bytes and validated grant object differ");
}

function validateRuntimePin(
  grant: WholefileGrant,
  source: RuntimeSourceObservation,
): void {
  const expected = {
    nodeVersion: source.nodeVersion,
    pnpmVersion: source.pnpmVersion,
    postgresVersion: source.postgresVersion,
    drizzleKitVersion: source.drizzleKitVersion,
    drizzleOrmVersion: source.drizzleOrmVersion,
    lockfileSha256: source.lockfileSha256,
  };
  if (stableJson(grant.runtime) !== stableJson(expected))
    fail("runtime and lockfile evidence differs from source observer");
}

async function preflight(input: {
  repoRoot: string;
  webRoot: string;
  grant: WholefileGrant;
  grantBytes: string;
  grantSha256: string;
  clock: ReturnType<typeof readClock>;
}): Promise<{
  source: Awaited<ReturnType<typeof observeWholefileSource>>;
  sqlFiles: WholefileSqlFile[];
}> {
  validateWholefileGrant(input.grant, input.clock.wall());
  validateGrantBytes(input.grant, input.grantBytes, input.grantSha256);
  const source = await observeWholefileSource({
    repoRoot: input.repoRoot,
    webRoot: input.webRoot,
  });
  if (
    input.grant.sourceCommit !== source.commit ||
    input.grant.sourceTreeSha256 !== source.treeSha256
  )
    fail("grant source commit/tree differs from the current clean checkout");
  exactHashList(input.grant.sourceFiles, source.sourceFiles, "owned source");
  exactHashList(
    input.grant.dependencyFiles,
    source.dependencyFiles,
    "inherited source/dependency",
  );
  exactHashList(
    input.grant.inheritedInputs,
    WHOLEFILE_INHERITED_INPUTS,
    "inherited Drizzle metadata input",
  );
  validateRuntimePin(input.grant, source.runtime);
  const sqlFiles = await readCanonicalSqlFiles(
    input.webRoot,
    input.clock.monotonic() + input.grant.budgets.overallMs,
    input.clock.monotonic,
  );
  return { source, sqlFiles };
}

async function archiveSnapshot(
  append: (
    path: string,
    value: unknown,
    deadlineAt: number,
  ) => Promise<unknown>,
  prefix: string,
  snapshot: WholefileSnapshot,
  deadlineAt: number,
): Promise<void> {
  await append(`${prefix}/catalog.json`, snapshot.catalog, deadlineAt);
  await append(
    `${prefix}/supplemental.json`,
    snapshot.supplemental,
    deadlineAt,
  );
  await append(
    `${prefix}/relationships.json`,
    snapshot.relationships,
    deadlineAt,
  );
  await append(
    `${prefix}/original-ledger.json`,
    snapshot.originalLedger,
    deadlineAt,
  );
  await append(
    `${prefix}/installation-ledger.json`,
    snapshot.installationLedger,
    deadlineAt,
  );
  await append(
    `${prefix}/table-row-coverage.json`,
    { tables: snapshot.tables, rowCounts: snapshot.rowCounts },
    deadlineAt,
  );
  await append(
    `${prefix}/sequence-coverage.json`,
    { sequences: snapshot.sequences, defaults: snapshot.sequenceDefaults },
    deadlineAt,
  );
  await append(`${prefix}/identity.json`, snapshot.identity, deadlineAt);
  await append(`${prefix}/hashes.json`, snapshot.hashes, deadlineAt);
}

function assertRootBaselineMatches(
  snapshot: WholefileSnapshot,
  grant: WholefileGrant,
  label: string,
): void {
  assertSnapshotBaseline(snapshot, grant.target.baseline, label);
  if (
    snapshot.pgcryptoInstalledVersion !==
      grant.target.pgcryptoInstalledVersion ||
    snapshot.pgcryptoSchema !== grant.target.pgcryptoSchema
  )
    fail(
      `${label} extension closure differs from the independent root profile`,
    );
}

type PhaseInput = {
  repoRoot: string;
  webRoot: string;
  connectionString: string;
  grantPath: string;
  clock?: () => number;
  wallClock?: () => number;
};

type ResolvedPhaseInput = Omit<
  PhaseInput,
  "grantPath" | "clock" | "wallClock"
> & {
  grant: WholefileGrant;
  grantBytes: string;
  grantSha256: string;
  clock?: () => number;
  wallClock?: () => number;
};

export type WholefileRootGrant = {
  grant: WholefileGrant;
  bytes: string;
  sha256: string;
};

export async function readRootWholefileGrant(input: {
  repoRoot: string;
  grantPath: string;
}): Promise<WholefileRootGrant> {
  const lexicalGrantRoot = resolve(input.repoRoot, GRANT_ROOT);
  const rootStat = await lstat(lexicalGrantRoot);
  const grantRoot = await realpath(lexicalGrantRoot);
  if (
    !rootStat.isDirectory() ||
    rootStat.isSymbolicLink() ||
    (rootStat.mode & 0o077) !== 0 ||
    grantRoot !== lexicalGrantRoot ||
    (process.getuid && rootStat.uid !== process.getuid())
  )
    fail("root grant directory must be a private owned nonsymlink directory");
  const lexicalPath = resolve(input.repoRoot, input.grantPath);
  const lexicalStat = await lstat(lexicalPath);
  if (
    !lexicalStat.isFile() ||
    lexicalStat.isSymbolicLink() ||
    (lexicalStat.mode & 0o077) !== 0
  )
    fail("root grant must be a private nonsymlink regular file");
  const grantPath = await realpath(lexicalPath);
  if (!withinRoot(grantRoot, grantPath))
    fail("root grant path escapes the private grant root");
  if (process.getuid && lexicalStat.uid !== process.getuid())
    fail("root grant is not owned by the current trusted operator");
  const bytes = await readFile(grantPath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(bytes) as unknown;
  } catch {
    fail("root grant is not valid JSON");
  }
  validateWholefileGrant(parsed);
  const grant = parsed as WholefileGrant;
  if (grantPath !== resolve(grantRoot, `${grant.runId}.json`))
    fail("root grant filename does not match its unique run identity");
  if (`${stableJson(grant)}\n` !== bytes)
    fail("root grant JSON bytes are not their exact stable persisted form");
  return { grant, bytes, sha256: sha256WholefileGrant(bytes) };
}

export async function runWholefilePrefixConstruction(
  input: PhaseInput,
): Promise<WholefilePhaseResult> {
  const rootGrant = await readRootWholefileGrant(input);
  const { grant } = rootGrant;
  if (grant.phase !== "prefix-construction")
    fail("prefix constructor received another grant purpose");
  const resolved: ResolvedPhaseInput = {
    ...input,
    grant,
    grantBytes: rootGrant.bytes,
    grantSha256: rootGrant.sha256,
  };
  return runWholefilePhase(resolved, "prefix-construction");
}

export async function runWholefileRollbackObservation(
  input: PhaseInput,
): Promise<WholefilePhaseResult> {
  const rootGrant = await readRootWholefileGrant(input);
  const { grant } = rootGrant;
  if (grant.phase !== "rollback-observation")
    fail("rollback observer received another grant purpose");
  const resolved: ResolvedPhaseInput = {
    ...input,
    grant,
    grantBytes: rootGrant.bytes,
    grantSha256: rootGrant.sha256,
  };
  return runWholefilePhase(resolved, "rollback-observation");
}

export async function runWholefileNegativeControl(
  input: PhaseInput,
): Promise<WholefilePhaseResult> {
  const rootGrant = await readRootWholefileGrant(input);
  const { grant } = rootGrant;
  if (grant.phase !== "negative-control")
    fail("negative-control runner received another grant purpose");
  const resolved: ResolvedPhaseInput = {
    ...input,
    grant,
    grantBytes: rootGrant.bytes,
    grantSha256: rootGrant.sha256,
  };
  return runWholefilePhase(resolved, "negative-control");
}

async function runWholefilePhase(
  input: ResolvedPhaseInput,
  phase: WholefileGrant["phase"],
): Promise<WholefilePhaseResult> {
  const clock = {
    monotonic: input.clock ?? (() => performance.now()),
    wall: input.wallClock ?? (() => Date.now()),
  };
  const checked = await preflight({ ...input, clock });
  const grant = input.grant;
  const target = expectedTarget(
    grant.target.targetId,
    grant.candidateOrdinal,
    grant.targetKind,
    "controlKind" in grant ? grant.controlKind : undefined,
  );
  if (grant.phase !== phase) fail("phase entry point and grant phase differ");
  assertWholefileConnectionUrl(input.connectionString, target);
  const artifactRoot = await ensurePrivateDirectory(
    EVIDENCE_ROOT,
    input.repoRoot,
  ).then((parent) => resolve(parent, grant.runId));
  if (!withinRoot(resolve(input.repoRoot, EVIDENCE_ROOT), artifactRoot))
    fail("run artifact directory escaped private evidence root");
  await mkdir(artifactRoot, { recursive: false, mode: 0o700 });
  const artifactStat = await lstat(artifactRoot);
  if (
    !artifactStat.isDirectory() ||
    artifactStat.isSymbolicLink() ||
    (artifactStat.mode & 0o077) !== 0
  )
    fail("run evidence directory must be private and nonsymlink");
  const artifacts: Array<{ path: string; sha256: string; bytes: number }> = [];
  const started = clock.monotonic();
  const expiryRemainingMs = Math.max(
    0,
    Date.parse(grant.expiresAt) - clock.wall(),
  );
  const workDeadlineAt = Math.min(
    started + grant.budgets.overallMs,
    started + expiryRemainingMs,
  );
  const append = async (path: string, value: unknown, deadlineAt: number) => {
    const row = await writeOnceArtifact({
      root: artifactRoot,
      path,
      value,
      deadlineAt,
      clock: clock.monotonic,
      artifactMs: grant.budgets.artifactMs,
    });
    artifacts.push(row);
    return row;
  };
  const persistPreSessionHold = async (input: {
    error: unknown;
    stage: "before-acquisition" | "acquisition";
    connectionMayHaveBeenEstablished: boolean;
    guardedTargetConnectCalls: number;
    guardedSocketAttempts: number;
    guardedFetchAttempts: number;
  }): Promise<void> => {
    const cleanupDeadlineAt = Math.min(
      clock.monotonic() + grant.budgets.cleanupMs,
      clock.monotonic() +
        Math.max(0, Date.parse(grant.cleanupExpiresAt) - clock.wall()),
    );
    const description = {
      evidenceClassification: "HOLD",
      phase,
      runId: grant.runId,
      targetId: target.targetId,
      stage: input.stage,
      sessionAcquisitionAcknowledged: false,
      sessionReturnedToFixture: false,
      driverShutdownOutcome:
        input.stage === "acquisition"
          ? "unknown-after-acquisition-failure"
          : "not-started",
      connectionMayHaveBeenEstablished: input.connectionMayHaveBeenEstablished,
      guardedTargetConnectCalls: input.guardedTargetConnectCalls,
      guardedSocketAttempts: input.guardedSocketAttempts,
      guardedFetchAttempts: input.guardedFetchAttempts,
      beginAcknowledged: false,
      canonicalDispatchCount: 0,
      commitAcknowledgements: 0,
      rollbackAcknowledged: false,
      discardAcknowledged: false,
      errorName:
        input.error instanceof Error ? input.error.name : "UnknownError",
      errorMessage:
        input.error instanceof Error
          ? input.error.message.slice(0, 256)
          : "non-Error pre-session failure",
      rootRatified: false,
      metadataAdmission: false,
    };
    await append("failure.json", description, cleanupDeadlineAt);
    const terminal = {
      ...description,
      independentRootReview: "required-after-fixture-session-close",
      artifacts: artifacts.map((artifact) => ({ ...artifact })),
    };
    await append("terminal.json", terminal, cleanupDeadlineAt);
    await append(
      "index.json",
      {
        evidenceClassification: "HOLD",
        includesIndexItself: false,
        files: artifacts.map((artifact) => ({ ...artifact })),
        terminalSha256: sha256WholefileGrant(
          Buffer.from(`${stableJson(terminal)}\n`, "utf8"),
        ),
        rootRatified: false,
        metadataAdmission: false,
      },
      cleanupDeadlineAt,
    );
  };
  await append(
    "inputs.json",
    {
      evidenceClassification: "observed-unreviewed",
      planSha256: grant.planSha256,
      stageBRootReceiptSha256: grant.stageBRootReceiptSha256,
      purpose: grant.purpose,
      phase: grant.phase,
      sourceCommit: checked.source.commit,
      sourceTreeSha256: checked.source.treeSha256,
      sourceFiles: checked.source.sourceFiles,
      dependencyFiles: checked.source.dependencyFiles,
      runtime: grant.runtime,
      target,
      extensionProvenance: grant.extensionProvenance,
      candidateOrdinal: grant.candidateOrdinal,
      predecessorThroughOrdinal: grant.target.predecessorThroughOrdinal,
      constructionReceiptSha256:
        "constructionReceiptSha256" in grant
          ? grant.constructionReceiptSha256
          : null,
      controlPreparationReceiptSha256:
        "controlPreparationReceiptSha256" in grant
          ? grant.controlPreparationReceiptSha256
          : null,
      canonicalInputs: checked.sqlFiles.map(
        ({ ordinal, filename, sha256: digest, bytes }) => ({
          ordinal,
          filename,
          sha256: digest,
          bytes,
        }),
      ),
      inheritedInputs: WHOLEFILE_INHERITED_INPUTS,
      unitInventory: {
        count: WHOLEFILE_UNIT_COUNT,
        sha256: WHOLEFILE_UNIT_INVENTORY_SHA256,
        dispatchMode: "provenance-only-never-dispatched",
      },
      staticReview: wholefileStaticReviewSummary(),
      grantSha256: input.grantSha256,
      budgets: grant.budgets,
      metadataAdmission: false,
      rootRatified: false,
    },
    workDeadlineAt,
  );
  const artifactParent = await realpath(resolve(input.repoRoot, EVIDENCE_ROOT));
  if (!withinRoot(artifactParent, artifactRoot))
    fail("run evidence directory has an unexpected physical root");
  if (clock.monotonic() >= workDeadlineAt) {
    await persistPreSessionHold({
      error: new Error(
        "phase work deadline expired before connection acquisition",
      ),
      stage: "before-acquisition",
      connectionMayHaveBeenEstablished: false,
      guardedTargetConnectCalls: 0,
      guardedSocketAttempts: 0,
      guardedFetchAttempts: 0,
    });
    return {
      runId: grant.runId,
      phase,
      targetId: target.targetId,
      candidateOrdinal: grant.candidateOrdinal,
      status: "HOLD",
      artifactRoot,
      canonicalFileDispatchCount: 0,
      ddlAcknowledgements: 0,
      beginAcknowledged: false,
      commitAcknowledgements: 0,
      rollbackAcknowledged: false,
      discardAcknowledged: false,
      independentRootReview: "required-after-fixture-session-close",
      metadataAdmission: false,
      rootRatified: false,
    };
  }
  const egressGuard = installWholefileEgressGuard();
  let session: CanonicalSession;
  try {
    const { default: postgres } = await import("postgres");
    const factory: PostgresJsFactory = (url, options) => postgres(url, options);
    const connectTimeoutMs = Math.min(
      grant.budgets.connectMs,
      Math.floor(workDeadlineAt - clock.monotonic()),
    );
    const cleanupExpiryRemaining = Math.floor(
      Date.parse(grant.cleanupExpiresAt) - clock.wall(),
    );
    const acquisitionCleanupMs = Math.min(
      grant.budgets.cleanupMs,
      cleanupExpiryRemaining - connectTimeoutMs,
    );
    if (connectTimeoutMs <= 0 || acquisitionCleanupMs <= 0)
      fail(
        "insufficient root-authorized absolute time remains for acquisition and bounded shutdown",
      );
    session = await acquirePostgresJsReservedSession({
      connectionString: input.connectionString,
      target: {
        role: grant.target.role,
        databaseName: grant.target.databaseName,
        host: `${grant.target.host}:${grant.target.port}`,
      },
      connectTimeoutMs,
      cleanupMs: acquisitionCleanupMs,
      verifiedPackageVersion: grant.runtime.postgresVersion,
      factory,
    });
  } catch (error) {
    egressGuard.restore();
    try {
      await persistPreSessionHold({
        error,
        stage: "acquisition",
        connectionMayHaveBeenEstablished: true,
        guardedTargetConnectCalls: egressGuard.targetConnectCalls(),
        guardedSocketAttempts: egressGuard.socketAttempts(),
        guardedFetchAttempts: egressGuard.fetchAttempts(),
      });
    } catch (artifactError) {
      throw new AggregateError(
        [error, artifactError],
        "whole-file connection acquisition failed and HOLD artifacts could not be persisted",
      );
    }
    return {
      runId: grant.runId,
      phase,
      targetId: target.targetId,
      candidateOrdinal: grant.candidateOrdinal,
      status: "HOLD",
      artifactRoot,
      canonicalFileDispatchCount: 0,
      ddlAcknowledgements: 0,
      beginAcknowledged: false,
      commitAcknowledgements: 0,
      rollbackAcknowledged: false,
      discardAcknowledged: false,
      independentRootReview: "required-after-fixture-session-close",
      metadataAdmission: false,
      rootRatified: false,
    };
  }
  const controller = new WholefileController(
    session,
    grant,
    clock.monotonic,
    clock.wall,
    workDeadlineAt,
  );
  let terminalFailure: unknown = null;
  let baselineBefore: WholefileSnapshot | null = null;
  let inTransaction: WholefileSnapshot | null = null;
  let afterRollback: WholefileSnapshot | null = null;
  let afterPreconditionDenial: WholefileSnapshot | null = null;
  let expectedErrorObserved = false;
  let pgcryptoPreconditionReached = false;
  const remainingCaptureDeadline = () =>
    Math.min(workDeadlineAt, clock.monotonic() + grant.budgets.captureMs);
  const query = (
    sql: string,
    parameters?: readonly unknown[],
    deadlineAt?: number,
  ) =>
    controller.query(sql, parameters, {
      phase: "work",
      inspection: true,
      deadlineAt,
    });
  try {
    const pid = await controller.pinPid();
    const initialIdentity = await readIdentity(query, grant);
    if (initialIdentity.serverAddress !== grant.target.serverAddress)
      fail("initial target address differs from the root-attested raw CIDR");
    const currentSessions = asRows(
      await query(PROFILE_SQL.otherSessions),
      "initial other sessions",
    );
    if (currentSessions.length !== 0)
      fail("another target session exists before whole-file phase");
    baselineBefore = await captureWholefileSnapshot({
      query,
      grant,
      deadlineAt: remainingCaptureDeadline(),
      clock: clock.monotonic,
    });
    await archiveSnapshot(append, "before", baselineBefore, workDeadlineAt);

    if (
      phase === "prefix-construction" &&
      grant.phase === "prefix-construction"
    ) {
      assertRootBaselineMatches(
        baselineBefore,
        grant,
        "initial root-attested empty baseline",
      );
      if (grant.constructionFileCount > 9)
        assertWholefilePgcryptoPrivilege(baselineBefore.identity);
      for (const file of checked.sqlFiles.slice(
        0,
        grant.constructionFileCount,
      )) {
        if (clock.monotonic() >= workDeadlineAt)
          fail(
            "construction overall deadline expired before next canonical file",
          );
        const perFileDeadline = Math.min(
          workDeadlineAt,
          clock.monotonic() + grant.budgets.fileMs,
        );
        await controller.begin();
        await controller.query(
          "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)",
          [`${grant.budgets.statementMs}ms`, `${grant.budgets.lockMs}ms`],
          { phase: "work" },
        );
        const dispatchCountBefore = controller.canonicalDispatchCount;
        const fileQuery = controller.query(file.sql, [], {
          phase: "work",
          wholefile: file,
          deadlineAt: perFileDeadline,
        });
        await fileQuery;
        if (controller.canonicalDispatchCount !== dispatchCountBefore + 1)
          fail("construction file was not dispatched exactly once");
        await controller.assertPid();
        await controller.commitConstruction();
        if (clock.monotonic() > perFileDeadline)
          fail(
            "construction file exceeded its original finite per-file deadline",
          );
        const postCommit = await captureWholefileSnapshot({
          query,
          grant,
          deadlineAt: remainingCaptureDeadline(),
          clock: clock.monotonic,
          expectedPgcrypto:
            file.ordinal >= 9
              ? WHOLEFILE_TARGET_PROFILE.pgcryptoVersion
              : grant.target.pgcryptoInstalledVersion,
        });
        expectedCandidatePostExtension(postCommit, file.ordinal);
        if (postCommit.originalLedger.rows.length !== 0)
          fail("construction touched the original Drizzle ledger");
        await archiveSnapshot(
          append,
          `construction/file-${String(file.ordinal).padStart(4, "0")}`,
          postCommit,
          workDeadlineAt,
        );
        await append(
          `construction/file-${String(file.ordinal).padStart(4, "0")}-receipt.json`,
          {
            evidenceClassification: "observed-unreviewed",
            ordinal: file.ordinal,
            filename: file.filename,
            sha256: file.sha256,
            bytes: file.bytes,
            queryDispatchCount: 1,
            pid,
            beginAcknowledged: controller.beginAcknowledged,
            commitAcknowledged: controller.commitAcknowledgements > 0,
            postCommitBaselineHashes: postCommit.hashes,
            appliedCanonicalLedgerRow: false,
            metadataAdmission: false,
          },
          workDeadlineAt,
        );
      }
    } else {
      assertRootBaselineMatches(
        baselineBefore,
        grant,
        "root-bound predecessor baseline",
      );
      const precondition = evaluateWholefileCandidatePrecondition(
        grant.candidateOrdinal,
        baselineBefore.pgcryptoInstalledVersion,
      );
      if (phase === "rollback-observation" && grant.candidateOrdinal === 9)
        assertWholefilePgcryptoPrivilege(baselineBefore.identity);
      pgcryptoPreconditionReached = grant.candidateOrdinal === 9;
      if (
        phase === "negative-control" &&
        grant.purpose === WHOLEFILE_CONTROL_PURPOSE &&
        grant.controlKind === "pgcrypto-present-before-0009"
      ) {
        if (
          precondition.ready ||
          precondition.observedVersion !==
            WHOLEFILE_TARGET_PROFILE.pgcryptoVersion
        )
          fail(
            "wrong-profile control did not reach the exact shared pgcrypto-absence predicate",
          );
        await controller.assertPid();
        afterPreconditionDenial = await captureWholefileSnapshot({
          query,
          grant,
          deadlineAt: remainingCaptureDeadline(),
          clock: clock.monotonic,
        });
        assertRootBaselineMatches(
          afterPreconditionDenial,
          grant,
          "wrong-profile baseline after shared absence denial",
        );
        await archiveSnapshot(
          append,
          "after-precondition-denial",
          afterPreconditionDenial,
          workDeadlineAt,
        );
        await controller.discard();
      } else {
        if (!precondition.ready)
          fail("candidate pgcrypto absence precondition failed before BEGIN");
        await controller.begin();
        await controller.assertPid();
        await controller.query(
          "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)",
          [`${grant.budgets.statementMs}ms`, `${grant.budgets.lockMs}ms`],
        );
        const candidate = checked.sqlFiles[grant.candidateOrdinal];
        if (!candidate)
          fail(
            "candidate file is absent from the exact thirteen-entry manifest",
          );
        const fileDeadline = Math.min(
          workDeadlineAt,
          clock.monotonic() + grant.budgets.fileMs,
        );
        const dispatchCountBefore = controller.canonicalDispatchCount;
        await controller.query(candidate.sql, [], {
          phase: "work",
          wholefile: candidate,
          deadlineAt: fileDeadline,
        });
        if (controller.canonicalDispatchCount !== dispatchCountBefore + 1)
          fail("candidate whole-file query was not dispatched exactly once");
        await controller.assertPid();
        inTransaction = await captureWholefileSnapshot({
          query,
          grant,
          deadlineAt: Math.min(
            fileDeadline,
            clock.monotonic() + grant.budgets.captureMs,
          ),
          clock: clock.monotonic,
          expectedPgcrypto:
            grant.candidateOrdinal >= 9
              ? WHOLEFILE_TARGET_PROFILE.pgcryptoVersion
              : grant.target.pgcryptoInstalledVersion,
        });
        expectedCandidatePostExtension(inTransaction, grant.candidateOrdinal);
        await archiveSnapshot(
          append,
          "in-transaction",
          inTransaction,
          workDeadlineAt,
        );
        if (
          phase === "negative-control" &&
          grant.purpose === WHOLEFILE_CONTROL_PURPOSE &&
          grant.controlKind === "post-file-error-0002"
        ) {
          if (grant.candidateOrdinal !== 2)
            fail("post-file error control is mapped to a different candidate");
          try {
            await controller.query(
              "SELECT 1 / 0 AS stage_c_expected_error",
              [],
              { phase: "work" },
            );
          } catch (error) {
            const candidateError = error as { code?: unknown };
            if (candidateError?.code !== "22012") throw error;
            expectedErrorObserved = true;
          }
          if (!expectedErrorObserved)
            fail("fixed post-file control did not observe real SQLSTATE 22012");
        }
        await controller.rollback();
        afterRollback = await captureWholefileSnapshot({
          query: async (sql, parameters) =>
            controller.query(sql, parameters, {
              phase: "cleanup",
              inspection: true,
            }),
          grant,
          deadlineAt: controller.cleanupInspectionDeadline,
          clock: clock.monotonic,
        });
        assertRootBaselineMatches(
          afterRollback,
          grant,
          "post-rollback same-target baseline",
        );
        await archiveSnapshot(
          append,
          "after-rollback",
          afterRollback,
          controller.cleanupInspectionDeadline,
        );
      }
    }
    if (controller.stateName === "transaction")
      fail("phase reached terminal handling with an open transaction");
    if (controller.stateName !== "discarded") await controller.discard();
  } catch (error) {
    terminalFailure = error;
    const cleanupDeadlineAt = controller.startCleanupWindow();
    if (
      controller.stateName === "transaction" &&
      !controller.hasPendingOperation
    ) {
      try {
        await controller.rollback();
      } catch (rollbackError) {
        terminalFailure = new AggregateError(
          [error, rollbackError],
          "whole-file trial and rollback both failed",
        );
      }
    }
    if (
      controller.stateName !== "discarded" &&
      !controller.hasPendingOperation
    ) {
      try {
        await controller.discard(cleanupDeadlineAt);
      } catch (discardError) {
        terminalFailure = new AggregateError(
          [terminalFailure, discardError],
          "whole-file cleanup acknowledgement is uncertain",
        );
      }
    }
  }
  const success = !terminalFailure;
  const cleanupDeadlineAt =
    controller.cleanupDeadline ??
    Math.min(
      clock.monotonic() + grant.budgets.cleanupMs,
      clock.monotonic() +
        Math.max(0, Date.parse(grant.cleanupExpiresAt) - clock.wall()),
    );
  let artifactFailure: unknown = null;
  let terminalReceipt: Record<string, unknown> | null = null;
  try {
    terminalReceipt = {
      evidenceClassification: success ? "observed-unreviewed" : "HOLD",
      purpose: grant.purpose,
      phase,
      runId: grant.runId,
      targetId: target.targetId,
      targetDatabase: target.databaseName,
      candidateOrdinal: grant.candidateOrdinal,
      predecessorThroughOrdinal: grant.target.predecessorThroughOrdinal,
      baseline: baselineBefore?.hashes ?? null,
      inTransaction: inTransaction?.hashes ?? null,
      afterRollback: afterRollback?.hashes ?? null,
      afterPreconditionDenial: afterPreconditionDenial?.hashes ?? null,
      canonicalFileDispatchCount: controller.canonicalDispatchCount,
      canonicalSettlementAcknowledgements:
        controller.canonicalSettlementAcknowledgements,
      beginAcknowledged: controller.beginAcknowledged,
      commitAcknowledgements: controller.commitAcknowledgements,
      beginAcknowledgements: controller.beginAcknowledgements,
      rollbackAcknowledged: controller.rollbackAcknowledged,
      discardAcknowledged: controller.discardAcknowledged,
      pendingOperationAtTerminal: controller.hasPendingOperation,
      pgcryptoAbsencePredicateReached: pgcryptoPreconditionReached,
      expectedSqlState22012Observed: expectedErrorObserved,
      noCanonicalExecutionClaim: true,
      originalLedgerAdoption: false,
      metadataAdmission: false,
      runtimeManifestApproval: false,
      reviewId: null,
      reviewedBy: null,
      rootRatified: false,
      independentRootReview: "required-after-fixture-session-close",
      transactionEvents: controller.events,
      guardedTargetConnectCalls: egressGuard.targetConnectCalls(),
      guardedSocketAttempts: egressGuard.socketAttempts(),
      guardedFetchAttempts: egressGuard.fetchAttempts(),
      terminalErrorName:
        terminalFailure instanceof Error ? terminalFailure.name : null,
      terminalErrorMessage:
        terminalFailure instanceof Error
          ? terminalFailure.message.slice(0, 256)
          : null,
      artifacts: artifacts.map((artifact) => ({ ...artifact })),
    };
    await append("terminal.json", terminalReceipt, cleanupDeadlineAt);
    const index = {
      evidenceClassification: success ? "observed-unreviewed" : "HOLD",
      includesIndexItself: false,
      files: artifacts.map((artifact) => ({ ...artifact })),
      terminalSha256: sha256WholefileGrant(
        Buffer.from(`${stableJson(terminalReceipt)}\n`, "utf8"),
      ),
      metadataAdmission: false,
      rootRatified: false,
    };
    await append("index.json", index, cleanupDeadlineAt);
  } catch (error) {
    artifactFailure = error;
  }
  if (artifactFailure) {
    egressGuard.restore();
    if (terminalFailure)
      throw new AggregateError(
        [terminalFailure, artifactFailure],
        "whole-file HOLD and terminal artifact persistence failed",
      );
    throw artifactFailure;
  }
  const controlSuccess =
    grant.phase === "negative-control" &&
    ((grant.purpose === WHOLEFILE_CONTROL_PURPOSE &&
      grant.controlKind === "post-file-error-0002" &&
      expectedErrorObserved &&
      controller.rollbackAcknowledged &&
      afterRollback !== null &&
      controller.discardAcknowledged) ||
      (grant.purpose === WHOLEFILE_CONTROL_PURPOSE &&
        grant.controlKind === "pgcrypto-present-before-0009" &&
        pgcryptoPreconditionReached &&
        controller.canonicalDispatchCount === 0 &&
        afterPreconditionDenial !== null &&
        controller.discardAcknowledged));
  if (!success) {
    egressGuard.restore();
    return {
      runId: grant.runId,
      phase,
      targetId: target.targetId,
      candidateOrdinal: grant.candidateOrdinal,
      status: "HOLD",
      artifactRoot,
      canonicalFileDispatchCount: controller.canonicalDispatchCount,
      ddlAcknowledgements: controller.canonicalSettlementAcknowledgements,
      beginAcknowledged: controller.beginAcknowledged,
      commitAcknowledgements: controller.commitAcknowledgements,
      rollbackAcknowledged: controller.rollbackAcknowledged,
      discardAcknowledged: controller.discardAcknowledged,
      independentRootReview: "required-after-fixture-session-close",
      metadataAdmission: false,
      rootRatified: false,
    };
  }
  egressGuard.restore();
  return {
    runId: grant.runId,
    phase,
    targetId: target.targetId,
    candidateOrdinal: grant.candidateOrdinal,
    status:
      phase === "prefix-construction"
        ? "constructed-prefix"
        : controlSuccess
          ? "expected-control-observed-unreviewed"
          : "observed-unreviewed",
    artifactRoot,
    canonicalFileDispatchCount: controller.canonicalDispatchCount,
    ddlAcknowledgements: controller.canonicalSettlementAcknowledgements,
    beginAcknowledged: controller.beginAcknowledged,
    commitAcknowledgements: controller.commitAcknowledgements,
    rollbackAcknowledged: controller.rollbackAcknowledged,
    discardAcknowledged: controller.discardAcknowledged,
    independentRootReview: "required-after-fixture-session-close",
    metadataAdmission: false,
    rootRatified: false,
  };
}

export function isWholefileTargetUrlAllowed(input: {
  connectionString: string;
  targetId: string;
}): boolean {
  const target = WHOLEFILE_TARGETS.find(
    (entry) => entry.targetId === input.targetId,
  );
  if (!target) return false;
  try {
    assertWholefileConnectionUrl(input.connectionString, target);
    return true;
  } catch {
    return false;
  }
}

export function wholefileTargetMapIsClosed(): boolean {
  const candidate = WHOLEFILE_TARGETS.filter(
    (target) => target.kind === "candidate",
  );
  const controls = WHOLEFILE_TARGETS.filter(
    (target) => target.kind === "control",
  );
  return (
    candidate.length === 13 &&
    controls.length === 2 &&
    WHOLEFILE_TARGETS.length === 15 &&
    candidate.every(
      (target, ordinal) =>
        target.candidateOrdinal === ordinal &&
        target.predecessorThroughOrdinal === ordinal - 1 &&
        target.constructionFileCount === ordinal,
    ) &&
    controls.some(
      (target) =>
        target.controlKind === "post-file-error-0002" &&
        target.candidateOrdinal === 2 &&
        target.constructionFileCount === 2,
    ) &&
    controls.some(
      (target) =>
        target.controlKind === "pgcrypto-present-before-0009" &&
        target.candidateOrdinal === 9 &&
        target.constructionFileCount === 9,
    )
  );
}
