import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  CancelableQuery,
  CanonicalSession,
  QueryResult,
} from "./canonical-driver";
import {
  type CanonicalGrant,
  canonicalGrantAllowedPaths,
} from "./canonical-grant";
import {
  type CanonicalCatalogBinding,
  type CanonicalInstallerConfig,
  type CompleteCatalogInventoryV2,
  createCanonicalAttemptReceipt,
  INSTALLER_BOOTSTRAP_DDL,
  INSTALLER_INFRASTRUCTURE_OBJECTS,
  runCanonicalInstaller,
  writeOnceCanonicalAttemptReceipt,
} from "./canonical-installer";
import {
  CANONICAL_FILE_MANIFEST,
  CANONICAL_MANIFEST_SHA256,
  type InstallationLedger,
  stableJson,
} from "./canonical-protocol";
import { RECOVERY_SOURCE, sha256 } from "./manifest";

const treeSha256 = "a".repeat(64);
const databaseName = "slowlane_master_test_20261026";
const role = "slowlane_test";
const host = "127.0.0.1";
const port = 55432;
const databaseIdentitySha256 = sha256(
  stableJson({
    databaseName,
    databaseOid: "16384",
    databaseOwner: role,
    role,
    host,
    port,
    serverVersionNum: "170006",
  }),
);
const receiptTempPaths: string[] = [];

afterEach(async () => {
  await Promise.all(
    receiptTempPaths
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

function grant(mode: CanonicalGrant["mode"] = "fresh"): CanonicalGrant {
  return {
    protocol: 1,
    grantId: "root-grant-test",
    issuedBy: "root",
    issuedAt: "2026-10-26T00:00:00.000Z",
    expiresAt: "2026-10-27T00:00:00.000Z",
    mode,
    source: {
      commit: RECOVERY_SOURCE,
      treeSha256,
      manifestSha256: CANONICAL_MANIFEST_SHA256,
      allowedPaths: [...canonicalGrantAllowedPaths()],
    },
    target: {
      databaseIdentitySha256,
      role,
      databaseName,
      host: `${host}:${port}`,
    },
    budgets: {
      connectMs: 2_000,
      lockMs: 1_000,
      statementMs: 10_000,
      inspectionMs: 5_000,
      fileMs: 60_000,
      runMs: 300_000,
      postFailureInspectionMs: 15_000,
      cleanupMs: 5_000,
    },
    adoptionAttestationSha256: null,
  };
}

function catalogBinding(
  onCapture?: (
    query: (
      sql: string,
      parameters?: readonly unknown[],
    ) => Promise<Array<Record<string, unknown>>>,
    captureIndex: number,
  ) => Promise<void>,
): CanonicalCatalogBinding {
  const inventory: CompleteCatalogInventoryV2 = {
    formatVersion: 2,
    sections: {
      schemas: [],
      routines: [],
      extensionMembership: [],
      triggers: [],
    },
  };
  let captureIndex = 0;
  return {
    async captureCompleteCatalog(query) {
      captureIndex += 1;
      await onCapture?.(query, captureIndex);
      return structuredClone(inventory);
    },
    assertCompleteCatalogV2(value) {
      if (value.formatVersion !== 2) throw new Error("missing V2 evidence");
    },
    assertCanonicalPrefix() {},
    assertInstallerInfrastructure() {},
    assertFreshTargetEmpty() {},
    assertCanonicalFileAdmissible() {},
  };
}

function fakeDatabase(failSql?: string) {
  const statements: string[] = [];
  let committed: InstallationLedger | null = null;
  let staged: InstallationLedger | null = null;
  let inTransaction = false;
  let discarded = 0;
  let released = 0;
  let closed = false;
  const session: CanonicalSession = {
    query(sql, parameters = []) {
      statements.push(sql);
      if (sql.includes("pg_backend_pid")) return rows([{ pid: 19191 }]);
      if (sql === "BEGIN") {
        if (inTransaction)
          return Promise.reject(new Error("nested BEGIN")) as CancelableQuery;
        inTransaction = true;
        staged = committed ? structuredClone(committed) : null;
        return rows();
      }
      if (sql === "COMMIT") {
        committed = staged;
        staged = null;
        inTransaction = false;
        return rows();
      }
      if (sql === "ROLLBACK") {
        staged = null;
        inTransaction = false;
        return rows();
      }
      if (sql.includes("current_database() AS database_name"))
        return rows([
          {
            database_oid: "16384",
            database_name: databaseName,
            database_owner: role,
            role_name: role,
            host,
            port,
            server_version_num: "170006",
          },
        ]);
      if (sql.includes("pg_try_advisory_lock"))
        return rows([{ acquired: true }]);
      if (sql.includes("pg_advisory_unlock")) return rows([{ released: true }]);
      if (sql.includes("pg_backend_pid")) return rows([{ pid: 19191 }]);
      if (sql.includes("clock_timestamp"))
        return rows([{ committed_at: "2026-10-26T12:00:00.000Z" }]);
      if (sql.startsWith("INSERT INTO slowlane_install.installations")) {
        const [
          installationId,
          manifestSha256,
          throughOrdinal,
          attestationSha256,
          originalLedgerSha256,
        ] = parameters;
        const target = inTransaction ? staged : committed;
        if (!target) {
          const origin = sql.includes("'fresh', -1")
            ? {
                kind: "fresh" as const,
                throughOrdinal: -1,
                attestationSha256: null,
                originalLedgerSha256: String(parameters[2]),
              }
            : {
                kind: "adopted-prefix" as const,
                throughOrdinal: Number(throughOrdinal),
                attestationSha256: String(attestationSha256),
                originalLedgerSha256: String(originalLedgerSha256),
              };
          const created: InstallationLedger = {
            installationId: String(installationId),
            manifestSha256: String(manifestSha256),
            origin,
            executions: [],
          };
          if (inTransaction) staged = created;
          else committed = created;
        }
        return rows([{ installation_id: installationId }]);
      }
      if (sql.startsWith("INSERT INTO slowlane_install.executions")) {
        const [
          installationId,
          ordinal,
          filename,
          fileSha256,
          previousExecutionSha256,
          executionSha256,
          backendPid,
          committedAt,
        ] = parameters;
        if (!inTransaction || !staged)
          return Promise.reject(
            new Error("execution row outside transaction"),
          ) as CancelableQuery;
        staged.executions.push({
          installationId: String(installationId),
          ordinal: Number(ordinal),
          filename: String(filename),
          fileSha256: String(fileSha256),
          previousExecutionSha256:
            previousExecutionSha256 == null
              ? null
              : String(previousExecutionSha256),
          executionSha256: String(executionSha256),
          backendPid: Number(backendPid),
          committedAt: String(committedAt),
        });
        return rows([{ execution_sha256: executionSha256 }]);
      }
      if (failSql && sql === failSql)
        return Promise.reject(
          new Error("injected canonical SQL failure"),
        ) as CancelableQuery;
      return rows();
    },
    async release() {
      if (!closed) {
        closed = true;
        released += 1;
      }
    },
    async discard() {
      if (!closed) {
        closed = true;
        discarded += 1;
      }
    },
    cancelCurrent() {},
  };
  function rows(result: QueryResult = []): CancelableQuery {
    return Promise.resolve(result) as CancelableQuery;
  }
  return {
    session,
    statements,
    ledger: () => (inTransaction ? staged : committed),
    counts: () => ({ released, discarded }),
  };
}

function config(
  db: ReturnType<typeof fakeDatabase>,
  requested: CanonicalGrant["mode"] = "fresh",
): CanonicalInstallerConfig {
  const currentGrant = grant(requested);
  return {
    mode: requested as CanonicalInstallerConfig["mode"],
    grant: currentGrant,
    grantExpectation: {
      grantSha256: sha256(stableJson(currentGrant)),
      sourceCommit: RECOVERY_SOURCE,
      sourceTreeSha256: treeSha256,
      mode: requested,
      databaseIdentitySha256,
      now: Date.parse("2026-10-26T12:00:00.000Z"),
    },
    webRoot: resolve(import.meta.dirname, "../.."),
    installationId: "installer-test-run",
    session: db.session,
    catalog: catalogBinding(),
    budgets: {
      connectMs: 2_000,
      lockMs: 1_000,
      statementMs: 10_000,
      inspectionMs: 5_000,
      fileMs: 60_000,
      runMs: 300_000,
      postFailureInspectionMs: 15_000,
      cleanupMs: 5_000,
    },
    databaseIdentitySha256,
    readInstallationLedger: async () => db.ledger(),
    readOriginalLedger: async () => ({
      schemaSha256: "f".repeat(64),
      rows: [],
    }),
  };
}

describe("canonical installation state machine", () => {
  it("fails closed before session activity when complete P2 catalog proof is missing", async () => {
    const db = fakeDatabase();
    const input = config(db);
    input.catalog = null;
    await expect(runCanonicalInstaller(input)).rejects.toThrow(
      /complete P2 CatalogInventoryV2 binding is absent/,
    );
    expect(db.statements).toEqual([]);
  });

  it("executes the 13-file ordinal chain with one explicit transaction and row per committed file", async () => {
    const db = fakeDatabase();
    const result = await runCanonicalInstaller(config(db));
    expect(result.status).toBe("committed");
    expect(result.throughOrdinal).toBe(12);
    expect(result.executionCount).toBe(13);
    expect(db.ledger()?.executions.map((row) => row.ordinal)).toEqual(
      Array.from({ length: 13 }, (_, index) => index),
    );
    expect(db.statements.filter((sql) => sql === "BEGIN")).toHaveLength(15); // bootstrap, origin, and 13 per-file transactions
    expect(db.statements.filter((sql) => sql === "COMMIT")).toHaveLength(15);
    expect(
      INSTALLER_BOOTSTRAP_DDL.every((statement) =>
        db.statements.includes(statement),
      ),
    ).toBe(true);
    expect(
      db.statements.filter((sql) =>
        sql.startsWith("INSERT INTO slowlane_install.executions"),
      ),
    ).toHaveLength(13);
    const canonicalSql = await Promise.all(
      CANONICAL_FILE_MANIFEST.map(({ filename }) =>
        readFile(resolve(config(db).webRoot, "drizzle", filename), "utf8"),
      ),
    );
    expect(canonicalSql.every((sql) => db.statements.includes(sql))).toBe(true);
    expect(
      db.statements.some((sql) => sql.includes("__drizzle_migrations")),
    ).toBe(false);
    expect(INSTALLER_INFRASTRUCTURE_OBJECTS).toContain(
      "trigger:slowlane_install.executions_immutable",
    );
    expect(db.counts().released).toBe(1);
  });

  it("rolls back a failed canonical file and preserves only the earlier committed prefix", async () => {
    const webRoot = resolve(import.meta.dirname, "../..");
    const failSql = await readFile(
      resolve(webRoot, "drizzle/0001_sudden_salo.sql"),
      "utf8",
    );
    const db = fakeDatabase(failSql);
    await expect(runCanonicalInstaller(config(db))).rejects.toThrow(
      /injected canonical SQL failure/,
    );
    expect(db.ledger()?.executions.map((row) => row.ordinal)).toEqual([0]);
    expect(db.statements.filter((sql) => sql === failSql)).toHaveLength(1);
    expect(db.statements.at(-1)).toBe(
      "SELECT pg_advisory_unlock(hashtextextended($1, 0)) AS released",
    );
    expect(db.counts().released).toBe(1);
  });

  it("holds on original Drizzle schema or row drift after a partial run", async () => {
    const webRoot = resolve(import.meta.dirname, "../..");
    const failSql = await readFile(
      resolve(webRoot, `drizzle/${CANONICAL_FILE_MANIFEST[2].filename}`),
      "utf8",
    );
    const db = fakeDatabase(failSql);
    await expect(runCanonicalInstaller(config(db))).rejects.toThrow(
      /injected canonical SQL failure/,
    );
    const statementCount = db.statements.length;
    const resumed = config(db, "resume");
    resumed.readOriginalLedger = async () => ({
      schemaSha256: "e".repeat(64),
      rows: [],
    });
    await expect(runCanonicalInstaller(resumed)).rejects.toThrow(
      /schema or rows drifted from immutable origin evidence/,
    );
    expect(
      db.statements
        .slice(statementCount)
        .some((sql) =>
          sql.startsWith("INSERT INTO slowlane_install.executions"),
        ),
    ).toBe(false);
  });

  it("rechecks immutable original-ledger evidence on an already-current rerun", async () => {
    const db = fakeDatabase();
    await runCanonicalInstaller(config(db));
    const rerun = config(db, "resume");
    rerun.readOriginalLedger = async () => ({
      schemaSha256: "e".repeat(64),
      rows: [],
    });
    await expect(runCanonicalInstaller(rerun)).rejects.toThrow(
      /schema or rows drifted from immutable origin evidence/,
    );
  });

  it("bounds the entire catalog capture and dispatches no query after cumulative expiry", async () => {
    const db = fakeDatabase();
    let now = performance.now();
    const input = config(db);
    input.clock = () => now;
    input.budgets.inspectionMs = 100;
    input.catalog = catalogBinding(async (query, captureIndex) => {
      if (captureIndex !== 1) return;
      await query("SELECT catalog inspection first");
      now += 101;
      await query("SELECT catalog inspection second");
    });
    await expect(runCanonicalInstaller(input)).rejects.toThrow(
      /deadline|budget/,
    );
    expect(db.statements).toContain("SELECT catalog inspection first");
    expect(db.statements).not.toContain("SELECT catalog inspection second");
    expect(db.statements.some((sql) => sql.startsWith("CREATE "))).toBe(false);
  });

  it("uses the injected clock for transaction-local bootstrap catalog deadlines", async () => {
    const db = fakeDatabase();
    const start = performance.now();
    let now = start;
    const input = config(db);
    input.clock = () => now;
    input.budgets.inspectionMs = 100;
    input.catalog = catalogBinding(async (query, captureIndex) => {
      if (captureIndex !== 2) return;
      await query("SELECT bootstrap inspection first");
      now = start + 101;
      await query("SELECT bootstrap inspection second");
    });
    await expect(runCanonicalInstaller(input)).rejects.toThrow(
      /deadline|budget/,
    );
    expect(db.statements).toContain("SELECT bootstrap inspection first");
    expect(db.statements).not.toContain("SELECT bootstrap inspection second");
    expect(db.statements.some((sql) => sql.startsWith("CREATE "))).toBe(false);
  });

  it("keeps append-only attempt receipts separate from commit facts", async () => {
    const base = {
      grantSha256: "a".repeat(64),
      databaseIdentitySha256,
      manifestSha256: CANONICAL_MANIFEST_SHA256,
      mode: "fresh" as const,
      status: "attempted" as const,
      startedAt: "2026-10-26T12:00:00.000Z",
      finishedAt: null,
      knownThroughOrdinal: -1,
      observedExecutionLedgerSha256: null,
      observedCatalogSha256: null,
      rollbackAcknowledged: false,
      reasonCode: "none" as const,
    };
    const receipt = createCanonicalAttemptReceipt(base);
    const root = await mkdtemp(resolve(tmpdir(), "canonical-attempt-receipt-"));
    receiptTempPaths.push(root);
    const written = await writeOnceCanonicalAttemptReceipt({
      webRoot: root,
      receipt,
    });
    expect(await readFile(written.path, "utf8")).toBe(
      `${stableJson(receipt)}\n`,
    );
    await expect(
      writeOnceCanonicalAttemptReceipt({ webRoot: root, receipt }),
    ).rejects.toThrow();
    await expect(
      writeOnceCanonicalAttemptReceipt({
        webRoot: root,
        receipt: createCanonicalAttemptReceipt({
          ...base,
          status: "committed",
          finishedAt: "2026-10-26T12:01:00.000Z",
          knownThroughOrdinal: 12,
        }),
      }),
    ).rejects.toThrow(/requires observed final ledger and catalog proof/);
    await expect(
      writeOnceCanonicalAttemptReceipt({
        webRoot: root,
        receipt: createCanonicalAttemptReceipt({
          ...base,
          status: "rolled-back",
          finishedAt: "2026-10-26T12:01:00.000Z",
        }),
      }),
    ).rejects.toThrow(/acknowledged rollback/);
  });
});
