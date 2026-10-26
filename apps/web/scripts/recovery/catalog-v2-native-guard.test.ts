import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  assertGrantStillActive,
  assertNativeOptIn,
  assertPinnedPostgresVersion,
  assertWithinBudget,
  awaitWithCancellation,
  CATALOG_V2_NATIVE_DATABASE_URL,
  CATALOG_V2_NATIVE_GRANT_FILE,
  CATALOG_V2_NATIVE_OPT_IN,
  NATIVE_BUDGETS,
  NATIVE_FIXTURE_COLLECTOR_COMMIT,
  NATIVE_FIXTURE_DATABASE,
  NATIVE_FIXTURE_HOST,
  NATIVE_FIXTURE_PORT,
  NATIVE_FIXTURE_ROLE,
  NATIVE_FIXTURE_SERVER_VERSION_NUM,
  NATIVE_OPERATIONS,
  NativeDeadlineError,
  NativeLifecycle,
  NativeQueryStageError,
  nativeCanonicalQueryAcknowledged,
  nativeFixtureSchemaPrefix,
  nativeStatementFailureStatus,
  postgresPackageVersionFromEntry,
  triggerDefinitionHasQualifiedReferences,
  validateGrantPath,
  validateNativeDatabaseUrl,
  validateNativeGrant,
} from "./catalog-v2-native-guard";
import { CANONICAL_MIGRATIONS } from "./manifest";

const fixtureCommit = "b".repeat(40);
const hashes = Object.fromEntries(CANONICAL_MIGRATIONS);
const activeTime = Date.parse("2026-10-26T12:00:00.000Z");

function grant(overrides: Record<string, unknown> = {}) {
  return {
    version: 1,
    purpose: "catalog-v2-native-fixture",
    fixtureSourceCommit: fixtureCommit,
    collectorCommit: NATIVE_FIXTURE_COLLECTOR_COMMIT,
    canonicalMigrations: hashes,
    runId: "native-fixture-001",
    outputParent: ".work/catalog-v2-native-native-fixture-001",
    issuedAt: "2026-10-26T11:55:00.000Z",
    expiresAt: "2026-10-26T12:05:00.000Z",
    cleanupExpiresAt: "2026-10-26T12:05:20.000Z",
    target: {
      host: NATIVE_FIXTURE_HOST,
      port: NATIVE_FIXTURE_PORT,
      database: NATIVE_FIXTURE_DATABASE,
      expectedOid: "70001",
      role: NATIVE_FIXTURE_ROLE,
      owner: NATIVE_FIXTURE_ROLE,
      serverVersionNum: NATIVE_FIXTURE_SERVER_VERSION_NUM,
      observedServerAddress: "127.0.0.1",
      observedServerPort: 5432,
      postmasterStart: "2026-10-26T10:00:00.000Z",
      pgcryptoVersion: "1.3",
      plpgsqlVersion: "1.0",
    },
    allowedOperations: [...NATIVE_OPERATIONS],
    budgets: { ...NATIVE_BUDGETS },
    ...overrides,
  };
}

describe("native catalog V2 preconnection guards", () => {
  it("pins native fixture grants to the reviewed P2 collector source", () => {
    expect(NATIVE_FIXTURE_COLLECTOR_COMMIT).toBe(
      "6ccb5487c7f346406d98330c0736f46f44fc2f44",
    );
  });

  it("resolves postgres through its public entry and rejects an unpinned package", async () => {
    const root = await mkdtemp(resolve(tmpdir(), "native-postgres-layout-"));
    const packageRoot = resolve(root, "node_modules/postgres");
    const entryPath = resolve(packageRoot, "src/index.js");
    const publicEntryPath = resolve(packageRoot, "public/index.js");
    const nestedPackageRoot = resolve(packageRoot, "nested-package");
    try {
      await mkdir(resolve(packageRoot, "src"), { recursive: true });
      await mkdir(resolve(packageRoot, "public"), { recursive: true });
      await mkdir(nestedPackageRoot, { recursive: true });
      await writeFile(entryPath, "export default {};");
      await writeFile(
        resolve(packageRoot, "src/package.json"),
        '{"type":"commonjs"}',
      );
      await symlink("../src/index.js", publicEntryPath, "file");
      await writeFile(
        resolve(packageRoot, "package.json"),
        JSON.stringify({ name: "postgres", version: "3.4.9" }),
      );
      expect(await postgresPackageVersionFromEntry(entryPath)).toBe("3.4.9");
      expect(await postgresPackageVersionFromEntry(publicEntryPath)).toBe(
        "3.4.9",
      );
      expect(() => assertPinnedPostgresVersion("3.4.9")).not.toThrow();

      const nestedEntryPath = resolve(nestedPackageRoot, "index.js");
      await writeFile(nestedEntryPath, "export default {};");
      await writeFile(
        resolve(nestedPackageRoot, "package.json"),
        JSON.stringify({ name: "not-postgres", version: "3.4.9" }),
      );
      const nestedPackageVersion =
        await postgresPackageVersionFromEntry(nestedEntryPath);
      expect(nestedPackageVersion).toBeUndefined();
      expect(() => assertPinnedPostgresVersion(nestedPackageVersion)).toThrow(
        /requires postgres 3\.4\.9; found unknown/,
      );

      await writeFile(
        resolve(packageRoot, "package.json"),
        JSON.stringify({ name: "postgres", version: "3.4.8" }),
      );
      const mismatchedVersion =
        await postgresPackageVersionFromEntry(entryPath);
      expect(mismatchedVersion).toBe("3.4.8");
      expect(() => assertPinnedPostgresVersion(mismatchedVersion)).toThrow(
        /requires postgres 3\.4\.9; found 3\.4\.8/,
      );

      await writeFile(
        resolve(packageRoot, "package.json"),
        JSON.stringify({ name: "not-postgres", version: "3.4.9" }),
      );
      const unrelatedPackageVersion =
        await postgresPackageVersionFromEntry(entryPath);
      expect(unrelatedPackageVersion).toBeUndefined();
      expect(() =>
        assertPinnedPostgresVersion(unrelatedPackageVersion),
      ).toThrow(/requires postgres 3\.4\.9; found unknown/);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("accepts only an explicitly opted-in complete configuration", () => {
    expect(assertNativeOptIn({})).toBe(false);
    expect(() =>
      assertNativeOptIn({ [CATALOG_V2_NATIVE_OPT_IN]: "true" }),
    ).toThrow(/exactly '1'/);
    expect(() =>
      assertNativeOptIn({ [CATALOG_V2_NATIVE_OPT_IN]: "1" }),
    ).toThrow(CATALOG_V2_NATIVE_GRANT_FILE);
    expect(
      assertNativeOptIn({
        [CATALOG_V2_NATIVE_OPT_IN]: "1",
        [CATALOG_V2_NATIVE_GRANT_FILE]: "/private/grant.json",
        [CATALOG_V2_NATIVE_DATABASE_URL]: "postgres://private",
      }),
    ).toBe(true);
  });

  it("accepts only a unique per-run private grant path under recovery work", () => {
    const webRoot = "/workspace/project/apps/web";
    expect(
      validateGrantPath(
        webRoot,
        resolve(
          webRoot,
          "scripts/recovery/.work/catalog-v2-native-grant-native-fixture-001.json",
        ),
      ),
    ).toBe(
      resolve(
        webRoot,
        "scripts/recovery/.work/catalog-v2-native-grant-native-fixture-001.json",
      ),
    );
    for (const path of [
      resolve(webRoot, "scripts/recovery/.work/catalog-v2-native-grant.json"),
      resolve(
        webRoot,
        "scripts/recovery/.work/catalog-v2-native-grant-run-001.json",
      ),
      resolve(webRoot, "scripts/recovery/grant.json"),
      "/tmp/catalog-v2-native-grant-native-fixture-001.json",
    ])
      expect(() => validateGrantPath(webRoot, path)).toThrow();
  });

  it("validates the exact reserved URL without accepting redirects or options", () => {
    const valid = validateNativeDatabaseUrl(
      `postgres://${NATIVE_FIXTURE_ROLE}:secret@${NATIVE_FIXTURE_HOST}:${NATIVE_FIXTURE_PORT}/${NATIVE_FIXTURE_DATABASE}`,
    );
    expect(valid.url.hostname).toBe(NATIVE_FIXTURE_HOST);
    expect(valid.password).toBe("secret");
    for (const invalid of [
      `postgres://other:secret@${NATIVE_FIXTURE_HOST}:${NATIVE_FIXTURE_PORT}/${NATIVE_FIXTURE_DATABASE}`,
      `postgres://${NATIVE_FIXTURE_ROLE}:secret@localhost:${NATIVE_FIXTURE_PORT}/${NATIVE_FIXTURE_DATABASE}`,
      `postgres://${NATIVE_FIXTURE_ROLE}:secret@${NATIVE_FIXTURE_HOST}:5432/${NATIVE_FIXTURE_DATABASE}`,
      `postgres://${NATIVE_FIXTURE_ROLE}:secret@${NATIVE_FIXTURE_HOST}:${NATIVE_FIXTURE_PORT}/slowlane_metadata_prefix_20261026`,
      `postgres://${NATIVE_FIXTURE_ROLE}:secret@${NATIVE_FIXTURE_HOST}:${NATIVE_FIXTURE_PORT}/${NATIVE_FIXTURE_DATABASE}?options=-csearch_path%3Dpublic`,
      `postgres://${NATIVE_FIXTURE_ROLE}:secret@${NATIVE_FIXTURE_HOST}:${NATIVE_FIXTURE_PORT}/${NATIVE_FIXTURE_DATABASE}#fragment`,
      `postgres://${NATIVE_FIXTURE_ROLE}:x%40evil@${NATIVE_FIXTURE_HOST}:${NATIVE_FIXTURE_PORT}/${NATIVE_FIXTURE_DATABASE}`,
      `postgres://${NATIVE_FIXTURE_ROLE}:secret@${NATIVE_FIXTURE_HOST}:${NATIVE_FIXTURE_PORT}/%73lowlane_metadata_catalog_v2_native_20261026`,
      `postgres://${NATIVE_FIXTURE_ROLE}:secret@${NATIVE_FIXTURE_HOST}:${NATIVE_FIXTURE_PORT}/${NATIVE_FIXTURE_DATABASE}/extra`,
      `postgres://${NATIVE_FIXTURE_ROLE}:secret@${NATIVE_FIXTURE_HOST}:${NATIVE_FIXTURE_PORT}//${NATIVE_FIXTURE_DATABASE}`,
      `postgres://${NATIVE_FIXTURE_ROLE}:secret@${NATIVE_FIXTURE_HOST}:${NATIVE_FIXTURE_PORT}/${NATIVE_FIXTURE_DATABASE}@other`,
      `http://${NATIVE_FIXTURE_ROLE}:secret@${NATIVE_FIXTURE_HOST}:${NATIVE_FIXTURE_PORT}/${NATIVE_FIXTURE_DATABASE}`,
    ])
      expect(() => validateNativeDatabaseUrl(invalid)).toThrow();
  });

  it("accepts an exact, active grant bound to source, hashes, target and budgets", () => {
    const checked = validateNativeGrant(grant(), fixtureCommit, activeTime);
    expect(checked.fixtureSourceCommit).toBe(fixtureCommit);
    expect(checked.allowedOperations).toEqual([...NATIVE_OPERATIONS]);
    expect(checked.target.expectedOid).toBe("70001");
  });

  it("rejects stale pins, unknown fields, loose privileges and wrong targets", () => {
    expect(() =>
      validateNativeGrant(
        grant({ fixtureSourceCommit: "c".repeat(40) }),
        fixtureCommit,
        activeTime,
      ),
    ).toThrow(/reviewed fixture source/);
    expect(() =>
      validateNativeGrant(
        grant({ collectorCommit: "a".repeat(40) }),
        fixtureCommit,
        activeTime,
      ),
    ).toThrow(/collector source pin/);
    expect(() =>
      validateNativeGrant(
        grant({ extraMode: "registered-fresh" }),
        fixtureCommit,
        activeTime,
      ),
    ).toThrow(/unknown or missing fields/);
    expect(() =>
      validateNativeGrant(
        grant({ allowedOperations: [...NATIVE_OPERATIONS, "prefix-replay"] }),
        fixtureCommit,
        activeTime,
      ),
    ).toThrow(/exactly the bounded fixture operations/);
    expect(() =>
      validateNativeGrant(
        grant({ target: { ...grant().target, expectedOid: "50821" } }),
        fixtureCommit,
        activeTime,
      ),
    ).toThrow(/database OID is invalid/);
    expect(() =>
      validateNativeGrant(
        grant({
          target: {
            ...grant().target,
            database: "slowlane_metadata_prefix_20261026",
          },
        }),
        fixtureCommit,
        activeTime,
      ),
    ).toThrow(/reserved fixture target/);
    expect(() =>
      validateNativeGrant(
        grant({ budgets: { ...NATIVE_BUDGETS, statementMs: 15_001 } }),
        fixtureCommit,
        activeTime,
      ),
    ).toThrow(/statementMs/);
    expect(() =>
      validateNativeGrant(
        grant({ expiresAt: "2026-10-26T12:20:00.000Z" }),
        fixtureCommit,
        activeTime,
      ),
    ).toThrow(/bounded time window/);
    for (const cleanupExpiresAt of [
      "2026-10-26T12:05:00.000Z",
      "2026-10-26T12:05:20.001Z",
      "2026-10-26T12:05:20Z",
    ])
      expect(() =>
        validateNativeGrant(
          grant({ cleanupExpiresAt }),
          fixtureCommit,
          activeTime,
        ),
      ).toThrow();
    const alteredHashes = {
      ...hashes,
      [CANONICAL_MIGRATIONS[0][0]]: "0".repeat(64),
    };
    expect(() =>
      validateNativeGrant(
        grant({ canonicalMigrations: alteredHashes }),
        fixtureCommit,
        activeTime,
      ),
    ).toThrow(/hash inventory mismatch/);
  });

  it("fails closed at expiry and at phase deadlines", () => {
    const checked = validateNativeGrant(grant(), fixtureCommit, activeTime);
    expect(() =>
      assertGrantStillActive(checked, Date.parse(checked.expiresAt)),
    ).toThrow(/expired/);
    expect(() => assertWithinBudget(1_000, 100, 1_099)).not.toThrow();
    expect(() => assertWithinBudget(1_000, 100, 1_100)).toThrow(/deadline/);
  });

  it("cancels at an absolute deadline, latches terminal state, then permits bounded cleanup", async () => {
    vi.useFakeTimers();
    const lifecycle = new NativeLifecycle();
    let rejectOperation: ((error: Error) => void) | undefined;
    let cancelCalls = 0;
    let closeCalls = 0;
    const operation = new Promise<string>((_, reject) => {
      rejectOperation = reject;
    });
    const result = awaitWithCancellation({
      operation,
      deadlineAt: Date.now() + 10,
      stage: "query",
      cancel: () => {
        cancelCalls += 1;
        rejectOperation?.(new Error("mock query canceled"));
      },
      onDeadline: () => lifecycle.enterTerminal("query deadline"),
      cancellationGraceMs: 20,
      onUnsettled: async () => {
        closeCalls += 1;
      },
    });
    const rejected = expect(result).rejects.toBeInstanceOf(NativeDeadlineError);
    await vi.advanceTimersByTimeAsync(10);
    await rejected;
    expect(cancelCalls).toBe(1);
    expect(closeCalls).toBe(0);
    expect(lifecycle.terminal).toBe(true);
    expect(() => lifecycle.assertWorkAllowed()).toThrow(/terminal/);
    lifecycle.beginCleanup({
      startedAt: Date.now(),
      budgetMs: 20,
      grantCleanupExpiresAt: Date.now() + 20,
    });
    lifecycle.assertCleanupAllowed();
    expect(() =>
      lifecycle.assertCleanupAllowed(lifecycle.cleanupDeadline),
    ).toThrow(/deadline/);
    lifecycle.markClosed();
    expect(() => lifecycle.assertCleanupAllowed()).toThrow(
      /outside its explicit cleanup window/,
    );
    vi.useRealTimers();
  });

  it("closes the transport if a canceled query does not settle", async () => {
    vi.useFakeTimers();
    const lifecycle = new NativeLifecycle();
    let closeCalls = 0;
    const result = awaitWithCancellation({
      operation: new Promise<string>(() => undefined),
      deadlineAt: Date.now() + 5,
      stage: "statement",
      cancel: () => lifecycle.enterTerminal("cancel requested"),
      onDeadline: () => lifecycle.enterTerminal("statement deadline"),
      cancellationGraceMs: 5,
      onUnsettled: async () => {
        closeCalls += 1;
        lifecycle.markClosed();
      },
    });
    const rejected = expect(result).rejects.toBeInstanceOf(NativeDeadlineError);
    await vi.advanceTimersByTimeAsync(10);
    await rejected;
    expect(closeCalls).toBe(1);
    expect(lifecycle.terminal).toBe(true);
    expect(() => lifecycle.assertWorkAllowed()).toThrow(/terminal/);
    vi.useRealTimers();
  });

  it("hashes long run IDs into PostgreSQL-safe control schema prefixes", () => {
    const longestRunId = `r${"a".repeat(63)}`;
    const prefix = nativeFixtureSchemaPrefix(longestRunId);
    expect(
      Buffer.byteLength(`${prefix}_quoted_schema`, "utf8"),
    ).toBeLessThanOrEqual(63);
    expect(nativeFixtureSchemaPrefix(longestRunId)).toBe(prefix);
    expect(() => nativeFixtureSchemaPrefix("short")).toThrow(/run ID/);
  });

  it("matches explicit qualified OLD and NEW trigger references", () => {
    const expected = ["OLD.old_value", "NEW.new_value"];
    expect(
      triggerDefinitionHasQualifiedReferences(
        "WHEN ((OLD.old_value IS DISTINCT FROM NEW.new_value))",
        expected,
      ),
    ).toBe(true);
    expect(
      triggerDefinitionHasQualifiedReferences(
        "WHEN ((OLD.old_value IS DISTINCT FROM new_value))",
        expected,
      ),
    ).toBe(false);
    expect(
      triggerDefinitionHasQualifiedReferences(
        "WHEN ((NEW.old_value IS DISTINCT FROM OLD.new_value))",
        expected,
      ),
    ).toBe(false);
  });

  it("distinguishes acknowledged SQL, confirmed rejection and lost acknowledgement", () => {
    expect(
      nativeStatementFailureStatus(
        new Error("later PID check failed"),
        "canonical-test-1",
        "canonical-test-1",
      ),
    ).toBe("completed");
    expect(
      nativeStatementFailureStatus(
        new NativeQueryStageError("canonical-test-1", { code: "23505" }),
        undefined,
        "canonical-test-1",
      ),
    ).toBe("failed");
    expect(
      nativeStatementFailureStatus(
        new NativeQueryStageError("canonical-test-1", {
          code: "ECONNRESET",
        }),
        undefined,
        "canonical-test-1",
      ),
    ).toBe("uncertain");
    expect(
      nativeStatementFailureStatus(
        new NativeQueryStageError(
          "canonical-test-1",
          new Error("socket closed"),
        ),
        undefined,
        "canonical-test-1",
      ),
    ).toBe("uncertain");
    for (const code of ["08006", "08007", "40003"])
      expect(
        nativeStatementFailureStatus(
          new NativeQueryStageError("canonical-test-1", { code }),
          undefined,
          "canonical-test-1",
        ),
      ).toBe("uncertain");
  });

  it("binds an acknowledgement to the submitted canonical query, not setup SQL", () => {
    const canonicalStage = "canonical-20261026_entity_policy.sql-1";
    const acknowledgedSetup = new NativeDeadlineError(
      `${canonicalStage}:statement-timeout`,
      undefined,
      true,
    );
    const acknowledgedCanonical = new NativeDeadlineError(
      canonicalStage,
      undefined,
      true,
    );
    expect(
      nativeCanonicalQueryAcknowledged(acknowledgedSetup, canonicalStage),
    ).toBe(false);
    expect(
      nativeStatementFailureStatus(
        new NativeQueryStageError(
          `${canonicalStage}:statement-timeout`,
          acknowledgedSetup,
        ),
        undefined,
        canonicalStage,
      ),
    ).toBe("uncertain");
    expect(
      nativeCanonicalQueryAcknowledged(acknowledgedCanonical, canonicalStage),
    ).toBe(true);
    expect(
      nativeStatementFailureStatus(
        new NativeQueryStageError(`${canonicalStage}:statement-timeout`, {
          code: "42501",
        }),
        undefined,
        canonicalStage,
      ),
    ).toBe("uncertain");
    expect(
      nativeStatementFailureStatus(
        new NativeQueryStageError(canonicalStage, { code: "23505" }),
        undefined,
        canonicalStage,
      ),
    ).toBe("failed");
  });
});
