"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const launcher = require("./stagec-root-phase-launcher.cjs");

const HASH = "a".repeat(64);
const NOW = Date.parse("2026-10-28T12:00:00.000Z");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "stagec-launcher-tests-"));
fs.chmodSync(root, 0o700);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

function tempRoot(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { mode: 0o700 });
  return dir;
}

function writePrivate(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.chmodSync(path.dirname(file), 0o700);
  fs.writeFileSync(file, bytes, { mode: 0o600, flag: "wx" });
  fs.chmodSync(file, 0o600);
}

function extensionProvenance() {
  return {
    extensionName: "pgcrypto", version: "1.4", schema: "public",
    extensionControlFileSha256: "5cf6178775bb21bad56de69d123c3d20414e508dc58317bde54178d8b656c902",
    installationScriptSha256: "60c2d513fcc633bf83c6f49707450b1200075c6ceaef9bf7fcba5d5577853797",
    binaryPackageSha256: "83752dd3762dc631703b33e14d4c09bead389992de0708cb59d76a6f5338e696",
    privilegeReviewId: "slowlane-host-pgcrypto-20261028-independent-metadata-runtime-prefix-review",
    privilegeProfile: {
      roleIsSuperuser: false, databaseCreate: false, extensionRequiresSuperuser: false,
      extensionTrusted: true, extensionRequires: [],
    },
  };
}

function fixtureGrant(overrides = {}, baseNow = NOW) {
  const issuedAt = new Date(baseNow - 1_000).toISOString();
  const expiresAt = new Date(baseNow + 30_000).toISOString();
  const cleanupExpiresAt = new Date(baseNow + 50_000).toISOString();
  const row = launcher.constants.TARGETS[0];
  return {
    protocol: 1, issuedBy: "root", runId: "run-fixture-0001", issuedAt, expiresAt, cleanupExpiresAt,
    purpose: "slowlane-metadata-wholefile-prefix-construction", phase: "prefix-construction",
    targetKind: "candidate", candidateOrdinal: 1, constructionFileCount: 1,
    planSha256: "14572a2f35d4534812c0ce37fd6ca9857de4c2b7570b031363fdfcfd3577690b",
    stageBRootReceiptSha256: HASH, sourceCommit: "93cf8efb3c1892a53b012af33fe82cd9511b8ce2",
    sourceTreeSha256: HASH, sourceFiles: [], dependencyFiles: [],
    canonicalInputs: Array.from({ length: 13 }, (_, i) => ({ ordinal: i, path: "000" + i + ".sql", sha256: HASH })),
    inheritedInputs: Array.from({ length: 4 }, (_, i) => ({ path: "base-" + i, sha256: HASH })),
    canonicalManifestSha256: HASH, unitCount: 63, unitInventorySha256: HASH,
    runtime: { nodeVersion: "24.22.1", pnpmVersion: "12.14.0", postgresVersion: "3.4.9", drizzleKitVersion: "0.31.11", drizzleOrmVersion: "0.44.7", lockfileSha256: "3f7c6d67da7167c530b3a3e769bcd7c54e8ae84b21243bb4e876f5a55a20e3cd" },
    budgets: { connectMs: 1_000, lockMs: 1_000, statementMs: 10_000, fileMs: 10_000, captureMs: 1_000, artifactMs: 1_000, overallMs: 60_000, cleanupMs: 20_000 },
    target: {
      targetId: row.targetId, databaseName: row.databaseName, databaseOid: "411200",
      host: "127.0.0.1", port: 55432, role: "slowlane_test", databaseOwner: "slowlane_test",
      serverAddress: "172.17.0.2/32", serverPort: 5432, serverVersionNum: "180006",
      postmasterStart: "2026-10-28T07:29:37.219887Z", identityAttestationSha256: HASH,
      predecessorThroughOrdinal: 0,
      baseline: { catalogSha256: HASH, supplementalSha256: HASH, relationshipsSha256: HASH, originalLedgerSha256: HASH, installationLedgerSha256: HASH, tablesSha256: HASH, rowCountsSha256: HASH, sequencesSha256: HASH },
      pgcryptoInstalledVersion: null, pgcryptoSchema: null, plpgsqlVersion: "1.0",
    },
    extensionProvenance: extensionProvenance(),
    allowedPhases: ["prefix-construction"],
    ...overrides,
  };
}

function writeGrant(repo, grant) {
  const grantDir = path.join(repo, "apps/web/scripts/recovery/.work/canonical-wholefile-grants");
  fs.mkdirSync(grantDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(grantDir, 0o700);
  const bytes = Buffer.from(launcher.stable(grant) + "\n");
  const file = path.join(grantDir, grant.runId + ".json");
  writePrivate(file, bytes);
  return { file, sha256: launcher.hashBytes(bytes), bytes };
}

function fixtureSourceConfig(repo) {
  return { repo, commit: "93cf8efb3c1892a53b012af33fe82cd9511b8ce2" };
}

function quickFixtureGrant(runId) {
  const now = Date.now();
  const grant = fixtureGrant({ runId }, now);
  grant.issuedAt = new Date(now - 1_000).toISOString();
  grant.expiresAt = new Date(now + 2_000).toISOString();
  grant.cleanupExpiresAt = new Date(now + 3_000).toISOString();
  grant.budgets.cleanupMs = 1_000;
  return grant;
}

function syntheticFixtureBundle(phase, artifactRoot, omitPath = null) {
  fs.mkdirSync(artifactRoot, { recursive: true, mode: 0o700 });
  fs.chmodSync(artifactRoot, 0o700);
  const paths = launcher.expectedPhaseArtifactPaths(phase);
  const priorRows = [];
  for (const name of paths.filter((value) => value !== "terminal.json" && value !== omitPath)) {
    const bytes = Buffer.from("synthetic captured phase artifact: " + name + "\n");
    writePrivate(path.join(artifactRoot, name), bytes);
    priorRows.push({ path: name, sha256: launcher.hashBytes(bytes), bytes: bytes.length });
  }
  const counters = launcher.expectedFixtureCounters(phase);
  const terminal = {
    evidenceClassification: "observed-unreviewed", purpose: phase.grant.purpose,
    runId: phase.grant.runId, phase: phase.grant.phase, targetId: phase.row.targetId,
    targetDatabase: phase.row.databaseName, candidateOrdinal: phase.row.candidateOrdinal,
    predecessorThroughOrdinal: phase.row.predecessorThroughOrdinal,
    artifacts: priorRows, rootRatified: false, metadataAdmission: false,
    ...counters, pendingOperationAtTerminal: false, discardAcknowledged: true,
    noCanonicalExecutionClaim: true, originalLedgerAdoption: false,
    runtimeManifestApproval: false, reviewId: null, reviewedBy: null,
    expectedSqlState22012Observed: phase.grant.controlKind === "post-file-error-0002",
    pgcryptoAbsencePredicateReached: phase.grant.controlKind === "pgcrypto-present-before-0009" ||
      (phase.grant.phase === "rollback-observation" && phase.grant.candidateOrdinal === 9),
  };
  const terminalBytes = Buffer.from(launcher.stable(terminal) + "\n");
  writePrivate(path.join(artifactRoot, "terminal.json"), terminalBytes);
  const terminalRow = { path: "terminal.json", sha256: launcher.hashBytes(terminalBytes), bytes: terminalBytes.length };
  const rows = [...priorRows, terminalRow];
  const index = {
    evidenceClassification: "observed-unreviewed", includesIndexItself: false,
    files: rows, terminalSha256: terminalRow.sha256, rootRatified: false, metadataAdmission: false,
  };
  writePrivate(path.join(artifactRoot, "index.json"), Buffer.from(launcher.stable(index) + "\n"));
  return { rows, terminal, index, terminalPath: path.join(artifactRoot, "terminal.json"), indexPath: path.join(artifactRoot, "index.json") };
}

function attestorGrant(repo, overrides = {}) {
  const issuedAt = new Date(NOW - 1_000).toISOString();
  const expiresAt = new Date(NOW + 30_000).toISOString();
  const cleanupExpiresAt = new Date(NOW + 50_000).toISOString();
  const row = launcher.constants.TARGETS[0];
  return {
    protocol: 1, issuedBy: "root", purpose: "slowlane-metadata-wholefile-root-readonly-attestation",
    runId: "run-attestor-0001", issuedAt, expiresAt, cleanupExpiresAt,
    planSha256: "5483fc7978b6c480c91cfb6bba5a10e7c9509cc1921b5cacf1f663cdfd8c10d1",
    source897Commit: "93cf8efb3c1892a53b012af33fe82cd9511b8ce2",
    sourceCommit: "de36219757537fedc7895122bea8d4dd3f540aae",
    sourceTreeSha256: HASH, sourceFiles: [], source897Files: [], dependencyFiles: [],
    runtime: { nodeVersion: "24.22.1", pnpmVersion: "12.14.0", postgresVersion: "3.4.9", drizzleKitVersion: "0.31.11", drizzleOrmVersion: "0.44.7", lockfileSha256: "3f7c6d67da7167c530b3a3e769bcd7c54e8ae84b21243bb4e876f5a55a20e3cd" },
    queryInventorySha256: "b54157110fad93d1d17af80b8c0b50c757da2df64a157f89fa5b4b488054ae60",
    stageBRootReceiptSha256: HASH, checkpoint: "fresh-empty",
    target: {
      targetId: row.targetId, databaseName: row.databaseName, databaseOid: "411201",
      host: "127.0.0.1", port: 55432, role: "slowlane_test", databaseOwner: "slowlane_test",
      serverAddress: "172.17.0.2/32", serverPort: 5432, serverVersionNum: "180006",
      postmasterStart: "2026-10-28T07:29:37.219887Z", identityAttestationSha256: HASH,
      checkpointThroughOrdinal: -1, candidateOrdinal: 1, predecessorThroughOrdinal: 0,
      pgcryptoInstalledVersion: null, pgcryptoSchema: null, plpgsqlVersion: "1.0",
    },
    extensionProvenance: extensionProvenance(),
    receipts: {
      host: { path: "/private/host.json", sha256: HASH, semanticsVersion: "metadata-wholefile-host-evidence-v1" },
      identity: { path: "/private/identity.json", sha256: HASH },
      stageB: { path: "/private/stage-b.json", sha256: HASH },
      construction: null, trial: null, preparation: null,
    },
    outputRoot: path.join(repo, "apps/web/scripts/recovery/.work/canonical-wholefile-root-attestations"),
    budgets: { connectMs: 1_000, lockMs: 1_000, statementMs: 10_000, captureMs: 1_000, artifactMs: 1_000, overallMs: 60_000, cleanupMs: 20_000 },
    ...overrides,
  };
}

test("closed map excludes candidate00 and fixes the 14 remaining database names", () => {
  const targets = launcher.constants.TARGETS;
  assert.equal(targets.length, 14);
  assert.equal(targets.some((row) => row.targetId === "candidate-00"), false);
  assert.equal(targets[11].databaseName, "slowlane_metadata_wholefile_20261026_12");
  assert.equal(targets[12].databaseName, "slowlane_metadata_wholefile_error_20261026_02");
  assert.equal(targets[13].databaseName, "slowlane_metadata_wholefile_extension_20261026_09");
});

test("fixture grant requires exact closed target, role, raw OID, server address, and source", () => {
  const valid = fixtureGrant();
  assert.equal(launcher.validateGrantObject("fixture", valid, NOW).oid, "411200");
  for (const mutate of [
    (g) => { g.target.databaseName = "other"; },
    (g) => { g.target.role = "postgres"; },
    (g) => { g.target.databaseOid = "0"; },
    (g) => { g.target.serverAddress = "localhost"; },
    (g) => { g.target.serverAddress = "172.17.0.2/33"; },
    (g) => { g.sourceCommit = "f".repeat(40); },
    (g) => { g.budgets.overallMs = 600_001; },
    (g) => { g.runId = "../escape"; },
  ]) {
    const grant = structuredClone(valid);
    mutate(grant);
    assert.throws(() => launcher.validateGrantObject("fixture", grant, NOW));
  }
});

test("grant path, raw digest, private mode, and consumed runId are fail closed", async () => {
  const repo = tempRoot("repo-path");
  const grant = fixtureGrant();
  const written = writeGrant(repo, grant);
  const config = fixtureSourceConfig(repo);
  assert.equal(launcher.readGrantFile("fixture", written.file, written.sha256, config, NOW).row.targetId, "candidate-01");
  assert.throws(() => launcher.readGrantFile("fixture", written.file, HASH, config, NOW), /raw grant bytes/);
  assert.throws(() => launcher.readGrantFile("fixture", written.file + ".elsewhere", written.sha256, config, NOW));
  const symlinkPath = path.join(path.dirname(written.file), "run-symlink-0001.json");
  fs.symlinkSync(written.file, symlinkPath);
  assert.throws(() => launcher.readGrantFile("fixture", symlinkPath, written.sha256, config, NOW), /symlink/);
  fs.chmodSync(written.file, 0o644);
  assert.throws(() => launcher.readGrantFile("fixture", written.file, written.sha256, config, NOW), /mode 0600/);

  const replayRepo = tempRoot("replay-repo");
  const replay = writeGrant(replayRepo, fixtureGrant({ runId: "run-replay-0001" }));
  const replayPrivateRoot = tempRoot("replay-private");
  const revoked = path.join(replayPrivateRoot, "stagec-root-phase-launcher/revoked-runids");
  fs.mkdirSync(revoked, { recursive: true, mode: 0o700 });
  fs.chmodSync(revoked, 0o700);
  writePrivate(path.join(revoked, "run-replay-0001.json"), Buffer.from("{}\n"));
  const parsed = launcher.readGrantFile("fixture", replay.file, replay.sha256, fixtureSourceConfig(replayRepo), NOW);
  const timing = launcher.phaseTiming(parsed, NOW);
  await assert.rejects(launcher.prepareRun(parsed, replayPrivateRoot, timing, {}, NOW, process.getuid()), /already revoked/);
});

test("expiry and unapproved purpose/checkpoint reject before launch", () => {
  const expired = fixtureGrant({ expiresAt: new Date(NOW).toISOString() });
  assert.throws(() => launcher.validateGrantObject("fixture", expired, NOW), /currently within/);
  const wrongPurpose = fixtureGrant({ purpose: "slowlane-metadata-wholefile-adopt" });
  assert.throws(() => launcher.validateGrantObject("fixture", wrongPurpose, NOW));
  assert.throws(() => launcher.validateGrantObject("attestor", {}, NOW));
  assert.throws(() => launcher.assertInvocationShape([process.execPath, __filename, "--test-bypass", "x", HASH]));
});

test("attestor grant accepts only fresh-empty fixed-profile identity and receipt binding", () => {
  const repo = tempRoot("attestor-grant-repo");
  const grant = attestorGrant(repo);
  const parsed = launcher.validateGrantObject("attestor", grant, NOW, { attestorRepo: repo });
  assert.equal(parsed.row.targetId, "candidate-01");
  assert.equal(parsed.oid, "411201");
  for (const mutate of [
    (g) => { g.target.targetId = "candidate-00"; },
    (g) => { g.target.serverAddress = "172.17.0.2/33"; },
    (g) => { g.target.role = "postgres"; },
    (g) => { g.target.databaseOid = "0"; },
    (g) => { g.target.identityAttestationSha256 = "b".repeat(64); },
    (g) => { g.receipts.construction = { path: "/private/not-allowed.json", sha256: HASH }; },
    (g) => { g.checkpoint = "adopt"; },
  ]) {
    const changed = structuredClone(grant);
    mutate(changed);
    assert.throws(() => launcher.validateGrantObject("attestor", changed, NOW, { attestorRepo: repo }));
  }
  for (const row of launcher.constants.TARGETS) {
    const checkpoint = row.targetId === "control-pgcrypto-present-before-0009"
      ? "wrong-extension-precontrol"
      : "constructed-predecessor";
    const candidate = attestorGrant(repo);
    candidate.target = {
      ...candidate.target,
      targetId: row.targetId,
      databaseName: row.databaseName,
      candidateOrdinal: row.candidateOrdinal,
      predecessorThroughOrdinal: row.predecessorThroughOrdinal,
      checkpointThroughOrdinal: row.predecessorThroughOrdinal,
    };
    candidate.checkpoint = checkpoint;
    const wrongExtension = row.targetId === "control-pgcrypto-present-before-0009";
    const extensionPresent = wrongExtension || row.kind === "candidate" && row.candidateOrdinal >= 10;
    candidate.target.pgcryptoInstalledVersion = extensionPresent ? "1.4" : null;
    candidate.target.pgcryptoSchema = extensionPresent ? "public" : null;
    candidate.receipts.construction = { path: "/private/construction.json", sha256: HASH };
    if (wrongExtension) candidate.receipts.preparation = { path: "/private/preparation.json", sha256: HASH };
    assert.equal(launcher.validateGrantObject("attestor", candidate, NOW, { attestorRepo: repo }).row.targetId, row.targetId);
  }
  const candidate10 = attestorGrant(repo);
  candidate10.target.targetId = "candidate-10";
  candidate10.target.databaseName = "slowlane_metadata_wholefile_20261026_10";
  candidate10.target.candidateOrdinal = 10;
  candidate10.target.predecessorThroughOrdinal = 9;
  candidate10.target.checkpointThroughOrdinal = -1;
  candidate10.target.pgcryptoInstalledVersion = null;
  candidate10.target.pgcryptoSchema = null;
  assert.equal(launcher.validateGrantObject("attestor", candidate10, NOW, { attestorRepo: repo }).grant.target.pgcryptoInstalledVersion, null);
});

test("candidate09 rollback terminal must reach its shared absence predicate", async () => {
  const repo = tempRoot("candidate09-trial-repo");
  const row = launcher.constants.TARGETS[8];
  const grant = fixtureGrant({
    purpose: "slowlane-metadata-wholefile-rollback-observation",
    phase: "rollback-observation",
    targetKind: "candidate",
    candidateOrdinal: 9,
    constructionReceiptSha256: HASH,
    allowedPhases: ["rollback-observation"],
    target: {
      ...fixtureGrant().target,
      targetId: row.targetId,
      databaseName: row.databaseName,
      predecessorThroughOrdinal: row.predecessorThroughOrdinal,
    },
  });
  delete grant.constructionFileCount;
  const phase = launcher.validateGrantObject("fixture", grant, NOW);
  phase.repo = repo;
  phase.grantPath = "/private/candidate09.json";
  phase.grantSha256 = HASH;
  const invocation = launcher.invocationFor(phase);
  const bundle = syntheticFixtureBundle(phase, invocation.artifactRoot);
  assert.equal(bundle.terminal.pgcryptoAbsencePredicateReached, true);
  assert.equal((await launcher.verifyArtifactIndex(phase, invocation)).terminal.pgcryptoAbsencePredicateReached, true);
});

test("child environment is a strict whitelist and reconstructs only the fixed loopback URL", () => {
  const env = launcher.childEnvironment("fixture", "/private/grant.json", "postgres://slowlane_test@127.0.0.1:55432/db", {
    PATH: "/usr/bin:/bin", HOME: "/tmp/test-home", TMPDIR: "/tmp", TMP: "/tmp", TEMP: "/tmp", LANG: "C", LC_ALL: "C",
    DATABASE_URL: "postgres://secret", DATABASE_URL_UNPOOLED: "postgres://secret", NEON_BRANCH: "secret", CLERK_SECRET_KEY: "secret",
  });
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "LANG", "LC_ALL", "PATH", "SLOWLANE_WHOLEFILE_CONNECTION_URL", "SLOWLANE_WHOLEFILE_GRANT_PATH", "SLOWLANE_WHOLEFILE_NATIVE_MODE", "TEMP", "TMP", "TMPDIR"].sort());
  assert.equal(env.HOME, "/tmp/test-home");
  assert.equal(env.SLOWLANE_WHOLEFILE_CONNECTION_URL, "postgres://slowlane_test@127.0.0.1:55432/db");
  assert.equal(env.DATABASE_URL, undefined);
  const invocation = launcher.invocationFor({
    kind: "fixture", repo: "/fixed/repo", row: launcher.constants.TARGETS[0],
    grant: { runId: "run-test-0001" }, grantPath: "/private/grant.json",
  });
  assert.equal(invocation.connectionString, "postgres://slowlane_test@127.0.0.1:55432/slowlane_metadata_wholefile_20261026_01");
  assert.equal(invocation.argv[1], "run");
  assert.equal(invocation.argv.includes("--no-cache"), true);
  assert.equal(invocation.argv.includes("--no-file-parallelism"), true);
  assert.equal(invocation.argv.at(-1), "scripts/recovery/canonical-wholefile.postgres.integration.test.ts");
  const attestorInvocation = launcher.invocationFor({
    kind: "attestor", repo: "/fixed/attestor", row: launcher.constants.TARGETS[0],
    grant: { runId: "run-test-0001", outputRoot: "/fixed/attestor/out", checkpoint: "fresh-empty" }, grantPath: "/private/attestor.json",
  });
  assert.deepEqual(attestorInvocation.argv.slice(2), ["attest-readonly", "/private/attestor.json", attestorInvocation.connectionString]);
});

test("child timeout is bounded by the original grant envelope and signals only its process group", async () => {
  const parsed = launcher.validateGrantObject("fixture", fixtureGrant(), NOW);
  const timing = launcher.phaseTiming(parsed, NOW);
  assert.ok(timing.killAtEpochMs < timing.hardDeadlineEpochMs);
  assert.ok(timing.hardDeadlineEpochMs <= parsed.timestamps.cleanup);
  const sent = [];
  const child = new EventEmitter();
  child.pid = 765432;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const writer = () => ({ stream: new PassThrough(), counter: { bytes: 0, truncated: false, error: null } });
  const logWriters = { stdout: writer(), stderr: writer() };
  const startWall = Date.now();
  const startMono = Number(process.hrtime.bigint()) / 1e6;
  const shortTiming = {
    ...timing,
    killAtEpochMs: startWall + 70,
    hardDeadlineEpochMs: startWall + 220,
    killDeadlineMono: startMono + 70,
    hardDeadlineMono: startMono + 220,
  };
  const result = await launcher.superviseChild({ executable: "/pinned/node", argv: [], cwd: "/fixed" }, {}, shortTiming, "run-timeout-0001", {
    monoNow: () => Number(process.hrtime.bigint()) / 1e6,
    wallNow: () => startWall - 86_400_000,
    spawn: () => child,
    groupExists: () => false,
    signalGroup: (pid, signal) => { sent.push([pid, signal]); return true; },
    progress: () => {},
  }, logWriters);
  assert.equal(result.forcedTermination, true);
  assert.equal(result.exitObserved, false);
  assert.equal(result.groupDrained, true);
  assert.deepEqual(sent, [[765432, "SIGTERM"], [765432, "SIGKILL"]]);
});

test("artifact verification checks terminal hash crosslink, indexed bytes, and observed-only flags", async () => {
  const repo = tempRoot("artifact-repo");
  const phase = launcher.validateGrantObject("fixture", fixtureGrant(), NOW);
  phase.repo = repo;
  phase.grantPath = "/private/grant.json";
  phase.grantSha256 = HASH;
  const invocation = launcher.invocationFor(phase);
  const bundle = syntheticFixtureBundle(phase, invocation.artifactRoot);
  assert.equal(bundle.rows.length, 21);
  const terminalRow = bundle.rows.at(-1);
  assert.equal((await launcher.verifyArtifactIndex(phase, invocation)).terminalSha256, terminalRow.sha256);
  await assert.rejects(launcher.verifyArtifactIndex(phase, invocation, -1, () => 0), /envelope/);
  const tampered = { ...bundle.terminal, targetId: "candidate-02" };
  fs.writeFileSync(path.join(invocation.artifactRoot, "terminal.json"), Buffer.from(launcher.stable(tampered) + "\n"));
  await assert.rejects(launcher.verifyArtifactIndex(phase, invocation), /bytes differ|crosslink/);

  const missingPhase = { ...phase, grant: { ...phase.grant, runId: "run-missing-capture-0001" } };
  const missingInvocation = launcher.invocationFor(missingPhase);
  syntheticFixtureBundle(missingPhase, missingInvocation.artifactRoot, "before/catalog.json");
  await assert.rejects(launcher.verifyArtifactIndex(missingPhase, missingInvocation), /mandatory capture/);
});

test("mandatory artifact inventory covers the maximum 12-file construction", () => {
  const row = launcher.constants.TARGETS[11];
  const phase = { kind: "fixture", row, grant: { phase: "prefix-construction", constructionFileCount: 12 } };
  const paths = launcher.expectedPhaseArtifactPaths(phase);
  assert.equal(paths.length, 131);
  assert.equal(new Set(paths).size, 131);
  assert.ok(paths.includes("construction/file-0011/hashes.json"));
  assert.ok(paths.includes("construction/file-0011-receipt.json"));
  const attestor = launcher.expectedPhaseArtifactPaths({ kind: "attestor" });
  assert.equal(attestor.length, 11);
});

test("one fake fixture child can only produce observed-unreviewed process status", async () => {
  const repo = tempRoot("launch-repo");
  const grant = quickFixtureGrant("run-launch-0001");
  const written = writeGrant(repo, grant);
  const privateRoot = tempRoot("launch-private");
  let invocationSeen;
  const child = new EventEmitter();
  child.pid = 765433;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const result = await launcher.launchValidatedPhase({ type: "fixture", grantPath: written.file, expectedSha256: written.sha256 }, {
    sourceConfig: () => fixtureSourceConfig(repo),
    inspectSource: () => ({ repo, commit: grant.sourceCommit, sourceFiles: [], dependencyFiles: [] }),
    verifyNode: () => {},
    verifyPnpm: () => {},
    childEnvSource: { PATH: "/usr/bin:/bin", HOME: "/tmp/launcher-home", TMPDIR: "/tmp", LANG: "C", LC_ALL: "C" },
    privateRoot,
    uid: process.getuid(),
    progress: () => {},
    monoNow: () => Number(process.hrtime.bigint()) / 1e6,
    wallNow: () => Date.now(),
    groupExists: () => false,
    signalGroup: () => true,
    spawn: (_executable, argv, options) => {
      invocationSeen = { argv, options };
      setImmediate(() => {
        const artifacts = path.join(repo, "apps/web/scripts/recovery/.work/canonical-wholefile-evidence", grant.runId);
        syntheticFixtureBundle({
          kind: "fixture",
          row: launcher.constants.TARGETS[0],
          grant,
        }, artifacts);
        child.stdout.end();
        child.stderr.end();
        child.emit("close", 0, null);
      });
      return child;
    },
  });
  assert.equal(result.status, "observed-unreviewed");
  assert.equal(result.artifacts.terminal.rootRatified, false);
  assert.equal(result.artifacts.terminal.metadataAdmission, false);
  assert.equal(invocationSeen.options.detached, true);
  assert.equal(invocationSeen.options.env.DATABASE_URL, undefined);
  const processResult = JSON.parse(fs.readFileSync(result.resultPath, "utf8"));
  assert.equal(processResult.observedUnreviewedOnly, false);
  assert.equal(processResult.launcherStatus, "HOLD");
  assert.equal(processResult.unreviewedObservationAvailable, true);
  assert.equal(processResult.rootRatified, false);
  await assert.rejects(
    launcher.launchValidatedPhase({ type: "fixture", grantPath: written.file, expectedSha256: written.sha256 }, {
      sourceConfig: () => fixtureSourceConfig(repo),
      inspectSource: () => ({ repo, commit: grant.sourceCommit }),
      verifyNode: () => {},
      verifyPnpm: () => {},
      childEnvSource: { PATH: "/usr/bin:/bin", HOME: "/tmp/launcher-home" },
      privateRoot,
      uid: process.getuid(),
      spawn: () => { throw new Error("replayed run must not create a child"); },
      progress: () => {},
    }),
    /already revoked/,
  );
});

test("late nonzero child exit records HOLD without interpreting artifacts as success", async () => {
  const repo = tempRoot("late-failure-repo");
  const grant = quickFixtureGrant("run-late-failure-0001");
  const written = writeGrant(repo, grant);
  const child = new EventEmitter();
  child.pid = 765434;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const result = await launcher.launchValidatedPhase({ type: "fixture", grantPath: written.file, expectedSha256: written.sha256 }, {
    sourceConfig: () => fixtureSourceConfig(repo),
    inspectSource: () => ({ repo, commit: grant.sourceCommit }),
    verifyNode: () => {},
    verifyPnpm: () => {},
    childEnvSource: { PATH: "/usr/bin:/bin", HOME: "/tmp/launcher-home" },
    privateRoot: tempRoot("late-failure-private"),
    uid: process.getuid(),
    monoNow: () => Number(process.hrtime.bigint()) / 1e6,
    wallNow: () => Date.now(),
    groupExists: () => false,
    signalGroup: () => true,
    progress: () => {},
    spawn: () => {
      setTimeout(() => {
        child.stdout.end();
        child.stderr.end();
        child.emit("close", 23, null);
      }, 15);
      return child;
    },
  });
  assert.equal(result.status, "HOLD");
  assert.equal(result.failureCode, "child-failure-or-uncertain-drain");
  assert.equal(fs.existsSync(path.join(repo, "apps/web/scripts/recovery/.work/canonical-wholefile-evidence", grant.runId, "index.json")), false);
  assert.equal(JSON.parse(fs.readFileSync(result.resultPath, "utf8")).rootRatified, false);
});

test("bounded phase I/O checks expiry before dispatch and closes a handle returned after timeout", async () => {
  const startMono = Number(process.hrtime.bigint()) / 1e6;
  const startWall = Date.now();
  let dispatches = 0;
  await assert.rejects(launcher.boundedPhaseIO(() => { dispatches += 1; return Promise.resolve(); }, {
    hardDeadlineMono: startMono - 1, hardDeadlineEpochMs: startWall + 10_000,
  }, { monoNow: () => Number(process.hrtime.bigint()) / 1e6, wallNow: () => Date.now() }, "expired dispatch"), { code: "artifact-deadline" });
  assert.equal(dispatches, 0);

  let closed = false;
  const timing = {
    hardDeadlineMono: startMono + 20,
    hardDeadlineEpochMs: startWall + 20,
  };
  const work = launcher.boundedPhaseIO(() => new Promise((resolve) => setTimeout(() => resolve({ close: async () => { closed = true; } }), 45)), timing, {
    monoNow: () => Number(process.hrtime.bigint()) / 1e6,
    wallNow: () => Date.now(),
  }, "late open", (handle) => handle.close());
  await assert.rejects(work, { code: "artifact-deadline" });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(closed, true);
});

test("late writes and late acknowledgements cannot publish a success-labelled process result", async () => {
  const startMono = Number(process.hrtime.bigint()) / 1e6;
  const startWall = Date.now();
  let persisted = null;
  const timing = { hardDeadlineMono: startMono + 20, hardDeadlineEpochMs: startWall + 20 };
  const publication = launcher.processResultPublication({ launcherStatus: "observed-unreviewed", terminalSha256: HASH });
  const operation = launcher.boundedPhaseIO(() => new Promise((resolve) => setTimeout(() => {
    persisted = JSON.stringify(publication);
    resolve("write-ack");
  }, 45)), timing, { monoNow: () => Number(process.hrtime.bigint()) / 1e6, wallNow: () => Date.now() }, "late process-result write");
  await assert.rejects(operation, { code: "artifact-deadline" });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(persisted);
  assert.equal(JSON.parse(persisted).launcherStatus, "HOLD");
  assert.equal(JSON.parse(persisted).observedUnreviewedOnly, false);
  assert.equal(JSON.parse(persisted).unreviewedObservationAvailable, true);

  let clockExpired = false;
  const ackTiming = { hardDeadlineMono: startMono + 1_000, hardDeadlineEpochMs: startWall + 1_000 };
  await assert.rejects(launcher.boundedPhaseIO(() => Promise.resolve().then(() => {
    clockExpired = true;
    return 1;
  }), ackTiming, {
    monoNow: () => clockExpired ? ackTiming.hardDeadlineMono + 1 : Number(process.hrtime.bigint()) / 1e6,
    wallNow: () => Date.now(),
  }, "late acknowledgement"), { code: "artifact-deadline" });
});

test("log writer observes both error and delayed close before settling as HOLD", async () => {
  class FakeLogStream extends EventEmitter {
    constructor() { super(); this.writableFinished = false; this.closed = false; this.destroyed = false; }
    end() {
      setTimeout(() => {
        this.emit("error", Object.assign(new Error("injected async writer error"), { code: "EIO" }));
        setTimeout(() => { this.closed = true; this.emit("close"); }, 35);
      }, 5);
    }
    destroy() { this.destroyed = true; }
  }
  const stream = new FakeLogStream();
  const writer = { path: "/unused", stream, counter: { bytes: 0, truncated: false, error: null, sha256: null } };
  const startWall = Date.now();
  const startMono = Number(process.hrtime.bigint()) / 1e6;
  const startedAt = Date.now();
  const result = await launcher.finishLogWriter(writer, {
    hardDeadlineMono: startMono + 1_000,
    hardDeadlineEpochMs: startWall + 1_000,
  }, { monoNow: () => Number(process.hrtime.bigint()) / 1e6, wallNow: () => Date.now() }, "injected log");
  assert.equal(result.error, "EIO");
  assert.equal(stream.closed, true);
  assert.equal(stream.destroyed, true);
  assert.ok(Date.now() - startedAt >= 30, "error settlement must not stand in for the later close acknowledgement");
});

test("partial log setup expiry keeps a nonrejecting owner for the stdout error and close", async () => {
  class DelayedCloseStream extends EventEmitter {
    constructor() { super(); this.closed = false; this.destroyed = false; }
    destroy() {
      this.destroyed = true;
      setTimeout(() => this.emit("error", Object.assign(new Error("late stdout error"), { code: "EIO" })), 5);
      setTimeout(() => { this.closed = true; this.emit("close"); }, 35);
    }
  }
  const repo = tempRoot("partial-setup-repo");
  const written = writeGrant(repo, quickFixtureGrant("run-partial-log-setup-0001"));
  const phase = launcher.readGrantFile("fixture", written.file, written.sha256, fixtureSourceConfig(repo), Date.now());
  const privateRoot = tempRoot("partial-setup-private");
  const timing = launcher.phaseTiming(phase, Date.now());
  const startedMono = Number(process.hrtime.bigint()) / 1e6;
  timing.hardDeadlineMono = startedMono + 10_000;
  timing.hardDeadlineEpochMs = Date.now() + 10_000;
  let expired = false;
  const stream = new DelayedCloseStream();
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    await assert.rejects(launcher.prepareRun(phase, privateRoot, timing, {
      wallNow: () => Date.now(),
      monoNow: () => expired ? timing.hardDeadlineMono + 1 : Number(process.hrtime.bigint()) / 1e6,
      createLogWriter: async (filePath) => {
        if (path.basename(filePath) === "child.stderr.log") {
          expired = true;
          throw Object.assign(new Error("injected stderr setup failure after expiry"), { code: "artifact-deadline" });
        }
        return { path: filePath, stream, counter: { bytes: 0, truncated: false, error: null, sha256: null } };
      },
    }, Date.now(), process.getuid()), /injected stderr setup failure/);
    await new Promise((resolve) => setTimeout(resolve, 60));
  } finally {
    process.removeListener("unhandledRejection", onUnhandled);
  }
  assert.equal(stream.destroyed, true);
  assert.equal(stream.closed, true);
  assert.equal(stream.listenerCount("error"), 0);
  assert.deepEqual(unhandled, []);
});

test("missing PID and asynchronous spawn errors settle as bounded HOLD outcomes", async () => {
  async function runSpawnFailure(runId, pid, emitError) {
    const repo = tempRoot(runId + "-repo");
    const grant = quickFixtureGrant(runId);
    const written = writeGrant(repo, grant);
    const child = new EventEmitter();
    if (pid !== null) child.pid = pid;
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    const began = Date.now();
    const result = await launcher.launchValidatedPhase({ type: "fixture", grantPath: written.file, expectedSha256: written.sha256 }, {
      sourceConfig: () => fixtureSourceConfig(repo),
      inspectSource: () => ({ repo, commit: grant.sourceCommit }),
      verifyNode: () => {},
      verifyPnpm: () => {},
      childEnvSource: { PATH: "/usr/bin:/bin", HOME: "/tmp/launcher-home" },
      privateRoot: tempRoot(runId + "-private"),
      uid: process.getuid(),
      monoNow: () => Number(process.hrtime.bigint()) / 1e6,
      wallNow: () => Date.now(),
      groupExists: () => false,
      signalGroup: () => true,
      progress: () => {},
      spawn: () => {
        setTimeout(() => {
          if (emitError) child.emit("error", Object.assign(new Error("synthetic spawn error"), { code: "ENOENT" }));
          child.stdout.end();
          child.stderr.end();
          child.emit("close", emitError ? -2 : 0, null);
        }, 10);
        return child;
      },
    });
    assert.ok(Date.now() - began < 1_000);
    assert.equal(result.status, "HOLD");
    return result;
  }
  const missingPid = await runSpawnFailure("run-missing-pid-0001", null, false);
  assert.equal(missingPid.child.spawnError, "missing-pid");
  assert.equal(missingPid.child.groupDrained, false);
  const asyncError = await runSpawnFailure("run-async-error-0001", 765435, true);
  assert.equal(asyncError.child.spawnError, "ENOENT");
  assert.equal(asyncError.child.exitObserved, true);
});
