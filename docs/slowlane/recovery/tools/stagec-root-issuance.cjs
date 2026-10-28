#!/usr/bin/env node
"use strict";

// Timestamp at the first executable statement so module loading is included in
// the one issuance envelope. This tool only creates a target or issues one
// batch-one grant; it never starts the reviewed fixture or attestor.
const BOOT_MONO = Number(process.hrtime.bigint()) / 1e6;
const BOOT_WALL = Date.now();
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const net = require("node:net");
const { spawnSync } = require("node:child_process");

const NODE = "/workspace/slowlane-toolchain/node_modules/.bin/node";
const GIT = "/usr/bin/git";
const ROOT_PRIVATE = "/workspace/slowlane-private-metadata-wholefile-20261028";
const ISSUANCE_ROOT = path.join(ROOT_PRIVATE, "stagec-root-issuance");
const IDENTITY_ROOT = path.join(ISSUANCE_ROOT, "target-identities");
const OBSERVATION_ROOT = path.join(ISSUANCE_ROOT, "phase-observations");
const SOURCE_ROOT = "/workspace/slowlane-metadata-stagec-root-launcher-cloud-20261028";
const SOURCE_COMMIT = "c661bcfc9e33b8c2a77a3c42814772d6934a0783";
const LAUNCHER_PATH = path.join(SOURCE_ROOT, "docs/slowlane/recovery/tools/stagec-root-phase-launcher.cjs");
const LAUNCHER_SHA256 = "956a18ebcbcb06782605dfacefb2b556dbdac1e329c2672d2851a16b5c6be5cd";
const FIXTURE_REPO = "/workspace/slowlane-metadata-wholefile-lifecycle-cloud-20261028";
const ATTESTOR_REPO = "/workspace/slowlane-metadata-wholefile-attestor-lifecycle-cloud-20261028";
const FIXTURE_COMMIT = "93cf8efb3c1892a53b012af33fe82cd9511b8ce2";
const ATTESTOR_COMMIT = "de36219757537fedc7895122bea8d4dd3f540aae";
const FIXTURE_TEMPLATE = path.join(FIXTURE_REPO, "apps/web/scripts/recovery/.work/canonical-wholefile-grants/candidate00-construction-root2-20261028.json");
const ATTESTOR_TEMPLATE = path.join(ATTESTOR_REPO, "apps/web/scripts/recovery/.work/canonical-wholefile-root-attestor-grants/candidate00-fresh-root2-20261028.json");
const FIXTURE_TEMPLATE_SHA256 = "f6aa4032f0e3518d2da7bf19b02d7b8800f7ea6a3b6a6eec2373f5e5cddee558";
const ATTESTOR_TEMPLATE_SHA256 = "996dfa71515c8ae6364743be483e2de086d23d6fb9e95dda2095f372c04b59fc";
const FIXTURE_INPUTS = path.join(ROOT_PRIVATE, "wholefile-93-source-inputs.json");
const FIXTURE_INPUTS_SHA256 = "007ce10e9f215777a2b953da63d7ccfa68c3cb2d734d94446ed83e46e081ca47";
const ATTESTOR_INPUTS = path.join(ROOT_PRIVATE, "root-attestor-de362-source-inputs.json");
const ATTESTOR_INPUTS_SHA256 = "79cb36fca8148aa4eb1de6c399efb11f22062dae45dffe3be15efbf3f35ed5bc";
const HOST_RECEIPT = path.join(ROOT_PRIVATE, "host-correspondence-observation.json");
const HOST_RECEIPT_SHA256 = "6f9071decfda5cf91f34fa5413d153e71d14274b09c58757be6dfb2bc11301d6";
const HOST_SOURCE_SCRIPT_SHA256 = "687971d2758701c8f0a9c2f0eca3dc128e09f31f9d1994a49f543b8de8e01022";
const STAGE_B_RECEIPT = path.join(ROOT_PRIVATE, "stage-b-bootstrap-closure-summary-20261026.json");
const STAGE_B_RECEIPT_SHA256 = "061e3d54ebf46b423373cc1eef72e0d3447c5e49147bdb9d6329924052a0502a";
const HOST_SEMANTICS = "metadata-wholefile-host-evidence-v1";
const FIXTURE_EXTENSION = Object.freeze({
  extensionName: "pgcrypto", version: "1.4", schema: "public",
  extensionControlFileSha256: "5cf6178775bb21bad56de69d123c3d20414e508dc58317bde54178d8b656c902",
  installationScriptSha256: "60c2d513fcc633bf83c6f49707450b1200075c6ceaef9bf7fcba5d5577853797",
  binaryPackageSha256: "83752dd3762dc631703b33e14d4c09bead389992de0708cb59d76a6f5338e696",
  privilegeReviewId: "slowlane-host-pgcrypto-20261028-independent-metadata-runtime-prefix-review",
  privilegeProfile: Object.freeze({ roleIsSuperuser: true, databaseCreate: true, extensionRequiresSuperuser: true, extensionTrusted: true, extensionRequires: [] }),
});
const WORK_MS = 60_000;
const CLEANUP_MS = 20_000;
const PRIVATE_DIR_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const TARGETS = Object.freeze([
  ...Array.from({ length: 12 }, (_, offset) => {
    const candidateOrdinal = offset + 1;
    const suffix = String(candidateOrdinal).padStart(2, "0");
    return Object.freeze({ targetId: `candidate-${suffix}`, kind: "candidate", databaseName: `slowlane_metadata_wholefile_20261026_${suffix}`, candidateOrdinal, predecessorThroughOrdinal: candidateOrdinal - 1, constructionFileCount: candidateOrdinal });
  }),
  Object.freeze({ targetId: "control-post-file-error-0002", kind: "control", controlKind: "post-file-error-0002", databaseName: "slowlane_metadata_wholefile_error_20261026_02", candidateOrdinal: 2, predecessorThroughOrdinal: 1, constructionFileCount: 2 }),
  Object.freeze({ targetId: "control-pgcrypto-present-before-0009", kind: "control", controlKind: "pgcrypto-present-before-0009", databaseName: "slowlane_metadata_wholefile_extension_20261026_09", candidateOrdinal: 9, predecessorThroughOrdinal: 8, constructionFileCount: 9 }),
]);
const HASH_FIELDS = Object.freeze(["catalogSha256", "supplementalSha256", "relationshipsSha256", "originalLedgerSha256", "installationLedgerSha256", "tablesSha256", "rowCountsSha256", "sequencesSha256"]);
const OBS_KEYS = Object.freeze(["protocol", "issuedBy", "runId", "type", "phase", "targetId", "databaseOid", "grantPath", "grantSha256", "returnedStatus", "child", "launcherResult", "revocation", "artifacts", "logs", "observedAt"]);
const CHILD_KEYS = Object.freeze(["exitObserved", "exitCode", "signal", "spawnError", "forcedTermination", "groupDrained", "outputsDrained", "outputError", "stdoutError", "stderrError"]);
const LAUNCHER_RESULT_KEYS = Object.freeze(["path", "sha256", "launcherStatus", "phaseStatus", "observedUnreviewedOnly", "unreviewedObservationAvailable", "failureCode", "artifactIndexSha256", "terminalSha256", "artifactCount"]);
const PATH_HASH_KEYS = Object.freeze(["path", "sha256"]);
const ARTIFACT_KEYS = Object.freeze(["root", "indexPath", "indexSha256", "terminalPath", "terminalSha256"]);
const LOGS_KEYS = Object.freeze(["stdout", "stderr"]);
const LOG_KEYS = Object.freeze(["path", "sha256", "bytes", "error"]);

const launcher = require(LAUNCHER_PATH);

function fail(code, message) { const error = new Error(message || code); error.code = code; throw error; }
function sha256(bytes) { return crypto.createHash("sha256").update(bytes).digest("hex"); }
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
function hashObject(value) { return sha256(Buffer.from(stable(value), "utf8")); }
function exactKeys(value, keys, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) || stable(Object.keys(value).sort()) !== stable([...keys].sort())) fail("schema", `${label} has unknown or missing fields`);
}
function exactHash(value, label) { if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) fail("digest", `${label} is not a lowercase SHA-256 digest`); }
function canonicalIso(value, label) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value)) || new Date(Date.parse(value)).toISOString() !== value) fail("timestamp", `${label} is not canonical UTC ISO`);
  return Date.parse(value);
}
function contextFrom(startMono = BOOT_MONO, startWall = BOOT_WALL) {
  return { startMono, startWall, workDeadlineMono: startMono + WORK_MS, cleanupDeadlineMono: startMono + WORK_MS + CLEANUP_MS, workDeadlineWall: startWall + WORK_MS, cleanupDeadlineWall: startWall + WORK_MS + CLEANUP_MS };
}
function remaining(ctx, cleanup = false) {
  const mono = Number(process.hrtime.bigint()) / 1e6;
  const wall = Date.now();
  return Math.floor(Math.min((cleanup ? ctx.cleanupDeadlineMono : ctx.workDeadlineMono) - mono, (cleanup ? ctx.cleanupDeadlineWall : ctx.workDeadlineWall) - wall));
}
function assertRemaining(ctx, cleanup = false, label = "operation") { if (remaining(ctx, cleanup) <= 0) fail("deadline", `${label} exceeded the shared ${cleanup ? "cleanup" : "work"} deadline`); }

async function bounded(dispatch, ctx, label, { cleanup = false, onLate = null } = {}) {
  if (typeof dispatch !== "function") fail("operation", `${label} must be lazy`);
  let ms = remaining(ctx, cleanup);
  if (ms <= 0) fail("deadline", `${label} expired before dispatch`);
  let timer;
  let timedOut = false;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { timedOut = true; reject(Object.assign(new Error(`${label} exceeded the shared deadline`), { code: "deadline" })); }, ms);
  });
  if (remaining(ctx, cleanup) <= 0) { clearTimeout(timer); fail("deadline", `${label} expired before dispatch`); }
  let original;
  try { original = Promise.resolve(dispatch()); }
  catch (error) { clearTimeout(timer); throw error; }
  const observed = original.then((value) => {
    if (timedOut || remaining(ctx, cleanup) <= 0) {
      timedOut = true;
      if (typeof onLate === "function") { try { Promise.resolve(onLate(value)).catch(() => {}); } catch { /* retain uncertain cleanup */ } }
      throw Object.assign(new Error(`${label} acknowledgement arrived after the shared deadline`), { code: "deadline" });
    }
    return value;
  });
  observed.catch(() => {});
  return Promise.race([observed, timeout]).finally(() => clearTimeout(timer));
}

function assertFixedPath(filePath, root, label) {
  if (typeof filePath !== "string" || !path.isAbsolute(filePath)) fail("path", `${label} must be absolute`);
  const absolute = path.resolve(filePath);
  const base = path.resolve(root);
  if (absolute !== base && !absolute.startsWith(`${base}${path.sep}`)) fail("path", `${label} escapes its fixed root`);
  let cursor = base;
  const baseStat = fs.lstatSync(cursor);
  if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) fail("path", `${label} root is not a physical directory`);
  for (const part of path.relative(base, absolute).split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    const stat = fs.lstatSync(cursor);
    if (stat.isSymbolicLink()) fail("path", `${label} contains a symlink`);
  }
  if (fs.realpathSync(absolute) !== absolute) fail("path", `${label} is not physically rooted at its lexical path`);
  return absolute;
}

function assertPrivateDirectory(dir, mustExist = true) {
  if (!mustExist && !fs.existsSync(dir)) return;
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o777) !== PRIVATE_DIR_MODE || stat.uid !== process.getuid() || fs.realpathSync(dir) !== dir) fail("private-dir", `${dir} must be owned, physical, and mode 0700`);
}

function ensurePrivateDirectory(dir, parent) {
  assertPrivateDirectory(parent);
  if (path.dirname(dir) !== parent) fail("private-dir", "private output directory must be a direct child");
  try { fs.mkdirSync(dir, { mode: PRIVATE_DIR_MODE }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  assertPrivateDirectory(dir);
}

function readPrivate(filePath, root, expectedSha, label, maxBytes = 16 * 1024 * 1024) {
  const absolute = assertFixedPath(filePath, root, label);
  const parent = path.dirname(absolute);
  assertPrivateDirectory(parent);
  const stat = fs.lstatSync(absolute);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== PRIVATE_FILE_MODE || stat.size <= 0 || stat.size > maxBytes) fail("private-file", `${label} must be a bounded owned nonsymlink mode-0600 file`);
  const bytes = fs.readFileSync(absolute);
  if (expectedSha && sha256(bytes) !== expectedSha) fail("digest", `${label} raw bytes differ from the independently pinned SHA-256`);
  return { path: absolute, bytes, sha256: sha256(bytes), value: JSON.parse(bytes.toString("utf8")) };
}

function verifyPrivateRoot() {
  assertPrivateDirectory(ROOT_PRIVATE);
  assertPrivateDirectory(SOURCE_ROOT);
  if (typeof process.env.HOME !== "string" || !path.isAbsolute(process.env.HOME)) fail("environment", "source verification requires the actual absolute HOME value");
  const gitEnv = { PATH: "/usr/bin:/bin", HOME: process.env.HOME, LANG: "C", LC_ALL: "C" };
  const head = spawnSync(GIT, ["-C", SOURCE_ROOT, "rev-parse", "HEAD"], { encoding: "utf8", timeout: 1_000, maxBuffer: 1024, env: gitEnv });
  const status = spawnSync(GIT, ["-C", SOURCE_ROOT, "status", "--porcelain", "--untracked-files=all"], { encoding: "utf8", timeout: 1_000, maxBuffer: 1024, env: gitEnv });
  if (head.error || head.status !== 0 || head.stdout.trim() !== SOURCE_COMMIT || status.error || status.status !== 0 || status.stdout !== "") fail("source-pin", "frozen launcher source worktree is not the exact clean reviewed commit");
  const bytes = fs.readFileSync(LAUNCHER_PATH);
  if (sha256(bytes) !== LAUNCHER_SHA256) fail("source-pin", "frozen launcher bytes differ from the reviewed source hash");
}

function verifyExternalReceipts() {
  verifyPrivateRoot();
  const fixtureInputs = readPrivate(FIXTURE_INPUTS, ROOT_PRIVATE, FIXTURE_INPUTS_SHA256, "fixture source input receipt");
  const attestorInputs = readPrivate(ATTESTOR_INPUTS, ROOT_PRIVATE, ATTESTOR_INPUTS_SHA256, "attestor source input receipt");
  if (fixtureInputs.value.source?.commit !== FIXTURE_COMMIT || attestorInputs.value.source?.commit !== ATTESTOR_COMMIT || stable(attestorInputs.value.source?.source897Files) !== stable(fixtureInputs.value.source?.sourceFiles)) fail("source-input", "raw source input receipts do not bind both reviewed sources and their exact inherited fixture bytes");
  const host = readPrivate(HOST_RECEIPT, ROOT_PRIVATE, HOST_RECEIPT_SHA256, "selected host evidence receipt");
  const runtimeMatches = host.value.effectiveFileRuntimeByteMatches;
  const packageMatches = host.value.packageMemberMatches;
  if (host.value.status !== "observed-unreviewed-host-correspondence" || host.value.sourceScriptSha256 !== HOST_SOURCE_SCRIPT_SHA256 || !Array.isArray(runtimeMatches) || runtimeMatches.length < 4 || runtimeMatches.some((entry) => entry.regular !== true || entry.sha256 !== entry.runtimeSha256) || !Array.isArray(packageMatches) || packageMatches.length !== 4 || packageMatches.some((entry) => entry.actualMd5 !== entry.supplyingPackageRecordedMd5)) fail("host-receipt", "selected host evidence bytes or semantic source binding differ");
  const stageB = readPrivate(STAGE_B_RECEIPT, ROOT_PRIVATE, STAGE_B_RECEIPT_SHA256, "selected Stage B closure receipt");
  if (stageB.value.sourceCommit !== "b5f9f749946ee36fdded93277ff04505d4faa5cc" || stageB.value.planSha256 !== "a472350129d256f6e5aaa7512bfd98e32da018ba41e77fcbc028c8e1226e3110" || stageB.value.positivePreservation?.receiptVerdict !== "PASS" || stageB.value.positivePreservation?.nativePassed !== 2 || stageB.value.positivePreservation?.actualPositiveTrialPassed !== 1 || stageB.value.runtimeAdmission !== false || stageB.value.installerAcceptance !== false || stageB.value.adoption !== false) fail("stage-b-receipt", "selected Stage B receipt is not the exact observed positive preservation profile");
  return { fixtureInputs, attestorInputs, host, stageB };
}

function readPinnedTemplate(type) {
  const fixture = type === "fixture";
  const templatePath = fixture ? FIXTURE_TEMPLATE : ATTESTOR_TEMPLATE;
  const repo = fixture ? FIXTURE_REPO : ATTESTOR_REPO;
  const expectedSha = fixture ? FIXTURE_TEMPLATE_SHA256 : ATTESTOR_TEMPLATE_SHA256;
  const grantRoot = path.dirname(templatePath);
  const template = readPrivate(templatePath, repo, expectedSha, `${type} batch-one template`);
  assertPrivateDirectory(grantRoot);
  if (fixture) {
    if (template.value.target?.targetId !== "candidate-00" || template.value.purpose !== "slowlane-metadata-wholefile-prefix-construction" || template.value.phase !== "prefix-construction" || template.value.sourceCommit !== FIXTURE_COMMIT || template.value.stageBRootReceiptSha256 !== STAGE_B_RECEIPT_SHA256 || stable(template.value.extensionProvenance) !== stable(FIXTURE_EXTENSION)) fail("template", "fixture template identity/host/extension provenance differs from the reviewed original");
  } else {
    const v = template.value;
    if (v.target?.targetId !== "candidate-00" || v.purpose !== "slowlane-metadata-wholefile-root-readonly-attestation" || v.checkpoint !== "fresh-empty" || v.sourceCommit !== ATTESTOR_COMMIT || v.source897Commit !== FIXTURE_COMMIT || v.receipts?.host?.path !== HOST_RECEIPT || v.receipts?.host?.sha256 !== HOST_RECEIPT_SHA256 || v.receipts?.host?.semanticsVersion !== HOST_SEMANTICS || v.receipts?.stageB?.path !== STAGE_B_RECEIPT || v.receipts?.stageB?.sha256 !== STAGE_B_RECEIPT_SHA256) fail("template", "attestor template receipt/source binding differs from the reviewed original");
  }
  if (stable(template.value) + "\n" !== template.bytes.toString("utf8")) fail("template", "pinned template is not exact stable JSON with its final newline");
  return { template: structuredClone(template.value), repo, path: templatePath, sha256: template.sha256 };
}

function targetFor(targetId) {
  const row = TARGETS.find((entry) => entry.targetId === targetId);
  if (!row || targetId === "candidate-00") fail("target", "Root must select exactly one target in the closed remaining map; candidate-00 is excluded");
  return row;
}

function identityPathFor(row) { return path.join(IDENTITY_ROOT, `${row.targetId}-identity.json`); }
function observationPathFor(targetId, phase) { return path.join(OBSERVATION_ROOT, `${targetId}-${phase}.json`); }
function grantPathFor(kind, runId) {
  const repo = kind === "fixture" ? FIXTURE_REPO : ATTESTOR_REPO;
  const grantDir = kind === "fixture"
    ? path.join(repo, "apps/web/scripts/recovery/.work/canonical-wholefile-grants")
    : path.join(repo, "apps/web/scripts/recovery/.work/canonical-wholefile-root-attestor-grants");
  return { dir: grantDir, path: path.join(grantDir, `${runId}.json`) };
}

function newRunId(targetId, phase, wall = Date.now()) {
  const suffix = crypto.randomBytes(6).toString("hex");
  return `${targetId}-${phase}-root-${wall}-${suffix}`;
}

function makeGrantTimes(kind, now) {
  const overallMs = kind === "fixture" ? 600_000 : 90_000;
  const cleanupMs = 20_000;
  return { issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + overallMs).toISOString(), cleanupExpiresAt: new Date(now + overallMs + cleanupMs).toISOString(), overallMs, cleanupMs };
}

function sourceEnvironment() {
  if (typeof process.env.HOME !== "string" || !path.isAbsolute(process.env.HOME)) fail("environment", "source inspection requires the actual absolute HOME value");
  return { PATH: "/usr/bin:/bin", HOME: process.env.HOME, LANG: "C", LC_ALL: "C" };
}

function verifySelectedSource(parsed, ctx) {
  assertRemaining(ctx, false, "source verification");
  const clock = () => {
    assertRemaining(ctx, false, "source verification");
    return Number(process.hrtime.bigint()) / 1e6;
  };
  const deps = { sourceEnv: sourceEnvironment(), wallNow: () => Date.now(), monoNow: () => Number(process.hrtime.bigint()) / 1e6, phaseStartedMono: ctx.startMono, phaseHardDeadlineEpochMs: ctx.workDeadlineWall };
  const result = launcher.verifySelectedSource(parsed, deps, ctx.workDeadlineMono, clock);
  assertRemaining(ctx, false, "source verification acknowledgement");
  return result;
}

function exactIdentityKeys(identity) {
  const keys = ["database_oid", "database_name", "session_user", "role", "database_owner", "server_address", "server_port", "server_version_num", "postmaster_start"];
  exactKeys(identity, keys, "raw target identity");
  if (!/^[1-9][0-9]*$/.test(identity.database_oid) || !Number.isSafeInteger(Number(identity.database_oid))) fail("identity", "database OID must be a positive canonical decimal string");
  if (typeof identity.database_name !== "string" || identity.session_user !== "slowlane_test" || identity.role !== "slowlane_test" || identity.database_owner !== "slowlane_test") fail("identity", "database name, owner, role, and session user differ from the fixed local profile");
  if (!validRawInet(identity.server_address) || identity.server_port !== 5432 || identity.server_version_num !== "180006") fail("identity", "raw server endpoint/version differs from the observed PostgreSQL 18 profile");
  if (typeof identity.postmaster_start !== "string" || !Number.isFinite(Date.parse(identity.postmaster_start))) fail("identity", "raw postmaster start value is malformed");
}

function validRawInet(value) {
  if (typeof value !== "string") return false;
  const [addr, prefix, ...extra] = value.split("/");
  if (extra.length || net.isIP(addr) === 0) return false;
  if (prefix === undefined) return true;
  return /^(0|[1-9][0-9]*)$/.test(prefix) && Number(prefix) <= (net.isIP(addr) === 4 ? 32 : 128);
}

function grantTarget(row, identity, identitySha, checkpoint = null) {
  return {
    targetId: row.targetId,
    databaseName: identity.database_name,
    databaseOid: identity.database_oid,
    host: "127.0.0.1",
    port: 55432,
    role: identity.role,
    databaseOwner: identity.database_owner,
    serverAddress: identity.server_address,
    serverPort: identity.server_port,
    serverVersionNum: identity.server_version_num,
    postmasterStart: identity.postmaster_start,
    identityAttestationSha256: identitySha,
    predecessorThroughOrdinal: row.predecessorThroughOrdinal,
    ...(checkpoint === null ? {} : { checkpointThroughOrdinal: checkpoint }),
    pgcryptoInstalledVersion: null,
    pgcryptoSchema: null,
    plpgsqlVersion: "1.0",
  };
}

function assertSameRawIdentity(receipt, grantTarget, row) {
  exactIdentityKeys(receipt.identity);
  if (receipt.targetId !== row.targetId || receipt.identity.database_name !== row.databaseName || receipt.identity.database_oid !== grantTarget.databaseOid || receipt.identity.database_owner !== grantTarget.databaseOwner || receipt.identity.role !== grantTarget.role || receipt.identity.session_user !== grantTarget.role || receipt.identity.server_address !== grantTarget.serverAddress || receipt.identity.server_port !== grantTarget.serverPort || receipt.identity.server_version_num !== grantTarget.serverVersionNum || receipt.identity.postmaster_start !== grantTarget.postmasterStart) fail("identity-link", "new independent live identity differs from Root's physical target identity observation");
}

function parseHistoricalGrant(kind, grantPath, expectedSha, now = Date.now()) {
  const repo = kind === "fixture" ? FIXTURE_REPO : ATTESTOR_REPO;
  const routed = grantPathFor(kind, path.basename(grantPath, ".json"));
  if (routed.path !== grantPath) fail("grant-path", "prior grant path is outside its fixed source-owned grant directory");
  const file = readPrivate(grantPath, repo, expectedSha, "prior phase grant", 2 * 1024 * 1024);
  const grant = file.value;
  if (`${stable(grant)}\n` !== file.bytes.toString("utf8")) fail("grant-json", "prior grant is not exact stable JSON bytes");
  const issued = canonicalIso(grant.issuedAt, "prior grant issuedAt");
  const expires = canonicalIso(grant.expiresAt, "prior grant expiresAt");
  const cleanup = canonicalIso(grant.cleanupExpiresAt, "prior grant cleanupExpiresAt");
  if (!(issued < expires && expires < cleanup && now < cleanup)) fail("grant-expired", "prior phase proof falls outside its original work/cleanup envelope");
  const validationTime = Math.min(expires - 1, Math.max(issued, now));
  const parsed = launcher.validateGrantObject(kind, grant, validationTime, { attestorRepo: repo });
  parsed.repo = repo;
  parsed.grantPath = grantPath;
  parsed.grantSha256 = file.sha256;
  parsed.sourceCommit = kind === "fixture" ? FIXTURE_COMMIT : ATTESTOR_COMMIT;
  return { file, parsed };
}

function exactObservation(value) {
  exactKeys(value, OBS_KEYS, "Root outer phase observation");
  if (value.protocol !== 1 || value.issuedBy !== "root" || value.returnedStatus !== "observed-unreviewed") fail("outer-observation", "Root observation has no actual successful unreviewed process outcome");
  if (!new Set(["fixture", "attestor"]).has(value.type) || typeof value.runId !== "string" || value.targetId === "candidate-00") fail("outer-observation", "Root observation phase/target shape is outside the closed batch-one profile");
  exactHash(value.grantSha256, "outer observation grant hash");
  if (!/^[1-9][0-9]*$/.test(value.databaseOid) || !Number.isSafeInteger(Number(value.databaseOid))) fail("outer-observation", "outer observation database OID is invalid");
  exactKeys(value.child, CHILD_KEYS, "outer child outcome");
  if (value.child.exitObserved !== true || value.child.exitCode !== 0 || value.child.signal !== null || value.child.spawnError !== null || value.child.forcedTermination !== false || value.child.groupDrained !== true || value.child.outputsDrained !== true || value.child.outputError !== null || value.child.stdoutError !== null || value.child.stderrError !== null) fail("outer-observation", "outer child exit, group, or stream outcome is not fully acknowledged with exit code 0");
  exactKeys(value.launcherResult, LAUNCHER_RESULT_KEYS, "launcher process result reference");
  exactKeys(value.revocation, PATH_HASH_KEYS, "launcher runId revocation reference");
  exactKeys(value.artifacts, ARTIFACT_KEYS, "launcher artifact reference");
  exactKeys(value.logs, LOGS_KEYS, "launcher child logs");
  for (const which of ["stdout", "stderr"]) {
    exactKeys(value.logs[which], LOG_KEYS, `${which} log reference`);
    exactHash(value.logs[which].sha256, `${which} log hash`);
    if (!Number.isSafeInteger(value.logs[which].bytes) || value.logs[which].bytes < 0 || value.logs[which].error !== null) fail("outer-observation", `${which} log lacks a settled successful close/readback`);
  }
  for (const [label, entry] of [["launcher result", value.launcherResult], ["revocation", value.revocation], ["artifact index", { path: value.artifacts.indexPath, sha256: value.artifacts.indexSha256 }], ["terminal", { path: value.artifacts.terminalPath, sha256: value.artifacts.terminalSha256 }]]) {
    if (typeof entry.path !== "string" || !path.isAbsolute(entry.path)) fail("outer-observation", `${label} path must be absolute`);
    exactHash(entry.sha256, `${label} SHA-256`);
  }
  if (!path.isAbsolute(value.artifacts.root)) fail("outer-observation", "artifact root path must be absolute");
  exactHash(value.launcherResult.artifactIndexSha256, "process-result artifact index hash");
  exactHash(value.launcherResult.terminalSha256, "process-result terminal hash");
  if (value.launcherResult.launcherStatus !== "HOLD" || value.launcherResult.phaseStatus !== "HOLD" || value.launcherResult.observedUnreviewedOnly !== false || value.launcherResult.unreviewedObservationAvailable !== true || value.launcherResult.failureCode !== null || value.launcherResult.artifactIndexSha256 !== value.artifacts.indexSha256 || value.launcherResult.terminalSha256 !== value.artifacts.terminalSha256) fail("outer-observation", "launcher result does not match the conservative persisted process result and outer success record");
  if (!Number.isSafeInteger(value.launcherResult.artifactCount) || value.launcherResult.artifactCount < 2) fail("outer-observation", "launcher result artifact count is invalid");
  canonicalIso(value.observedAt, "outer observation timestamp");
}

function outerObservationPath(targetId, phase) { return observationPathFor(targetId, phase); }

async function loadAndVerifyOuterObservation({ target, phase, type, ctx, identityRecord }) {
  const obsPath = outerObservationPath(target.targetId, phase);
  const obs = readPrivate(obsPath, OBSERVATION_ROOT, null, "Root outer phase observation", 256 * 1024).value;
  exactObservation(obs);
  if (obs.targetId !== target.targetId || obs.phase !== phase || obs.type !== type || obs.databaseOid !== identityRecord.identity.database_oid) fail("outer-observation", "outer observation does not bind this exact selected target, phase, and newly created OID");
  const grantExpected = grantPathFor(type, obs.runId);
  if (obs.grantPath !== grantExpected.path) fail("outer-observation", "outer observation grant path is not the exact source-owned grant path");
  const { parsed } = parseHistoricalGrant(type, obs.grantPath, obs.grantSha256, Date.now());
  if (parsed.grant.runId !== obs.runId || parsed.row.targetId !== target.targetId || parsed.oid !== obs.databaseOid) fail("outer-observation", "prior grant does not bind the selected target mapping/OID/runId");
  if ((type === "fixture" && parsed.grant.phase !== phase) || (type === "attestor" && parsed.grant.checkpoint !== phase)) fail("outer-observation", "prior grant purpose does not match the exact selected outer observation phase");
  if (parsed.grant.target.identityAttestationSha256 !== identityRecord.sha256 || parsed.grant.target.databaseOid !== identityRecord.identity.database_oid) fail("outer-observation", "prior grant does not bind the exact Root target identity bytes/OID");
  const actualStateRoot = "/workspace/slowlane-private-metadata-wholefile-20261028/stagec-root-phase-launcher";
  const actualRun = path.join(actualStateRoot, "runs", obs.runId);
  const actualRevoked = path.join(actualStateRoot, "revoked-runids", `${obs.runId}.json`);
  const invocation = launcher.invocationFor(parsed);
  const expectedArtifactRoot = invocation.artifactRoot;
  if (obs.artifacts.root !== expectedArtifactRoot || obs.artifacts.indexPath !== path.join(expectedArtifactRoot, "index.json") || obs.artifacts.terminalPath !== path.join(expectedArtifactRoot, "terminal.json")) fail("outer-observation", "artifact paths differ from the fixed per-run source-owned output root");
  if (obs.launcherResult.path !== path.join(actualRun, "process-result.json") || obs.revocation.path !== actualRevoked) fail("outer-observation", "launcher process result or revocation path differs from its fixed run root");
  const resultFile = readPrivate(obs.launcherResult.path, actualRun, obs.launcherResult.sha256, "launcher process-result bytes", 512 * 1024);
  const processResult = resultFile.value;
  if (processResult.protocol !== 1 || processResult.type !== type || processResult.runId !== obs.runId || processResult.targetId !== target.targetId || processResult.grantSha256 !== obs.grantSha256 || processResult.launcherStatus !== "HOLD" || processResult.phaseStatus !== "HOLD" || processResult.observedUnreviewedOnly !== false || processResult.unreviewedObservationAvailable !== true || processResult.failureCode !== null || processResult.child?.exitObserved !== true || processResult.child?.exitCode !== 0 || processResult.child?.signal !== null || processResult.child?.spawnError || processResult.child?.forcedTermination !== false || processResult.child?.groupDrained !== true || processResult.child?.outputsDrained !== true || processResult.child?.outputError !== null) fail("launcher-result", "persisted process result does not carry the actual settled observed-unreviewed child outcome");
  if (processResult.child.exitObserved !== obs.child.exitObserved || processResult.child.exitCode !== obs.child.exitCode || processResult.child.signal !== obs.child.signal || processResult.child.spawnError !== obs.child.spawnError || processResult.child.forcedTermination !== obs.child.forcedTermination || processResult.child.groupDrained !== obs.child.groupDrained || processResult.child.outputsDrained !== obs.child.outputsDrained || processResult.child.outputError !== obs.child.outputError || processResult.child.stdout?.error !== obs.child.stdoutError || processResult.child.stderr?.error !== obs.child.stderrError || processResult.artifactCount !== obs.launcherResult.artifactCount) fail("outer-observation", "outer OS process status differs from the launcher's persisted child/phase counters");
  if (processResult.child.stdout?.error !== null || processResult.child.stderr?.error !== null || processResult.child.stdout?.bytes !== obs.logs.stdout.bytes || processResult.child.stderr?.bytes !== obs.logs.stderr.bytes) fail("launcher-result", "persisted child log stream outcomes differ from Root's independent outer observation");
  for (const which of ["stdout", "stderr"]) {
    const ref = obs.logs[which];
    const expectedPath = path.join(actualRun, `child.${which}.log`);
    if (ref.path !== expectedPath || processResult[`${which}Log`]?.path !== path.basename(expectedPath) || processResult[`${which}Log`]?.sha256 !== ref.sha256 || processResult[`${which}Log`]?.error !== null || processResult[`${which}Log`]?.bytes !== ref.bytes) fail("launcher-result", `${which} log receipt does not match the settled launcher process result`);
    readPrivate(ref.path, actualRun, ref.sha256, `${which} log bytes`, 4 * 1024 * 1024);
  }
  const revokedFile = readPrivate(obs.revocation.path, path.dirname(actualRevoked), obs.revocation.sha256, "launcher runId revocation bytes", 128 * 1024);
  if (revokedFile.value.runId !== obs.runId || revokedFile.value.grantSha256 !== obs.grantSha256 || revokedFile.value.type !== type || revokedFile.value.targetId !== target.targetId || revokedFile.value.disposition !== "consumed-before-single-child-launch") fail("revocation", "launcher revocation record does not bind the exact successfully consumed grant");
  if (processResult.artifactIndexSha256 !== obs.artifacts.indexSha256 || processResult.terminalSha256 !== obs.artifacts.terminalSha256 || processResult.artifactCount !== obs.launcherResult.artifactCount) fail("launcher-result", "persisted process result artifact hashes/count differ from outer receipt");
  const verifyDeadline = Math.min(ctx.workDeadlineMono, Number(process.hrtime.bigint()) / 1e6 + Math.max(1, remaining(ctx, false)));
  const verified = await bounded(() => launcher.verifyArtifactIndex(parsed, invocation, verifyDeadline, () => Number(process.hrtime.bigint()) / 1e6, ctx.workDeadlineWall, () => Date.now()), ctx, "prior phase artifact verification");
  if (verified.indexSha256 !== obs.artifacts.indexSha256 || verified.terminalSha256 !== obs.artifacts.terminalSha256 || verified.artifactCount !== obs.launcherResult.artifactCount) fail("artifact-proof", "outer artifact index/terminal receipt differs from independently rehashed on-disk artifacts");
  assertPrivateArtifactTree(verified.root, verified.verifiedPaths);
  if (verified.terminal.status !== "observed-unreviewed" && verified.terminal.evidenceClassification !== "observed-unreviewed") fail("artifact-proof", "prior terminal does not report an observed-unreviewed phase");
  const observedAt = canonicalIso(obs.observedAt, "outer observation timestamp");
  if (observedAt < Date.parse(parsed.grant.issuedAt) || observedAt > Date.parse(parsed.grant.cleanupExpiresAt)) fail("outer-observation", "outer process outcome was recorded outside the original grant work/cleanup envelope");
  return { observation: obs, parsed, invocation, verified, processResult };
}

function assertPrivateArtifactTree(root, relativeFiles) {
  assertPrivateDirectory(root);
  for (const relative of [...relativeFiles, "index.json"]) {
    const filePath = assertFixedPath(path.join(root, relative), root, "phase artifact");
    let cursor = root;
    for (const component of path.relative(root, path.dirname(filePath)).split(path.sep).filter(Boolean)) {
      cursor = path.join(cursor, component);
      const directory = fs.lstatSync(cursor);
      if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== process.getuid() || (directory.mode & 0o777) !== PRIVATE_DIR_MODE) fail("artifact-permissions", "phase artifact parent must remain owned, physical, and mode 0700");
    }
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== PRIVATE_FILE_MODE) fail("artifact-permissions", "phase artifact must remain an owned nonsymlink mode-0600 file");
  }
}

function readVerifiedIdentity(target) {
  const filePath = identityPathFor(target);
  const file = readPrivate(filePath, IDENTITY_ROOT, null, "Root-created target identity receipt", 128 * 1024);
  const record = file.value;
  exactKeys(record, ["protocol", "status", "targetId", "identity", "relations", "otherSessions", "extensions", "privilege", "acknowledgements", "observedAt", "noCanonicalOrExtensionExecuted"], "target identity receipt");
  if (record.protocol !== 1 || record.status !== "observed-unreviewed-fresh-empty-target" || record.targetId !== target.targetId || record.noCanonicalOrExtensionExecuted !== true || !Array.isArray(record.relations) || record.relations.length !== 0 || !Array.isArray(record.otherSessions) || record.otherSessions.length !== 0) fail("target-identity", "Root identity receipt does not attest one new empty target without executing canonical/extension SQL");
  exactKeys(record.acknowledgements, ["createDatabase", "controlSessionShutdown", "targetReadOnlyRollback", "targetSessionShutdown"], "target creation lifecycle acknowledgements");
  if (stable(record.acknowledgements) !== stable({ createDatabase: true, controlSessionShutdown: true, targetReadOnlyRollback: true, targetSessionShutdown: true })) fail("target-identity", "Root target receipt does not prove each creation/read-only lifecycle acknowledgement");
  exactIdentityKeys(record.identity);
  if (record.identity.database_name !== target.databaseName) fail("target-identity", "Root identity receipt database name differs from the fixed mapping");
  if (!Array.isArray(record.extensions) || stable(record.extensions) !== stable([{ name: "plpgsql", schema: "pg_catalog", version: "1.0" }])) fail("target-identity", "fresh target must contain only the exact PostgreSQL plpgsql extension");
  exactKeys(record.privilege, ["role_is_superuser", "database_create", "extension_requires_superuser", "extension_trusted", "extension_requires"], "actual host privilege profile");
  const expectedPrivilege = { role_is_superuser: true, database_create: true, extension_requires_superuser: true, extension_trusted: true, extension_requires: "[]" };
  if (stable(record.privilege) !== stable(expectedPrivilege)) fail("target-identity", "fresh live extension privilege facts differ from the reviewed host profile");
  canonicalIso(record.observedAt, "target identity receipt timestamp");
  return { path: file.path, sha256: file.sha256, identity: record.identity, value: record };
}

function hashesFromAttestation(verified) {
  const file = readPrivate(path.join(verified.root, "hashes.json"), verified.root, null, "attestor eight-hash capture", 128 * 1024);
  exactKeys(file.value, HASH_FIELDS, "attestor eight-hash capture");
  for (const key of HASH_FIELDS) exactHash(file.value[key], `attestor ${key}`);
  if (stable(file.value) !== stable(verified.terminal.hashes)) fail("attestor-hashes", "terminal hash fields differ from the indexed raw hashes.json capture");
  const identityFile = readPrivate(path.join(verified.root, "identity.json"), verified.root, null, "attestor identity capture", 1024 * 1024);
  const identity = identityFile.value;
  if (!identity || !identity.identity || !Array.isArray(identity.otherSessions) || identity.otherSessions.length !== 0 || !Array.isArray(identity.otherSessionsAfterCapture) || identity.otherSessionsAfterCapture.length !== 0) fail("attestor-identity", "independent capture did not verify identity and absence of other sessions before and after");
  return { hashes: file.value, identity };
}

function verifyAttestorProfile(proof, identityRecord, checkpoint, target) {
  const { terminal } = proof.verified;
  const { hashes, identity } = hashesFromAttestation(proof.verified);
  assertSameRawIdentity({ identity: identity.identity, targetId: target.targetId }, proof.parsed.grant.target, target);
  if (identity.identity.database_oid !== identityRecord.identity.database_oid || identity.identity.database_name !== target.databaseName || terminal.target.databaseOid !== identityRecord.identity.database_oid || terminal.target.targetId !== target.targetId || terminal.target.databaseName !== target.databaseName || terminal.checkpoint !== checkpoint || terminal.rollbackAcknowledged !== true || terminal.originalSessionShutdownAcknowledged !== true) fail("attestor-profile", "independent attestation does not match current target/OID/checkpoint or acknowledged read-only closure");
  const expectedPgcrypto = checkpoint === "constructed-predecessor" && target.predecessorThroughOrdinal >= 9;
  const expectedExt = expectedPgcrypto ? [{ name: "pgcrypto", schema: "public", version: "1.4" }, { name: "plpgsql", schema: "pg_catalog", version: "1.0" }] : [{ name: "plpgsql", schema: "pg_catalog", version: "1.0" }];
  if (stable(identity.extensions) !== stable(expectedExt) || identity.otherSessions.length !== 0 || identity.otherSessionsAfterCapture.length !== 0) fail("attestor-profile", "independent extension/session profile differs from the exact batch-one checkpoint");
  const installed = identity.extensionAvailability?.find((entry) => entry.name === "pgcrypto")?.installed_version ?? null;
  if ((installed === "1.4") !== expectedPgcrypto) fail("attestor-profile", "independent live pgcrypto presence differs from the exact checkpoint");
  if (!Array.isArray(identity.extensionPrivileges) || identity.extensionPrivileges.length !== 1 || identity.extensionPrivileges[0].role_is_superuser !== true || identity.extensionPrivileges[0].database_create !== true || identity.extensionPrivileges[0].extension_requires_superuser !== true || identity.extensionPrivileges[0].extension_trusted !== true || identity.extensionPrivileges[0].extension_requires_json !== "[]") fail("attestor-profile", "independent capture host privilege facts differ from the reviewed host profile");
  if (checkpoint === "fresh-empty" && target.predecessorThroughOrdinal !== target.candidateOrdinal - 1) fail("attestor-profile", "fresh target row ordinal mapping is inconsistent");
  return hashes;
}

function verifyFixtureConstruction(proof, identityRecord, target, expectedBeforeHashes) {
  const terminal = proof.verified.terminal;
  const grant = proof.parsed.grant;
  if (grant.phase !== "prefix-construction" || grant.constructionFileCount !== target.constructionFileCount || grant.candidateOrdinal !== target.candidateOrdinal || terminal.canonicalFileDispatchCount !== target.constructionFileCount || terminal.canonicalSettlementAcknowledgements !== target.constructionFileCount || terminal.beginAcknowledgements !== target.constructionFileCount || terminal.commitAcknowledgements !== target.constructionFileCount || terminal.rollbackAcknowledged !== false || terminal.discardAcknowledged !== true || terminal.pendingOperationAtTerminal !== false) fail("construction-proof", "actual construction terminal counts/lifecycle do not match the exact one-target batch-one phase");
  if (grant.target.databaseOid !== identityRecord.identity.database_oid || terminal.targetDatabase !== target.databaseName || terminal.targetId !== target.targetId) fail("construction-proof", "construction proof database/OID differs from the new Root target");
  const lastHashesPath = path.join(proof.verified.root, "construction", `file-${String(target.constructionFileCount - 1).padStart(4, "0")}`, "hashes.json");
  const hashesFile = readPrivate(lastHashesPath, proof.verified.root, null, "last committed construction hash capture", 128 * 1024);
  exactKeys(hashesFile.value, HASH_FIELDS, "last construction hashes");
  for (const key of HASH_FIELDS) exactHash(hashesFile.value[key], `construction ${key}`);
  const beforeFile = readPrivate(path.join(proof.verified.root, "before", "hashes.json"), proof.verified.root, null, "construction starting baseline hashes", 128 * 1024);
  if (expectedBeforeHashes && stable(beforeFile.value) !== stable(expectedBeforeHashes)) fail("construction-proof", "construction's captured baseline differs from the selected independent fresh-empty eight-hash observation");
  return hashesFile.value;
}

function issueTimeAndRunId(target, phase, kind, now) {
  return { runId: newRunId(target.targetId, phase, now), times: makeGrantTimes(kind, now) };
}

function cloneFreshAttestorTemplate(target, identity, identitySha, runId, times, checkpoint, priorReceipt = null, template = readPinnedTemplate("attestor").template) {
  const grant = structuredClone(template);
  grant.runId = runId;
  grant.issuedAt = times.issuedAt;
  grant.expiresAt = times.expiresAt;
  grant.cleanupExpiresAt = times.cleanupExpiresAt;
  grant.checkpoint = checkpoint;
  grant.target = { ...grant.target, ...grantTarget(target, identity, identitySha, checkpoint === "fresh-empty" ? -1 : target.predecessorThroughOrdinal), candidateOrdinal: target.candidateOrdinal };
  if (checkpoint === "constructed-predecessor" && target.predecessorThroughOrdinal >= 9) {
    grant.target.pgcryptoInstalledVersion = "1.4";
    grant.target.pgcryptoSchema = "public";
  }
  grant.receipts.identity = { path: identity.path, sha256: identitySha };
  grant.receipts.construction = priorReceipt;
  grant.receipts.trial = null;
  grant.receipts.preparation = null;
  return grant;
}

function cloneFixtureConstructionTemplate(target, identity, identitySha, baseline, runId, times, template = readPinnedTemplate("fixture").template) {
  const grant = structuredClone(template);
  grant.runId = runId;
  grant.issuedAt = times.issuedAt;
  grant.expiresAt = times.expiresAt;
  grant.cleanupExpiresAt = times.cleanupExpiresAt;
  grant.budgets.overallMs = times.overallMs;
  grant.target = { ...grant.target, ...grantTarget(target, identity, identitySha) , baseline: structuredClone(baseline) };
  grant.targetKind = target.kind;
  grant.candidateOrdinal = target.candidateOrdinal;
  grant.constructionFileCount = target.constructionFileCount;
  if (target.kind === "control") grant.controlKind = target.controlKind;
  else delete grant.controlKind;
  return grant;
}

function rootObservationPayload(phase, proof, identityRecord) {
  return { phase, proof, identityRecord };
}

async function persistPrivateJson(filePath, value, root, ctx, label, cleanup = false) {
  ensurePrivateDirectory(root, path.dirname(root));
  const file = path.resolve(filePath);
  if (path.dirname(file) !== root) fail("output-path", `${label} must be directly inside its fixed private directory`);
  if (fs.existsSync(file)) fail("write-once", `${label} already exists; preserve it and stop`);
  const bytes = Buffer.from(stable(value) + "\n", "utf8");
  const flags = fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0);
  let handle = null;
  try {
    handle = await bounded(() => fs.promises.open(file, flags, PRIVATE_FILE_MODE), ctx, `${label} open`, { cleanup, onLate: (lateHandle) => lateHandle.close() });
    await bounded(() => handle.writeFile(bytes), ctx, `${label} write`, { cleanup });
    await bounded(() => handle.sync(), ctx, `${label} fsync`, { cleanup });
    const stat = await bounded(() => handle.stat(), ctx, `${label} stat`, { cleanup });
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== PRIVATE_FILE_MODE || stat.size !== bytes.byteLength) fail("output-file", `${label} did not persist with its exact private shape`);
    await bounded(() => handle.close(), ctx, `${label} close`, { cleanup });
    handle = null;
    const readback = await bounded(() => fs.promises.readFile(file), ctx, `${label} readback`, { cleanup });
    if (!readback.equals(bytes)) fail("output-readback", `${label} raw bytes differ from the stable input`);
    return { path: file, sha256: sha256(readback), bytes: readback.byteLength };
  } catch (error) {
    if (handle) { try { await bounded(() => handle.close(), ctx, `${label} failure close`, { cleanup: true }); } catch { /* preserve close uncertainty */ } }
    throw error;
  }
}

async function revokeUnacknowledgedGrant(runId, type, targetId, grantPath, grantSha, ctx) {
  const launcherState = path.join(ROOT_PRIVATE, "stagec-root-phase-launcher");
  const revokedRoot = path.join(launcherState, "revoked-runids");
  assertRemaining(ctx, true, "unacknowledged grant revocation");
  ensurePrivateDirectory(launcherState, ROOT_PRIVATE);
  ensurePrivateDirectory(revokedRoot, launcherState);
  const markerPath = path.join(revokedRoot, `${runId}.json`);
  if (fs.existsSync(markerPath)) fail("grant-revocation", "unacknowledged grant already has a launcher revocation marker; preserve both and stop");
  await persistPrivateJson(markerPath, { protocol: 1, runId, type, targetId, grantPath, grantSha256: grantSha, disposition: "issuer-abandoned-before-acknowledged-return", recordedAt: new Date().toISOString() }, revokedRoot, ctx, "abandoned Root grant revocation marker", true);
}

async function issueBatchOne(targetId, phase, overrides = {}) {
  const ctx = overrides.ctx || contextFrom();
  const target = targetFor(targetId);
  if (!["fresh-empty", "prefix-construction", "constructed-predecessor"].includes(phase)) fail("phase", "only one explicit fresh-empty, prefix-construction, or constructed-predecessor phase is supported");
  verifyExternalReceipts();
  const identityRecord = overrides.identityRecord || readVerifiedIdentity(target);
  const templateType = phase === "prefix-construction" ? "fixture" : "attestor";
  const template = readPinnedTemplate(templateType);
  const now = Date.now();
  let baseline = null;
  let constructionReceipt = null;
  if (phase === "prefix-construction") {
    const fresh = await loadAndVerifyOuterObservation({ target, phase: "fresh-empty", type: "attestor", ctx, identityRecord });
    if (fresh.parsed.grant.checkpoint !== "fresh-empty") fail("phase-proof", "construction requires a genuinely fresh-empty independent baseline");
    baseline = verifyAttestorProfile(fresh, identityRecord, "fresh-empty", target);
  } else if (phase === "constructed-predecessor") {
    const fresh = await loadAndVerifyOuterObservation({ target, phase: "fresh-empty", type: "attestor", ctx, identityRecord });
    const freshBaseline = verifyAttestorProfile(fresh, identityRecord, "fresh-empty", target);
    const construction = await loadAndVerifyOuterObservation({ target, phase: "prefix-construction", type: "fixture", ctx, identityRecord });
    baseline = verifyFixtureConstruction(construction, identityRecord, target, freshBaseline);
    constructionReceipt = { path: path.join(construction.verified.root, "index.json"), sha256: construction.verified.indexSha256 };
  }
  assertRemaining(ctx, false, "batch-one grant source validation");
  const build = issueTimeAndRunId(target, phase, templateType, now);
  let grant;
  if (phase === "prefix-construction") grant = cloneFixtureConstructionTemplate(target, identityRecord.identity, identityRecord.sha256, baseline, build.runId, build.times, template.template);
  else grant = cloneFreshAttestorTemplate(target, { ...identityRecord.identity, path: identityRecord.path }, identityRecord.sha256, build.runId, build.times, phase, constructionReceipt, template.template);
  if (template.repo !== (templateType === "fixture" ? FIXTURE_REPO : ATTESTOR_REPO)) fail("source-pin", "selected template root differs from the fixed published source");
  const parsed = launcher.validateGrantObject(templateType, grant, Date.now(), { attestorRepo: ATTESTOR_REPO });
  parsed.repo = template.repo;
  parsed.grantPath = grantPathFor(templateType, build.runId).path;
  parsed.grantSha256 = "0".repeat(64);
  parsed.sourceCommit = templateType === "fixture" ? FIXTURE_COMMIT : ATTESTOR_COMMIT;
  verifySelectedSource(parsed, ctx);
  assertRemaining(ctx, false, "grant publication");
  const routed = grantPathFor(templateType, build.runId);
  assertPrivateDirectory(routed.dir);
  const bytes = Buffer.from(stable(grant) + "\n", "utf8");
  const grantSha = sha256(bytes);
  let handle = null;
  let persisted;
  try {
    handle = await bounded(() => fs.promises.open(routed.path, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0), PRIVATE_FILE_MODE), ctx, "grant file create", { onLate: (lateHandle) => lateHandle.close() });
    await bounded(() => handle.writeFile(bytes), ctx, "grant bytes write");
    await bounded(() => handle.sync(), ctx, "grant fsync");
    await bounded(() => handle.close(), ctx, "grant file close");
    handle = null;
    persisted = readPrivate(routed.path, routed.dir, grantSha, "new Root grant", 2 * 1024 * 1024);
    if (!persisted.bytes.equals(bytes)) fail("grant-readback", "persisted grant bytes differ from exact stable serialization");
    assertRemaining(ctx, false, "grant success acknowledgement");
  } catch (error) {
    if (handle) { try { await bounded(() => handle.close(), ctx, "failed grant handle close", { cleanup: true }); } catch { /* keep original uncertainty */ } }
    if (error.code !== "EEXIST") await revokeUnacknowledgedGrant(build.runId, templateType, targetId, routed.path, grantSha, ctx);
    throw error;
  }
  return { kind: templateType, targetId, phase, runId: build.runId, grantPath: routed.path, grantSha256: grantSha, expiresAt: grant.expiresAt, cleanupExpiresAt: grant.cleanupExpiresAt, persistedBytes: persisted.bytes.length, noExecutionPerformed: true, observedUnreviewedOnly: true, metadataAdmission: false, rootRatified: false };
}

function postgresRuntime() {
  const packagePath = path.join(FIXTURE_REPO, "apps/web/node_modules/postgres");
  const packageJsonPath = path.join(packagePath, "package.json");
  const packageStat = fs.statSync(packageJsonPath);
  const dependencyRoot = fs.realpathSync(path.join(FIXTURE_REPO, "apps/web/node_modules"));
  if (!packageStat.isFile() || packageStat.size <= 0 || packageStat.size > 64 * 1024 || !fs.realpathSync(packageJsonPath).startsWith(dependencyRoot + path.sep)) fail("postgres-pin", "postgres-js package metadata is outside the fixed installed dependency root");
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
  if (packageJson.version !== "3.4.9") fail("postgres-pin", "loaded postgres-js version differs from the reviewed 3.4.9 lockfile pin");
  const moduleValue = require(packagePath);
  return moduleValue;
}

function exactTargetDatabaseName(value) { if (!/^[a-z][a-z0-9_]{0,62}$/.test(value)) fail("target", "database name is outside the fixed safe SQL identifier profile"); return `"${value}"`; }

async function query(client, strings, ctx, label) {
  assertRemaining(ctx, false, label);
  return bounded(() => client.unsafe(strings), ctx, label);
}

async function endClient(client, ctx, state, label) {
  if (!client || state.endStarted) return state.endPromise || false;
  state.endStarted = true;
  const timeoutSeconds = Math.max(0.001, Math.min(20, remaining(ctx, true) / 1000));
  try {
    await bounded(() => {
      if (!state.endPromise) state.endPromise = Promise.resolve(client.end({ timeout: timeoutSeconds }));
      return state.endPromise;
    }, ctx, label, { cleanup: true });
    state.endAcknowledged = true;
    return true;
  } catch (error) {
    state.endError = error.code || error.message;
    state.endPromise?.catch(() => {});
    return false;
  }
}

async function createTarget(targetId, overrides = {}) {
  const ctx = overrides.ctx || contextFrom();
  const target = targetFor(targetId);
  if (overrides.createDatabase === false) fail("create-mode", "Root target creation cannot run in read-only mode");
  verifyExternalReceipts();
  const identityPath = identityPathFor(target);
  ensurePrivateDirectory(ISSUANCE_ROOT, ROOT_PRIVATE);
  ensurePrivateDirectory(IDENTITY_ROOT, ISSUANCE_ROOT);
  if (fs.existsSync(identityPath)) fail("write-once", "target identity already exists; preserve it and do not recreate/reset the target");
  assertRemaining(ctx, false, "target creation preflight");
  const postgres = overrides.postgres || postgresRuntime();
  const options = { max: 1, prepare: false, connect_timeout: Math.max(1, Math.min(10, Math.floor(remaining(ctx, false) / 1000))), connection: { statement_timeout: Math.max(1, Math.min(10_000, remaining(ctx, false))), lock_timeout: 3_000 } };
  const controlUrl = "postgres://slowlane_test@127.0.0.1:55432/postgres";
  const targetUrl = `postgres://slowlane_test@127.0.0.1:55432/${target.databaseName}`;
  let client = null;
  const state = { endStarted: false, endAcknowledged: false, endPromise: null, endError: null };
  let createAck = false;
  try {
    assertRemaining(ctx, false, "control connection");
    client = await bounded(() => postgres(controlUrl, options), ctx, "control connection");
    const [controlIdentity] = await query(client, "select current_user,session_user,current_setting('server_version_num') as version,inet_server_addr()::text as address,inet_server_port() as port,pg_postmaster_start_time()::text as postmaster", ctx, "control server identity");
    if (controlIdentity.current_user !== "slowlane_test" || controlIdentity.session_user !== "slowlane_test" || controlIdentity.version !== "180006" || !validRawInet(controlIdentity.address) || controlIdentity.port !== 5432 || typeof controlIdentity.postmaster !== "string") fail("server-profile", "control connection is not the current observed local PostgreSQL 18 test server");
    const exists = await query(client, "select oid from pg_database where datname='" + target.databaseName + "'", ctx, "fixed target absence check");
    if (exists.length !== 0) fail("target-exists", "fixed target database already exists; no reset, rename, drop, or replacement is permitted");
    assertRemaining(ctx, false, "CREATE DATABASE dispatch");
    const escaped = exactTargetDatabaseName(target.databaseName);
    await bounded(() => client.unsafe(`CREATE DATABASE ${escaped} OWNER "slowlane_test" TEMPLATE template0`), ctx, "single fixed CREATE DATABASE");
    createAck = true;
  } finally {
    if (client && !(await endClient(client, ctx, state, "control session shutdown acknowledgement"))) fail("shutdown-uncertain", "original control session shutdown was not acknowledged; preserve the created target and stop");
  }
  if (!createAck || !state.endAcknowledged) fail("create-uncertain", "CREATE DATABASE or original control close did not receive its actual acknowledgement");
  const controlShutdownAcknowledged = state.endAcknowledged;
  client = null;
  state.endStarted = false; state.endAcknowledged = false; state.endPromise = null; state.endError = null;
  let targetIdentity;
  let record;
  try {
    assertRemaining(ctx, false, "new target connection");
    client = await bounded(() => postgres(targetUrl, options), ctx, "new target connection");
    await query(client, "BEGIN READ ONLY", ctx, "target read-only BEGIN");
    const [identity] = await query(client, `select d.oid::text as database_oid,current_database() as database_name,session_user,current_user as role,pg_get_userbyid(d.datdba) as database_owner,inet_server_addr()::text as server_address,inet_server_port() as server_port,current_setting('server_version_num') as server_version_num,pg_postmaster_start_time()::text as postmaster_start from pg_database d where d.datname=current_database()`, ctx, "new target raw identity");
    targetIdentity = identity;
    const relations = await query(client, "select n.nspname,c.relname,c.relkind from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%' order by 1,2", ctx, "new target application relation census");
    const others = await query(client, "select pid from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()", ctx, "new target other-session census");
    const extensions = await query(client, "select e.extname as name,e.extversion as version,n.nspname as schema from pg_extension e join pg_namespace n on n.oid=e.extnamespace order by 1", ctx, "new target extension census");
    const [privilege] = await query(client, "select (select rolsuper from pg_roles where rolname=current_user) as role_is_superuser,has_database_privilege(current_database(),'CREATE') as database_create,v.superuser as extension_requires_superuser,v.trusted as extension_trusted,to_json(v.requires)::text as extension_requires from pg_available_extension_versions v where v.name='pgcrypto' and v.version='1.4'", ctx, "current pgcrypto privilege profile");
    await query(client, "ROLLBACK", ctx, "target read-only rollback");
    if (identity.database_name !== target.databaseName || identity.database_owner !== "slowlane_test" || identity.role !== "slowlane_test" || identity.session_user !== "slowlane_test" || identity.server_version_num !== "180006" || identity.server_port !== 5432 || !validRawInet(identity.server_address) || !/^[1-9][0-9]*$/.test(identity.database_oid) || relations.length !== 0 || others.length !== 0 || stable(extensions) !== stable([{ name: "plpgsql", version: "1.0", schema: "pg_catalog" }]) || privilege.role_is_superuser !== true || privilege.database_create !== true || privilege.extension_requires_superuser !== true || privilege.extension_trusted !== true || privilege.extension_requires !== "[]") fail("fresh-target-profile", "new target does not match the observed empty/plpgsql-only Root creation profile; preserve and stop");
    exactIdentityKeys(identity);
    record = { protocol: 1, status: "observed-unreviewed-fresh-empty-target", targetId, identity, relations, otherSessions: others, extensions, privilege, acknowledgements: { createDatabase: createAck, controlSessionShutdown: controlShutdownAcknowledged, targetReadOnlyRollback: true, targetSessionShutdown: false }, observedAt: new Date().toISOString(), noCanonicalOrExtensionExecuted: true };
  } finally {
    if (client) {
      if (state.endStarted) { /* original shutdown promise is already latched */ }
      else await endClient(client, ctx, state, "target session shutdown acknowledgement");
      if (!state.endAcknowledged) fail("shutdown-uncertain", "original target session shutdown was not acknowledged; preserve target and stop");
    }
  }
  if (!record || !targetIdentity || !state.endAcknowledged) fail("shutdown-uncertain", "target read-only outcome or original shutdown acknowledgement is incomplete");
  record.acknowledgements.targetSessionShutdown = true;
  assertRemaining(ctx, false, "target identity write");
  const stored = await persistPrivateJson(identityPath, record, IDENTITY_ROOT, ctx, "Root target identity receipt");
  return { targetId, databaseName: target.databaseName, databaseOid: targetIdentity.database_oid, identityPath: stored.path, identitySha256: stored.sha256, status: "observed-unreviewed-fresh-empty-target", noCanonicalOrExtensionExecuted: true };
}

function parseCli(argv) {
  if (!Array.isArray(argv) || argv.length < 2) fail("usage", "expected one explicit create-target or issue-batch-one command");
  if (argv[0] === "create-target" && argv.length === 2) { targetFor(argv[1]); return { command: "create-target", targetId: argv[1] }; }
  if (argv[0] === "issue-batch-one" && argv.length === 3) { targetFor(argv[1]); if (!["fresh-empty", "prefix-construction", "constructed-predecessor"].includes(argv[2])) fail("usage", "phase must be one exact batch-one phase"); return { command: "issue-batch-one", targetId: argv[1], phase: argv[2] }; }
  fail("usage", "only one fixed target creation or one fixed batch-one phase issuance command is supported; no loop, trial, extension prep, or execution");
}

async function main(argv = process.argv.slice(2)) {
  const ctx = contextFrom();
  const args = parseCli(argv);
  const result = args.command === "create-target" ? await createTarget(args.targetId, { ctx }) : await issueBatchOne(args.targetId, args.phase, { ctx });
  assertRemaining(ctx, false, "Root CLI success acknowledgement");
  process.stdout.write(`${stable(result)}\n`);
}

if (require.main === module) main().catch((error) => { process.stderr.write(`Stage C Root issuance HOLD code=${error.code || "root-issuance-failure"}\n`); process.exitCode = 1; });

module.exports = Object.freeze({
  constants: Object.freeze({ NODE, ROOT_PRIVATE, SOURCE_ROOT, SOURCE_COMMIT, FIXTURE_REPO, FIXTURE_COMMIT, ATTESTOR_REPO, ATTESTOR_COMMIT, TARGETS, WORK_MS, CLEANUP_MS }),
  stable,
  sha256,
  bounded,
  parseCli,
  targetFor,
  validateGrantObject: launcher.validateGrantObject,
  validRawInet,
  exactIdentityKeys,
  exactObservation,
  processObservationSchema: Object.freeze({ OBS_KEYS, CHILD_KEYS, LAUNCHER_RESULT_KEYS, PATH_HASH_KEYS, ARTIFACT_KEYS, LOGS_KEYS, LOG_KEYS }),
  verifyExternalReceipts,
  readPinnedTemplate,
  readVerifiedIdentity,
  parseHistoricalGrant,
  loadAndVerifyOuterObservation,
  verifyAttestorProfile,
  verifyFixtureConstruction,
  cloneFreshAttestorTemplate,
  cloneFixtureConstructionTemplate,
  persistPrivateJson,
  issueBatchOne,
  createTarget,
});
