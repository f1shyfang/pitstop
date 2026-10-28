import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { builtinModules, createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import postgres from "postgres";
import { sql as drizzleSql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as dbSchema from "@/lib/db/schema";
import type { AppDb } from "@/lib/db";
import { requireActor } from "@/lib/auth/actor";
import { removeMemberWithDb } from "@/modules/identity/application/workspaces";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { createMediaRecoveryRunner, type MediaRecoveryRepository } from "../../application/media-recovery";
import type { MediaProbePort, MediaQuotaPort, MediaUploadRepository, PrivateObjectStoragePort, RecoverableMediaUpload } from "../../application/media-service";
import type { CreativeSql, CreativeSqlTransaction } from "../postgres-creative-repository";
import { creativeMedia } from "../schema";
import { createAppMediaRecoverySql } from "./app-media-recovery-sql";
import { createPostgresMediaRecoveryRepository } from "./postgres-media-recovery-repository";
import { createPostgresMediaUploadRepository } from "./postgres-media-repository";

const clerk = vi.hoisted(() => ({ userId: "", sessionId: "" }));
const dbHarness = vi.hoisted(() => ({ database: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@clerk/nextjs/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@clerk/nextjs/server")>()),
  auth: async () => ({ userId: clerk.userId, sessionId: clerk.sessionId }),
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  getDb: () => dbHarness.database,
}));

const FIXTURE_PATH = fileURLToPath(import.meta.url);
const runtimeRequire = createRequire(import.meta.url);
const REPO_ROOT = resolve(dirname(FIXTURE_PATH), "../../../../../../..");
const MIGRATION_ROOT = fileURLToPath(new URL("../../../../../drizzle/", import.meta.url));
const PLAN_PATH = fileURLToPath(new URL("../../../../../../../docs/slowlane/recovery/creative-c2-native-acceptance-plan-cloud-2026-10-28.md", import.meta.url));
const DATABASE_NAME = "slowlane_test_creative_c2_native_20261028";
const CLIENT_URL = `postgres://slowlane_test@127.0.0.1:55432/${DATABASE_NAME}`;
const PURPOSE = "slowlane-creative-c2-native-acceptance";
const CLEANUP_QUERY_AUTHORITY = Symbol("private-Creative-C2-cleanup-query-authority");
const NODE_PATH = "/workspace/slowlane-toolchain/node_modules/.bin/node";
const PNPM_PATH = "/workspace/slowlane-toolchain/node_modules/pnpm/pnpm";
const CANONICAL = {
  "0000_create_users.sql": "f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f",
  "0001_sudden_salo.sql": "7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070",
  "0002_identity_foundation.sql": "cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e",
  "0006_creative.sql": "562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749",
} as const;

type RootAuthority = {
  purpose: typeof PURPOSE;
  version: 1;
  source: {
    head: string;
    tree: string;
    planSha256: string;
    fixtureSha256: string;
    loadedSourceSha256: string;
    canonicalSha256: Record<keyof typeof CANONICAL, string>;
    lockSha256: string;
    packageManifestSha256: string;
    resolvedDependencyRoots: Array<{ path: string; sha256: string }>;
    node: { path: string; realpath: string; sha256: string; version: string };
    pnpm: { path: string; realpath: string; sha256: string; version: string };
  };
  target: {
    database: typeof DATABASE_NAME;
    oid: string;
    role: "slowlane_test";
    owner: "slowlane_test";
    currentUser: "slowlane_test";
    sessionUser: "slowlane_test";
    serverAddress: string;
    serverPort: 5432;
    serverVersionNum: 180006;
    postmasterStart: string;
  };
  window: {
    issuedAt: string;
    workUntil: string;
    cleanupUntil: string;
    expiresAt: string;
    maximumSuiteMs: 180000;
    maximumCaseMs: 30000;
    maximumCleanupMs: 20000;
  };
  cleanup: { retainTarget: true; allowFixtureControlRemoval: boolean };
};

const rawUrl = process.env.SLOWLANE_TEST_CREATIVE_C2_DATABASE_URL;
const rawAuthority = process.env.SLOWLANE_TEST_CREATIVE_C2_ROOT_AUTHORITY;
const nativeRequested = rawUrl !== undefined || rawAuthority !== undefined;
const nativeEnabled = rawUrl !== undefined && rawAuthority !== undefined;
const NATIVE_PREFLIGHT_STARTED = performance.now();
const benchmarkOptIn = process.env.SLOWLANE_CREATIVE_C2_OFFLINE_TOOLCHAIN_BENCHMARK;
if (benchmarkOptIn !== undefined && benchmarkOptIn !== "run-root-approved-offline-only")
  throw new Error("Malformed Creative C2 offline benchmark opt-in; no benchmark or native work started.");
const benchmarkCase = benchmarkOptIn === "run-root-approved-offline-only" ? it : it.skip;
const nativeSuite = nativeEnabled ? describe : describe.skip;
const earlyAuthority = nativeEnabled ? parseAuthority() : undefined;
type OwnedBackendIdentity = { pid: number; backendStart: string; datid: number; database: string; role: string; applicationName: string };
let authority: RootAuthority | undefined;
let client: ReturnType<typeof postgres> | undefined;
let cleanupClient: ReturnType<typeof postgres> | undefined;
let appDb: ReturnType<typeof drizzle<typeof dbSchema>> | undefined;
let recovery: ReturnType<typeof createPostgresMediaRecoveryRepository> | undefined;
let uploads: ReturnType<typeof createPostgresMediaUploadRepository> | undefined;
let fixtureControlsCreated = false;
let restoreNetworkGuards: (() => void) | undefined;
let suiteDeadlineMonotonic = 0;
let caseDeadlineMonotonic = 0;
let setupDeadlineMonotonic = 0;
let ordinaryDispatchClosed = false;
let currentCaseName = "";
let currentCaseAuthority: Readonly<{ name: string; deadlineMonotonic: number }> | undefined;
let holdReason: string | undefined;
let cleanupDeadlineMonotonic = 0;
const activeOperations = new Map<number, { label: string; appName: string; sql?: string; started: number; original: PromiseLike<unknown> | object }>();
const operationHistory: Array<{ label: string; appName: string; sql?: string; settled: "fulfilled" | "rejected"; error?: string }> = [];
const ownedClients: Array<{ client: ReturnType<typeof postgres>; applicationName: string; backends: OwnedBackendIdentity[] }> = [];
const runCleanupController = makeCleanupController();
const originalUnsafeMethods = new WeakMap<object, (...args: unknown[]) => unknown>();
const releaseGates = new Set<() => void>();
let operationId = 0;
const networkGuardCounters = { permittedTcp: 0, rejectedTcp: 0, rejectedOther: 0 };
const originalJobToken = process.env.INTERNAL_JOB_TOKEN;
const originalJobScopes = process.env.INTERNAL_JOB_SCOPES;

function sha256(bytes: Uint8Array | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

function snapshotRowsByIds(ids: string[]) {
  return requireClient().unsafe("SELECT to_jsonb(m) AS row FROM creative_media m WHERE id=ANY($1::uuid[]) ORDER BY workspace_id,id", [ids]).then((rows) => rows.map((item) => item.row));
}

function tracedRepository(repository: MediaRecoveryRepository, visits: string[]) : MediaRecoveryRepository {
  return {
    ...repository,
    async listRecoverable(input) {
      const rows = await repository.listRecoverable(input);
      visits.push(...rows.map((row) => row.id));
      return rows;
    },
  };
}

function requireClient() {
  if (!client) throw new Error("Native Creative C2 client is not connected.");
  return client;
}

function requireRecovery() {
  if (!recovery || !uploads) throw new Error("Native Creative C2 repositories are not connected.");
  return { recovery, uploads };
}

function nativeCaseTimeout(maximumMs = 50_000) {
  if (!earlyAuthority) return maximumMs;
  return Math.max(1, Math.min(maximumMs, Date.parse(earlyAuthority.window.workUntil) - Date.now()));
}

function latchHold(reason: string) { holdReason ??= reason; }

function assertWorkActive(label: string, sql?: string) {
  if (ordinaryDispatchClosed) throw new Error(`Creative C2 HOLD (cleanup has permanently closed ordinary work); refused ${label}.`);
  if (holdReason) throw new Error(`Creative C2 HOLD (${holdReason}); refused ${label}.`);
  const grant = authority ?? earlyAuthority;
  if (!grant) throw new Error(`Creative C2 HOLD (root authority unavailable); refused ${label}.`);
  const caseDeadline = currentCaseAuthority?.deadlineMonotonic ?? caseDeadlineMonotonic;
  if (Date.now() >= Date.parse(grant.window.workUntil) || performance.now() >= suiteDeadlineMonotonic
    || (caseDeadline > 0 && performance.now() >= caseDeadline)
    || (setupDeadlineMonotonic > 0 && currentCaseName === "" && performance.now() >= setupDeadlineMonotonic)) {
    latchHold(`work/case deadline reached before ${label}`);
    throw new Error(`Creative C2 HOLD (deadline); refused ${label}.`);
  }
  void sql;
}

function assertCleanupActive(label: string) {
  if (!authority || Date.now() >= Date.parse(authority.window.expiresAt) || !cleanupDeadlineMonotonic
    || performance.now() >= cleanupDeadlineMonotonic || Date.now() >= Date.parse(authority.window.cleanupUntil)) {
    latchHold(`shared cleanup deadline reached before ${label}`);
    throw new Error(`Creative C2 HOLD (cleanup deadline); refused ${label}.`);
  }
}

function trackPromise<T extends PromiseLike<unknown> | object>(original: T, label: string, appName: string, sql?: string): T {
  if (!original || typeof (original as { then?: unknown }).then !== "function") return original;
  const id = ++operationId;
  activeOperations.set(id, { label, appName, sql, started: performance.now(), original });
  const observe = original instanceof Promise
    ? Promise.prototype.then.call(original, undefined, undefined) as Promise<unknown>
    : Promise.resolve(original);
  observe.then(
    () => { activeOperations.delete(id); operationHistory.push({ label, appName, sql, settled: "fulfilled" }); },
    (error: unknown) => { activeOperations.delete(id); operationHistory.push({ label, appName, sql, settled: "rejected", error: String(error) }); },
  );
  return original;
}

async function waitWithinDeadline<T>(original: PromiseLike<T>, deadlineMonotonic: number, label: string): Promise<T> {
  const milliseconds = deadlineMonotonic - performance.now();
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) throw new Error(`Creative C2 HOLD: ${label} has no remaining deadline.`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([Promise.resolve(original), new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Creative C2 HOLD: ${label} did not acknowledge before deadline.`)), milliseconds);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

function makeBoundedSetupController() {
  return async <T>(run: () => Promise<T>, deadlineMonotonic: number, label: string, onHold: (reason: string) => void = latchHold): Promise<T> => {
    const original = Promise.resolve().then(run);
    const registered = trackPromise(original, `setup:${label}`, `setup:${label}`);
    try { return await waitWithinDeadline(registered, deadlineMonotonic, label); }
    catch (error) {
      onHold(`setup ${label} failed or exceeded its root allowance: ${String(error)}`);
      throw error;
    }
  };
}

async function awaitSetupChild<T>(label: string, start: () => PromiseLike<T>): Promise<T> {
  assertWorkActive(`start setup child ${label}`);
  const original = start();
  const registered = trackPromise(original, `setup-child:${label}`, "setup-child");
  return waitWithinDeadline(registered, setupDeadlineMonotonic, `setup child ${label}`);
}

type CleanupControllerResult = {
  completed: boolean;
  verified: boolean;
  cancelled: boolean;
  drained: boolean;
  closed: boolean;
  errors: unknown[];
};

function makeCleanupController() {
  let invocation: Promise<CleanupControllerResult> | undefined;
  return (input: {
    deadlineMonotonic: number;
    closeReserveMs: number;
    verify: () => Promise<void>;
    cancel: () => Promise<void>;
    drain: () => Promise<void>;
    closeAll: (deadlineMonotonic: number) => Promise<void>;
  }) => {
    if (invocation) return invocation;
    invocation = (async () => {
      const errors: unknown[] = [];
      const result = { verified: false, cancelled: false, drained: false, closed: false };
      const phaseDeadline = Math.max(performance.now(), input.deadlineMonotonic - input.closeReserveMs);
      try {
        for (const [name, action, key] of [
          ["target verification", input.verify, "verified"],
          ["owned query cancellation", input.cancel, "cancelled"],
          ["original task drain", input.drain, "drained"],
        ] as const) {
          if (key === "cancelled" && !result.verified) continue;
          if (performance.now() >= phaseDeadline) {
            errors.push(new Error(`Creative C2 HOLD: cleanup phase ${name} did not start before its reserved deadline.`));
            continue;
          }
          try {
            const original = action();
            const registered = trackPromise(original, `cleanup:${name}`, "cleanup-controller");
            await waitWithinDeadline(registered, phaseDeadline, name);
            result[key] = true;
          } catch (error) { errors.push(error); }
        }
      } finally {
        // Always initiate every owned close, even after identity/cancel/drain failure.
        try {
          if (performance.now() >= input.deadlineMonotonic) {
            errors.push(new Error("Creative C2 HOLD: close phase did not start before shared cleanup deadline."));
          } else {
            const closeOriginal = input.closeAll(input.deadlineMonotonic);
            const registeredClose = trackPromise(closeOriginal, "cleanup:all-owned-close", "cleanup-controller");
            await waitWithinDeadline(registeredClose, input.deadlineMonotonic, "all owned client close acknowledgements");
            result.closed = true;
          }
        } catch (error) { errors.push(error); }
      }
      return { ...result, errors, completed: result.verified && result.cancelled && result.drained && result.closed && errors.length === 0 };
    })();
    return invocation;
  };
}

type DispatchAssertion = (label: string, sql?: string) => void;

function trackLazyQuery(original: unknown, label: string, appName: string, sql?: string, assertDispatch: DispatchAssertion = assertWorkActive): unknown {
  if (!original || (typeof original !== "object" && typeof original !== "function")) return original;
  let guarded: object;
  const dispatch = (method: Function, receiver: object, property: PropertyKey, args: unknown[]) => {
    const startsExecution = ["then", "catch", "finally", "execute", "forEach", "cancel"].includes(String(property));
    if (startsExecution) assertDispatch(`${label}.${String(property)}`, sql);
    // Query.handle() resolves after the driver handler returns, not when the Query itself settles.
    if (["handle", "cursor", "readable", "writable"].includes(String(property)))
      throw new Error(`Creative C2 native guard refuses unsupported ${String(property)} query surface before dispatch.`);
    let result: unknown;
    try { result = Reflect.apply(method, receiver, args); }
    catch (error) { operationHistory.push({ label: `${label}.${String(property)}`, appName, sql, settled: "rejected", error: String(error) }); throw error; }
    if (result === receiver || result === target) {
      if (property === "execute" || property === "forEach") trackPromise(target as PromiseLike<unknown>, `${label}.${String(property)}`, appName, sql);
      return guarded;
    }
    if (result && typeof result === "object" && typeof (result as { then?: unknown }).then === "function")
      return trackPromise(result as PromiseLike<unknown>, `${label}.${String(property)}`, appName, sql);
    if (result && (typeof result === "object" || typeof result === "function") && ["cursor", "readable", "writable"].includes(String(property)))
      return trackLazyQuery(result, `${label}.${String(property)}`, appName, sql, assertDispatch);
    return result;
  };
  const target = original as object;
  guarded = new Proxy(target, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, target);
      if (typeof value === "function" && ["then", "catch", "finally", "execute", "handle", "values", "raw", "simple", "describe", "cursor", "forEach", "cancel", "readable", "writable"].includes(String(property)))
        return (...args: unknown[]) => dispatch(value, target, property, args);
      return value;
    },
  });
  return guarded;
}

function guardTransaction<T extends object>(transaction: T, label: string, appName: string): T {
  const handler: ProxyHandler<object> = {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function" || !["unsafe", "file", "begin", "savepoint", "prepare"].includes(String(property))) return value;
      return (...args: unknown[]) => {
        const statement = typeof args[0] === "string" ? args[0] : undefined;
        assertWorkActive(`${label}.${String(property)}`, statement);
        const result = Reflect.apply(value, target, args);
        if (property === "unsafe" || property === "file") return trackLazyQuery(result, `${label}.${String(property)}`, appName, statement);
        return trackPromise(result as PromiseLike<unknown>, `${label}.${String(property)}`, appName, statement);
      };
    },
    apply(target, thisArg, args) {
      const statement = typeof args[0] === "string" ? args[0] : undefined;
      assertWorkActive(`${label}.query`, statement);
      return trackLazyQuery(Reflect.apply(target as Function, thisArg, args), `${label}.query`, appName, statement);
    },
  };
  return new Proxy(transaction, handler) as T;
}

function guardClient(sqlClient: ReturnType<typeof postgres>, appName: string, assertWork: DispatchAssertion = assertWorkActive) {
  for (const name of ["unsafe", "begin", "reserve", "end", "file", "listen", "notify", "subscribe", "largeObject"] as const) {
    const descriptor = Object.getOwnPropertyDescriptor(sqlClient, name);
    if (!descriptor || typeof descriptor.value !== "function" || !descriptor.configurable)
      throw new Error(`Native client method descriptor is not guardable: ${name}`);
    const original = descriptor.value as (...args: unknown[]) => unknown;
    if (name === "unsafe") originalUnsafeMethods.set(sqlClient, original);
    Object.defineProperty(sqlClient, name, { ...descriptor, value: function (this: unknown, ...args: unknown[]) {
      const sqlText = typeof args[0] === "string" ? args[0] : undefined;
      if (name === "end") assertCleanupActive(`${appName}.${name}`);
      else assertWork(`${appName}.${name}`, sqlText);
      if (name === "unsafe" || name === "file") return trackLazyQuery(Reflect.apply(original, sqlClient, args), `${appName}.${name}`, appName, sqlText);
      if (name === "begin") {
        const callbackIndex = args.findLastIndex((arg) => typeof arg === "function");
        const forwarded = [...args];
        if (callbackIndex >= 0) {
          const callback = forwarded[callbackIndex] as (...callbackArgs: unknown[]) => unknown;
          forwarded[callbackIndex] = function (this: unknown, ...callbackArgs: unknown[]) {
            assertWorkActive(`${appName}.begin.callback`);
            const guardedArgs = callbackArgs.map((arg) => arg && (typeof arg === "object" || typeof arg === "function")
              ? guardTransaction(arg as object, `${appName}.transaction`, appName) : arg);
            const result = Reflect.apply(callback, this, guardedArgs);
            return result && typeof (result as { then?: unknown }).then === "function"
              ? trackPromise(result as PromiseLike<unknown>, `${appName}.begin.callback`, appName)
              : result;
          };
        }
        return trackPromise(Reflect.apply(original, sqlClient, forwarded) as PromiseLike<unknown>, `${appName}.begin`, appName, sqlText);
      }
      if (name === "reserve") {
        const result = Reflect.apply(original, sqlClient, args) as PromiseLike<unknown>;
        return trackPromise(result, `${appName}.reserve`, appName, sqlText);
      }
      return trackPromise(Reflect.apply(original, sqlClient, args) as PromiseLike<unknown>, `${appName}.${name}`, appName, sqlText);
    } });
  }
}

function ownPostgres(url: string, appName: string, options: Parameters<typeof postgres>[1] = {}, assertWork: DispatchAssertion = assertWorkActive) {
  assertWork(`open ${appName}`);
  const connection = { ...(options.connection ?? {}), application_name: appName };
  const owned = postgres(url, { ...options, connection });
  guardClient(owned, appName, assertWork);
  const guarded = new Proxy(owned, {
    apply(target, thisArg, args) {
      const sqlText = typeof args[0] === "string" ? args[0] : undefined;
      assertWork(`${appName}.call`, sqlText);
      return trackLazyQuery(Reflect.apply(target, target, args), `${appName}.call`, appName, sqlText);
    },
  }) as typeof owned;
  const record = { client: guarded, applicationName: appName, backends: [] as OwnedBackendIdentity[] };
  ownedClients.push(record);
  if (originalUnsafeMethods.has(owned)) originalUnsafeMethods.set(guarded, originalUnsafeMethods.get(owned)!);
  return guarded;
}

function backendIdentityFromRow(identity: Record<string, unknown>): OwnedBackendIdentity {
  const backend: OwnedBackendIdentity = {
    pid: Number(identity.pid), backendStart: String(identity.backend_start), datid: Number(identity.datid),
    database: String(identity.datname), role: String(identity.usename), applicationName: String(identity.application_name),
  };
  if (!Number.isInteger(backend.pid) || backend.pid <= 0 || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?[+-]\d\d(?::\d\d)?$/.test(backend.backendStart)
    || !Number.isInteger(backend.datid) || backend.datid <= 0 || !backend.database || !backend.role || !backend.applicationName)
    throw new Error("Native client identity projection did not contain all six exact backend fields.");
  return backend;
}

async function captureOwnedBackend(sqlClient: ReturnType<typeof postgres>, identity: Record<string, unknown>) {
  assertWorkActive("register owned postgres backend identity");
  const record = ownedClients.find((entry) => entry.client === sqlClient);
  if (!record) throw new Error("Cannot register a backend for an unowned postgres client.");
  const backend = backendIdentityFromRow(identity);
  const mismatches = [
    ...(backend.database !== DATABASE_NAME ? ["database"] : []),
    ...(backend.role !== "slowlane_test" ? ["role"] : []),
    ...(backend.applicationName !== record.applicationName ? ["application_name"] : []),
    ...(authority && backend.datid !== Number(authority.target.oid) ? ["database_oid"] : []),
  ];
  if (mismatches.length)
    throw new Error(`Native client backend identity did not match its registered exact target (${mismatches.join(", ")}).`);
  if (!record.backends.some((existing) => existing.pid === backend.pid && existing.backendStart === backend.backendStart)) record.backends.push(backend);
  return backend;
}

function ownedApplicationName(kind: string, id = randomUUID()) {
  if (!/^[a-z0-9-]+$/.test(kind) || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id))
    throw new Error("Owned postgres application name requires a lowercase kind and UUID identity.");
  const prefix = `creative-c2-${kind}-`;
  const suffix = id.replaceAll("-", "");
  if (prefix.length + suffix.length > 63)
    throw new Error("Owned postgres application name exceeds PostgreSQL's exact 63-byte limit.");
  return `${prefix}${suffix}`;
}

async function openOwnedClient(kind: string, options: Parameters<typeof postgres>[1] = {}) {
  // PostgreSQL silently truncates application_name at 63 bytes. Keep the whole UUID
  // while ensuring every registered name is exactly the value pg_stat_activity reports.
  const owned = ownPostgres(rawUrl!, ownedApplicationName(kind), options);
  const [identity] = await owned.unsafe(`SELECT pid,backend_start::text AS backend_start,datid,datname,usename,application_name
    FROM pg_stat_activity WHERE pid=pg_backend_pid()`);
  await captureOwnedBackend(owned, identity);
  return owned;
}

function cleanupUnsafe(sqlClient: ReturnType<typeof postgres>, authorityToken: symbol, statement: string, values: unknown[] = [], options?: Record<string, unknown>, assertCleanup: DispatchAssertion = assertCleanupActive): PromiseLike<Array<Record<string, unknown>>> {
  if (authorityToken !== CLEANUP_QUERY_AUTHORITY) throw new Error("Creative C2 cleanup query requires the private cleanup authority.");
  assertCleanup("dispatch private cleanup SQL");
  const original = originalUnsafeMethods.get(sqlClient);
  const record = ownedClients.find((entry) => entry.client === sqlClient);
  if (!original || !record) throw new Error("Creative C2 cleanup query rejected an unregistered client.");
  const query = Reflect.apply(original, sqlClient, options ? [statement, values, options] : [statement, values]);
  return trackLazyQuery(query, `${record.applicationName}.cleanup`, record.applicationName, statement, assertCleanup) as PromiseLike<Array<Record<string, unknown>>>;
}

function nativeCase(name: string, run: () => Promise<void>, timeout = nativeCaseTimeout()) {
  it(name, async () => {
    if (holdReason) throw new Error(`Creative C2 HOLD: later case refused after ${holdReason}.`);
    currentCaseName = name;
    const startingOperationId = operationId;
    caseDeadlineMonotonic = Math.min(suiteDeadlineMonotonic, performance.now() + (authority?.window.maximumCaseMs ?? 30_000));
    const caseAuthority = Object.freeze({ name, deadlineMonotonic: caseDeadlineMonotonic });
    currentCaseAuthority = caseAuthority;
    const originalRun = Promise.resolve().then(run);
    let originalSettled = false;
    void originalRun.then(() => { originalSettled = true; }, () => { originalSettled = true; });
    const trackedRun = trackPromise(originalRun, `case:${name}`, `case:${name}`);
    try {
      assertWorkActive(`start case ${name}`);
      await waitWithinDeadline(trackedRun, caseAuthority.deadlineMonotonic, `case ${name}`);
      assertWorkActive(`finish case ${name}`);
      const unsettled = [...activeOperations].filter(([id]) => id > startingOperationId).map(([, operation]) => operation);
      if (unsettled.length) throw new Error(`Creative C2 HOLD: case left original operations unsettled: ${unsettled.map((operation) => `${operation.appName}:${operation.label}:${operation.sql ?? ""}`).join("; ")}`);
    } catch (error) {
      latchHold(`case ${name} failed: ${String(error)}`);
      throw error;
    } finally {
      for (const release of releaseGates) release();
      releaseGates.clear();
      if (originalSettled) {
        currentCaseName = "";
        caseDeadlineMonotonic = 0;
        currentCaseAuthority = undefined;
      } else latchHold(`case ${name} original JavaScript task remains unsettled`);
    }
  }, timeout);
}

function gitOutput(args: string[]) {
  const value = execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8", timeout: 1200, maxBuffer: 32 * 1024 * 1024 }).trim();
  assertPreflightWithin22Seconds();
  return value;
}

function isolatedLocalToolEnv() {
  const names = ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"] as const;
  return Object.fromEntries(names.flatMap((name) => process.env[name] === undefined ? [] : [[name, process.env[name]!]])) as NodeJS.ProcessEnv;
}

type PackageManifest = { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string>; peerDependenciesMeta?: Record<string, { optional?: boolean }> };
function packageJson(path: string): PackageManifest {
  const result = JSON.parse(readFileSync(path, "utf8")) as PackageManifest;
  assertPreflightWithin22Seconds();
  return result;
}

function assertPreflightWithin22Seconds() {
  if (nativeEnabled && performance.now() - NATIVE_PREFLIGHT_STARTED > 22_000)
    throw new Error("Native Creative C2 source/dependency preflight exceeded its 22-second hard cap.");
}

function assertResolvedRootPins(actual: string[], supplied: Array<{ path: string; sha256: string }>) {
  const expectedPaths = supplied.map((entry) => entry.path).sort();
  if (new Set(expectedPaths).size !== expectedPaths.length || actual.join("\0") !== expectedPaths.join("\0"))
    throw new Error("Native Creative C2 resolved dependency root coverage is incomplete or changed.");
}

function assertReferentHash(root: string, expected: string) {
  const actual = hashReferentTree(root);
  assertPreflightWithin22Seconds();
  if (actual !== expected) throw new Error(`Native Creative C2 installed dependency referents differ from the independent pin: ${root}`);
}

function installedPackageRoot(from: NodeJS.Require, name: string) {
  for (const searchPath of from.resolve.paths(name) ?? []) {
    const manifestPath = join(searchPath, ...name.split("/"), "package.json");
    try {
      if (packageJson(manifestPath).name === name) return realpathSync(dirname(manifestPath));
    } catch { /* Some packages intentionally have no exported JavaScript entry; inspect the exact installed manifest path. */ }
  }
  throw new Error(`Cannot locate the resolved package root for ${name}.`);
}

function discoverResolvedDependencyRoots() {
  const roots = new Set<string>();
  const visited = new Set<string>();
  const queue: Array<{ manifestPath: string; includeDev: boolean }> = [
    { manifestPath: join(REPO_ROOT, "package.json"), includeDev: true },
    { manifestPath: join(REPO_ROOT, "apps/web/package.json"), includeDev: true },
  ];
  while (queue.length) {
    assertPreflightWithin22Seconds();
    const current = queue.shift()!;
    const manifestPath = realpathSync(current.manifestPath);
    if (visited.has(manifestPath)) continue;
    visited.add(manifestPath);
    const manifest = packageJson(manifestPath);
    const required = { ...(manifest.dependencies ?? {}), ...(current.includeDev ? manifest.devDependencies ?? {} : {}), ...(manifest.peerDependencies ?? {}) };
    const optional = { ...(manifest.optionalDependencies ?? {}), ...Object.fromEntries(Object.entries(manifest.peerDependenciesMeta ?? {}).filter(([, value]) => value.optional).map(([name]) => [name, "optional-peer"])) };
    for (const name of [...new Set([...Object.keys(required), ...Object.keys(optional)])].sort()) {
      assertPreflightWithin22Seconds();
      if (builtinModules.includes(name) || builtinModules.includes(`node:${name}`)) continue;
      const from = createRequire(manifestPath);
      let root: string;
      try { root = installedPackageRoot(from, name); }
      catch (error) {
        if (Object.hasOwn(optional, name)) continue;
        throw new Error(`Required installed dependency ${name} cannot resolve from ${manifestPath}: ${String(error)}`);
      }
      roots.add(root);
      const childManifest = join(root, "package.json");
      if (!visited.has(realpathSync(childManifest))) queue.push({ manifestPath: childManifest, includeDev: false });
    }
  }
  for (const binDirectory of [join(REPO_ROOT, "node_modules/.bin"), join(REPO_ROOT, "apps/web/node_modules/.bin")]) {
    assertPreflightWithin22Seconds();
    if (!existsSync(binDirectory) || !statSync(binDirectory).isDirectory()) continue;
    for (const entry of readdirSync(binDirectory).sort()) roots.add(join(binDirectory, entry));
  }
  return [...roots].sort();
}

function hashReferentTree(root: string) {
  const hasher = createHash("sha256");
  const visitedDirectories = new Set<string>();
  function visit(path: string, relativePath: string) {
    assertPreflightWithin22Seconds();
    const info = lstatSync(path);
    if (info.isSymbolicLink()) {
      const targetText = readlinkSync(path);
      hasher.update(`L\0${relativePath}\0${targetText}\n`);
      const target = realpathSync(path);
      const targetInfo = statSync(target);
      hasher.update(`R\0${relativePath}\0${target}\n`);
      if (targetInfo.isDirectory()) visitDirectory(target, `${relativePath}/@referent`);
      else { hasher.update(readFileSync(target)); assertPreflightWithin22Seconds(); }
      return;
    }
    if (info.isDirectory()) { visitDirectory(path, relativePath); return; }
    if (!info.isFile()) throw new Error(`Unsupported dependency referent in pinned tree: ${path}`);
    hasher.update(`F\0${relativePath}\0${info.mode & 0o777}\0${info.size}\n`);
    hasher.update(readFileSync(path));
    assertPreflightWithin22Seconds();
  }
  function visitDirectory(path: string, relativePath: string) {
    assertPreflightWithin22Seconds();
    const real = realpathSync(path);
    if (visitedDirectories.has(real)) { hasher.update(`DUP\0${relativePath}\0${real}\n`); return; }
    visitedDirectories.add(real);
    hasher.update(`D\0${relativePath}\0${real}\n`);
    for (const name of readdirSync(path).sort()) visit(join(path, name), `${relativePath}/${name}`);
  }
  visit(root, ".");
  const digest = hasher.digest("hex");
  assertPreflightWithin22Seconds();
  return digest;
}

function hashTrackedGitTree() {
  const output = execFileSync("git", ["ls-tree", "-rz", "--full-tree", "HEAD"], { cwd: REPO_ROOT, timeout: 1500, maxBuffer: 64 * 1024 * 1024 });
  assertPreflightWithin22Seconds();
  const hasher = createHash("sha256");
  for (const record of output.toString("utf8").split("\0").filter(Boolean)) {
    const tab = record.indexOf("\t");
    hasher.update(`${record.slice(0, tab)}\0${record.slice(tab + 1)}\n`);
  }
  const digest = hasher.digest("hex");
  assertPreflightWithin22Seconds();
  return digest;
}

function hashPackageManifestSet() {
  const paths = gitOutput(["ls-files", "-z", "--", "package.json", "**/package.json"]).split("\0").filter(Boolean).sort();
  const hasher = createHash("sha256");
  for (const path of paths) {
    hasher.update(`${path}\0${sha256(readFileSync(join(REPO_ROOT, path)))}\n`);
    assertPreflightWithin22Seconds();
  }
  return hasher.digest("hex");
}

function retainOwned(...clients: Array<ReturnType<typeof postgres>>) {
  const ownedSet = new Set(ownedClients.map(({ client: owned }) => owned));
  if (clients.some((candidate) => !ownedSet.has(candidate))) throw new Error("Refused to release an unregistered Creative C2 client.");
}

function parseAuthority(urlValue: string | undefined = rawUrl, encodedAuthority: string | undefined = rawAuthority, verifyLocalPins = true): RootAuthority {
  if (!urlValue || !encodedAuthority) throw new Error("Native Creative C2 authority is incomplete.");
  let value: unknown;
  try { value = JSON.parse(encodedAuthority); } catch { throw new Error("Native Creative C2 root authority is malformed JSON."); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Native Creative C2 root authority must be an object.");
  const grant = value as RootAuthority;
  const exactTop = ["cleanup", "purpose", "source", "target", "version", "window"];
  if (Object.keys(grant).sort().join("\0") !== exactTop.sort().join("\0") || grant.purpose !== PURPOSE || grant.version !== 1)
    throw new Error("Native Creative C2 root authority has an unexpected shape or purpose.");
  const exactKeys = (record: unknown, names: string[]) => record !== null && typeof record === "object" && !Array.isArray(record)
    && Object.keys(record).sort().join("\0") === [...names].sort().join("\0");
  if (!exactKeys(grant.source, ["canonicalSha256", "fixtureSha256", "head", "loadedSourceSha256", "lockSha256", "node", "packageManifestSha256", "planSha256", "pnpm", "resolvedDependencyRoots", "tree"])
    || !exactKeys(grant.source.node, ["path", "realpath", "sha256", "version"])
    || !exactKeys(grant.source.pnpm, ["path", "realpath", "sha256", "version"])
    || !exactKeys(grant.target, ["database", "oid", "role", "owner", "currentUser", "sessionUser", "serverAddress", "serverPort", "serverVersionNum", "postmasterStart"])
    || !exactKeys(grant.window, ["issuedAt", "workUntil", "cleanupUntil", "expiresAt", "maximumSuiteMs", "maximumCaseMs", "maximumCleanupMs"])
    || !exactKeys(grant.cleanup, ["retainTarget", "allowFixtureControlRemoval"]))
    throw new Error("Native Creative C2 root authority contains missing or unexpected nested fields.");
  const parsed = new URL(urlValue);
  const requiredSha256 = /^[a-f0-9]{64}$/;
  const requiredGitObjectId = /^[a-f0-9]{40}$/;
  if (parsed.protocol !== "postgres:" || parsed.hostname !== "127.0.0.1" || parsed.port !== "55432"
    || decodeURIComponent(parsed.username) !== "slowlane_test" || parsed.password || parsed.pathname !== `/${DATABASE_NAME}`
    || parsed.search || parsed.hash || urlValue !== CLIENT_URL)
    throw new Error("Native Creative C2 client URL is not the literal root-approved target.");
  if (grant.target.database !== DATABASE_NAME || grant.target.role !== "slowlane_test"
    || grant.target.owner !== "slowlane_test" || grant.target.currentUser !== "slowlane_test"
    || grant.target.sessionUser !== "slowlane_test" || !/^[1-9][0-9]*$/.test(grant.target.oid)
    || grant.target.serverPort !== 5432 || grant.target.serverVersionNum !== 180006
    || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?[+-]\d\d$/.test(grant.target.postmasterStart)
    || !/^(?:\d{1,3}\.){3}\d{1,3}\/32$/.test(grant.target.serverAddress))
    throw new Error("Native Creative C2 database identity grant is malformed.");
  if (grant.cleanup.retainTarget !== true || typeof grant.cleanup.allowFixtureControlRemoval !== "boolean")
    throw new Error("Native Creative C2 cleanup authority is malformed.");
  if (Object.keys(grant.source.canonicalSha256).sort().join("\0") !== Object.keys(CANONICAL).sort().join("\0"))
    throw new Error("Native Creative C2 canonical pin set is not the approved singleton set.");
  for (const [name, expected] of Object.entries(CANONICAL)) {
    if (grant.source.canonicalSha256[name as keyof typeof CANONICAL] !== expected)
      throw new Error(`Native Creative C2 root canonical pin changed for ${name}.`);
  }
  for (const pin of [grant.source.head, grant.source.tree]) {
    if (!requiredGitObjectId.test(pin)) throw new Error("Native Creative C2 Git object pin is malformed.");
  }
  for (const pin of [grant.source.planSha256, grant.source.fixtureSha256, grant.source.loadedSourceSha256,
    grant.source.lockSha256, grant.source.packageManifestSha256, grant.source.node.sha256, grant.source.pnpm.sha256])
    if (!requiredSha256.test(pin)) throw new Error("Native Creative C2 source/tool SHA-256 pin is malformed.");
  if (!Array.isArray(grant.source.resolvedDependencyRoots) || !grant.source.resolvedDependencyRoots.length
    || grant.source.resolvedDependencyRoots.some((entry) => !exactKeys(entry, ["path", "sha256"]) || !entry.path || !requiredSha256.test(entry.sha256) || !entry.path.startsWith("/"))
    || new Set(grant.source.resolvedDependencyRoots.map((entry) => entry.path)).size !== grant.source.resolvedDependencyRoots.length)
    throw new Error("Native Creative C2 resolved dependency pin set is incomplete.");
  const now = Date.now();
  const issued = Date.parse(grant.window.issuedAt);
  const workUntil = Date.parse(grant.window.workUntil);
  const cleanupUntil = Date.parse(grant.window.cleanupUntil);
  const expiry = Date.parse(grant.window.expiresAt);
  if (![issued, workUntil, cleanupUntil, expiry].every(Number.isFinite) || issued > now || workUntil <= now
    || cleanupUntil < workUntil || expiry < cleanupUntil || expiry - issued > 5 * 60_000
    || workUntil - issued > grant.window.maximumSuiteMs || cleanupUntil - workUntil > grant.window.maximumCleanupMs
    || grant.window.maximumSuiteMs !== 180_000 || grant.window.maximumCaseMs !== 30_000 || grant.window.maximumCleanupMs !== 20_000)
    throw new Error("Native Creative C2 root work/cleanup window is expired or malformed.");
  if (!verifyLocalPins) return grant;
  const actualHead = gitOutput(["rev-parse", "HEAD"]);
  const actualTree = gitOutput(["rev-parse", "HEAD^{tree}"]);
  if (actualHead !== grant.source.head || actualTree !== grant.source.tree)
    throw new Error("Native Creative C2 source commit/tree differs from the independently issued grant.");
  if (gitOutput(["status", "--porcelain", "--untracked-files=all"]) !== "")
    throw new Error("Native Creative C2 source checkout is dirty; only clean committed bytes can receive a grant.");
  if (hashTrackedGitTree() !== grant.source.loadedSourceSha256)
    throw new Error("Native Creative C2 tracked-source tree differs from the independently issued source pin.");
  if (sha256(readFileSync(join(REPO_ROOT, "pnpm-lock.yaml"))) !== grant.source.lockSha256
    || hashPackageManifestSet() !== grant.source.packageManifestSha256)
    throw new Error("Native Creative C2 lockfile or workspace package manifests differ from the independent pin.");
  const resolvedRoots = discoverResolvedDependencyRoots();
  assertResolvedRootPins(resolvedRoots, grant.source.resolvedDependencyRoots);
  for (const dependency of grant.source.resolvedDependencyRoots) {
    assertReferentHash(dependency.path, dependency.sha256);
  }
  if (performance.now() - NATIVE_PREFLIGHT_STARTED > 22_000)
    throw new Error("Native Creative C2 complete source/dependency preflight exceeded its 22-second cap.");
  if (sha256(readFileSync(PLAN_PATH)) !== grant.source.planSha256 || grant.source.planSha256 !== "b195b20ba9c856d87c20a6f2a1236d28d98b11787addb3815c29d19a577e7c23")
    throw new Error("Native Creative C2 acceptance plan bytes changed from the reviewed authority.");
  if (grant.source.node.path !== NODE_PATH || realpathSync(NODE_PATH) !== grant.source.node.realpath
    || realpathSync(process.execPath) !== grant.source.node.realpath || sha256(readFileSync(grant.source.node.realpath)) !== grant.source.node.sha256
    || process.versions.node !== grant.source.node.version || grant.source.node.version !== "24.22.1")
    throw new Error("Native Creative C2 Node executable differs from the independently issued grant.");
  if (grant.source.pnpm.path !== PNPM_PATH || realpathSync(grant.source.pnpm.path) !== grant.source.pnpm.realpath
    || sha256(readFileSync(grant.source.pnpm.realpath)) !== grant.source.pnpm.sha256 || grant.source.pnpm.version !== "12.14.0"
    || !execFileSync(grant.source.pnpm.path, ["--version"], { encoding: "utf8", timeout: 1200, env: isolatedLocalToolEnv() }).trim().startsWith(grant.source.pnpm.version))
    throw new Error("Native Creative C2 pnpm executable differs from the independently issued grant.");
  if (sha256(readFileSync(FIXTURE_PATH)) !== grant.source.fixtureSha256)
    throw new Error("Native Creative C2 fixture bytes differ from the independently pinned file.");
  assertPreflightWithin22Seconds();
  return grant;
}

async function canonicalPreflight() {
  for (const [name, expected] of Object.entries(CANONICAL)) {
    if (performance.now() - NATIVE_PREFLIGHT_STARTED > 22_000) throw new Error("Native Creative C2 offline pin preflight exceeded 22 seconds.");
    const bytes = await readFile(new URL(name, `file://${MIGRATION_ROOT}/`));
    expect(sha256(bytes), `${name} actual canonical bytes`).toBe(expected);
  }
  expect(sha256(await readFile(PLAN_PATH)), "exact reviewed C2 acceptance-plan bytes").toBe("b195b20ba9c856d87c20a6f2a1236d28d98b11787addb3815c29d19a577e7c23");
}

type Fixture = { workspaceId: string; ownerId: string; actorId: string; otherWorkspaceId: string; otherActorId: string };

async function seedWorkspace(): Promise<Fixture> {
  const db = requireClient();
  const fixture: Fixture = { workspaceId: randomUUID(), ownerId: randomUUID(), actorId: randomUUID(), otherWorkspaceId: randomUUID(), otherActorId: randomUUID() };
  await db.begin(async (tx) => {
    await tx.unsafe("INSERT INTO users (id,email) VALUES ($1,$2),($3,$4),($5,$6)", [
      fixture.ownerId, `${fixture.ownerId}@creative-c2.invalid`, fixture.actorId, `${fixture.actorId}@creative-c2.invalid`,
      fixture.otherActorId, `${fixture.otherActorId}@creative-c2.invalid`,
    ]);
    await tx.unsafe("INSERT INTO identity_workspaces (id,name,owner_user_id) VALUES ($1,'C2 Native',$2),($3,'C2 Other',$4)", [fixture.workspaceId, fixture.ownerId, fixture.otherWorkspaceId, fixture.otherActorId]);
    await tx.unsafe("INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2),($1,$3),($4,$5)", [fixture.workspaceId, fixture.ownerId, fixture.actorId, fixture.otherWorkspaceId, fixture.otherActorId]);
  });
  // Every fixture has nonempty local and foreign retention families to make rollback comparisons meaningful.
  const parkedUntil = new Date(Date.now() + 86_400_000);
  const localReference = (await seedMedia(fixture, { updatedAt: parkedUntil, expiresInMs: 86_400_000, leaseToken: randomUUID(), leaseInMs: 86_400_000 })).id as string;
  const foreignReference = (await seedMedia(fixture, { workspaceId: fixture.otherWorkspaceId, actorId: fixture.otherActorId,
    updatedAt: parkedUntil, expiresInMs: 86_400_000, leaseToken: randomUUID(), leaseInMs: 86_400_000 })).id as string;
  const foreignEffectMedia = (await seedMedia(fixture, { workspaceId: fixture.otherWorkspaceId, actorId: fixture.otherActorId,
    updatedAt: parkedUntil, expiresInMs: 86_400_000, leaseToken: randomUUID(), leaseInMs: 86_400_000 })).id as string;
  await db.unsafe("UPDATE creative_media SET context='ai_reference' WHERE id=ANY($1::uuid[])", [[localReference, foreignReference]]);
  const localSet = randomUUID();
  const foreignSet = randomUUID();
  await db.unsafe("INSERT INTO creative_sets (id,workspace_id,created_by,name,media_type) VALUES ($1,$2,$3,'C2 local control','image'),($4,$5,$6,'C2 foreign control','image')",
    [localSet, fixture.workspaceId, fixture.actorId, foreignSet, fixture.otherWorkspaceId, fixture.otherActorId]);
  await db.unsafe("INSERT INTO creative_set_members (workspace_id,set_id,media_id,media_version,position) VALUES ($1,$2,$3,1,0),($4,$5,$6,1,0)",
    [fixture.workspaceId, localSet, localReference, fixture.otherWorkspaceId, foreignSet, foreignReference]);
  await db.unsafe("INSERT INTO creative_personas (workspace_id,created_by,name,attributes,base_media_id,base_media_version) VALUES ($1,$2,'C2 local control','{}'::jsonb,$3,1),($4,$5,'C2 foreign control','{}'::jsonb,$6,1)",
    [fixture.workspaceId, fixture.actorId, localReference, fixture.otherWorkspaceId, fixture.otherActorId, foreignReference]);
  await db.unsafe(`INSERT INTO creative_media_effects
    (workspace_id,media_id,actor_id,effect_kind,reservation_key,object_key,object_version,command_binding_sha256,outcome)
    SELECT workspace_id,id,created_by,'delete',reservation_id,object_key,'fixture-control-version',$2,'unknown'
    FROM creative_media WHERE id=$1`, [foreignEffectMedia, "d".repeat(64)]);
  await db.unsafe("INSERT INTO identity_audit_events (workspace_id,actor_user_id,actor_kind,action,target_type,target_id) VALUES ($1,$2,'user','fixture.control','media',$3),($4,$5,'user','fixture.control','media',$6)",
    [fixture.workspaceId, fixture.actorId, localReference, fixture.otherWorkspaceId, fixture.otherActorId, foreignReference]);
  return fixture;
}

function fixtureSqlParameter(value: Date): string;
function fixtureSqlParameter<T>(value: T): T;
function fixtureSqlParameter(value: unknown): unknown {
  // Match the production creativeSqlStatement bridge: native fixture SQL keeps the
  // same ISO text that postgres-js's timestamp serializer would emit for a Date.
  return value instanceof Date ? value.toISOString() : value;
}

async function seedMedia(fixture: Fixture, input: {
  id?: string; workspaceId?: string; actorId?: string; status?: string; uploadState?: string; quotaState?: string;
  multipartState?: string; expiresInMs?: number; updatedAt?: Date; objectKey?: string; recoveryFence?: string;
  leaseToken?: string | null; leaseInMs?: number | null; storageVersion?: string | null; byteSize?: number | null;
} = {}) {
  const id = input.id ?? randomUUID();
  const workspaceId = input.workspaceId ?? fixture.workspaceId;
  const actorId = input.actorId ?? fixture.actorId;
  const result = await requireClient().unsafe(`INSERT INTO creative_media
    (workspace_id,created_by,id,object_key,context,declared_bytes,reservation_id,expires_at,status,upload_state,quota_state,
     multipart_state,multipart_upload_id,storage_version,byte_size,mime,checksum_sha256,recovery_fence,recovery_lease_token,recovery_lease_until,updated_at)
    VALUES ($1,$2,$3,$4,'library',100,'quota-${id}',clock_timestamp()+($5::text||' milliseconds')::interval,$6,$7,$8,$9,'multipart-c2',$10,$11,$12,$13,$14,$15,
     CASE WHEN $15::uuid IS NULL THEN NULL ELSE clock_timestamp()+($16::text||' milliseconds')::interval END,$17) RETURNING *`, [
    workspaceId, actorId, id, input.objectKey ?? `creative/private/${workspaceId}/uploads/${id}`, input.expiresInMs ?? -1000,
    input.status ?? "staging", input.uploadState ?? "initializing", input.quotaState ?? "reserved", input.multipartState ?? "uploading",
    input.storageVersion ?? null, input.byteSize ?? null, input.byteSize == null ? null : "image/png",
    input.byteSize == null ? null : "a".repeat(64), input.recoveryFence ?? "0", input.leaseToken ?? null,
    input.leaseInMs ?? 100_000, fixtureSqlParameter(input.updatedAt ?? new Date()),
  ]);
  return result[0] as Record<string, unknown>;
}

function adapters(input: { quotaState?: "unknown" | "held" | "released" | "committed" | "absent"; storageComplete?: boolean } = {}) {
  const quota: MediaQuotaPort = {
    reserve: vi.fn(async () => { throw new Error("unexpected quota reserve"); }), commit: vi.fn(async () => { throw new Error("unexpected quota commit"); }),
    release: vi.fn(async () => { throw new Error("unexpected quota release"); }),
    lookup: vi.fn(async () => ({ state: input.quotaState ?? "unknown", reservationId: "quota-fixture" })),
  };
  const storage: PrivateObjectStoragePort = {
    uploadKey: vi.fn(() => ""), begin: vi.fn(async () => { throw new Error("unexpected storage begin"); }),
    sealAndReadForVerification: vi.fn(async () => { throw new Error("unexpected storage seal"); }),
    remove: vi.fn(async () => { throw new Error("unexpected storage removal"); }), issueRead: vi.fn(async () => ""),
    putImmutable: vi.fn(async () => { throw new Error("unexpected immutable write"); }), immutableKey: vi.fn(() => ""),
    readImmutable: vi.fn(async () => new Uint8Array()), readRange: vi.fn(async () => { throw new Error("unexpected range read"); }),
    readRangeImmutable: vi.fn(async () => { throw new Error("unexpected immutable range read"); }),
    recoverMultipart: vi.fn(async (): Promise<Awaited<ReturnType<PrivateObjectStoragePort["recoverMultipart"]>>> => input.storageComplete
      ? { state: "complete" as const, bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), objectVersion: "fixture-version" }
      : { state: "incomplete" as const }),
  };
  const probe: MediaProbePort = { inspect: vi.fn(async () => { throw new Error("unexpected media probe"); }) };
  return { quota, storage, probe };
}

function makeBindings(database: AppDb = appDb as unknown as AppDb, sqlClient: ReturnType<typeof postgres> = requireClient()) {
  const db = sqlClient;
  const creative: CreativeSql = {
    async unsafe<T extends Record<string, unknown>>(query: string, values: readonly unknown[] = []) {
      return db.unsafe<T[]>(query, [...values] as never[]);
    },
    async begin<T>(run: (transaction: CreativeSqlTransaction) => Promise<T>) {
      return db.begin((tx) => run({
        async unsafe<R extends Record<string, unknown>>(query: string, values: readonly unknown[] = []) {
          return tx.unsafe<R[]>(query, [...values] as never[]);
        },
      })) as unknown as Promise<T>;
    },
  };
  const access = trackAccessInvocations(createAppMediaRecoverySql({ database }), sqlClient);
  return {
    access,
    uploads: createPostgresMediaUploadRepository(creative),
    recovery: createPostgresMediaRecoveryRepository(creative, access),
  };
}

function trackAccessInvocations<T extends object>(access: T, sqlClient: ReturnType<typeof postgres>): T {
  const record = ownedClients.find((entry) => entry.client === sqlClient);
  const appName = record?.applicationName ?? "creative-c2-appdb";
  return new Proxy(access, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (property !== "claim" || typeof value !== "function") return value;
      return (...args: unknown[]) => trackPromise(Reflect.apply(value, target, args) as PromiseLike<unknown>,
        `${appName}.access.claim`, appName);
    },
  });
}

function trackRunner<T extends { run: (...args: any[]) => PromiseLike<unknown> }>(runner: T, label: string, appName = "creative-c2-runner"): T {
  return new Proxy(runner, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (property !== "run" || typeof value !== "function") return value;
      return (...args: unknown[]) => trackPromise(Reflect.apply(value, target, args) as PromiseLike<unknown>, label, appName);
    },
  });
}

async function claimSpecific(fixture: Fixture, uploadId: string, leaseMs = 60_000) {
  const bindings = makeBindings();
  const discovered = (await bindings.uploads.listRecoverable({ limit: 200 })).find((row) => row.id === uploadId);
  if (!discovered) throw new Error(`Native fixture discovery did not return ${uploadId}.`);
  const leaseToken = randomUUID();
  const leaseUntil = new Date(Date.now() + leaseMs);
  const fence = await bindings.access.claim({ workspaceId: fixture.workspaceId, uploadId, actorId: fixture.actorId, leaseToken, leaseUntil });
  if (fence === null) throw new Error(`Native fixture claim did not acquire ${uploadId}.`);
  return { ...bindings, row: { ...discovered, recoveryLeaseToken: leaseToken, recoveryLeaseUntil: leaseUntil, recoveryFence: fence } };
}

async function tenantFamilySnapshot(workspaceId: string, mediaIds: string[], foreignWorkspaceIds: string[] = []) {
  const db = requireClient();
  const workspaceIds = [workspaceId, ...foreignWorkspaceIds];
  const [media, effects, workspaces, memberships, audits, sets, members, personas, references, users] = await Promise.all([
    db.unsafe("SELECT to_jsonb(m) AS row FROM creative_media m WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,id", [workspaceIds]),
    db.unsafe("SELECT to_jsonb(e) AS row FROM creative_media_effects e WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,id", [workspaceIds]),
    db.unsafe("SELECT to_jsonb(w) AS row FROM identity_workspaces w WHERE id=ANY($1::uuid[]) ORDER BY id", [workspaceIds]),
    db.unsafe("SELECT to_jsonb(m) AS row FROM identity_memberships m WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,user_id", [workspaceIds]),
    db.unsafe("SELECT to_jsonb(a) AS row FROM identity_audit_events a WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,id", [workspaceIds]),
    db.unsafe("SELECT to_jsonb(s) AS row FROM creative_sets s WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,id", [workspaceIds]),
    db.unsafe("SELECT to_jsonb(s) AS row FROM creative_set_members s WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,set_id,media_id", [workspaceIds]),
    db.unsafe("SELECT to_jsonb(p) AS row FROM creative_personas p WHERE workspace_id=ANY($1::uuid[]) ORDER BY workspace_id,id", [workspaceIds]),
    db.unsafe("SELECT to_jsonb(m) AS row FROM creative_media m WHERE workspace_id=$1 AND id=ANY($2::uuid[]) AND context='ai_reference' ORDER BY id", [workspaceId, mediaIds]),
    db.unsafe("SELECT to_jsonb(u) AS row FROM users u ORDER BY id"),
  ]);
  return [media, effects, workspaces, memberships, audits, sets, members, personas, references, users];
}

async function rowSnapshot(workspaceId: string, ids: string[]) {
  const result = await requireClient().unsafe(`SELECT to_jsonb(m) AS row FROM creative_media m WHERE workspace_id=$1 AND id=ANY($2::uuid[]) ORDER BY id`, [workspaceId, ids]);
  return result.map((item) => item.row);
}

async function parkExactNoWriteFixture(uploadId: string) {
  await requireClient().unsafe("UPDATE creative_media SET updated_at=clock_timestamp()+interval '1 day' WHERE id=$1", [uploadId]);
}

function withoutClaimChanges(row: Record<string, unknown>) {
  const { recovery_lease_token: _token, recovery_lease_until: _lease, recovery_fence: _fence, updated_at: _updated, ...retained } = row;
  return retained;
}

function withoutClaimChangesInFamilies(snapshot: unknown[], exactClaimedIds: string[] = []) {
  const mediaRows = snapshot[0] as Array<{ row: Record<string, unknown> }>;
  const allowed = new Set(exactClaimedIds);
  return [mediaRows.map(({ row }) => allowed.has(String(row.id)) ? withoutClaimChanges(row) : row), ...snapshot.slice(1)];
}

function errorCauseChain(error: unknown) {
  const result: Array<Record<string, unknown>> = [];
  let current = error;
  const seen = new Set<unknown>();
  while (current && (typeof current === "object" || typeof current === "function") && !seen.has(current)) {
    seen.add(current);
    const record = current as Record<string, unknown>;
    result.push(record);
    current = record.cause;
    if (result.length >= 12) break;
  }
  return result;
}

async function waitUntilBlocked(observer: ReturnType<typeof postgres>, pid: number, blockerPid: number) {
  const deadline = Math.min(performance.now() + 8_000, caseDeadlineMonotonic, suiteDeadlineMonotonic);
  let latest: unknown;
  while (performance.now() < deadline) {
    assertWorkActive("poll lock blocker identity");
    const [row] = await observer.unsafe(`SELECT pid,backend_start::text AS backend_start,query_start::text AS query_start,pg_blocking_pids(pid) AS blockers,datid,datname,usename,application_name,query,state
      FROM pg_stat_activity WHERE pid=$1 AND datname=$2 AND usename=$3`, [pid, DATABASE_NAME, "slowlane_test"]);
    latest = row;
    if (row?.blockers?.includes(blockerPid)) return row;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Native lock wait was not observable; last activity=${JSON.stringify(latest)}`);
}

async function waitUntilBlockedByAny(observer: ReturnType<typeof postgres>, pid: number, possibleBlockers: number[]) {
  const deadline = Math.min(performance.now() + 8_000, caseDeadlineMonotonic, suiteDeadlineMonotonic);
  let latest: unknown;
  while (performance.now() < deadline) {
    assertWorkActive("poll exact lock blocker alternatives");
    const [row] = await observer.unsafe(`SELECT pid,backend_start::text AS backend_start,query_start::text AS query_start,pg_blocking_pids(pid) AS blockers,datid,datname,usename,application_name,query,state
      FROM pg_stat_activity WHERE pid=$1 AND datname=$2 AND usename=$3`, [pid, DATABASE_NAME, "slowlane_test"]);
    latest = row;
    const blockers = Array.isArray(row?.blockers) ? row.blockers.map(Number) : [];
    if (blockers.some((blocker) => possibleBlockers.includes(blocker))) return row;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Native lock wait had no reported blocker edge in ${JSON.stringify(possibleBlockers)}; last activity=${JSON.stringify(latest)}`);
}

function claimWaitEdge(blockers: readonly number[], directBlockerPid: number, precedingWaiterPid: number) {
  if (blockers.includes(precedingWaiterPid)) return "queued" as const;
  if (blockers.includes(directBlockerPid)) return "direct" as const;
  return undefined;
}

async function waitForLockWaiter(observer: ReturnType<typeof postgres>, sql: string, args: (string | number | Date | string[] | null)[] = []) {
  const deadline = Math.min(performance.now() + 8_000, caseDeadlineMonotonic, suiteDeadlineMonotonic);
  while (performance.now() < deadline) {
    assertWorkActive("poll exact lock waiter");
    const [row] = await observer.unsafe(sql, args);
    if (row) return row as unknown as { pid: number; backend_start: string; query_start: string; datid: number; datname: string; usename: string; application_name: string };
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Native lock waiter did not appear in pg_stat_activity.");
}

function installNativeSocketGuards(controlledConnect?: (...args: unknown[]) => unknown) {
  const net = runtimeRequire("node:net") as typeof import("node:net");
  const tls = runtimeRequire("node:tls") as typeof import("node:tls");
  const http = runtimeRequire("node:http") as typeof import("node:http");
  const https = runtimeRequire("node:https") as typeof import("node:https");
  const dns = runtimeRequire("node:dns") as typeof import("node:dns");
  const http2 = runtimeRequire("node:http2") as typeof import("node:http2");
  const dgram = runtimeRequire("node:dgram") as typeof import("node:dgram");
  const dnsPromises = dns.promises;
  const descriptors: Array<[object, PropertyKey]> = [
    [net.Socket.prototype, "connect"], [tls, "connect"], [http, "request"], [http, "get"], [https, "request"], [https, "get"],
    [net, "connect"], [net, "createConnection"], [http2, "connect"], [dgram, "createSocket"],
    [dns, "lookup"], [dnsPromises, "lookup"], [globalThis, "fetch"],
  ];
  if (Object.getOwnPropertyDescriptor(globalThis, "WebSocket")) descriptors.push([globalThis, "WebSocket"]);
  for (const key of Object.keys(dns)) if (key !== "promises" && typeof (dns as unknown as Record<string, unknown>)[key] === "function") descriptors.push([dns, key]);
  for (const key of Object.keys(dnsPromises)) if (typeof (dnsPromises as unknown as Record<string, unknown>)[key] === "function") descriptors.push([dnsPromises, key]);
  for (const key of Object.getOwnPropertyNames((dns.Resolver as unknown as { prototype: object }).prototype))
    if (key !== "constructor" && typeof Reflect.get((dns.Resolver as unknown as { prototype: object }).prototype, key) === "function") descriptors.push([(dns.Resolver as unknown as { prototype: object }).prototype, key]);
  const originals = descriptors.map(([target, key]) => Object.getOwnPropertyDescriptor(target, key));
  if (originals.some((descriptor) => !descriptor || !descriptor.configurable || !("value" in descriptor)
    || descriptor.get !== undefined || descriptor.set !== undefined))
    throw new Error("Native socket guard requires configurable own data descriptors and refuses accessor/inherited surfaces.");
  const setValue = (target: object, key: PropertyKey, value: unknown) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { ...descriptor, value });
  };
  const connectDescriptor = originals[0]!;
  const connectImplementation = controlledConnect ?? connectDescriptor.value as (...args: unknown[]) => unknown;
  setValue(net.Socket.prototype, "connect", function (this: import("node:net").Socket, ...args: unknown[]) {
    const first = args[0];
    let canonicalArgs: unknown[] | undefined;
    if (typeof first === "number" && first === 55432 && args[1] === "127.0.0.1"
      && (args.length === 2 || (args.length === 3 && typeof args[2] === "function"))) {
      canonicalArgs = [55432, "127.0.0.1", ...(args.length === 3 ? [args[2]] : [])];
    } else if (first && typeof first === "object" && !Array.isArray(first) && Object.getPrototypeOf(first) === Object.prototype) {
      const hostDescriptor = Object.getOwnPropertyDescriptor(first, "host");
      const portDescriptor = Object.getOwnPropertyDescriptor(first, "port");
      const valid = Reflect.ownKeys(first).every((key) => typeof key === "string" && ["host", "port"].includes(key))
        && Object.getOwnPropertyNames(first).length === 2 && Object.getOwnPropertySymbols(first).length === 0
        && !!hostDescriptor && "value" in hostDescriptor && hostDescriptor.enumerable
        && !!portDescriptor && "value" in portDescriptor && portDescriptor.enumerable
        && hostDescriptor.value === "127.0.0.1" && portDescriptor.value === 55432
        && (args.length === 1 || (args.length === 2 && typeof args[1] === "function"));
      if (valid) canonicalArgs = [{ host: "127.0.0.1", port: 55432 }, ...(args.length === 2 ? [args[1]] : [])];
    }
    if (!canonicalArgs) {
      networkGuardCounters.rejectedTcp++;
      throw new Error("Creative C2 native guard rejected a noncanonical TCP socket overload; only literal target positional/object forms are accepted.");
    }
    networkGuardCounters.permittedTcp++;
    return Reflect.apply(connectImplementation, this, canonicalArgs);
  });
  const deny = () => { networkGuardCounters.rejectedOther++; throw new Error("Creative C2 native fixture forbids DNS, TLS, HTTP, and fetch."); };
  for (const [target, key] of descriptors.slice(1)) setValue(target, key, deny);
  return () => {
    descriptors.forEach(([target, key], index) => Object.defineProperty(target, key, originals[index]!));
  };
}

it("exercises literal TCP rejection and DNS/HTTP denial while preserving exact descriptors", () => {
  const net = runtimeRequire("node:net") as typeof import("node:net");
  const dns = runtimeRequire("node:dns") as typeof import("node:dns");
  const http = runtimeRequire("node:http") as typeof import("node:http");
  const http2 = runtimeRequire("node:http2") as typeof import("node:http2");
  const dgram = runtimeRequire("node:dgram") as typeof import("node:dgram");
  const originalDescriptors = [
    Object.getOwnPropertyDescriptor(net.Socket.prototype, "connect"),
    Object.getOwnPropertyDescriptor(dns, "lookup"),
    Object.getOwnPropertyDescriptor(http, "get"),
  ];
  const before = { ...networkGuardCounters };
  const connectCalls: Array<{ receiver: unknown; args: unknown[] }> = [];
  const controlledResult = { controlled: "socket" };
  const restore = installNativeSocketGuards(function (this: unknown, ...args: unknown[]) {
    connectCalls.push({ receiver: this, args });
    return controlledResult;
  });
  try {
    const socket = new net.Socket();
    expect(() => socket.connect({ host: "localhost", port: 55432 })).toThrow(/noncanonical TCP socket/);
    expect(() => socket.connect({ host: "127.0.0.1", port: 55433 })).toThrow(/noncanonical TCP socket/);
    expect(() => socket.connect(Object.create({ host: "127.0.0.1", port: 55432 }) as never)).toThrow(/noncanonical TCP socket/);
    const getterOptions = Object.defineProperties({}, {
      host: { get: () => "127.0.0.1", enumerable: true }, port: { value: 55432, enumerable: true },
    });
    expect(() => socket.connect(getterOptions as never)).toThrow(/noncanonical TCP socket/);
    const callback = () => {};
    expect(socket.connect(55432, "127.0.0.1", callback) as unknown).toBe(controlledResult);
    const supplied = Object.freeze({ host: "127.0.0.1", port: 55432 });
    expect(socket.connect(supplied as never, callback) as unknown).toBe(controlledResult);
    expect(connectCalls).toHaveLength(2);
    expect(connectCalls[0].args).toEqual([55432, "127.0.0.1", callback]);
    expect(connectCalls[1].args).toEqual([{ host: "127.0.0.1", port: 55432 }, callback]);
    expect(connectCalls[1].args[0]).not.toBe(supplied);
    expect(() => dns.lookup("example.invalid", () => {})).toThrow(/forbids DNS/);
    expect(() => http.get("https://example.invalid")).toThrow(/forbids DNS/);
    expect(() => net.createConnection({ host: "127.0.0.1", port: 55432 })).toThrow(/forbids DNS/);
    expect(() => http2.connect("https://example.invalid")).toThrow(/forbids DNS/);
    expect(() => dgram.createSocket("udp4")).toThrow(/forbids DNS/);
    expect(networkGuardCounters.rejectedTcp - before.rejectedTcp).toBe(4);
    expect(networkGuardCounters.rejectedOther - before.rejectedOther).toBe(5);
    expect(networkGuardCounters.permittedTcp - before.permittedTcp).toBe(2);
  } finally { restore(); }
  expect(Object.getOwnPropertyDescriptor(net.Socket.prototype, "connect")).toEqual(originalDescriptors[0]);
  expect(Object.getOwnPropertyDescriptor(dns, "lookup")).toEqual(originalDescriptors[1]);
  expect(Object.getOwnPropertyDescriptor(http, "get")).toEqual(originalDescriptors[2]);
});

it("preserves actual postgres Query and Drizzle builder laziness while enforcing dispatch HOLD", async () => {
  const packageRoot = installedPackageRoot(runtimeRequire, "postgres");
  const { Query } = await import(pathToFileURL(join(packageRoot, "src/query.js")).href) as { Query: new (...args: any[]) => Promise<unknown> };
  let executions = 0;
  const strings = Object.assign(["SELECT portable_lazy"], { raw: ["SELECT portable_lazy"] });
  const nativeQuery = new Query(strings, [], (query: { resolve: (value: unknown) => void }) => {
    executions++;
    query.resolve([{ value: 7 }]);
  }, () => {});
  const guardedQuery = trackLazyQuery(nativeQuery, "portable.actual-query", "portable-query", "SELECT portable_lazy", () => {}) as typeof nativeQuery & {
    values(): unknown; raw(): unknown; execute(): unknown; cursor(...args: unknown[]): unknown; readable(): unknown; writable(): unknown;
  };
  const valuesBuilder = guardedQuery.values();
  expect(valuesBuilder).toBe(guardedQuery);
  expect(executions).toBe(0);
  const rawBuilder = guardedQuery.raw();
  expect(rawBuilder).toBe(guardedQuery);
  expect(executions).toBe(0);
  expect(() => guardedQuery.cursor()).toThrow(/refuses unsupported cursor/);
  expect(() => guardedQuery.readable()).toThrow(/refuses unsupported readable/);
  expect(() => guardedQuery.writable()).toThrow(/refuses unsupported writable/);
  expect(executions).toBe(0);
  await guardedQuery.execute();
  expect(executions).toBe(1);

  let hold = false;
  const guardedRetained = trackLazyQuery(new Query(strings, [], () => { executions++; }, () => {}),
    "portable.retained-query", "portable-query", "SELECT retained", () => { if (hold) throw new Error("HOLD retained dispatch"); }) as Promise<unknown> & { raw(): unknown };
  expect(guardedRetained.raw()).toBe(guardedRetained);
  hold = true;
  expect(() => guardedRetained.then(() => undefined)).toThrow(/HOLD retained dispatch/);
  expect(executions).toBe(1);

  let directHandleCalls = 0;
  const guardedHandle = trackLazyQuery(new Query(strings, [], () => { directHandleCalls++; }, () => {}),
    "portable.retained-handle", "portable-query", "SELECT handle", () => {}) as Promise<unknown> & { handle(): Promise<void> };
  expect(() => guardedHandle.handle()).toThrow(/refuses unsupported handle/);
  expect(directHandleCalls).toBe(0);
  expect(executions).toBe(1);

  let delayedQuery!: { resolve: (value: unknown) => void };
  const unsettledQuery = new Query(strings, [], (query: { resolve: (value: unknown) => void }) => {
    delayedQuery = query;
    executions++;
    setTimeout(() => query.resolve([{ value: 11 }]), 35);
  }, () => {});
  const handleSurface = unsettledQuery as typeof unsettledQuery & { handle(): Promise<void> };
  const originalHandle = handleSurface.handle.bind(handleSurface);
  let handlePromise!: Promise<void>;
  handleSurface.handle = () => { handlePromise = originalHandle(); return handlePromise; };
  const guardedUnsettled = trackLazyQuery(unsettledQuery, "portable.pending-execute", "portable-query", "SELECT pending", () => {}) as typeof unsettledQuery & { execute(): unknown };
  guardedUnsettled.execute();
  expect([...activeOperations.values()].some((operation) => operation.label === "portable.pending-execute.execute" && operation.original === unsettledQuery)).toBe(true);
  await handlePromise;
  expect([...activeOperations.values()].some((operation) => operation.original === unsettledQuery)).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(delayedQuery).toBeDefined();
  expect([...activeOperations.values()].some((operation) => operation.original === unsettledQuery)).toBe(true);
  await guardedUnsettled;
  await Promise.resolve();
  expect([...activeOperations.values()].some((operation) => operation.original === unsettledQuery)).toBe(false);
  expect(executions).toBe(2);

  let expired = false;
  const pgRaw = trackLazyQuery(new Query(strings, [], () => { executions++; }, () => {}), "portable.pgraw", "portable-query",
    "SELECT pg_raw", () => { if (expired) throw new Error("HOLD expired retained PgRaw"); }) as Promise<unknown> & { raw(): unknown };
  expect(pgRaw.raw()).toBe(pgRaw);
  expired = true;
  expect(() => pgRaw.then(() => undefined)).toThrow(/HOLD expired retained PgRaw/);
  expect(executions).toBe(2);

  const forEachQuery = trackLazyQuery(new Query(strings, [], (query: { resolve: (value: unknown) => void }) => {
    executions++;
    setTimeout(() => query.resolve([{ value: 9 }]), 15);
  }, () => {}), "portable.foreach", "portable-query", "SELECT foreach", () => {}) as Promise<unknown> & { forEach(fn: () => void): unknown };
  forEachQuery.forEach(() => {});
  expect([...activeOperations.values()].some((operation) => operation.label === "portable.foreach.forEach")).toBe(true);
  await forEachQuery;
  expect(executions).toBe(3);

  const sqlClient = postgres(CLIENT_URL, { max: 1 });
  try {
    const db = drizzle(sqlClient, { schema: dbSchema });
    let builderHold = false;
    const builder = trackLazyQuery(db.select().from(creativeMedia).limit(1), "portable.drizzle-builder", "portable-drizzle",
      "SELECT from creative_media", () => { if (builderHold) throw new Error("HOLD Drizzle dispatch"); }) as { then: (...args: unknown[]) => unknown };
    builderHold = true;
    expect(() => builder.then(() => undefined)).toThrow(/HOLD Drizzle dispatch/);

    let rawExecutions = 0;
    const installedPgRaw = db.execute(drizzleSql.raw("SELECT portable_drizzle_pgraw")) as unknown as {
      execute: () => Promise<unknown>;
      then: (resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) => Promise<unknown>;
    };
    expect(installedPgRaw.constructor.name).toBe("PgRaw");
    installedPgRaw.execute = async () => { rawExecutions++; return { rows: [{ value: 13 }] }; };
    let rawExpired = true;
    const guardedPgRaw = trackLazyQuery(installedPgRaw, "portable.installed-pgraw", "portable-drizzle", "SELECT portable_drizzle_pgraw",
      () => { if (rawExpired) throw new Error("HOLD expired installed Drizzle PgRaw"); }) as typeof installedPgRaw;
    expect(() => guardedPgRaw.then(() => undefined)).toThrow(/HOLD expired installed Drizzle PgRaw/);
    expect(rawExecutions).toBe(0);
    rawExpired = false;
    await guardedPgRaw;
    expect(rawExecutions).toBe(1);
  } finally {
    await sqlClient.end({ timeout: 1 });
  }
});

it("bounds and registers the original setup task so delayed setup cannot resume ordinary dispatch", async () => {
  const runBoundedSetup = makeBoundedSetupController();
  let releaseSetup!: () => void;
  let didHold = false;
  let ddlStarts = 0;
  const gate = new Promise<void>((resolve) => { releaseSetup = resolve; });
  const bounded = runBoundedSetup(async () => {
    await gate;
    if (didHold) throw new Error("ordinary setup dispatch remained closed");
    ddlStarts++;
  }, performance.now() + 8, "portable delayed setup", (reason) => { didHold = true; expect(reason).toMatch(/setup portable delayed setup/); });
  await expect(bounded).rejects.toThrow(/did not acknowledge before deadline/);
  expect(didHold).toBe(true);
  expect([...activeOperations.values()].some((operation) => operation.label === "setup:portable delayed setup")).toBe(true);
  releaseSetup();
  const settleDeadline = performance.now() + 100;
  while (performance.now() < settleDeadline && [...activeOperations.values()].some((operation) => operation.label === "setup:portable delayed setup"))
    await new Promise((resolve) => setTimeout(resolve, 1));
  expect(ddlStarts).toBe(0);
  expect([...activeOperations.values()].some((operation) => operation.label === "setup:portable delayed setup")).toBe(false);
});

it("registers owned postgres unsafe methods before first use and routes private cleanup through that registry", () => {
  let held = false;
  const assertion = () => { if (held) throw new Error("HOLD private cleanup test"); };
  const owned = ownPostgres(CLIENT_URL, `portable-cleanup-${randomUUID()}`, { max: 1 }, () => {});
  expect(originalUnsafeMethods.has(owned)).toBe(true);
  const lazy = cleanupUnsafe(owned, CLEANUP_QUERY_AUTHORITY, "SELECT portable_cleanup", [], undefined, assertion) as PromiseLike<unknown>;
  held = true;
  expect(() => lazy.then(() => undefined)).toThrow(/HOLD private cleanup test/);
  expect([...activeOperations.values()].some((operation) => operation.sql === "SELECT portable_cleanup")).toBe(false);
});

it("registers original AppDb claim and runner promises immediately", async () => {
  const sqlClient = postgres(CLIENT_URL, { max: 1 });
  let resolveClaim!: (value: number) => void;
  let resolveRunner!: (value: string) => void;
  const claimOriginal = new Promise<number>((resolve) => { resolveClaim = resolve; });
  const runnerOriginal = new Promise<string>((resolve) => { resolveRunner = resolve; });
  const access = trackAccessInvocations({ claim: () => claimOriginal }, sqlClient);
  const runner = trackRunner({ run: () => runnerOriginal }, "portable.runner.run", "portable-runner");
  const claimPromise = access.claim();
  const runnerPromise = runner.run();
  expect([...activeOperations.values()].some((operation) => operation.original === claimOriginal && operation.label.endsWith("access.claim"))).toBe(true);
  expect([...activeOperations.values()].some((operation) => operation.original === runnerOriginal && operation.label === "portable.runner.run")).toBe(true);
  resolveClaim(7);
  resolveRunner("settled");
  await expect(claimPromise).resolves.toBe(7);
  await expect(runnerPromise).resolves.toBe("settled");
});

it("keeps rejected close acknowledgements and late originals as HOLD, then records their actual settlement", async () => {
  const closeFailure = new Error("portable close acknowledgement failure");
  const rejected = trackPromise(Promise.reject(closeFailure), "portable.end", "portable-client", "end");
  await expect(waitWithinDeadline(rejected, performance.now() + 100, "failed end acknowledgement")).rejects.toBe(closeFailure);
  await Promise.resolve();
  expect([...operationHistory].some((entry) => entry.label === "portable.end" && entry.settled === "rejected" && entry.error === String(closeFailure))).toBe(true);

  let settleLate!: (value: string) => void;
  const lateOriginal = new Promise<string>((resolve) => { settleLate = resolve; });
  const trackedLate = trackPromise(lateOriginal, "portable.late-query", "portable-client", "SELECT portable_gate");
  await expect(waitWithinDeadline(trackedLate, performance.now() + 5, "uncooperative original query")).rejects.toThrow(/HOLD/);
  expect([...activeOperations.values()].some((operation) => operation.original === lateOriginal && operation.sql === "SELECT portable_gate")).toBe(true);
  settleLate("actual late result");
  await expect(trackedLate).resolves.toBe("actual late result");
  await Promise.resolve();
  expect([...activeOperations.values()].some((operation) => operation.original === lateOriginal)).toBe(false);
  expect([...operationHistory].some((entry) => entry.label === "portable.late-query" && entry.settled === "fulfilled")).toBe(true);
});

it("always starts closes, caches cleanup HOLD, and does not convert late cancel/end into ACKs", async () => {
  const controller = makeCleanupController();
  let cancelStarted = 0;
  let closeStarted = 0;
  let settleCancel!: () => void;
  let settleClose!: () => void;
  const originalCancel = new Promise<void>((resolve) => { settleCancel = resolve; });
  const originalClose = new Promise<void>((resolve) => { settleClose = resolve; });
  const input = {
    deadlineMonotonic: performance.now() + 60,
    closeReserveMs: 20,
    verify: async () => {},
    cancel: () => { cancelStarted++; return originalCancel; },
    drain: async () => {},
    closeAll: () => { closeStarted++; return originalClose; },
  };
  const first = controller(input);
  const result = await first;
  expect(result.completed).toBe(false);
  expect(result.cancelled).toBe(false);
  expect(result.closed).toBe(false);
  expect(result.errors.length).toBeGreaterThan(0);
  expect(cancelStarted).toBe(1);
  expect(closeStarted).toBe(1);
  expect(controller(input)).toBe(first);
  settleCancel();
  settleClose();
  await originalCancel;
  await originalClose;
  expect(result.closed).toBe(false);
  expect(closeStarted).toBe(1);

  let failedCancelCalls = 0;
  let failedCloseCalls = 0;
  const verifyFailure = new Error("portable target identity mismatch");
  const failed = await makeCleanupController()({
    deadlineMonotonic: performance.now() + 100,
    closeReserveMs: 10,
    verify: async () => { throw verifyFailure; },
    cancel: async () => { failedCancelCalls++; },
    drain: async () => {},
    closeAll: async () => { failedCloseCalls++; throw new Error("portable end ACK failure"); },
  });
  expect(failed.verified).toBe(false);
  expect(failed.closed).toBe(false);
  expect(failed.errors).toContain(verifyFailure);
  expect(failedCancelCalls).toBe(0);
  expect(failedCloseCalls).toBe(1);

  let expiredPhaseStarts = 0;
  let reservedCloseStarts = 0;
  const phaseExpired = await makeCleanupController()({
    deadlineMonotonic: performance.now() + 100,
    closeReserveMs: 100,
    verify: async () => { expiredPhaseStarts++; },
    cancel: async () => { expiredPhaseStarts++; },
    drain: async () => { expiredPhaseStarts++; },
    closeAll: async () => { reservedCloseStarts++; },
  });
  expect(expiredPhaseStarts).toBe(0);
  expect(reservedCloseStarts).toBe(1);
  expect(phaseExpired.verified).toBe(false);
  expect(phaseExpired.closed).toBe(true);
});

it("pins canonical migration and plan bytes offline", async () => canonicalPreflight());

it("validates the six-field setup backend identity projection independently", () => {
  const row = { pid: 81, backend_start: "2026-10-28 12:00:00.123456+00", datid: 91, datname: DATABASE_NAME,
    usename: "slowlane_test", application_name: "creative-c2-shape-control" };
  expect(backendIdentityFromRow(row)).toEqual({ pid: 81, backendStart: row.backend_start, datid: 91, database: DATABASE_NAME,
    role: "slowlane_test", applicationName: "creative-c2-shape-control" });
  expect(() => backendIdentityFromRow({ ...row, backend_start: new Date(row.backend_start) })).toThrow(/six exact backend fields/);
});

it("keeps generated postgres application names exact within PostgreSQL's 63-byte field", () => {
  const suffix = "0123456789abcdef0123456789abcdef";
  const cleanupControl = ownedApplicationName("cleanup-control", "01234567-89ab-cdef-0123-456789abcdef");
  const identityClaimant = ownedApplicationName("identity-claimant", "01234567-89ab-cdef-0123-456789abcdef");
  expect(cleanupControl).toBe(`creative-c2-cleanup-control-${suffix}`);
  expect(identityClaimant).toBe(`creative-c2-identity-claimant-${suffix}`);
  expect(cleanupControl).toHaveLength(60);
  expect(identityClaimant).toHaveLength(62);
  expect(ownedApplicationName("cleanup-control", "fedcba98-7654-3210-fedc-ba9876543210")).not.toBe(cleanupControl);
  expect(() => ownedApplicationName("identity-claimant-overlong", "01234567-89ab-cdef-0123-456789abcdef"))
    .toThrow(/63-byte limit/);
});

it("classifies only observed direct or queued PostgreSQL claim blocker edges", () => {
  expect(claimWaitEdge([5343], 5343, 5342)).toBe("direct");
  expect(claimWaitEdge([5342], 5343, 5342)).toBe("queued");
  expect(claimWaitEdge([5343, 5342], 5343, 5342)).toBe("queued");
  expect(claimWaitEdge([], 5343, 5342)).toBeUndefined();
  expect(claimWaitEdge([1], 5343, 5342)).toBeUndefined();
});

it("serializes fixture Date parameters exactly as the installed postgres-js timestamp serializer", async () => {
  const packageRoot = installedPackageRoot(runtimeRequire, "postgres");
  const { types } = await import(pathToFileURL(join(packageRoot, "src/types.js")).href) as {
    types: { date: { serialize(value: Date): string } };
  };
  const timestamp = new Date("2026-10-28T13:20:30.123Z");
  expect(fixtureSqlParameter(timestamp)).toBe(types.date.serialize(timestamp));
  expect(fixtureSqlParameter("an existing text bind")).toBe("an existing text bind");

  const sqlClient = postgres(CLIENT_URL, { max: 1 });
  try {
    const serializers = sqlClient.options.serializers as Record<string, (value: unknown) => unknown>;
    const postgresJsTimestampSerializer = serializers["1184"];
    expect(postgresJsTimestampSerializer(timestamp)).toBe(fixtureSqlParameter(timestamp));
    drizzle(sqlClient);
    const drizzleTimestampSerializer = serializers["1184"];
    expect(drizzleTimestampSerializer).not.toBe(postgresJsTimestampSerializer);
    expect(drizzleTimestampSerializer(timestamp)).toBe(timestamp);
    // Drizzle intentionally installs identity serializers; raw fixture binds must
    // therefore pass the already serialized value while AppDb binds retain Drizzle semantics.
    expect(fixtureSqlParameter(timestamp)).not.toBe(drizzleTimestampSerializer(timestamp));
  } finally {
    await sqlClient.end({ timeout: 1 });
  }
});

benchmarkCase("verifies complete local source, dependency, and tool pins without opening a socket", () => {
  const roots = discoverResolvedDependencyRoots();
  const now = Date.now();
  const grant: RootAuthority = {
    purpose: PURPOSE,
    version: 1,
    source: {
      head: gitOutput(["rev-parse", "HEAD"]),
      tree: gitOutput(["rev-parse", "HEAD^{tree}"]),
      planSha256: sha256(readFileSync(PLAN_PATH)),
      fixtureSha256: sha256(readFileSync(FIXTURE_PATH)),
      loadedSourceSha256: hashTrackedGitTree(),
      canonicalSha256: { ...CANONICAL },
      lockSha256: sha256(readFileSync(join(REPO_ROOT, "pnpm-lock.yaml"))),
      packageManifestSha256: hashPackageManifestSet(),
      resolvedDependencyRoots: roots.map((path) => ({ path, sha256: hashReferentTree(path) })),
      node: { path: NODE_PATH, realpath: realpathSync(NODE_PATH), sha256: sha256(readFileSync(realpathSync(NODE_PATH))), version: process.versions.node },
      pnpm: { path: PNPM_PATH, realpath: realpathSync(PNPM_PATH), sha256: sha256(readFileSync(PNPM_PATH)), version: "12.14.0" },
    },
    target: { database: DATABASE_NAME, oid: "12345", role: "slowlane_test", owner: "slowlane_test", currentUser: "slowlane_test", sessionUser: "slowlane_test",
      serverAddress: "172.17.0.2/32", serverPort: 5432, serverVersionNum: 180006, postmasterStart: "2026-10-28 10:00:00+00" },
    window: { issuedAt: new Date(now - 1000).toISOString(), workUntil: new Date(now + 179_000).toISOString(), cleanupUntil: new Date(now + 199_000).toISOString(),
      expiresAt: new Date(now + 219_000).toISOString(), maximumSuiteMs: 180_000, maximumCaseMs: 30_000, maximumCleanupMs: 20_000 },
    cleanup: { retainTarget: true, allowFixtureControlRemoval: false },
  };
  expect(parseAuthority(CLIENT_URL, JSON.stringify(grant), true)).toEqual(grant);
}, 30_000);

it("rejects missing, extra, changed, and cyclic dependency referent pins", () => {
  const root = mkdtempSync(join(tmpdir(), "creative-c2-pins-"));
  try {
    const packageRoot = join(root, "declared");
    const nested = join(packageRoot, "nested");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(packageRoot, "index.js"), "module.exports = 1;\n");
    writeFileSync(join(nested, "payload.bin"), "referent bytes\n");
    symlinkSync(packageRoot, join(nested, "cycle"), "dir");
    const alias = join(root, "alias");
    symlinkSync(packageRoot, alias, "dir");
    const hash = hashReferentTree(packageRoot);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(() => assertResolvedRootPins([packageRoot], [])).toThrow(/coverage/);
    expect(() => assertResolvedRootPins([packageRoot], [{ path: packageRoot, sha256: hash }, { path: alias, sha256: hash }])).toThrow(/coverage/);
    expect(() => assertReferentHash(packageRoot, "0".repeat(64))).toThrow(/referents differ/);
    expect(() => assertReferentHash(alias, hash)).toThrow(/referents differ/);
    writeFileSync(join(nested, "payload.bin"), "changed referent bytes\n");
    expect(() => assertReferentHash(packageRoot, hash)).toThrow(/referents differ/);
    expect(() => assertResolvedRootPins([packageRoot], [{ path: packageRoot, sha256: hash }])).not.toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});

it("roundtrips a complete positive authority shape without authorizing a connection", () => {
  const now = Date.now();
  const hash = "a".repeat(64);
  const authorityShape: RootAuthority = {
    purpose: PURPOSE,
    version: 1,
    source: {
      head: "b".repeat(40), tree: "c".repeat(40), planSha256: "b195b20ba9c856d87c20a6f2a1236d28d98b11787addb3815c29d19a577e7c23",
      fixtureSha256: hash, loadedSourceSha256: hash, canonicalSha256: { ...CANONICAL }, lockSha256: hash, packageManifestSha256: hash,
      resolvedDependencyRoots: [{ path: "/offline/referent", sha256: hash }],
      node: { path: "/offline/node", realpath: "/offline/node", sha256: hash, version: "24.22.1" },
      pnpm: { path: "/offline/pnpm", realpath: "/offline/pnpm", sha256: hash, version: "12.14.0" },
    },
    target: { database: DATABASE_NAME, oid: "12345", role: "slowlane_test", owner: "slowlane_test", currentUser: "slowlane_test", sessionUser: "slowlane_test",
      serverAddress: "172.17.0.2/32", serverPort: 5432, serverVersionNum: 180006, postmasterStart: "2026-10-28 10:00:00+00" },
    window: { issuedAt: new Date(now - 1000).toISOString(), workUntil: new Date(now + 179_000).toISOString(), cleanupUntil: new Date(now + 199_000).toISOString(),
      expiresAt: new Date(now + 219_000).toISOString(), maximumSuiteMs: 180_000, maximumCaseMs: 30_000, maximumCleanupMs: 20_000 },
    cleanup: { retainTarget: true, allowFixtureControlRemoval: true },
  };
  const parsed = parseAuthority(CLIENT_URL, JSON.stringify(authorityShape), false);
  expect(parsed).toEqual(authorityShape);
});

benchmarkCase("measures the complete local dependency referent hash walk offline only", () => {
  const started = performance.now();
  const roots = discoverResolvedDependencyRoots();
  const hashes = roots.map((root) => hashReferentTree(root));
  console.info(JSON.stringify({ kind: "creative-c2-offline-dependency-benchmark", roots: roots.length, elapsedMs: performance.now() - started, hashes: hashes.length }));
});

if (nativeRequested && !nativeEnabled) {
  it("rejects partial Creative C2 root authority before opening a socket", () => {
    expect(nativeEnabled).toBe(true);
  });
}

nativeSuite("Creative C2 native recovery progress and claim acceptance", () => {
  beforeAll(async () => {
    const setupDeadline = Math.min(performance.now() + 24_000,
      performance.now() + Math.max(0, earlyAuthority ? Date.parse(earlyAuthority.window.workUntil) - Date.now() : 0));
    setupDeadlineMonotonic = setupDeadline;
    await makeBoundedSetupController()(async () => {
    authority = earlyAuthority;
    if (!authority) throw new Error("Native Creative C2 authority was not parsed before fixture setup.");
    suiteDeadlineMonotonic = performance.now() + Math.min(authority.window.maximumSuiteMs, Date.parse(authority.window.workUntil) - Date.now());
    await awaitSetupChild("canonical pin read", () => canonicalPreflight());
    const sourceFixture = await awaitSetupChild("fixture source read", () => readFile(FIXTURE_PATH));
    expect(sha256(sourceFixture)).toBe(authority.source.fixtureSha256);
    assertWorkActive("install native socket guard");
    restoreNetworkGuards = installNativeSocketGuards();
    assertWorkActive("open main postgres client");
    client = ownPostgres(rawUrl!, `creative-c2-main-${randomUUID()}`, {
      max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {},
      connection: { statement_timeout: 10_000, lock_timeout: 3_000 },
    });
    const [identity] = await requireClient().unsafe(`SELECT current_database() AS database_name, current_user, session_user,
      (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS database_oid,
      (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) AS owner_name,
      current_setting('server_version_num')::int AS server_version_num, inet_server_addr()::text AS server_addr,
      inet_server_port() AS server_port, pg_postmaster_start_time()::text AS postmaster_start,
      pid,backend_start::text AS backend_start,datid,datname,usename,application_name FROM pg_stat_activity WHERE pid=pg_backend_pid()`);
    const registeredBackend = await captureOwnedBackend(requireClient(), identity);
    expect(registeredBackend).toEqual(backendIdentityFromRow(identity));
    expect({ database_name: identity.database_name, current_user: identity.current_user, session_user: identity.session_user,
      database_oid: identity.database_oid, owner_name: identity.owner_name, server_version_num: identity.server_version_num,
      server_addr: identity.server_addr, server_port: identity.server_port, postmaster_start: identity.postmaster_start }).toEqual({
      database_name: DATABASE_NAME, current_user: "slowlane_test", session_user: "slowlane_test",
      database_oid: authority!.target.oid, owner_name: authority!.target.owner, server_version_num: 180006,
      server_addr: authority!.target.serverAddress, server_port: 5432, postmaster_start: authority!.target.postmasterStart,
    });
    const [inventory] = await requireClient().unsafe(`SELECT
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')) AS relations,
      (SELECT count(*)::int FROM pg_namespace WHERE nspname NOT IN ('public','pg_catalog','information_schema') AND nspname NOT LIKE 'pg_toast%') AS extra_schemas,
      (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public') AS public_functions,
      (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal) AS public_triggers,
      (SELECT count(*)::int FROM pg_extension WHERE extname <> 'plpgsql') AS extra_extensions,
      (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS other_sessions`);
    expect(inventory).toEqual({ relations: 0, extra_schemas: 0, public_functions: 0, public_triggers: 0, extra_extensions: 0, other_sessions: 0 });
    cleanupClient = await awaitSetupChild("cleanup control backend acquisition", () => openOwnedClient("cleanup-control", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} }));
    for (const [name] of Object.entries(CANONICAL)) {
      const migration = await awaitSetupChild(`canonical migration ${name} read`, () => readFile(new URL(name, `file://${MIGRATION_ROOT}/`), "utf8"));
      await requireClient().unsafe(migration, [], { prepare: false });
    }
    assertWorkActive("install AppDb harness bindings");
    appDb = drizzle(requireClient(), { schema: dbSchema });
    dbHarness.database = appDb;
    assertWorkActive("install synthetic service capability environment");
    process.env.INTERNAL_JOB_TOKEN = `creative-c2-synthetic-${randomUUID()}-${randomUUID()}`;
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    const accessDb = appDb as unknown as AppDb;
    const capability = serviceCapabilityForCli("creative.jobs.run");
    expect(capability.purpose).toBe("creative.jobs.run");
    // Keep the actual generated AppDb transaction bridge active for access.claim/effects.
    void accessDb;
    assertWorkActive("construct native repository bindings");
    const bindings = makeBindings();
    recovery = bindings.recovery;
    uploads = bindings.uploads;
    }, setupDeadline, "beforeAll", (reason) => { latchHold(reason); ordinaryDispatchClosed = true; });
    setupDeadlineMonotonic = 0;
  }, 25_000);

  afterAll(async () => {
    ordinaryDispatchClosed = true;
    const errors: unknown[] = [];
    try {
    if (!authority) throw new Error("Creative C2 HOLD: cleanup lacks root authority.");
    const cleanupGrant = authority;
    // One wall and monotonic bound starts at the first cleanup instruction.
    cleanupDeadlineMonotonic = Math.min(performance.now() + cleanupGrant.window.maximumCleanupMs,
      performance.now() + Math.max(0, Date.parse(cleanupGrant.window.cleanupUntil) - Date.now()));
    const remaining = () => Math.max(0, cleanupDeadlineMonotonic - performance.now());
    let cleanupIdentityVerified = false;
    let cleanupCancellationVerified = false;
    const outcome = await runCleanupController({
      deadlineMonotonic: cleanupDeadlineMonotonic,
      closeReserveMs: 5_000,
      verify: async () => {
        assertCleanupActive("verify exact cleanup target");
        if (!cleanupClient) throw new Error("Creative C2 HOLD: cleanup control client was never registered.");
        const [identity] = await cleanupUnsafe(cleanupClient, CLEANUP_QUERY_AUTHORITY,
          `SELECT current_database() AS database_name,current_user,session_user,
           (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS database_oid,
           inet_server_addr()::text AS server_addr,inet_server_port() AS server_port,pg_postmaster_start_time()::text AS postmaster_start`);
        if (identity.database_name !== cleanupGrant.target.database || identity.database_oid !== cleanupGrant.target.oid
          || identity.current_user !== cleanupGrant.target.role || identity.session_user !== cleanupGrant.target.role
          || identity.server_addr !== cleanupGrant.target.serverAddress || identity.server_port !== cleanupGrant.target.serverPort
          || identity.postmaster_start !== cleanupGrant.target.postmasterStart)
          throw new Error("Creative C2 HOLD: exact target identity changed before cleanup.");
        cleanupIdentityVerified = true;
      },
      cancel: async () => {
        const outstanding = [...activeOperations.values()].filter((operation) => operation.sql);
        for (const operation of outstanding) {
          const record = ownedClients.find((entry) => entry.applicationName === operation.appName);
          const backend = record?.backends.find((entry) => entry.database === cleanupGrant.target.database && entry.role === cleanupGrant.target.role);
          if (!backend) throw new Error(`Creative C2 HOLD: no exact registered backend for ${operation.appName}:${operation.label}.`);
          assertCleanupActive("cancel registered exact query");
          const [live] = await cleanupUnsafe(cleanupClient!, CLEANUP_QUERY_AUTHORITY,
            `SELECT pid,backend_start::text AS backend_start,datid,datname,usename,application_name,query,query_start::text AS query_start,state FROM pg_stat_activity
             WHERE pid=$1 AND backend_start=$2 AND datid=$3 AND datname=$4 AND usename=$5 AND application_name=$6`,
            [backend.pid, backend.backendStart, backend.datid, backend.database, backend.role, backend.applicationName]);
          if (!live || live.state !== "active" || String(live.query).trim() !== operation.sql!.trim())
            throw new Error(`Creative C2 HOLD: active query no longer matches registered original (${backend.pid}).`);
          const [ack] = await cleanupUnsafe(cleanupClient!, CLEANUP_QUERY_AUTHORITY,
            `SELECT pg_cancel_backend(pid) AS cancelled FROM pg_stat_activity WHERE pid=$1 AND backend_start=$2 AND datid=$3
             AND datname=$4 AND usename=$5 AND application_name=$6 AND query=$7 AND query_start=$8 AND state='active'`,
            [backend.pid, backend.backendStart, backend.datid, backend.database, backend.role, backend.applicationName, live.query, live.query_start]);
          if (ack?.cancelled !== true) throw new Error(`Creative C2 HOLD: exact query cancellation not acknowledged (${backend.pid}).`);
        }
        cleanupCancellationVerified = true;
      },
      drain: async () => {
        while ([...activeOperations.values()].some((operation) => !operation.label.startsWith("cleanup:"))) {
          assertCleanupActive("drain original SQL/application tasks");
          await new Promise<void>((resolve) => setTimeout(resolve, Math.min(25, remaining())));
        }
        if (fixtureControlsCreated && cleanupGrant.cleanup.allowFixtureControlRemoval && cleanupIdentityVerified
          && cleanupCancellationVerified && !holdReason) {
          await cleanupUnsafe(cleanupClient!, CLEANUP_QUERY_AUTHORITY,
            "DROP TRIGGER IF EXISTS creative_c2_reject_finish_cleanup ON identity_audit_events; DROP FUNCTION IF EXISTS public.creative_c2_reject_finish_cleanup_fn()", [], { prepare: false });
          fixtureControlsCreated = false;
        }
      },
      closeAll: async (deadline) => {
        const acks = ownedClients.map(({ client: owned }) => {
          // Initiate every original close before awaiting any one acknowledgement.
          try { return Promise.resolve(owned.end({ timeout: Math.max(1, Math.floor((deadline - performance.now()) / 1000)) })); }
          catch (error) { return Promise.reject(error); }
        });
        await waitWithinDeadline(Promise.allSettled(acks).then((results) => {
          const failures = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
          if (failures.length) throw new AggregateError(failures, "One or more original postgres end acknowledgements failed.");
        }), deadline, "all original client end acknowledgements");
      },
    });
    errors.push(...outcome.errors);
    if (!outcome.completed) latchHold("cleanup failed to verify, cancel, drain, and close within shared deadline");
    } finally {
      try { restoreNetworkGuards?.(); } catch (error) { errors.push(error); }
      restoreNetworkGuards = undefined;
      if (originalJobToken === undefined) delete process.env.INTERNAL_JOB_TOKEN; else process.env.INTERNAL_JOB_TOKEN = originalJobToken;
      if (originalJobScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES; else process.env.INTERNAL_JOB_SCOPES = originalJobScopes;
    }
    if (errors.length) throw new AggregateError(errors,
      `Creative C2 HOLD: native cleanup did not receive all acknowledgements; case=${currentCaseName || "suite-cleanup"}; hold=${holdReason ?? "none"}; operations=${JSON.stringify(operationHistory)}`);
  }, 20_000);

  nativeCase("makes bounded progress past malformed/deferred pre-LIMIT rows across reconstructed runners", async () => {
    const fixture = await seedWorkspace();
    const old = new Date(Date.now() - 60_000);
    const excluded: string[] = [];
    const orphanWorkspaceIds: string[] = [];
    for (let i = 0; i < 11; i++) {
      excluded.push((await seedMedia(fixture, { status: "archived", uploadState: "initializing", updatedAt: old })).id as string);
      excluded.push((await seedMedia(fixture, { objectKey: `wrong/${randomUUID()}`, updatedAt: old })).id as string);
      excluded.push((await seedMedia(fixture, { recoveryFence: "9007199254740991", updatedAt: old })).id as string);
      const absentWorkspaceId = randomUUID();
      orphanWorkspaceIds.push(absentWorkspaceId);
      excluded.push((await seedMedia(fixture, { workspaceId: absentWorkspaceId, actorId: fixture.actorId, updatedAt: old })).id as string);
    }
    const controls = [
      (await seedMedia(fixture, { status: "ready", uploadState: "complete", quotaState: "committed", storageVersion: "ready-control-version", byteSize: 100, expiresInMs: 600_000, updatedAt: old })).id as string,
      (await seedMedia(fixture, { expiresInMs: 600_000, updatedAt: old })).id as string,
      (await seedMedia(fixture, { leaseToken: randomUUID(), leaseInMs: 600_000, updatedAt: old })).id as string,
    ];
    const due = [] as string[];
    const tiedAt = new Date(old.getTime() + 1);
    for (let index = 0; index < 5; index++) due.push((await seedMedia(fixture, { updatedAt: tiedAt })).id as string);
    const beforeExcluded = await snapshotRowsByIds([...excluded, ...controls]);
    const beforeFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId, ...orphanWorkspaceIds]);
    const visits: string[] = [];
    const first = trackRunner(createMediaRecoveryRunner({ repository: tracedRepository(requireRecovery().recovery, visits), ...adapters() }), "runner:first.run");
    const firstResult = await first.run({ limit: 2 });
    expect(firstResult).toEqual({ visited: 2, ready: 0, cleaned: 0, deferred: 2, failed: 0 });
    expect(visits).toEqual([...due].sort().slice(0, 2));
    const firstClaim = await requireClient().unsafe(`SELECT id,recovery_lease_token,recovery_lease_until,recovery_fence FROM creative_media WHERE id=ANY($1::uuid[]) ORDER BY updated_at,id`, [due]);
    expect(firstClaim.filter((row) => row.recovery_lease_token !== null)).toHaveLength(2);
    expect(firstClaim.filter((row) => row.recovery_lease_token !== null).map((row) => row.id)).toEqual([...due].sort().slice(0, 2));
    expect(new Set(firstClaim.filter((row) => row.recovery_lease_token !== null).map((row) => row.recovery_lease_token)).size).toBe(2);
    const secondVisits: string[] = [];
    const second = trackRunner(createMediaRecoveryRunner({ repository: tracedRepository(makeBindings().recovery, secondVisits), ...adapters() }), "runner:second.run");
    const secondResult = await second.run({ limit: 2 });
    expect(secondResult).toEqual({ visited: 2, ready: 0, cleaned: 0, deferred: 2, failed: 0 });
    expect(secondVisits).toEqual([...due].sort().slice(2, 4));
    const thirdVisits: string[] = [];
    const third = trackRunner(createMediaRecoveryRunner({ repository: tracedRepository(makeBindings().recovery, thirdVisits), ...adapters() }), "runner:third.run");
    expect(await third.run({ limit: 2 })).toEqual({ visited: 1, ready: 0, cleaned: 0, deferred: 1, failed: 0 });
    expect(thirdVisits).toEqual([...due].sort().slice(4, 5));
    const afterExcluded = await snapshotRowsByIds([...excluded, ...controls]);
    expect(afterExcluded).toEqual(beforeExcluded);
    expect(withoutClaimChangesInFamilies(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId, ...orphanWorkspaceIds]), due))
      .toEqual(withoutClaimChangesInFamilies(beforeFamilies, due));
    const claimed = await requireClient().unsafe(`SELECT count(*)::int AS count FROM creative_media WHERE id=ANY($1::uuid[]) AND recovery_lease_token IS NOT NULL`, [due]);
    expect(claimed[0].count).toBe(5);
    expect(due).toHaveLength(5);
  }, nativeCaseTimeout());

  nativeCase("persists only safely incrementable fence claims and rejects expired grants", async () => {
    const fixture = await seedWorkspace();
    const boundary = ["9007199254740990", "9007199254740991", "9007199254740992"];
    const ids: string[] = [];
    for (const recoveryFence of boundary) ids.push((await seedMedia(fixture, { recoveryFence })).id as string);
    const before = await rowSnapshot(fixture.workspaceId, ids);
    const beforeFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    const { access, uploads: uploadRepo } = makeBindings();
    const candidates = await uploadRepo.listRecoverable({ limit: 200 });
    expect(candidates.some((candidate) => ids.includes(candidate.id))).toBe(true);
    const leaseToken = randomUUID();
    const leaseUntil = new Date(Date.now() + 60_000);
    for (let index = 0; index < ids.length; index++) {
      const fence = await access.claim({ workspaceId: fixture.workspaceId, uploadId: ids[index], actorId: fixture.actorId,
        leaseToken, leaseUntil });
      expect(fence).toBe(index === 0 ? 9_007_199_254_740_991 : null);
    }
    const after = await rowSnapshot(fixture.workspaceId, ids);
    const beforeById = new Map(before.map((row) => [(row as Record<string, unknown>).id, row as Record<string, unknown>]));
    const afterById = new Map(after.map((row) => [(row as Record<string, unknown>).id, row as Record<string, unknown>]));
    const changed = afterById.get(ids[0])!;
    expect(changed.recovery_lease_token).toBe(leaseToken);
    expect(new Date(String(changed.recovery_lease_until)).getTime()).toBe(leaseUntil.getTime());
    expect(Number(changed.recovery_fence)).toBe(9_007_199_254_740_991);
    expect(withoutClaimChanges(changed)).toEqual(withoutClaimChanges(beforeById.get(ids[0])!));
    expect(afterById.get(ids[1])).toEqual(beforeById.get(ids[1]));
    expect(afterById.get(ids[2])).toEqual(beforeById.get(ids[2]));
    expect(withoutClaimChangesInFamilies(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]), [ids[0]]))
      .toEqual(withoutClaimChangesInFamilies(beforeFamilies, [ids[0]]));
    await parkExactNoWriteFixture(ids[1]);
    await parkExactNoWriteFixture(ids[2]);
    const id = (await seedMedia(fixture)).id as string;
    const beforeExpired = await rowSnapshot(fixture.workspaceId, [id]);
    const beforeExpiredFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    const expired = await access.claim({ workspaceId: fixture.workspaceId, uploadId: id, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() - 1000) });
    expect(expired).toBeNull();
    expect(await rowSnapshot(fixture.workspaceId, [id])).toEqual(beforeExpired);
    expect(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])).toEqual(beforeExpiredFamilies);
    expect(await access.claim({ workspaceId: fixture.workspaceId, uploadId: id, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) })).not.toBeNull();
  }, nativeCaseTimeout());

  nativeCase("honors canonical CHECK constraints and revalidates structural fields under row locks", async () => {
    const fixture = await seedWorkspace();
    const invalidFenceId = (await seedMedia(fixture)).id as string;
    const invalidFenceBefore = await rowSnapshot(fixture.workspaceId, [invalidFenceId]);
    const invalidFenceFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    await expect(requireClient().unsafe("UPDATE creative_media SET recovery_fence=-1 WHERE workspace_id=$1 AND id=$2", [fixture.workspaceId, invalidFenceId])).rejects.toMatchObject({ code: "23514" });
    expect(await rowSnapshot(fixture.workspaceId, [invalidFenceId])).toEqual(invalidFenceBefore);
    expect(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])).toEqual(invalidFenceFamilies);
    const beforePositiveClaimFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    expect(await makeBindings().access.claim({ workspaceId: fixture.workspaceId, uploadId: invalidFenceId, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) })).not.toBeNull();
    expect(withoutClaimChangesInFamilies(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]), [invalidFenceId]))
      .toEqual(withoutClaimChangesInFamilies(beforePositiveClaimFamilies, [invalidFenceId]));
    const invalidReadyFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    await expect(seedMedia(fixture, { status: "ready", uploadState: "complete", quotaState: "committed" })).rejects.toMatchObject({ code: "23514" });
    expect(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])).toEqual(invalidReadyFamilies);

    const { access, uploads: uploadRepo } = makeBindings();
    const changedKeyId = (await seedMedia(fixture)).id as string;
    expect((await uploadRepo.listRecoverable({ limit: 200 })).some((row) => row.id === changedKeyId)).toBe(true);
    await requireClient().unsafe("UPDATE creative_media SET object_key=$3 WHERE workspace_id=$1 AND id=$2", [fixture.workspaceId, changedKeyId, `wrong/${changedKeyId}`]);
    const changedKey = await rowSnapshot(fixture.workspaceId, [changedKeyId]);
    const changedKeyFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    expect(await access.claim({ workspaceId: fixture.workspaceId, uploadId: changedKeyId, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) })).toBeNull();
    expect(await rowSnapshot(fixture.workspaceId, [changedKeyId])).toEqual(changedKey);
    expect(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])).toEqual(changedKeyFamilies);

    const lockedId = (await seedMedia(fixture)).id as string;
    const observer = await openOwnedClient("observer", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const blocker = await openOwnedClient("blocker", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    let claim: Promise<number | null> | undefined;
    try {
      await blocker.begin(async (tx) => {
        const [activity] = await tx.unsafe("SELECT pg_backend_pid() AS pid");
        const blockerPid = Number(activity.pid);
        await tx.unsafe("SELECT id FROM creative_media WHERE workspace_id=$1 AND id=$2 FOR UPDATE", [fixture.workspaceId, lockedId]);
        claim = access.claim({ workspaceId: fixture.workspaceId, uploadId: lockedId, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) });
        const waiting = await waitForLockWaiter(observer, "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>$1 AND query ILIKE '%UPDATE creative_media%' ORDER BY query_start DESC LIMIT 1", [blockerPid]);
        await waitUntilBlocked(observer, Number(waiting.pid), blockerPid);
        await tx.unsafe("UPDATE creative_media SET status='archived',updated_at=clock_timestamp() WHERE workspace_id=$1 AND id=$2", [fixture.workspaceId, lockedId]);
      });
      expect(await claim).toBeNull();
      const archived = await rowSnapshot(fixture.workspaceId, [lockedId]);
      expect((archived[0] as Record<string, unknown>).status).toBe("archived");
    } finally {
      retainOwned(blocker, observer);
    }

    const orphanWorkspace = randomUUID();
    const orphan = (await seedMedia(fixture, { workspaceId: orphanWorkspace, actorId: fixture.actorId })).id as string;
    const beforeOrphan = await rowSnapshot(orphanWorkspace, [orphan]);
    const beforeOrphanFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId, orphanWorkspace]);
    expect((await uploadRepo.listRecoverable({ limit: 200 })).some((row) => row.id === orphan)).toBe(false);
    expect(await access.claim({ workspaceId: orphanWorkspace, uploadId: orphan, actorId: randomUUID(), leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) })).toBeNull();
    expect(await rowSnapshot(orphanWorkspace, [orphan])).toEqual(beforeOrphan);
    expect(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId, orphanWorkspace])).toEqual(beforeOrphanFamilies);
  }, nativeCaseTimeout());

  nativeCase("serializes two real claims through the same locked workspace and gives only one lease", async () => {
    const fixture = await seedWorkspace();
    const rowId = (await seedMedia(fixture, { updatedAt: new Date(Date.now() + 1000) })).id as string;
    const candidate = await requireRecovery().uploads.listRecoverable({ limit: 200 });
    const row = candidate.find((item) => item.workspaceId === fixture.workspaceId && item.id === rowId);
    expect(row).toBeDefined();
    if (!row) throw new Error("Native claim fixture discovery did not return its scoped row.");
    const observer = await openOwnedClient("observer", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const blocker = await openOwnedClient("blocker", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const claimantA = await openOwnedClient("claimant-a", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const claimantB = await openOwnedClient("claimant-b", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const appDbA = drizzle(claimantA, { schema: dbSchema }) as unknown as AppDb;
    const appDbB = drizzle(claimantB, { schema: dbSchema }) as unknown as AppDb;
    const claimantAName = ownedClients.find((entry) => entry.client === claimantA)!.applicationName;
    const claimantBName = ownedClients.find((entry) => entry.client === claimantB)!.applicationName;
    const discoveredA = (await makeBindings(appDbA, claimantA).uploads.listRecoverable({ limit: 200 })).find((item) => item.id === row.id);
    const discoveredB = (await makeBindings(appDbB, claimantB).uploads.listRecoverable({ limit: 200 })).find((item) => item.id === row.id);
    expect(discoveredA).toMatchObject({ id: row.id, workspaceId: row.workspaceId, actorId: row.actorId, objectKey: row.objectKey, reservationKey: row.reservationKey });
    expect(discoveredB).toEqual(discoveredA);
    const beforeFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    const claims: Array<Promise<number | null>> = [];
    try {
      await blocker.begin(async (tx) => {
        const [activity] = await tx.unsafe("SELECT pg_backend_pid() AS pid,backend_start::text AS backend_start,datid,datname,usename,application_name FROM pg_stat_activity WHERE pid=pg_backend_pid()");
        const blockerPid = Number(activity.pid);
        expect(activity.datname).toBe(DATABASE_NAME);
        expect(activity.usename).toBe("slowlane_test");
        expect(Number(activity.datid)).toBe(Number(authority!.target.oid));
        expect(activity.application_name).toBe(ownedClients.find((entry) => entry.client === blocker)?.applicationName);
        await tx.unsafe("SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE", [fixture.workspaceId]);
        for (let index = 0; index < 2; index++) {
          const access = trackAccessInvocations(createAppMediaRecoverySql({ database: index === 0 ? appDbA : appDbB }), index === 0 ? claimantA : claimantB);
          claims.push(access.claim({ workspaceId: row.workspaceId, uploadId: row.id, actorId: row.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) }));
        }
        const deadline = Math.min(performance.now() + 8_000, caseDeadlineMonotonic);
        let waiters: Array<{ pid: number; backend_start: string; datid: number; datname: string; usename: string; application_name: string; query: string; query_start: string }> = [];
        while (performance.now() < deadline) {
          assertWorkActive("observe both exact workspace-claim lock waiters");
          waiters = await observer.unsafe<{ pid: number; backend_start: string; datid: number; datname: string; usename: string; application_name: string; query: string; query_start: string }[]>(`SELECT pid,backend_start::text AS backend_start,datid,datname,usename,application_name,query,query_start::text AS query_start
            FROM pg_stat_activity WHERE datname=$2 AND usename=$3 AND application_name=ANY($4::text[]) AND pid<>$1
              AND wait_event_type='Lock' AND query ILIKE '%identity_workspaces%FOR UPDATE%' ORDER BY query_start`,
            [blockerPid, DATABASE_NAME, "slowlane_test", [claimantAName, claimantBName]]);
          if (waiters.length >= 2) break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(waiters).toHaveLength(2);
        expect(new Set(waiters.map((waiter) => Number(waiter.pid))).size).toBe(2);
        expect(waiters.map((waiter) => waiter.application_name).sort()).toEqual([claimantAName, claimantBName].sort());
        for (const waiter of waiters) {
          const expectedBackend = ownedClients.find((entry) => entry.applicationName === waiter.application_name)?.backends.find((entry) => entry.pid === Number(waiter.pid));
          expect(expectedBackend?.backendStart).toBe(waiter.backend_start);
        }
        const firstEdge = await waitUntilBlocked(observer, Number(waiters[0].pid), blockerPid);
        expect(firstEdge.blockers).toContain(blockerPid);
        expect(firstEdge.backend_start).toEqual(waiters[0].backend_start);
        expect(firstEdge.application_name).toBe(waiters[0].application_name);
        expect(Number(firstEdge.datid)).toBe(Number(authority!.target.oid));
        const secondEdge = await waitUntilBlockedByAny(observer, Number(waiters[1].pid), [blockerPid, Number(waiters[0].pid)]);
        const reportedQueueRelation = claimWaitEdge(secondEdge.blockers.map(Number), blockerPid, Number(waiters[0].pid));
        // Some PostgreSQL lock queues report the earlier claimant as a soft blocker;
        // row-lock waits can instead report their actual lock owner directly. Preserve
        // and assert the server's observed edge without inventing an unreported one.
        expect(reportedQueueRelation).toBeDefined();
        if (reportedQueueRelation === "queued") expect(secondEdge.blockers).toContain(Number(waiters[0].pid));
        else expect(secondEdge.blockers).toContain(blockerPid);
        expect(secondEdge.backend_start).toEqual(waiters[1].backend_start);
        expect(secondEdge.application_name).toBe(waiters[1].application_name);
        expect(Number(secondEdge.datid)).toBe(Number(authority!.target.oid));
        for (const waiter of waiters) {
          expect(waiter.datname).toBe(DATABASE_NAME);
          expect(waiter.usename).toBe("slowlane_test");
          expect(Number(waiter.datid)).toBe(Number(authority!.target.oid));
          expect([claimantAName, claimantBName]).toContain(waiter.application_name);
        }
      });
      const claimResults = await Promise.all(claims);
      expect(claimResults.filter((claim) => claim !== null)).toHaveLength(1);
      expect(claimResults.filter((claim) => claim === null)).toHaveLength(1);
      const [persisted] = await requireClient().unsafe("SELECT recovery_lease_token,recovery_lease_until, recovery_fence::text AS recovery_fence, recovery_lease_until>clock_timestamp() AS live FROM creative_media WHERE workspace_id=$1 AND id=$2", [fixture.workspaceId, row.id]);
      expect(persisted.live).toBe(true);
      expect(persisted.recovery_lease_token).toBeTruthy();
      expect(Number(persisted.recovery_fence)).toBe(claimResults.find((claim) => claim !== null));
      expect(withoutClaimChangesInFamilies(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]), [row.id]))
        .toEqual(withoutClaimChangesInFamilies(beforeFamilies, [row.id]));
    } finally {
      retainOwned(blocker, observer, claimantA, claimantB);
    }
  }, nativeCaseTimeout());

  nativeCase("claims a disjoint workspace while the first workspace row remains locked", async () => {
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture, { workspaceId: fixture.otherWorkspaceId, actorId: fixture.otherActorId, updatedAt: new Date(Date.now() + 1000) })).id as string;
    const beforeFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    const blocker = await openOwnedClient("blocker", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    try {
      await blocker.begin(async (tx) => {
        await tx.unsafe("SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE", [fixture.workspaceId]);
        const result = await makeBindings().access.claim({ workspaceId: fixture.otherWorkspaceId, uploadId: id, actorId: fixture.otherActorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) });
        expect(result).not.toBeNull();
      });
      expect(withoutClaimChangesInFamilies(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]), [id]))
        .toEqual(withoutClaimChangesInFamilies(beforeFamilies, [id]));
    } finally {
      retainOwned(blocker);
    }
  }, nativeCaseTimeout());

  nativeCase("rechecks lease expiry after real workspace and media lock waits", async () => {
    const fixture = await seedWorkspace();
    const observer = await openOwnedClient("observer", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const blocker = await openOwnedClient("blocker", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const longWindowClient = await openOwnedClient("short-lease", {
      max: 2, connect_timeout: 5, idle_timeout: 2, onnotice: () => {},
      connection: { statement_timeout: 15_000, lock_timeout: 10_000 },
    });
    const longWindowDb = drizzle(longWindowClient, { schema: dbSchema }) as unknown as AppDb;
    const { access } = makeBindings(longWindowDb);
    let claim: Promise<number | null> | undefined;
    try {
      for (const lockTarget of ["workspace", "media"] as const) {
        const id = (await seedMedia(fixture, { updatedAt: new Date(Date.now() + 1000) })).id as string;
        const before = await rowSnapshot(fixture.workspaceId, [id]);
        const beforeFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
        await blocker.begin(async (tx) => {
          const [activity] = await tx.unsafe("SELECT pg_backend_pid() AS pid");
          const blockerPid = Number(activity.pid);
          if (lockTarget === "workspace") await tx.unsafe("SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE", [fixture.workspaceId]);
          else await tx.unsafe("SELECT id FROM creative_media WHERE workspace_id=$1 AND id=$2 FOR UPDATE", [fixture.workspaceId, id]);
          const [timestamp] = await observer.unsafe("SELECT clock_timestamp() AS now");
          const leaseUntil = new Date(new Date(timestamp.now).getTime() + 3000);
          const [liveClock] = await observer.unsafe("SELECT clock_timestamp() AS now");
          expect(new Date(liveClock.now).getTime()).toBeLessThan(leaseUntil.getTime());
          claim = access.claim({ workspaceId: fixture.workspaceId, uploadId: id, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil });
          const queryFilter = lockTarget === "workspace" ? "%identity_workspaces%FOR UPDATE%" : "%UPDATE creative_media%";
          const claimantAppName = ownedClients.find((entry) => entry.client === longWindowClient)?.applicationName;
          const waiting = await waitForLockWaiter(observer, `SELECT pid,backend_start::text AS backend_start,datid,datname,usename,application_name FROM pg_stat_activity
            WHERE datname=$3 AND usename=$4 AND application_name=$5 AND wait_event_type='Lock' AND pid<>$1 AND query ILIKE $2
            ORDER BY query_start DESC LIMIT 1`, [blockerPid, queryFilter, DATABASE_NAME, "slowlane_test", claimantAppName ?? ""]);
          expect(waiting.datname).toBe(DATABASE_NAME);
          expect(waiting.usename).toBe("slowlane_test");
          expect(waiting.application_name).toBe(claimantAppName);
          const edge = await waitUntilBlocked(observer, Number(waiting.pid), blockerPid);
          expect(edge.blockers).toContain(blockerPid);
          const [observedLive] = await observer.unsafe("SELECT clock_timestamp() AS now");
          expect(new Date(observedLive.now).getTime()).toBeLessThan(leaseUntil.getTime());
          let pastLease = false;
          while (performance.now() < caseDeadlineMonotonic && !pastLease) {
            assertWorkActive("prove database lease elapsed during exact lock wait");
            const [clock] = await observer.unsafe("SELECT clock_timestamp() AS now");
            pastLease = new Date(clock.now).getTime() >= leaseUntil.getTime();
            if (pastLease) expect(new Date(clock.now).getTime()).toBeGreaterThanOrEqual(leaseUntil.getTime());
            else {
              const waitMs = Math.min(25, leaseUntil.getTime() - new Date(clock.now).getTime());
              await new Promise((resolve) => setTimeout(resolve, waitMs));
            }
          }
          expect(pastLease).toBe(true);
        });
        expect(claim).toBeDefined();
        expect(await claim).toBeNull();
        expect(await rowSnapshot(fixture.workspaceId, [id])).toEqual(before);
        expect(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])).toEqual(beforeFamilies);
        await parkExactNoWriteFixture(id);
        claim = undefined;
      }
    } finally {
      retainOwned(blocker, observer, longWindowClient);
    }
  }, nativeCaseTimeout());

  nativeCase("rejects a service-purpose change that occurs while the real claim waits", async () => {
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture, { updatedAt: new Date(Date.now() + 1000) })).id as string;
    const before = await rowSnapshot(fixture.workspaceId, [id]);
    const beforeFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    const observer = await openOwnedClient("observer", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const blocker = await openOwnedClient("blocker", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const savedScopes = process.env.INTERNAL_JOB_SCOPES;
    let claim: Promise<number | null> | undefined;
    try {
      await blocker.begin(async (tx) => {
        const [activity] = await tx.unsafe("SELECT pg_backend_pid() AS pid");
        const blockerPid = Number(activity.pid);
        await tx.unsafe("SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE", [fixture.workspaceId]);
        claim = makeBindings().access.claim({ workspaceId: fixture.workspaceId, uploadId: id, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) });
        const waiting = await waitForLockWaiter(observer, "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>$1 AND query ILIKE '%identity_workspaces%FOR UPDATE%' ORDER BY query_start DESC LIMIT 1", [blockerPid]);
        await waitUntilBlocked(observer, Number(waiting.pid), blockerPid);
        process.env.INTERNAL_JOB_SCOPES = "";
      });
      await expect(claim).rejects.toThrow(/purpose is disabled/i);
      expect(await rowSnapshot(fixture.workspaceId, [id])).toEqual(before);
      expect(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])).toEqual(beforeFamilies);
      await parkExactNoWriteFixture(id);
    } finally {
      if (savedScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES; else process.env.INTERNAL_JOB_SCOPES = savedScopes;
      retainOwned(blocker, observer);
    }
  }, nativeCaseTimeout());

  nativeCase("rejects an initially disabled or wrong-purpose capability before any claim write", async () => {
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture)).id as string;
    const before = await rowSnapshot(fixture.workspaceId, [id]);
    const beforeFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    const savedScopes = process.env.INTERNAL_JOB_SCOPES;
    try {
      process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
      const access = trackAccessInvocations(createAppMediaRecoverySql({ database: appDb as unknown as AppDb }), requireClient());
      expect(() => access.authorize()).toThrow(/service runner is not configured/i);
      await expect(access.claim({ workspaceId: fixture.workspaceId, uploadId: id, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) })).rejects.toThrow(/service runner is not configured/i);
      expect(await rowSnapshot(fixture.workspaceId, [id])).toEqual(before);
      expect(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])).toEqual(beforeFamilies);
      await parkExactNoWriteFixture(id);
    } finally {
      if (savedScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES; else process.env.INTERNAL_JOB_SCOPES = savedScopes;
    }
  }, nativeCaseTimeout());

  nativeCase("defers unknown quota, missing-version cleanup, and committed cleanup without settlement authority", async () => {
    const fixture = await seedWorkspace();
    const unknownId = (await seedMedia(fixture, { updatedAt: new Date(Date.now() + 1000) })).id as string;
    const missingVersionId = (await seedMedia(fixture, { status: "rejected", uploadState: "cleanup_pending", quotaState: "release_pending", updatedAt: new Date(Date.now() + 2000) })).id as string;
    const committedId = (await seedMedia(fixture, { status: "rejected", uploadState: "cleanup_pending", quotaState: "committed", storageVersion: "committed-fixture-version", byteSize: 100, updatedAt: new Date(Date.now() + 3000) })).id as string;
    const ids = [unknownId, missingVersionId, committedId];
    const before = await rowSnapshot(fixture.workspaceId, ids);
    const beforeFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    const beforeAudit = await requireClient().unsafe("SELECT count(*)::int AS count FROM identity_audit_events");
    const ports = adapters();
    ports.quota.lookup = vi.fn(async (input: Parameters<MediaQuotaPort["lookup"]>[0]) => {
      const state: "held" | "committed" | "unknown" = input.reservationId === `quota-${missingVersionId}` ? "held" : input.reservationId === `quota-${committedId}` ? "committed" : "unknown";
      return { state, reservationId: input.reservationId ?? "quota-fixture" };
    });
    const visits: string[] = [];
    const runner = trackRunner(createMediaRecoveryRunner({ repository: tracedRepository(requireRecovery().recovery, visits), ...ports }), "runner:unknown-quota.run");
    expect(await runner.run({ limit: 3 })).toEqual({ visited: 3, ready: 0, cleaned: 0, deferred: 3, failed: 0 });
    expect(visits).toEqual([unknownId, missingVersionId, committedId]);
    expect(ports.quota.lookup).toHaveBeenCalledTimes(3);
    expect(ports.quota.release).not.toHaveBeenCalled();
    expect(ports.quota.commit).not.toHaveBeenCalled();
    expect(ports.storage.remove).not.toHaveBeenCalled();
    expect(ports.storage.recoverMultipart).not.toHaveBeenCalled();
    expect(ports.probe.inspect).not.toHaveBeenCalled();
    const after = await rowSnapshot(fixture.workspaceId, ids);
    const beforeById = new Map(before.map((row) => [(row as Record<string, unknown>).id, row as Record<string, unknown>]));
    for (const row of after as Array<Record<string, unknown>>) expect(withoutClaimChanges(row)).toEqual(withoutClaimChanges(beforeById.get(row.id as string)!));
    expect(await requireClient().unsafe("SELECT count(*)::int AS count FROM identity_audit_events")).toEqual(beforeAudit);
    expect(withoutClaimChangesInFamilies(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]), ids))
      .toEqual(withoutClaimChangesInFamilies(beforeFamilies, ids));
  }, nativeCaseTimeout());

  nativeCase("keeps incomplete multipart observations deferred after runner reconstruction", async () => {
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture, { uploadState: "multipart_completing", status: "validating", multipartState: "complete_pending", expiresInMs: -100_000 })).id as string;
    const before = await rowSnapshot(fixture.workspaceId, [id]);
    const beforeFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    const ports = adapters({ storageComplete: false });
    let lateCompletion: ((value: { state: "complete"; bytes: Uint8Array; objectVersion: string }) => void) | undefined;
    const lateExternalCompletion = new Promise<{ state: "complete"; bytes: Uint8Array; objectVersion: string }>((resolve) => { lateCompletion = resolve; });
    releaseGates.add(() => lateCompletion?.({ state: "complete", bytes: new Uint8Array([1]), objectVersion: "late-finally" }));
    ports.storage.recoverMultipart = vi.fn(async () => Promise.race([lateExternalCompletion, Promise.resolve({ state: "incomplete" as const })]));
    const firstVisits: string[] = [];
    const first = trackRunner(createMediaRecoveryRunner({ repository: tracedRepository(requireRecovery().recovery, firstVisits), ...ports }), "runner:multipart-first.run");
    const result = await first.run({ limit: 1 });
    expect(result).toEqual({ visited: 1, ready: 0, cleaned: 0, deferred: 1, failed: 0 });
    expect(firstVisits).toEqual([id]);
    const secondVisits: string[] = [];
    const restarted = trackRunner(createMediaRecoveryRunner({ repository: tracedRepository(makeBindings().recovery, secondVisits), ...adapters({ storageComplete: false }) }), "runner:multipart-restarted.run");
    const second = await restarted.run({ limit: 1 });
    expect(second).toEqual({ visited: 0, ready: 0, cleaned: 0, deferred: 0, failed: 0 });
    expect(secondVisits).toEqual([]);
    const after = await rowSnapshot(fixture.workspaceId, [id]);
    expect(after).not.toEqual(before);
    expect(after[0]).toMatchObject({ upload_state: "multipart_completing", status: "validating", multipart_state: "complete_pending", quota_state: "reserved" });
    expect(withoutClaimChangesInFamilies(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]), [id]))
      .toEqual(withoutClaimChangesInFamilies(beforeFamilies, [id]));
    expect(ports.storage.recoverMultipart).toHaveBeenCalledTimes(1);
    const afterRestart = await rowSnapshot(fixture.workspaceId, [id]);
    lateCompletion?.({ state: "complete", bytes: new Uint8Array([1]), objectVersion: "late" });
    await Promise.resolve();
    expect(await rowSnapshot(fixture.workspaceId, [id])).toEqual(afterRestart);
  }, nativeCaseTimeout());

  nativeCase("rolls back a real effect callback sentinel and denies stale claim tuples", async () => {
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture, { status: "rejected", uploadState: "cleanup_pending", quotaState: "release_pending" })).id as string;
    const referenceId = (await seedMedia(fixture)).id as string;
    await requireClient().unsafe("UPDATE creative_media SET context='ai_reference' WHERE workspace_id=$1 AND id=$2", [fixture.workspaceId, referenceId]);
    const foreignReferenceId = (await seedMedia(fixture, { workspaceId: fixture.otherWorkspaceId, actorId: fixture.otherActorId, updatedAt: new Date(Date.now() + 86_400_000) })).id as string;
    const foreignMediaId = (await seedMedia(fixture, { workspaceId: fixture.otherWorkspaceId, actorId: fixture.otherActorId,
      status: "rejected", uploadState: "cleanup_pending", quotaState: "release_pending", updatedAt: new Date(Date.now() + 86_400_000) })).id as string;
    await requireClient().unsafe("UPDATE creative_media SET context='ai_reference' WHERE workspace_id=$1 AND id=$2", [fixture.otherWorkspaceId, foreignReferenceId]);
    const bindings = await claimSpecific(fixture, id);
    const { row } = bindings;
    const setId = randomUUID();
    await requireClient().unsafe("INSERT INTO creative_sets (id,workspace_id,created_by,name,media_type) VALUES ($1,$2,$3,'Fixture set','image')", [setId, fixture.workspaceId, fixture.actorId]);
    await requireClient().unsafe("INSERT INTO creative_set_members (workspace_id,set_id,media_id,media_version,position) VALUES ($1,$2,$3,1,0)", [fixture.workspaceId, setId, id]);
    await requireClient().unsafe("INSERT INTO creative_personas (workspace_id,created_by,name,attributes,base_media_id,base_media_version) VALUES ($1,$2,'Fixture persona','{}'::jsonb,$3,1)", [fixture.workspaceId, fixture.actorId, referenceId]);
    await requireClient().unsafe(`INSERT INTO creative_media_effects
      (workspace_id,media_id,actor_id,effect_kind,reservation_key,object_key,object_version,command_binding_sha256,outcome,recovery_lease_token,recovery_lease_until,recovery_fence)
      VALUES ($1,$2,$3,'delete',$4,$5,'fixture-version',$6,'unknown',$7,$8,$9)`, [fixture.workspaceId, id, fixture.actorId, row.reservationKey, row.objectKey, "b".repeat(64), row.recoveryLeaseToken, fixtureSqlParameter(row.recoveryLeaseUntil!), row.recoveryFence]);
    const foreignSetId = randomUUID();
    await requireClient().unsafe("INSERT INTO creative_sets (id,workspace_id,created_by,name,media_type) VALUES ($1,$2,$3,'Foreign C2 fixture set','image')", [foreignSetId, fixture.otherWorkspaceId, fixture.otherActorId]);
    await requireClient().unsafe("INSERT INTO creative_set_members (workspace_id,set_id,media_id,media_version,position) VALUES ($1,$2,$3,1,0)", [fixture.otherWorkspaceId, foreignSetId, foreignMediaId]);
    await requireClient().unsafe(`INSERT INTO creative_media_effects
      (workspace_id,media_id,actor_id,effect_kind,reservation_key,object_key,object_version,command_binding_sha256,outcome)
      SELECT $1,$2,$3,'delete',reservation_id,object_key,'foreign-fixture-version',$4,'unknown' FROM creative_media WHERE id=$2`,
      [fixture.otherWorkspaceId, foreignMediaId, fixture.otherActorId, "c".repeat(64)]);
    await requireClient().unsafe("INSERT INTO creative_personas (workspace_id,created_by,name,attributes,base_media_id,base_media_version) VALUES ($1,$2,'Foreign C2 fixture persona','{}'::jsonb,$3,1)",
      [fixture.otherWorkspaceId, fixture.otherActorId, foreignReferenceId]);
    await requireClient().unsafe("INSERT INTO identity_audit_events (workspace_id,actor_user_id,actor_kind,action,target_type,target_id) VALUES ($1,$2,'user','fixture.seed','media',$3)", [fixture.workspaceId, fixture.actorId, id]);
    const before = await tenantFamilySnapshot(fixture.workspaceId, [referenceId], [fixture.otherWorkspaceId]);
    const badRows: RecoverableMediaUpload[] = [
      { ...row, workspaceId: fixture.otherWorkspaceId }, { ...row, actorId: fixture.ownerId },
      { ...row, objectKey: `${row.objectKey}/wrong` }, { ...row, reservationKey: "creative:upload:wrong-binding" },
      { ...row, reservationId: "different-reservation" }, { ...row, multipartUploadId: "different-multipart" },
      { ...row, recoveryLeaseToken: randomUUID() }, { ...row, recoveryFence: row.recoveryFence! + 1 },
    ];
    for (const stale of badRows) await expect(bindings.recovery.authorize(stale, "lookup_quota")).rejects.toThrow();
    expect(await tenantFamilySnapshot(fixture.workspaceId, [referenceId], [fixture.otherWorkspaceId])).toEqual(before);
    const sentinel = new Error("native caller sentinel");
    await expect(bindings.recovery.withEffect(row, "mark_quota_state", async (repository: MediaUploadRepository) => {
      await repository.markQuotaState({ workspaceId: fixture.workspaceId, uploadId: id, state: "released" });
      throw sentinel;
    })).rejects.toBe(sentinel);
    expect(await tenantFamilySnapshot(fixture.workspaceId, [referenceId], [fixture.otherWorkspaceId])).toEqual(before);
    await bindings.recovery.withEffect(row, "mark_quota_state", (repository) => repository.markQuotaState({ workspaceId: fixture.workspaceId, uploadId: id, state: "released" }));
    const afterPositive = await rowSnapshot(fixture.workspaceId, [id]);
    expect((afterPositive[0] as Record<string, unknown>).quota_state).toBe("released");
    const familiesAfterPositive = await tenantFamilySnapshot(fixture.workspaceId, [referenceId], [fixture.otherWorkspaceId]);
    expect(familiesAfterPositive.slice(1)).toEqual(before.slice(1));
    expect((familiesAfterPositive[0] as unknown as Array<{ row: Record<string, unknown> }>).find(({ row: media }) => media.id === id)?.row.quota_state).toBe("released");
  }, nativeCaseTimeout());

  nativeCase("rejects effects after lease expiry and replacement without invoking the caller", async () => {
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture, { status: "rejected", uploadState: "cleanup_pending", quotaState: "release_pending" })).id as string;
    const bindings = await claimSpecific(fixture, id, 1500);
    const callback = vi.fn(async (_repository: MediaUploadRepository) => "must not run");
    while (performance.now() < caseDeadlineMonotonic) {
      assertWorkActive("wait for exact database-clock lease expiry before effect attempt");
      const [clock] = await requireClient().unsafe("SELECT clock_timestamp() AS now");
      if (new Date(clock.now) >= bindings.row.recoveryLeaseUntil!) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const [expiredClock] = await requireClient().unsafe("SELECT clock_timestamp() AS now");
    expect(new Date(expiredClock.now).getTime()).toBeGreaterThanOrEqual(bindings.row.recoveryLeaseUntil!.getTime());
    const beforeExpired = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    await expect(bindings.recovery.withEffect(bindings.row, "mark_quota_state", callback)).rejects.toThrow(/lease is stale/i);
    expect(callback).not.toHaveBeenCalled();
    expect(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])).toEqual(beforeExpired);

    const replacementToken = randomUUID();
    const replacementUntil = new Date(Date.now() + 60_000);
    const replacementFence = await bindings.access.claim({ workspaceId: fixture.workspaceId, uploadId: id, actorId: fixture.actorId, leaseToken: replacementToken, leaseUntil: replacementUntil });
    expect(replacementFence).toBe(bindings.row.recoveryFence! + 1);
    const afterReplacement = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    await expect(bindings.recovery.withEffect(bindings.row, "mark_quota_state", callback)).rejects.toThrow(/lease is stale/i);
    expect(callback).not.toHaveBeenCalled();
    expect(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])).toEqual(afterReplacement);
  }, nativeCaseTimeout());

  nativeCase("rolls back finish_cleanup and its real audit insert when a fixture trigger rejects the audit", async () => {
    if (!authority?.cleanup.allowFixtureControlRemoval) throw new Error("Root authority did not permit fixture-control cleanup.");
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture, { status: "rejected", uploadState: "cleanup_pending", quotaState: "release_pending" })).id as string;
    const bindings = await claimSpecific(fixture, id);
    const before = await rowSnapshot(fixture.workspaceId, [id]);
    const beforeFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    const [beforeAudit] = await requireClient().unsafe("SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=$1", [fixture.workspaceId]);
    fixtureControlsCreated = true;
    const safeWorkspace = fixture.workspaceId.replaceAll("-", "");
    await requireClient().unsafe(`CREATE FUNCTION public.creative_c2_reject_finish_cleanup_fn() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.workspace_id='${safeWorkspace}'::uuid AND NEW.target_id='${id}'
          AND NEW.actor_user_id='${fixture.actorId.replaceAll("-", "")}'::uuid AND NEW.action='media.upload.reject'
          AND NEW.target_type='media' THEN RAISE EXCEPTION 'fixture audit failure'; END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER creative_c2_reject_finish_cleanup BEFORE INSERT ON identity_audit_events
      FOR EACH ROW EXECUTE FUNCTION public.creative_c2_reject_finish_cleanup_fn()`, [], { prepare: false });
    let failureVerified = false;
    try {
      let thrown: unknown;
      try {
        await bindings.recovery.withEffect(bindings.row, "finish_cleanup", (repository) => repository.finishCleanup({ workspaceId: fixture.workspaceId, uploadId: id, state: "released" }));
      } catch (error) { thrown = error; }
      expect(thrown).toBeDefined();
      const causes = errorCauseChain(thrown);
      expect(causes.some((cause) => cause.code === "P0001" && String(cause.message).includes("fixture audit failure"))).toBe(true);
      expect(await rowSnapshot(fixture.workspaceId, [id])).toEqual(before);
      expect(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])).toEqual(beforeFamilies);
      const [afterAudit] = await requireClient().unsafe("SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=$1", [fixture.workspaceId]);
      expect(afterAudit).toEqual(beforeAudit);
      failureVerified = true;
    } finally {
      if (failureVerified && !holdReason && authority?.cleanup.allowFixtureControlRemoval) {
        await requireClient().unsafe("DROP TRIGGER IF EXISTS creative_c2_reject_finish_cleanup ON identity_audit_events; DROP FUNCTION IF EXISTS public.creative_c2_reject_finish_cleanup_fn()", [], { prepare: false });
        fixtureControlsCreated = false;
      }
    }
  }, nativeCaseTimeout());

  nativeCase("removes an actual Clerk-backed actor membership under the Identity writer lock", async () => {
    const fixture = await seedWorkspace();
    const clerkUserId = `user_creative_c2_owner_${randomUUID()}`;
    clerk.userId = clerkUserId;
    clerk.sessionId = `sess_creative_c2_${randomUUID()}`;
    await requireClient().unsafe("UPDATE users SET clerk_user_id=$2 WHERE id=$1", [fixture.ownerId, clerkUserId]);
    const actor = await requireActor();
    expect(actor.userId).toBe(fixture.ownerId);
    const readyForRecovery = (await seedMedia(fixture, { status: "validating", uploadState: "multipart_completing", quotaState: "commit_pending", multipartState: "complete_pending" })).id as string;
    const bindings = makeBindings();
    const discovered = (await bindings.uploads.listRecoverable({ limit: 200 })).find((row) => row.id === readyForRecovery);
    expect(discovered).toBeDefined();
    const observer = await openOwnedClient("observer", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const blocker = await openOwnedClient("blocker", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const claimant = await openOwnedClient("identity-claimant", { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const claimantBindings = makeBindings(drizzle(claimant, { schema: dbSchema }) as unknown as AppDb, claimant);
    const claimantAppName = ownedClients.find((entry) => entry.client === claimant)?.applicationName;
    if (!claimantAppName) throw new Error("Recovery claimant has no independent registered postgres identity.");
    let removal: Promise<{ removed: boolean }> | undefined;
    let claim: Promise<number | null> | undefined;
    try {
      await blocker.begin(async (tx) => {
        const [activity] = await tx.unsafe("SELECT pid,backend_start::text AS backend_start,datid,datname,usename,application_name FROM pg_stat_activity WHERE pid=pg_backend_pid()");
        const blockerPid = Number(activity.pid);
        expect(activity.datname).toBe(DATABASE_NAME);
        expect(activity.usename).toBe("slowlane_test");
        const blockerRegistration = ownedClients.find((entry) => entry.client === blocker);
        expect(activity.application_name).toBe(blockerRegistration?.applicationName);
        expect(blockerRegistration?.backends).toContainEqual({ pid: blockerPid, backendStart: activity.backend_start, datid: Number(activity.datid),
          database: activity.datname, role: activity.usename, applicationName: activity.application_name });
        await tx.unsafe("SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE", [fixture.workspaceId]);
        const writerAppName = ownedClients.find((entry) => entry.client === client)?.applicationName;
        if (!writerAppName) throw new Error("Native Identity/recovery AppDb has no registered application identity.");
        removal = trackPromise(removeMemberWithDb(appDb as unknown as AppDb, actor, fixture.workspaceId, fixture.actorId),
          "identity.removeMemberWithDb", writerAppName);
        const deadline = Math.min(performance.now() + 8_000, caseDeadlineMonotonic);
        let waiters: Array<{ pid: number; backend_start: string; datid: number; datname: string; usename: string; application_name: string; query: string }> = [];
        while (performance.now() < deadline) {
          assertWorkActive("observe actual Identity writer lock owner");
          waiters = await observer.unsafe<{ pid: number; backend_start: string; datid: number; datname: string; usename: string; application_name: string; query: string }[]>(`SELECT pid,backend_start::text AS backend_start,datid,datname,usename,application_name,query
            FROM pg_stat_activity WHERE datname=$2 AND usename=$3 AND application_name=$4 AND pid<>$1
              AND wait_event_type='Lock' AND query ILIKE '%identity_workspaces%FOR UPDATE%'`, [blockerPid, DATABASE_NAME, "slowlane_test", writerAppName]);
          if (waiters.length === 1) break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(waiters).toHaveLength(1);
        const identityWriterPid = Number(waiters[0].pid);
        expect(waiters[0]).toMatchObject({ datname: DATABASE_NAME, usename: "slowlane_test", application_name: writerAppName });
        const identityEdge = await waitUntilBlocked(observer, identityWriterPid, blockerPid);
        expect(identityEdge.blockers).toContain(blockerPid);
        expect([...activeOperations.values()].some((operation) => operation.appName === writerAppName && operation.sql?.trim() === waiters[0].query.trim())).toBe(true);
        claim = claimantBindings.access.claim({ workspaceId: fixture.workspaceId, uploadId: readyForRecovery, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) });
        let bothWaiters: typeof waiters = [];
        while (performance.now() < deadline) {
          assertWorkActive("observe recovery claim queued behind Identity writer");
          bothWaiters = await observer.unsafe<typeof waiters>(`SELECT pid,backend_start::text AS backend_start,datid,datname,usename,application_name,query
            FROM pg_stat_activity WHERE datname=$2 AND usename=$3 AND application_name=ANY($4::text[]) AND pid<>$1
              AND wait_event_type='Lock' AND query ILIKE '%identity_workspaces%FOR UPDATE%' ORDER BY query_start`,
            [blockerPid, DATABASE_NAME, "slowlane_test", [writerAppName, claimantAppName]]);
          if (bothWaiters.length >= 2) break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(bothWaiters).toHaveLength(2);
        expect(new Set(bothWaiters.map((waiter) => waiter.pid)).size).toBe(2);
        expect(bothWaiters.map((waiter) => waiter.application_name).sort()).toEqual([writerAppName, claimantAppName].sort());
        for (const waiter of bothWaiters) {
          const registration = ownedClients.find((entry) => entry.applicationName === waiter.application_name)?.backends.find((entry) => entry.pid === waiter.pid);
          expect(registration).toMatchObject({ pid: waiter.pid, backendStart: waiter.backend_start, database: waiter.datname,
            role: waiter.usename, applicationName: waiter.application_name });
        }
        const claimWaiter = bothWaiters.find((waiter) => Number(waiter.pid) !== identityWriterPid);
        expect(claimWaiter).toBeDefined();
        if (!claimWaiter) throw new Error("Recovery claim has no distinct registered lock waiter.");
        const claimEdge = await waitUntilBlocked(observer, Number(claimWaiter.pid), blockerPid);
        expect(claimEdge.blockers).toContain(identityWriterPid);
        const [queue] = await observer.unsafe("SELECT pg_blocking_pids($1) AS blockers", [Number(claimWaiter.pid)]);
        expect(queue.blockers).toContain(identityWriterPid);
      });
      expect(await removal).toEqual({ removed: true });
      const fence = await claim;
      expect(fence).not.toBeNull();
      const claimToken = (await requireClient().unsafe("SELECT recovery_lease_token FROM creative_media WHERE id=$1", [readyForRecovery]))[0].recovery_lease_token as string;
      const claimed = { ...discovered!, recoveryLeaseToken: claimToken, recoveryLeaseUntil: new Date(Date.now() + 60_000), recoveryFence: fence! };
      const afterIdentityWriter = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
      expect(await bindings.recovery.authorize(claimed, "lookup_quota")).toBe(false);
      expect(await bindings.recovery.authorize(claimed, "cleanup_storage")).toBe(false);
      await expect(bindings.recovery.authorize(claimed, "reconcile_complete")).rejects.toThrow();
      await expect(bindings.recovery.authorize(claimed, "record_verified")).rejects.toThrow();
      await expect(bindings.recovery.authorize(claimed, "mark_ready")).rejects.toThrow();
      await expect(bindings.recovery.authorize(claimed, "commit_quota")).rejects.toThrow();
      expect(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])).toEqual(afterIdentityWriter);
    } finally {
      retainOwned(blocker, observer, claimant);
    }
  }, nativeCaseTimeout());
});

