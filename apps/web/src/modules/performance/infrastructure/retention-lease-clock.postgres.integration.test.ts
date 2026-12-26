import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import * as net from "node:net";
import { isIP } from "node:net";
import * as tls from "node:tls";
import { fileURLToPath } from "node:url";
import { sql as drizzleSql } from "drizzle-orm";
import { PgRaw } from "drizzle-orm/pg-core/query-builders/raw";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import * as schemaExports from "@/lib/db/schema";
import {
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import { creativeDeletionNativeTarget } from "@/test/creative-deletion-native-target";
import { runRetentionSweep } from "./repository";

const retentionClockDbRef = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () =>
      (retentionClockDbRef.current as ReturnType<typeof actual.getDb> | null) ??
      actual.getDb(),
  };
});

const canonicalUrl = process.env.PERFORMANCE_RETENTION_CANONICAL_URL;
const nativeUrl = process.env.SLOWLANE_PERFORMANCE_RETENTION_CLOCK_DATABASE_URL;
const targetDatabase = "slowlane_test_performance_retention_clock_20261026";
const migrationHashes: Record<string, string> = {
  "0000_create_users.sql":
    "f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f",
  "0001_sudden_salo.sql":
    "7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070",
  "0002_identity_foundation.sql":
    "cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e",
  "0003_brand.sql":
    "0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea",
  "0004_intelligence.sql":
    "8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b",
  "0005_planning.sql":
    "82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330",
  "0006_creative.sql":
    "562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749",
  "0007_publishing.sql":
    "563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef",
  "0008_advertising.sql":
    "2322a57c46b5374630af7df3dab9190f1961581b0b65436180e479e69d9114f4",
  "0009_performance.sql":
    "fd28627e0d25685eb0539aacbb710c74dc213c17c4e39ebf3ce3530bce0b68b3",
};
const mutatedWorkspaceTables = [
  "performance_retention_jobs",
  "performance_touchpoints",
  "performance_history_coverage",
  "performance_token_history_epochs",
  "performance_conversion_revisions",
  "performance_conversion_heads",
  "performance_conversion_adjustments",
  "performance_attribution_results",
  "performance_attribution_heads",
  "performance_attribution_jobs",
  "performance_source_import_nonces",
  "performance_handoff_outbox",
  "performance_decisions",
  "performance_learnings",
  "performance_metric_revisions",
  "performance_metric_heads",
  "performance_coverage_segments",
  "performance_sync_runs",
  "performance_request_keys",
  "performance_consent_jobs",
] as const;

function isValidRawAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  const [host, prefix, ...rest] = value.split("/");
  const family = host ? isIP(host) : 0;
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  return /^\d+$/.test(prefix) && Number(prefix) <= (family === 4 ? 32 : 128);
}

function isValidPostmasterStart(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function guardedTargetUrl(value: string | undefined) {
  if (!value)
    throw new Error("Performance retention clock database is not configured");
  const url = new URL(value);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.toString() !== value ||
    url.hostname !== "127.0.0.1" ||
    url.port !== "55432" ||
    url.pathname !== `/${targetDatabase}` ||
    url.username !== "slowlane_test" ||
    url.password !== "" ||
    url.search ||
    url.hash ||
    value === process.env.DATABASE_URL ||
    value === process.env.DATABASE_URL_UNPOOLED ||
    value === process.env.TEST_DATABASE_URL ||
    value === process.env.TEST_DATABASE_URL_UNPOOLED
  )
    throw new Error("Performance retention clock database identity is invalid");
  return url;
}

function canonicalTarget(
  raw: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  if (
    env.SLOWLANE_PERFORMANCE_RETENTION_CLOCK_DATABASE_URL !== undefined ||
    env.TEST_DATABASE_URL !== undefined ||
    env.TEST_DATABASE_URL_UNPOOLED !== undefined
  )
    throw new Error("Retention requires a single dedicated test target");
  return creativeDeletionNativeTarget(raw, env);
}

function isAllowedPostgresSocketConnect(
  args: readonly unknown[],
  port = 55432,
) {
  const first = args[0];
  if (typeof first === "number")
    return first === port && args[1] === "127.0.0.1";
  if (typeof first !== "object" || first === null) return false;
  const options = first as {
    host?: unknown;
    port?: unknown;
    path?: unknown;
    socketPath?: unknown;
    servername?: unknown;
    lookup?: unknown;
  };
  return (
    options.host === "127.0.0.1" &&
    Number(options.port) === port &&
    options.path === undefined &&
    options.socketPath === undefined &&
    options.servername === undefined &&
    options.lookup === undefined
  );
}

function installSocketConnectGuard(onBlocked: () => void, port = 55432) {
  const previous = Object.getOwnPropertyDescriptor(
    net.Socket.prototype,
    "connect",
  );
  const originalConnect = previous?.value as
    | typeof net.Socket.prototype.connect
    | undefined;
  if (!previous || typeof originalConnect !== "function")
    throw new Error("Node socket connect descriptor is unavailable");
  const guardedConnect = function (
    this: net.Socket,
    ...args: Parameters<typeof net.Socket.prototype.connect>
  ) {
    if (
      this instanceof tls.TLSSocket ||
      !isAllowedPostgresSocketConnect(args, port)
    ) {
      onBlocked();
      throw new Error("Retention fixture blocked a non-target network socket");
    }
    return Reflect.apply(originalConnect, this, args);
  } as typeof net.Socket.prototype.connect;
  Object.defineProperty(net.Socket.prototype, "connect", {
    ...previous,
    value: guardedConnect,
  });
  return previous;
}

function isSqlDispatchAllowed(input: {
  cleanupFailureLatched: boolean;
  dispatchHalted: boolean;
  cleanupMode: boolean;
  privateCleanupAuthority: boolean;
  remainingMs: number;
}) {
  if (input.dispatchHalted) return false;
  if (input.cleanupMode && !input.privateCleanupAuthority) return false;
  if (input.cleanupFailureLatched && !input.privateCleanupAuthority)
    return false;
  if (input.privateCleanupAuthority && !input.cleanupMode) return false;
  if (input.remainingMs <= 0) return false;
  if (input.cleanupMode && input.remainingMs < 10_000) return false;
  return true;
}

function parseOwnedBackendIdentity(result: unknown) {
  let rows: unknown[] | undefined;
  if (Array.isArray(result)) rows = result;
  else if (
    typeof result === "object" &&
    result !== null &&
    "rows" in result &&
    Array.isArray(result.rows)
  )
    rows = result.rows;
  const first = rows?.[0];
  if (typeof first !== "object" || first === null || Array.isArray(first))
    return null;
  const record = first as Record<string, unknown>;
  const pid = Number(record.pid);
  const backendStart = record.backend_start;
  if (
    !Number.isSafeInteger(pid) ||
    pid <= 0 ||
    typeof backendStart !== "string" ||
    backendStart.length === 0
  )
    return null;
  return { pid, backendStart };
}

function guardDeferredQuery<T>(query: T, assertDispatch: () => void): T {
  if (
    (typeof query !== "object" && typeof query !== "function") ||
    query === null
  )
    return query;
  return new Proxy(query, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        assertDispatch();
        const result = Reflect.apply(value, target, args);
        if (property === "then") return result;
        return guardDeferredQuery(result, assertDispatch);
      };
    },
  }) as T;
}

function guardExecuteResult<T>(
  execute: () => T,
  assertDispatch: () => void,
): T {
  assertDispatch();
  return guardDeferredQuery(execute(), assertDispatch);
}

function matchesAttestedIdentity(
  identity: {
    database_name?: unknown;
    session_role?: unknown;
    current_role?: unknown;
    database_owner?: unknown;
    database_oid?: unknown;
    version?: unknown;
    server_address?: unknown;
    server_port?: unknown;
    postmaster_start?: unknown;
  } | null,
  expected: {
    databaseOid: number;
    serverAddress: string;
    serverPort: number;
    postmasterStart: string;
  },
) {
  return (
    identity?.database_name === targetDatabase &&
    identity.session_role === "slowlane_test" &&
    identity.current_role === "slowlane_test" &&
    identity.database_owner === "slowlane_test" &&
    Number(identity.database_oid) === expected.databaseOid &&
    Number(identity.version) === 180006 &&
    identity.server_address === expected.serverAddress &&
    Number(identity.server_port) === expected.serverPort &&
    identity.postmaster_start === expected.postmasterStart
  );
}

/** Verify the complete ordered journal against the checked-in native baseline
 * before running any DDL. Keep SQL inside the guarded client and owned schema. */
async function registeredMigrations() {
  const root = new URL("../../../../", import.meta.url);
  const { entries } = JSON.parse(
    await readFile(new URL("drizzle/meta/_journal.json", root), "utf8"),
  );
  const { canonicalSql } = JSON.parse(
    await readFile(new URL("drizzle-native-baseline.json", root), "utf8"),
  );
  if (
    !Array.isArray(entries) ||
    !entries.length ||
    entries.length !== canonicalSql.length
  )
    throw new Error("Retention migration inventory is incomplete");
  const migrations: Record<string, string> = {};
  for (const [idx, entry] of entries.entries()) {
    const pin = canonicalSql[idx];
    if (
      entry.idx !== idx ||
      entry.tag !== pin.tag ||
      entry.when !== pin.when ||
      !/^\d{4}_[a-z0-9_]+$/.test(entry.tag) ||
      entry.tag in migrations
    )
      throw new Error(
        "Retention migration order differs from the checked-in baseline",
      );
    const source = await readFile(
      new URL(`drizzle/${entry.tag}.sql`, root),
      "utf8",
    );
    if (createHash("sha256").update(source).digest("hex") !== pin.sha256)
      throw new Error(`Retention migration hash mismatch: ${entry.tag}`);
    migrations[entry.tag] = source.replace(
      /^CREATE EXTENSION IF NOT EXISTS (?:vector|pgcrypto);\s*/gimu,
      "",
    );
  }
  return migrations;
}

describe("Performance retention native guard controls", () => {
  it.each([
    ["IPv4 raw CIDR", "172.17.0.2/32", true],
    ["IPv6 raw CIDR", "2001:db8::1/128", true],
    ["malformed address", "172.17.0.999/32", false],
    ["malformed prefix", "172.17.0.2/nope", false],
    ["out of range IPv4 prefix", "172.17.0.2/33", false],
    ["out of range IPv6 prefix", "2001:db8::1/129", false],
    ["extra prefix", "172.17.0.2/32/1", false],
  ])("validates %s", (_label, value, valid) => {
    expect(isValidRawAddress(value)).toBe(valid);
  });

  it("rejects password and option-bearing URLs before dispatch", () => {
    const valid = `postgres://slowlane_test@127.0.0.1:55432/${targetDatabase}`;
    expect(guardedTargetUrl(valid).hostname).toBe("127.0.0.1");
    expect(() =>
      guardedTargetUrl(
        valid.replace("slowlane_test@", "slowlane_test:secret@"),
      ),
    ).toThrow("identity is invalid");
    expect(() => guardedTargetUrl(`${valid}?sslmode=require`)).toThrow(
      "identity is invalid",
    );
  });

  it("requires an exclusive attested target for the registered chain", () => {
    const url = "postgres://user@127.0.0.1:55433/test_retention";
    for (const key of [
      "SLOWLANE_PERFORMANCE_RETENTION_CLOCK_DATABASE_URL",
      "TEST_DATABASE_URL",
      "TEST_DATABASE_URL_UNPOOLED",
    ])
      expect(() => canonicalTarget(url, { [key]: url })).toThrow(
        "single dedicated test target",
      );
    expect(() => canonicalTarget(url, {})).toThrow("allocation manifest");
    expect(() =>
      canonicalTarget(url, {
        DATABASE_URL: url.replace("127.0.0.1", "localhost"),
      }),
    ).toThrow("application databases");
    expect(isAllowedPostgresSocketConnect([55433, "127.0.0.1"], 55433)).toBe(
      true,
    );
    expect(isAllowedPostgresSocketConnect([55432, "127.0.0.1"], 55433)).toBe(
      false,
    );
    expect(isAllowedPostgresSocketConnect([55433, "127.0.0.1"])).toBe(false);
  });

  it("allows only the literal PostgreSQL TCP target and rejects HTTP, TLS, and socket alternatives", () => {
    expect(isAllowedPostgresSocketConnect([55432, "127.0.0.1"])).toBe(true);
    expect(
      isAllowedPostgresSocketConnect([{ host: "127.0.0.1", port: 55432 }]),
    ).toBe(true);
    expect(isAllowedPostgresSocketConnect([443, "example.com"])).toBe(false);
    expect(isAllowedPostgresSocketConnect([443, "127.0.0.1"])).toBe(false);
    expect(
      isAllowedPostgresSocketConnect([
        { host: "127.0.0.1", port: 55432, servername: "db.example.test" },
      ]),
    ).toBe(false);
    expect(
      isAllowedPostgresSocketConnect(["/var/run/postgresql/.s.PGSQL.5432"]),
    ).toBe(false);
    expect(
      isAllowedPostgresSocketConnect([{ host: "localhost", port: 55432 }]),
    ).toBe(false);
  });

  it("installs and restores the actual socket interception without opening a socket", () => {
    const prototype = net.Socket.prototype;
    const original = Object.getOwnPropertyDescriptor(prototype, "connect");
    if (!original)
      throw new Error("Node socket connect descriptor is unavailable");
    let blockedAttempts = 0;
    const plain = new net.Socket();
    const encrypted = new tls.TLSSocket(new net.Socket());
    try {
      const previous = installSocketConnectGuard(() => blockedAttempts++);
      expect(
        Object.getOwnPropertyDescriptor(prototype, "connect")?.value,
      ).not.toBe(original.value);
      expect(() => plain.connect(443, "127.0.0.1")).toThrow(
        "non-target network socket",
      );
      expect(() => encrypted.connect(55432, "127.0.0.1")).toThrow(
        "non-target network socket",
      );
      expect(blockedAttempts).toBe(2);
      expect(previous).toEqual(original);
    } finally {
      Object.defineProperty(prototype, "connect", original);
      plain.destroy();
      encrypted.destroy();
    }
    expect(Object.getOwnPropertyDescriptor(prototype, "connect")).toEqual(
      original,
    );
  });

  it("keeps ordinary deferred writes denied during HOLD while allowing scoped cleanup cancellation", () => {
    const heldCleanup = {
      cleanupFailureLatched: true,
      dispatchHalted: false,
      cleanupMode: true,
      privateCleanupAuthority: false,
      remainingMs: 15_000,
    };
    expect(
      isSqlDispatchAllowed({ ...heldCleanup, cleanupFailureLatched: false }),
    ).toBe(false);
    expect(isSqlDispatchAllowed(heldCleanup)).toBe(false);
    expect(
      isSqlDispatchAllowed({ ...heldCleanup, privateCleanupAuthority: true }),
    ).toBe(true);
    expect(
      isSqlDispatchAllowed({
        ...heldCleanup,
        privateCleanupAuthority: true,
        remainingMs: 9_999,
      }),
    ).toBe(false);
    expect(
      isSqlDispatchAllowed({
        ...heldCleanup,
        privateCleanupAuthority: true,
        dispatchHalted: true,
      }),
    ).toBe(false);
  });

  it("rechecks retained query values, raw, then, catch, finally, and execute at dispatch", async () => {
    const calls: string[] = [];
    let held = false;
    const cleanupAuthority = new AsyncLocalStorage<boolean>();
    const assertDispatch = () => {
      if (held && cleanupAuthority.getStore() !== true)
        throw new Error("retained SQL held after failure");
    };
    class RetainedQuery extends PgRaw<string> {
      constructor() {
        super(
          async () => {
            calls.push("execute");
            return "dispatched";
          },
          drizzleSql.raw("select 1"),
          { sql: "select 1", params: [] },
          (result) => result,
        );
      }
      values() {
        calls.push("values");
        return this;
      }
      raw() {
        calls.push("raw");
        return this;
      }
    }
    const rawQuery = new RetainedQuery();
    const retained = guardDeferredQuery(rawQuery, assertDispatch);
    retained.values().raw();
    held = true;
    expect(() => retained.values()).toThrow("held after failure");
    expect(() => retained.raw()).toThrow("held after failure");
    expect(() => retained.then(() => undefined)).toThrow("held after failure");
    expect(() => retained.catch(() => undefined)).toThrow("held after failure");
    expect(() => retained.finally(() => undefined)).toThrow(
      "held after failure",
    );
    expect(() => retained.execute()).toThrow("held after failure");
    await cleanupAuthority.run(true, async () => {
      await retained.then((value) => {
        expect(value).toBe("dispatched");
      });
    });
    expect(() => retained.then(() => undefined)).toThrow("held after failure");
    let expired = false;
    const expiredQuery = guardDeferredQuery(rawQuery, () => {
      if (expired) throw new Error("retained SQL expired before dispatch");
    });
    expired = true;
    expect(() => expiredQuery.values()).toThrow("expired before dispatch");
    expect(() => expiredQuery.raw()).toThrow("expired before dispatch");
    expect(() => expiredQuery.then(() => undefined)).toThrow(
      "expired before dispatch",
    );
    expect(() => expiredQuery.catch(() => undefined)).toThrow(
      "expired before dispatch",
    );
    expect(() => expiredQuery.finally(() => undefined)).toThrow(
      "expired before dispatch",
    );
    expect(() => expiredQuery.execute()).toThrow("expired before dispatch");
    expect(calls).toEqual(["values", "raw", "execute"]);
  });

  it("guards the actual PgRaw returned by AppTx.execute until deferred dispatch", async () => {
    let sqlExecutions = 0;
    let held = false;
    let expired = false;
    const cleanupAuthority = new AsyncLocalStorage<boolean>();
    const assertDispatch = () => {
      if (expired) throw new Error("AppTx PgRaw expired before dispatch");
      if (held && cleanupAuthority.getStore() !== true)
        throw new Error("AppTx PgRaw held before dispatch");
    };
    const retained = guardExecuteResult(
      () =>
        new PgRaw<string>(
          async () => {
            sqlExecutions += 1;
            return "dispatched";
          },
          drizzleSql.raw("select 1"),
          { sql: "select 1", params: [] },
          (result) => result,
        ),
      assertDispatch,
    );
    held = true;
    expect(() => retained.execute()).toThrow(
      "AppTx PgRaw held before dispatch",
    );
    await expect(Promise.resolve(retained)).rejects.toThrow(
      "AppTx PgRaw held before dispatch",
    );
    expect(sqlExecutions).toBe(0);

    held = false;
    expired = true;
    expect(() => retained.execute()).toThrow(
      "AppTx PgRaw expired before dispatch",
    );
    await expect(Promise.resolve(retained)).rejects.toThrow(
      "AppTx PgRaw expired before dispatch",
    );
    expect(sqlExecutions).toBe(0);

    expired = false;
    held = true;
    await cleanupAuthority.run(true, async () => {
      await expect(Promise.resolve(retained)).resolves.toBe("dispatched");
    });
    expect(sqlExecutions).toBe(1);
  });

  it("requires exact session roles, raw address, and postmaster identity", () => {
    const expected = {
      databaseOid: 12345,
      serverAddress: "172.17.0.2/32",
      serverPort: 55432,
      postmasterStart: "2026-10-26 12:34:56+00",
    };
    const identity = {
      database_name: targetDatabase,
      session_role: "slowlane_test",
      current_role: "slowlane_test",
      database_owner: "slowlane_test",
      database_oid: "12345",
      version: 180006,
      server_address: "172.17.0.2/32",
      server_port: 55432,
      postmaster_start: expected.postmasterStart,
    };
    expect(isValidPostmasterStart(undefined)).toBe(false);
    expect(isValidPostmasterStart("")).toBe(false);
    expect(matchesAttestedIdentity(identity, expected)).toBe(true);
    expect(
      matchesAttestedIdentity(
        { ...identity, postmaster_start: undefined },
        expected,
      ),
    ).toBe(false);
    expect(
      matchesAttestedIdentity(
        { ...identity, postmaster_start: "other" },
        expected,
      ),
    ).toBe(false);
    expect(
      matchesAttestedIdentity(
        { ...identity, session_role: "postgres" },
        expected,
      ),
    ).toBe(false);
    expect(
      matchesAttestedIdentity(
        { ...identity, current_role: "postgres" },
        expected,
      ),
    ).toBe(false);
    expect(
      matchesAttestedIdentity(
        { ...identity, server_address: "172.17.0.2" },
        expected,
      ),
    ).toBe(false);
  });

  it("validates actual owned backend identity rows before recording ownership", () => {
    expect(
      parseOwnedBackendIdentity([
        { pid: 2401, backend_start: "2026-10-26 12:00:00+00" },
      ]),
    ).toEqual({ pid: 2401, backendStart: "2026-10-26 12:00:00+00" });
    expect(
      parseOwnedBackendIdentity({
        rows: [{ pid: "2401", backend_start: "2026-10-26 12:00:00+00" }],
      }),
    ).toEqual({ pid: 2401, backendStart: "2026-10-26 12:00:00+00" });
    expect(
      parseOwnedBackendIdentity([{ pid: 0, backend_start: "start" }]),
    ).toBe(null);
    expect(parseOwnedBackendIdentity([{ pid: 2401 }])).toBeNull();
    expect(parseOwnedBackendIdentity({ rows: "not an array" })).toBeNull();
  });
});

describe.skipIf(!nativeUrl && !canonicalUrl)(
  "Performance retention lease clocks on guarded native PostgreSQL",
  () => {
    let observedRole = "slowlane_test";
    let admin: ReturnType<typeof postgres> | undefined;
    let observer: ReturnType<typeof postgres> | undefined;
    let fixture: ReturnType<typeof postgres> | undefined;
    let serviceClient: ReturnType<typeof postgres> | undefined;
    let previousDb: unknown;
    let previousFetchDescriptor: PropertyDescriptor | undefined;
    let previousScopes: string | undefined;
    let previousToken: string | undefined;
    let previousSocketConnectDescriptor: PropertyDescriptor | undefined;
    let outboundFetchAttempts = 0;
    let blockedSocketAttempts = 0;
    let schemaCreated = false;
    let workDeadline = 0;
    let activeControlDeadline = 0;
    let cleanupDeadline = 0;
    let cleanupMode = false;
    let cleanupFailureLatched = false;
    let dispatchHalted = false;
    let clientsCloseStarted = false;
    let preserveTarget = false;
    const cleanupSqlAuthority = new AsyncLocalStorage<symbol>();
    const cleanupAuthorityToken = Symbol("owned-retention-cancel");
    const schemaDropAuthorityToken = Symbol("owned-retention-schema-drop");
    const clientCloseAttempts = new Set<string>();
    const cleanupFailures: string[] = [];
    let canonicalMigrations: Record<string, string> = {};
    const runTag = randomUUID().replaceAll("-", "").slice(0, 12);
    const schema = `performance_retention_clock_${randomUUID().replaceAll("-", "")}`;
    const adminApplication = `perf-retention-admin-${runTag}`;
    const observerApplication = `perf-retention-observer-${runTag}`;
    const fixtureApplication = `perf-retention-fixture-${runTag}`;
    const serviceApplication = `perf-retention-service-${runTag}`;
    const activeReleases = new Set<() => void>();
    const activeTasks = new Set<{
      promise: Promise<unknown>;
      settled: boolean;
    }>();
    const ownedServicePids = new Map<number, string>();
    const observedServicePids = new Map<
      number,
      { backendStart: string; query: string; blockingPids: number[] }
    >();

    function remainingWork() {
      const deadline =
        activeControlDeadline > 0
          ? Math.min(workDeadline, activeControlDeadline)
          : workDeadline;
      return Math.max(0, deadline - Date.now());
    }

    function remainingCleanup() {
      return Math.max(0, cleanupDeadline - Date.now());
    }

    function assertSqlDispatch(label: string, cleanupAuthority = false) {
      const authorizedCleanup =
        cleanupAuthority &&
        cleanupMode &&
        [cleanupAuthorityToken, schemaDropAuthorityToken].includes(
          cleanupSqlAuthority.getStore() as symbol,
        );
      const remaining =
        authorizedCleanup || cleanupMode ? remainingCleanup() : remainingWork();
      if (
        !isSqlDispatchAllowed({
          cleanupFailureLatched,
          dispatchHalted,
          cleanupMode,
          privateCleanupAuthority: authorizedCleanup,
          remainingMs: remaining,
        })
      )
        throw new Error(`${label} dispatched outside its absolute deadline`);
    }

    function guardedPostgresClient(
      client: ReturnType<typeof postgres>,
      allowOwnedCancel = false,
    ): ReturnType<typeof postgres> {
      return new Proxy(client, {
        apply(target, _thisArg, args) {
          assertSqlDispatch("Retention fixture SQL", allowOwnedCancel);
          return guardDeferredQuery(Reflect.apply(target, target, args), () =>
            assertSqlDispatch("Retention fixture SQL", allowOwnedCancel),
          );
        },
        get(target, property) {
          const value = Reflect.get(target, property, target);
          if (property === "unsafe")
            return (...args: unknown[]) => {
              assertSqlDispatch("Retention fixture SQL", allowOwnedCancel);
              return guardDeferredQuery(
                Reflect.apply(value, target, args),
                () =>
                  assertSqlDispatch("Retention fixture SQL", allowOwnedCancel),
              );
            };
          if (property === "begin")
            return (...args: unknown[]) => {
              assertSqlDispatch("Retention fixture transaction");
              const callbackIndex = args.findIndex(
                (argument) => typeof argument === "function",
              );
              if (callbackIndex < 0) return Reflect.apply(value, target, args);
              const callback = args[callbackIndex] as (
                transaction: ReturnType<typeof postgres>,
              ) => unknown;
              const wrappedArgs = [...args];
              wrappedArgs[callbackIndex] = (
                transaction: ReturnType<typeof postgres>,
              ) => callback(guardedPostgresClient(transaction));
              return Reflect.apply(value, target, wrappedArgs);
            };
          if (property === "end")
            return (...args: unknown[]) => {
              if (!cleanupMode || remainingCleanup() <= 0)
                throw new Error(
                  "Retention client close exceeded cleanup reserve",
                );
              const requested =
                args[0] && typeof args[0] === "object"
                  ? (args[0] as { timeout?: number })
                  : {};
              const timeout = Math.max(
                0,
                Math.min(requested.timeout ?? 5, remainingCleanup() / 1_000),
              );
              return Reflect.apply(value, target, [{ ...requested, timeout }]);
            };
          return typeof value === "function" ? value.bind(target) : value;
        },
      }) as ReturnType<typeof postgres>;
    }

    function guardQueryBuilder<T>(builder: T): T {
      return guardDeferredQuery(builder, () =>
        assertSqlDispatch("Performance AppTx query builder"),
      );
    }

    function track<T>(promise: Promise<T>): Promise<T> {
      const task = { promise, settled: false };
      activeTasks.add(task);
      void promise.then(
        () => {
          task.settled = true;
          activeTasks.delete(task);
        },
        (error: unknown) => {
          task.settled = true;
          activeTasks.delete(task);
          if (cleanupMode)
            latchCleanupFailure("owned retention work promise", error);
        },
      );
      return promise;
    }

    function gate() {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => (resolve = done));
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        activeReleases.delete(release);
        resolve();
      };
      activeReleases.add(release);
      return { promise, release };
    }

    function latch<T = void>() {
      let settled = false;
      let value: T | undefined;
      let failure: unknown;
      return {
        resolve(next: T) {
          settled = true;
          value = next;
        },
        reject(error: unknown) {
          settled = true;
          failure = error;
        },
        state() {
          return { settled, value, failure };
        },
      };
    }

    async function waitForLatch<T>(
      signal: ReturnType<typeof latch<T>>,
      label: string,
      timeoutMs = 5_000,
    ) {
      const deadline = Math.min(Date.now() + timeoutMs, workDeadline);
      while (!signal.state().settled && Date.now() < deadline) {
        assertWorkRemaining(label);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      const state = signal.state();
      if (!state.settled)
        throw new Error(`${label} was not observed before its deadline`);
      if (state.failure) throw state.failure;
      return state.value as T;
    }

    function beginCleanupReserve() {
      if (cleanupDeadline === 0) cleanupDeadline = Date.now() + 20_000;
    }

    function latchCleanupFailure(label: string, error: unknown) {
      cleanupFailureLatched = true;
      preserveTarget = true;
      cleanupFailures.push(`${label}: ${String(error)}`);
    }

    async function closeOwnedClients() {
      dispatchHalted = true;
      clientsCloseStarted = true;
      const clients: Array<[string, ReturnType<typeof postgres> | undefined]> =
        [
          ["service", serviceClient],
          ["fixture", fixture],
          ["observer", observer],
          ["admin", admin],
        ];
      const closeTasks: Array<{
        name: string;
        promise: Promise<unknown>;
        settled: boolean;
      }> = [];
      for (const [name, client] of clients) {
        if (!client || clientCloseAttempts.has(name)) continue;
        if (remainingCleanup() <= 0) {
          preserveTarget = true;
          latchCleanupFailure(
            `closing owned ${name} client`,
            new Error("shared cleanup reserve expired before close dispatch"),
          );
          continue;
        }
        clientCloseAttempts.add(name);
        try {
          const task = {
            name,
            promise: client.end({
              timeout: Math.min(5, remainingCleanup() / 1_000),
            }),
            settled: false,
          };
          closeTasks.push(task);
          void task.promise.then(
            () => {
              task.settled = true;
            },
            (error: unknown) => {
              task.settled = true;
              preserveTarget = true;
              latchCleanupFailure(`closing owned ${name} client`, error);
            },
          );
        } catch (error) {
          preserveTarget = true;
          latchCleanupFailure(`starting close for owned ${name} client`, error);
        }
      }
      while (closeTasks.some((task) => !task.settled) && remainingCleanup() > 0)
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(25, remainingCleanup())),
        );
      for (const task of closeTasks) {
        if (!task.settled) {
          preserveTarget = true;
          latchCleanupFailure(
            `closing owned ${task.name} client`,
            new Error(
              "close acknowledgement exceeded the shared cleanup reserve",
            ),
          );
        }
      }
    }

    async function drainTrackedTasks() {
      const forcedCloseReserveMs = 6_000;
      while (activeTasks.size && remainingCleanup() > forcedCloseReserveMs)
        await new Promise((resolve) =>
          setTimeout(
            resolve,
            Math.min(25, remainingCleanup() - forcedCloseReserveMs),
          ),
        );
      if (activeTasks.size) await closeOwnedClients();
      while (activeTasks.size && remainingCleanup() > 0)
        await new Promise((resolve) =>
          setTimeout(resolve, Math.min(25, remainingCleanup())),
        );
      if (activeTasks.size)
        latchCleanupFailure(
          "draining retention work",
          new Error(`${activeTasks.size} owned promise(s) remained unsettled`),
        );
    }

    async function drainOwnedControl() {
      if (!activeReleases.size && !activeTasks.size) return;
      beginCleanupReserve();
      const previousMode = cleanupMode;
      cleanupMode = true;
      try {
        try {
          await cancelOwnedServiceBackends();
        } catch (error) {
          preserveTarget = true;
          dispatchHalted = true;
          latchCleanupFailure("cancelling retention work", error);
        }
        for (const release of [...activeReleases]) release();
        await drainTrackedTasks();
      } finally {
        cleanupMode = previousMode;
      }
    }

    function guardedUrl() {
      return guardedTargetUrl(nativeUrl);
    }

    async function verifyReviewedInputsBeforeDdl() {
      const projectRoot = fileURLToPath(
        new URL("../../../../../../", import.meta.url),
      );
      const expected = {
        sourceCommit:
          process.env
            .SLOWLANE_PERFORMANCE_RETENTION_CLOCK_EXPECTED_SOURCE_COMMIT,
        repositorySha256:
          process.env
            .SLOWLANE_PERFORMANCE_RETENTION_CLOCK_EXPECTED_REPOSITORY_SHA256,
        fixtureSha256:
          process.env
            .SLOWLANE_PERFORMANCE_RETENTION_CLOCK_EXPECTED_FIXTURE_SHA256,
        packageSha256:
          process.env
            .SLOWLANE_PERFORMANCE_RETENTION_CLOCK_EXPECTED_PACKAGE_SHA256,
        lockfileSha256:
          process.env
            .SLOWLANE_PERFORMANCE_RETENTION_CLOCK_EXPECTED_LOCKFILE_SHA256,
        nodeVersion:
          process.env
            .SLOWLANE_PERFORMANCE_RETENTION_CLOCK_EXPECTED_NODE_VERSION,
        nodeSha256:
          process.env.SLOWLANE_PERFORMANCE_RETENTION_CLOCK_EXPECTED_NODE_SHA256,
        pnpmVersion:
          process.env
            .SLOWLANE_PERFORMANCE_RETENTION_CLOCK_EXPECTED_PNPM_VERSION,
        pnpmSha256:
          process.env.SLOWLANE_PERFORMANCE_RETENTION_CLOCK_EXPECTED_PNPM_SHA256,
      };
      if (Object.values(expected).some((value) => !value))
        throw new Error(
          "Root-reviewed retention source and tool pins are required before DDL",
        );
      const actualCommit = execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: projectRoot,
        encoding: "utf8",
        timeout: 3_000,
      }).trim();
      const acceptedBase = "ac1558cb6b719d10456dd40682667d4172ccbe1e";
      execFileSync(
        "git",
        ["merge-base", "--is-ancestor", acceptedBase, actualCommit],
        { cwd: projectRoot, stdio: "ignore", timeout: 3_000 },
      );
      const dirty = execFileSync("git", ["status", "--porcelain"], {
        cwd: projectRoot,
        encoding: "utf8",
        timeout: 3_000,
      }).trim();
      const changedPaths = execFileSync(
        "git",
        ["diff", "--name-only", `${acceptedBase}...HEAD`],
        { cwd: projectRoot, encoding: "utf8", timeout: 3_000 },
      )
        .trim()
        .split("\n")
        .filter(Boolean)
        .sort();
      const allowedPaths = [
        "apps/web/src/modules/performance/infrastructure/repository.ts",
        "apps/web/src/modules/performance/infrastructure/retention-lease-clock.postgres.integration.test.ts",
      ].sort();
      if (
        actualCommit !== expected.sourceCommit ||
        dirty ||
        changedPaths.join("\n") !== allowedPaths.join("\n")
      )
        throw new Error(
          "Retention source commit or allowlist differs from root review",
        );

      const repositoryBytes = await readFile(
        new URL("./repository.ts", import.meta.url),
      );
      const fixtureBytes = await readFile(fileURLToPath(import.meta.url));
      const packageBytes = await readFile(
        new URL("../../../../package.json", import.meta.url),
      );
      const lockfileBytes = await readFile(
        new URL("../../../../../../pnpm-lock.yaml", import.meta.url),
      );
      const nodeBytes = await readFile(process.execPath);
      const pnpmPath = execFileSync("which", ["pnpm"], {
        encoding: "utf8",
        timeout: 3_000,
      }).trim();
      const pnpmBytes = await readFile(pnpmPath);
      const pnpmVersion = execFileSync("pnpm", ["--version"], {
        encoding: "utf8",
        timeout: 3_000,
      }).trim();
      const digest = (bytes: Buffer) =>
        createHash("sha256").update(bytes).digest("hex");
      if (
        digest(repositoryBytes) !== expected.repositorySha256 ||
        digest(fixtureBytes) !== expected.fixtureSha256 ||
        digest(packageBytes) !== expected.packageSha256 ||
        digest(lockfileBytes) !== expected.lockfileSha256 ||
        process.version !== expected.nodeVersion ||
        digest(nodeBytes) !== expected.nodeSha256 ||
        pnpmVersion !== expected.pnpmVersion ||
        digest(pnpmBytes) !== expected.pnpmSha256
      )
        throw new Error(
          "Retention reviewed source, dependency, or tool identity changed",
        );

      canonicalMigrations = {};
      for (const [name, expectedHash] of Object.entries(migrationHashes)) {
        const canonical = await readFile(
          new URL(`../../../../drizzle/${name}`, import.meta.url),
          "utf8",
        );
        if (
          createHash("sha256").update(canonical).digest("hex") !== expectedHash
        )
          throw new Error(`Canonical fixture migration changed: ${name}`);
        canonicalMigrations[name] = canonical;
      }
    }

    function installSocketGuard(port = 55432) {
      previousSocketConnectDescriptor = installSocketConnectGuard(
        () => blockedSocketAttempts++,
        port,
      );
    }

    function connectAdmin(url: URL) {
      admin = guardedPostgresClient(
        postgres(url.toString(), {
          max: 1,
          prepare: false,
          connect_timeout: 10,
          connection: {
            application_name: adminApplication,
            statement_timeout: 10_000,
            lock_timeout: 5_000,
          },
        }),
        true,
      );
      return admin;
    }

    async function prepareLegacy() {
      installSocketGuard();
      await verifyReviewedInputsBeforeDdl();
      const url = guardedUrl();
      const expectedOid = Number(
        process.env.SLOWLANE_PERFORMANCE_RETENTION_CLOCK_EXPECTED_DATABASE_OID,
      );
      const expectedAddress =
        process.env
          .SLOWLANE_PERFORMANCE_RETENTION_CLOCK_EXPECTED_SERVER_ADDRESS;
      const expectedPort = Number(
        process.env.SLOWLANE_PERFORMANCE_RETENTION_CLOCK_EXPECTED_SERVER_PORT,
      );
      const expectedPostmasterStart =
        process.env
          .SLOWLANE_PERFORMANCE_RETENTION_CLOCK_EXPECTED_POSTMASTER_START;
      if (
        !Number.isSafeInteger(expectedOid) ||
        expectedOid <= 0 ||
        !isValidRawAddress(expectedAddress) ||
        !Number.isSafeInteger(expectedPort) ||
        expectedPort < 1 ||
        expectedPort > 65535 ||
        !isValidPostmasterStart(expectedPostmasterStart)
      )
        throw new Error(
          "Performance retention target attestation is incomplete",
        );

      const admin = connectAdmin(url);
      const [identity] = await admin`
        select current_database() as database_name,
               session_user as session_role,
               current_user as current_role,
               d.oid::text as database_oid,
               pg_get_userbyid(d.datdba) as database_owner,
               current_setting('server_version_num')::int as version,
               inet_server_addr()::text as server_address,
               inet_server_port() as server_port,
               pg_postmaster_start_time()::text as postmaster_start
        from pg_database d where d.datname=current_database()
      `;
      if (
        !matchesAttestedIdentity(identity, {
          databaseOid: expectedOid,
          serverAddress: expectedAddress,
          serverPort: expectedPort,
          postmasterStart: expectedPostmasterStart,
        })
      )
        throw new Error("Performance retention target identity is invalid");

      return url;
    }

    // Use the same attested disposable PostgreSQL service as Creative deletion
    // or a separately allocated loopback database. Never repurpose the pinned
    // historical rehearsal or relax any of its source and tool checks.
    async function prepareCanonical(raw: string) {
      const target = canonicalTarget(raw);
      const url = new URL(raw);
      installSocketGuard(Number(url.port));
      const start = process.env.PERFORMANCE_RETENTION_POSTMASTER_START;
      if (!isValidPostmasterStart(start))
        throw new Error("Retention server start attestation required");
      const admin = connectAdmin(url);
      const [identity] = await admin`
        SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,
          current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,
          inet_server_port() AS port,d.oid::text AS oid,pg_postmaster_start_time()::text AS started,
          session_user AS session_role,pg_get_userbyid(d.datdba) AS owner
        FROM pg_database d WHERE d.datname=current_database()`;
      observedRole = decodeURIComponent(url.username);
      if (
        !identity ||
        identity.started !== start ||
        identity.session_role !== observedRole ||
        identity.owner !== observedRole
      )
        throw new Error("Retention session or postmaster identity changed");
      target.assertIdentity({
        directory: identity.directory,
        version: identity.version,
        database: identity.database,
        role: identity.role,
        address: identity.address,
        port: identity.port,
        oid: identity.oid,
      });
      target.assertExtensions(
        await admin<{ extname: string; extversion: string; nspname: string }[]>`
        SELECT e.extname,e.extversion,n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
        WHERE e.extname IN ('vector','pgcrypto')`,
      );
      canonicalMigrations = await registeredMigrations();
      return url;
    }

    beforeAll(async () => {
      workDeadline = Date.now() + 240_000;
      cleanupDeadline = 0;
      previousDb = retentionClockDbRef.current;
      previousFetchDescriptor = Object.getOwnPropertyDescriptor(
        globalThis,
        "fetch",
      );
      previousScopes = process.env.INTERNAL_JOB_SCOPES;
      previousToken = process.env.INTERNAL_JOB_TOKEN;
      globalThis.fetch = (async () => {
        outboundFetchAttempts += 1;
        throw new Error(
          "Unexpected outbound request in Performance retention clock test",
        );
      }) as typeof fetch;
      const url = canonicalUrl
        ? await prepareCanonical(canonicalUrl)
        : await prepareLegacy();
      if (!admin) throw new Error("Retention admin unavailable");
      await admin.unsafe(`create schema "${schema}"`);
      schemaCreated = true;
      fixture = guardedPostgresClient(
        postgres(url.toString(), {
          max: 8,
          prepare: false,
          connect_timeout: 10,
          connection: {
            application_name: fixtureApplication,
            search_path: `"${schema}",public`,
            statement_timeout: 10_000,
            lock_timeout: 5_000,
            idle_in_transaction_session_timeout: 20_000,
          },
        }),
      );
      observer = guardedPostgresClient(
        postgres(url.toString(), {
          max: 2,
          prepare: false,
          connect_timeout: 10,
          connection: {
            application_name: observerApplication,
            statement_timeout: 10_000,
            lock_timeout: 5_000,
          },
        }),
      );
      // The registered chain includes LOCK TABLE statements that require the
      // surrounding transaction used by the production migrator.
      await fixture.begin(async (tx) => {
        const migrationNames = Object.keys(canonicalMigrations);
        for (const name of migrationNames) {
          const canonical = canonicalMigrations[name];
          if (canonical === undefined)
            throw new Error(
              `Canonical migration was not pinned before DDL: ${name}`,
            );
          const adapted = canonical
            .replaceAll('"public".', `"${schema}".`)
            .replaceAll(/\bpublic\./g, `"${schema}".`);
          for (const statement of adapted
            .split(/-->\s*statement-breakpoint/g)
            .map((part) => part.trim())
            .filter(Boolean))
            await tx.unsafe(statement);
        }
      });
      serviceClient = postgres(url.toString(), {
        max: 8,
        prepare: false,
        connect_timeout: 10,
        connection: {
          application_name: serviceApplication,
          search_path: `"${schema}",public`,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
          idle_in_transaction_session_timeout: 20_000,
        },
      });
      const drizzleDb = drizzle(serviceClient, { schema: schemaExports });
      const transactionLocalDb = new Proxy(drizzleDb, {
        get(target, property) {
          if (property === "transaction")
            return (callback: (tx: AppTx) => Promise<unknown>) => {
              assertSqlDispatch("Performance AppTx transaction");
              return target.transaction(async (tx) => {
                const guardedTx = new Proxy(tx, {
                  get(transaction, member) {
                    const value = Reflect.get(transaction, member, transaction);
                    if (member === "execute")
                      return (...args: unknown[]) => {
                        return guardExecuteResult(
                          () => Reflect.apply(value, transaction, args),
                          () => assertSqlDispatch("Performance AppTx SQL"),
                        );
                      };
                    if (
                      ["select", "insert", "update", "delete"].includes(
                        String(member),
                      )
                    )
                      return (...args: unknown[]) => {
                        assertSqlDispatch("Performance AppTx query builder");
                        return guardQueryBuilder(
                          Reflect.apply(value, transaction, args),
                        );
                      };
                    return value;
                  },
                }) as AppTx;
                const identityResult = await guardedTx.execute(
                  drizzleSql.raw(
                    "select a.pid::int as pid,a.backend_start::text as backend_start from pg_stat_activity a where a.pid=pg_backend_pid()",
                  ),
                );
                const identity = parseOwnedBackendIdentity(identityResult);
                if (!identity)
                  throw new Error(
                    "Retention service backend ownership probe failed",
                  );
                ownedServicePids.set(identity.pid, identity.backendStart);
                await guardedTx.execute(
                  drizzleSql.raw(`SET LOCAL search_path TO "${schema}",public`),
                );
                return callback(guardedTx);
              });
            };
          return Reflect.get(target, property, target);
        },
      }) as AppDb;
      retentionClockDbRef.current = transactionLocalDb;
      process.env.INTERNAL_JOB_SCOPES = "performance.jobs.run";
      process.env.INTERNAL_JOB_TOKEN =
        "synthetic-performance-retention-clock-service-token-20261026";
    }, 30_000);

    afterAll(async () => {
      beginCleanupReserve();
      cleanupMode = true;
      try {
        expect(outboundFetchAttempts).toBe(0);
        expect(blockedSocketAttempts).toBe(0);
      } catch (error) {
        preserveTarget = true;
        latchCleanupFailure("network guard controls", error);
      }
      const cleanupStep = async (
        label: string,
        minimumAllowanceMs: number,
        dispatch: () => Promise<unknown>,
      ) => {
        const remaining = remainingCleanup();
        if (remaining < minimumAllowanceMs) {
          latchCleanupFailure(
            label,
            new Error(
              "skipped because the shared cleanup reserve was too short",
            ),
          );
          return false;
        }
        try {
          await dispatch();
          return true;
        } catch (error) {
          latchCleanupFailure(label, error);
          return false;
        }
      };
      try {
        let cancellationComplete = false;
        if (clientsCloseStarted) {
          preserveTarget = true;
          latchCleanupFailure(
            "cancelling owned retention backends",
            new Error("owned clients were already force-closed"),
          );
        } else {
          cancellationComplete = await cleanupStep(
            "cancelling owned retention backends",
            10_000,
            () => cancelOwnedServiceBackends(),
          );
          if (!cancellationComplete) {
            preserveTarget = true;
            dispatchHalted = true;
          }
        }
        for (const release of [...activeReleases]) release();
        await drainTrackedTasks();
        if (activeTasks.size) preserveTarget = true;
        if (!preserveTarget && cancellationComplete && schemaCreated && admin)
          await cleanupStep("dropping owned retention schema", 10_000, () => {
            const ownedAdmin = admin;
            if (!ownedAdmin)
              throw new Error(
                "Retention admin client unavailable for schema cleanup",
              );
            return cleanupSqlAuthority.run(
              schemaDropAuthorityToken,
              async () => {
                await ownedAdmin.unsafe(
                  `drop schema if exists "${schema}" cascade`,
                );
              },
            );
          });
        if (!cancellationComplete) preserveTarget = true;
      } finally {
        await closeOwnedClients();
        try {
          retentionClockDbRef.current = previousDb ?? null;
          if (previousScopes === undefined)
            delete process.env.INTERNAL_JOB_SCOPES;
          else process.env.INTERNAL_JOB_SCOPES = previousScopes;
          if (previousToken === undefined)
            delete process.env.INTERNAL_JOB_TOKEN;
          else process.env.INTERNAL_JOB_TOKEN = previousToken;
        } finally {
          try {
            if (previousFetchDescriptor)
              Object.defineProperty(
                globalThis,
                "fetch",
                previousFetchDescriptor,
              );
            else Reflect.deleteProperty(globalThis, "fetch");
          } finally {
            if (previousSocketConnectDescriptor)
              Object.defineProperty(
                net.Socket.prototype,
                "connect",
                previousSocketConnectDescriptor,
              );
          }
        }
      }
      if (cleanupFailures.length)
        throw new Error(
          `Performance retention fixture cleanup failed: ${cleanupFailures.join("; ")}${preserveTarget ? "; target schema preserved" : ""}`,
        );
    }, 40_000);

    function requiredFixture() {
      if (!fixture)
        throw new Error("Performance retention fixture unavailable");
      return fixture;
    }

    function requiredObserver() {
      if (!observer)
        throw new Error("Performance retention observer unavailable");
      return observer;
    }

    function requiredAdmin() {
      if (!admin) throw new Error("Performance retention admin unavailable");
      return admin;
    }

    function assertWorkRemaining(label: string) {
      if (remainingWork() <= 0)
        throw new Error(
          `Performance retention work budget expired before ${label}`,
        );
    }

    function testWithinAbsoluteWork(
      name: string,
      run: () => Promise<unknown>,
      capMs: number,
    ) {
      it(
        name,
        async () => {
          const allowance = Math.min(capMs, remainingWork());
          if (allowance <= 0)
            throw new Error(
              `Performance retention work budget expired before ${name}`,
            );
          const workEnd = Math.min(Date.now() + allowance, workDeadline);
          const previousControlDeadline = activeControlDeadline;
          activeControlDeadline = workEnd;
          let primaryFailure: unknown;
          let hasPrimaryFailure = false;
          let result: unknown;
          try {
            result = await run();
            if (Date.now() > workEnd)
              throw new Error(`${name} exceeded its absolute work allowance`);
          } catch (error) {
            primaryFailure = error;
            hasPrimaryFailure = true;
            preserveTarget = true;
            latchCleanupFailure(`primary failure in ${name}`, error);
          }
          let cleanupFailure: unknown;
          try {
            await drainOwnedControl();
          } catch (error) {
            cleanupFailure = error;
            preserveTarget = true;
            latchCleanupFailure(`cleanup after ${name}`, error);
          } finally {
            activeControlDeadline = previousControlDeadline;
          }
          if (hasPrimaryFailure) throw primaryFailure;
          if (cleanupFailure !== undefined) throw cleanupFailure;
          return result;
        },
        capMs + 20_000,
      );
    }

    async function createWorkspace(label: string) {
      const sql = requiredFixture();
      const ownerId = randomUUID();
      const workspaceId = randomUUID();
      await sql.begin(async (tx) => {
        await tx`insert into users(id,email) values(${ownerId},${`retention-${label}-${ownerId}@fixture.invalid`})`;
        await tx`insert into identity_workspaces(id,name,owner_user_id) values(${workspaceId},${`Retention ${label}`},${ownerId})`;
        await tx`insert into identity_memberships(workspace_id,user_id) values(${workspaceId},${ownerId})`;
      });
      return { workspaceId, ownerId };
    }

    async function seedCurrentJob(
      workspaceId: string,
      input: {
        status?: "queued" | "running" | "done" | "blocked";
        retrySeconds?: number;
        leaseSeconds?: number;
        initiatorUserId?: string;
      } = {},
    ) {
      const sql = requiredFixture();
      const id = randomUUID();
      await sql`insert into performance_retention_jobs(id,workspace_id,initiator_user_id,run_date,status,attempts,fence,lease_until,next_attempt_at)
        values(${id},${workspaceId},${input.initiatorUserId ?? "retention-fixture-owner"},current_date,${input.status ?? "queued"},0,0,
          case when ${input.leaseSeconds ?? null}::int is null then null else clock_timestamp()+(${input.leaseSeconds ?? 0}::text||' seconds')::interval end,
          clock_timestamp()+(${input.retrySeconds ?? -1}::text||' seconds')::interval)`;
      return id;
    }

    async function serviceTransaction<T>(
      workspaceId: string,
      ownerId: string,
      callback: (tx: AppTx) => Promise<T>,
      options: { leaseWait?: boolean } = {},
    ) {
      const capability = serviceCapabilityForCli("performance.jobs.run");
      return track(
        withServiceWorkspaceMutation(
          capability,
          { workspaceId, initiatorUserId: ownerId },
          "owner",
          async (tx, context) => {
            expect(context.role).toBe("owner");
            if (options.leaseWait) {
              await tx.execute(drizzleSql.raw("SET LOCAL lock_timeout='75s'"));
              await tx.execute(
                drizzleSql.raw("SET LOCAL statement_timeout='90s'"),
              );
            }
            return callback(tx);
          },
        ),
      );
    }

    async function runSweep(
      workspaceId: string,
      ownerId: string,
      options: { leaseWait?: boolean } = {},
    ) {
      return serviceTransaction(
        workspaceId,
        ownerId,
        (transaction) =>
          runRetentionSweep({
            workspaceId,
            initiatorUserId: ownerId,
            transaction,
          }),
        options,
      );
    }

    async function snapshotWorkspace(workspaceId: string) {
      const sql = requiredFixture();
      const snapshot: Record<string, unknown> = {};
      for (const table of mutatedWorkspaceTables) {
        assertWorkRemaining(`snapshot ${table}`);
        const [row] = await sql.unsafe(
          `select coalesce(jsonb_agg(to_jsonb(r) order by to_jsonb(r)::text),'[]'::jsonb) as rows
           from "${schema}"."${table}" r where workspace_id=$1`,
          [workspaceId],
        );
        snapshot[table] = row?.rows;
      }
      return snapshot;
    }

    async function databaseClock() {
      const [row] = await requiredObserver()`select clock_timestamp() as value`;
      if (!(row?.value instanceof Date))
        throw new Error("PostgreSQL clock observation was not a Date");
      return row.value;
    }

    async function waitForLockWait(queryFragment: string, timeoutMs = 5_000) {
      const connection = requiredAdmin();
      const deadline = Math.min(
        Date.now() + timeoutMs,
        workDeadline,
        activeControlDeadline || workDeadline,
      );
      while (Date.now() < deadline) {
        const [activity] = await connection`
          select a.pid::int as pid,
                 a.backend_start::text as backend_start,
                 a.query,
                 pg_blocking_pids(a.pid) as blocking_pids,
                 coalesce(array_agg(b.application_name) filter (where b.application_name is not null), '{}') as blocking_apps
          from pg_stat_activity a
          left join pg_stat_activity b on b.pid=any(pg_blocking_pids(a.pid))
          where a.datname=current_database() and a.usename=${observedRole}
            and a.application_name=${serviceApplication}
            and a.wait_event_type='Lock' and a.query ilike ${`%${queryFragment}%`}
          group by a.pid,a.backend_start,a.query
          limit 1`;
        if (activity) {
          const pid = Number(activity.pid);
          if (!Number.isSafeInteger(pid) || pid <= 0)
            throw new Error("Observed retention service PID was invalid");
          if (ownedServicePids.get(pid) !== String(activity.backend_start))
            throw new Error("Retention waiter PID was not owned by this AppTx");
          const apps = activity.blocking_apps as string[];
          if (!apps.includes(fixtureApplication))
            throw new Error(
              "Retention waiter was not blocked by its fixture session",
            );
          observedServicePids.set(pid, {
            backendStart: String(activity.backend_start),
            query: String(activity.query),
            blockingPids: (activity.blocking_pids as number[]).map(Number),
          });
          return {
            pid,
            backendStart: String(activity.backend_start),
            query: String(activity.query),
            blockingPids: (activity.blocking_pids as number[]).map(Number),
          };
        }
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      throw new Error(`Timed out observing retention wait on ${queryFragment}`);
    }

    async function waitForDatabaseTime(target: Date, timeoutMs: number) {
      const deadline = Math.min(
        Date.now() + timeoutMs,
        workDeadline,
        activeControlDeadline || workDeadline,
      );
      let observed = await databaseClock();
      while (observed <= target && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 75));
        observed = await databaseClock();
      }
      if (observed <= target)
        throw new Error("Database clock did not cross the bounded target");
      return observed;
    }

    async function cancelObservedBackend(
      pid: number,
      observed: { backendStart: string; query: string; blockingPids: number[] },
    ) {
      if (
        observed.blockingPids.length === 0 ||
        ownedServicePids.get(pid) !== observed.backendStart ||
        !observed.query
          .toLowerCase()
          .includes("delete from performance_request_keys")
      )
        return false;
      const connection = requiredAdmin();
      const [row] = await connection`
        select pg_cancel_backend(a.pid) as cancelled
        from pg_stat_activity a
        where a.pid=${pid}
          and a.backend_start::text=${observed.backendStart}
          and a.datname=current_database()
          and a.usename=${observedRole}
          and a.application_name=${serviceApplication}
          and a.query=${observed.query}
          and a.wait_event_type='Lock'
          and pg_blocking_pids(a.pid) && ${connection.array(observed.blockingPids)}::int[]
          and exists (
            select 1 from pg_stat_activity b
            where b.pid=any(pg_blocking_pids(a.pid))
              and b.pid=any(${connection.array(observed.blockingPids)}::int[])
              and b.datname=current_database() and b.usename=${observedRole}
              and b.application_name=${fixtureApplication}
          )`;
      return row?.cancelled === true;
    }

    async function cancelOwnedServiceBackends() {
      if (ownedServicePids.size === 0) return;
      return cleanupSqlAuthority.run(cleanupAuthorityToken, async () => {
        const connection = requiredAdmin();
        for (const [pid, backendStart] of ownedServicePids) {
          if (cleanupMode && remainingCleanup() < 10_000)
            throw new Error(
              "Insufficient cleanup reserve to inspect owned backends",
            );
          const [activity] = await connection`
          select a.pid::int as pid,a.backend_start::text as backend_start,a.query,
                 a.wait_event_type,pg_blocking_pids(a.pid) as blocking_pids,
                 coalesce(array_agg(b.application_name) filter (where b.application_name is not null), '{}') as blocking_apps
          from pg_stat_activity a
          left join pg_stat_activity b on b.pid=any(pg_blocking_pids(a.pid))
          where a.pid=${pid} and a.backend_start::text=${backendStart}
            and a.datname=current_database() and a.usename=${observedRole}
            and a.application_name=${serviceApplication} and a.state='active'
          group by a.pid,a.backend_start,a.query,a.wait_event_type
            limit 1`;
          if (!activity) continue;
          const blockingPids = (activity.blocking_pids as number[]).map(Number);
          if (
            activity.wait_event_type === "Lock" &&
            !(activity.blocking_apps as string[]).includes(fixtureApplication)
          )
            throw new Error(
              `Retention AppTx ${pid} waits on an unowned blocker; preserving the target`,
            );
          const observed = {
            backendStart: String(activity.backend_start),
            query: String(activity.query),
            blockingPids,
          };
          observedServicePids.set(pid, observed);
          if (cleanupMode && remainingCleanup() < 10_000)
            throw new Error(
              "Insufficient cleanup reserve to cancel owned backend",
            );
          const [cancelled] = await connection`
          select pg_cancel_backend(a.pid) as cancelled
          from pg_stat_activity a
          where a.pid=${pid} and a.backend_start::text=${observed.backendStart}
            and a.datname=current_database() and a.usename=${observedRole}
            and a.application_name=${serviceApplication} and a.state='active'
            and a.query=${observed.query}
            and (a.wait_event_type is distinct from 'Lock' or exists (
              select 1 from pg_stat_activity b
              where b.pid=any(pg_blocking_pids(a.pid))
                and b.datname=current_database() and b.usename=${observedRole}
                and b.application_name=${fixtureApplication}
              ))`;
          if (cancelled?.cancelled !== true)
            throw new Error(
              `Unable to cancel owned retention AppTx ${pid}; preserving the target`,
            );
        }
      });
    }

    async function seedMutationFamily(workspaceId: string, ownerId: string) {
      const sql = requiredFixture();
      const sourceId = randomUUID();
      const clickId = randomUUID();
      const clickNamespace = randomUUID();
      const conversionNamespace = randomUUID();
      const clickHash = "a".repeat(64);
      const conversionHash = "b".repeat(64);
      const currentConversionId = randomUUID();
      const currentEvent = `current-${randomUUID()}`;
      const oldConversionId = randomUUID();
      const oldEvent = `old-${randomUUID()}`;
      const currentResultId = randomUUID();
      const staleResultId = randomUUID();
      const oldResultId = randomUUID();
      const oldAttributionJobId = randomUUID();
      const oldAdjustmentId = randomUUID();
      const oldLearningId = randomUUID();
      const orphanLearningId = randomUUID();
      const protectedLearningId = randomUUID();
      const oldDecisionId = randomUUID();
      const oldOutboxId = randomUUID();
      const oldMetricId = randomUUID();
      const protectedOldMetricId = randomUUID();
      const currentMetricId = randomUUID();
      const oldMetricHeadKey = `old-${randomUUID()}`;
      const protectedOldMetricHeadKey = `protected-old-${randomUUID()}`;
      const currentMetricHeadKey = `current-${randomUUID()}`;
      const oldCoverageId = randomUUID();
      const protectedCoverageId = randomUUID();
      const oldSyncRunId = randomUUID();
      const oldConsentGeneration = 991;
      const oldRetentionJobId = randomUUID();

      await sql`insert into performance_sources(id,workspace_id,source_key,provider,state)
        values(${sourceId},${workspaceId},${`retention-${sourceId}`},'meta','active')`;

      await sql`insert into performance_token_history_epochs(workspace_id,namespace_id,token_hash)
        values(${workspaceId},${clickNamespace},${clickHash}),
              (${workspaceId},${conversionNamespace},${conversionHash})`;
      await sql`insert into performance_history_coverage(workspace_id,namespace_id,token_hash,interval_start,interval_end,closed_through,complete,verified_at,epoch)
        values(${workspaceId},${clickNamespace},${clickHash},clock_timestamp()-interval '10 days',clock_timestamp()-interval '1 day',clock_timestamp()-interval '1 day',true,clock_timestamp(),0),
              (${workspaceId},${conversionNamespace},${conversionHash},clock_timestamp()-interval '20 days',clock_timestamp()-interval '2 days',clock_timestamp()-interval '2 days',true,clock_timestamp(),0)`;
      await sql`insert into performance_touchpoints(id,workspace_id,source_id,source_event_id,revision,payload_hash,namespace_id,token_hash,placement_id,clicked_at,consent_generation,expires_at)
        values(${clickId},${workspaceId},${sourceId},${`click-${clickId}`},1,${"c".repeat(64)},${clickNamespace},${clickHash},${randomUUID()},clock_timestamp()-interval '2 days',0,clock_timestamp()-interval '1 second')`;

      await sql`insert into performance_conversion_revisions(id,workspace_id,source_id,source_event_id,revision,payload_hash,conversion_type,occurred_at)
        values(${currentConversionId},${workspaceId},${sourceId},${currentEvent},1,${"d".repeat(64)},'purchase',clock_timestamp()-interval '1 day')`;
      await sql`insert into performance_conversion_heads(workspace_id,source_id,source_event_id,revision_id,revision)
        values(${workspaceId},${sourceId},${currentEvent},${currentConversionId},1)`;
      await sql`insert into performance_attribution_results(id,workspace_id,source_id,source_event_id,conversion_revision_id,model_version,calculation_version,history_epoch,consent_generation,input_hash,touchpoint_id,state)
        values(${currentResultId},${workspaceId},${sourceId},${currentEvent},${currentConversionId},'last-click-7d-v1',1,0,0,${"e".repeat(64)},${clickId},'attributed'),
              (${staleResultId},${workspaceId},${sourceId},${currentEvent},${currentConversionId},'last-click-7d-v1',2,0,0,${"f".repeat(64)},null,'unattributed')`;
      await sql`update performance_attribution_results set created_at=clock_timestamp()-interval '400 days'
        where workspace_id=${workspaceId} and id=${staleResultId}`;
      await sql`insert into performance_attribution_heads(workspace_id,source_id,source_event_id,result_id,calculation_version)
        values(${workspaceId},${sourceId},${currentEvent},${currentResultId},1)`;

      await sql`insert into performance_conversion_revisions(id,workspace_id,source_id,source_event_id,revision,payload_hash,conversion_type,occurred_at,token_hash,token_namespace_id)
        values(${oldConversionId},${workspaceId},${sourceId},${oldEvent},1,${"1".repeat(64)},'purchase',clock_timestamp()-interval '400 days',${conversionHash},${conversionNamespace})`;
      await sql`insert into performance_conversion_heads(workspace_id,source_id,source_event_id,revision_id,revision)
        values(${workspaceId},${sourceId},${oldEvent},${oldConversionId},1)`;
      await sql`insert into performance_attribution_results(id,workspace_id,source_id,source_event_id,conversion_revision_id,model_version,calculation_version,history_epoch,consent_generation,input_hash,touchpoint_id,state)
        values(${oldResultId},${workspaceId},${sourceId},${oldEvent},${oldConversionId},'last-click-7d-v1',1,0,0,${"2".repeat(64)},null,'attributed')`;
      await sql`insert into performance_attribution_heads(workspace_id,source_id,source_event_id,result_id,calculation_version)
        values(${workspaceId},${sourceId},${oldEvent},${oldResultId},1)`;
      await sql`insert into performance_attribution_jobs(id,workspace_id,initiator_user_id,source_id,source_event_id,state)
        values(${oldAttributionJobId},${workspaceId},${ownerId},${sourceId},${oldEvent},'queued')`;
      await sql`insert into performance_conversion_adjustments(id,workspace_id,source_id,source_event_id,conversion_source_event_id,revision,payload_hash,conversion_revision_id,amount_minor,currency,reason)
        values(${oldAdjustmentId},${workspaceId},${sourceId},${`adjust-${oldEvent}`},${oldEvent},1,${"3".repeat(64)},${oldConversionId},100,'USD','refund')`;

      await sql`insert into performance_learnings(id,workspace_id,canonical_query,policy_version,evidence_hash,status,created_at)
        values(${oldLearningId},${workspaceId},'{}'::jsonb,'retention-fixture',${"4".repeat(64)},'insufficient',clock_timestamp()-interval '400 days'),
              (${orphanLearningId},${workspaceId},'{}'::jsonb,'retention-fixture',${"5".repeat(64)},'stale',clock_timestamp()-interval '400 days')`;
      await sql`insert into performance_decisions(id,workspace_id,learning_id,actor_id,created_at)
        values(${oldDecisionId},${workspaceId},${oldLearningId},${ownerId},clock_timestamp()-interval '400 days')`;
      await sql`insert into performance_handoff_outbox(id,workspace_id,decision_id,request_key,payload,evidence_hash,authorization_version,created_at,updated_at)
        values(${oldOutboxId},${workspaceId},${oldDecisionId},${`outbox-${oldOutboxId}`},'{}'::jsonb,${"6".repeat(64)},1,clock_timestamp()-interval '400 days',clock_timestamp()-interval '400 days')`;

      await sql`insert into performance_metric_revisions(id,workspace_id,source_id,logical_key,revision_key,revision_order,payload_hash,metric,definition_version,interval_start,interval_end,observation_kind,value,amount_minor,currency,dimensions,provider_as_of)
        values(${oldMetricId},${workspaceId},${sourceId},${oldMetricHeadKey},'old-r1',1,${"7".repeat(64)},'views','views-v1',clock_timestamp()-interval '376 days',clock_timestamp()-interval '375 days','interval',10,null,null,'{}'::jsonb,clock_timestamp()-interval '375 days'),
              (${protectedOldMetricId},${workspaceId},${sourceId},${protectedOldMetricHeadKey},'protected-old-r1',1,${"6".repeat(64)},'clicks','clicks-v1',clock_timestamp()-interval '376 days',clock_timestamp()-interval '375 days','interval',15,null,null,'{}'::jsonb,clock_timestamp()-interval '375 days'),
              (${currentMetricId},${workspaceId},${sourceId},${currentMetricHeadKey},'current-r1',1,${"8".repeat(64)},'impressions','impressions-v1',clock_timestamp()-interval '2 days',clock_timestamp()-interval '1 day','interval',20,null,null,'{}'::jsonb,clock_timestamp()-interval '1 day')`;
      await sql`insert into performance_metric_heads(workspace_id,source_id,logical_key,revision_id,revision_order)
        values(${workspaceId},${sourceId},${oldMetricHeadKey},${oldMetricId},1),
              (${workspaceId},${sourceId},${protectedOldMetricHeadKey},${protectedOldMetricId},1),
              (${workspaceId},${sourceId},${currentMetricHeadKey},${currentMetricId},1)`;
      await sql`insert into performance_learnings(id,workspace_id,canonical_query,policy_version,evidence_revision_ids,evidence_hash,numerator,denominator,status)
        values(${protectedLearningId},${workspaceId},'{}'::jsonb,'retention-fixture',${sql.array([currentMetricId, protectedOldMetricId])}::uuid[],${"9".repeat(64)},1,2,'ready')`;
      await sql`insert into performance_coverage_segments(id,workspace_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,revision_epoch,verified_at,complete)
        values(${oldCoverageId},${workspaceId},${sourceId},'subscribers','subscribers-v1',${"a".repeat(64)},clock_timestamp()-interval '501 days',clock_timestamp()-interval '500 days',1,clock_timestamp()-interval '500 days',true),
              (${protectedCoverageId},${workspaceId},${sourceId},'clicks','clicks-v1',${"b".repeat(64)},clock_timestamp()-interval '376 days',clock_timestamp()-interval '375 days',1,clock_timestamp()-interval '375 days',true)`;

      await sql`insert into performance_sync_runs(id,workspace_id,source_id,request_key,initiator_user_id,range_start,range_end,status,attempt,lease_fence,fetch_generation,created_at,updated_at)
        values(${oldSyncRunId},${workspaceId},${sourceId},${`sync-${oldSyncRunId}`},${ownerId},clock_timestamp()-interval '401 days',clock_timestamp()-interval '400 days','succeeded',1,1,1,clock_timestamp()-interval '400 days',clock_timestamp()-interval '400 days')`;
      await sql`insert into performance_source_import_nonces(workspace_id,source_id,nonce,operation,request_hash,idempotency_key,created_at)
        values(${workspaceId},${sourceId},${`nonce-${oldSyncRunId}`},'conversions',${"b".repeat(64)},${`nonce-key-${oldSyncRunId}`},clock_timestamp()-interval '400 days')`;
      await sql`insert into performance_request_keys(workspace_id,actor_id,operation,idempotency_key,payload_hash,result,status,expires_at,created_at,updated_at)
        values(${workspaceId},${ownerId},'retention-test',${`request-${workspaceId}`},${"c".repeat(64)},'{}'::jsonb,'committed',clock_timestamp()-interval '1 second',clock_timestamp()-interval '400 days',clock_timestamp()-interval '400 days')`;
      await sql`insert into performance_consent_jobs(workspace_id,generation,job_kind,status,attempts,fence,created_at,updated_at)
        values(${workspaceId},${oldConsentGeneration},'erase_linkage','done',1,1,clock_timestamp()-interval '400 days',clock_timestamp()-interval '400 days')`;
      await sql`insert into performance_retention_jobs(id,workspace_id,initiator_user_id,run_date,status,attempts,fence,created_at,updated_at)
        values(${oldRetentionJobId},${workspaceId},${ownerId},current_date-400,'done',1,1,clock_timestamp()-interval '400 days',clock_timestamp()-interval '400 days')`;

      return {
        sourceId,
        clickId,
        currentConversionId,
        currentEvent,
        currentResultId,
        staleResultId,
        oldConversionId,
        oldEvent,
        oldAttributionJobId,
        oldAdjustmentId,
        oldLearningId,
        orphanLearningId,
        protectedLearningId,
        oldDecisionId,
        oldOutboxId,
        oldMetricId,
        protectedOldMetricId,
        currentMetricId,
        oldCoverageId,
        protectedCoverageId,
        oldSyncRunId,
        oldRetentionJobId,
        clickNamespace,
        clickHash,
        conversionNamespace,
        conversionHash,
      };
    }

    testWithinAbsoluteWork(
      "rolls back every eligible retention family when a real 60-second lease expires behind request-key DELETE",
      async () => {
        assertWorkRemaining("real-expiry control");
        const sql = requiredFixture();
        const workspace = await createWorkspace("late-expiry");
        const foreign = await createWorkspace("foreign-sentinel");
        await seedCurrentJob(workspace.workspaceId, {
          retrySeconds: -1,
          initiatorUserId: workspace.ownerId,
        });
        await seedMutationFamily(workspace.workspaceId, workspace.ownerId);
        await seedCurrentJob(foreign.workspaceId, {
          retrySeconds: -1,
          initiatorUserId: foreign.ownerId,
        });
        await sql`insert into performance_request_keys(workspace_id,actor_id,operation,idempotency_key,payload_hash,status,expires_at)
          values(${foreign.workspaceId},${foreign.ownerId},'foreign-sentinel','foreign-key',${"d".repeat(64)},'committed',clock_timestamp()-interval '1 second')`;
        const before = await snapshotWorkspace(workspace.workspaceId);
        const foreignBefore = await snapshotWorkspace(foreign.workspaceId);
        expect(before.performance_touchpoints).toHaveLength(1);
        expect(before.performance_conversion_revisions).toHaveLength(2);
        expect(before.performance_conversion_adjustments).toHaveLength(1);
        expect(before.performance_decisions).toHaveLength(1);
        expect(before.performance_learnings).toHaveLength(3);
        expect(before.performance_metric_revisions).toHaveLength(3);
        expect(before.performance_request_keys).toHaveLength(1);

        const acquired = latch<number>();
        const hold = gate();
        const blocker = track(
          sql
            .begin(async (tx) => {
              await tx`set local idle_in_transaction_session_timeout='90s'`;
              const [backend] = await tx`select pg_backend_pid()::int as pid`;
              await tx`select idempotency_key from performance_request_keys
              where workspace_id=${workspace.workspaceId}
                and actor_id=${workspace.ownerId}
                and operation='retention-test'
                and idempotency_key=${`request-${workspace.workspaceId}`}
              for update`;
              acquired.resolve(Number(backend.pid));
              await hold.promise;
            })
            .catch((error: unknown) => {
              acquired.reject(error);
              throw error;
            }),
        );
        const blockerPid = await waitForLatch(
          acquired,
          "acquiring unchanged request-key blocker",
        );
        const beforeCall = await databaseClock();
        const pending = track(
          serviceTransaction(
            workspace.workspaceId,
            workspace.ownerId,
            (transaction) =>
              runRetentionSweep({
                workspaceId: workspace.workspaceId,
                initiatorUserId: workspace.ownerId,
                transaction,
              }),
            { leaseWait: true },
          ).then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          ),
        );
        const waiter = await waitForLockWait("performance_request_keys");
        expect(waiter.query.toLowerCase()).toContain(
          "delete from performance_request_keys",
        );
        expect(waiter.blockingPids).toContain(blockerPid);
        const blockedAt = await databaseClock();
        const latestPossibleExpiry = new Date(beforeCall.getTime() + 60_000);
        expect(blockedAt.getTime()).toBeLessThan(
          latestPossibleExpiry.getTime(),
        );
        const conservativeExpiryBound = new Date(blockedAt.getTime() + 60_000);
        try {
          await waitForDatabaseTime(conservativeExpiryBound, 75_000);
        } finally {
          hold.release();
          await blocker;
        }
        const outcome = await pending;
        expect("error" in outcome).toBe(true);
        if ("error" in outcome)
          expect(outcome.error).toMatchObject({
            code: "CONFLICT",
            status: 409,
            message: "Retention lease expired before commit",
          });
        expect(await snapshotWorkspace(workspace.workspaceId)).toEqual(before);
        expect(await snapshotWorkspace(foreign.workspaceId)).toEqual(
          foreignBefore,
        );
      },
      100_000,
    );

    testWithinAbsoluteWork(
      "deletes each seeded eligible family while preserving current heads and referenced evidence",
      async () => {
        assertWorkRemaining("full retention positive control");
        const sql = requiredFixture();
        const workspace = await createWorkspace("full-positive");
        const jobId = await seedCurrentJob(workspace.workspaceId, {
          retrySeconds: -1,
          initiatorUserId: workspace.ownerId,
        });
        const seeded = await seedMutationFamily(
          workspace.workspaceId,
          workspace.ownerId,
        );
        const result = await runSweep(workspace.workspaceId, workspace.ownerId);
        expect(result).toMatchObject({
          state: "done",
          expiredClicks: 1,
          expiredTokens: 1,
          expiredNonces: 1,
          expiredTokenEpochs: 2,
          erasedOldFacts: {
            decisions: 1,
            learnings: 2,
            conversions: 1,
            attributionResults: 1,
            metricRevisions: 1,
            coverage: 1,
            syncRuns: 1,
            requestKeys: 1,
            consentJobs: 1,
            retentionJobs: 1,
          },
        });
        const [currentClick] =
          await sql`select id from performance_touchpoints where workspace_id=${workspace.workspaceId} and id=${seeded.clickId}`;
        const [oldConversion] =
          await sql`select id from performance_conversion_revisions where workspace_id=${workspace.workspaceId} and id=${seeded.oldConversionId}`;
        const [oldAdjustment] =
          await sql`select id from performance_conversion_adjustments where workspace_id=${workspace.workspaceId} and id=${seeded.oldAdjustmentId}`;
        const [oldLearning] =
          await sql`select id from performance_learnings where workspace_id=${workspace.workspaceId} and id in (${seeded.oldLearningId},${seeded.orphanLearningId})`;
        const [protectedLearning] =
          await sql`select id,evidence_revision_ids from performance_learnings where workspace_id=${workspace.workspaceId} and id=${seeded.protectedLearningId}`;
        const [currentAttribution] =
          await sql`select h.result_id,r.touchpoint_id,r.state from performance_attribution_heads h join performance_attribution_results r on r.workspace_id=h.workspace_id and r.id=h.result_id where h.workspace_id=${workspace.workspaceId} and h.source_id=${seeded.sourceId} and h.source_event_id=${seeded.currentEvent}`;
        const [currentMetricHead] =
          await sql`select revision_id from performance_metric_heads where workspace_id=${workspace.workspaceId} and revision_id=${seeded.currentMetricId}`;
        const [protectedOldMetricHead] =
          await sql`select revision_id from performance_metric_heads where workspace_id=${workspace.workspaceId} and revision_id=${seeded.protectedOldMetricId}`;
        const [oldMetric] =
          await sql`select id from performance_metric_revisions where workspace_id=${workspace.workspaceId} and id=${seeded.oldMetricId}`;
        const [protectedOldMetric] =
          await sql`select id from performance_metric_revisions where workspace_id=${workspace.workspaceId} and id=${seeded.protectedOldMetricId}`;
        const [oldCoverage] =
          await sql`select id from performance_coverage_segments where workspace_id=${workspace.workspaceId} and id=${seeded.oldCoverageId}`;
        const [protectedCoverage] =
          await sql`select id from performance_coverage_segments where workspace_id=${workspace.workspaceId} and id=${seeded.protectedCoverageId}`;
        const [oldSyncRun] =
          await sql`select id from performance_sync_runs where workspace_id=${workspace.workspaceId} and id=${seeded.oldSyncRunId}`;
        const [terminalJob] =
          await sql`select status,attempts,fence,lease_until from performance_retention_jobs where workspace_id=${workspace.workspaceId} and id=${jobId}`;
        expect(currentClick).toBeUndefined();
        expect(oldConversion).toBeUndefined();
        expect(oldAdjustment).toBeUndefined();
        expect(oldLearning).toBeUndefined();
        expect(protectedLearning?.id).toBe(seeded.protectedLearningId);
        expect(protectedLearning?.evidence_revision_ids).toContain(
          seeded.currentMetricId,
        );
        expect(protectedLearning?.evidence_revision_ids).toContain(
          seeded.protectedOldMetricId,
        );
        expect(currentAttribution).toMatchObject({
          result_id: seeded.currentResultId,
          touchpoint_id: null,
          state: "unknown_history",
        });
        expect(currentMetricHead?.revision_id).toBe(seeded.currentMetricId);
        expect(protectedOldMetric?.id).toBe(seeded.protectedOldMetricId);
        expect(protectedOldMetricHead?.revision_id).toBe(
          seeded.protectedOldMetricId,
        );
        expect(oldMetric).toBeUndefined();
        expect(oldCoverage).toBeUndefined();
        expect(protectedCoverage?.id).toBe(seeded.protectedCoverageId);
        expect(oldSyncRun).toBeUndefined();
        expect(terminalJob).toMatchObject({
          status: "done",
          attempts: 1,
          fence: "1",
          lease_until: null,
        });
      },
      45_000,
    );

    testWithinAbsoluteWork(
      "commits an empty live sweep with an exact attempt and fence increment",
      async () => {
        assertWorkRemaining("live positive");
        const workspace = await createWorkspace("live-positive");
        const jobId = await seedCurrentJob(workspace.workspaceId, {
          retrySeconds: -1,
          initiatorUserId: workspace.ownerId,
        });
        const result = await runSweep(workspace.workspaceId, workspace.ownerId);
        expect(result).toMatchObject({
          state: "done",
          expiredClicks: 0,
          expiredTokens: 0,
        });
        const [job] =
          await requiredFixture()`select id,status,attempts,fence,lease_until from performance_retention_jobs where workspace_id=${workspace.workspaceId} and id=${jobId}`;
        expect(job).toMatchObject({
          id: jobId,
          status: "done",
          attempts: 1,
          fence: "1",
          lease_until: null,
        });
      },
      30_000,
    );

    testWithinAbsoluteWork(
      "preserves all rows when the Identity caller aborts after valid retention work",
      async () => {
        assertWorkRemaining("caller abort control");
        const sql = requiredFixture();
        const workspace = await createWorkspace("caller-abort");
        await seedCurrentJob(workspace.workspaceId, {
          retrySeconds: -1,
          initiatorUserId: workspace.ownerId,
        });
        await sql`insert into performance_request_keys(workspace_id,actor_id,operation,idempotency_key,payload_hash,status,expires_at)
        values(${workspace.workspaceId},${workspace.ownerId},'abort-test',${`abort-${workspace.workspaceId}`},${"e".repeat(64)},'committed',clock_timestamp()-interval '1 second')`;
        const before = await snapshotWorkspace(workspace.workspaceId);
        await expect(
          serviceTransaction(
            workspace.workspaceId,
            workspace.ownerId,
            async (transaction) => {
              const result = await runRetentionSweep({
                workspaceId: workspace.workspaceId,
                initiatorUserId: workspace.ownerId,
                transaction,
              });
              expect(result.state).toBe("done");
              throw new Error("controlled Identity caller abort");
            },
          ),
        ).rejects.toThrow("controlled Identity caller abort");
        expect(await snapshotWorkspace(workspace.workspaceId)).toEqual(before);
      },
      30_000,
    );

    testWithinAbsoluteWork(
      "rolls back all prior mutation families when its fixture-owned blocked backend is cancelled",
      async () => {
        assertWorkRemaining("owned backend cancellation control");
        const sql = requiredFixture();
        const workspace = await createWorkspace("owned-cancel");
        await seedCurrentJob(workspace.workspaceId, {
          retrySeconds: -1,
          initiatorUserId: workspace.ownerId,
        });
        await seedMutationFamily(workspace.workspaceId, workspace.ownerId);
        const before = await snapshotWorkspace(workspace.workspaceId);
        const acquired = latch<number>();
        const hold = gate();
        const blocker = track(
          sql
            .begin(async (tx) => {
              const [backend] = await tx`select pg_backend_pid()::int as pid`;
              await tx`select idempotency_key from performance_request_keys
            where workspace_id=${workspace.workspaceId}
              and actor_id=${workspace.ownerId}
              and operation='retention-test'
              and idempotency_key=${`request-${workspace.workspaceId}`}
            for update`;
              acquired.resolve(Number(backend.pid));
              await hold.promise;
            })
            .catch((error: unknown) => {
              acquired.reject(error);
              throw error;
            }),
        );
        const blockerPid = await waitForLatch(
          acquired,
          "acquiring cancellation blocker",
        );
        const pending = track(
          serviceTransaction(
            workspace.workspaceId,
            workspace.ownerId,
            (transaction) =>
              runRetentionSweep({
                workspaceId: workspace.workspaceId,
                initiatorUserId: workspace.ownerId,
                transaction,
              }),
          ).then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          ),
        );
        try {
          const waiter = await waitForLockWait("performance_request_keys");
          expect(waiter.blockingPids).toContain(blockerPid);
          expect(
            await cancelObservedBackend(waiter.pid, {
              backendStart: waiter.backendStart,
              query: waiter.query,
              blockingPids: waiter.blockingPids,
            }),
          ).toBe(true);
        } finally {
          hold.release();
          await blocker;
        }
        const outcome = await pending;
        expect("error" in outcome).toBe(true);
        expect(await snapshotWorkspace(workspace.workspaceId)).toEqual(before);
      },
      30_000,
    );

    testWithinAbsoluteWork(
      "claims queued work after a Workspace lock wait makes its retry due",
      async () => {
        assertWorkRemaining("Workspace wait control");
        const sql = requiredFixture();
        const workspace = await createWorkspace("workspace-wait");
        const jobId = await seedCurrentJob(workspace.workspaceId, {
          retrySeconds: 2,
          initiatorUserId: workspace.ownerId,
        });
        const [jobBefore] =
          await sql`select next_attempt_at from performance_retention_jobs where id=${jobId}`;
        const dueAt = jobBefore.next_attempt_at as Date;
        const acquired = latch<number>();
        const hold = gate();
        const blocker = track(
          sql
            .begin(async (tx) => {
              const [backend] = await tx`select pg_backend_pid()::int as pid`;
              await tx`select id from identity_workspaces where id=${workspace.workspaceId} for update`;
              acquired.resolve(Number(backend.pid));
              await hold.promise;
            })
            .catch((error: unknown) => {
              acquired.reject(error);
              throw error;
            }),
        );
        const blockerPid = await waitForLatch(
          acquired,
          "acquiring Workspace blocker",
        );
        const pending = track(
          runSweep(workspace.workspaceId, workspace.ownerId).then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          ),
        );
        try {
          const waiter = await waitForLockWait("identity_workspaces");
          expect(waiter.blockingPids).toContain(blockerPid);
          await waitForDatabaseTime(dueAt, 5_000);
        } finally {
          hold.release();
          await blocker;
        }
        const outcome = await pending;
        expect(outcome).toHaveProperty("value");
        if ("value" in outcome)
          expect(outcome.value).toMatchObject({ state: "done" });
        const [job] =
          await sql`select status,attempts,fence from performance_retention_jobs where id=${jobId}`;
        expect(job).toMatchObject({ status: "done", attempts: 1, fence: "1" });
      },
      30_000,
    );

    testWithinAbsoluteWork(
      "rechecks queued eligibility after waiting on the exact retention job row",
      async () => {
        assertWorkRemaining("retention row wait control");
        const sql = requiredFixture();
        const workspace = await createWorkspace("job-row-wait");
        const jobId = await seedCurrentJob(workspace.workspaceId, {
          retrySeconds: 2,
          initiatorUserId: workspace.ownerId,
        });
        const [jobBefore] =
          await sql`select next_attempt_at from performance_retention_jobs where id=${jobId}`;
        const dueAt = jobBefore.next_attempt_at as Date;
        const acquired = latch<number>();
        const hold = gate();
        const blocker = track(
          sql
            .begin(async (tx) => {
              const [backend] = await tx`select pg_backend_pid()::int as pid`;
              await tx`select id from performance_retention_jobs where workspace_id=${workspace.workspaceId} and run_date=current_date for update`;
              acquired.resolve(Number(backend.pid));
              await hold.promise;
            })
            .catch((error: unknown) => {
              acquired.reject(error);
              throw error;
            }),
        );
        const blockerPid = await waitForLatch(
          acquired,
          "acquiring retention row blocker",
        );
        const pending = track(
          runSweep(workspace.workspaceId, workspace.ownerId).then(
            (value) => ({ value }),
            (error: unknown) => ({ error }),
          ),
        );
        try {
          const waiter = await waitForLockWait(
            "select id from performance_retention_jobs",
          );
          expect(waiter.blockingPids).toContain(blockerPid);
          await waitForDatabaseTime(dueAt, 5_000);
        } finally {
          hold.release();
          await blocker;
        }
        const outcome = await pending;
        expect(outcome).toHaveProperty("value");
        if ("value" in outcome)
          expect(outcome.value).toMatchObject({ state: "done" });
        const [job] =
          await sql`select status,attempts,fence from performance_retention_jobs where id=${jobId}`;
        expect(job).toMatchObject({ status: "done", attempts: 1, fence: "1" });
      },
      30_000,
    );

    testWithinAbsoluteWork(
      "preserves done, blocked, live-running, and future-retry not-claimable outcomes",
      async () => {
        assertWorkRemaining("not-claimable controls");
        for (const state of ["done", "blocked", "running", "queued"] as const) {
          const sql = requiredFixture();
          const workspace = await createWorkspace(`not-claimable-${state}`);
          const jobId = await seedCurrentJob(workspace.workspaceId, {
            status: state,
            retrySeconds: state === "queued" ? 60 : -1,
            leaseSeconds: state === "running" ? 60 : undefined,
            initiatorUserId: workspace.ownerId,
          });
          const before = await snapshotWorkspace(workspace.workspaceId);
          expect(
            await runSweep(workspace.workspaceId, workspace.ownerId),
          ).toMatchObject({
            state: "not_claimable",
            expiredClicks: 0,
            expiredTokens: 0,
          });
          expect(await snapshotWorkspace(workspace.workspaceId)).toEqual(
            before,
          );
          const [job] =
            await sql`select id,status,attempts,fence from performance_retention_jobs where id=${jobId}`;
          expect(job).toMatchObject({
            id: jobId,
            status: state,
            attempts: 0,
            fence: "0",
          });
        }
      },
      45_000,
    );

    testWithinAbsoluteWork(
      "schedules bounded continuation from database time and completes after it becomes due",
      async () => {
        assertWorkRemaining("retention continuation control");
        const sql = requiredFixture();
        const workspace = await createWorkspace("continuation");
        const jobId = await seedCurrentJob(workspace.workspaceId, {
          retrySeconds: -1,
          initiatorUserId: workspace.ownerId,
        });
        const keys = Array.from(
          { length: 500 },
          (_, index) => `retention-batch-${workspace.workspaceId}-${index}`,
        );
        await sql`insert into performance_request_keys(workspace_id,actor_id,operation,idempotency_key,payload_hash,result,status,expires_at)
        select ${workspace.workspaceId},${workspace.ownerId},'retention-batch',key,${"f".repeat(64)},'{}'::jsonb,'committed',clock_timestamp()-interval '1 second'
        from unnest(${sql.array(keys)}::text[]) as key`;
        const first = await runSweep(workspace.workspaceId, workspace.ownerId);
        expect(first).toMatchObject({
          state: "queued",
          erasedOldFacts: { requestKeys: 500 },
        });
        const [continued] =
          await sql`select status,attempts,fence,next_attempt_at,lease_until from performance_retention_jobs where id=${jobId}`;
        expect(continued).toMatchObject({
          status: "queued",
          attempts: 1,
          fence: "1",
          lease_until: null,
        });
        const [schedule] =
          await sql`select next_attempt_at>clock_timestamp() as future,
        next_attempt_at<=clock_timestamp()+interval '1 second' as within_one_second
        from performance_retention_jobs where id=${jobId}`;
        expect(schedule).toMatchObject({
          future: true,
          within_one_second: true,
        });
        const dueAt = continued.next_attempt_at as Date;
        await waitForDatabaseTime(dueAt, 3_000);
        expect(
          await runSweep(workspace.workspaceId, workspace.ownerId),
        ).toMatchObject({ state: "done" });
        const [final] =
          await sql`select status,attempts,fence from performance_retention_jobs where id=${jobId}`;
        expect(final).toMatchObject({
          status: "done",
          attempts: 2,
          fence: "2",
        });
        const [remaining] =
          await sql`select count(*)::int as count from performance_request_keys where workspace_id=${workspace.workspaceId}`;
        expect(remaining.count).toBe(0);
      },
      45_000,
    );
  },
);
