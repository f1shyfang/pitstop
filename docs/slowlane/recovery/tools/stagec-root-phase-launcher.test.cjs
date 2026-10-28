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

test("grant path, raw digest, private mode, and consumed runId are fail closed", () => {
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
  assert.throws(() => launcher.prepareRun(parsed, replayPrivateRoot, timing, NOW, process.getuid()), /already revoked/);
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
  }, { stdout: 1, stderr: 2 });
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
  fs.mkdirSync(invocation.artifactRoot, { recursive: true, mode: 0o700 });
  fs.chmodSync(invocation.artifactRoot, 0o700);
  const input = Buffer.from("synthetic pinned-phase artifact\n");
  writePrivate(path.join(invocation.artifactRoot, "inputs.json"), input);
  const earlier = [{ path: "inputs.json", sha256: launcher.hashBytes(input), bytes: input.length }];
  const terminal = {
    evidenceClassification: "observed-unreviewed", purpose: phase.grant.purpose, runId: phase.grant.runId, phase: phase.grant.phase,
    targetId: phase.row.targetId, targetDatabase: phase.row.databaseName, candidateOrdinal: phase.row.candidateOrdinal,
    predecessorThroughOrdinal: phase.row.predecessorThroughOrdinal,
    artifacts: earlier, rootRatified: false, metadataAdmission: false,
    canonicalFileDispatchCount: 1, canonicalSettlementAcknowledgements: 1, beginAcknowledged: true,
    commitAcknowledgements: 1, beginAcknowledgements: 1, rollbackAcknowledged: false, pendingOperationAtTerminal: false,
    discardAcknowledged: true, noCanonicalExecutionClaim: true, originalLedgerAdoption: false,
    runtimeManifestApproval: false, reviewId: null, reviewedBy: null,
    expectedSqlState22012Observed: false, pgcryptoAbsencePredicateReached: false,
  };
  const terminalBytes = Buffer.from(launcher.stable(terminal) + "\n");
  writePrivate(path.join(invocation.artifactRoot, "terminal.json"), terminalBytes);
  const terminalRow = { path: "terminal.json", sha256: launcher.hashBytes(terminalBytes), bytes: terminalBytes.length };
  const index = {
    evidenceClassification: "observed-unreviewed", includesIndexItself: false, files: [...earlier, terminalRow],
    terminalSha256: terminalRow.sha256, rootRatified: false, metadataAdmission: false,
  };
  writePrivate(path.join(invocation.artifactRoot, "index.json"), Buffer.from(launcher.stable(index) + "\n"));
  assert.equal((await launcher.verifyArtifactIndex(phase, invocation)).terminalSha256, terminalRow.sha256);
  await assert.rejects(launcher.verifyArtifactIndex(phase, invocation, -1, () => 0), /envelope/);
  const tampered = { ...terminal, targetId: "candidate-02" };
  fs.writeFileSync(path.join(invocation.artifactRoot, "terminal.json"), Buffer.from(launcher.stable(tampered) + "\n"));
  await assert.rejects(launcher.verifyArtifactIndex(phase, invocation), /bytes differ|crosslink/);
});

test("one fake fixture child can only produce observed-unreviewed process status", async () => {
  const repo = tempRoot("launch-repo");
  const grant = fixtureGrant({ runId: "run-launch-0001" }, Date.now());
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
        fs.mkdirSync(artifacts, { recursive: true, mode: 0o700 });
        fs.chmodSync(artifacts, 0o700);
        const input = Buffer.from("synthetic phase input\n");
        writePrivate(path.join(artifacts, "inputs.json"), input);
        const earlier = [{ path: "inputs.json", sha256: launcher.hashBytes(input), bytes: input.length }];
        const terminal = {
          evidenceClassification: "observed-unreviewed", purpose: grant.purpose, runId: grant.runId, phase: "prefix-construction",
          targetId: "candidate-01", targetDatabase: grant.target.databaseName, candidateOrdinal: 1,
          predecessorThroughOrdinal: 0,
          artifacts: earlier, rootRatified: false, metadataAdmission: false,
          canonicalFileDispatchCount: 1, canonicalSettlementAcknowledgements: 1, beginAcknowledged: true,
          commitAcknowledgements: 1, beginAcknowledgements: 1, rollbackAcknowledged: false, pendingOperationAtTerminal: false,
          discardAcknowledged: true, noCanonicalExecutionClaim: true, originalLedgerAdoption: false,
          runtimeManifestApproval: false, reviewId: null, reviewedBy: null,
          expectedSqlState22012Observed: false, pgcryptoAbsencePredicateReached: false,
        };
        const terminalBytes = Buffer.from(launcher.stable(terminal) + "\n");
        writePrivate(path.join(artifacts, "terminal.json"), terminalBytes);
        const terminalRow = { path: "terminal.json", sha256: launcher.hashBytes(terminalBytes), bytes: terminalBytes.length };
        const index = { evidenceClassification: "observed-unreviewed", includesIndexItself: false, files: [...earlier, terminalRow], terminalSha256: terminalRow.sha256, rootRatified: false, metadataAdmission: false };
        writePrivate(path.join(artifacts, "index.json"), Buffer.from(launcher.stable(index) + "\n"));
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
  assert.equal(processResult.observedUnreviewedOnly, true);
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
  const grant = fixtureGrant({ runId: "run-late-failure-0001" }, Date.now());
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
      setTimeout(() => child.emit("close", 23, null), 15);
      return child;
    },
  });
  assert.equal(result.status, "HOLD");
  assert.equal(result.failureCode, "child-failure-or-uncertain-drain");
  assert.equal(fs.existsSync(path.join(repo, "apps/web/scripts/recovery/.work/canonical-wholefile-evidence", grant.runId, "index.json")), false);
  assert.equal(JSON.parse(fs.readFileSync(result.resultPath, "utf8")).rootRatified, false);
});
