"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const issuance = require("./stagec-root-issuance.cjs");

const HASH = "a".repeat(64);

function outerObservation(overrides = {}) {
  return {
    protocol: 1,
    issuedBy: "root",
    runId: "candidate-01-fresh-empty-root-20261028-abcd1234",
    type: "attestor",
    phase: "fresh-empty",
    targetId: "candidate-01",
    databaseOid: "411999",
    grantPath: "/workspace/frozen/grants/candidate-01-fresh-empty.json",
    grantSha256: HASH,
    returnedStatus: "observed-unreviewed",
    child: {
      exitObserved: true, exitCode: 0, signal: null, spawnError: null,
      forcedTermination: false, groupDrained: true, outputsDrained: true,
      outputError: null, stdoutError: null, stderrError: null,
    },
    launcherResult: {
      path: "/workspace/private/runs/run/process-result.json", sha256: HASH,
      launcherStatus: "HOLD", phaseStatus: "HOLD", observedUnreviewedOnly: false,
      unreviewedObservationAvailable: true, failureCode: null,
      artifactIndexSha256: HASH, terminalSha256: HASH, artifactCount: 11,
    },
    revocation: { path: "/workspace/private/revoked/run.json", sha256: HASH },
    artifacts: {
      root: "/workspace/source/.work/attestations/run",
      indexPath: "/workspace/source/.work/attestations/run/index.json", indexSha256: HASH,
      terminalPath: "/workspace/source/.work/attestations/run/terminal.json", terminalSha256: HASH,
    },
    logs: {
      stdout: { path: "/workspace/private/runs/run/child.stdout.log", sha256: HASH, bytes: 120, error: null },
      stderr: { path: "/workspace/private/runs/run/child.stderr.log", sha256: HASH, bytes: 0, error: null },
    },
    observedAt: "2026-10-28T12:00:00.000Z",
    ...overrides,
  };
}

test("CLI accepts one explicit remaining target and one allowed batch-one phase", () => {
  assert.deepEqual(issuance.parseCli(["create-target", "candidate-01"]), { command: "create-target", targetId: "candidate-01" });
  assert.deepEqual(issuance.parseCli(["issue-batch-one", "candidate-12", "constructed-predecessor"]), { command: "issue-batch-one", targetId: "candidate-12", phase: "constructed-predecessor" });
  for (const argv of [
    ["create-target", "candidate-00"],
    ["issue-batch-one", "candidate-01", "rollback-observation"],
    ["issue-batch-one", "candidate-01", "prefix-construction", "candidate-02"],
    ["issue-all"],
    ["create-target", "candidate-01", "--reset"],
  ]) assert.throws(() => issuance.parseCli(argv));
  assert.equal(issuance.constants.TARGETS.length, 14);
  assert.equal(issuance.constants.TARGETS.some((entry) => entry.targetId === "candidate-00"), false);
});

test("raw server CIDR identity is validated without rewriting it", () => {
  for (const value of ["172.17.0.2/32", "127.0.0.1/32", "2001:db8::1/128", "172.17.0.2"]) assert.equal(issuance.validRawInet(value), true);
  for (const value of ["172.17.0.2/33", "172.17.0.2/032", "172.17.0.2/32/1", "host.example", "", "127.0.0.1/-1"]) assert.equal(issuance.validRawInet(value), false);
  assert.equal(issuance.validRawInet("172.17.0.2/32") ? "172.17.0.2/32" : null, "172.17.0.2/32");
});

test("Root outer observation requires actual child exit, logs, revocation, and artifact references", () => {
  assert.doesNotThrow(() => issuance.exactObservation(outerObservation()));
  const mutations = [
    (value) => { value.returnedStatus = "HOLD"; },
    (value) => { value.child.exitCode = 1; },
    (value) => { value.child.groupDrained = false; },
    (value) => { value.launcherResult.failureCode = "forced-termination"; },
    (value) => { value.launcherResult.observedUnreviewedOnly = true; },
    (value) => { value.logs.stdout.error = "EIO"; },
    (value) => { delete value.revocation.sha256; },
    (value) => { value.artifacts.terminalSha256 = "bad"; },
    (value) => { value.databaseOid = "0"; },
    (value) => { value.observedAt = "yesterday"; },
  ];
  for (const mutate of mutations) {
    const value = structuredClone(outerObservation());
    mutate(value);
    assert.throws(() => issuance.exactObservation(value));
  }
  const statusOnly = { protocol: 1, issuedBy: "root", returnedStatus: "observed-unreviewed" };
  assert.throws(() => issuance.exactObservation(statusOnly));
});

test("target identity requires exact raw OID, server, owner, and PostgreSQL version", () => {
  const valid = {
    database_oid: "411999", database_name: "slowlane_metadata_wholefile_20261026_01",
    session_user: "slowlane_test", role: "slowlane_test", database_owner: "slowlane_test",
    server_address: "172.17.0.2/32", server_port: 5432, server_version_num: "180006",
    postmaster_start: "2026-10-28 07:29:37.219887+00",
  };
  assert.doesNotThrow(() => issuance.exactIdentityKeys(valid));
  for (const [key, value] of [["database_oid", "0"], ["server_address", "172.17.0.2/33"], ["server_port", 55432], ["server_version_num", 180006], ["database_owner", "postgres"]]) {
    const invalid = { ...valid, [key]: value };
    assert.throws(() => issuance.exactIdentityKeys(invalid));
  }
  assert.throws(() => issuance.exactIdentityKeys({ ...valid, extra: true }));
});

test("pinned external receipts and both raw batch-one templates remain source-bound", () => {
  const receipts = issuance.verifyExternalReceipts();
  assert.equal(receipts.host.sha256, "6f9071decfda5cf91f34fa5413d153e71d14274b09c58757be6dfb2bc11301d6");
  assert.equal(receipts.stageB.sha256, "061e3d54ebf46b423373cc1eef72e0d3447c5e49147bdb9d6329924052a0502a");
  assert.equal(issuance.readPinnedTemplate("fixture").sha256, "f6aa4032f0e3518d2da7bf19b02d7b8800f7ea6a3b6a6eec2373f5e5cddee558");
  assert.equal(issuance.readPinnedTemplate("attestor").sha256, "996dfa71515c8ae6364743be483e2de086d23d6fb9e95dda2095f372c04b59fc");
});

test("single-phase template clones rebind selected OID/source receipts and exact target profiles", () => {
  const target = issuance.targetFor("candidate-10");
  const identity = {
    database_oid: "411910", database_name: target.databaseName, session_user: "slowlane_test",
    role: "slowlane_test", database_owner: "slowlane_test", server_address: "172.17.0.2/32",
    server_port: 5432, server_version_num: "180006", postmaster_start: "2026-10-28 07:29:37.219887+00",
  };
  const identitySha = "b".repeat(64);
  const now = Date.now();
  const attestorTimes = { issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 90_000).toISOString(), cleanupExpiresAt: new Date(now + 110_000).toISOString() };
  const freshTemplate = issuance.readPinnedTemplate("attestor").template;
  const fresh = issuance.cloneFreshAttestorTemplate(target, { ...identity, path: "/workspace/private/candidate-10-identity.json" }, identitySha, "candidate-10-fresh-empty-root-20261028-abcdef01", attestorTimes, "fresh-empty", null, freshTemplate);
  assert.equal(fresh.target.targetId, target.targetId);
  assert.equal(fresh.target.databaseOid, identity.database_oid);
  assert.equal(fresh.target.candidateOrdinal, 10);
  assert.equal(fresh.target.checkpointThroughOrdinal, -1);
  assert.equal(fresh.target.pgcryptoInstalledVersion, null);
  assert.equal(fresh.receipts.identity.path, "/workspace/private/candidate-10-identity.json");
  assert.equal(fresh.receipts.identity.sha256, identitySha);
  assert.doesNotThrow(() => issuance.validateGrantObject("attestor", fresh, now, { attestorRepo: issuance.constants.ATTESTOR_REPO }));

  const predecessor = issuance.cloneFreshAttestorTemplate(target, { ...identity, path: "/workspace/private/candidate-10-identity.json" }, identitySha, "candidate-10-constructed-predecessor-root-20261028-abcdef02", attestorTimes, "constructed-predecessor", { path: "/workspace/evidence/construction/index.json", sha256: "c".repeat(64) }, freshTemplate);
  assert.equal(predecessor.target.checkpointThroughOrdinal, 9);
  assert.equal(predecessor.target.pgcryptoInstalledVersion, "1.4");
  assert.equal(predecessor.target.pgcryptoSchema, "public");
  assert.doesNotThrow(() => issuance.validateGrantObject("attestor", predecessor, now, { attestorRepo: issuance.constants.ATTESTOR_REPO }));

  const fixtureTarget = issuance.targetFor("candidate-12");
  const fixtureTemplate = issuance.readPinnedTemplate("fixture").template;
  const baseline = Object.fromEntries(["catalogSha256", "supplementalSha256", "relationshipsSha256", "originalLedgerSha256", "installationLedgerSha256", "tablesSha256", "rowCountsSha256", "sequencesSha256"].map((key) => [key, "d".repeat(64)]));
  const fixtureTimes = { ...attestorTimes, overallMs: 600_000 };
  const fixture = issuance.cloneFixtureConstructionTemplate(fixtureTarget, { ...identity, database_name: fixtureTarget.databaseName }, identitySha, baseline, "candidate-12-prefix-construction-root-20261028-abcdef03", fixtureTimes, fixtureTemplate);
  assert.equal(fixture.target.targetId, fixtureTarget.targetId);
  assert.equal(fixture.target.databaseOid, identity.database_oid);
  assert.equal(fixture.target.pgcryptoInstalledVersion, null);
  assert.equal(fixture.constructionFileCount, 12);
  assert.equal(fixture.controlKind, undefined);
  assert.deepEqual(fixture.target.baseline, baseline);
  assert.doesNotThrow(() => issuance.validateGrantObject("fixture", fixture, now));
  assert.throws(() => issuance.targetFor("candidate-00"));
});

test("bounded issuance I/O never dispatches after expiry and rejects late acknowledgement", async () => {
  const startMono = Number(process.hrtime.bigint()) / 1e6;
  const ctx = {
    startMono, startWall: Date.now(),
    workDeadlineMono: startMono - 1, cleanupDeadlineMono: startMono + 10_000,
    workDeadlineWall: Date.now() + 10_000, cleanupDeadlineWall: Date.now() + 20_000,
  };
  let dispatchCount = 0;
  await assert.rejects(issuance.bounded(() => { dispatchCount += 1; return Promise.resolve(); }, ctx, "expired"), { code: "deadline" });
  assert.equal(dispatchCount, 0);

  const baseMono = Number(process.hrtime.bigint()) / 1e6;
  const baseWall = Date.now();
  const lateCtx = { startMono: baseMono, startWall: baseWall, workDeadlineMono: baseMono + 15, cleanupDeadlineMono: baseMono + 50, workDeadlineWall: baseWall + 15, cleanupDeadlineWall: baseWall + 50 };
  let lateAcknowledged = false;
  const operation = issuance.bounded(() => new Promise((resolve) => setTimeout(() => { lateAcknowledged = true; resolve("late"); }, 40)), lateCtx, "late ack");
  await assert.rejects(operation, { code: "deadline" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(lateAcknowledged, true);
});

test("private stable JSON publication is write-once and refuses output escapes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "root-issuance-test-"));
  fs.chmodSync(root, 0o700);
  const output = path.join(root, "out");
  fs.mkdirSync(output, { mode: 0o700 });
  const startMono = Number(process.hrtime.bigint()) / 1e6;
  const startWall = Date.now();
  const ctx = { startMono, startWall, workDeadlineMono: startMono + 3_000, cleanupDeadlineMono: startMono + 5_000, workDeadlineWall: startWall + 3_000, cleanupDeadlineWall: startWall + 5_000 };
  try {
    const result = await issuance.persistPrivateJson(path.join(output, "identity.json"), { protocol: 1, note: "observed-unreviewed" }, output, ctx, "test receipt");
    assert.match(result.sha256, /^[a-f0-9]{64}$/);
    assert.equal(fs.statSync(result.path).mode & 0o777, 0o600);
    await assert.rejects(issuance.persistPrivateJson(result.path, { protocol: 1 }, output, ctx, "duplicate receipt"), /already exists/);
    await assert.rejects(issuance.persistPrivateJson(path.join(root, "escape.json"), { protocol: 1 }, output, ctx, "escaped receipt"), /directly inside/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
