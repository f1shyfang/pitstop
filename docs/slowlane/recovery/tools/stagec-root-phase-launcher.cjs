#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const net = require("node:net");
const os = require("node:os");
const { spawn, spawnSync, execFileSync } = require("node:child_process");

const NODE = "/workspace/slowlane-toolchain/node_modules/.bin/node";
const NODE_SHA256 = "e32e2d16081cf644f88392934288086e7662529d0d43277c34f7aad2207cfafb";
const PNPM = "/workspace/slowlane-toolchain/node_modules/.bin/pnpm";
const TOOL_BIN = path.dirname(PNPM);
const GIT = "/usr/bin/git";
const PRIVATE_ROOT = "/workspace/slowlane-private-metadata-wholefile-20261028";
const LAUNCH_STATE = path.join(PRIVATE_ROOT, "stagec-root-phase-launcher");
const LAUNCH_REVOKED = path.join(LAUNCH_STATE, "revoked-runids");
const LAUNCH_RUNS = path.join(LAUNCH_STATE, "runs");
const FIXTURE_REPO = "/workspace/slowlane-metadata-wholefile-lifecycle-cloud-20261028";
const ATTESTOR_REPO = "/workspace/slowlane-metadata-wholefile-attestor-lifecycle-cloud-20261028";
const FIXTURE_COMMIT = "93cf8efb3c1892a53b012af33fe82cd9511b8ce2";
const ATTESTOR_COMMIT = "de36219757537fedc7895122bea8d4dd3f540aae";
const FIXTURE_PLAN = "14572a2f35d4534812c0ce37fd6ca9857de4c2b7570b031363fdfcfd3577690b";
const ATTESTOR_PLAN = "5483fc7978b6c480c91cfb6bba5a10e7c9509cc1921b5cacf1f663cdfd8c10d1";
const ATTESTOR_QUERY_INVENTORY = "b54157110fad93d1d17af80b8c0b50c757da2df64a157f89fa5b4b488054ae60";
const HOST_SEMANTICS = "metadata-wholefile-host-evidence-v1";
const LOCK_SHA256 = "3f7c6d67da7167c530b3a3e769bcd7c54e8ae84b21243bb4e876f5a55a20e3cd";
const PRIVATE_MODE = 0o700;
const FILE_MODE = 0o600;
const MAX_GRANT_BYTES = 2 * 1024 * 1024;
const MAX_LOG_BYTES = 4 * 1024 * 1024;
const MAX_PHASE_ARTIFACT_FILE_BYTES = 64 * 1024 * 1024;
const MAX_PHASE_ARTIFACT_TOTAL_BYTES = 512 * 1024 * 1024;
const MAX_PHASE_ARTIFACT_COUNT = 131;
const MAX_PINNED_NODE_BYTES = 512 * 1024 * 1024;
const MAX_PROGRESS_INTERVAL_MS = 30_000;
const PROCESS_TERMINAL_RESERVE_MS = 1_000;
const TERMINATE_GRACE_MS = 250;
const PROCESS_DRAIN_POLL_MS = 50;

const FIXTURE_SOURCE_PATHS = Object.freeze([
  "apps/web/scripts/recovery/canonical-wholefile-fixture.ts",
  "apps/web/scripts/recovery/canonical-wholefile-fixture.test.ts",
  "apps/web/scripts/recovery/canonical-wholefile.postgres.integration.test.ts",
  "apps/web/scripts/recovery/vitest.canonical-wholefile.config.ts",
]);
const FIXTURE_SOURCE_HASHES = Object.freeze([
  "0e2c772a5ac382b1142bbe12b2c7377d52bc8ba0e874a8016d401181e535f50d",
  "5e4c8cffad2fabcc1c30d1103357305751d6c78cb23d9eea923948a6d1c38cc5",
  "aaa5dd8cb4c320c64d3c63b9489e5f9c69d92c5280a84b9d95b2b1d08d827257",
  "72eabd0350729bf25fe29dbcd120e25fb1d2f1d5ec87cea319719cf62a5dbc60",
]);
const FIXTURE_RUNTIME_PATHS = Object.freeze([
  "apps/web/scripts/recovery/canonical-runtime.ts",
  "apps/web/scripts/recovery/canonical-runtime.test.ts",
  "apps/web/scripts/recovery/canonical-runtime-evidence.ts",
  "apps/web/scripts/recovery/canonical-runtime-evidence.test.ts",
  "apps/web/scripts/recovery/canonical-catalog-binding.ts",
  "apps/web/scripts/recovery/canonical-catalog-binding.test.ts",
  "apps/web/scripts/recovery/canonical-ledger-reader.ts",
  "apps/web/scripts/recovery/canonical-ledger-reader.test.ts",
  "apps/web/scripts/recovery/canonical-runtime-cli.ts",
  "apps/web/scripts/recovery/canonical-runtime-cli.test.ts",
  "apps/web/scripts/recovery/vitest.config.ts",
]);
const FIXTURE_EXTRA_PATHS = Object.freeze([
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
]);
const FIXTURE_DEPENDENCY_PATHS = Object.freeze(
  [...new Set([...FIXTURE_RUNTIME_PATHS, ...FIXTURE_EXTRA_PATHS])]
    .filter((file) => !FIXTURE_SOURCE_PATHS.includes(file))
    .sort(),
);
const ATTESTOR_SOURCE_PATHS = Object.freeze([
  "apps/web/scripts/recovery/canonical-wholefile-root-attestor.ts",
  "apps/web/scripts/recovery/canonical-wholefile-root-attestor.test.ts",
]);
const ATTESTOR_SOURCE_HASHES = Object.freeze([
  "bd5a908fd212169cee385c6a319760348f3bcd483c8bed1007d2324b59557fec",
  "6701f9260651131fe2da61b7d21d2fb89ad8e78fc41076abb2bfa434c5acefae",
]);
const FIXTURE_BASE_PATHS = Object.freeze([
  "apps/web/scripts/recovery/canonical-wholefile-fixture.ts",
  "apps/web/scripts/recovery/canonical-wholefile-fixture.test.ts",
  "apps/web/scripts/recovery/canonical-wholefile.postgres.integration.test.ts",
  "apps/web/scripts/recovery/vitest.canonical-wholefile.config.ts",
]);
const FIXTURE_BASE_HASHES = FIXTURE_SOURCE_HASHES;
const ATTESTOR_DEPENDENCY_PATHS = Object.freeze([
  "apps/web/scripts/recovery/canonical-catalog-binding.test.ts",
  "apps/web/scripts/recovery/canonical-catalog-binding.ts",
  "apps/web/scripts/recovery/canonical-driver.ts",
  "apps/web/scripts/recovery/canonical-installer.ts",
  "apps/web/scripts/recovery/canonical-ledger-reader.test.ts",
  "apps/web/scripts/recovery/canonical-ledger-reader.ts",
  "apps/web/scripts/recovery/canonical-protocol.ts",
  "apps/web/scripts/recovery/canonical-reference-fixture.ts",
  "apps/web/scripts/recovery/canonical-reference-relationships.ts",
  "apps/web/scripts/recovery/canonical-runtime-cli.test.ts",
  "apps/web/scripts/recovery/canonical-runtime-cli.ts",
  "apps/web/scripts/recovery/canonical-runtime-evidence.test.ts",
  "apps/web/scripts/recovery/canonical-runtime-evidence.ts",
  "apps/web/scripts/recovery/canonical-runtime.test.ts",
  "apps/web/scripts/recovery/canonical-runtime.ts",
  "apps/web/scripts/recovery/catalog.ts",
  "apps/web/scripts/recovery/manifest.ts",
  "apps/web/scripts/recovery/unsupported-semantics.ts",
  "apps/web/scripts/recovery/vitest.config.ts",
  "pnpm-lock.yaml",
].sort());

const TARGETS = Object.freeze([
  ...Array.from({ length: 12 }, (_, offset) => {
    const candidateOrdinal = offset + 1;
    const suffix = String(candidateOrdinal).padStart(2, "0");
    return Object.freeze({
      targetId: `candidate-${suffix}`,
      kind: "candidate",
      databaseName: `slowlane_metadata_wholefile_20261026_${suffix}`,
      candidateOrdinal,
      predecessorThroughOrdinal: candidateOrdinal - 1,
      constructionFileCount: candidateOrdinal,
    });
  }),
  Object.freeze({
    targetId: "control-post-file-error-0002",
    kind: "control",
    controlKind: "post-file-error-0002",
    databaseName: "slowlane_metadata_wholefile_error_20261026_02",
    candidateOrdinal: 2,
    predecessorThroughOrdinal: 1,
    constructionFileCount: 2,
  }),
  Object.freeze({
    targetId: "control-pgcrypto-present-before-0009",
    kind: "control",
    controlKind: "pgcrypto-present-before-0009",
    databaseName: "slowlane_metadata_wholefile_extension_20261026_09",
    candidateOrdinal: 9,
    predecessorThroughOrdinal: 8,
    constructionFileCount: 9,
  }),
]);

const FIXTURE_COMMON_KEYS = Object.freeze([
  "protocol", "issuedBy", "runId", "issuedAt", "expiresAt", "cleanupExpiresAt",
  "planSha256", "stageBRootReceiptSha256", "sourceCommit", "sourceTreeSha256",
  "sourceFiles", "dependencyFiles", "canonicalInputs", "inheritedInputs",
  "canonicalManifestSha256", "unitCount", "unitInventorySha256", "runtime", "budgets",
  "target", "extensionProvenance", "allowedPhases",
]);
const FIXTURE_TARGET_KEYS = Object.freeze([
  "targetId", "databaseName", "databaseOid", "host", "port", "role", "databaseOwner",
  "serverAddress", "serverPort", "serverVersionNum", "postmasterStart",
  "identityAttestationSha256", "predecessorThroughOrdinal", "baseline",
  "pgcryptoInstalledVersion", "pgcryptoSchema", "plpgsqlVersion",
]);
const FIXTURE_BASELINE_KEYS = Object.freeze([
  "catalogSha256", "supplementalSha256", "relationshipsSha256", "originalLedgerSha256",
  "installationLedgerSha256", "tablesSha256", "rowCountsSha256", "sequencesSha256",
]);
const FIXTURE_RUNTIME_KEYS = Object.freeze([
  "nodeVersion", "pnpmVersion", "postgresVersion", "drizzleKitVersion", "drizzleOrmVersion", "lockfileSha256",
]);
const FIXTURE_BUDGET_KEYS = Object.freeze([
  "connectMs", "lockMs", "statementMs", "fileMs", "captureMs", "artifactMs", "overallMs", "cleanupMs",
]);
const FIXTURE_EXTENSION_KEYS = Object.freeze([
  "extensionName", "version", "schema", "extensionControlFileSha256", "installationScriptSha256",
  "binaryPackageSha256", "privilegeReviewId", "privilegeProfile",
]);
const FIXTURE_PRIVILEGE_KEYS = Object.freeze([
  "roleIsSuperuser", "databaseCreate", "extensionRequiresSuperuser", "extensionTrusted", "extensionRequires",
]);
const ATTESTOR_GRANT_KEYS = Object.freeze([
  "protocol", "issuedBy", "purpose", "runId", "issuedAt", "expiresAt", "cleanupExpiresAt",
  "planSha256", "source897Commit", "sourceCommit", "sourceTreeSha256", "sourceFiles", "source897Files",
  "dependencyFiles", "runtime", "queryInventorySha256", "stageBRootReceiptSha256", "checkpoint", "target",
  "extensionProvenance", "receipts", "outputRoot", "budgets",
]);
const ATTESTOR_TARGET_KEYS = Object.freeze([
  "targetId", "databaseName", "databaseOid", "host", "port", "role", "databaseOwner", "serverAddress",
  "serverPort", "serverVersionNum", "postmasterStart", "identityAttestationSha256", "checkpointThroughOrdinal",
  "candidateOrdinal", "predecessorThroughOrdinal", "pgcryptoInstalledVersion", "pgcryptoSchema", "plpgsqlVersion",
]);
const ATTESTOR_RUNTIME_KEYS = Object.freeze([
  "nodeVersion", "pnpmVersion", "postgresVersion", "drizzleKitVersion", "drizzleOrmVersion", "lockfileSha256",
]);
const ATTESTOR_BUDGET_KEYS = Object.freeze([
  "connectMs", "lockMs", "statementMs", "captureMs", "artifactMs", "overallMs", "cleanupMs",
]);
const ATTESTOR_EXTENSION_KEYS = FIXTURE_EXTENSION_KEYS;
const ATTESTOR_PRIVILEGE_KEYS = FIXTURE_PRIVILEGE_KEYS;
const ATTESTOR_RECEIPT_KEYS = Object.freeze(["host", "identity", "stageB", "construction", "trial", "preparation"]);
const FIXTURE_EXT_PINS = Object.freeze({
  extensionControlFileSha256: "5cf6178775bb21bad56de69d123c3d20414e508dc58317bde54178d8b656c902",
  installationScriptSha256: "60c2d513fcc633bf83c6f49707450b1200075c6ceaef9bf7fcba5d5577853797",
  binaryPackageSha256: "83752dd3762dc631703b33e14d4c09bead389992de0708cb59d76a6f5338e696",
  privilegeReviewId: "slowlane-host-pgcrypto-20261028-independent-metadata-runtime-prefix-review",
});
const ATTESTOR_EXT_PINS = Object.freeze({
  extensionControlFileSha256: "5cf6178775bb21bad56de69d123c3d20414e508dc58317bde54178d8b656c902",
  installationScriptSha256: "60c2d513fcc633bf83c6f49707450b1200075c6ceaef9bf7fcba5d5577853797",
  binaryPackageSha256: "83752dd3762dc631703b33e14d4c09bead389992de0708cb59d76a6f5338e696",
  privilegeReviewId: "slowlane-host-pgcrypto-20261028-independent-metadata-runtime-prefix-review",
});

function fail(code, detail) {
  const error = new Error(detail || code);
  error.code = code;
  throw error;
}

function hashBytes(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function isHash(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function exactKeys(value, keys, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) fail("grant-schema", `${label} must be an object`);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  if (stable(actual) !== stable(expected)) fail("grant-schema", `${label} has unknown or missing fields`);
}

function exactString(value, expected, label) {
  if (value !== expected) fail("grant-schema", `${label} differs from the fixed reviewed value`);
}

function exactHash(value, label) {
  if (!isHash(value)) fail("grant-schema", `${label} is not a lowercase SHA-256 digest`);
}

function exactIso(value, label) {
  if (typeof value !== "string") fail("grant-deadline", `${label} must be an ISO timestamp`);
  const millis = Date.parse(value);
  if (!Number.isFinite(millis) || new Date(millis).toISOString() !== value) fail("grant-deadline", `${label} is not canonical ISO UTC`);
  return millis;
}

function validInet(value) {
  if (typeof value !== "string") return false;
  const parts = value.split("/");
  if (parts.length > 2 || net.isIP(parts[0]) === 0) return false;
  if (parts.length === 1) return true;
  if (!/^(0|[1-9][0-9]*)$/.test(parts[1])) return false;
  return Number(parts[1]) <= (net.isIP(parts[0]) === 4 ? 32 : 128);
}

function safeRunId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{7,79}$/.test(value)) fail("grant-run-id", "runId is malformed");
}

function validateTimeAndBudgets(grant, now, kind) {
  const issued = exactIso(grant.issuedAt, "issuedAt");
  const expires = exactIso(grant.expiresAt, "expiresAt");
  const cleanup = exactIso(grant.cleanupExpiresAt, "cleanupExpiresAt");
  if (!(issued <= now && now < expires && expires < cleanup)) fail("grant-expired", "grant is not currently within its work phase");
  const budgetKeys = kind === "fixture" ? FIXTURE_BUDGET_KEYS : ATTESTOR_BUDGET_KEYS;
  exactKeys(grant.budgets, budgetKeys, "budgets");
  const limits = kind === "fixture"
    ? { connectMs: 10_000, lockMs: 3_000, statementMs: 90_000, fileMs: 90_000, captureMs: 30_000, artifactMs: 10_000, overallMs: grant.phase === "prefix-construction" ? 600_000 : 180_000, cleanupMs: 20_000 }
    : { connectMs: 10_000, lockMs: 3_000, statementMs: 15_000, captureMs: 30_000, artifactMs: 10_000, overallMs: 90_000, cleanupMs: 20_000 };
  for (const [key, maximum] of Object.entries(limits)) {
    const value = grant.budgets[key];
    if (!Number.isSafeInteger(value) || value <= 0 || value > maximum) fail("grant-budget", `${key} is outside the fixed phase cap`);
  }
  if (expires - issued > grant.budgets.overallMs || cleanup - expires > grant.budgets.cleanupMs) fail("grant-budget", "grant timestamps exceed their issued work/cleanup budgets");
  return { issued, expires, cleanup };
}

function validateTargetIdentity(target, row, phase, type, now) {
  if (target.targetId !== row.targetId || target.databaseName !== row.databaseName ||
      (type === "attestor" && target.candidateOrdinal !== row.candidateOrdinal) ||
      target.predecessorThroughOrdinal !== row.predecessorThroughOrdinal)
    fail("grant-target", "target identity differs from the closed remaining target map");
  if (type === "fixture" && target.predecessorThroughOrdinal !== undefined && target.predecessorThroughOrdinal !== row.predecessorThroughOrdinal)
    fail("grant-target", "fixture predecessor ordinal differs from its fixed target");
  if (target.host !== "127.0.0.1" || target.port !== 55432 || target.role !== "slowlane_test" || target.databaseOwner !== "slowlane_test")
    fail("grant-target", "target endpoint, role, or database owner differs from the fixed loopback profile");
  const oid = typeof target.databaseOid === "string" ? target.databaseOid : String(target.databaseOid);
  if (!/^[1-9][0-9]*$/.test(oid) || !Number.isSafeInteger(Number(oid)) || Number(oid) <= 0) fail("grant-oid", "target database OID must be a positive canonical integer");
  if (!validInet(target.serverAddress) || target.serverPort !== 5432 || target.serverVersionNum !== "180006") fail("grant-target", "raw server identity is malformed or outside the pinned PG18 profile");
  if (typeof target.postmasterStart !== "string" || !Number.isFinite(Date.parse(target.postmasterStart)) || Date.parse(target.postmasterStart) > now) fail("grant-target", "postmaster start identity is malformed or future-dated");
  exactHash(target.identityAttestationSha256, "identityAttestationSha256");
  if (target.plpgsqlVersion !== "1.0") fail("grant-target", "plpgsql version differs from the pinned source profile");
  const wrongExtension = row.targetId === "control-pgcrypto-present-before-0009";
  const expectedPgcrypto = type === "fixture"
    ? phase === "negative-control" && wrongExtension || phase === "rollback-observation" && row.candidateOrdinal >= 10
    : phase !== "fresh-empty" && (wrongExtension && phase.startsWith("wrong-extension-") || !wrongExtension && row.candidateOrdinal >= 10);
  if ((target.pgcryptoInstalledVersion !== null) !== expectedPgcrypto || (target.pgcryptoSchema !== null) !== expectedPgcrypto || (expectedPgcrypto && (target.pgcryptoInstalledVersion !== "1.4" || target.pgcryptoSchema !== "public")))
    fail("grant-target", "pgcrypto presence differs from the exact phase/checkpoint profile");
  return oid;
}

function validateExtensionProvenance(value, expectedPins, keys, privilegeKeys) {
  exactKeys(value, keys, "extensionProvenance");
  exactString(value.extensionName, "pgcrypto", "extension name");
  exactString(value.version, "1.4", "extension version");
  exactString(value.schema, "public", "extension schema");
  for (const key of ["extensionControlFileSha256", "installationScriptSha256", "binaryPackageSha256"]) {
    exactHash(value[key], key);
    exactString(value[key], expectedPins[key], key);
  }
  exactString(value.privilegeReviewId, expectedPins.privilegeReviewId, "privilege review identity");
  exactKeys(value.privilegeProfile, privilegeKeys, "extension privilege profile");
  for (const key of ["roleIsSuperuser", "databaseCreate", "extensionRequiresSuperuser", "extensionTrusted"])
    if (typeof value.privilegeProfile[key] !== "boolean") fail("grant-schema", `privilege ${key} must be boolean`);
  if (!Array.isArray(value.privilegeProfile.extensionRequires) || value.privilegeProfile.extensionRequires.some((name) => typeof name !== "string") || stable(value.privilegeProfile.extensionRequires) !== stable([...new Set(value.privilegeProfile.extensionRequires)].sort()))
    fail("grant-schema", "extension prerequisites must be sorted unique strings");
}

function targetRowFromGrant(grant, type) {
  let row;
  if (type === "fixture") {
    row = TARGETS.find((candidate) => candidate.targetId === grant.target.targetId);
    if (!row) fail("grant-target", "candidate00 or unknown target is not launchable");
    if (row.kind !== grant.targetKind || row.candidateOrdinal !== grant.candidateOrdinal || ((row.kind === "control") !== (grant.targetKind === "control"))) fail("grant-target", "fixture grant target kind/ordinal does not match the closed map");
    if (row.kind === "control" && row.controlKind !== grant.controlKind) fail("grant-target", "fixture control kind does not match the closed map");
    if (row.kind === "candidate" && Object.hasOwn(grant, "controlKind")) fail("grant-target", "candidate grant cannot carry a control kind");
  } else {
    row = TARGETS.find((candidate) => candidate.targetId === grant.target.targetId);
    if (!row) fail("grant-target", "candidate00 or unknown target is not launchable");
    if (row.candidateOrdinal !== grant.target.candidateOrdinal || row.predecessorThroughOrdinal !== grant.target.predecessorThroughOrdinal) fail("grant-target", "attestor target ordinals do not match the closed map");
  }
  return row;
}

function validateFixtureGrant(grant, now) {
  if (!grant || typeof grant !== "object" || Array.isArray(grant)) fail("grant-schema", "fixture grant must be an object");
  let specific;
  if (grant.purpose === "slowlane-metadata-wholefile-prefix-construction") {
    specific = ["purpose", "phase", "targetKind", ...(grant.targetKind === "control" ? ["controlKind"] : []), "candidateOrdinal", "constructionFileCount"];
  } else if (grant.purpose === "slowlane-metadata-wholefile-rollback-observation") {
    specific = ["purpose", "phase", "targetKind", "candidateOrdinal", "constructionReceiptSha256"];
  } else if (grant.purpose === "slowlane-metadata-wholefile-negative-control") {
    specific = ["purpose", "phase", "targetKind", "controlKind", "candidateOrdinal", "constructionReceiptSha256", "controlPreparationReceiptSha256"];
  } else fail("grant-purpose", "fixture grant purpose is not a single allowed phase");
  exactKeys(grant, [...FIXTURE_COMMON_KEYS, ...specific], "fixture grant");
  exactString(grant.issuedBy, "root", "grant issuer");
  if (grant.protocol !== 1 || grant.planSha256 !== FIXTURE_PLAN || grant.sourceCommit !== FIXTURE_COMMIT) fail("grant-source", "fixture grant does not bind the reviewed plan/source");
  safeRunId(grant.runId);
  exactHash(grant.stageBRootReceiptSha256, "stageBRootReceiptSha256");
  exactHash(grant.sourceTreeSha256, "sourceTreeSha256");
  if (grant.phase === "prefix-construction") {
    if (grant.allowedPhases?.length !== 1 || grant.allowedPhases[0] !== "prefix-construction" || grant.constructionFileCount !== grant.candidateOrdinal) fail("grant-phase", "construction authority is not restricted to its one exact prefix phase");
  } else if (grant.phase === "rollback-observation") {
    if (grant.allowedPhases?.length !== 1 || grant.allowedPhases[0] !== "rollback-observation" || grant.targetKind !== "candidate") fail("grant-phase", "trial authority is not restricted to one positive rollback phase");
    exactHash(grant.constructionReceiptSha256, "constructionReceiptSha256");
  } else if (grant.phase === "negative-control") {
    if (grant.allowedPhases?.length !== 1 || grant.allowedPhases[0] !== "negative-control" || grant.targetKind !== "control") fail("grant-phase", "control authority is not restricted to one fixed negative-control phase");
    exactHash(grant.constructionReceiptSha256, "constructionReceiptSha256");
    if (grant.controlKind === "pgcrypto-present-before-0009") exactHash(grant.controlPreparationReceiptSha256, "controlPreparationReceiptSha256");
    else if (grant.controlKind === "post-file-error-0002" && grant.controlPreparationReceiptSha256 === null) { /* exact expected absence */ }
    else fail("grant-phase", "control preparation reference differs from the fixed control");
  } else fail("grant-phase", "fixture phase is not launchable");
  const row = targetRowFromGrant(grant, "fixture");
  if (grant.constructionFileCount !== undefined && grant.constructionFileCount !== row.constructionFileCount) fail("grant-phase", "construction file count differs from the fixed target map");
  exactKeys(grant.target, FIXTURE_TARGET_KEYS, "fixture target");
  if (grant.target.targetId !== row.targetId || grant.target.databaseName !== row.databaseName || grant.target.predecessorThroughOrdinal !== row.predecessorThroughOrdinal) fail("grant-target", "fixture target mapping is inconsistent");
  if (!grant.target.baseline || typeof grant.target.baseline !== "object") fail("grant-schema", "target baseline is missing");
  exactKeys(grant.target.baseline, FIXTURE_BASELINE_KEYS, "target baseline");
  for (const key of FIXTURE_BASELINE_KEYS) exactHash(grant.target.baseline[key], `target baseline ${key}`);
  const oid = validateTargetIdentity(grant.target, row, grant.phase, "fixture", now);
  exactKeys(grant.runtime, FIXTURE_RUNTIME_KEYS, "fixture runtime");
  const expectedRuntime = { nodeVersion: "24.22.1", pnpmVersion: "12.14.0", postgresVersion: "3.4.9", drizzleKitVersion: "0.31.11", drizzleOrmVersion: "0.44.7", lockfileSha256: LOCK_SHA256 };
  if (stable(grant.runtime) !== stable(expectedRuntime)) fail("grant-runtime", "fixture runtime differs from its exact published toolchain pins");
  validateExtensionProvenance(grant.extensionProvenance, FIXTURE_EXT_PINS, FIXTURE_EXTENSION_KEYS, FIXTURE_PRIVILEGE_KEYS);
  const timestamps = validateTimeAndBudgets(grant, now, "fixture");
  if (grant.purpose === "slowlane-metadata-wholefile-prefix-construction" && grant.phase !== "prefix-construction") fail("grant-phase", "construction purpose/phase mismatch");
  if (grant.purpose === "slowlane-metadata-wholefile-rollback-observation" && grant.phase !== "rollback-observation") fail("grant-phase", "trial purpose/phase mismatch");
  if (grant.purpose === "slowlane-metadata-wholefile-negative-control" && grant.phase !== "negative-control") fail("grant-phase", "control purpose/phase mismatch");
  if (!Array.isArray(grant.canonicalInputs) || grant.canonicalInputs.length !== 13 || !Array.isArray(grant.inheritedInputs) || grant.inheritedInputs.length !== 4) fail("grant-schema", "fixture grant canonical/inherited input inventory has the wrong shape");
  return { kind: "fixture", grant, row, oid, timestamps, sourceCommit: FIXTURE_COMMIT };
}

function validateReceiptReference(value, label, allowNull = false, host = false) {
  if (allowNull && value === null) return;
  exactKeys(value, host ? ["path", "sha256", "semanticsVersion"] : ["path", "sha256"], label);
  if (typeof value.path !== "string" || !path.isAbsolute(value.path)) fail("grant-receipt", `${label} path must be absolute`);
  exactHash(value.sha256, `${label} sha256`);
  if (host && value.semanticsVersion !== HOST_SEMANTICS) fail("grant-receipt", "host semantics version differs from the ratified meaning");
}

function validateAttestorGrant(grant, now, expectedAttestorRepo = ATTESTOR_REPO) {
  exactKeys(grant, ATTESTOR_GRANT_KEYS, "attestor grant");
  if (grant.protocol !== 1 || grant.issuedBy !== "root" || grant.purpose !== "slowlane-metadata-wholefile-root-readonly-attestation") fail("grant-purpose", "attestor grant purpose/issuer is not read-only root attestation");
  safeRunId(grant.runId);
  if (grant.planSha256 !== ATTESTOR_PLAN || grant.source897Commit !== FIXTURE_COMMIT || grant.sourceCommit !== ATTESTOR_COMMIT || grant.queryInventorySha256 !== ATTESTOR_QUERY_INVENTORY) fail("grant-source", "attestor grant does not bind the exact reviewed plan, source, and query inventory");
  exactHash(grant.sourceTreeSha256, "sourceTreeSha256");
  exactHash(grant.stageBRootReceiptSha256, "stageBRootReceiptSha256");
  if (!new Set(["fresh-empty", "constructed-predecessor", "post-rollback", "wrong-extension-precontrol", "wrong-extension-postcontrol"]).has(grant.checkpoint)) fail("grant-checkpoint", "attestor checkpoint is outside the closed enum");
  const row = targetRowFromGrant(grant, "attestor");
  if (grant.checkpoint.startsWith("wrong-extension-") && row.targetId !== "control-pgcrypto-present-before-0009") fail("grant-checkpoint", "wrong-extension checkpoint is not mapped to the fixed extension control");
  if (row.targetId === "control-post-file-error-0002" && grant.checkpoint.startsWith("wrong-extension-")) fail("grant-checkpoint", "error control cannot use extension checkpoints");
  exactKeys(grant.target, ATTESTOR_TARGET_KEYS, "attestor target");
  const expectedThrough = grant.checkpoint === "fresh-empty" ? -1 : row.predecessorThroughOrdinal;
  if (grant.target.checkpointThroughOrdinal !== expectedThrough) fail("grant-checkpoint", "attestor checkpoint ordinal differs from target map");
  const oid = validateTargetIdentity(grant.target, row, grant.checkpoint, "attestor", now);
  exactKeys(grant.runtime, ATTESTOR_RUNTIME_KEYS, "attestor runtime");
  const expectedRuntime = { nodeVersion: "24.22.1", pnpmVersion: "12.14.0", postgresVersion: "3.4.9", drizzleKitVersion: "0.31.11", drizzleOrmVersion: "0.44.7", lockfileSha256: LOCK_SHA256 };
  if (stable(grant.runtime) !== stable(expectedRuntime)) fail("grant-runtime", "attestor runtime differs from its exact published toolchain pins");
  validateExtensionProvenance(grant.extensionProvenance, ATTESTOR_EXT_PINS, ATTESTOR_EXTENSION_KEYS, ATTESTOR_PRIVILEGE_KEYS);
  const timestamps = validateTimeAndBudgets(grant, now, "attestor");
  if (path.resolve(grant.outputRoot) !== path.resolve(expectedAttestorRepo, "apps/web/scripts/recovery/.work/canonical-wholefile-root-attestations")) fail("grant-path", "attestor output root differs from the fixed private source location");
  exactKeys(grant.receipts, ATTESTOR_RECEIPT_KEYS, "attestor receipts");
  validateReceiptReference(grant.receipts.host, "host receipt", false, true);
  validateReceiptReference(grant.receipts.identity, "identity receipt");
  validateReceiptReference(grant.receipts.stageB, "Stage B receipt");
  validateReceiptReference(grant.receipts.construction, "construction receipt", true);
  validateReceiptReference(grant.receipts.trial, "trial receipt", true);
  validateReceiptReference(grant.receipts.preparation, "preparation receipt", true);
  if (grant.receipts.stageB.sha256 !== grant.stageBRootReceiptSha256 || grant.receipts.identity.sha256 !== grant.target.identityAttestationSha256) fail("grant-receipt", "attestor receipt hashes do not bind target and Stage B identity fields");
  if (grant.checkpoint === "fresh-empty" && (grant.receipts.construction || grant.receipts.trial || grant.receipts.preparation)) fail("grant-receipt", "fresh-empty grant must not carry later-phase receipts");
  if (grant.checkpoint === "constructed-predecessor" && (!grant.receipts.construction || grant.receipts.trial || grant.receipts.preparation)) fail("grant-receipt", "constructed-predecessor receipt set is invalid");
  if (grant.checkpoint === "post-rollback" && (!grant.receipts.construction || !grant.receipts.trial)) fail("grant-receipt", "post-rollback grant requires construction and trial receipts");
  if (grant.checkpoint === "wrong-extension-precontrol" && (!grant.receipts.construction || !grant.receipts.preparation || grant.receipts.trial)) fail("grant-receipt", "wrong-extension precontrol receipt set is invalid");
  if (grant.checkpoint === "wrong-extension-postcontrol" && (!grant.receipts.construction || !grant.receipts.preparation || !grant.receipts.trial)) fail("grant-receipt", "wrong-extension postcontrol receipt set is invalid");
  return { kind: "attestor", grant, row, oid, timestamps, sourceCommit: ATTESTOR_COMMIT };
}

function validateGrantObject(type, value, now = Date.now(), options = {}) {
  if (type === "fixture") return validateFixtureGrant(value, now);
  if (type === "attestor") return validateAttestorGrant(value, now, options.attestorRepo || ATTESTOR_REPO);
  fail("cli-type", "phase type must be exactly fixture or attestor");
}

function assertNoSymlinkPath(filePath, stopAt) {
  const absolute = path.resolve(filePath);
  const stop = path.resolve(stopAt);
  if (absolute !== stop && !absolute.startsWith(`${stop}${path.sep}`)) fail("grant-path", "path escapes its fixed containment root");
  const relative = path.relative(stop, absolute);
  let cursor = stop;
  const base = fs.lstatSync(cursor);
  if (!base.isDirectory() || base.isSymbolicLink()) fail("private-root", "containment root must be a real directory");
  for (const component of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, component);
    const stat = fs.lstatSync(cursor);
    if (stat.isSymbolicLink()) fail("grant-path", "symlink components are forbidden");
  }
  const physical = fs.realpathSync(absolute);
  if (physical !== absolute) fail("grant-path", "lexical and physical paths differ");
  return physical;
}

function readGrantFile(type, grantPath, expectedSha256, config, now = Date.now()) {
  if (typeof grantPath !== "string" || !path.isAbsolute(grantPath)) fail("grant-path", "grant path must be absolute");
  exactHash(expectedSha256, "expected raw grant SHA-256");
  const source = config || (type === "fixture" ? { repo: FIXTURE_REPO, commit: FIXTURE_COMMIT } : { repo: ATTESTOR_REPO, commit: ATTESTOR_COMMIT });
  const grantRoot = path.resolve(source.repo, "apps/web/scripts/recovery/.work", type === "fixture" ? "canonical-wholefile-grants" : "canonical-wholefile-root-attestor-grants");
  assertNoSymlinkPath(grantRoot, source.repo);
  const rootStat = fs.lstatSync(grantRoot);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || (rootStat.mode & 0o777) !== PRIVATE_MODE || (typeof process.getuid === "function" && rootStat.uid !== process.getuid())) fail("grant-directory", "grant directory must be owned, nonsymlink, and mode 0700");
  const absoluteGrant = path.resolve(grantPath);
  if (path.dirname(absoluteGrant) !== grantRoot) fail("grant-path", "grant must be directly contained by its fixed private grant directory");
  assertNoSymlinkPath(absoluteGrant, grantRoot);
  const stat = fs.lstatSync(absoluteGrant);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== FILE_MODE || (typeof process.getuid === "function" && stat.uid !== process.getuid())) fail("grant-file", "grant must be an owned nonsymlink regular file with mode 0600");
  if (stat.size <= 0 || stat.size > MAX_GRANT_BYTES) fail("grant-file", "grant byte length is outside the bounded limit");
  const bytes = fs.readFileSync(absoluteGrant);
  const actualSha256 = hashBytes(bytes);
  if (actualSha256 !== expectedSha256) fail("grant-digest", "raw grant bytes do not match the explicitly supplied digest");
  let grant;
  try { grant = JSON.parse(bytes.toString("utf8")); } catch { fail("grant-json", "grant bytes are not valid UTF-8 JSON"); }
  if (`${stable(grant)}\n` !== bytes.toString("utf8")) fail("grant-json", "grant bytes are not the exact stable write-once serialization");
  const parsed = validateGrantObject(type, grant, now, { attestorRepo: source.repo });
  if (path.basename(absoluteGrant) !== `${grant.runId}.json`) fail("grant-path", "grant filename must equal its unique runId");
  if (grant.sourceCommit !== source.commit) fail("grant-source", "grant source commit differs from the selected published fixture/attestor");
  return { ...parsed, grantPath: absoluteGrant, grantSha256: actualSha256, grantBytes: bytes, grantRoot, repo: source.repo };
}

function rawGit(repo, args, timeoutMs, env) {
  const result = spawnSync(GIT, ["-C", repo, ...args], { encoding: "buffer", timeout: Math.max(1, timeoutMs), maxBuffer: 8 * 1024 * 1024, env, stdio: ["ignore", "pipe", "pipe"] });
  if (result.error || result.status !== 0) fail("source-inspection", `pinned source inspection failed at ${args[0]}`);
  return Buffer.from(result.stdout);
}

function gitText(repo, args, timeoutMs, env) {
  return rawGit(repo, args, timeoutMs, env).toString("utf8").replace(/[\r\n]+$/, "");
}

function pinRowsFromGit(repo, commit, paths, deadlineAt, clock, env, progress) {
  return paths.map((file) => {
    progress?.();
    const remaining = Math.floor(deadlineAt - clock());
    if (remaining <= 0) fail("source-deadline", "source pin check reached its absolute phase deadline");
    const bytes = rawGit(repo, ["show", `${commit}:${file}`], Math.min(1_000, remaining), env);
    const diskPath = path.join(repo, file);
    const diskBytes = fs.readFileSync(diskPath);
    if (!diskBytes.equals(bytes)) fail("source-drift", `working bytes differ from the selected committed source: ${file}`);
    progress?.();
    return { path: file, sha256: hashBytes(bytes) };
  });
}

function expectedPinsFor(type, repo, env, deadlineAt, clock, progress) {
  if (type === "fixture") {
    const sourceFiles = FIXTURE_SOURCE_PATHS.map((file, index) => ({ path: file, sha256: FIXTURE_SOURCE_HASHES[index] }));
    const dependencyFiles = pinRowsFromGit(repo, FIXTURE_COMMIT, FIXTURE_DEPENDENCY_PATHS, deadlineAt, clock, env, progress);
    return { sourceFiles, dependencyFiles, baseFiles: [], sourceTreeSha256: hashBytes(Buffer.from(stable(sourceFiles), "utf8")) };
  }
  const sourceFiles = ATTESTOR_SOURCE_PATHS.map((file, index) => ({ path: file, sha256: ATTESTOR_SOURCE_HASHES[index] }));
  const baseFiles = FIXTURE_BASE_PATHS.map((file, index) => ({ path: file, sha256: FIXTURE_BASE_HASHES[index] }));
  const dependencyFiles = pinRowsFromGit(repo, ATTESTOR_COMMIT, ATTESTOR_DEPENDENCY_PATHS, deadlineAt, clock, env, progress);
  const baseActual = pinRowsFromGit(FIXTURE_REPO, FIXTURE_COMMIT, FIXTURE_BASE_PATHS, deadlineAt, clock, env, progress);
  if (stable(baseActual) !== stable(baseFiles)) fail("source-drift", "attestor inherited fixture bytes differ from the reviewed 93 base");
  return { sourceFiles, dependencyFiles, baseFiles, sourceTreeSha256: hashBytes(Buffer.from(stable(sourceFiles), "utf8")) };
}

function verifySelectedSource(phase, dependencies, deadlineAt, clock) {
  const repo = phase.repo;
  const expectedCommit = phase.sourceCommit;
  const env = dependencies.sourceEnv;
  const phaseStartedAt = dependencies.phaseStartedMono ?? clock();
  let lastProgressAt = phaseStartedAt;
  const reportProgress = () => {
    const current = clock();
    if (current - lastProgressAt >= MAX_PROGRESS_INTERVAL_MS && typeof dependencies.progress === "function") {
      const wallRemaining = dependencies.phaseHardDeadlineEpochMs === undefined
        ? Number.POSITIVE_INFINITY
        : dependencies.phaseHardDeadlineEpochMs - (dependencies.wallNow ? dependencies.wallNow() : Date.now());
      dependencies.progress({
        runId: phase.grant.runId,
        elapsedMs: Math.max(0, Math.floor(current - phaseStartedAt)),
        remainingMs: Math.max(0, Math.floor(Math.min(deadlineAt - current, wallRemaining))),
      });
      lastProgressAt = current;
    }
  };
  const remaining = Math.floor(deadlineAt - clock());
  if (remaining <= 0) fail("source-deadline", "source preflight exceeded the grant envelope");
  const resolvedRepo = fs.realpathSync(repo);
  if (resolvedRepo !== repo) fail("source-path", "selected published source directory is not its fixed physical path");
  reportProgress();
  const head = gitText(repo, ["rev-parse", "HEAD"], Math.min(1_000, remaining), env);
  reportProgress();
  if (head !== expectedCommit) fail("source-commit", "selected published source HEAD differs from its reviewed commit");
  const status = gitText(repo, ["status", "--porcelain", "--untracked-files=all"], Math.min(1_000, Math.max(1, deadlineAt - clock())), env);
  reportProgress();
  if (status !== "") fail("source-dirty", "selected published source checkout is not clean");
  const pins = expectedPinsFor(phase.kind, repo, env, deadlineAt, clock, reportProgress);
  reportProgress();
  const grant = phase.grant;
  if (grant.sourceTreeSha256 !== pins.sourceTreeSha256 || stable(grant.sourceFiles) !== stable(pins.sourceFiles) || stable(grant.dependencyFiles) !== stable(pins.dependencyFiles)) fail("source-grant-pins", "grant source/dependency inventory differs from reviewed committed bytes");
  if (phase.kind === "attestor" && stable(grant.source897Files) !== stable(pins.baseFiles)) fail("source-base-pins", "attestor grant does not bind the exact reviewed 93 fixture bytes");
  return { repo, commit: head, sourceFiles: pins.sourceFiles, baseFiles: pins.baseFiles, dependencyFiles: pins.dependencyFiles };
}

async function verifyNodeRuntime(timing, deps) {
  const nodePhysicalPath = fs.realpathSync(NODE);
  if (process.execPath !== nodePhysicalPath && path.resolve(process.execPath) !== path.resolve(NODE)) fail("node-pin", "launcher is not running under the pinned Node executable");
  if (process.version !== "v24.22.1") fail("node-pin", "launcher Node version is not 24.22.1");
  const stat = fs.statSync(nodePhysicalPath);
  if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_PINNED_NODE_BYTES) fail("node-pin", "pinned Node executable size is outside its fixed bound");
  const bytes = await boundedArtifactStream(
    nodePhysicalPath,
    MAX_PINNED_NODE_BYTES,
    timing.hardDeadlineMono,
    deps.monoNow,
    false,
    timing.hardDeadlineEpochMs,
    deps.wallNow,
  );
  if (bytes.sha256 !== NODE_SHA256) fail("node-pin", "pinned Node executable bytes do not match the reviewed digest");
}

function childEnvironment(phaseType, grantPath, connectionString, envSource = process.env) {
  const allowed = ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"];
  const result = {};
  for (const key of allowed) {
    const value = envSource[key];
    if (typeof value === "string" && value.length > 0) result[key] = value;
  }
  if (!result.HOME || !path.isAbsolute(result.HOME)) fail("child-environment", "actual HOME is required and must remain unchanged");
  if (!result.PATH || result.PATH.split(path.delimiter).some((entry) => entry.length === 0 || !path.isAbsolute(entry))) fail("child-environment", "actual PATH must contain only nonempty absolute directories");
  result.PATH = `${TOOL_BIN}${path.delimiter}${result.PATH}`;
  if (phaseType === "fixture") {
    result.SLOWLANE_WHOLEFILE_NATIVE_MODE = "root-issued-single-phase";
    result.SLOWLANE_WHOLEFILE_GRANT_PATH = grantPath;
    result.SLOWLANE_WHOLEFILE_CONNECTION_URL = connectionString;
  }
  return result;
}

function invocationFor(phase) {
  const connectionString = `postgres://slowlane_test@127.0.0.1:55432/${phase.row.databaseName}`;
  const webRoot = path.join(phase.repo, "apps/web");
  if (phase.kind === "fixture") {
    const vitest = path.join(webRoot, "node_modules/vitest/vitest.mjs");
    const integrationTest = "scripts/recovery/canonical-wholefile.postgres.integration.test.ts";
    const config = "scripts/recovery/vitest.canonical-wholefile.config.ts";
    const argv = [vitest, "run", "--config", config, "--no-cache", "--maxWorkers=1", "--no-file-parallelism", integrationTest];
    return { executable: NODE, argv, cwd: webRoot, connectionString, artifactRoot: path.join(phase.repo, "apps/web/scripts/recovery/.work/canonical-wholefile-evidence", phase.grant.runId) };
  }
  const tsx = path.join(webRoot, "node_modules/tsx/dist/cli.mjs");
  const source = path.join(webRoot, "scripts/recovery/canonical-wholefile-root-attestor.ts");
  const argv = [tsx, source, "attest-readonly", phase.grantPath, connectionString];
  return { executable: NODE, argv, cwd: webRoot, connectionString, artifactRoot: path.join(phase.grant.outputRoot, phase.grant.runId) };
}

function assertPrivateDirectory(directory, expectedUid = typeof process.getuid === "function" ? process.getuid() : null) {
  const absolute = path.resolve(directory);
  const stat = fs.lstatSync(absolute);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777) !== PRIVATE_MODE || (expectedUid !== null && stat.uid !== expectedUid)) fail("private-directory", "launcher state root must be an owned nonsymlink mode-0700 directory");
  if (fs.realpathSync(absolute) !== absolute) fail("private-directory", "launcher state path must be physically rooted at its fixed location");
  return absolute;
}

function ensurePrivateDirectory(directory, parent, expectedUid) {
  const absolute = path.resolve(directory);
  const parentAbsolute = path.resolve(parent);
  assertPrivateDirectory(parentAbsolute, expectedUid);
  if (path.dirname(absolute) !== parentAbsolute) fail("private-directory", "launcher state directory is outside its one-level private parent");
  try { fs.mkdirSync(absolute, { mode: PRIVATE_MODE }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  return assertPrivateDirectory(absolute, expectedUid);
}

function remainingPhaseMs(timing, deps) {
  return Math.floor(Math.min(timing.hardDeadlineMono - deps.monoNow(), timing.hardDeadlineEpochMs - deps.wallNow()));
}

async function boundedPhaseIO(dispatch, timing, deps, label, onLate = null) {
  if (typeof dispatch !== "function") fail("artifact-operation", label + " must be dispatched lazily");
  const beforeDispatch = remainingPhaseMs(timing, deps);
  if (beforeDispatch <= 0) fail("artifact-deadline", label + " reached the shared phase deadline before dispatch");
  let timer;
  let timedOut = false;
  let operation;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      reject(Object.assign(new Error(label + " reached the shared phase deadline"), { code: "artifact-deadline" }));
    }, beforeDispatch);
  });
  // Recheck after installing the timer and immediately before dispatch. The
  // caller's thunk keeps a timeout from starting filesystem work at all.
  if (remainingPhaseMs(timing, deps) <= 0) {
    clearTimeout(timer);
    fail("artifact-deadline", label + " reached the shared phase deadline before dispatch");
  }
  try { operation = Promise.resolve(dispatch()); }
  catch (error) { clearTimeout(timer); throw error; }
  const observed = operation.then(
    (value) => {
      if (timedOut || remainingPhaseMs(timing, deps) <= 0) {
        timedOut = true;
        if (typeof onLate === "function") {
          try { Promise.resolve(onLate(value)).catch(() => {}); } catch { /* late cleanup remains unacknowledged */ }
        }
        throw Object.assign(new Error(label + " acknowledged after the shared phase deadline"), { code: "artifact-deadline" });
      }
      return value;
    },
    (error) => { throw error; },
  );
  // Attach a rejection observer now so a late failure cannot become unhandled.
  observed.catch(() => {});
  return Promise.race([observed, timeout]).finally(() => clearTimeout(timer));
}

async function readHandleBytes(handle, byteLength, timing, deps, label) {
  const bytes = Buffer.alloc(byteLength);
  let offset = 0;
  while (offset < byteLength) {
    const result = await boundedPhaseIO(() => handle.read(bytes, offset, byteLength - offset, offset), timing, deps, label);
    if (result.bytesRead <= 0) fail("artifact-readback", label + " ended before all bytes were read");
    offset += result.bytesRead;
  }
  return bytes;
}

async function writeOnceJson(filePath, value, timing, deps, mode = FILE_MODE) {
  const bytes = Buffer.from(stable(value) + "\n", "utf8");
  const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0);
  let handle = null;
  try {
    handle = await boundedPhaseIO(() => fs.promises.open(filePath, flags, mode), timing, deps, "write-once launcher artifact open", (lateHandle) => lateHandle.close());
    await boundedPhaseIO(() => handle.writeFile(bytes), timing, deps, "write-once launcher artifact write");
    await boundedPhaseIO(() => handle.sync(), timing, deps, "write-once launcher artifact fsync");
    const stat = await boundedPhaseIO(() => handle.stat(), timing, deps, "write-once launcher artifact stat");
    if (!stat.isFile() || (stat.mode & 0o777) !== mode || stat.size !== bytes.byteLength ||
        (typeof process.getuid === "function" && stat.uid !== process.getuid()))
      fail("artifact-write", "write-once launcher artifact did not persist with the expected private shape");
    const readback = await readHandleBytes(handle, bytes.byteLength, timing, deps, "write-once launcher artifact readback");
    await boundedPhaseIO(() => handle.close(), timing, deps, "write-once launcher artifact close");
    handle = null;
    if (!readback.equals(bytes)) fail("artifact-readback", "write-once launcher artifact readback differs from its original bytes");
    return { sha256: hashBytes(readback), bytes: readback.byteLength };
  } catch (error) {
    if (handle) {
      try { await boundedPhaseIO(() => handle.close(), timing, deps, "launcher artifact failure close"); } catch { /* retain the original uncertainty */ }
    }
    throw error;
  }
}

function noSymlinkPhysicalFile(root, relativePath) {
  if (typeof relativePath !== "string" || relativePath.length === 0 || path.isAbsolute(relativePath) || relativePath.split(/[\\/]/).some((part) => part === ".." || part === "")) fail("artifact-path", "artifact index path is not a safe relative path");
  const rootPhysical = fs.realpathSync(root);
  const lexical = path.resolve(rootPhysical, relativePath);
  if (lexical !== rootPhysical && !lexical.startsWith(`${rootPhysical}${path.sep}`)) fail("artifact-path", "artifact path escapes its run root");
  let cursor = rootPhysical;
  for (const component of path.relative(rootPhysical, lexical).split(path.sep)) {
    cursor = path.join(cursor, component);
    const stat = fs.lstatSync(cursor);
    if (stat.isSymbolicLink()) fail("artifact-path", "artifact path includes a symlink");
  }
  if (fs.realpathSync(lexical) !== lexical) fail("artifact-path", "artifact lexical and physical paths differ");
  const stat = fs.lstatSync(lexical);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o777) !== FILE_MODE) fail("artifact-file", "indexed artifact must be a private nonsymlink regular file");
  return { path: lexical, stat };
}

function checkBeforeDeadline(deadlineAt, clock, label, wallDeadlineAt = Number.POSITIVE_INFINITY, wallClock = Date.now) {
  if (clock() >= deadlineAt || wallClock() >= wallDeadlineAt) fail("artifact-deadline", label + " exceeded the shared phase envelope");
}

function boundedArtifactStream(filePath, maxBytes, deadlineAt, clock, collectBytes, wallDeadlineAt = Number.POSITIVE_INFINITY, wallClock = Date.now) {
  checkBeforeDeadline(deadlineAt, clock, "artifact read", wallDeadlineAt, wallClock);
  const stream = fs.createReadStream(filePath, {
    highWaterMark: 64 * 1024,
    flags: fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
  });
  const closed = new Promise((resolve) => stream.once("close", resolve));
  const operation = (async () => {
    const chunks = collectBytes ? [] : null;
    const digest = collectBytes ? null : crypto.createHash("sha256");
    let bytes = 0;
    for await (const chunk of stream) {
      checkBeforeDeadline(deadlineAt, clock, "artifact read", wallDeadlineAt, wallClock);
      bytes += chunk.byteLength;
      if (bytes > maxBytes) fail("artifact-size", "artifact exceeds its fixed byte limit");
      if (collectBytes) chunks.push(chunk);
      else digest.update(chunk);
    }
    await closed;
    checkBeforeDeadline(deadlineAt, clock, "artifact read", wallDeadlineAt, wallClock);
    return collectBytes
      ? { bytes, contents: Buffer.concat(chunks, bytes) }
      : { bytes, sha256: digest.digest("hex") };
  })();
  let timer;
  const remaining = Math.min(deadlineAt - clock(), wallDeadlineAt - wallClock());
  const timeout = Number.isFinite(remaining)
    ? new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error("artifact read reached the shared phase deadline"), { code: "artifact-deadline" })), Math.max(0, remaining));
    })
    : null;
  return (timeout ? Promise.race([operation, timeout]) : operation)
    .catch((error) => {
      stream.destroy();
      operation.catch(() => {});
      throw error;
    })
    .finally(() => clearTimeout(timer));
}

async function verifyArtifactIndex(phase, invocation, deadlineAt = Number.POSITIVE_INFINITY, clock = () => Number(process.hrtime.bigint()) / 1e6, wallDeadlineAt = Number.POSITIVE_INFINITY, wallClock = Date.now) {
  checkBeforeDeadline(deadlineAt, clock, "artifact index", wallDeadlineAt, wallClock);
  const root = path.resolve(invocation.artifactRoot);
  const base = phase.kind === "fixture"
    ? path.resolve(phase.repo, "apps/web/scripts/recovery/.work/canonical-wholefile-evidence")
    : path.resolve(phase.repo, "apps/web/scripts/recovery/.work/canonical-wholefile-root-attestations");
  if (path.dirname(root) !== base || path.basename(root) !== phase.grant.runId) fail("artifact-root", "phase artifacts are not at the exact run-scoped private root");
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || (rootStat.mode & 0o077) !== 0 || fs.realpathSync(root) !== root) fail("artifact-root", "phase artifact root must be physically contained and private");
  const indexPath = noSymlinkPhysicalFile(root, "index.json");
  const terminalPath = noSymlinkPhysicalFile(root, "terminal.json");
  if (indexPath.stat.size > MAX_GRANT_BYTES || terminalPath.stat.size > MAX_GRANT_BYTES) fail("artifact-size", "phase index or terminal exceeds its fixed size limit");
  const indexRead = await boundedArtifactStream(indexPath.path, MAX_GRANT_BYTES, deadlineAt, clock, true, wallDeadlineAt, wallClock);
  const terminalRead = await boundedArtifactStream(terminalPath.path, MAX_GRANT_BYTES, deadlineAt, clock, true, wallDeadlineAt, wallClock);
  const indexBytes = indexRead.contents;
  const terminalBytes = terminalRead.contents;
  const index = JSON.parse(indexBytes.toString("utf8"));
  const terminal = JSON.parse(terminalBytes.toString("utf8"));
  if (!Buffer.from(stable(index) + "\n").equals(indexBytes) ||
      !Buffer.from(stable(terminal) + "\n").equals(terminalBytes))
    fail("artifact-serialization", "phase index and terminal are not exact stable write-once JSON bytes");
  let rows;
  if (phase.kind === "fixture") {
    exactKeys(index, ["evidenceClassification", "includesIndexItself", "files", "terminalSha256", "rootRatified", "metadataAdmission"], "fixture artifact index");
    if (index.includesIndexItself !== false || index.rootRatified !== false || index.metadataAdmission !== false || index.evidenceClassification !== "observed-unreviewed") fail("artifact-index", "fixture index classification/approval flags are not truthful");
    rows = index.files;
  } else {
    exactKeys(index, ["protocol", "artifacts", "terminalSha256"], "attestor artifact index");
    if (index.protocol !== 1) fail("artifact-index", "attestor artifact protocol differs");
    rows = index.artifacts;
  }
  const requiredPaths = expectedPhaseArtifactPaths(phase).sort();
  const actualPaths = Array.isArray(rows) ? rows.map((row) => row.path).sort() : [];
  if (stable(actualPaths) !== stable(requiredPaths))
    fail("artifact-inventory", "phase artifact index omits or adds a mandatory capture");
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > MAX_PHASE_ARTIFACT_COUNT) fail("artifact-index", "artifact index is incomplete or exceeds the fixed entry count");
  const names = new Set();
  let terminalRow = null;
  const verified = [];
  let aggregateBytes = 0;
  for (const row of rows) {
    checkBeforeDeadline(deadlineAt, clock, "artifact index verification");
    exactKeys(row, ["path", "sha256", "bytes"], "indexed artifact row");
    if (typeof row.path !== "string" || names.has(row.path) || row.path === "index.json") fail("artifact-index", "artifact index has duplicate/self-referential paths");
    names.add(row.path);
    exactHash(row.sha256, "indexed artifact digest");
    if (!Number.isSafeInteger(row.bytes) || row.bytes <= 0 || row.bytes > MAX_PHASE_ARTIFACT_FILE_BYTES) fail("artifact-index", "indexed artifact byte length is invalid or exceeds the fixed file cap");
    aggregateBytes += row.bytes;
    if (aggregateBytes > MAX_PHASE_ARTIFACT_TOTAL_BYTES) fail("artifact-size", "phase artifacts exceed the fixed aggregate byte cap");
    const found = noSymlinkPhysicalFile(root, row.path);
    if (found.stat.size !== row.bytes) fail("artifact-integrity", "indexed artifact byte length differs");
    const measured = row.path === "terminal.json"
      ? { bytes: terminalBytes.byteLength, sha256: hashBytes(terminalBytes) }
      : await boundedArtifactStream(found.path, row.bytes, deadlineAt, clock, false, wallDeadlineAt, wallClock);
    if (measured.bytes !== row.bytes || measured.sha256 !== row.sha256) fail("artifact-integrity", "indexed artifact bytes differ");
    verified.push(row.path);
    if (row.path === "terminal.json") terminalRow = row;
  }
  if (!terminalRow || index.terminalSha256 !== hashBytes(terminalBytes) || terminalRow.sha256 !== index.terminalSha256 || terminalRow.bytes !== terminalBytes.byteLength) fail("artifact-crosslink", "terminal bytes do not match the index crosslink");
  if (!Array.isArray(terminal.artifacts) || terminal.artifacts.some((row) => row.path === "terminal.json" || row.path === "index.json")) fail("artifact-crosslink", "terminal artifact list is malformed or self-referential");
  const earlierRows = rows.filter((row) => row.path !== "terminal.json");
  if (stable(terminal.artifacts) !== stable(earlierRows)) fail("artifact-crosslink", "terminal artifact inventory differs from the indexed preceding artifacts");
  if (terminal.rootRatified !== false || terminal.metadataAdmission !== false) fail("artifact-admission", "phase source artifact claims approval/admission");
  if (phase.kind === "fixture") {
    if (terminal.evidenceClassification !== "observed-unreviewed" || terminal.runId !== phase.grant.runId || terminal.phase !== phase.grant.phase || terminal.targetId !== phase.row.targetId || terminal.targetDatabase !== phase.row.databaseName || terminal.candidateOrdinal !== phase.row.candidateOrdinal) fail("artifact-terminal", "fixture terminal does not bind its one grant");
    const expected = expectedFixtureCounters(phase);
    for (const [key, value] of Object.entries(expected)) if (terminal[key] !== value) fail("artifact-counters", `fixture terminal ${key} does not match the single issued phase`);
    if (terminal.purpose !== phase.grant.purpose ||
        terminal.predecessorThroughOrdinal !== phase.row.predecessorThroughOrdinal ||
        terminal.beginAcknowledgements !== expected.beginAcknowledgements ||
        terminal.pendingOperationAtTerminal !== false || terminal.discardAcknowledged !== true ||
        terminal.noCanonicalExecutionClaim !== true || terminal.originalLedgerAdoption !== false ||
        terminal.runtimeManifestApproval !== false || terminal.reviewId !== null || terminal.reviewedBy !== null)
      fail("artifact-terminal", "fixture terminal lifecycle, phase, or claim fields are not an acknowledged observed-unreviewed outcome");
    const expectsSqlError = phase.grant.controlKind === "post-file-error-0002";
    const expectsAbsencePredicate = phase.grant.controlKind === "pgcrypto-present-before-0009" ||
      (phase.grant.phase === "rollback-observation" && phase.grant.candidateOrdinal === 9);
    if (terminal.expectedSqlState22012Observed !== expectsSqlError ||
        terminal.pgcryptoAbsencePredicateReached !== expectsAbsencePredicate)
      fail("artifact-control", "fixed negative-control terminal does not report its exact observed predicate/outcome");
  } else {
    if (terminal.status !== "observed-unreviewed" || terminal.checkpoint !== phase.grant.checkpoint ||
        stable(terminal.target) !== stable(phase.grant.target) || terminal.rollbackAttempted !== true ||
        terminal.rollbackAcknowledged !== true || terminal.originalSessionShutdownAttempted !== true ||
        terminal.originalSessionShutdownAcknowledged !== true || !Number.isSafeInteger(terminal.backendPid) ||
        terminal.backendPid <= 0 || terminal.indexPath !== "index.json" ||
        !Array.isArray(terminal.operationTranscript) || !terminal.networkGuard || typeof terminal.networkGuard !== "object")
      fail("artifact-terminal", "attestor terminal does not prove its one read-only rollback and shutdown outcome");
  }
  return { root, indexSha256: hashBytes(indexBytes), terminalSha256: hashBytes(terminalBytes), artifactCount: rows.length, verifiedPaths: verified, terminal };
}

function expectedFixtureCounters(phase) {
  const grant = phase.grant;
  if (grant.phase === "prefix-construction") {
    return {
      canonicalFileDispatchCount: grant.constructionFileCount,
      canonicalSettlementAcknowledgements: grant.constructionFileCount,
      beginAcknowledged: grant.constructionFileCount > 0,
      beginAcknowledgements: grant.constructionFileCount,
      commitAcknowledgements: grant.constructionFileCount,
      rollbackAcknowledged: false,
    };
  }
  if (grant.phase === "rollback-observation") return {
    canonicalFileDispatchCount: 1,
    canonicalSettlementAcknowledgements: 1,
    beginAcknowledged: true,
    beginAcknowledgements: 1,
    commitAcknowledgements: 0,
    rollbackAcknowledged: true,
  };
  if (grant.controlKind === "post-file-error-0002") return {
    canonicalFileDispatchCount: 1,
    canonicalSettlementAcknowledgements: 1,
    beginAcknowledged: true,
    beginAcknowledgements: 1,
    commitAcknowledgements: 0,
    rollbackAcknowledged: true,
  };
  return {
    canonicalFileDispatchCount: 0,
    canonicalSettlementAcknowledgements: 0,
    beginAcknowledged: false,
    beginAcknowledgements: 0,
    commitAcknowledgements: 0,
    rollbackAcknowledged: false,
  };
}

const SNAPSHOT_ARTIFACT_NAMES = Object.freeze([
  "catalog.json", "supplemental.json", "relationships.json", "original-ledger.json",
  "installation-ledger.json", "table-row-coverage.json", "sequence-coverage.json",
  "identity.json", "hashes.json",
]);

function snapshotArtifactPaths(prefix) {
  return SNAPSHOT_ARTIFACT_NAMES.map((name) => prefix ? prefix + "/" + name : name);
}

function expectedPhaseArtifactPaths(phase) {
  if (phase.kind === "attestor") return ["inputs.json", ...SNAPSHOT_ARTIFACT_NAMES, "terminal.json"];
  const paths = ["inputs.json", ...snapshotArtifactPaths("before")];
  if (phase.grant.phase === "prefix-construction") {
    for (let ordinal = 0; ordinal < phase.grant.constructionFileCount; ordinal += 1) {
      const prefix = "construction/file-" + String(ordinal).padStart(4, "0");
      paths.push(...snapshotArtifactPaths(prefix), prefix + "-receipt.json");
    }
  } else if (phase.grant.controlKind === "pgcrypto-present-before-0009") {
    paths.push(...snapshotArtifactPaths("after-precondition-denial"));
  } else {
    paths.push(...snapshotArtifactPaths("in-transaction"), ...snapshotArtifactPaths("after-rollback"));
  }
  paths.push("terminal.json");
  return paths;
}

function checkTargetRoot(root) {
  const stat = fs.lstatSync(root);
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777) !== PRIVATE_MODE ||
      (uid !== null && stat.uid !== uid) || fs.realpathSync(root) !== root)
    fail("private-root", "existing private metadata folder must be owned, nonsymlink, and mode 0700");
}

function verifyPnpm(env, cwd, timeoutMs = 2_000) {
  const result = spawnSync(PNPM, ["--version"], { cwd, env, encoding: "utf8", timeout: timeoutMs, maxBuffer: 1024, stdio: ["ignore", "pipe", "pipe"] });
  if (result.error || result.status !== 0 || result.stdout.trim() !== "12.14.0") fail("pnpm-pin", "pinned pnpm 12.14.0 is unavailable through its real tool path");
}

function processGroupExists(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(-pid, 0); return true; }
  catch (error) { return error.code !== "ESRCH"; }
}

function signalOwnedGroup(pid, signal) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(-pid, signal); return true; }
  catch (error) { if (error.code === "ESRCH") return false; throw error; }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

function logChildStream(stream, writer, counter) {
  if (!stream) return;
  writer.stream.on("error", (error) => { counter.error = error.code || "log-write-error"; });
  stream.on("data", (chunk) => {
    if (counter.error) return;
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    const accepted = Math.max(0, Math.min(bytes.length, MAX_LOG_BYTES - counter.bytes));
    if (accepted > 0) {
      try {
        const writable = writer.stream.write(bytes.subarray(0, accepted), (error) => {
          if (error) counter.error = error.code || "log-write-error";
        });
        counter.bytes += accepted;
        if (!writable) {
          stream.pause();
          writer.stream.once("drain", () => stream.resume());
        }
      } catch (error) {
        counter.error = error.code || "log-write-error";
      }
    }
    if (accepted < bytes.length) counter.truncated = true;
  });
}

async function finishLogWriter(writer, timing, deps, label) {
  let handle = null;
  try {
    // Observe both terminal events before ending the stream. A single stream
    // error rejects both event waiters; both outcomes stay observed together.
    const [finishResult, closeResult] = await boundedPhaseIO(() => {
      const finish = observeStreamEvent(writer.stream, "finish");
      const close = observeStreamEvent(writer.stream, "close");
      writer.stream.end();
      return Promise.all([finish, close]);
    }, timing, deps, label + " finish/close settlement");
    if (finishResult.error || closeResult.error) throw finishResult.error || closeResult.error;
    const flags = fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0);
    handle = await boundedPhaseIO(() => fs.promises.open(writer.path, flags), timing, deps, label + " readback open", (lateHandle) => lateHandle.close());
    await boundedPhaseIO(() => handle.sync(), timing, deps, label + " fsync");
    const stat = await boundedPhaseIO(() => handle.stat(), timing, deps, label + " stat");
    if (!stat.isFile() || (stat.mode & 0o777) !== FILE_MODE || stat.size > MAX_LOG_BYTES ||
        (typeof process.getuid === "function" && stat.uid !== process.getuid()))
      fail("log-file", label + " has an invalid private file shape");
    const readback = await readHandleBytes(handle, stat.size, timing, deps, label + " readback");
    if (readback.byteLength !== writer.counter.bytes) fail("log-file", label + " readback differs from acknowledged log writes");
    await boundedPhaseIO(() => handle.close(), timing, deps, label + " readback close");
    handle = null;
    writer.counter.sha256 = hashBytes(readback);
    writer.closed = true;
    return writer.counter;
  } catch (error) {
    writer.counter.error ||= error.code || "log-write-uncertain";
    writer.stream.destroy();
    if (handle) {
      try { await boundedPhaseIO(() => handle.close(), timing, deps, label + " failure close"); } catch { /* preserve unacknowledged close as HOLD */ }
    }
    try { await boundedPhaseIO(() => writer.stream.closed ? Promise.resolve() : observeStreamEvent(writer.stream, "close"), timing, deps, label + " failure stream close"); } catch { /* preserve unacknowledged close as HOLD */ }
    return writer.counter;
  }
}

function observeStreamEvent(stream, eventName) {
  if (eventName === "finish" && stream.writableFinished) return Promise.resolve({ event: eventName });
  if (eventName === "close" && stream.closed) return Promise.resolve({ event: eventName });
  return new Promise((resolve) => {
    const cleanup = () => {
      stream.removeListener(eventName, onEvent);
      stream.removeListener("error", onError);
    };
    const onEvent = () => { cleanup(); resolve({ event: eventName }); };
    // Writable errors settle the finish waiter, but close remains pending
    // until the actual close event. This preserves the independent shutdown
    // acknowledgement rather than treating an error as closure.
    const onError = (error) => {
      if (eventName === "close") return;
      cleanup();
      resolve({ error });
    };
    stream.once(eventName, onEvent);
    if (eventName === "close") stream.on("error", onError);
    else stream.once("error", onError);
  });
}

function waitForStreamEvent(stream, eventName) {
  return new Promise((resolve, reject) => {
    stream.once(eventName, resolve);
    stream.once("error", reject);
  });
}

function observeChildOutputEnd(stream) {
  const state = { ended: !stream || stream.readableEnded, error: null, promise: null };
  if (!stream || state.ended) {
    state.promise = Promise.resolve();
    return state;
  }
  state.promise = new Promise((resolve) => {
    stream.once("end", () => { state.ended = true; resolve(); });
    stream.on("error", (error) => { state.error = error.code || "child-output-error"; });
  });
  return state;
}

async function awaitChildOutputEnd(states, hardDeadlineAt, hardDeadlineEpochMs, deps) {
  for (const state of states) if (state.stream) state.stream.resume();
  const remainingUntilHard = () => Math.min(hardDeadlineAt - deps.monoNow(), hardDeadlineEpochMs - deps.wallNow());
  while (states.some((state) => !state.ended) && remainingUntilHard() > 0)
    await Promise.race([Promise.all(states.map((state) => state.promise)), wait(Math.min(PROCESS_DRAIN_POLL_MS, remainingUntilHard()))]);
  return states.every((state) => state.ended && !state.error);
}

async function superviseChild(invocation, env, timing, runId, deps, logWriters) {
  const launchAt = deps.monoNow();
  const childDeadlineAt = timing.killDeadlineMono ?? (launchAt + Math.max(0, timing.killAtEpochMs - deps.wallNow()));
  const hardDeadlineAt = timing.hardDeadlineMono ?? (launchAt + Math.max(0, timing.hardDeadlineEpochMs - deps.wallNow()));
  const remainingUntil = (monoDeadline, wallDeadline) => Math.min(monoDeadline - deps.monoNow(), wallDeadline - deps.wallNow());
  if (childDeadlineAt <= launchAt || hardDeadlineAt <= childDeadlineAt) fail("deadline-too-short", "insufficient issued phase time remains for one bounded child attempt");
  const child = deps.spawn(invocation.executable, invocation.argv, {
    cwd: invocation.cwd,
    env,
    detached: true,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (!child || typeof child.once !== "function") fail("child-spawn", "child process handle cannot report original error and close acknowledgements");
  const stdoutCounter = logWriters.stdout.counter;
  const stderrCounter = logWriters.stderr.counter;
  const stdoutOutput = observeChildOutputEnd(child.stdout);
  const stderrOutput = observeChildOutputEnd(child.stderr);
  stdoutOutput.stream = child.stdout;
  stderrOutput.stream = child.stderr;
  logChildStream(child.stdout, logWriters.stdout, stdoutCounter);
  logChildStream(child.stderr, logWriters.stderr, stderrCounter);
  let spawnError = null;
  let closed = false;
  let closeInfo = null;
  const closePromise = new Promise((resolve) => {
    child.once("error", (error) => { spawnError = error; });
    child.once("close", (code, signal) => {
      closed = true;
      closeInfo = { code, signal };
      if (child.stdout) child.stdout.resume();
      if (child.stderr) child.stderr.resume();
      resolve(closeInfo);
    });
  });
  const pidIsOwned = Number.isSafeInteger(child.pid) && child.pid > 0;
  if (!pidIsOwned) {
    spawnError ||= Object.assign(new Error("spawn did not provide an owned process-group PID"), { code: "missing-pid" });
    let interruptedWithoutPid = null;
    let outputsDrained = false;
    const onUnknownPidInterrupt = (signal) => { interruptedWithoutPid = signal; };
    process.on("SIGINT", onUnknownPidInterrupt);
    process.on("SIGTERM", onUnknownPidInterrupt);
    try {
      while (!closed && !interruptedWithoutPid) {
        const remaining = remainingUntil(childDeadlineAt, timing.killAtEpochMs);
        if (remaining <= 0) break;
        await Promise.race([closePromise, wait(Math.min(PROCESS_DRAIN_POLL_MS, remaining))]);
      }
      outputsDrained = closed
        ? await awaitChildOutputEnd([stdoutOutput, stderrOutput], hardDeadlineAt, timing.hardDeadlineEpochMs, deps)
        : false;
    } finally {
      process.removeListener("SIGINT", onUnknownPidInterrupt);
      process.removeListener("SIGTERM", onUnknownPidInterrupt);
    }
    return {
      pid: null,
      spawnError: String(spawnError.code || spawnError.name || "missing-pid"),
      exitObserved: closed,
      exitCode: closeInfo?.code ?? null,
      signal: closeInfo?.signal ?? null,
      forcedTermination: false,
      interrupted: interruptedWithoutPid,
      terminateSignal: null,
      killSignal: null,
      groupDrained: false,
      outputsDrained,
      outputError: stdoutOutput.error || stderrOutput.error,
      groupSignalError: "pid-unavailable",
      stdout: stdoutCounter,
      stderr: stderrCounter,
      hardDeadlineEpochMs: timing.hardDeadlineEpochMs,
      childDeadlineEpochMs: timing.killAtEpochMs,
    };
  }
  let interrupted = null;
  const onInterrupt = (signal) => { interrupted = signal; };
  process.on("SIGINT", onInterrupt);
  process.on("SIGTERM", onInterrupt);
  let forcedTermination = false;
  let terminateSignal = null;
  let killSignal = null;
  let lastProgressAt = launchAt;
  let groupDrained = false;
  let groupSignalError = null;
  const phaseStartedAt = timing.phaseStartedMono ?? launchAt;
  const progress = (remaining) => {
    if (typeof deps.progress === "function") deps.progress({ runId, elapsedMs: Math.max(0, Math.floor(deps.monoNow() - phaseStartedAt)), remainingMs: Math.max(0, Math.floor(remaining)) });
  };
  try {
    progress(childDeadlineAt - launchAt);
    while (!closed) {
      const mono = deps.monoNow();
      if (interrupted || remainingUntil(childDeadlineAt, timing.killAtEpochMs) <= 0) {
        forcedTermination = true;
        terminateSignal = interrupted || "SIGTERM";
        try { deps.signalGroup(child.pid, terminateSignal); }
        catch (error) { groupSignalError = error.code || "signal-error"; }
        const graceDeadline = Math.min(hardDeadlineAt, deps.monoNow() + TERMINATE_GRACE_MS);
        while (!closed && deps.monoNow() < graceDeadline && remainingUntil(hardDeadlineAt, timing.hardDeadlineEpochMs) > 0)
          await Promise.race([closePromise, wait(Math.min(PROCESS_DRAIN_POLL_MS, graceDeadline - deps.monoNow(), remainingUntil(hardDeadlineAt, timing.hardDeadlineEpochMs)))]);
        if (!closed) {
          killSignal = "SIGKILL";
          try { deps.signalGroup(child.pid, "SIGKILL"); }
          catch (error) { groupSignalError = error.code || "signal-error"; }
        }
        break;
      }
      const childRemaining = remainingUntil(childDeadlineAt, timing.killAtEpochMs);
      if (mono - lastProgressAt >= MAX_PROGRESS_INTERVAL_MS) {
        progress(childRemaining);
        lastProgressAt = mono;
      }
      const nextProgress = Math.max(1, MAX_PROGRESS_INTERVAL_MS - (mono - lastProgressAt));
      await Promise.race([closePromise, wait(Math.min(PROCESS_DRAIN_POLL_MS, childRemaining, nextProgress))]);
    }
    if (closed) {
      while (deps.groupExists(child.pid) && remainingUntil(childDeadlineAt, timing.killAtEpochMs) > 0) {
        await wait(Math.min(PROCESS_DRAIN_POLL_MS, remainingUntil(childDeadlineAt, timing.killAtEpochMs)));
      }
      if (deps.groupExists(child.pid)) {
        forcedTermination = true;
        terminateSignal = "SIGTERM";
        try { deps.signalGroup(child.pid, "SIGTERM"); } catch (error) { groupSignalError = error.code || "signal-error"; }
        const graceDeadline = Math.min(hardDeadlineAt, deps.monoNow() + TERMINATE_GRACE_MS);
        while (deps.groupExists(child.pid) && deps.monoNow() < graceDeadline && remainingUntil(hardDeadlineAt, timing.hardDeadlineEpochMs) > 0)
          await wait(Math.min(PROCESS_DRAIN_POLL_MS, graceDeadline - deps.monoNow(), remainingUntil(hardDeadlineAt, timing.hardDeadlineEpochMs)));
        if (deps.groupExists(child.pid)) {
          killSignal = "SIGKILL";
          try { deps.signalGroup(child.pid, "SIGKILL"); } catch (error) { groupSignalError = error.code || "signal-error"; }
        }
      }
    } else {
      const remaining = remainingUntil(hardDeadlineAt, timing.hardDeadlineEpochMs);
      if (remaining > 0) await Promise.race([closePromise, wait(remaining)]);
    }
    if (closed) {
      const drainDeadline = Math.min(hardDeadlineAt, deps.monoNow() + PROCESS_DRAIN_POLL_MS);
      while (deps.groupExists(child.pid) && deps.monoNow() < drainDeadline && remainingUntil(hardDeadlineAt, timing.hardDeadlineEpochMs) > 0)
        await wait(Math.min(PROCESS_DRAIN_POLL_MS, drainDeadline - deps.monoNow(), remainingUntil(hardDeadlineAt, timing.hardDeadlineEpochMs)));
    }
    const outputsDrained = closed
      ? await awaitChildOutputEnd([stdoutOutput, stderrOutput], hardDeadlineAt, timing.hardDeadlineEpochMs, deps)
      : false;
    groupDrained = !deps.groupExists(child.pid);
    return {
      pid: child.pid,
      spawnError: spawnError ? String(spawnError.code || spawnError.name || "spawn-error") : null,
      exitObserved: closed,
      exitCode: closeInfo?.code ?? null,
      signal: closeInfo?.signal ?? null,
      forcedTermination,
      interrupted: interrupted || null,
      terminateSignal,
      killSignal,
      groupDrained,
      outputsDrained,
      outputError: stdoutOutput.error || stderrOutput.error,
      groupSignalError,
      stdout: stdoutCounter,
      stderr: stderrCounter,
      hardDeadlineEpochMs: timing.hardDeadlineEpochMs,
      childDeadlineEpochMs: timing.killAtEpochMs,
    };
  } finally {
    process.removeListener("SIGINT", onInterrupt);
    process.removeListener("SIGTERM", onInterrupt);
  }
}

function phaseTiming(parsed, nowMs, terminalReserveMs = PROCESS_TERMINAL_RESERVE_MS) {
  const { grant, timestamps } = parsed;
  const overall = grant.budgets.overallMs;
  const hardDeadlineEpochMs = Math.min(
    timestamps.cleanup,
    timestamps.expires + grant.budgets.cleanupMs,
    timestamps.issued + overall + grant.budgets.cleanupMs,
  );
  const cleanupWindow = hardDeadlineEpochMs - timestamps.expires;
  if (!(nowMs < timestamps.expires && hardDeadlineEpochMs > timestamps.expires)) fail("grant-expired", "no positive work and cleanup window remains");
  const terminalReserve = Math.max(1, Math.min(terminalReserveMs, Math.floor(cleanupWindow / 4)));
  const killAtEpochMs = hardDeadlineEpochMs - terminalReserve;
  if (killAtEpochMs <= nowMs) fail("deadline-too-short", "less than one bounded child window remains before its terminal reserve");
  return { hardDeadlineEpochMs, killAtEpochMs, terminalReserveMs: terminalReserve, observedAtEpochMs: nowMs };
}

function processResultPublication(result) {
  return {
    ...result,
    // This write-once file may become visible after its caller times out.
    // Therefore it never asserts successful launcher completion.
    launcherStatus: "HOLD",
    phaseStatus: "HOLD",
    observedUnreviewedOnly: false,
    unreviewedObservationAvailable: result.launcherStatus === "observed-unreviewed",
  };
}

function createRunStateDirectories(privateRoot, uid) {
  checkTargetRoot(privateRoot);
  const state = ensurePrivateDirectory(path.join(privateRoot, "stagec-root-phase-launcher"), privateRoot, uid);
  const revoked = ensurePrivateDirectory(path.join(state, "revoked-runids"), state, uid);
  const runs = ensurePrivateDirectory(path.join(state, "runs"), state, uid);
  return { state, revoked, runs };
}

async function createLogWriter(filePath, timing, deps) {
  const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0);
  const counter = { bytes: 0, truncated: false, error: null, sha256: null };
  let stream;
  try {
    stream = await boundedPhaseIO(() => {
      stream = fs.createWriteStream(filePath, { flags, mode: FILE_MODE, highWaterMark: 64 * 1024, autoClose: true });
      stream.on("error", (error) => { counter.error = error.code || "log-write-error"; });
      return waitForStreamEvent(stream, "open").then(() => stream);
    }, timing, deps, "launcher log open", (lateStream) => lateStream.destroy());
    return { path: filePath, stream, counter, closed: false };
  } catch (error) {
    if (stream) {
      stream.destroy();
      try { await boundedPhaseIO(() => stream.closed ? Promise.resolve() : observeStreamEvent(stream, "close"), timing, deps, "launcher log open failure close"); } catch { /* preserve the original uncertainty */ }
    }
    throw error;
  }
}

async function prepareRun(phase, privateRoot, timing, deps, now = Date.now(), uid = typeof process.getuid === "function" ? process.getuid() : null) {
  const dirs = createRunStateDirectories(privateRoot, uid);
  const revokedPath = path.join(dirs.revoked, `${phase.grant.runId}.json`);
  if (fs.existsSync(revokedPath)) fail("grant-revoked-or-replayed", "runId is already revoked or consumed by a prior launcher attempt");
  const runDirectory = path.join(dirs.runs, phase.grant.runId);
  try { fs.mkdirSync(runDirectory, { mode: PRIVATE_MODE }); }
  catch (error) { if (error.code === "EEXIST") fail("grant-revoked-or-replayed", "runId already has a launcher result directory"); throw error; }
  assertPrivateDirectory(runDirectory, uid);
  await writeOnceJson(revokedPath, {
    protocol: 1,
    runId: phase.grant.runId,
    grantSha256: phase.grantSha256,
    type: phase.kind,
    targetId: phase.row.targetId,
    disposition: "consumed-before-single-child-launch",
    recordedAt: new Date(now).toISOString(),
    hardDeadlineAt: new Date(timing.hardDeadlineEpochMs).toISOString(),
  }, timing, deps);
  const stdoutPath = path.join(runDirectory, "child.stdout.log");
  const stderrPath = path.join(runDirectory, "child.stderr.log");
  const createWriter = deps.createLogWriter || createLogWriter;
  const stdout = await createWriter(stdoutPath, timing, deps);
  let stderr;
  try { stderr = await createWriter(stderrPath, timing, deps); }
  catch (error) {
    stdout.stream.destroy();
    const close = stdout.stream.closed ? Promise.resolve({ event: "close" }) : observeStreamEvent(stdout.stream, "close");
    try { await boundedPhaseIO(() => close, timing, deps, "partial launcher log setup close"); } catch { /* retain partial setup as HOLD */ }
    throw error;
  }
  return {
    ...dirs, runDirectory, revokedPath, stdoutPath, stderrPath,
    logWriters: { stdout, stderr },
    resultPath: path.join(runDirectory, "process-result.json"),
  };
}

function assertInvocationShape(argv) {
  if (!Array.isArray(argv) || argv.length !== 5 || argv[0] !== process.execPath || argv[2] !== "fixture" && argv[2] !== "attestor") fail("cli-usage", "expected exactly: <pinned-node> launcher.cjs <fixture|attestor> <absolute-grant-path> <raw-grant-sha256>");
  if (!path.isAbsolute(argv[1]) || fs.realpathSync(argv[1]) !== fs.realpathSync(__filename)) fail("cli-path", "launcher entry path differs from this fixed source file");
  return { type: argv[2], grantPath: argv[3], expectedSha256: argv[4] };
}

function defaultDependencies() {
  const processEnv = process.env;
  const sourceEnv = {};
  for (const key of ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"]) if (typeof processEnv[key] === "string") sourceEnv[key] = processEnv[key];
  const childPath = sourceEnv.PATH;
  if (!childPath || childPath.split(path.delimiter).some((item) => !path.isAbsolute(item))) fail("launcher-environment", "launcher PATH must contain only absolute directories");
  sourceEnv.PATH = `${TOOL_BIN}${path.delimiter}${childPath}`;
  return {
    wallNow: () => Date.now(),
    monoNow: () => Number(process.hrtime.bigint()) / 1e6,
    spawn,
    groupExists: processGroupExists,
    signalGroup: signalOwnedGroup,
    progress: ({ runId, elapsedMs, remainingMs }) => process.stderr.write(`Stage C launcher runId=${runId} elapsedMs=${elapsedMs} remainingMs=${remainingMs}\n`),
    sourceEnv,
    childEnvSource: processEnv,
    privateRoot: PRIVATE_ROOT,
    uid: typeof process.getuid === "function" ? process.getuid() : null,
  };
}

async function launchValidatedPhase(args, overrides = {}) {
  const deps = { ...defaultDependencies(), ...overrides };
  const entryWallMs = deps.wallNow();
  const entryMonoMs = deps.monoNow();
  const sourceConfig = deps.sourceConfig ? deps.sourceConfig(args.type) : null;
  const parsed = readGrantFile(args.type, args.grantPath, args.expectedSha256, sourceConfig, entryWallMs);
  const timing = phaseTiming(parsed, entryWallMs);
  timing.phaseStartedMono = entryMonoMs;
  const hardDeadlineMono = entryMonoMs + Math.max(0, timing.hardDeadlineEpochMs - entryWallMs);
  timing.hardDeadlineMono = hardDeadlineMono;
  timing.killDeadlineMono = entryMonoMs + Math.max(0, timing.killAtEpochMs - entryWallMs);
  deps.phaseStartedMono = entryMonoMs;
  deps.phaseHardDeadlineEpochMs = timing.hardDeadlineEpochMs;
  if (deps.verifyNode) await deps.verifyNode(); else await verifyNodeRuntime(timing, deps);
  if (deps.monoNow() >= hardDeadlineMono || deps.wallNow() >= timing.hardDeadlineEpochMs) fail("source-deadline", "pinned runtime verification reached the issued absolute phase envelope");
  const sourceClock = () => {
    if (deps.monoNow() >= hardDeadlineMono || deps.wallNow() >= timing.hardDeadlineEpochMs) fail("source-deadline", "source verification reached the issued absolute phase envelope");
    return deps.monoNow();
  };
  const source = deps.inspectSource
    ? deps.inspectSource(parsed, hardDeadlineMono, sourceClock)
    : verifySelectedSource(parsed, deps, hardDeadlineMono, sourceClock);
  const invocation = invocationFor(parsed);
  if (path.resolve(invocation.cwd) !== path.resolve(parsed.repo, "apps/web")) fail("child-cwd", "child working directory differs from the fixed reviewed app root");
  if (path.resolve(invocation.executable) !== path.resolve(NODE)) fail("child-node", "child executable differs from the pinned Node binary");
  const childEnv = childEnvironment(parsed.kind, parsed.grantPath, invocation.connectionString, deps.childEnvSource || process.env);
  const pnpmRemaining = Math.min(hardDeadlineMono - deps.monoNow(), timing.hardDeadlineEpochMs - deps.wallNow());
  if (pnpmRemaining <= 0) fail("source-deadline", "launcher preflight reached the issued absolute phase envelope");
  if (deps.verifyPnpm) deps.verifyPnpm(childEnv, invocation.cwd, Math.min(2_000, pnpmRemaining));
  else verifyPnpm(childEnv, invocation.cwd, Math.min(2_000, pnpmRemaining));
  if (deps.monoNow() >= hardDeadlineMono || deps.wallNow() >= timing.hardDeadlineEpochMs) fail("source-deadline", "launcher preflight reached the issued absolute phase envelope");
  if (deps.monoNow() >= timing.killDeadlineMono || deps.wallNow() >= timing.killAtEpochMs) fail("source-deadline", "launcher preflight left no permitted child run window before the terminal reserve");
  const privateRoot = deps.privateRoot || PRIVATE_ROOT;
  const runState = await prepareRun(parsed, privateRoot, timing, deps, deps.wallNow(), deps.uid);
  const startedWall = entryWallMs;
  const startedMono = entryMonoMs;
  let childResult = null;
  let artifactResult = null;
  let failureCode = null;
  let exitStatus = "HOLD";
  try {
    childResult = await superviseChild(invocation, childEnv, timing, parsed.grant.runId, deps, runState.logWriters);
    if (!childResult.exitObserved || childResult.exitCode !== 0 || childResult.signal !== null || childResult.spawnError || childResult.forcedTermination || !childResult.groupDrained || !childResult.outputsDrained || childResult.outputError || childResult.stdout.error || childResult.stderr.error) {
      failureCode = childResult.forcedTermination ? "forced-termination" : childResult.stdout.error || childResult.stderr.error ? "child-log-failure" : childResult.outputError || !childResult.outputsDrained ? "child-output-drain-uncertain" : "child-failure-or-uncertain-drain";
    } else {
      artifactResult = await verifyArtifactIndex(parsed, invocation, hardDeadlineMono, deps.monoNow, timing.hardDeadlineEpochMs, deps.wallNow);
      exitStatus = "observed-unreviewed";
    }
  } catch (error) {
    failureCode = error.code || "launcher-failure";
  } finally {
    const logResults = await Promise.all([
      finishLogWriter(runState.logWriters.stdout, timing, deps, "stdout log"),
      finishLogWriter(runState.logWriters.stderr, timing, deps, "stderr log"),
    ]);
    if (logResults.some((entry) => entry.error)) {
      failureCode ||= "child-log-failure";
      exitStatus = "HOLD";
    }
    const result = {
      protocol: 1,
      type: parsed.kind,
      runId: parsed.grant.runId,
      targetId: parsed.row.targetId,
      sourceCommit: parsed.sourceCommit,
      grantSha256: parsed.grantSha256,
      launcherStatus: exitStatus,
      phaseStatus: artifactResult?.terminal?.status || artifactResult?.terminal?.evidenceClassification || "HOLD",
      metadataAdmission: false,
      rootRatified: false,
      launchStartedAt: new Date(startedWall).toISOString(),
      elapsedMs: Math.max(0, Math.floor(deps.monoNow() - startedMono)),
      hardDeadlineAt: new Date(timing.hardDeadlineEpochMs).toISOString(),
      terminalReserveMs: timing.terminalReserveMs,
      child: childResult,
      artifactIndexSha256: artifactResult?.indexSha256 || null,
      terminalSha256: artifactResult?.terminalSha256 || null,
      artifactCount: artifactResult?.artifactCount || 0,
      stdoutLog: { path: path.basename(runState.stdoutPath), bytes: logResults[0].bytes, sha256: logResults[0].sha256, truncated: logResults[0].truncated, error: logResults[0].error },
      stderrLog: { path: path.basename(runState.stderrPath), bytes: logResults[1].bytes, sha256: logResults[1].sha256, truncated: logResults[1].truncated, error: logResults[1].error },
      failureCode,
    };
    try { await writeOnceJson(runState.resultPath, processResultPublication(result), timing, deps); }
    catch (error) {
      exitStatus = "HOLD";
      failureCode ||= error.code || "process-result-write-failure";
    }
  }
  return {
    status: exitStatus,
    failureCode,
    runDirectory: runState.runDirectory,
    resultPath: runState.resultPath,
    revokedPath: runState.revokedPath,
    child: childResult,
    artifacts: artifactResult,
    source,
    invocation: { executable: invocation.executable, cwd: invocation.cwd, argv: invocation.argv },
  };
}

async function main(argv = process.argv) {
  const args = assertInvocationShape(argv);
  const result = await launchValidatedPhase(args);
  if (result.status !== "observed-unreviewed") {
    process.stderr.write(`Stage C launcher HOLD runId=${path.basename(result.revokedPath || "unknown", ".json")} code=${result.failureCode || "phase-not-accepted"}\n`);
    process.exitCode = 1;
  } else {
    process.stdout.write(`Stage C launcher observed-unreviewed runId=${path.basename(result.revokedPath, ".json")} artifactCount=${result.artifacts.artifactCount} terminalSha256=${result.artifacts.terminalSha256}\n`);
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`Stage C launcher HOLD code=${error && error.code ? error.code : "preflight-failure"}\n`);
    process.exitCode = 1;
  });
}

module.exports = Object.freeze({
  constants: Object.freeze({ NODE, NODE_SHA256, PNPM, FIXTURE_REPO, ATTESTOR_REPO, FIXTURE_COMMIT, ATTESTOR_COMMIT, TARGETS }),
  hashBytes,
  stable,
  validateGrantObject,
  readGrantFile,
  phaseTiming,
  boundedPhaseIO,
  finishLogWriter,
  processResultPublication,
  childEnvironment,
  invocationFor,
  expectedFixtureCounters,
  expectedPhaseArtifactPaths,
  verifySelectedSource,
  verifyArtifactIndex,
  prepareRun,
  launchValidatedPhase,
  superviseChild,
  assertInvocationShape,
});
