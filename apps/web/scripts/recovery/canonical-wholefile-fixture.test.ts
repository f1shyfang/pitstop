import { createRequire } from "node:module";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CANONICAL_FILE_MANIFEST,
  CANONICAL_MANIFEST_SHA256,
} from "./canonical-protocol";
import {
  assertWholefilePgcryptoPrivilege,
  evaluateWholefileCandidatePrecondition,
  installWholefileEgressGuard,
  isWholefileTargetUrlAllowed,
  observeWholefileSource,
  runWholefileAcquisitionPureControl,
  runWholefileArtifactPureControl,
  runWholefileControllerPureControl,
  runWholefileP2CensusPureControl,
  runWholefileReservedLifecyclePureControl,
  runWholefileSnapshotPureControl,
  validateWholefileGrant,
  verifyWholefileInputs,
  WHOLEFILE_BUDGET_CAPS,
  WHOLEFILE_CONSTRUCTION_PURPOSE,
  WHOLEFILE_FIXTURE_PLAN_SHA256,
  WHOLEFILE_INHERITED_INPUTS,
  WHOLEFILE_TARGETS,
  WHOLEFILE_TRIAL_PURPOSE,
  type WholefileControlGrant,
  type WholefilePrefixConstructionGrant,
  type WholefileRollbackGrant,
  wholefileTargetMapIsClosed,
} from "./canonical-wholefile-fixture";

const HASH = "a".repeat(64);

function constructionGrant(): WholefilePrefixConstructionGrant {
  const target = WHOLEFILE_TARGETS[0];
  if (!target) throw new Error("fixed candidate00 target is missing");
  return {
    protocol: 1,
    issuedBy: "root",
    runId: "pure-run-00000001",
    issuedAt: "2026-10-26T12:00:00.000Z",
    expiresAt: "2026-10-26T12:10:00.000Z",
    cleanupExpiresAt: "2026-10-26T12:10:20.000Z",
    planSha256: WHOLEFILE_FIXTURE_PLAN_SHA256,
    stageBRootReceiptSha256: HASH,
    sourceCommit: "a".repeat(40),
    sourceTreeSha256: HASH,
    sourceFiles: [],
    dependencyFiles: [],
    canonicalInputs: CANONICAL_FILE_MANIFEST.map((file, ordinal) => ({
      ordinal,
      filename: file.filename,
      sha256: file.sha256,
    })),
    inheritedInputs: WHOLEFILE_INHERITED_INPUTS.map((entry) => ({ ...entry })),
    canonicalManifestSha256: CANONICAL_MANIFEST_SHA256,
    unitCount: 63,
    unitInventorySha256:
      "938f2d27a72cde13e003c56ed19172118f2680d16b23fa7efc4263f54dad98af",
    runtime: {
      nodeVersion: "24.22.1",
      pnpmVersion: "12.14.0",
      postgresVersion: "3.4.9",
      drizzleKitVersion: "0.31.11",
      drizzleOrmVersion: "0.44.7",
      lockfileSha256: HASH,
    },
    budgets: {
      connectMs: WHOLEFILE_BUDGET_CAPS.connectMs,
      lockMs: WHOLEFILE_BUDGET_CAPS.lockMs,
      statementMs: WHOLEFILE_BUDGET_CAPS.statementMs,
      fileMs: WHOLEFILE_BUDGET_CAPS.fileMs,
      captureMs: WHOLEFILE_BUDGET_CAPS.captureMs,
      artifactMs: WHOLEFILE_BUDGET_CAPS.artifactMs,
      overallMs: WHOLEFILE_BUDGET_CAPS.constructionOverallMs,
      cleanupMs: WHOLEFILE_BUDGET_CAPS.cleanupMs,
    },
    target: {
      targetId: target.targetId,
      databaseName: target.databaseName,
      databaseOid: "16384",
      host: "127.0.0.1",
      port: 55432,
      role: "slowlane_test",
      databaseOwner: "slowlane_test",
      serverAddress: "172.17.0.2/32",
      serverPort: 5432,
      serverVersionNum: "180006",
      postmasterStart: "2026-10-26T00:00:00.000Z",
      identityAttestationSha256: HASH,
      predecessorThroughOrdinal: -1,
      baseline: {
        catalogSha256: HASH,
        supplementalSha256: HASH,
        relationshipsSha256: HASH,
        originalLedgerSha256: HASH,
        installationLedgerSha256: HASH,
        tablesSha256: HASH,
        rowCountsSha256: HASH,
        sequencesSha256: HASH,
      },
      pgcryptoInstalledVersion: null,
      pgcryptoSchema: null,
      plpgsqlVersion: "1.0",
    },
    extensionProvenance: {
      extensionName: "pgcrypto",
      version: "1.4",
      schema: "public",
      extensionControlFileSha256: HASH,
      installationScriptSha256: HASH,
      binaryPackageSha256: HASH,
      privilegeReviewId: "root-review-0000001",
      privilegeProfile: {
        roleIsSuperuser: false,
        databaseCreate: true,
        extensionRequiresSuperuser: false,
        extensionTrusted: true,
        extensionRequires: [],
      },
    },
    allowedPhases: ["prefix-construction"],
    purpose: WHOLEFILE_CONSTRUCTION_PURPOSE,
    phase: "prefix-construction",
    targetKind: "candidate",
    candidateOrdinal: 0,
    constructionFileCount: 0,
  };
}

function rollbackGrant(ordinal: number): WholefileRollbackGrant {
  const base = constructionGrant();
  const { constructionFileCount: _constructionFileCount, ...common } = base;
  const target = WHOLEFILE_TARGETS.find(
    (entry) => entry.kind === "candidate" && entry.candidateOrdinal === ordinal,
  );
  if (target?.kind !== "candidate")
    throw new Error(`fixed candidate${ordinal} target is missing`);
  const pgcryptoInstalledVersion = ordinal >= 10 ? "1.4" : null;
  return {
    ...common,
    purpose: WHOLEFILE_TRIAL_PURPOSE,
    phase: "rollback-observation",
    expiresAt: "2026-10-26T12:03:00.000Z",
    cleanupExpiresAt: "2026-10-26T12:03:20.000Z",
    targetKind: "candidate",
    candidateOrdinal: ordinal,
    constructionReceiptSha256: HASH,
    allowedPhases: ["rollback-observation"],
    target: {
      ...base.target,
      targetId: target.targetId,
      databaseName: target.databaseName,
      predecessorThroughOrdinal: target.predecessorThroughOrdinal,
      pgcryptoInstalledVersion,
      pgcryptoSchema: pgcryptoInstalledVersion === null ? null : "public",
    },
    budgets: {
      ...base.budgets,
      overallMs: WHOLEFILE_BUDGET_CAPS.trialOverallMs,
    },
  };
}

function controlGrant(
  controlKind: "post-file-error-0002" | "pgcrypto-present-before-0009",
): WholefileControlGrant {
  const base = constructionGrant();
  const target = WHOLEFILE_TARGETS.find(
    (entry) => entry.kind === "control" && entry.controlKind === controlKind,
  );
  if (target?.kind !== "control")
    throw new Error(`fixed ${controlKind} target is missing`);
  const extensionPresent = controlKind === "pgcrypto-present-before-0009";
  const { constructionFileCount: _constructionFileCount, ...common } = base;
  return {
    ...common,
    purpose: "slowlane-metadata-wholefile-negative-control",
    phase: "negative-control",
    expiresAt: "2026-10-26T12:03:00.000Z",
    cleanupExpiresAt: "2026-10-26T12:03:20.000Z",
    targetKind: "control",
    controlKind,
    candidateOrdinal: target.candidateOrdinal,
    constructionReceiptSha256: HASH,
    controlPreparationReceiptSha256: extensionPresent ? HASH : null,
    allowedPhases: ["negative-control"],
    target: {
      ...base.target,
      targetId: target.targetId,
      databaseName: target.databaseName,
      predecessorThroughOrdinal: target.predecessorThroughOrdinal,
      pgcryptoInstalledVersion: extensionPresent ? "1.4" : null,
      pgcryptoSchema: extensionPresent ? "public" : null,
    },
    budgets: {
      ...base.budgets,
      overallMs: WHOLEFILE_BUDGET_CAPS.trialOverallMs,
    },
  };
}

function controlConstructionGrant(
  controlKind: "post-file-error-0002" | "pgcrypto-present-before-0009",
): WholefilePrefixConstructionGrant {
  const base = constructionGrant();
  const target = WHOLEFILE_TARGETS.find(
    (entry) => entry.kind === "control" && entry.controlKind === controlKind,
  );
  if (target?.kind !== "control")
    throw new Error(`fixed ${controlKind} construction target is missing`);
  return {
    ...base,
    targetKind: "control",
    controlKind,
    candidateOrdinal: target.candidateOrdinal,
    constructionFileCount: target.constructionFileCount,
    target: {
      ...base.target,
      targetId: target.targetId,
      databaseName: target.databaseName,
      predecessorThroughOrdinal: target.predecessorThroughOrdinal,
      pgcryptoInstalledVersion: null,
      pgcryptoSchema: null,
    },
  };
}

describe("whole-file bounded fixture controls", () => {
  it("observes only this clean committed four-file source candidate and its reviewed dependencies", async () => {
    const repoRoot = resolve(process.cwd(), "../..");
    const observed = await observeWholefileSource({
      repoRoot,
      webRoot: process.cwd(),
    });
    expect(observed.commit).toMatch(/^[a-f0-9]{40}$/);
    expect(observed.sourceFiles.map(({ path }) => path)).toEqual([
      "apps/web/scripts/recovery/canonical-wholefile-fixture.ts",
      "apps/web/scripts/recovery/canonical-wholefile-fixture.test.ts",
      "apps/web/scripts/recovery/canonical-wholefile.postgres.integration.test.ts",
      "apps/web/scripts/recovery/vitest.canonical-wholefile.config.ts",
    ]);
    expect(observed.dependencyFiles.length).toBeGreaterThan(
      WHOLEFILE_INHERITED_INPUTS.length,
    );
    expect(observed.runtime.commit).toBe(observed.commit);
  });

  it("verifies all 13 canonical bytes, inherited metadata hashes, and the 63-unit provenance inventory", async () => {
    const verified = await verifyWholefileInputs(process.cwd());
    expect(verified.canonicalInputHashes).toHaveLength(13);
    expect(verified.canonicalInputHashes).toEqual(
      CANONICAL_FILE_MANIFEST.map((file, ordinal) => ({
        ordinal,
        filename: file.filename,
        sha256: file.sha256,
      })),
    );
    expect(verified.unitCount).toBe(63);
    expect(verified.unitInventorySha256).toBe(
      "938f2d27a72cde13e003c56ed19172118f2680d16b23fa7efc4263f54dad98af",
    );
  });

  it("keeps the exact finite target set and denies cross-target URL selection", () => {
    expect(wholefileTargetMapIsClosed()).toBe(true);
    expect(WHOLEFILE_TARGETS).toHaveLength(15);
    expect(
      isWholefileTargetUrlAllowed({
        targetId: "candidate-00",
        connectionString:
          "postgres://slowlane_test@127.0.0.1:55432/slowlane_metadata_wholefile_20261026_00",
      }),
    ).toBe(true);
    expect(
      isWholefileTargetUrlAllowed({
        targetId: "candidate-00",
        connectionString:
          "postgres://slowlane_test@127.0.0.1:55432/slowlane_metadata_wholefile_20261026_01",
      }),
    ).toBe(false);
    expect(
      isWholefileTargetUrlAllowed({
        targetId: "candidate-00",
        connectionString:
          "postgres://slowlane_test:secret@127.0.0.1:55432/slowlane_metadata_wholefile_20261026_00",
      }),
    ).toBe(false);
    expect(
      isWholefileTargetUrlAllowed({
        targetId: "candidate-00",
        connectionString:
          "postgres://slowlane_test@127.0.0.1:55432/slowlane_metadata_wholefile_20261026_00?sslmode=require",
      }),
    ).toBe(false);
  });

  it("rejects altered purpose, mapping, source authority and unbounded budgets before a client exists", () => {
    const valid = constructionGrant();
    expect(() =>
      validateWholefileGrant(valid, Date.parse("2026-10-26T12:00:00Z")),
    ).not.toThrow();
    expect(() =>
      validateWholefileGrant(
        { ...valid, purpose: "slowlane-metadata-installer" },
        Date.parse("2026-10-26T12:00:00Z"),
      ),
    ).toThrow(/purpose/);
    expect(() =>
      validateWholefileGrant(
        { ...valid, candidateOrdinal: 2 },
        Date.parse("2026-10-26T12:00:00Z"),
      ),
    ).toThrow(/phase\/count|target/);
    expect(() =>
      validateWholefileGrant(
        { ...valid, budgets: { ...valid.budgets, overallMs: 600_001 } },
        Date.parse("2026-10-26T12:00:00Z"),
      ),
    ).toThrow(/budget/);
    expect(() =>
      validateWholefileGrant(
        { ...valid, stageBRootReceiptSha256: "not-a-root-receipt" },
        Date.parse("2026-10-26T12:00:00Z"),
      ),
    ).toThrow(/Stage B/);
  });

  it("validates fixed positive candidates and the candidate10 pgcrypto predecessor", () => {
    expect(() =>
      validateWholefileGrant(
        rollbackGrant(9),
        Date.parse("2026-10-26T12:00:00Z"),
      ),
    ).not.toThrow();
    expect(() =>
      validateWholefileGrant(
        rollbackGrant(10),
        Date.parse("2026-10-26T12:00:00Z"),
      ),
    ).not.toThrow();
    const wrong = rollbackGrant(10);
    wrong.target.pgcryptoInstalledVersion = null;
    wrong.target.pgcryptoSchema = null;
    expect(() =>
      validateWholefileGrant(wrong, Date.parse("2026-10-26T12:00:00Z")),
    ).toThrow(/phase-specific fixed profile/);
  });

  it("binds all 13 positive phase grants and both control grants to exact fixed targets", () => {
    expect(
      WHOLEFILE_TARGETS.filter((target) => target.kind === "candidate").map(
        ({
          targetId,
          databaseName,
          candidateOrdinal,
          predecessorThroughOrdinal,
        }) => ({
          targetId,
          databaseName,
          candidateOrdinal,
          predecessorThroughOrdinal,
        }),
      ),
    ).toEqual(
      Array.from({ length: 13 }, (_, candidateOrdinal) => ({
        targetId: `candidate-${String(candidateOrdinal).padStart(2, "0")}`,
        databaseName: `slowlane_metadata_wholefile_20261026_${String(candidateOrdinal).padStart(2, "0")}`,
        candidateOrdinal,
        predecessorThroughOrdinal: candidateOrdinal - 1,
      })),
    );
    for (let ordinal = 0; ordinal <= 12; ordinal += 1) {
      const positive = rollbackGrant(ordinal);
      expect(() =>
        validateWholefileGrant(positive, Date.parse("2026-10-26T12:00:00Z")),
      ).not.toThrow();
      const prefix = constructionGrant();
      const target = WHOLEFILE_TARGETS[ordinal];
      if (target?.kind !== "candidate")
        throw new Error(`fixed candidate ${ordinal} is missing`);
      prefix.candidateOrdinal = ordinal;
      prefix.constructionFileCount = ordinal;
      prefix.target = {
        ...prefix.target,
        targetId: target.targetId,
        databaseName: target.databaseName,
        predecessorThroughOrdinal: target.predecessorThroughOrdinal,
      };
      expect(() =>
        validateWholefileGrant(prefix, Date.parse("2026-10-26T12:00:00Z")),
      ).not.toThrow();
    }
    for (const kind of [
      "post-file-error-0002",
      "pgcrypto-present-before-0009",
    ] as const) {
      const construction = controlConstructionGrant(kind);
      expect(() =>
        validateWholefileGrant(
          construction,
          Date.parse("2026-10-26T12:00:00Z"),
        ),
      ).not.toThrow();
      const preprepared = controlConstructionGrant(kind);
      preprepared.target.pgcryptoInstalledVersion = "1.4";
      preprepared.target.pgcryptoSchema = "public";
      expect(() =>
        validateWholefileGrant(preprepared, Date.parse("2026-10-26T12:00:00Z")),
      ).toThrow(/phase-specific fixed profile/);
      const control = controlGrant(kind);
      expect(() =>
        validateWholefileGrant(control, Date.parse("2026-10-26T12:00:00Z")),
      ).not.toThrow();
      const wrongPurpose = { ...control, purpose: WHOLEFILE_TRIAL_PURPOSE };
      expect(() =>
        validateWholefileGrant(
          wrongPurpose,
          Date.parse("2026-10-26T12:00:00Z"),
        ),
      ).toThrow(/unknown or missing fields/);
    }
  });

  it("requires the fixed extension provenance and exact phase expiry", () => {
    const valid = constructionGrant();
    expect(() =>
      validateWholefileGrant(valid, Date.parse("2026-10-26T12:00:00Z")),
    ).not.toThrow();
    const expired = constructionGrant();
    expired.expiresAt = "2026-10-26T12:00:00.000Z";
    expect(() =>
      validateWholefileGrant(expired, Date.parse("2026-10-26T12:00:00Z")),
    ).toThrow(/expired/);
    const extension = constructionGrant();
    extension.extensionProvenance.binaryPackageSha256 = "missing";
    expect(() =>
      validateWholefileGrant(extension, Date.parse("2026-10-26T12:00:00Z")),
    ).toThrow(/provenance/);
    const control = controlGrant("pgcrypto-present-before-0009");
    control.controlPreparationReceiptSha256 = null;
    expect(() =>
      validateWholefileGrant(control, Date.parse("2026-10-26T12:00:00Z")),
    ).toThrow(/preparation/);
  });

  it("executes shared construction and rollback orchestration with whole-file 0002 bytes", async () => {
    const construction = await runWholefileControllerPureControl(
      "construction-0002-single-dispatch",
    );
    expect(construction.hold, JSON.stringify(construction)).toBe(false);
    expect(construction.wholefileSqlDispatches).toBe(1);
    expect(construction.unitCount).toBe(51);
    expect(construction.commitAcknowledgements).toBe(1);
    expect(construction.calls).toContainEqual({
      sql: "COMMIT",
      parameters: [],
    });

    const expired = await runWholefileControllerPureControl(
      "construction-deadline-before-commit",
    );
    expect(expired.hold).toBe(true);
    expect(expired.wholefileSqlDispatches).toBe(1);
    expect(expired.commitAcknowledgements).toBe(0);
    expect(expired.calls).not.toContainEqual({ sql: "COMMIT", parameters: [] });

    const errorControl = await runWholefileControllerPureControl(
      "rollback-0002-error-control",
    );
    expect(errorControl.wholefileSqlDispatches).toBe(1);
    expect(errorControl.expectedError).toBe(true);
    expect(errorControl.inTransactionCaptured).toBe(true);
    expect(errorControl.afterRollbackCaptured).toBe(true);
    expect(errorControl.rollbackAcknowledged).toBe(true);
    expect(errorControl.commitAcknowledgements).toBe(0);
    expect(errorControl.discardAcknowledged).toBe(true);
    expect(errorControl.calls).toContainEqual({
      sql: "SELECT 1 / 0 AS stage_c_expected_error",
      parameters: [],
    });

    const wrongProfile = await runWholefileControllerPureControl(
      "wrong-profile-before-begin",
    );
    expect(wrongProfile.calls).toEqual([]);
    expect(wrongProfile.beginAcknowledged).toBe(false);
    expect(wrongProfile.dispatchCount).toBe(0);
  });

  it("fails closed on a mismatched target, nonempty table, or sequence coverage", () => {
    expect(runWholefileSnapshotPureControl("same-target-match").hold).toBe(
      false,
    );
    for (const control of [
      "same-target-mismatch",
      "nonempty-table",
      "sequence-present",
      "identity-default-present",
      "original-ledger-present",
    ] as const)
      expect(runWholefileSnapshotPureControl(control).hold).toBe(true);
  });

  it("maps the cached P2 schema/name column rows to the ordinary-table census", () => {
    expect(runWholefileP2CensusPureControl("cached-shape-match")).toMatchObject({
      hold: false,
      syntheticTestOnly: true,
    });
    for (const control of ["missing-table", "extra-table", "duplicate-column"] as const)
      expect(runWholefileP2CensusPureControl(control)).toMatchObject({
        hold: true,
        syntheticTestOnly: true,
      });
  });

  it("cross-links the persisted terminal bytes from the write-once artifact index", async () => {
    const valid = await runWholefileArtifactPureControl(
      "terminal-index-crosslink",
    );
    expect(valid.crosslinkValid).toBe(true);
    expect(valid.syntheticTestOnly).toBe(true);
    const tampered = await runWholefileArtifactPureControl(
      "terminal-index-tamper",
    );
    expect(tampered.crosslinkValid).toBe(false);
  });

  it("uses the same exact 0009 absence predicate for the fixed wrong-profile control", () => {
    expect(evaluateWholefileCandidatePrecondition(9, null)).toEqual({
      ready: true,
    });
    expect(evaluateWholefileCandidatePrecondition(9, "1.4")).toEqual({
      ready: false,
      code: "pgcrypto-must-be-absent-before-0009",
      observedVersion: "1.4",
    });
    for (const ordinal of [0, 1, 8, 10, 11, 12])
      expect(evaluateWholefileCandidatePrecondition(ordinal, "1.4")).toEqual({
        ready: true,
      });
  });

  it("requires the live role privilege profile before the sole extension-creating file", () => {
    expect(() =>
      assertWholefilePgcryptoPrivilege({
        roleIsSuperuser: false,
        databaseCreate: true,
        pgcryptoRequiresSuperuser: false,
        pgcryptoTrusted: true,
      }),
    ).not.toThrow();
    expect(() =>
      assertWholefilePgcryptoPrivilege({
        roleIsSuperuser: false,
        databaseCreate: false,
        pgcryptoRequiresSuperuser: false,
        pgcryptoTrusted: true,
      }),
    ).toThrow(/cannot create/);
    expect(() =>
      assertWholefilePgcryptoPrivilege({
        roleIsSuperuser: false,
        databaseCreate: true,
        pgcryptoRequiresSuperuser: true,
        pgcryptoTrusted: false,
      }),
    ).toThrow(/cannot create/);
  });

  it("rejects an expired deadline before dispatching boundary SQL", async () => {
    const result = await runWholefileControllerPureControl(
      "deadline-before-dispatch",
    );
    expect(result.calls).toEqual([]);
  });

  it("rejects overlapping work on the one reserved session and still observes the first settlement", async () => {
    const result = await runWholefileControllerPureControl("overlap-rejected");
    expect(result.overlapRejected).toBe(true);
    expect(result.calls).toHaveLength(1);
    expect(result.pendingAfterSettlement).toBe(false);
  });

  it("forwards one whole SQL string unchanged, including every literal breakpoint marker", async () => {
    const result = await runWholefileControllerPureControl(
      "wholefile-exact-string",
    );
    const calls = result.calls as Array<{
      sql: string;
      parameters: readonly unknown[];
    }>;
    const exactSql =
      "CREATE TABLE pure_control (id int);\n--> statement-breakpoint\nCREATE INDEX pure_control_id ON pure_control (id);";
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ sql: exactSql, parameters: [] });
    expect(result.dispatchCount).toBe(1);
    expect(
      (result.events as Array<Record<string, unknown>>).filter(
        (event) => event.event === "wholefile-settlement-acknowledged",
      ),
    ).toHaveLength(1);
  });

  it("records actual rollback/discard acknowledgements and refuses reuse after close", async () => {
    const result =
      await runWholefileControllerPureControl("rollback-and-close");
    const calls = result.calls as Array<{ sql: string }>;
    expect(calls.map((call) => call.sql)).toContain("BEGIN");
    expect(calls.map((call) => call.sql)).toContain("ROLLBACK");
    expect(result.rollbackAcknowledged).toBe(true);
    expect(result.discardAcknowledged).toBe(true);
    expect(result.state).toBe("discarded");
  });

  it("never retries a rollback whose original acknowledgement was lost", async () => {
    const result = await runWholefileControllerPureControl("rollback-lost-ack");
    const calls = result.calls as Array<{ sql: string }>;
    expect(calls.filter((call) => call.sql === "ROLLBACK")).toHaveLength(1);
    expect(result.rollbackAttempted).toBe(true);
    expect(result.rollbackAcknowledged).toBe(false);
    expect(result.discardAcknowledged).toBe(true);
    expect(
      (result.events as Array<Record<string, unknown>>).some(
        (event) => event.event === "rollback-outcome-uncertain",
      ),
    ).toBe(true);
  });

  it("does not convert a rejected original discard into a later no-op acknowledgement", async () => {
    const result = await runWholefileControllerPureControl(
      "failed-discard-latched",
    );
    expect(result.discardCalls).toBe(1);
    expect(result.discardAcknowledged).toBe(false);
  });

  it("shuts down after bounded drain expires while retaining the unacknowledged query state", async () => {
    const result = await runWholefileControllerPureControl(
      "cancel-drain-shutdown",
    );
    expect(result.cancelCalls).toBe(1);
    expect(result.discardCalls).toBe(1);
    expect(result.discardAcknowledged).toBe(true);
    expect(result.pendingAfterShutdown).toBe(true);
    expect(result.state).toBe("discarded");
  });

  it("bounds acquisition and postgres-js shutdown against the original absolute cleanup deadline", async () => {
    const partlyConsumed = await runWholefileAcquisitionPureControl(
      "partly-consumed-cleanup",
    );
    expect(partlyConsumed.discardAcknowledged).toBe(true);
    expect(partlyConsumed.shutdownCalls).toBe(1);
    expect(partlyConsumed.withinOriginalCleanup).toBe(true);
    expect(partlyConsumed.shutdownTimeoutSeconds).toBeLessThan(0.5);

    const delayedShutdown = await runWholefileAcquisitionPureControl(
      "delayed-shutdown-ack",
    );
    expect(delayedShutdown.timedOut).toBe(true);
    expect(delayedShutdown.acknowledgedAtDeadline).toBe(false);
    expect(delayedShutdown.retryRejectedBeforeLateSettlement).toBe(true);
    expect(delayedShutdown.lateRetryRejected).toBe(true);
    expect(delayedShutdown.acknowledgedAfterLateSettlement).toBe(false);
    expect(delayedShutdown.shutdownCalls).toBe(1);
    expect(delayedShutdown.shutdownTimeoutSeconds).toBeLessThan(0.5);

    const controllerWindow = await runWholefileAcquisitionPureControl(
      "valid-controller-window-after-acquisition-cleanup",
    );
    expect(controllerWindow.acquisitionDeadlinePassed).toBe(true);
    expect(controllerWindow.discardAcknowledged).toBe(true);
    expect(controllerWindow.shutdownCalls).toBe(1);
    expect(controllerWindow.withinOriginalControllerWindow).toBe(true);
    expect(controllerWindow.shutdownTimeoutSeconds).toBeLessThan(0.5);

    const lateReservation = await runWholefileAcquisitionPureControl(
      "acquisition-timeout-late-reservation",
    );
    expect(lateReservation.acquisitionRejected).toBe(true);
    expect(lateReservation.cleanupAcknowledged).toBe(true);
    expect(lateReservation.releaseCalls).toBe(1);
    expect(lateReservation.shutdownCalls).toBe(1);
    expect(lateReservation.shutdownTimeoutSeconds).toBeLessThan(0.3);

    const lostShutdown = await runWholefileAcquisitionPureControl(
      "acquisition-timeout-delayed-shutdown",
    );
    expect(lostShutdown.acquisitionRejected).toBe(true);
    expect(lostShutdown.cleanupAcknowledged).toBe(false);
    expect(lostShutdown.errorName).toBe("AggregateError");
    expect(lostShutdown.shutdownCalls).toBe(1);
    expect(lostShutdown.shutdownTimeoutSeconds).toBeLessThan(1);
  });

  it("releases a reserved handle only after a controller and adapter prove known idle", async () => {
    for (const control of ["fresh-idle", "timely-commit", "timely-rollback"] as const) {
      const result = await runWholefileReservedLifecyclePureControl(control);
      expect(result.releaseCalls).toBe(1);
      expect(result.endCalls).toBe(1);
      expect(result.endTimeoutSeconds).toBeGreaterThan(0);
      expect(result.discardAcknowledged).toBe(true);
      const lifecycle = result.finalLifecycle as {
        discardProof: { safeToRelease: boolean; transactionOutcome: string; boundaryOutcomeUncertain: boolean; adapterCurrentAtDiscard: boolean };
        reservedReleaseAcknowledged: boolean;
        clientEndAcknowledged: boolean;
        events: Array<{ event: string }>;
      };
      expect(lifecycle.discardProof).toMatchObject({
        safeToRelease: true,
        transactionOutcome: "known-idle",
        boundaryOutcomeUncertain: false,
        adapterCurrentAtDiscard: false,
      });
      expect(lifecycle.reservedReleaseAcknowledged).toBe(true);
      expect(lifecycle.clientEndAcknowledged).toBe(true);
      expect(lifecycle.events.map(({ event }) => event)).toContain("reserved-handle-release-acknowledged");
      expect(lifecycle.events.map(({ event }) => event)).toContain("client-end-acknowledged");
      const events = result.events as string[];
      expect(events.indexOf("reserved-release-attempted")).toBeLessThan(events.indexOf("client-end-attempted"));
    }

    for (const control of ["begin-rejected", "begin-lost-ack", "open-transaction", "rollback-rejected", "commit-uncertain", "pending-query"] as const) {
      const result = await runWholefileReservedLifecyclePureControl(control);
      expect(result.releaseCalls).toBe(0);
      expect(result.endCalls).toBe(1);
      expect(result.endTimeoutSeconds).toBe(0);
      const lifecycle = result.finalLifecycle as {
        discardProof: { safeToRelease: boolean; transactionOutcome: string; boundaryOutcomeUncertain: boolean; controllerCurrent: boolean; controllerBusy: boolean };
        reservedReleaseAttempted: boolean;
        clientEndTimeoutSeconds: number | null;
      };
      expect(lifecycle.discardProof.safeToRelease).toBe(false);
      expect(lifecycle.reservedReleaseAttempted).toBe(false);
      expect(lifecycle.clientEndTimeoutSeconds).toBe(0);
      if (control === "begin-rejected") {
        expect(lifecycle.discardProof.controllerCurrent).toBe(false);
        expect(lifecycle.discardProof.boundaryOutcomeUncertain).toBe(true);
      }
      if (control === "open-transaction")
        expect(lifecycle.discardProof.transactionOutcome).toBe("open");
      if (control === "rollback-rejected" || control === "commit-uncertain" || control === "begin-rejected")
        expect(lifecycle.discardProof.transactionOutcome).toBe("uncertain");
      if (control === "pending-query" || control === "begin-lost-ack")
        expect(lifecycle.discardProof.controllerBusy || lifecycle.discardProof.controllerCurrent).toBe(true);
    }
  });

  it("starts original client shutdown despite release failure and never launders late acknowledgements", async () => {
    const releaseThrows = await runWholefileReservedLifecyclePureControl("release-throws");
    expect(releaseThrows.releaseCalls).toBe(1);
    expect(releaseThrows.endCalls).toBe(1);
    expect(releaseThrows.discardAcknowledged).toBe(false);
    expect((releaseThrows.events as string[]).indexOf("client-end-attempted")).toBeGreaterThan((releaseThrows.events as string[]).indexOf("reserved-release-attempted"));
    expect((releaseThrows.finalLifecycle as { clientEndAcknowledged: boolean }).clientEndAcknowledged).toBe(true);

    const releaseStalls = await runWholefileReservedLifecyclePureControl("release-stalls");
    expect(releaseStalls.releaseCalls).toBe(1);
    expect(releaseStalls.endCalls).toBe(1);
    expect(releaseStalls.discardAcknowledged).toBe(false);
    expect((releaseStalls.finalLifecycle as { clientEndAcknowledged: boolean }).clientEndAcknowledged).toBe(true);

    const endRejected = await runWholefileReservedLifecyclePureControl("end-rejected");
    expect(endRejected.releaseCalls).toBe(1);
    expect(endRejected.endCalls).toBe(1);
    expect(endRejected.discardAcknowledged).toBe(false);
    expect((endRejected.finalLifecycle as { clientEndError: { message: string } }).clientEndError.message).toMatch(/client end failure/);

    for (const control of ["end-late", "retry-after-late-end"] as const) {
      const result = await runWholefileReservedLifecyclePureControl(control);
      expect(result.releaseCalls).toBe(1);
      expect(result.endCalls).toBe(1);
      expect(result.discardAcknowledged).toBe(false);
      expect((result.finalLifecycle as { clientEndAcknowledged: boolean; clientEndLateAcknowledgedAt: number | null }).clientEndAcknowledged).toBe(false);
      expect((result.finalLifecycle as { clientEndLateAcknowledgedAt: number | null }).clientEndLateAcknowledgedAt).not.toBeNull();
      if (control === "retry-after-late-end") expect(result.retryRejected).toBe(true);
    }

    const partlyConsumed = await runWholefileReservedLifecyclePureControl("partly-consumed-cleanup");
    expect(partlyConsumed.releaseCalls).toBe(1);
    expect(partlyConsumed.endCalls).toBe(1);
    expect(partlyConsumed.discardAcknowledged).toBe(true);
    expect((partlyConsumed.finalLifecycle as { discardProof: { safeToRelease: boolean } }).discardProof.safeToRelease).toBe(true);
  });

  it("blocks non-target socket and fetch attempts, counts them, and restores exact descriptors", async () => {
    const require = createRequire(import.meta.url);
    const net = require("node:net") as {
      connect: (...args: unknown[]) => unknown;
    };
    const fetchBefore = Object.getOwnPropertyDescriptor(globalThis, "fetch");
    const netBefore = Object.getOwnPropertyDescriptor(net, "connect");
    const guard = installWholefileEgressGuard();
    try {
      expect(() => net.connect(5432, "example.invalid")).toThrow(/literal 127/);
      await expect(globalThis.fetch("https://example.invalid")).rejects.toThrow(
        /forbidden/,
      );
      expect(guard.socketAttempts()).toBe(1);
      expect(guard.targetConnectCalls()).toBe(0);
      expect(guard.fetchAttempts()).toBe(1);
    } finally {
      guard.restore();
    }
    expect(Object.getOwnPropertyDescriptor(globalThis, "fetch")).toEqual(
      fetchBefore,
    );
    expect(Object.getOwnPropertyDescriptor(net, "connect")).toEqual(netBefore);
  });
});
