import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  assertGrantStillActive,
  assertNativeOptIn,
  assertWithinBudget,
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
});
