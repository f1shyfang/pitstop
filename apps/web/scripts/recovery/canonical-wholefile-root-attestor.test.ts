import { createHash } from "node:crypto";
import { mkdtempSync, chmodSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ROOT_ATTESTOR_BASE_COMMIT,
  ROOT_ATTESTOR_HOST_SEMANTICS,
  ROOT_ATTESTOR_PLAN_SHA256,
  ROOT_ATTESTOR_PURPOSE,
  rootAttestorBuildIndex,
  rootAttestorHashForTests,
  rootAttestorIsLoopbackSelector,
  rootAttestorProgramIsExplicit,
  rootAttestorTargetMapIsClosed,
  rootAttestorSourcePinRows,
  rootAttestorProfileSqlForTests,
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
    { path: "apps/web/scripts/recovery/canonical-wholefile-fixture.ts", sha256: "b1cdd5764eeaa89961212f2313f0e7241ae6d49cd54b6ceb6e0f814ad46a5336" },
    { path: "apps/web/scripts/recovery/canonical-wholefile-fixture.test.ts", sha256: "0dd7e63a9ae7d37b6d488047364389ae071b55dc6efa098e04648b2197306daa" },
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

function fakeFactory(events: string[], fakeOptions: { serverAddress?: string; hangSql?: string; onCancel?: () => void } = {}) {
  const profile = rootAttestorProfileSqlForTests();
  const server = {
    database_oid: "780001", database_name: BASE_TARGET.databaseName, session_user: "slowlane_test",
    role: "slowlane_test", database_owner: "slowlane_test", server_address: fakeOptions.serverAddress ?? "172.17.0.2/32",
    server_port: 5432, server_version_num: "180006", postmaster_start: "2026-10-28 07:29:37.219887+00",
  };
  const result = (sql: string, _parameters: readonly unknown[] = []) => {
    events.push(sql.trim().replace(/\s+/g, " "));
    if (sql === profile.otherSessions) return [];
    if (sql.includes("pg_backend_pid()")) return [{ pid: 90421 }];
    if (sql === profile.identity) return [server];
    if (sql.includes("current_database() AS database_name") && !sql.includes("pg_postmaster_start_time")) {
      return [{
        database_oid: server.database_oid, database_name: server.database_name, session_user: server.session_user,
        role: server.role, database_owner: server.database_owner, server_address: server.server_address,
        server_port: server.server_port, server_version_num: server.server_version_num,
      }];
    }
    if (sql === profile.extensionAvailability) return [{ name: "pgcrypto", default_version: "1.4", installed_version: null }];
    if (sql === profile.extensionPrivilege) return [{
      role_is_superuser: false, database_create: true, extension_requires_superuser: false,
      extension_trusted: true, extension_requires_json: "[]",
    }];
    if (sql === profile.extensions) return [{ name: "plpgsql", version: "1.0", schema: "pg_catalog" }];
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
        release() { events.push("reserved.release"); },
      }),
      async end(options?: { timeout?: number }) { events.push(`root.end:${options?.timeout}`); },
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
  });

  it("rejects self-issued, wrong-target, expired, and altered checkpoint grants before any driver factory", () => {
    const grant = syntheticGrant();
    expect(() => validateRootAttestorGrant(grant)).not.toThrow();
    expect(() => validateRootAttestorGrant({ ...grant, issuedBy: "fixture" })).toThrow(/unknown or missing fields|issuer/);
    expect(() => validateRootAttestorGrant({ ...grant, target: { ...(grant.target as object), databaseName: "postgres" } })).toThrow(/target/);
    expect(() => validateRootAttestorGrant({ ...grant, target: { ...(grant.target as object), serverAddress: "172.17.0.2/33" } })).toThrow(/target/);
    expect(() => validateRootAttestorGrant({ ...grant, checkpoint: "post-rollback" })).toThrow(/target|receipt|checkpoint/);
    expect(() => validateRootAttestorGrant({ ...grant, expiresAt: iso(-10_000) })).toThrow(/valid|expired/);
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
    expect(events.at(-2)).toBe("reserved.release");
    expect(events.at(-1)).toMatch(/^root.end:/);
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
        factory: fakeFactory(events, { hangSql: rootAttestorProfileSqlForTests().otherSessions, onCancel: () => { cancelCount += 1; monotonic = 20_000; } }),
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
    expect(events.some((event) => event.startsWith("root.end:"))).toBe(false);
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
    expect(() => rootAttestorBuildIndex([{ path: "terminal.json", sha256, bytes: 1 }], { path: "terminal.json", sha256, bytes: 1 })).toThrow(/unique/);
  });
});
