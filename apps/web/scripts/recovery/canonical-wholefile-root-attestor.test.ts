import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  ROOT_ATTESTOR_BASE_COMMIT,
  ROOT_ATTESTOR_HOST_SEMANTICS,
  ROOT_ATTESTOR_PLAN_SHA256,
  ROOT_ATTESTOR_PURPOSE,
  rootAttestorBuildIndex,
  rootAttestorHashForTests,
  rootAttestorHashRawBytesForTests,
  rootAttestorIsLoopbackSelector,
  rootAttestorP2CensusControl,
  rootAttestorProgramIsExplicit,
  rootAttestorRepoRootFromModule,
  rootAttestorRoutineClosureControl,
  rootAttestorTargetMapIsClosed,
  rootAttestorWriteDelayedArtifactForTests,
  rootAttestorSourcePinRows,
  rootAttestorProfileSqlForTests,
  observeRootAttestorSource,
  runRootReadOnlyAttestation,
  validateRootAttestorGrant,
  writeRootAttestorArtifactOnce,
} from "./canonical-wholefile-root-attestor";
import { WHOLEFILE_TARGETS } from "./canonical-wholefile-fixture";
import { SUPPLEMENTAL_CATALOG_SQL } from "./canonical-catalog-binding";

const tempRoots: string[] = [];
afterEach(() => {
  for (const root of tempRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const digest = (value: string) => rootAttestorHashForTests(value);
const iso = (offset: number) => new Date(Date.now() + offset).toISOString();
const BASE_TARGET = WHOLEFILE_TARGETS[0]!;

function syntheticGrant(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const sourceFiles = [
    { path: "apps/web/scripts/recovery/canonical-wholefile-root-attestor.ts", sha256: digest("owned implementation") },
    { path: "apps/web/scripts/recovery/canonical-wholefile-root-attestor.test.ts", sha256: digest("owned tests") },
  ];
  const source897Files = [
    { path: "apps/web/scripts/recovery/canonical-wholefile-fixture.ts", sha256: "0e2c772a5ac382b1142bbe12b2c7377d52bc8ba0e874a8016d401181e535f50d" },
    { path: "apps/web/scripts/recovery/canonical-wholefile-fixture.test.ts", sha256: "5e4c8cffad2fabcc1c30d1103357305751d6c78cb23d9eea923948a6d1c38cc5" },
    { path: "apps/web/scripts/recovery/canonical-wholefile.postgres.integration.test.ts", sha256: "aaa5dd8cb4c320c64d3c63b9489e5f9c69d92c5280a84b9d95b2b1d08d827257" },
    { path: "apps/web/scripts/recovery/vitest.canonical-wholefile.config.ts", sha256: "72eabd0350729bf25fe29dbcd120e25fb1d2f1d5ec87cea319719cf62a5dbc60" },
  ];
  const dependencyFiles = [...rootAttestorSourcePinRows()].sort((a, b) => a.path.localeCompare(b.path));
  const receiptSha = digest("synthetic receipt bytes");
  const grant = {
    protocol: 1,
    issuedBy: "root",
    purpose: ROOT_ATTESTOR_PURPOSE,
    runId: "synthetic-root-attest-001",
    issuedAt: iso(-1_000),
    expiresAt: iso(20_000),
    cleanupExpiresAt: iso(39_000),
    planSha256: ROOT_ATTESTOR_PLAN_SHA256,
    source897Commit: ROOT_ATTESTOR_BASE_COMMIT,
    sourceCommit: "a".repeat(40),
    sourceTreeSha256: digest("synthetic source tree"),
    sourceFiles,
    source897Files,
    dependencyFiles,
    runtime: {
      nodeVersion: "24.22.1", pnpmVersion: "12.14.0", postgresVersion: "3.4.9",
      drizzleKitVersion: "0.31.11", drizzleOrmVersion: "0.44.7",
      lockfileSha256: "3f7c6d67da7167c530b3a3e769bcd7c54e8ae84b21243bb4e876f5a55a20e3cd",
    },
    queryInventorySha256: digest("synthetic query inventory"),
    stageBRootReceiptSha256: receiptSha,
    checkpoint: "fresh-empty",
    target: {
      targetId: BASE_TARGET.targetId,
      databaseName: BASE_TARGET.databaseName,
      databaseOid: "780001",
      host: "127.0.0.1",
      port: 55432,
      role: "slowlane_test",
      databaseOwner: "slowlane_test",
      serverAddress: "172.17.0.2/32",
      serverPort: 5432,
      serverVersionNum: "180006",
      postmasterStart: "2026-10-28 07:29:37.219887+00",
      identityAttestationSha256: receiptSha,
      checkpointThroughOrdinal: -1,
      candidateOrdinal: 0,
      predecessorThroughOrdinal: -1,
      pgcryptoInstalledVersion: null,
      pgcryptoSchema: null,
      plpgsqlVersion: "1.0",
    },
    extensionProvenance: {
      extensionName: "pgcrypto", version: "1.4", schema: "public",
      extensionControlFileSha256: "5cf6178775bb21bad56de69d123c3d20414e508dc58317bde54178d8b656c902",
      installationScriptSha256: "60c2d513fcc633bf83c6f49707450b1200075c6ceaef9bf7fcba5d5577853797",
      binaryPackageSha256: "83752dd3762dc631703b33e14d4c09bead389992de0708cb59d76a6f5338e696",
      privilegeReviewId: "root-review-synthetic-001",
      privilegeProfile: {
        roleIsSuperuser: false, databaseCreate: true, extensionRequiresSuperuser: false,
        extensionTrusted: true, extensionRequires: [],
      },
    },
    receipts: {
      host: { path: "/synthetic/host.json", sha256: receiptSha, semanticsVersion: ROOT_ATTESTOR_HOST_SEMANTICS },
      identity: { path: "/synthetic/identity.json", sha256: receiptSha },
      stageB: { path: "/synthetic/stage-b.json", sha256: receiptSha },
      construction: null, trial: null, preparation: null,
    },
    outputRoot: "/synthetic/output",
    budgets: { connectMs: 1_000, lockMs: 500, statementMs: 2_000, captureMs: 10_000, artifactMs: 2_000, overallMs: 30_000, cleanupMs: 20_000 },
  };
  return { ...grant, ...overrides };
}

function fakeFactory(events: string[], fakeOptions: { serverAddress?: string; databaseName?: string; tableCount?: number; pgcryptoInstalledVersion?: string | null; applicationRoutine?: boolean; hangSql?: string; onCancel?: () => void; pidValue?: unknown; release?: () => Promise<void> | void; end?: (options?: { timeout?: number }) => Promise<void> | void } = {}) {
  const profile = rootAttestorProfileSqlForTests();
  const databaseName = fakeOptions.databaseName ?? BASE_TARGET.databaseName;
  const tableCount = fakeOptions.tableCount ?? 0;
  const tables = Array.from({ length: tableCount }, (_, index) => ({
    schema: "public",
    name: `prefix_table_${String(index).padStart(3, "0")}`,
    kind: "r",
  }));
  const server = {
    database_oid: "780001", database_name: databaseName, session_user: "slowlane_test",
    role: "slowlane_test", database_owner: "slowlane_test", server_address: fakeOptions.serverAddress ?? "172.17.0.2/32",
    server_port: 5432, server_version_num: "180006", postmaster_start: "2026-10-28 07:29:37.219887+00",
  };
  const result = (sql: string, _parameters: readonly unknown[] = []) => {
    events.push(sql.trim().replace(/\s+/g, " "));
    if (sql === profile.otherSessions) return [];
    if (sql.includes("pg_backend_pid()")) return [{ pid: fakeOptions.pidValue ?? 90421 }];
    if (sql === profile.identity) return [server];
    if (sql.includes("current_database() AS database_name") && !sql.includes("pg_postmaster_start_time")) {
      return [{
        database_oid: server.database_oid, database_name: server.database_name, session_user: server.session_user,
        role: server.role, database_owner: server.database_owner, server_address: server.server_address,
        server_port: server.server_port, server_version_num: server.server_version_num,
      }];
    }
    if (sql === profile.extensionAvailability) return [{ name: "pgcrypto", default_version: "1.4", installed_version: fakeOptions.pgcryptoInstalledVersion ?? null }];
    if (sql === profile.extensionPrivilege) return [{
      role_is_superuser: false, database_create: true, extension_requires_superuser: false,
      extension_trusted: true, extension_requires_json: "[]",
    }];
    if (sql === profile.extensions) return [
      { name: "plpgsql", version: "1.0", schema: "pg_catalog" },
      ...(fakeOptions.pgcryptoInstalledVersion ? [{ name: "pgcrypto", version: fakeOptions.pgcryptoInstalledVersion, schema: "public" }] : []),
    ];
    if (sql.includes("recovery:complete-catalog-v2:routines")) return fakeOptions.applicationRoutine ? [{
      routine_oid: "73002", schema: "public", name: "prefix_helper", kind: "f",
      identity_arguments: "", arguments_declaration: "", input_argument_count: 0, default_argument_count: 0,
      argument_defaults: null, argument_types: [], return_type: { schema: "pg_catalog", name: "int4", formatted: "integer" },
      returns_set: false, language: "sql", definition: "CREATE FUNCTION public.prefix_helper() RETURNS integer ...",
      source: "SELECT 1", volatility: "i", strict: false, security_definer: false, leakproof: false,
      parallel_safety: "u", cost: 100, estimated_rows: 0, owner: "slowlane_test", acl: null,
      configuration: null, coverage_gaps: [],
    }] : [];
    if (sql === profile.applicationTables) return tables;
    if (sql.startsWith("SELECT count(*)::text AS count FROM ")) return [{ count: "0" }];
    if (sql.includes("a.attnum AS ordinal") && sql.includes("c.relname AS name, c.relkind AS kind")) return tables.flatMap((table) => [{
      schema: table.schema, name: table.name, kind: table.kind, persistence: "p",
      row_security: false, force_row_security: false, ordinal: 1, column_name: "id",
      type: "integer", not_null: true, default_expr: null, identity_kind: "", generated_kind: "", collation: null,
    }]);
    if (sql === SUPPLEMENTAL_CATALOG_SQL.relations) return tables.map((table, index) => ({
      schema: table.schema, object_oid: String(81000 + index), name: table.name, kind: table.kind,
      persistence: "p", owner: "slowlane_test", acl: null, row_security: false,
      force_row_security: false, owner_reference: null,
    }));
    if (sql === SUPPLEMENTAL_CATALOG_SQL.namespaces) return [{ namespace_oid: "2200", name: "public", owner: "pg_database_owner", acl: null }];
    if (sql.includes("SELECT n.nspname AS name, pg_get_userbyid(n.nspowner) AS owner")) return [{ name: "public", owner: "pg_database_owner" }];
    if (sql.trim().startsWith("SELECT set_config")) return [{ set_config: "" }];
    return [];
  };
  return (_url: string, options: { max: 1; connect_timeout: number }) => {
    expect(options.max).toBe(1);
    return {
      reserve: async () => ({
        unsafe(sql: string, parameters?: readonly unknown[]) {
          if (sql === fakeOptions.hangSql) {
            const pending = new Promise<Array<Record<string, unknown>>>(() => undefined) as Promise<Array<Record<string, unknown>>> & { cancel?: () => void };
            pending.cancel = () => fakeOptions.onCancel?.();
            return pending;
          }
          const promise = Promise.resolve(result(sql, parameters)) as Promise<Array<Record<string, unknown>>> & { cancel?: () => void };
          promise.cancel = () => undefined;
          return promise;
        },
        release() { events.push("reserved.release"); return fakeOptions.release?.(); },
      }),
      async end(options?: { timeout?: number }) { events.push(`root.end:${options?.timeout}`); return fakeOptions.end?.(options); },
    };
  };
}

describe("independent whole-file root attestor", () => {
  it("keeps the exact 15-target map and explicit opt-in boundary", () => {
    expect(rootAttestorTargetMapIsClosed()).toBe(true);
    expect(WHOLEFILE_TARGETS).toHaveLength(15);
    expect(rootAttestorProgramIsExplicit(["node", "attestor.ts", "attest-readonly", "/grant.json", "postgres://x"])).toBe(true);
    expect(rootAttestorProgramIsExplicit(["node", "attestor.ts"])).toBe(false);
    expect(rootAttestorIsLoopbackSelector("postgres://slowlane_test@127.0.0.1:55432/slowlane_metadata_wholefile_20261026_00", "slowlane_metadata_wholefile_20261026_00")).toBe(true);
    expect(rootAttestorIsLoopbackSelector("postgres://slowlane_test@localhost:55432/slowlane_metadata_wholefile_20261026_00", "slowlane_metadata_wholefile_20261026_00")).toBe(false);
    const actualModule = fileURLToPath(import.meta.url);
    expect(rootAttestorRepoRootFromModule(actualModule)).toBe(process.cwd().replace(/\/apps\/web$/, ""));
    const rawGitBytes = Buffer.from("object bytes\n\n");
    expect(rootAttestorHashRawBytesForTests(rawGitBytes)).toBe(createHash("sha256").update(rawGitBytes).digest("hex"));
    expect(rootAttestorHashRawBytesForTests(rawGitBytes)).not.toBe(digest(rawGitBytes.toString("utf8").trimEnd()));
  });

  it("observes the exact clean reviewed source base and loaded dependency bytes", async () => {
    const repoRoot = process.cwd().replace(/\/apps\/web$/, "");
    const expectedCommit = execFileSync("git", ["-C", repoRoot, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    expect(ROOT_ATTESTOR_BASE_COMMIT).toBe("93cf8efb3c1892a53b012af33fe82cd9511b8ce2");
    const source = await observeRootAttestorSource({
      repoRoot,
      expectedCommit,
      deadlineAt: performance.now() + 30_000,
    });
    expect(source.commit).toBe(expectedCommit);
    expect(source.sourceFiles).toHaveLength(2);
    expect(source.source897Files).toEqual([
      { path: "apps/web/scripts/recovery/canonical-wholefile-fixture.ts", sha256: "0e2c772a5ac382b1142bbe12b2c7377d52bc8ba0e874a8016d401181e535f50d" },
      { path: "apps/web/scripts/recovery/canonical-wholefile-fixture.test.ts", sha256: "5e4c8cffad2fabcc1c30d1103357305751d6c78cb23d9eea923948a6d1c38cc5" },
      { path: "apps/web/scripts/recovery/canonical-wholefile.postgres.integration.test.ts", sha256: "aaa5dd8cb4c320c64d3c63b9489e5f9c69d92c5280a84b9d95b2b1d08d827257" },
      { path: "apps/web/scripts/recovery/vitest.canonical-wholefile.config.ts", sha256: "72eabd0350729bf25fe29dbcd120e25fb1d2f1d5ec87cea319719cf62a5dbc60" },
    ]);
    expect(source.dependencyFiles).toHaveLength(rootAttestorSourcePinRows().length);
    expect(source.queryInventorySha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects self-issued, wrong-target, expired, and altered checkpoint grants before any driver factory", () => {
    const grant = syntheticGrant();
    expect(() => validateRootAttestorGrant(grant)).not.toThrow();
    expect(() => validateRootAttestorGrant({ ...grant, issuedBy: "fixture" })).toThrow(/unknown or missing fields|issuer/);
    expect(() => validateRootAttestorGrant({ ...grant, target: { ...(grant.target as object), databaseName: "postgres" } })).toThrow(/target/);
    expect(() => validateRootAttestorGrant({ ...grant, target: { ...(grant.target as object), serverAddress: "172.17.0.2/33" } })).toThrow(/target/);
    expect(() => validateRootAttestorGrant({ ...grant, checkpoint: "post-rollback" })).toThrow(/target|receipt|checkpoint/);
    expect(() => validateRootAttestorGrant({ ...grant, expiresAt: iso(-10_000) })).toThrow(/valid|expired/);
    const wrongExtensionTarget = WHOLEFILE_TARGETS.find((row) => row.targetId === "control-pgcrypto-present-before-0009")!;
    const absenceGrant = {
      ...grant,
      checkpoint: "fresh-empty",
      target: {
        ...(grant.target as object),
        targetId: wrongExtensionTarget.targetId,
        databaseName: wrongExtensionTarget.databaseName,
        candidateOrdinal: 9,
        predecessorThroughOrdinal: 8,
        checkpointThroughOrdinal: -1,
        pgcryptoInstalledVersion: null,
        pgcryptoSchema: null,
      },
    };
    expect(() => validateRootAttestorGrant(absenceGrant)).not.toThrow();
    const constructedAbsenceGrant = {
      ...absenceGrant,
      checkpoint: "constructed-predecessor",
      target: { ...(absenceGrant.target as object), checkpointThroughOrdinal: 8 },
      receipts: {
        ...((absenceGrant as Record<string, unknown>).receipts as object),
        construction: { path: "/synthetic/construction.json", sha256: digest("construction receipt") },
      },
    };
    expect(() => validateRootAttestorGrant(constructedAbsenceGrant)).not.toThrow();
    const normalPgcryptoTarget = WHOLEFILE_TARGETS.find((row) => row.targetId === "candidate-10")!;
    expect(() => validateRootAttestorGrant({
      ...grant,
      checkpoint: "wrong-extension-precontrol",
      target: {
        ...(grant.target as object),
        targetId: normalPgcryptoTarget.targetId,
        databaseName: normalPgcryptoTarget.databaseName,
        candidateOrdinal: 10,
        predecessorThroughOrdinal: 9,
        checkpointThroughOrdinal: 9,
        pgcryptoInstalledVersion: "1.4",
        pgcryptoSchema: "public",
      },
      receipts: {
        ...(grant.receipts as object),
        construction: { path: "/synthetic/construction.json", sha256: digest("construction receipt") },
        preparation: { path: "/synthetic/preparation.json", sha256: digest("preparation receipt") },
      },
    })).toThrow(/wrong-extension checkpoint routed/);
  });

  it("accepts full cached 149/158 table census shapes and rejects census drift", () => {
    for (const control of ["cached-149", "cached-158"] as const) {
      const result = rootAttestorP2CensusControl(control);
      expect(result.accepted).toBe(true);
      expect(result.tableCount).toBe(control === "cached-149" ? 149 : 158);
      expect(result.generatedQueryCount).toBeLessThanOrEqual(512);
      expect(result.transcriptEventCount).toBeLessThanOrEqual(512 * 2 + 32);
    }
    for (const control of ["missing-table", "extra-table", "duplicate-column"] as const)
      expect(rootAttestorP2CensusControl(control).accepted).toBe(false);
  });

  it("accepts application routines outside extension membership and rejects dangling extension membership", () => {
    expect(rootAttestorRoutineClosureControl("application-routine")).toBe(true);
    expect(rootAttestorRoutineClosureControl("fresh-empty-application-routine")).toBe(false);
    expect(rootAttestorRoutineClosureControl("missing-extension-routine")).toBe(false);
  });

  it("executes the actual public collectors through one synthetic read-only reserved session", async () => {
    const events: string[] = [];
    const grant = syntheticGrant() as Parameters<typeof runRootReadOnlyAttestation>[0]["grant"];
    const result = await runRootReadOnlyAttestation({
      grant,
      connectionString: `postgres://slowlane_test@127.0.0.1:55432/${BASE_TARGET.databaseName}`,
      factory: fakeFactory(events),
    });
    expect(result.status).toBe("observed-unreviewed");
    expect(result.metadataAdmission).toBe(false);
    expect(result.rootRatified).toBe(false);
    expect(result.snapshot.identity.serverAddress).toBe("172.17.0.2/32");
    expect(result.snapshot.hashes.installationLedgerSha256).toBe(rootAttestorHashForTests(null));
    expect(result.snapshot.hashes.tablesSha256).toBe(rootAttestorHashForTests([]));
    expect(events.filter((sql) => sql === "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")).toHaveLength(1);
    expect(events.filter((sql) => sql === "ROLLBACK")).toHaveLength(1);
    expect(events.some((sql) => /^COMMIT\b|^(CREATE|ALTER|DROP|TRUNCATE|INSERT|UPDATE|DELETE)\b/i.test(sql))).toBe(false);
    expect(events.at(-2)).toMatch(/^root.end:/);
    expect(events.at(-1)).toBe("reserved.release");
  });

  it("captures a nonempty constructed prefix with a full 149-table P2/supplemental count census", async () => {
    const events: string[] = [];
    const target = WHOLEFILE_TARGETS.find((row) => row.targetId === "candidate-12")!;
    const base = syntheticGrant() as Record<string, unknown>;
    const grant = {
      ...base,
      checkpoint: "constructed-predecessor",
      target: {
        ...(base.target as object),
        targetId: target.targetId,
        databaseName: target.databaseName,
        candidateOrdinal: 12,
        predecessorThroughOrdinal: 11,
        checkpointThroughOrdinal: 11,
        pgcryptoInstalledVersion: "1.4",
        pgcryptoSchema: "public",
      },
      receipts: {
        ...(base.receipts as object),
        construction: { path: "/synthetic/construction.json", sha256: digest("construction receipt") },
      },
    } as Parameters<typeof runRootReadOnlyAttestation>[0]["grant"];
    const result = await runRootReadOnlyAttestation({
      grant,
      connectionString: `postgres://slowlane_test@127.0.0.1:55432/${target.databaseName}`,
      factory: fakeFactory(events, { databaseName: target.databaseName, tableCount: 149, pgcryptoInstalledVersion: "1.4", applicationRoutine: true }),
    });
    expect(result.status).toBe("observed-unreviewed");
    expect(result.snapshot.tables).toHaveLength(149);
    expect(result.snapshot.rowCounts).toHaveLength(149);
    expect(result.snapshot.rowCounts.every((row) => row.count === "0")).toBe(true);
    expect(events.filter((sql) => sql.startsWith("SELECT count(*)::text AS count FROM "))).toHaveLength(149);
    expect(result.state.operations.length).toBeLessThanOrEqual(512 * 2 + 32);
    expect(result.metadataAdmission).toBe(false);
    expect(result.rootRatified).toBe(false);
  });

  it("fails closed on a different live server identity before catalog collection", async () => {
    const events: string[] = [];
    const grant = syntheticGrant() as Parameters<typeof runRootReadOnlyAttestation>[0]["grant"];
    await expect(runRootReadOnlyAttestation({
      grant,
      connectionString: `postgres://slowlane_test@127.0.0.1:55432/${BASE_TARGET.databaseName}`,
      factory: fakeFactory(events, { serverAddress: "172.17.0.99/32" }),
    })).rejects.toThrow(/live target identity differs/);
    expect(events.some((sql) => sql.includes("pg_available_extensions"))).toBe(false);
    expect(events.some((sql) => /^(CREATE|ALTER|DROP|TRUNCATE|INSERT|UPDATE|DELETE|COMMIT)\b/i.test(sql))).toBe(false);
  });

  it("shuts down the acquired reserved session when the initial PID query is invalid", async () => {
    const events: string[] = [];
    const grant = syntheticGrant() as Parameters<typeof runRootReadOnlyAttestation>[0]["grant"];
    let caught: unknown;
    try {
      await runRootReadOnlyAttestation({
        grant,
        connectionString: `postgres://slowlane_test@127.0.0.1:55432/${BASE_TARGET.databaseName}`,
        factory: fakeFactory(events, { pidValue: 0 }),
      });
    } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    const state = (caught as { state?: { sessionShutdownAttempted: boolean; sessionShutdownAcknowledged: boolean } }).state;
    expect(state).toMatchObject({ sessionShutdownAttempted: true, sessionShutdownAcknowledged: true });
    expect(events).toContain("reserved.release");
    expect(events.at(-2)).toMatch(/^root.end:/);
    expect(events.at(-1)).toBe("reserved.release");
  });

  it("keeps a timed-out late reserve owned through its original release and shutdown acknowledgements", async () => {
    const events: string[] = [];
    const grant = syntheticGrant({
      budgets: { connectMs: 100, lockMs: 500, statementMs: 2_000, captureMs: 10_000, artifactMs: 2_000, overallMs: 30_000, cleanupMs: 20_000 },
    }) as Parameters<typeof runRootReadOnlyAttestation>[0]["grant"];
    let caught: unknown;
    try {
      await runRootReadOnlyAttestation({
        grant,
        connectionString: `postgres://slowlane_test@127.0.0.1:55432/${BASE_TARGET.databaseName}`,
        clock: () => performance.now(),
        factory: (_url, options) => {
          expect(options.max).toBe(1);
          return {
            reserve: () => new Promise((resolve) => setTimeout(() => resolve({
              unsafe: () => { throw new Error("late reserve must not dispatch SQL"); },
              release: () => { events.push("late.release.ack"); },
            }), 150)),
            async end() { events.push("root.end.ack"); },
          };
        },
      });
    } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    const state = (caught as { state?: { sessionShutdownAttempted: boolean; sessionShutdownAcknowledged: boolean } }).state;
    expect(state).toMatchObject({ sessionShutdownAttempted: true, sessionShutdownAcknowledged: true });
    expect(events).toEqual(["root.end.ack", "late.release.ack"]);
  });

  it("starts the one shared cleanup window at an early failure", async () => {
    const events: string[] = [];
    const grant = syntheticGrant() as Parameters<typeof runRootReadOnlyAttestation>[0]["grant"];
    let caught: unknown;
    try {
      await runRootReadOnlyAttestation({
        grant,
        connectionString: `postgres://slowlane_test@127.0.0.1:55432/${BASE_TARGET.databaseName}`,
        clock: () => 0,
        factory: fakeFactory(events, { serverAddress: "172.17.0.99/32" }),
      });
    } catch (error) { caught = error; }
    expect((caught as { state?: { cleanupDeadlineAt: number | null } }).state?.cleanupDeadlineAt).toBe(20_000);
    expect((caught as { state?: { sessionShutdownAcknowledged: boolean } }).state?.sessionShutdownAcknowledged).toBe(true);
  });

  it("bounds the snapshot artifact callback and completes only acknowledged cleanup", async () => {
    const events: string[] = [];
    const grant = syntheticGrant({
      budgets: { connectMs: 1_000, lockMs: 500, statementMs: 2_000, captureMs: 10_000, artifactMs: 1, overallMs: 30_000, cleanupMs: 20_000 },
    }) as Parameters<typeof runRootReadOnlyAttestation>[0]["grant"];
    let caught: unknown;
    try {
      await runRootReadOnlyAttestation({
        grant,
        connectionString: `postgres://slowlane_test@127.0.0.1:55432/${BASE_TARGET.databaseName}`,
        clock: () => performance.now(),
        factory: fakeFactory(events),
        onSnapshot: () => new Promise<void>(() => undefined),
      });
    } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    const state = (caught as { state?: { transactionBeginAcknowledged: boolean; rollbackAcknowledged: boolean; sessionShutdownAcknowledged: boolean } }).state;
    expect(state).toMatchObject({ transactionBeginAcknowledged: true, rollbackAcknowledged: true, sessionShutdownAcknowledged: true });
    expect(events.filter((event) => event === "ROLLBACK")).toHaveLength(1);
  });

  it("starts original client shutdown before a blocked reserved release and never re-credits it", async () => {
    const events: string[] = [];
    let monotonic = 0;
    let caught: unknown;
    const grant = syntheticGrant() as Parameters<typeof runRootReadOnlyAttestation>[0]["grant"];
    try {
      await runRootReadOnlyAttestation({
        grant,
        connectionString: `postgres://slowlane_test@127.0.0.1:55432/${BASE_TARGET.databaseName}`,
        clock: () => monotonic,
        factory: fakeFactory(events, {
          release: () => { monotonic = 20_000; return new Promise<void>(() => undefined); },
        }),
      });
    } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    const state = (caught as { state?: { sessionShutdownAttempted: boolean; sessionShutdownAcknowledged: boolean; cleanupDeadlineAt: number | null } }).state;
    expect(state).toMatchObject({ sessionShutdownAttempted: true, sessionShutdownAcknowledged: false, cleanupDeadlineAt: 20_000 });
    expect(events.findIndex((event) => event.startsWith("root.end:"))).toBeLessThan(events.indexOf("reserved.release"));
    expect(events.filter((event) => event.startsWith("root.end:"))).toHaveLength(1);
  });

  it("keeps cancellation, rollback, and original shutdown acknowledgements distinct on an unsettled query", async () => {
    const events: string[] = [];
    const grant = syntheticGrant({
      issuedAt: iso(-500),
      expiresAt: iso(400),
      cleanupExpiresAt: iso(20_300),
      budgets: { connectMs: 500, lockMs: 100, statementMs: 500, captureMs: 100, artifactMs: 100, overallMs: 1_000, cleanupMs: 20_000 },
    }) as Parameters<typeof runRootReadOnlyAttestation>[0]["grant"];
    let monotonic = 0;
    let cancelCount = 0;
    let caught: unknown;
    try {
      await runRootReadOnlyAttestation({
        grant,
        connectionString: `postgres://slowlane_test@127.0.0.1:55432/${BASE_TARGET.databaseName}`,
        clock: () => monotonic,
        factory: fakeFactory(events, {
          hangSql: rootAttestorProfileSqlForTests().otherSessions,
          onCancel: () => { cancelCount += 1; monotonic = 20_000; },
          end: () => new Promise<void>(() => undefined),
        }),
      });
    } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    const state = (caught as { state?: { transactionBeginAcknowledged: boolean; lastQuerySettled: boolean; rollbackAttempted: boolean; rollbackAcknowledged: boolean; sessionShutdownAttempted: boolean; sessionShutdownAcknowledged: boolean } }).state;
    expect(state).toMatchObject({
      transactionBeginAcknowledged: true,
      lastQuerySettled: false,
      rollbackAttempted: false,
      rollbackAcknowledged: false,
      sessionShutdownAttempted: true,
      sessionShutdownAcknowledged: false,
    });
    expect(cancelCount).toBe(1);
    expect(events).not.toContain("ROLLBACK");
    expect(events.some((event) => event.startsWith("root.end:"))).toBe(true);
  });

  it("persists write-once private JSON artifacts and indexes the exact terminal bytes", () => {
    const root = mkdtempSync(join(tmpdir(), "wholefile-root-attestor-"));
    chmodSync(root, 0o700);
    tempRoots.push(root);
    const path = join(root, "terminal.json");
    const sha256 = writeRootAttestorArtifactOnce(path, { status: "observed-unreviewed", rootRatified: false });
    expect(sha256).toBe(createHash("sha256").update(readFileSync(path)).digest("hex"));
    expect(() => writeRootAttestorArtifactOnce(path, { status: "overwrite" })).toThrow();
    const index = rootAttestorBuildIndex([], { path: "terminal.json", sha256, bytes: readFileSync(path).byteLength });
    expect(index).toMatchObject({ terminalSha256: sha256 });
    const indexPath = join(root, "index.json");
    const indexSha256 = writeRootAttestorArtifactOnce(indexPath, index);
    expect(indexSha256).toBe(createHash("sha256").update(readFileSync(indexPath)).digest("hex"));
    const persistedIndex = JSON.parse(readFileSync(indexPath, "utf8")) as { terminalSha256: string; artifacts: Array<{ path: string; sha256: string }> };
    expect(persistedIndex.terminalSha256).toBe(createHash("sha256").update(readFileSync(path)).digest("hex"));
    expect(persistedIndex.artifacts.find((row) => row.path === "terminal.json")?.sha256).toBe(sha256);
    expect(() => rootAttestorBuildIndex([{ path: "terminal.json", sha256, bytes: 1 }], { path: "terminal.json", sha256, bytes: 1 })).toThrow(/unique/);
    writeFileSync(path, "tampered terminal bytes\n", { mode: 0o600 });
    expect(createHash("sha256").update(readFileSync(path)).digest("hex")).not.toBe(persistedIndex.terminalSha256);
  });

  it("kills a stalled artifact writer within its shared deadline and cannot index a late acknowledgement", () => {
    const root = mkdtempSync(join(tmpdir(), "wholefile-root-artifact-deadline-"));
    chmodSync(root, 0o700);
    tempRoots.push(root);
    const path = join(root, "terminal.json");
    const budget = {
      deadlineAt: performance.now() + 50,
      clock: () => performance.now(),
      label: "synthetic shared artifact phase",
    };
    expect(() => rootAttestorWriteDelayedArtifactForTests(path, { status: "observed-unreviewed" }, budget, 1_000)).toThrow(/deadline expired|bounded child failed/);
    expect(existsSync(path)).toBe(false);
    expect(existsSync(join(root, "index.json"))).toBe(false);
    expect(() => writeRootAttestorArtifactOnce(join(root, "index.json"), { terminalSha256: "a".repeat(64) }, budget)).toThrow(/deadline expired/);
  });
});
