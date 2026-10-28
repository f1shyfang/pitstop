import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
} from "node:fs";
import { isIP, Socket } from "node:net";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
  chmod,
} from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import type { Actor } from "@/lib/auth/actor";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { userId } from "@/modules/identity/domain/ids";
import {
  removeMemberWithDb,
  transferOwnershipWithDb,
} from "@/modules/identity/application/workspaces";
import { runRelayBatch } from "../application/relay-worker";
import { ensurePlanningAuditActionsRegistered } from "./audit-actions";
import { PostgresRelayJobStore } from "./postgres-relay-store";
import { createPlanningRelayRuntime } from "./relay-runtime";

// This suite exercises the real Drizzle/AppTx/runtime/store path against a
// canonical embedded schema. It is synthetic adapter evidence, not native PG,
// provider, Billing, or production-worker-duration evidence.
const dbHarness = vi.hoisted(() => ({ database: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: () => dbHarness.database }));

const envKeys = [
  "INTERNAL_JOB_TOKEN",
  "INTERNAL_JOB_SCOPES",
  "PLANNING_RELAY_GATEWAY_URL",
  "PLANNING_RELAY_GATEWAY_TOKEN",
  "PLANNING_RELAY_GATEWAY_MODEL",
  "PLANNING_RELAY_MODEL",
] as const;
const originalEnv = new Map(
  envKeys.map((key) => [key, Object.getOwnPropertyDescriptor(process.env, key)]),
);

afterEach(() => {
  for (const key of envKeys) {
    const descriptor = originalEnv.get(key);
    if (descriptor) Object.defineProperty(process.env, key, descriptor);
    else delete process.env[key];
  }
  dbHarness.database = null;
  vi.restoreAllMocks();
});

async function createEmbeddedAppDb() {
  ensurePlanningAuditActionsRegistered();
  const embedded = new PGlite();
  for (const migration of [
    "0000_create_users.sql",
    "0001_sudden_salo.sql",
    "0002_identity_foundation.sql",
    "0005_planning.sql",
  ]) {
    await embedded.exec(
      await readFile(`${process.cwd()}/drizzle/${migration}`, "utf8"),
    );
  }
  const applicationDb = drizzle(embedded, { schema }) as unknown as AppDb;
  dbHarness.database = applicationDb;
  return embedded;
}

function configurePlanningRunner() {
  process.env.INTERNAL_JOB_TOKEN = "synthetic-planning-job-token-value-32";
  process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
  for (const key of [
    "PLANNING_RELAY_GATEWAY_URL",
    "PLANNING_RELAY_GATEWAY_TOKEN",
    "PLANNING_RELAY_GATEWAY_MODEL",
    "PLANNING_RELAY_MODEL",
  ])
    delete process.env[key];
  return serviceCapabilityForCli("planning.jobs.run");
}

type Fixture = {
  workspaceId: string;
  ownerId: string;
  initiatorId: string;
  requestId: string;
  attemptId: string;
  leaseToken: string;
};

const nativePrefix = "PLANNING_REVOKED_EXPIRY_NATIVE_";
const offlineBenchmarkFlag =
  "PLANNING_REVOKED_EXPIRY_OFFLINE_TOOLCHAIN_BENCHMARK";
const offlineBenchmarkOptIn = "run-root-approved-offline-only";
const nativeDatabaseUrl = process.env[`${nativePrefix}DATABASE_URL`];
const nativeAuthorityKeys = [
  "DATABASE_URL",
  "REVIEWED_HEAD",
  "REVIEWED_TREE",
  "REVIEWED_PIN_MANIFEST",
  "REVIEWED_LOCK_SHA256",
  "NODE_VERSION",
  "NODE_PATH",
  "NODE_SHA256",
  "PNPM_VERSION",
  "PNPM_PATH",
  "PNPM_SHA256",
  "TOOLCHAIN_NODE_MODULES_PATH",
  "DATABASE_OID",
  "DATABASE_OWNER",
  "INSTALLED_NODE_MODULES_SHA256",
  "SERVER_ADDRESS",
  "SERVER_PORT",
  "SERVER_VERSION_NUM",
  "POSTMASTER_START",
  "ROOT_WORK_DEADLINE_MS",
  "ROOT_CLEANUP_DEADLINE_MS",
] as const;
function hasNativeAuthorization(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  return nativeAuthorityKeys.some(
    (key) => env[`${nativePrefix}${key}`] !== undefined,
  );
}

function shouldRunOfflineToolchainBenchmarks(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const value = env[offlineBenchmarkFlag];
  if (value === undefined) return false;
  if (value !== offlineBenchmarkOptIn)
    throw new Error("Invalid offline-only toolchain benchmark authority.");
  return true;
}

const offlineToolchainBenchmarksEnabled =
  shouldRunOfflineToolchainBenchmarks(process.env);

function assertNativeAuthorityComplete(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (!hasNativeAuthorization(env)) return false;
  for (const key of nativeAuthorityKeys)
    if (!env[`${nativePrefix}${key}`])
      throw new Error(`Incomplete native authority: ${nativePrefix}${key}`);
  return true;
}
const nativeAuthorizationPresent = hasNativeAuthorization(process.env);
const nativeSourcePaths = [
  "apps/web/src/modules/planning/infrastructure/relay-runtime.ts",
  "apps/web/src/modules/planning/infrastructure/postgres-relay-store.ts",
  "apps/web/src/modules/planning/infrastructure/relay-revoked-expiry.ts",
  "apps/web/src/modules/planning/infrastructure/relay-runtime.test.ts",
  "apps/web/src/modules/planning/infrastructure/postgres-relay-store.test.ts",
  "apps/web/src/modules/planning/infrastructure/relay-revoked-expiry.postgres.integration.test.ts",
  "apps/web/src/modules/planning/infrastructure/identity-runtime.ts",
  "apps/web/src/modules/planning/infrastructure/planning-sql-connection.ts",
  "apps/web/src/modules/planning/infrastructure/audit-actions.ts",
  "apps/web/src/modules/planning/infrastructure/relay-gateway.ts",
  "apps/web/src/modules/planning/application/relay-worker.ts",
  "apps/web/src/lib/api/contracts.ts",
  "apps/web/src/lib/api/errors.ts",
  "apps/web/src/lib/audit.ts",
  "apps/web/src/lib/jobs/service.ts",
  "apps/web/src/lib/auth/workspace.ts",
  "apps/web/src/lib/db/index.ts",
  "apps/web/src/lib/db/schema.ts",
  "apps/web/src/modules/identity/application/workspaces.ts",
  "apps/web/src/modules/identity/domain/ids.ts",
  "package.json",
  "pnpm-workspace.yaml",
  "apps/web/package.json",
  "apps/web/vitest.config.ts",
  "pnpm-lock.yaml",
];
const nativeMigrationPaths = Array.from(
  { length: 13 },
  (_, index) =>
    `apps/web/drizzle/${String(index).padStart(4, "0")}_${
      [
        "create_users",
        "sudden_salo",
        "identity_foundation",
        "brand",
        "intelligence",
        "planning",
        "creative",
        "publishing",
        "advertising",
        "performance",
        "billing",
        "provisioning",
        "billing_resource_allocation_workspace_id_unique",
      ][index]
    }.sql`,
);

type NativeAuthorization = {
  head: string;
  tree: string;
  lockSha256: string;
  files?: Record<string, string>;
};

type NativeDeadlineGuard = {
  workDeadline: number;
  cleanupDeadline: number;
  phase: "work" | "cleanup";
};

function assertNativeDispatchAllowed(guard: NativeDeadlineGuard): void {
  const deadline =
    guard.phase === "work" ? guard.workDeadline : guard.cleanupDeadline;
  if (Date.now() >= deadline)
    throw new Error(`Native SQL dispatch exceeded its ${guard.phase} deadline.`);
}

function guardLazyPostgresValue<T>(value: T, guard: NativeDeadlineGuard): T {
  if ((typeof value !== "object" && typeof value !== "function") || value === null)
    return value;
  const queryLike =
    typeof value === "function" ||
    (typeof (value as { then?: unknown }).then === "function" &&
      ["values", "raw", "execute"].some(
        (key) => typeof (value as Record<string, unknown>)[key] === "function",
      ));
  if (!queryLike) return value;
  return new Proxy(value as object & (T extends (...args: never[]) => unknown ? T : object), {
    apply(target, thisArg, args) {
      assertNativeDispatchAllowed(guard);
      const result = Reflect.apply(target as Function, thisArg, args);
      return guardLazyPostgresValue(result, guard);
    },
    get(target, property, receiver) {
      const member = Reflect.get(target, property, receiver) as unknown;
      if (typeof member !== "function") return member;
      if (property === "end")
        return (...args: unknown[]) => {
          assertNativeDispatchAllowed(guard);
          return Reflect.apply(member, target, args);
        };
      return (...args: unknown[]) => {
        // postgres.js queries are lazy until then/execute/values/raw. Checking
        // every fluent call also prevents a retained builder crossing a budget.
        assertNativeDispatchAllowed(guard);
        const guardedArgs =
          property === "begin" && typeof args[0] === "function"
            ? [
                (tx: unknown) =>
                  Reflect.apply(args[0] as Function, undefined, [
                    guardLazyPostgresValue(tx, guard),
                  ]),
                ...args.slice(1),
              ]
            : args;
        const result = Reflect.apply(member, target, guardedArgs);
        return guardLazyPostgresValue(result, guard);
      };
    },
  }) as T;
}

function boundedMs(deadline: number, requestedMs: number): number {
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw new Error("Native setup exceeded its work deadline.");
  return Math.max(1, Math.min(requestedMs, remaining));
}

function boundedConnectTimeoutSeconds(deadline: number): number {
  const remaining = deadline - Date.now();
  if (remaining < 1_000)
    throw new Error("Native connection acquisition has less than one second remaining.");
  return Math.min(5, Math.floor(remaining / 1_000));
}

async function awaitBeforeDeadline<T>(
  operation: Promise<T>,
  deadline: number,
  label: string,
): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0)
    throw new Error(`Native ${label} started after its absolute deadline.`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Native ${label} exceeded its absolute deadline.`)),
          remaining,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function registerOwnedAcknowledgement<T>(
  acknowledgements: Set<Promise<unknown>>,
  operation: Promise<T>,
): Promise<T> {
  let tracked: Promise<T>;
  tracked = operation.then(
    (value) => {
      acknowledgements.delete(tracked);
      return value;
    },
    (error: unknown) => {
      acknowledgements.delete(tracked);
      throw error;
    },
  );
  acknowledgements.add(tracked);
  void tracked.catch(() => undefined);
  return tracked;
}

function assertNativeDatabaseUrl(value: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Native test URL is outside its exact local target.");
  }
  let username = "";
  let database = "";
  try {
    username = decodeURIComponent(parsed.username);
    database = decodeURIComponent(parsed.pathname.slice(1));
  } catch {
    throw new Error("Native test URL is outside its exact local target.");
  }
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.port !== "55432" ||
    username !== "slowlane_test" ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0 ||
    database !== "slowlane_test_planning_revoked_expiry_20261027"
  ) {
    throw new Error("Native test URL is outside its exact local target.");
  }
}

function nativeConfigValue(
  suffix: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const name = `${nativePrefix}${suffix}`;
  const value = env[name];
  if (!value) throw new Error(`Missing required native test guard: ${name}`);
  return value;
}

type NativeTargetAttestation = {
  databaseOid: string;
  databaseOwner: string;
  serverAddress: string;
  serverPort: number;
  serverVersionNum: string;
  postmasterStart: string;
  sessionUser: "slowlane_test";
  currentUser: "slowlane_test";
  currentSchema: "public";
};

type ObservedNativeTarget = {
  database_name: string;
  database_oid: string;
  database_owner: string;
  server_address: string;
  server_port: number;
  server_version_num: string;
  postmaster_start: string;
  session_user: string;
  current_user: string;
  current_schema: string;
};

function loadNativeTargetAttestation(
  env: Readonly<Record<string, string | undefined>> = process.env,
): NativeTargetAttestation {
  const databaseOid = nativeConfigValue("DATABASE_OID", env);
  const databaseOwner = nativeConfigValue("DATABASE_OWNER", env);
  const serverAddress = nativeConfigValue("SERVER_ADDRESS", env);
  const serverPort = nativeConfigValue("SERVER_PORT", env);
  const serverVersionNum = nativeConfigValue("SERVER_VERSION_NUM", env);
  const postmasterStart = nativeConfigValue("POSTMASTER_START", env);
  const [address, prefix, extra] = serverAddress.split("/");
  const ipVersion = isIP(address ?? "");
  const prefixValue = prefix === undefined ? undefined : Number(prefix);
  if (
    !/^\d+$/u.test(databaseOid) ||
    Number(databaseOid) <= 0 ||
    databaseOwner !== "slowlane_test" ||
    !ipVersion ||
    extra !== undefined ||
    (prefixValue !== undefined &&
      (!Number.isInteger(prefixValue) ||
        prefixValue < 0 ||
        prefixValue > (ipVersion === 4 ? 32 : 128))) ||
    !/^\d{1,5}$/u.test(serverPort) ||
    Number(serverPort) < 1 ||
    Number(serverPort) > 65_535 ||
    !/^\d{5,6}$/u.test(serverVersionNum) ||
    !Number.isFinite(Date.parse(postmasterStart))
  ) throw new Error("Native target attestation is incomplete or malformed.");
  return {
    databaseOid,
    databaseOwner,
    serverAddress,
    serverPort: Number(serverPort),
    serverVersionNum,
    postmasterStart,
    sessionUser: "slowlane_test",
    currentUser: "slowlane_test",
    currentSchema: "public",
  };
}

function assertNativeAttestationMatches(
  actual: ObservedNativeTarget,
  expected: NativeTargetAttestation,
): void {
  if (
    actual.database_oid !== expected.databaseOid ||
    actual.database_owner !== expected.databaseOwner ||
    actual.server_address !== expected.serverAddress ||
    actual.server_port !== expected.serverPort ||
    actual.server_version_num !== expected.serverVersionNum ||
    actual.postmaster_start !== expected.postmasterStart ||
    actual.session_user !== expected.sessionUser ||
    actual.current_user !== expected.currentUser ||
    actual.current_schema !== expected.currentSchema
  ) throw new Error("Native database identity did not match the reviewed target.");
}

function hashResolutionTrees(
  roots: string[],
  deadline: number,
): string {
  const hash = createHash("sha256");
  const visitedDirectories = new Set<string>();
  const checkDeadline = () => {
    if (Date.now() >= deadline)
      throw new Error("Installed dependency tree attestation exceeded its deadline.");
  };
  const visitFile = (filePath: string): void => {
    checkDeadline();
    hash.update(`file:${filePath}\0`);
    hash.update(readFileSync(filePath));
    checkDeadline();
  };
  const visitPath = (path: string): void => {
    checkDeadline();
    const resolvedPath = realpathSync(path);
    const stat = lstatSync(resolvedPath);
    checkDeadline();
    hash.update(`referent:${resolvedPath}\0${stat.mode}\0${stat.size}\0`);
    if (stat.isDirectory()) {
      if (visitedDirectories.has(resolvedPath)) return;
      visitedDirectories.add(resolvedPath);
      const entries = readdirSync(resolvedPath, { withFileTypes: true });
      entries.sort((left, right) => left.name.localeCompare(right.name));
      for (const entry of entries) {
        checkDeadline();
        const absolutePath = join(resolvedPath, entry.name);
        const entryStat = lstatSync(absolutePath);
        checkDeadline();
        hash.update(`entry:${absolutePath}\0${entryStat.mode}\0${entryStat.size}\0`);
        if (entryStat.isSymbolicLink()) {
          const linkTarget = readlinkSync(absolutePath);
          hash.update(`symlink:${linkTarget}\0`);
          visitPath(absolutePath);
        } else if (entryStat.isDirectory()) {
          visitPath(absolutePath);
        } else if (entryStat.isFile()) {
          visitFile(absolutePath);
        } else {
          throw new Error("Installed dependency tree contains an unsupported entry.");
        }
      }
      return;
    }
    if (stat.isFile()) {
      visitFile(resolvedPath);
      return;
    }
    throw new Error("Installed dependency tree contains an unsupported referent.");
  };
  for (const rootPath of roots) {
    checkDeadline();
    const rootStat = lstatSync(rootPath);
    checkDeadline();
    hash.update(`root:${rootPath}\0${rootStat.mode}\0${rootStat.size}\0`);
    if (rootStat.isSymbolicLink())
      hash.update(`root-link:${readlinkSync(rootPath)}\0`);
    visitPath(rootPath);
  }
  return hash.digest("hex");
}

function hashInstalledResolutionTrees(
  root: string,
  toolchainNodeModulesPath: string,
  deadline: number,
): string {
  return hashResolutionTrees(
    [
      resolve(root, "node_modules"),
      resolve(root, "apps/web/node_modules"),
      toolchainNodeModulesPath,
    ],
    deadline,
  );
}

async function assertPinnedPnpmExecutable(
  pnpmPath: string,
  toolchainNodeModulesPath: string,
  expectedSha256: string,
  expectedVersion: string,
): Promise<void> {
  if (!isAbsolute(pnpmPath) || !isAbsolute(toolchainNodeModulesPath))
    throw new Error("Native toolchain paths must be absolute.");
  const [realToolchainRoot, realPnpmPath] = await Promise.all([
    realpath(toolchainNodeModulesPath),
    realpath(pnpmPath),
  ]);
  const pnpmRelativePath = relative(realToolchainRoot, realPnpmPath);
  if (
    pnpmRelativePath === "" ||
    pnpmRelativePath.startsWith("..") ||
    isAbsolute(pnpmRelativePath)
  ) throw new Error("Pinned pnpm executable is outside the pinned toolchain tree.");
  const pnpmBytes = await readFile(pnpmPath);
  if (
    createHash("sha256").update(pnpmBytes).digest("hex") !== expectedSha256 ||
    execFileSync(pnpmPath, ["--version"], {
      encoding: "utf8",
      timeout: 5_000,
    }).trim() !== expectedVersion
  ) throw new Error("Native pnpm executable does not match the reviewed pin.");
}

async function verifyNativeSourcePinManifest(): Promise<{
  suiteDeadline: number;
  workDeadline: number;
  cleanupDeadline: number;
  target: NativeTargetAttestation;
}> {
  assertNativeAuthorityComplete(process.env);
  if (!nativeDatabaseUrl)
    throw new Error("Native dedicated target URL is required.");
  if (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED)
    throw new Error("Native tests reject application database variables.");
  for (const key of [
    "CLERK_SECRET_KEY",
    "STRIPE_SECRET_KEY",
    "BILLING_PROVIDER_TOKEN",
    "PLANNING_RELAY_GATEWAY_URL",
    "PLANNING_RELAY_GATEWAY_TOKEN",
  ]) {
    if (process.env[key])
      throw new Error("Native tests reject provider or production credentials.");
  }

  assertNativeDatabaseUrl(nativeDatabaseUrl);
  const target = loadNativeTargetAttestation();
  if (process.env.NODE_OPTIONS || process.env.NODE_PATH)
    throw new Error("Native test rejects unpinned Node module injection options.");

  if (process.version !== nativeConfigValue("NODE_VERSION"))
    throw new Error("Native Node version does not match the reviewed pin.");
  if (process.execPath !== nativeConfigValue("NODE_PATH"))
    throw new Error("Native Node executable path does not match the reviewed pin.");
  const nodeBytes = await readFile(process.execPath);
  if (
    createHash("sha256").update(nodeBytes).digest("hex") !==
    nativeConfigValue("NODE_SHA256")
  ) throw new Error("Native Node executable hash does not match the reviewed pin.");
  const pnpmPath = nativeConfigValue("PNPM_PATH");
  const toolchainNodeModulesPath = nativeConfigValue("TOOLCHAIN_NODE_MODULES_PATH");
  await assertPinnedPnpmExecutable(
    pnpmPath,
    toolchainNodeModulesPath,
    nativeConfigValue("PNPM_SHA256"),
    nativeConfigValue("PNPM_VERSION"),
  );
  const rootWorkDeadline = Number(nativeConfigValue("ROOT_WORK_DEADLINE_MS"));
  const rootCleanupDeadline = Number(nativeConfigValue("ROOT_CLEANUP_DEADLINE_MS"));
  if (
    !Number.isSafeInteger(rootWorkDeadline) ||
    !Number.isSafeInteger(rootCleanupDeadline) ||
    rootWorkDeadline <= Date.now() ||
    rootCleanupDeadline < Math.min(Date.now() + 25_000, rootWorkDeadline) + 20_000
  ) throw new Error("Native root deadline authority is invalid.");
  const suiteDeadline = Math.min(Date.now() + 180_000, rootWorkDeadline);
  const workDeadline = Math.min(Date.now() + 25_000, suiteDeadline);

  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 5_000,
  }).trim();
  const currentHead = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
    timeout: 5_000,
  }).trim();
  const currentTree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], {
    cwd: root,
    encoding: "utf8",
    timeout: 5_000,
  }).trim();
  const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: root,
    encoding: "utf8",
    timeout: 5_000,
  });
  if (status.length > 0)
    throw new Error("Native source tree must be clean before target access.");
  let authorization: NativeAuthorization;
  try {
    authorization = JSON.parse(
      nativeConfigValue("REVIEWED_PIN_MANIFEST"),
    ) as NativeAuthorization;
  } catch {
    throw new Error("Native reviewed source pin manifest is malformed.");
  }
  if (
    authorization.head !== currentHead ||
    authorization.tree !== currentTree ||
    authorization.tree !== nativeConfigValue("REVIEWED_TREE") ||
    authorization.head !== nativeConfigValue("REVIEWED_HEAD") ||
    !/^[0-9a-f]{40}$/u.test(authorization.head)
  )
    throw new Error("Native source HEAD does not match the reviewed pin.");
  const lockBytes = await readFile(`${root}/pnpm-lock.yaml`);
  const lockSha256 = createHash("sha256").update(lockBytes).digest("hex");
  if (
    authorization.lockSha256 !== lockSha256 ||
    lockSha256 !== nativeConfigValue("REVIEWED_LOCK_SHA256") ||
    nativeConfigValue("PNPM_VERSION") !== "12.14.0"
  ) throw new Error("Native dependency/toolchain pin does not match.");
  const installedTreeSha256 = hashInstalledResolutionTrees(
    root,
    toolchainNodeModulesPath,
    workDeadline,
  );
  if (installedTreeSha256 !== nativeConfigValue("INSTALLED_NODE_MODULES_SHA256"))
    throw new Error("Installed dependency resolution tree does not match the reviewed pin.");
  if (authorization.files) {
    const requiredPaths = [...nativeSourcePaths, ...nativeMigrationPaths].sort();
    const pinnedPaths = Object.keys(authorization.files).sort();
    if (JSON.stringify(pinnedPaths) !== JSON.stringify(requiredPaths))
      throw new Error("Native source pin manifest has an unexpected file scope.");
    for (const path of requiredPaths) {
      if (Date.now() >= workDeadline)
        throw new Error("Native source pin check exceeded its work deadline.");
      const source = await readFile(`${root}/${path}`);
      const actualHash = createHash("sha256").update(source).digest("hex");
      if (actualHash !== authorization.files[path])
        throw new Error(`Native source pin mismatch: ${path}`);
    }
  }
  return {
    suiteDeadline,
    workDeadline,
    cleanupDeadline: rootCleanupDeadline,
    target,
  };
}

function hasOnlyOwnDataProperties(
  value: object,
  allowed: readonly string[],
): boolean {
  if (Object.getPrototypeOf(value) !== Object.prototype) return false;
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some((key) => typeof key !== "string" || !allowed.includes(key)))
    return false;
  return ownKeys.every((key) => {
    if (typeof key !== "string") return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && descriptor.enumerable && "value" in descriptor;
  });
}

function canonicalNativeSocketConnectArguments(
  args: readonly unknown[],
): unknown[] | null {
  if (args.length === 1 && args[0] !== null && typeof args[0] === "object") {
    const options = args[0];
    if (!hasOnlyOwnDataProperties(options, ["host", "port"])) return null;
    const host = Object.getOwnPropertyDescriptor(options, "host")?.value;
    const port = Object.getOwnPropertyDescriptor(options, "port")?.value;
    return host === "127.0.0.1" && port === 55432
      ? [{ host: "127.0.0.1", port: 55432 }]
      : null;
  }
  if (args.length < 2 || args.length > 3) return null;
  const [port, host, callback] = args;
  const valid =
    port === 55432 &&
    host === "127.0.0.1" &&
    (args.length === 2 || typeof callback === "function");
  if (!valid) return null;
  return args.length === 3
    ? [55432, "127.0.0.1", callback]
    : [55432, "127.0.0.1"];
}

function installNativeSocketAndFetchGuards(): () => void {
  const socketDescriptor = Object.getOwnPropertyDescriptor(
    Socket.prototype,
    "connect",
  );
  if (!socketDescriptor || typeof socketDescriptor.value !== "function")
    throw new Error("Native socket guard could not inspect connect.");
  const originalConnect = socketDescriptor.value as (...args: unknown[]) => Socket;
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  const guardedConnect = function (this: Socket, ...args: unknown[]) {
    const canonicalArgs = canonicalNativeSocketConnectArguments(args);
    if (!canonicalArgs)
      throw new Error("Native socket guard rejected a non-target connection.");
    return Reflect.apply(originalConnect, this, canonicalArgs) as Socket;
  };
  const restore = () => {
    Object.defineProperty(Socket.prototype, "connect", socketDescriptor);
    if (originalFetch) Object.defineProperty(globalThis, "fetch", originalFetch);
    else Reflect.deleteProperty(globalThis, "fetch");
  };
  try {
    Object.defineProperty(Socket.prototype, "connect", {
      ...socketDescriptor,
      value: guardedConnect,
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      writable: true,
      value: async () => {
        throw new Error("Native test network access is disabled.");
      },
    });
  } catch (error) {
    restore();
    throw error;
  }
  return restore;
}

describe("Planning native target guard controls", () => {
  it("accepts only the explicit offline benchmark opt-in", () => {
    expect(shouldRunOfflineToolchainBenchmarks({})).toBe(false);
    expect(() =>
      shouldRunOfflineToolchainBenchmarks({
        [offlineBenchmarkFlag]: "true",
      }),
    ).toThrow("Invalid offline-only toolchain benchmark authority.");
    expect(
      shouldRunOfflineToolchainBenchmarks({
        [offlineBenchmarkFlag]: offlineBenchmarkOptIn,
      }),
    ).toBe(true);
  });

  it("ignores generic test URLs and treats any dedicated authority as opt-in", () => {
    expect(hasNativeAuthorization({
      TEST_DATABASE_URL:
        "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_planning_revoked_expiry_20261027",
    })).toBe(false);
    expect(hasNativeAuthorization({
      [`${nativePrefix}DATABASE_URL`]:
        "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_planning_revoked_expiry_20261027",
    })).toBe(true);
    expect(() =>
      assertNativeAuthorityComplete({
        [`${nativePrefix}DATABASE_URL`]:
          "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_planning_revoked_expiry_20261027",
      }),
    ).toThrow(`Incomplete native authority: ${nativePrefix}REVIEWED_HEAD`);
  });

  it("loads complete prefixed target authority and compares the real attestation fields before connection", () => {
    const config = {
      [`${nativePrefix}DATABASE_OID`]: "372106",
      [`${nativePrefix}DATABASE_OWNER`]: "slowlane_test",
      [`${nativePrefix}SERVER_ADDRESS`]: "172.17.0.2/32",
      [`${nativePrefix}SERVER_PORT`]: "5432",
      [`${nativePrefix}SERVER_VERSION_NUM`]: "180000",
      [`${nativePrefix}POSTMASTER_START`]: "2026-10-28 07:59:00+00",
    };
    const expected = loadNativeTargetAttestation(config);
    const actual: ObservedNativeTarget = {
      database_name: "slowlane_test_planning_revoked_expiry_20261027",
      database_oid: "372106",
      database_owner: "slowlane_test",
      server_address: "172.17.0.2/32",
      server_port: 5432,
      server_version_num: "180000",
      postmaster_start: "2026-10-28 07:59:00+00",
      session_user: "slowlane_test",
      current_user: "slowlane_test",
      current_schema: "public",
    };
    expect(expected.serverAddress).toBe("172.17.0.2/32");
    expect(expected.serverPort).toBe(5432);
    expect(() => assertNativeAttestationMatches(actual, expected)).not.toThrow();
    expect(() =>
      loadNativeTargetAttestation({
        ...config,
        [`${nativePrefix}SERVER_ADDRESS`]: undefined,
      }),
    ).toThrow(`Missing required native test guard: ${nativePrefix}SERVER_ADDRESS`);
    expect(() =>
      assertNativeAttestationMatches(
        { ...actual, server_address: "172.17.0.2" },
        expected,
      ),
    ).toThrow("Native database identity did not match the reviewed target.");
    expect(() =>
      loadNativeTargetAttestation({
        ...config,
        [`${nativePrefix}SERVER_ADDRESS`]: "172.17.0.2/33",
      }),
    ).toThrow("Native target attestation is incomplete or malformed.");
    expect(() =>
      assertNativeAttestationMatches(
        { ...actual, database_oid: "372107" },
        expected,
      ),
    ).toThrow("Native database identity did not match the reviewed target.");
  });

  it("bounds cleanup waiting without dropping the original acknowledgement", async () => {
    const acknowledgements = new Set<Promise<unknown>>();
    const original = registerOwnedAcknowledgement(
      acknowledgements,
      new Promise<string>((resolvePromise) => {
        setTimeout(() => resolvePromise("closed"), 25);
      }),
    );
    await expect(
      awaitBeforeDeadline(original, Date.now() + 2, "cleanup control"),
    ).rejects.toThrow("Native cleanup control exceeded its absolute deadline.");
    expect(acknowledgements.has(original)).toBe(true);
    await expect(original).resolves.toBe("closed");
    expect(acknowledgements.size).toBe(0);
  });

  it("hashes symlink referent bytes, including a resolved package source tree", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "planning-resolution-pin-"));
    const modulesRoot = join(temporaryRoot, "repo", "node_modules");
    const externalPackageRoot = join(temporaryRoot, "master", "packages", "env");
    try {
      await mkdir(modulesRoot, { recursive: true });
      await mkdir(externalPackageRoot, { recursive: true });
      await writeFile(join(externalPackageRoot, "index.js"), "export const pin = 1;\n");
      await symlink(externalPackageRoot, join(modulesRoot, "@slowlane-env"), "dir");
      await symlink(modulesRoot, join(modulesRoot, "cycle"), "dir");
      const first = hashResolutionTrees([modulesRoot], Date.now() + 5_000);
      const repeated = hashResolutionTrees([modulesRoot], Date.now() + 5_000);
      expect(repeated).toBe(first);
      await writeFile(join(externalPackageRoot, "index.js"), "export const pin = 2;\n");
      const second = hashResolutionTrees([modulesRoot], Date.now() + 5_000);
      expect(second).not.toBe(first);
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  });

  it("verifies a contained executable profile without relying on installed workspace tools", async () => {
    const temporaryRoot = await mkdtemp(join(tmpdir(), "planning-pnpm-profile-"));
    const toolchainNodeModulesPath = join(temporaryRoot, "node_modules");
    const executablePath = join(toolchainNodeModulesPath, "pnpm/pnpm");
    const executable = Buffer.from(
      "#!/bin/sh\n[ \"$1\" = \"--version\" ] || exit 2\nprintf '12.14.0\\n'\n",
    );
    try {
      await mkdir(join(toolchainNodeModulesPath, "pnpm"), { recursive: true });
      await writeFile(executablePath, executable);
      await chmod(executablePath, 0o700);
      await assertPinnedPnpmExecutable(
        executablePath,
        toolchainNodeModulesPath,
        createHash("sha256").update(executable).digest("hex"),
        "12.14.0",
      );
      await expect(
        assertPinnedPnpmExecutable(
          executablePath,
          toolchainNodeModulesPath,
          createHash("sha256").update(executable).digest("hex"),
          "13.0.0",
        ),
      ).rejects.toThrow("Native pnpm executable does not match the reviewed pin.");
    } finally {
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  });

  describe.skipIf(!offlineToolchainBenchmarksEnabled)(
    "root-approved offline toolchain benchmarks",
    () => {
      it("hashes the full installed resolution trees within the native preflight budget", () => {
        const repositoryRoot = resolve(process.cwd(), "../..");
        const digest = hashInstalledResolutionTrees(
          repositoryRoot,
          "/workspace/slowlane-toolchain/node_modules",
          Date.now() + 25_000,
        );
        expect(digest).toMatch(/^[0-9a-f]{64}$/u);
      });

      it("verifies the actual installed pinned pnpm executable at the source-pin boundary", async () => {
        const toolchainNodeModulesPath = "/workspace/slowlane-toolchain/node_modules";
        await assertPinnedPnpmExecutable(
          join(toolchainNodeModulesPath, "pnpm/pnpm"),
          toolchainNodeModulesPath,
          "5e9119e6f4f18dace3795169e9b3672231ab3662505862dc3026571303a8ef32",
          "12.14.0",
        );
      });
    },
  );

  it("accepts only the pinned password-free local test database URL", () => {
    expect(() =>
      assertNativeDatabaseUrl(
        "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_planning_revoked_expiry_20261027",
      ),
    ).not.toThrow();
    for (const url of [
      "postgres://slowlane_test:secret@127.0.0.1:55432/slowlane_test_planning_revoked_expiry_20261027",
      "postgres://slowlane_test@localhost:55432/slowlane_test_planning_revoked_expiry_20261027",
      "postgres://slowlane_test@127.0.0.1:55433/slowlane_test_planning_revoked_expiry_20261027",
      "postgres://other@127.0.0.1:55432/slowlane_test_planning_revoked_expiry_20261027",
      "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_planning_revoked_expiry_20261027?sslmode=require",
      "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_planning_revoked_expiry_20261027#fragment",
      "postgres://slowlane_test@127.0.0.1:55432/other_test_db",
    ]) {
      expect(() => assertNativeDatabaseUrl(url)).toThrow(
        "Native test URL is outside its exact local target.",
      );
    }
  });

  it("blocks non-target TCP and fetch access and restores exact descriptors", async () => {
    const socketDescriptor = Object.getOwnPropertyDescriptor(
      Socket.prototype,
      "connect",
    );
    const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
    const restore = installNativeSocketAndFetchGuards();
    try {
      const guardedConnect = Socket.prototype.connect as (
        this: Socket,
        ...args: unknown[]
      ) => Socket;
      expect(() =>
        guardedConnect.call({} as Socket, {
          host: "127.0.0.1",
          port: 55433,
        }),
      ).toThrow("Native socket guard rejected a non-target connection.");
      expect(() =>
        guardedConnect.call({} as Socket, {
          host: "example.invalid",
          port: 55432,
        }),
      ).toThrow("Native socket guard rejected a non-target connection.");
      await expect(fetch("https://example.invalid")).rejects.toThrow(
        "Native test network access is disabled.",
      );
    } finally {
      restore();
    }
    expect(
      Object.getOwnPropertyDescriptor(Socket.prototype, "connect"),
    ).toEqual(socketDescriptor);
    expect(Object.getOwnPropertyDescriptor(globalThis, "fetch")).toEqual(
      fetchDescriptor,
    );
  });

  it("strictly validates the actual guarded connect overload before forwarding", () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      Socket.prototype,
      "connect",
    );
    if (!originalDescriptor || typeof originalDescriptor.value !== "function")
      throw new Error("Socket.connect descriptor is unavailable in the control.");
    const originalCalls: unknown[][] = [];
    const controlledOriginal = function (this: Socket, ...args: unknown[]) {
      originalCalls.push(args);
      return this;
    };
    const restoreOriginal = () =>
      Object.defineProperty(Socket.prototype, "connect", originalDescriptor);
    try {
      Object.defineProperty(Socket.prototype, "connect", {
        ...originalDescriptor,
        value: controlledOriginal,
      });
      const restoreGuards = installNativeSocketAndFetchGuards();
      try {
        const guardedConnect = Socket.prototype.connect as (
          this: Socket,
          ...args: unknown[]
        ) => Socket;
        const fakeSocket = {} as Socket;
        const options = { host: "127.0.0.1", port: 55432 };
        expect(guardedConnect.call(fakeSocket, options)).toBe(fakeSocket);
        const callback = () => undefined;
        expect(
          guardedConnect.call(fakeSocket, 55432, "127.0.0.1", callback),
        ).toBe(fakeSocket);
        expect(originalCalls).toEqual([
          [{ host: "127.0.0.1", port: 55432 }],
          [55432, "127.0.0.1", callback],
        ]);
        expect(originalCalls[0]?.[0]).not.toBe(options);
        expect(Reflect.ownKeys(originalCalls[0]?.[0] as object)).toEqual([
          "host",
          "port",
        ]);

        let getterReads = 0;
        const getterOptions = Object.defineProperties({}, {
          host: {
            get: () => {
              getterReads += 1;
              return "127.0.0.1";
            },
          },
          port: { value: 55432, enumerable: true },
        });
        const hiddenEndpointOptions = Object.defineProperties({}, {
          host: { value: "127.0.0.1" },
          port: { value: 55432, enumerable: true },
        });
        const inheritedOptions = Object.create({ host: "127.0.0.1" }) as object;
        Object.defineProperty(inheritedOptions, "port", {
          value: 55432,
          enumerable: true,
        });
        const hiddenRoutingOptions = { host: "127.0.0.1", port: 55432 };
        Object.defineProperty(hiddenRoutingOptions, "path", {
          value: "/tmp/other.sock",
        });
        const extraOptions = {
          host: "127.0.0.1",
          port: 55432,
          lookup: () => undefined,
        };
        const symbolOptions = { host: "127.0.0.1", port: 55432 };
        Object.defineProperty(symbolOptions, Symbol("route"), { value: "other" });
        const nullPrototypeOptions = Object.assign(Object.create(null), {
          host: "127.0.0.1",
          port: 55432,
        }) as object;
        for (const invalid of [
          getterOptions,
          hiddenEndpointOptions,
          inheritedOptions,
          hiddenRoutingOptions,
          extraOptions,
          symbolOptions,
          nullPrototypeOptions,
        ]) {
          expect(() => guardedConnect.call(fakeSocket, invalid)).toThrow(
            "Native socket guard rejected a non-target connection.",
          );
        }
        expect(getterReads).toBe(0);
        expect(originalCalls).toHaveLength(2);
      } finally {
        restoreGuards();
      }
    } finally {
      restoreOriginal();
    }
    expect(Object.getOwnPropertyDescriptor(Socket.prototype, "connect")).toEqual(
      originalDescriptor,
    );
  });
});

async function assertNativeDatabaseAttestation(
  client: ReturnType<typeof postgres>,
  expected: NativeTargetAttestation,
) {
  const [actual] = await client<ObservedNativeTarget[]>`
    SELECT current_database() AS database_name,d.oid::text AS database_oid,
           inet_server_addr()::text AS server_address,
           inet_server_port() AS server_port,
           current_setting('server_version_num') AS server_version_num,
           pg_postmaster_start_time()::text AS postmaster_start,
           session_user,current_user,current_schema() AS current_schema,
           r.rolname AS database_owner
      FROM pg_database d JOIN pg_roles r ON r.oid=d.datdba
     WHERE d.datname=current_database()`;
  if (!actual || actual.database_name !== "slowlane_test_planning_revoked_expiry_20261027")
    throw new Error("Native database identity did not match the reviewed target.");
  assertNativeAttestationMatches(actual, expected);
}

type NativeBackendIdentity = {
  pid: number;
  backend_start: string;
  datid: string;
  datname: string;
  usename: string;
  session_user?: string;
  current_user?: string;
};

async function readNativeBackendIdentity(
  client: ReturnType<typeof postgres>,
): Promise<NativeBackendIdentity> {
  const [identity] = await client<NativeBackendIdentity[]>`
    SELECT pid,backend_start::text,datid::text,datname,usename,
           session_user,current_user
      FROM pg_stat_activity WHERE pid=pg_backend_pid()`;
  if (
    !identity ||
    identity.datname !== "slowlane_test_planning_revoked_expiry_20261027" ||
    identity.usename !== "slowlane_test" ||
    identity.session_user !== "slowlane_test" ||
    identity.current_user !== "slowlane_test"
  ) throw new Error("Native owned backend identity did not match the attested target.");
  return identity;
}

async function observeNativeOwnedLockWait(
  observer: ReturnType<typeof postgres>,
  applicationName: string,
  queryNeedle: string,
  blocker: NativeBackendIdentity,
  excludePid?: number,
): Promise<NativeBackendIdentity | null> {
  const [wait] = await observer<
    (NativeBackendIdentity & { wait_event_type: string | null; blockers: number[] })[]
  >`
    SELECT a.pid,a.backend_start::text,a.datid::text,a.datname,a.usename,
           a.wait_event_type,pg_blocking_pids(a.pid) AS blockers
      FROM pg_stat_activity a
     WHERE a.application_name=${applicationName}
       AND a.state='active' AND a.wait_event_type='Lock'
       AND a.query ILIKE ${`%${queryNeedle}%`}
       AND a.datname='slowlane_test_planning_revoked_expiry_20261027'
       AND a.usename='slowlane_test'
       AND (${excludePid ?? 0}=0 OR a.pid<>${excludePid ?? 0})
       AND ${blocker.pid}=ANY(pg_blocking_pids(a.pid))`;
  if (!wait) return null;
  const [currentBlocker] = await observer<NativeBackendIdentity[]>`
    SELECT pid,backend_start::text,datid::text,datname,usename
      FROM pg_stat_activity WHERE pid=${blocker.pid}`;
  if (
    !currentBlocker ||
    currentBlocker.backend_start !== blocker.backend_start ||
    currentBlocker.datid !== blocker.datid ||
    currentBlocker.datname !== blocker.datname ||
    currentBlocker.usename !== blocker.usename ||
    wait.datid !== blocker.datid ||
    wait.datname !== blocker.datname ||
    wait.usename !== blocker.usename ||
    !wait.blockers.includes(blocker.pid)
  ) throw new Error("Native lock wait did not match exact owned backend identities.");
  return {
    pid: wait.pid,
    backend_start: wait.backend_start,
    datid: wait.datid,
    datname: wait.datname,
    usename: wait.usename,
  };
}

async function seedNativeCandidate(
  client: ReturnType<typeof postgres>,
  input: {
    workspaceId: string;
    initiatorId: string;
    phase: string;
    reservationId?: string | null;
    settlementState?: string;
    requestOperationId?: string | null;
    attemptOperationId?: string | null;
    requestVersion?: number;
  },
): Promise<{ requestId: string; attemptId: string; leaseToken: string }> {
  const requestId = randomUUID();
  const attemptId = randomUUID();
  const leaseToken = randomUUID();
  await client.unsafe(
    `INSERT INTO planning_requests
       (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
        version,provider_operation_id,lease_token,lease_expires_at,
        next_attempt_at,created_at,updated_at)
     VALUES ($1,$2,$3,$3,'chat','running','{}'::jsonb,$4,$5,$6,$7,
             clock_timestamp()-interval '1 minute',
             clock_timestamp()-interval '1 minute',
             clock_timestamp()-interval '2 minutes',
             clock_timestamp()-interval '1 minute')`,
    [
      requestId,
      input.workspaceId,
      input.initiatorId,
      createHash("sha256").update(requestId).digest("hex"),
      input.requestVersion ?? 1,
      input.requestOperationId ?? null,
      leaseToken,
    ],
  );
  await client.unsafe(
    `INSERT INTO planning_request_attempts
       (id,workspace_id,request_id,ordinal,lease_token,phase,
        billing_reservation_id,settlement_state,remote_operation_id)
     VALUES ($1,$2,$3,1,$4,$5,$6,$7,$8)`,
    [
      attemptId,
      input.workspaceId,
      requestId,
      leaseToken,
      input.phase,
      input.reservationId ?? null,
      input.settlementState ?? "not_reserved",
      input.attemptOperationId ?? null,
    ],
  );
  return { requestId, attemptId, leaseToken };
}

async function seedNativeContent(
  client: ReturnType<typeof postgres>,
  input: { workspaceId: string; initiatorId: string; requestId: string },
) {
  const threadId = randomUUID();
  const messageId = randomUUID();
  const proposalId = randomUUID();
  const resultId = randomUUID();
  const angleId = randomUUID();
  await client.unsafe(
    `INSERT INTO planning_threads (id,workspace_id,title,created_by)
     VALUES ($1,$2,'Retained revoked-expiry fixture',$3)`,
    [threadId, input.workspaceId, input.initiatorId],
  );
  await client.unsafe(
    `INSERT INTO planning_messages
       (id,workspace_id,thread_id,sequence,role,text,intent,request_id,created_by)
     VALUES ($1,$2,$3,1,'assistant','Retained synthetic message','general',$4,$5)`,
    [messageId, input.workspaceId, threadId, input.requestId, input.initiatorId],
  );
  await client.unsafe(
    `INSERT INTO planning_proposals
       (id,workspace_id,thread_id,request_id,message_id,draft_payload,created_by)
     VALUES ($1,$2,$3,$4,$5,'{"source":"synthetic-retained"}'::jsonb,$6)`,
    [proposalId, input.workspaceId, threadId, input.requestId, messageId, input.initiatorId],
  );
  await client.unsafe(
    `INSERT INTO planning_suggestion_results
       (id,workspace_id,request_id,suggestions,adapter_id,model_id)
     VALUES ($1,$2,$3,'[{"name":"Retained synthetic suggestion"}]'::jsonb,
             'offline-fixture','offline-model')`,
    [resultId, input.workspaceId, input.requestId],
  );
  await client.unsafe(
    `INSERT INTO planning_angles
       (id,workspace_id,audience_id,name,description,normalized_name,provenance,
        request_id,created_by)
     VALUES ($1,$2,$3,'Retained fixture angle','Synthetic retained angle',
             'retained-fixture-angle','provider',$4,$5)`,
    [angleId, input.workspaceId, randomUUID(), input.requestId, input.initiatorId],
  );
  return { threadId, messageId, proposalId, resultId, angleId };
}

async function nativeContentSnapshot(
  client: ReturnType<typeof postgres>,
  workspaceId: string,
  requestIds: string[],
) {
  return {
    threads: await client<{ row_data: unknown }[]>`
      SELECT to_jsonb(t) AS row_data FROM planning_threads t
       WHERE workspace_id=${workspaceId}
         AND id IN (SELECT thread_id FROM planning_messages
                     WHERE workspace_id=${workspaceId}
                       AND request_id=ANY(${requestIds}::uuid[]))
       ORDER BY id`,
    messages: await client<{ row_data: unknown }[]>`
      SELECT to_jsonb(m) AS row_data FROM planning_messages m
       WHERE workspace_id=${workspaceId} AND request_id=ANY(${requestIds}::uuid[])
       ORDER BY id`,
    proposals: await client<{ row_data: unknown }[]>`
      SELECT to_jsonb(p) AS row_data FROM planning_proposals p
       WHERE workspace_id=${workspaceId} AND request_id=ANY(${requestIds}::uuid[])
       ORDER BY id`,
    suggestions: await client<{ row_data: unknown }[]>`
      SELECT to_jsonb(s) AS row_data FROM planning_suggestion_results s
       WHERE workspace_id=${workspaceId} AND request_id=ANY(${requestIds}::uuid[])
       ORDER BY id`,
    angles: await client<{ row_data: unknown }[]>`
      SELECT to_jsonb(a) AS row_data FROM planning_angles a
       WHERE workspace_id=${workspaceId} AND request_id=ANY(${requestIds}::uuid[])
       ORDER BY id`,
    outbox: await client<{ row_data: unknown }[]>`
      SELECT to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
       WHERE workspace_id=${workspaceId} AND request_id=ANY(${requestIds}::uuid[])
       ORDER BY id`,
    audit: await client<{ row_data: unknown }[]>`
      SELECT to_jsonb(a) AS row_data FROM identity_audit_events a
       WHERE workspace_id=${workspaceId} AND target_id=ANY(${requestIds}::text[])
       ORDER BY id`,
  };
}

async function seedExpiredExecution(
  embedded: PGlite,
  input: { initiatorStillMember: boolean },
): Promise<Fixture> {
  const fixture: Fixture = {
    workspaceId: randomUUID(),
    ownerId: randomUUID(),
    initiatorId: randomUUID(),
    requestId: randomUUID(),
    attemptId: randomUUID(),
    leaseToken: randomUUID(),
  };
  await embedded.query(
    `INSERT INTO users (id,email) VALUES ($1,$2),($3,$4)`,
    [
      fixture.ownerId,
      `owner-${fixture.ownerId}@example.test`,
      fixture.initiatorId,
      `initiator-${fixture.initiatorId}@example.test`,
    ],
  );
  await embedded.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO identity_workspaces (id,name,owner_user_id)
       VALUES ($1,'Revoked expiry fixture',$2)`,
      [fixture.workspaceId, fixture.ownerId],
    );
    await tx.query(
      `INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2)`,
      [fixture.workspaceId, fixture.ownerId],
    );
    await tx.query(
      `INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2)`,
      [fixture.workspaceId, fixture.initiatorId],
    );
  });
  await embedded.query(
    `INSERT INTO planning_requests
       (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
        lease_token,lease_expires_at,next_attempt_at,created_at,updated_at)
     VALUES ($1,$2,$3,$3,'chat','running','{}'::jsonb,$4,$5,
             clock_timestamp()-interval '1 minute',
             clock_timestamp()-interval '1 minute',
             clock_timestamp()-interval '2 minutes',clock_timestamp()-interval '1 minute')`,
    [
      fixture.requestId,
      fixture.workspaceId,
      fixture.initiatorId,
      "d".repeat(64),
      fixture.leaseToken,
    ],
  );
  await embedded.query(
    `INSERT INTO planning_request_attempts
       (id,workspace_id,request_id,ordinal,lease_token,phase,
        billing_reservation_id,settlement_state,dispatch_marked_at)
     VALUES ($1,$2,$3,1,$4,'dispatch_possible','synthetic-reservation',
             'reserved',clock_timestamp()-interval '1 minute')`,
    [fixture.attemptId, fixture.workspaceId, fixture.requestId, fixture.leaseToken],
  );
  if (!input.initiatorStillMember) {
    const applicationDb = dbHarness.database as AppDb | null;
    if (!applicationDb) throw new Error("Embedded AppDb was not installed.");
    await removeMemberWithDb(
      applicationDb,
      {
        userId: userId(fixture.ownerId),
        clerkUserId: `synthetic-${fixture.ownerId}`,
        sessionId: `synthetic-session-${fixture.ownerId}`,
      } as Actor,
      fixture.workspaceId,
      fixture.initiatorId,
    );
  }
  return fixture;
}

async function persistedSnapshot(embedded: PGlite, fixture: Fixture) {
  const requests = await embedded.query<{ row_data: unknown }>(
    `SELECT to_jsonb(r) AS row_data FROM planning_requests r
      WHERE r.id=$1 AND r.workspace_id=$2`,
    [fixture.requestId, fixture.workspaceId],
  );
  const attempts = await embedded.query<{ row_data: unknown }>(
    `SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
      WHERE a.id=$1 AND a.workspace_id=$2`,
    [fixture.attemptId, fixture.workspaceId],
  );
  const outbox = await embedded.query<{ row_data: unknown }>(
    `SELECT to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
      WHERE o.request_id=$1 AND o.workspace_id=$2 ORDER BY o.id`,
    [fixture.requestId, fixture.workspaceId],
  );
  const content = await embedded.query<{ table_name: string; row_count: number }>(
    `SELECT 'planning_messages' AS table_name,
            count(*)::integer AS row_count FROM planning_messages
       WHERE workspace_id=$1 AND request_id=$2
     UNION ALL SELECT 'planning_suggestion_results',count(*)::integer
       FROM planning_suggestion_results WHERE workspace_id=$1 AND request_id=$2
     UNION ALL SELECT 'planning_proposals',count(*)::integer
       FROM planning_proposals WHERE workspace_id=$1 AND request_id=$2`,
    [fixture.workspaceId, fixture.requestId],
  );
  const audit = await embedded.query<{ row_data: unknown }>(
    `SELECT to_jsonb(a) AS row_data FROM identity_audit_events a
      WHERE a.workspace_id=$1 AND a.target_id=$2
      ORDER BY a.created_at,a.id`,
    [fixture.workspaceId, fixture.requestId],
  );
  return {
    requests: requests.rows,
    attempts: attempts.rows,
    outbox: outbox.rows,
    content: content.rows,
    audit: audit.rows,
  };
}

describe("Planning revoked expired execution (embedded AppTx integration)", () => {
  it("records one unresolved terminal row through runtime, store, and worker, then replays idempotently", async () => {
    const embedded = await createEmbeddedAppDb();
    try {
      const fixture = await seedExpiredExecution(embedded, {
        initiatorStillMember: false,
      });
      const capability = configurePlanningRunner();
      const runtime = createPlanningRelayRuntime(capability);
      expect(runtime.gateway).toBeNull();
      const billingCalls = {
        reserve: vi.spyOn(runtime.billing, "reserve"),
        capture: vi.spyOn(runtime.billing, "capture"),
        release: vi.spyOn(runtime.billing, "release"),
        retain: vi.spyOn(runtime.billing, "retainForReconciliation"),
      };
      const store = new PostgresRelayJobStore(runtime.database, runtime.authorize);
      const before = await persistedSnapshot(embedded, fixture);
      expect(before).toMatchObject({ outbox: [], audit: [] });

      const result = await runRelayBatch({
        store,
        billing: runtime.billing,
        gateway: runtime.gateway,
        maxJobs: 1,
      });
      expect(result).toEqual({
        recovered: 1,
        claimed: 0,
        reconciled: 0,
        completed: 0,
        unavailable: 0,
        failed: 0,
      });
      expect(Object.values(billingCalls).every((call) => call.mock.calls.length === 0)).toBe(true);

      const after = await persistedSnapshot(embedded, fixture);
      expect(after.requests[0]?.row_data).toMatchObject({
        state: "failed",
        error_code: "OUTCOME_UNKNOWN",
        lease_token: null,
        lease_expires_at: null,
        attempt: 1,
        provider_operation_id: null,
      });
      expect(after.attempts[0]?.row_data).toMatchObject({
        phase: "unknown",
        safe_evidence: "INITIATOR_REVOKED_EXPIRED",
        billing_reservation_id: "synthetic-reservation",
        settlement_state: "unknown",
        remote_operation_id: null,
      });
      expect(after.outbox).toEqual([]);
      expect(after.content.map((row) => row.row_count)).toEqual([0, 0, 0]);
      expect(after.audit).toHaveLength(1);
      expect(after.audit[0]?.row_data).toMatchObject({
        actor_user_id: fixture.initiatorId,
        actor_kind: "user",
        action: "planning.relay_job_changed",
        target_type: "request",
        target_id: fixture.requestId,
        metadata: { state: "failed", phase: "unknown" },
      });

      const restartedRuntime = createPlanningRelayRuntime(capability);
      const restartedStore = new PostgresRelayJobStore(
        restartedRuntime.database,
        restartedRuntime.authorize,
      );
      await expect(restartedStore.recoverExpired(5)).resolves.toBe(0);
      expect(await persistedSnapshot(embedded, fixture)).toEqual(after);
    } finally {
      await embedded.close();
    }
  });

  it("keeps the existing current-member recovery and reservation settlement policy", async () => {
    const embedded = await createEmbeddedAppDb();
    try {
      const fixture = await seedExpiredExecution(embedded, {
        initiatorStillMember: true,
      });
      const capability = configurePlanningRunner();
      const runtime = createPlanningRelayRuntime(capability);
      const store = new PostgresRelayJobStore(runtime.database, runtime.authorize);

      await expect(store.recoverExpired(1)).resolves.toBe(1);
      const after = await persistedSnapshot(embedded, fixture);
      expect(after.requests[0]?.row_data).toMatchObject({
        state: "failed",
        error_code: "OUTCOME_UNKNOWN",
        lease_token: null,
        lease_expires_at: null,
      });
      expect(after.attempts[0]?.row_data).toMatchObject({
        phase: "unknown",
        safe_evidence: "LEASE_EXPIRED_RECOVERY",
        settlement_state: "unknown",
      });
      expect(after.outbox).toHaveLength(1);
      expect(after.audit).toHaveLength(2);
    } finally {
      await embedded.close();
    }
  });

  it("rolls request, attempt, and audit writes back when same-transaction audit fails", async () => {
    const embedded = await createEmbeddedAppDb();
    try {
      const fixture = await seedExpiredExecution(embedded, {
        initiatorStillMember: false,
      });
      const capability = configurePlanningRunner();
      const runtime = createPlanningRelayRuntime(capability);
      const store = new PostgresRelayJobStore(runtime.database, runtime.authorize);
      const before = await persistedSnapshot(embedded, fixture);
      await embedded.exec(
        `ALTER TABLE identity_audit_events
         ADD CONSTRAINT reject_planning_recovery_audit
         CHECK (action <> 'planning.relay_job_changed')`,
      );

      await expect(store.recoverExpired(1)).rejects.toThrow();
      const after = await persistedSnapshot(embedded, fixture);
      expect(after).toEqual(before);
    } finally {
      await embedded.close();
    }
  });
});

describe.skipIf(!nativeAuthorizationPresent)(
  "Planning revoked expiry (explicitly guarded native PostgreSQL fixture)",
  () => {
    it(
      "observes revocation committed while the real workspace fence is blocked",
      async () => {
        const nativeAuthorization = await verifyNativeSourcePinManifest();
        const nativeWorkDeadline = Math.min(
          nativeAuthorization.workDeadline,
          nativeAuthorization.suiteDeadline,
          Date.now() + 30_000,
        );
        const cleanupDeadline = nativeAuthorization.cleanupDeadline;
        const restoreNetworkGuards = installNativeSocketAndFetchGuards();
        const deadlineGuard: NativeDeadlineGuard = {
          workDeadline: nativeWorkDeadline,
          cleanupDeadline,
          phase: "work",
        };
        const applicationName = `planning-revoked-expiry-${randomUUID().slice(0, 8)}`;
        let ddlClient: ReturnType<typeof postgres> | undefined;
        let applicationClient: ReturnType<typeof postgres> | undefined;
        let blockerClient: ReturnType<typeof postgres> | undefined;
        let observerClient: ReturnType<typeof postgres> | undefined;
        let releaseWorkspaceLock: (() => void) | undefined;
        let blockerTransaction: Promise<unknown> | undefined;
        let membershipRemoval: Promise<unknown> | undefined;
        let pendingRecovery: Promise<unknown> | undefined;
        let worker: Promise<Awaited<ReturnType<typeof runRelayBatch>>> | undefined;
        const ownedWaiters = new Map<number, NativeBackendIdentity>();
        const ownedAcknowledgements = new Set<Promise<unknown>>();
        const registerOwned = <T>(operation: Promise<T>): Promise<T> => {
          return registerOwnedAcknowledgement(ownedAcknowledgements, operation);
        };
        try {
          ddlClient = guardLazyPostgresValue(postgres(nativeDatabaseUrl ?? "", {
            max: 1,
            connect_timeout: boundedConnectTimeoutSeconds(nativeWorkDeadline),
            idle_timeout: 1,
            prepare: false,
            connection: {
              application_name: `${applicationName}-setup`,
              lock_timeout: boundedMs(nativeWorkDeadline, 5_000),
              statement_timeout: boundedMs(nativeWorkDeadline, 5_000),
            },
          }), deadlineGuard);
          await assertNativeDatabaseAttestation(
            ddlClient,
            nativeAuthorization.target,
          );
          const [targetInventory] = await ddlClient<{
            public_relations: number;
            other_schemas: number;
            other_sessions: number;
          }[]>`
            SELECT
              (SELECT count(*)::integer FROM pg_class c
                JOIN pg_namespace n ON n.oid=c.relnamespace
               WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')) AS public_relations,
              (SELECT count(*)::integer FROM pg_namespace
                WHERE nspname NOT IN ('pg_catalog','information_schema','public')
                  AND nspname NOT LIKE 'pg_toast%') AS other_schemas,
              (SELECT count(*)::integer FROM pg_stat_activity
                WHERE datid=(SELECT oid FROM pg_database WHERE datname=current_database())
                  AND pid<>pg_backend_pid()) AS other_sessions`;
          if (
            !targetInventory ||
            targetInventory.public_relations !== 0 ||
            targetInventory.other_schemas !== 0 ||
            targetInventory.other_sessions !== 0
          ) throw new Error("Native public target is not a fresh, unshared database.");
          const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
            cwd: process.cwd(),
            encoding: "utf8",
          }).trim();
          await ddlClient.begin(async (tx) => {
            for (const path of nativeMigrationPaths) {
              await tx.unsafe(await readFile(`${root}/${path}`, "utf8"));
            }
          });

          applicationClient = guardLazyPostgresValue(postgres(nativeDatabaseUrl ?? "", {
            max: 2,
            connect_timeout: boundedConnectTimeoutSeconds(nativeWorkDeadline),
            idle_timeout: 1,
            prepare: false,
            connection: {
              application_name: applicationName,
              lock_timeout: boundedMs(nativeWorkDeadline, 5_000),
              statement_timeout: boundedMs(nativeWorkDeadline, 5_000),
            },
          }), deadlineGuard);
          blockerClient = guardLazyPostgresValue(postgres(nativeDatabaseUrl ?? "", {
            max: 1,
            connect_timeout: boundedConnectTimeoutSeconds(nativeWorkDeadline),
            idle_timeout: 0,
            prepare: false,
            connection: {
              application_name: `${applicationName}-blocker`,
              lock_timeout: boundedMs(nativeWorkDeadline, 5_000),
              statement_timeout: boundedMs(nativeWorkDeadline, 5_000),
            },
          }), deadlineGuard);
          observerClient = guardLazyPostgresValue(postgres(nativeDatabaseUrl ?? "", {
            max: 1,
            connect_timeout: boundedConnectTimeoutSeconds(nativeWorkDeadline),
            idle_timeout: 1,
            prepare: false,
            connection: {
              application_name: `${applicationName}-observer`,
              lock_timeout: boundedMs(nativeWorkDeadline, 5_000),
              statement_timeout: boundedMs(nativeWorkDeadline, 5_000),
            },
          }), deadlineGuard);
          let blockerIdentity = await readNativeBackendIdentity(blockerClient);
          await Promise.all([
            readNativeBackendIdentity(applicationClient),
            readNativeBackendIdentity(applicationClient),
          ]);
          const applicationDb = drizzlePostgres(
            applicationClient,
            { schema },
          ) as unknown as AppDb;
          dbHarness.database = applicationDb;
          ensurePlanningAuditActionsRegistered();
          process.env.INTERNAL_JOB_TOKEN =
            "synthetic-planning-job-token-value-32";
          process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
          for (const key of [
            "PLANNING_RELAY_GATEWAY_URL",
            "PLANNING_RELAY_GATEWAY_TOKEN",
            "PLANNING_RELAY_GATEWAY_MODEL",
            "PLANNING_RELAY_MODEL",
          ])
            delete process.env[key];
          const capability = serviceCapabilityForCli("planning.jobs.run");
          const fixture: Fixture = {
            workspaceId: randomUUID(),
            ownerId: randomUUID(),
            initiatorId: randomUUID(),
            requestId: randomUUID(),
            attemptId: randomUUID(),
            leaseToken: randomUUID(),
          };
          await observerClient.begin(async (tx) => {
            await tx.unsafe(
              `INSERT INTO users (id,email) VALUES ($1,$2),($3,$4)`,
              [
                fixture.ownerId,
                `owner-${fixture.ownerId}@example.test`,
                fixture.initiatorId,
                `initiator-${fixture.initiatorId}@example.test`,
              ],
            );
            await tx.unsafe(
              `INSERT INTO identity_workspaces (id,name,owner_user_id)
               VALUES ($1,'Native revoked expiry fixture',$2)`,
              [fixture.workspaceId, fixture.ownerId],
            );
            await tx.unsafe(
              `INSERT INTO identity_memberships (workspace_id,user_id)
               VALUES ($1,$2),($1,$3)`,
              [fixture.workspaceId, fixture.ownerId, fixture.initiatorId],
            );
            await tx.unsafe(
              `INSERT INTO planning_requests
                 (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
                  lease_token,lease_expires_at,next_attempt_at,created_at,updated_at)
               VALUES ($1,$2,$3,$3,'chat','running','{}'::jsonb,$4,$5,
                       clock_timestamp()-interval '1 minute',
                       clock_timestamp()-interval '1 minute',
                       clock_timestamp()-interval '2 minutes',
                       clock_timestamp()-interval '1 minute')`,
              [
                fixture.requestId,
                fixture.workspaceId,
                fixture.initiatorId,
                "e".repeat(64),
                fixture.leaseToken,
              ],
            );
            await tx.unsafe(
              `INSERT INTO planning_request_attempts
                 (id,workspace_id,request_id,ordinal,lease_token,phase,
                  billing_reservation_id,settlement_state,dispatch_marked_at)
               VALUES ($1,$2,$3,1,$4,'dispatch_possible','native-held-reservation',
                       'reserved',clock_timestamp()-interval '1 minute')`,
              [
                fixture.attemptId,
                fixture.workspaceId,
                fixture.requestId,
                fixture.leaseToken,
              ],
            );
          });
          await seedNativeContent(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: fixture.initiatorId,
            requestId: fixture.requestId,
          });
          const primaryContentBefore = await nativeContentSnapshot(
            observerClient,
            fixture.workspaceId,
            [fixture.requestId],
          );

          let signalLockHeld!: () => void;
          let signalLockFailure!: (error: unknown) => void;
          const lockHeld = new Promise<void>((resolve, reject) => {
            signalLockHeld = resolve;
            signalLockFailure = reject;
          });
          let releaseBlocker!: () => void;
          const blockerGate = new Promise<void>((resolve) => {
            releaseBlocker = resolve;
          });
          releaseWorkspaceLock = releaseBlocker;
          blockerIdentity = await readNativeBackendIdentity(blockerClient);
          blockerTransaction = registerOwned(blockerClient
            .begin(async (tx) => {
              await tx.unsafe(
                `SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE`,
                [fixture.workspaceId],
              );
              signalLockHeld();
              await blockerGate;
            })
            .catch((error: unknown) => {
              signalLockFailure(error);
              throw error;
            }));
          void blockerTransaction.catch(() => undefined);
          await lockHeld;

          const runtime = createPlanningRelayRuntime(capability);
          expect(runtime.gateway).toBeNull();
          const billingCalls = {
            reserve: vi.spyOn(runtime.billing, "reserve"),
            capture: vi.spyOn(runtime.billing, "capture"),
            release: vi.spyOn(runtime.billing, "release"),
            retain: vi.spyOn(runtime.billing, "retainForReconciliation"),
          };
          const store = new PostgresRelayJobStore(
            runtime.database,
            runtime.authorize,
          );
          const workerCandidates =
            await runtime.database.listCandidatesByClass?.("expired_execution", 1);
          const workerCandidate = workerCandidates?.[0];
          if (
            !workerCandidate ||
            workerCandidates.length !== 1 ||
            workerCandidate.requestId !== fixture.requestId ||
            workerCandidate.workspaceId !== fixture.workspaceId ||
            workerCandidate.initiatorId !== fixture.initiatorId ||
            workerCandidate.candidateClass !== "expired_execution" ||
            workerCandidate.state !== "running" ||
            workerCandidate.attempt !== 1 ||
            workerCandidate.leaseToken !== fixture.leaseToken ||
            !Date.parse(String(workerCandidate.leaseExpiresAt)) ||
            Date.parse(String(workerCandidate.leaseExpiresAt)) > Date.now() ||
            !Date.parse(String(workerCandidate.nextAttemptAt)) ||
            Date.parse(String(workerCandidate.nextAttemptAt)) > Date.now()
          )
            throw new Error(
              `Native worker candidate preflight failed: ${JSON.stringify(workerCandidates)}.`,
            );
          membershipRemoval = registerOwned(removeMemberWithDb(
            applicationDb,
            {
              userId: userId(fixture.ownerId),
              clerkUserId: `synthetic-${fixture.ownerId}`,
              sessionId: `synthetic-session-${fixture.ownerId}`,
            } as Actor,
            fixture.workspaceId,
            fixture.initiatorId,
          ));
          void membershipRemoval.catch(() => undefined);

          const waitDeadline = Math.min(nativeWorkDeadline, Date.now() + 12_000);
          let removalWaiter: NativeBackendIdentity | null = null;
          while (Date.now() < waitDeadline) {
            removalWaiter = await observeNativeOwnedLockWait(
              observerClient,
              applicationName,
              "identity_workspaces",
              blockerIdentity,
            );
            if (removalWaiter) break;
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          if (!removalWaiter)
            throw new Error("Native Identity removal lock wait was not observed.");
          ownedWaiters.set(removalWaiter.pid, removalWaiter);

          let workerOutcome:
            | { kind: "fulfilled"; result: Awaited<ReturnType<typeof runRelayBatch>> }
            | { kind: "rejected"; message: string }
            | null = null;
          worker = registerOwned(runRelayBatch({
            store,
            billing: runtime.billing,
            gateway: runtime.gateway,
            maxJobs: 1,
          }));
          void worker.then(
            (result) => {
              workerOutcome = { kind: "fulfilled", result };
            },
            (error: unknown) => {
              workerOutcome = {
                kind: "rejected",
                message: error instanceof Error ? error.message : String(error),
              };
            },
          );
          void worker.catch(() => undefined);

          const workerWaitDeadline = Math.min(
            nativeWorkDeadline,
            Date.now() + 12_000,
          );
          let workerWaiter: NativeBackendIdentity | null = null;
          while (Date.now() < workerWaitDeadline) {
            workerWaiter = await observeNativeOwnedLockWait(
              observerClient,
              applicationName,
              "FROM identity_workspaces",
              removalWaiter,
              removalWaiter.pid,
            );
            if (workerWaiter) break;
            if (workerOutcome)
              throw new Error(
                `Native worker settled before its workspace lock wait: ${JSON.stringify({ candidate: workerCandidate, outcome: workerOutcome })}.`,
              );
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          if (!workerWaiter) {
            let workerActivity: {
              pid: number;
              backend_start: string;
              datid: string;
              datname: string;
              usename: string;
              state: string;
              wait_event_type: string | null;
              wait_event: string | null;
              query: string;
              blockers: number[];
            }[] = [];
            if (Date.now() < nativeWorkDeadline)
              workerActivity = await observerClient<{
                pid: number;
                backend_start: string;
                datid: string;
                datname: string;
                usename: string;
                state: string;
                wait_event_type: string | null;
                wait_event: string | null;
                query: string;
                blockers: number[];
              }[]>`
                SELECT pid,backend_start::text,datid::text,datname,usename,state,
                       wait_event_type,wait_event,query,pg_blocking_pids(pid) AS blockers
                  FROM pg_stat_activity
                 WHERE application_name=${applicationName}
                   AND datid=${blockerIdentity.datid}::oid
                   AND usename='slowlane_test'
                 ORDER BY pid`;
            throw new Error(
              `Native worker workspace lock wait was not observed; candidate=${JSON.stringify(workerCandidate)}; outcome=${JSON.stringify(workerOutcome)}; ownedActivity=${JSON.stringify(workerActivity)}.`,
            );
          }
          ownedWaiters.set(workerWaiter.pid, workerWaiter);
          releaseBlocker();
          releaseWorkspaceLock = undefined;
          await blockerTransaction;
          await membershipRemoval;
          const result = await worker;
          expect(result).toMatchObject({ recovered: 1, claimed: 0 });
          expect(
            Object.values(billingCalls).every((call) => call.mock.calls.length === 0),
          ).toBe(true);

          const [request] = await observerClient<
            { state: string; error_code: string; lease_token: string | null }[]
          >`
            SELECT state,error_code,lease_token FROM planning_requests
             WHERE id=${fixture.requestId} AND workspace_id=${fixture.workspaceId}`;
          const [attempt] = await observerClient<
            { phase: string; safe_evidence: string; settlement_state: string }[]
          >`
            SELECT phase,safe_evidence,settlement_state
              FROM planning_request_attempts
             WHERE id=${fixture.attemptId} AND workspace_id=${fixture.workspaceId}`;
          const audit = await observerClient<
            { actor_user_id: string; action: string; metadata: unknown }[]
          >`
            SELECT actor_user_id,action,metadata FROM identity_audit_events
             WHERE workspace_id=${fixture.workspaceId}
               AND target_id=${fixture.requestId}`;
          const outbox = await observerClient<{ id: string }[]>`
            SELECT id FROM planning_billing_settlement_outbox
             WHERE workspace_id=${fixture.workspaceId}
               AND request_id=${fixture.requestId}`;
          expect(request).toEqual({
            state: "failed",
            error_code: "OUTCOME_UNKNOWN",
            lease_token: null,
          });
          expect(attempt).toEqual({
            phase: "unknown",
            safe_evidence: "INITIATOR_REVOKED_EXPIRED",
            settlement_state: "unknown",
          });
          expect(audit).toEqual([
            {
              actor_user_id: fixture.initiatorId,
              action: "planning.relay_job_changed",
              metadata: { state: "failed", phase: "unknown" },
            },
          ]);
          expect(outbox).toEqual([]);
          const primaryContentAfter = await nativeContentSnapshot(
            observerClient,
            fixture.workspaceId,
            [fixture.requestId],
          );
          const { audit: _primaryAuditBefore, ...primaryContentRowsBefore } =
            primaryContentBefore;
          const { audit: _primaryAuditAfter, ...primaryContentRowsAfter } =
            primaryContentAfter;
          expect(primaryContentRowsAfter).toEqual(primaryContentRowsBefore);
          expect(primaryContentAfter.audit).toHaveLength(1);

          const liveInitiatorId = randomUUID();
          const liveRequestId = randomUUID();
          await observerClient.begin(async (tx) => {
            await tx.unsafe(`INSERT INTO users (id,email) VALUES ($1,$2)`, [
              liveInitiatorId,
              `live-${liveInitiatorId}@example.test`,
            ]);
            await tx.unsafe(
              `INSERT INTO identity_memberships (workspace_id,user_id)
               VALUES ($1,$2)`,
              [fixture.workspaceId, liveInitiatorId],
            );
            await tx.unsafe(
              `INSERT INTO planning_requests
                 (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
                  next_attempt_at,created_at,updated_at)
               VALUES ($1,$2,$3,$3,'chat','pending','{}'::jsonb,$4,
                       clock_timestamp()-interval '1 minute',
                       clock_timestamp()-interval '1 minute',
                       clock_timestamp()-interval '1 minute')`,
              [
                liveRequestId,
                fixture.workspaceId,
                liveInitiatorId,
                "f".repeat(64),
              ],
            );
          });
          const [liveJob] = await store.claim(1, 5_000);
          expect(liveJob?.requestId).toBe(liveRequestId);
          const liveRequestBefore = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`;
          const liveAttemptBefore = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE request_id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`;
          const discoverExpired = runtime.database.listCandidatesByClass;
          if (!discoverExpired)
            throw new Error("Expired execution discovery is unavailable.");
          await expect(
            discoverExpired.call(
              runtime.database,
              "expired_execution",
              5,
            ),
          ).resolves.toEqual([]);

          await removeMemberWithDb(
            applicationDb,
            {
              userId: userId(fixture.ownerId),
              clerkUserId: `synthetic-${fixture.ownerId}`,
              sessionId: `synthetic-session-${fixture.ownerId}`,
            } as Actor,
            fixture.workspaceId,
            liveInitiatorId,
          );
          await expect(store.recoverExpired(5)).resolves.toBe(0);
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual(liveRequestBefore);
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE request_id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual(liveAttemptBefore);

          const leaseDeadline = Math.min(nativeWorkDeadline, Date.now() + 9_000);
          let expiredByDatabaseClock = false;
          while (Date.now() < leaseDeadline) {
            const [clock] = await observerClient<
              { expired: boolean }[]
            >`
              SELECT lease_expires_at<=clock_timestamp() AS expired
                FROM planning_requests
               WHERE id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`;
            if (clock?.expired) {
              expiredByDatabaseClock = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          expect(expiredByDatabaseClock).toBe(true);
          const expiredRun = await runRelayBatch({
            store,
            billing: runtime.billing,
            gateway: runtime.gateway,
            maxJobs: 1,
          });
          expect(expiredRun).toMatchObject({ recovered: 1, claimed: 0 });
          expect(
            Object.values(billingCalls).every((call) => call.mock.calls.length === 0),
          ).toBe(true);
          const [afterExpiredRequest] = await observerClient<
            { state: string; error_code: string; lease_token: string | null }[]
          >`
            SELECT state,error_code,lease_token FROM planning_requests
             WHERE id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`;
          const [afterExpiredAttempt] = await observerClient<
            { phase: string; settlement_state: string; safe_evidence: string }[]
          >`
            SELECT phase,settlement_state,safe_evidence
              FROM planning_request_attempts
             WHERE request_id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`;
          const liveOutbox = await observerClient<{ id: string }[]>`
            SELECT id FROM planning_billing_settlement_outbox
             WHERE request_id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`;
          expect(afterExpiredRequest).toEqual({
            state: "failed",
            error_code: "OUTCOME_UNKNOWN",
            lease_token: null,
          });
          expect(afterExpiredAttempt).toEqual({
            phase: "unknown",
            settlement_state: "not_reserved",
            safe_evidence: "INITIATOR_REVOKED_EXPIRED",
          });
          expect(liveOutbox).toEqual([]);

          const successorOwnerId = randomUUID();
          await observerClient.unsafe(`INSERT INTO users (id,email) VALUES ($1,$2)`, [
            successorOwnerId,
            `successor-${successorOwnerId}@example.test`,
          ]);
          await observerClient.unsafe(
            `INSERT INTO identity_memberships (workspace_id,user_id)
             VALUES ($1,$2)`,
            [fixture.workspaceId, successorOwnerId],
          );
          const [workspaceVersion] = await observerClient<{ version: number }[]>`
            SELECT version FROM identity_workspaces WHERE id=${fixture.workspaceId}`;
          if (!workspaceVersion)
            throw new Error("Native ownership-transfer workspace is missing.");
          await transferOwnershipWithDb(
            applicationDb,
            {
              userId: userId(fixture.ownerId),
              clerkUserId: `synthetic-${fixture.ownerId}`,
              sessionId: `synthetic-session-${fixture.ownerId}`,
            } as Actor,
            fixture.workspaceId,
            successorOwnerId,
            workspaceVersion.version,
          );

          const liveCurrentMemberId = randomUUID();
          await observerClient.unsafe(`INSERT INTO users (id,email) VALUES ($1,$2)`, [
            liveCurrentMemberId,
            `current-${liveCurrentMemberId}@example.test`,
          ]);
          await observerClient.unsafe(
            `INSERT INTO identity_memberships (workspace_id,user_id)
             VALUES ($1,$2)`,
            [fixture.workspaceId, liveCurrentMemberId],
          );
          const matrix = [
            {
              case: "prepared without reservation",
              phase: "prepared",
              reservationId: null,
              settlementState: "not_reserved",
              supported: true,
            },
            {
              case: "dispatch possible with reservation",
              phase: "dispatch_possible",
              reservationId: "native-matrix-reserved",
              settlementState: "reserved",
              supported: true,
            },
            {
              case: "unknown with reserved but unresolved funds",
              phase: "unknown",
              reservationId: "native-matrix-unknown",
              settlementState: "unknown",
              supported: true,
            },
            {
              case: "completed attempt",
              phase: "completed",
              reservationId: null,
              settlementState: "not_reserved",
              supported: false,
            },
            {
              case: "confirmed no execution with pending release",
              phase: "confirmed_no_execution",
              reservationId: "native-matrix-release-pending",
              settlementState: "release_pending",
              supported: false,
            },
            {
              case: "capture pending",
              phase: "unknown",
              reservationId: "native-matrix-capture-pending",
              settlementState: "capture_pending",
              supported: false,
            },
            {
              case: "captured",
              phase: "unknown",
              reservationId: "native-matrix-captured",
              settlementState: "captured",
              supported: false,
            },
            {
              case: "released",
              phase: "unknown",
              reservationId: "native-matrix-released",
              settlementState: "released",
              supported: false,
            },
            {
              case: "release pending",
              phase: "unknown",
              reservationId: "native-matrix-release-pending-2",
              settlementState: "release_pending",
              supported: false,
            },
            {
              case: "unknown settlement without reservation",
              phase: "unknown",
              reservationId: null,
              settlementState: "unknown",
              supported: false,
            },
          ] as const;
          const matrixCandidates = [] as Array<
            Awaited<ReturnType<typeof seedNativeCandidate>> & {
              case: string;
              supported: boolean;
            }
          >;
          for (const item of matrix) {
            const seeded = await seedNativeCandidate(observerClient, {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              phase: item.phase,
              reservationId: item.reservationId,
              settlementState: item.settlementState,
            });
            matrixCandidates.push({
              ...seeded,
              case: item.case,
              supported: item.supported,
            });
          }
          const existingRetainedAttempt = matrixCandidates.find(
            (candidate) =>
              candidate.case === "unknown with reserved but unresolved funds",
          );
          if (!existingRetainedAttempt)
            throw new Error("Native unresolved reservation control was not seeded.");
          const existingOutboxId = randomUUID();
          await observerClient.unsafe(
            `INSERT INTO planning_billing_settlement_outbox
               (id,workspace_id,request_id,attempt_id,reservation_id,action,
                idempotency_key,state,created_at,updated_at)
             VALUES ($1,$2,$3,$4,'native-matrix-unknown','retain',$5,'pending',
                     clock_timestamp(),clock_timestamp())`,
            [
              existingOutboxId,
              fixture.workspaceId,
              existingRetainedAttempt.requestId,
              existingRetainedAttempt.attemptId,
              `${existingRetainedAttempt.attemptId}:retain`,
            ],
          );
          const existingOutboxBefore = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
             WHERE id=${existingOutboxId} AND workspace_id=${fixture.workspaceId}`;
          const contradictory = await seedNativeCandidate(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            phase: "dispatch_possible",
            reservationId: "native-contradictory-reservation",
            settlementState: "reserved",
            requestOperationId: "operation-recorded-on-request",
            attemptOperationId: "contradictory-attempt-operation",
          });
          matrixCandidates.push({
            ...contradictory,
            case: "contradictory persisted remote operation binding",
            supported: false,
          });
          const maxVersion = await seedNativeCandidate(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            phase: "prepared",
            requestVersion: 2_147_483_647,
          });
          matrixCandidates.push({
            ...maxVersion,
            case: "non-incrementable request version",
            supported: false,
          });
          const memberPositive = await seedNativeCandidate(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveCurrentMemberId,
            phase: "dispatch_possible",
            reservationId: "native-current-member-reservation",
            settlementState: "reserved",
          });
          const memberPreparedPositive = await seedNativeCandidate(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveCurrentMemberId,
            phase: "prepared",
            reservationId: "native-current-member-prepared-reservation",
            settlementState: "reserved",
          });
          const pendingNoopId = randomUUID();
          await observerClient.unsafe(
            `INSERT INTO planning_requests
               (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
                next_attempt_at,created_at,updated_at)
             VALUES ($1,$2,$3,$3,'chat','pending','{}'::jsonb,$4,
                     clock_timestamp()-interval '1 minute',
                     clock_timestamp()-interval '1 minute',
                     clock_timestamp()-interval '1 minute')`,
            [
              pendingNoopId,
              fixture.workspaceId,
              liveCurrentMemberId,
              createHash("sha256").update(pendingNoopId).digest("hex"),
            ],
          );
          const [pendingNoopBefore] = await observerClient<{ row_data: unknown }[]>`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${pendingNoopId} AND workspace_id=${fixture.workspaceId}`;
          const transferredOwnerMemberPositive = await seedNativeCandidate(
            observerClient,
            {
              workspaceId: fixture.workspaceId,
              initiatorId: fixture.ownerId,
              phase: "prepared",
              reservationId: "native-transferred-owner-member-reservation",
              settlementState: "reserved",
            },
          );

          const retainedUnsupported = matrixCandidates.find(
            (candidate) => !candidate.supported,
          );
          if (!retainedUnsupported)
            throw new Error("Native unsupported-state snapshot control is missing.");
          await seedNativeContent(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            requestId: retainedUnsupported.requestId,
          });

          const unsupportedIds = matrixCandidates
            .filter((candidate) => !candidate.supported)
            .map((candidate) => candidate.requestId);
          const unsupportedBefore = {
            requests: await observerClient<{ id: string; row_data: unknown }[]>`
              SELECT id,to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=ANY(${unsupportedIds}::uuid[]) ORDER BY id`,
            attempts: await observerClient<{ id: string; row_data: unknown }[]>`
              SELECT id,to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE request_id=ANY(${unsupportedIds}::uuid[]) ORDER BY id`,
            outbox: await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
               WHERE request_id=ANY(${unsupportedIds}::uuid[]) ORDER BY id`,
            content: await nativeContentSnapshot(
              observerClient,
              fixture.workspaceId,
              unsupportedIds,
            ),
          };
          const otherWorkspace = {
            id: randomUUID(),
            ownerId: randomUUID(),
            initiatorId: randomUUID(),
            requestId: randomUUID(),
            attemptId: randomUUID(),
            leaseToken: randomUUID(),
          };
          await observerClient.begin(async (tx) => {
            await tx.unsafe(
              `INSERT INTO users (id,email) VALUES ($1,$2),($3,$4),($5,$6)`,
              [
                otherWorkspace.ownerId,
                `other-owner-${otherWorkspace.ownerId}@example.test`,
                otherWorkspace.initiatorId,
                `other-initiator-${otherWorkspace.initiatorId}@example.test`,
                randomUUID(),
                `other-unused-${randomUUID()}@example.test`,
              ],
            );
            await tx.unsafe(
              `INSERT INTO identity_workspaces (id,name,owner_user_id)
               VALUES ($1,'Unrelated workspace',$2)`,
              [otherWorkspace.id, otherWorkspace.ownerId],
            );
            await tx.unsafe(
              `INSERT INTO identity_memberships (workspace_id,user_id)
               VALUES ($1,$2),($1,$3)`,
              [otherWorkspace.id, otherWorkspace.ownerId, otherWorkspace.initiatorId],
            );
            await tx.unsafe(
              `INSERT INTO planning_requests
                 (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
                  lease_token,lease_expires_at,next_attempt_at,created_at,updated_at)
               VALUES ($1,$2,$3,$3,'chat','running','{}'::jsonb,$4,$5,
                       clock_timestamp()+interval '1 day',
                       clock_timestamp()-interval '1 minute',
                       clock_timestamp()-interval '2 minutes',
                       clock_timestamp()-interval '1 minute')`,
              [
                otherWorkspace.requestId,
                otherWorkspace.id,
                otherWorkspace.initiatorId,
                createHash("sha256").update(otherWorkspace.requestId).digest("hex"),
                otherWorkspace.leaseToken,
              ],
            );
            await tx.unsafe(
              `INSERT INTO planning_request_attempts
                 (id,workspace_id,request_id,ordinal,lease_token,phase)
               VALUES ($1,$2,$3,1,$4,'dispatch_possible')`,
              [
                otherWorkspace.attemptId,
                otherWorkspace.id,
                otherWorkspace.requestId,
                otherWorkspace.leaseToken,
              ],
            );
          });
          await seedNativeContent(observerClient, {
            workspaceId: otherWorkspace.id,
            initiatorId: otherWorkspace.initiatorId,
            requestId: otherWorkspace.requestId,
          });
          await observerClient.unsafe(
            `INSERT INTO planning_billing_settlement_outbox
               (id,workspace_id,request_id,attempt_id,reservation_id,action,
                idempotency_key,state,created_at,updated_at)
             VALUES ($1,$2,$3,$4,'foreign-retained-reservation','retain',$5,'pending',
                     clock_timestamp(),clock_timestamp())`,
            [
              randomUUID(),
              otherWorkspace.id,
              otherWorkspace.requestId,
              otherWorkspace.attemptId,
              `${otherWorkspace.attemptId}:foreign-retain`,
            ],
          );
          const otherWorkspaceBefore = {
            request: await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${otherWorkspace.requestId}
                 AND workspace_id=${otherWorkspace.id}`,
            attempt: await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE id=${otherWorkspace.attemptId}
                 AND workspace_id=${otherWorkspace.id}`,
            related: await nativeContentSnapshot(observerClient, otherWorkspace.id, [
              otherWorkspace.requestId,
            ]),
          };
          const expiredCandidates = runtime.database.listCandidatesByClass;
          if (!expiredCandidates)
            throw new Error("Expired-execution discovery is unavailable.");
          const beforePendingRecovery = await expiredCandidates.call(
            runtime.database,
            "expired_execution",
            20,
          );
          expect(
            beforePendingRecovery.some((candidate) => candidate.requestId === pendingNoopId),
          ).toBe(false);
          await expect(store.recoverExpired(10)).resolves.toBe(6);
          expect(
            Object.values(billingCalls).every((call) => call.mock.calls.length === 0),
          ).toBe(true);
          const unsupportedAfter = {
            requests: await observerClient<{ id: string; row_data: unknown }[]>`
              SELECT id,to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=ANY(${unsupportedIds}::uuid[]) ORDER BY id`,
            attempts: await observerClient<{ id: string; row_data: unknown }[]>`
              SELECT id,to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE request_id=ANY(${unsupportedIds}::uuid[]) ORDER BY id`,
            outbox: await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
               WHERE request_id=ANY(${unsupportedIds}::uuid[]) ORDER BY id`,
            content: await nativeContentSnapshot(
              observerClient,
              fixture.workspaceId,
              unsupportedIds,
            ),
          };
          expect(unsupportedAfter).toEqual(unsupportedBefore);
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
               WHERE id=${existingOutboxId} AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual(existingOutboxBefore);
          const afterPendingRecovery = await expiredCandidates.call(
            runtime.database,
            "expired_execution",
            20,
          );
          expect(
            afterPendingRecovery.some((candidate) => candidate.requestId === pendingNoopId),
          ).toBe(false);
          const otherWorkspaceAfter = {
            request: await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${otherWorkspace.requestId}
                 AND workspace_id=${otherWorkspace.id}`,
            attempt: await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE id=${otherWorkspace.attemptId}
                 AND workspace_id=${otherWorkspace.id}`,
            related: await nativeContentSnapshot(observerClient, otherWorkspace.id, [
              otherWorkspace.requestId,
            ]),
          };
          expect(otherWorkspaceAfter).toEqual(otherWorkspaceBefore);
          const supportedIds = matrixCandidates
            .filter((candidate) => candidate.supported)
            .map((candidate) => candidate.requestId);
          const supportedRows = await observerClient<
            { id: string; state: string; error_code: string }[]
          >`
            SELECT id,state,error_code FROM planning_requests
             WHERE id=ANY(${supportedIds}::uuid[]) ORDER BY id`;
          expect(supportedRows).toHaveLength(3);
          expect(
            supportedRows.every(
              (row) => row.state === "failed" && row.error_code === "OUTCOME_UNKNOWN",
            ),
          ).toBe(true);
          const supportedAttempts = await observerClient<
            { request_id: string; phase: string; settlement_state: string; safe_evidence: string }[]
          >`
            SELECT request_id,phase,settlement_state,safe_evidence
              FROM planning_request_attempts
             WHERE request_id=ANY(${supportedIds}::uuid[]) ORDER BY request_id`;
          expect(
            supportedAttempts.every(
              (row) =>
                row.phase === "unknown" &&
                row.safe_evidence === "INITIATOR_REVOKED_EXPIRED",
            ),
          ).toBe(true);
          const memberRequest = await observerClient<
            { state: string; error_code: string }[]
          >`
            SELECT state,error_code FROM planning_requests
             WHERE id=${memberPositive.requestId} AND workspace_id=${fixture.workspaceId}`;
          const memberAttempt = await observerClient<
            { phase: string; settlement_state: string; safe_evidence: string }[]
          >`
            SELECT phase,settlement_state,safe_evidence FROM planning_request_attempts
             WHERE request_id=${memberPositive.requestId} AND workspace_id=${fixture.workspaceId}`;
          const memberOutbox = await observerClient<
            { action: string; state: string }[]
          >`
            SELECT action,state FROM planning_billing_settlement_outbox
             WHERE request_id=${memberPositive.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          expect(memberRequest).toEqual([
            { state: "failed", error_code: "OUTCOME_UNKNOWN" },
          ]);
          expect(memberAttempt).toEqual([
            {
              phase: "unknown",
              settlement_state: "unknown",
              safe_evidence: "LEASE_EXPIRED_RECOVERY",
            },
          ]);
          expect(memberOutbox).toEqual([{ action: "retain", state: "pending" }]);
          const memberPreparedRows = await observerClient<{
            state: string;
            error_code: string;
            phase: string;
            safe_evidence: string;
            settlement_state: string;
          }[]>`
            SELECT r.state,r.error_code,a.phase,a.safe_evidence,a.settlement_state
              FROM planning_requests r JOIN planning_request_attempts a
                ON a.workspace_id=r.workspace_id AND a.request_id=r.id
             WHERE r.id=${memberPreparedPositive.requestId}
               AND r.workspace_id=${fixture.workspaceId}`;
          expect(memberPreparedRows).toEqual([
            {
              state: "failed",
              error_code: "PROVIDER_FAILED",
              phase: "confirmed_no_execution",
              safe_evidence: "LEASE_EXPIRED_RECOVERY",
              settlement_state: "release_pending",
            },
          ]);
          await expect(
            observerClient<{ action: string; state: string }[]>`
              SELECT action,state FROM planning_billing_settlement_outbox
               WHERE request_id=${memberPreparedPositive.requestId}
                 AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual([{ action: "release", state: "pending" }]);
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${pendingNoopId} AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual([pendingNoopBefore]);
          const transferredOwnerMember = await observerClient<
            {
              state: string;
              error_code: string;
              phase: string;
              safe_evidence: string;
              settlement_state: string;
            }[]
          >`
            SELECT r.state,r.error_code,a.phase,a.safe_evidence,a.settlement_state
              FROM planning_requests r JOIN planning_request_attempts a
                ON a.workspace_id=r.workspace_id AND a.request_id=r.id
             WHERE r.id=${transferredOwnerMemberPositive.requestId}
               AND r.workspace_id=${fixture.workspaceId}`;
          expect(transferredOwnerMember).toEqual([
            {
              state: "failed",
              error_code: "PROVIDER_FAILED",
              phase: "confirmed_no_execution",
              safe_evidence: "LEASE_EXPIRED_RECOVERY",
              settlement_state: "release_pending",
            },
          ]);
          await expect(
            observerClient<{ action: string; state: string }[]>`
              SELECT action,state FROM planning_billing_settlement_outbox
               WHERE request_id=${transferredOwnerMemberPositive.requestId}
                 AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual([{ action: "release", state: "pending" }]);

          const requestWaitCandidate = await seedNativeCandidate(
            observerClient,
            {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              phase: "dispatch_possible",
              requestOperationId: "request-operation-observed",
              attemptOperationId: "request-operation-observed",
            },
          );
          const requestBeforeWait = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${requestWaitCandidate.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          const attemptBeforeWait = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${requestWaitCandidate.attemptId}
               AND workspace_id=${fixture.workspaceId}`;
          let requestLocked!: () => void;
          let requestLockFailed!: (error: unknown) => void;
          const requestLockHeld = new Promise<void>((resolve, reject) => {
            requestLocked = resolve;
            requestLockFailed = reject;
          });
          let releaseRequest!: () => void;
          const requestLockGate = new Promise<void>((resolve) => {
            releaseRequest = resolve;
          });
          releaseWorkspaceLock = releaseRequest;
          blockerIdentity = await readNativeBackendIdentity(blockerClient);
          blockerTransaction = registerOwned(blockerClient
            .begin(async (tx) => {
              await tx.unsafe(
                `SELECT id FROM planning_requests WHERE id=$1 AND workspace_id=$2 FOR UPDATE`,
                [requestWaitCandidate.requestId, fixture.workspaceId],
              );
              requestLocked();
              await requestLockGate;
            })
            .catch((error: unknown) => {
              requestLockFailed(error);
              throw error;
            }));
          void blockerTransaction.catch(() => undefined);
          await requestLockHeld;
          const requestWaitRecovery = registerOwned(store.recoverExpired(5));
          pendingRecovery = requestWaitRecovery;
          void requestWaitRecovery.catch(() => undefined);
          const requestWaitDeadline = Math.min(
            nativeWorkDeadline,
            Date.now() + 12_000,
          );
          let requestWaiter: NativeBackendIdentity | null = null;
          while (Date.now() < requestWaitDeadline) {
            requestWaiter = await observeNativeOwnedLockWait(
              observerClient,
              applicationName,
              "FROM planning_requests r",
              blockerIdentity,
            );
            if (requestWaiter) break;
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          if (!requestWaiter)
            throw new Error("Native request-row lock wait was not observed.");
          ownedWaiters.set(requestWaiter.pid, requestWaiter);
          await observerClient.unsafe(
            `UPDATE planning_request_attempts
                SET remote_operation_id='operation-changed-behind-request-lock'
              WHERE id=$1 AND workspace_id=$2 AND request_id=$3`,
            [
              requestWaitCandidate.attemptId,
              fixture.workspaceId,
              requestWaitCandidate.requestId,
            ],
          );
          releaseRequest();
          releaseWorkspaceLock = undefined;
          await blockerTransaction;
          await expect(requestWaitRecovery).resolves.toBe(0);
          pendingRecovery = undefined;
          const requestAfterWait = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${requestWaitCandidate.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          const attemptAfterWait = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${requestWaitCandidate.attemptId}
               AND workspace_id=${fixture.workspaceId}`;
          expect(requestAfterWait).toEqual(requestBeforeWait);
          expect(attemptAfterWait[0]?.row_data).toMatchObject({
            remote_operation_id: "operation-changed-behind-request-lock",
            phase: "dispatch_possible",
          });
          const requestWaitAudit = await observerClient<{ id: string }[]>`
            SELECT id FROM identity_audit_events
             WHERE workspace_id=${fixture.workspaceId}
               AND target_id=${requestWaitCandidate.requestId}`;
          expect(requestWaitAudit).toEqual([]);

          const attemptWaitCandidate = await seedNativeCandidate(
            observerClient,
            {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              phase: "unknown",
            },
          );
          let attemptLocked!: () => void;
          let attemptLockFailed!: (error: unknown) => void;
          const attemptLockHeld = new Promise<void>((resolve, reject) => {
            attemptLocked = resolve;
            attemptLockFailed = reject;
          });
          let releaseAttempt!: () => void;
          const attemptLockGate = new Promise<void>((resolve) => {
            releaseAttempt = resolve;
          });
          releaseWorkspaceLock = releaseAttempt;
          blockerIdentity = await readNativeBackendIdentity(blockerClient);
          blockerTransaction = registerOwned(blockerClient
            .begin(async (tx) => {
              await tx.unsafe(
                `SELECT id FROM planning_request_attempts
                  WHERE id=$1 AND workspace_id=$2 FOR UPDATE`,
                [attemptWaitCandidate.attemptId, fixture.workspaceId],
              );
              attemptLocked();
              await attemptLockGate;
            })
            .catch((error: unknown) => {
              attemptLockFailed(error);
              throw error;
            }));
          void blockerTransaction.catch(() => undefined);
          await attemptLockHeld;
          const attemptWaitRecovery = registerOwned(store.recoverExpired(5));
          pendingRecovery = attemptWaitRecovery;
          void attemptWaitRecovery.catch(() => undefined);
          const attemptWaitDeadline = Math.min(
            nativeWorkDeadline,
            Date.now() + 12_000,
          );
          let attemptWaiter: NativeBackendIdentity | null = null;
          while (Date.now() < attemptWaitDeadline) {
            attemptWaiter = await observeNativeOwnedLockWait(
              observerClient,
              applicationName,
              "FROM planning_request_attempts a",
              blockerIdentity,
            );
            if (attemptWaiter) break;
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          if (!attemptWaiter)
            throw new Error("Native attempt-row lock wait was not observed.");
          ownedWaiters.set(attemptWaiter.pid, attemptWaiter);
          const expiryAtAttemptWait = await observerClient<
            { expired: boolean }[]
          >`
            SELECT lease_expires_at<=clock_timestamp() AS expired
              FROM planning_requests
             WHERE id=${attemptWaitCandidate.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          expect(expiryAtAttemptWait).toEqual([{ expired: true }]);
          releaseAttempt();
          releaseWorkspaceLock = undefined;
          await blockerTransaction;
          await expect(attemptWaitRecovery).resolves.toBe(1);
          pendingRecovery = undefined;
          const attemptAfterLock = await observerClient<
            { phase: string; safe_evidence: string; settlement_state: string }[]
          >`
            SELECT phase,safe_evidence,settlement_state
              FROM planning_request_attempts
             WHERE id=${attemptWaitCandidate.attemptId}
               AND workspace_id=${fixture.workspaceId}`;
          expect(attemptAfterLock).toEqual([
            {
              phase: "unknown",
              safe_evidence: "INITIATOR_REVOKED_EXPIRED",
              settlement_state: "not_reserved",
            },
          ]);

          const capabilityWaitCandidate = await seedNativeCandidate(
            observerClient,
            {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              phase: "dispatch_possible",
            },
          );
          const observedCandidates = runtime.database.listCandidatesByClass;
          const guardedRecovery =
            runtime.database.recoverRevokedExpiredExecution;
          if (!observedCandidates || !guardedRecovery)
            throw new Error("Guarded revoked-expiry runtime binding is unavailable.");
          const observed = await observedCandidates.call(
            runtime.database,
            "expired_execution",
            20,
          );
          const capabilityWaitObservation = observed.find(
            (candidate) => candidate.requestId === capabilityWaitCandidate.requestId,
          );
          if (!capabilityWaitObservation)
            throw new Error("Capability-wait candidate was not discovered.");
          const capabilityRequestBefore = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${capabilityWaitCandidate.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          const capabilityAttemptBefore = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${capabilityWaitCandidate.attemptId}
               AND workspace_id=${fixture.workspaceId}`;
          let capabilityLockHeld!: () => void;
          let capabilityLockFailed!: (error: unknown) => void;
          const capabilityWorkspaceHeld = new Promise<void>((resolve, reject) => {
            capabilityLockHeld = resolve;
            capabilityLockFailed = reject;
          });
          let releaseCapability!: () => void;
          const capabilityLockGate = new Promise<void>((resolve) => {
            releaseCapability = resolve;
          });
          releaseWorkspaceLock = releaseCapability;
          blockerIdentity = await readNativeBackendIdentity(blockerClient);
          blockerTransaction = registerOwned(blockerClient
            .begin(async (tx) => {
              await tx.unsafe(
                `SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE`,
                [fixture.workspaceId],
              );
              capabilityLockHeld();
              await capabilityLockGate;
            })
            .catch((error: unknown) => {
              capabilityLockFailed(error);
              throw error;
            }));
          void blockerTransaction.catch(() => undefined);
          await capabilityWorkspaceHeld;
          const capabilityWait = registerOwned(guardedRecovery.call(
            runtime.database,
            capabilityWaitObservation,
          ));
          pendingRecovery = capabilityWait;
          void capabilityWait.catch(() => undefined);
          try {
            const capabilityWaitDeadline = Math.min(
              nativeWorkDeadline,
              Date.now() + 12_000,
            );
            let capabilityWaiter: NativeBackendIdentity | null = null;
            while (Date.now() < capabilityWaitDeadline) {
              capabilityWaiter = await observeNativeOwnedLockWait(
                observerClient,
                applicationName,
                "FROM identity_workspaces",
                blockerIdentity,
              );
              if (capabilityWaiter) break;
              await new Promise((resolve) => setTimeout(resolve, 25));
            }
            if (!capabilityWaiter)
              throw new Error("Native capability revocation wait was not observed.");
            ownedWaiters.set(capabilityWaiter.pid, capabilityWaiter);
            process.env.INTERNAL_JOB_SCOPES = "";
            releaseCapability();
            releaseWorkspaceLock = undefined;
            await blockerTransaction;
            await expect(capabilityWait).rejects.toMatchObject({
              code: "FORBIDDEN",
            });
            pendingRecovery = undefined;
          } finally {
            process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
            releaseCapability();
            await blockerTransaction?.catch(() => undefined);
            releaseWorkspaceLock = undefined;
          }
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${capabilityWaitCandidate.requestId}
                 AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual(capabilityRequestBefore);
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE id=${capabilityWaitCandidate.attemptId}
                 AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual(capabilityAttemptBefore);

          const rollbackCandidate = await seedNativeCandidate(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            phase: "unknown",
          });
          await seedNativeContent(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            requestId: rollbackCandidate.requestId,
          });
          const rollbackRelatedBefore = await nativeContentSnapshot(
            observerClient,
            fixture.workspaceId,
            [rollbackCandidate.requestId],
          );
          const [rollbackRequestBefore] = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${rollbackCandidate.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          const [rollbackAttemptBefore] = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${rollbackCandidate.attemptId}
               AND workspace_id=${fixture.workspaceId}`;
          await observerClient.unsafe(
            `ALTER TABLE identity_audit_events
             ADD CONSTRAINT reject_one_revoked_expiry_audit
             CHECK (action <> 'planning.relay_job_changed'
                    OR target_id <> '${rollbackCandidate.requestId}')`,
          );
          const rollbackObserved = await observedCandidates.call(
            runtime.database,
            "expired_execution",
            20,
          );
          const exactRollbackObservation = rollbackObserved.find(
            (candidate) => candidate.requestId === rollbackCandidate.requestId,
          );
          if (!exactRollbackObservation)
            throw new Error("Rollback candidate was not discovered.");
          await expect(
            guardedRecovery.call(runtime.database, exactRollbackObservation),
          ).rejects.toThrow();
          pendingRecovery = undefined;
          const [rollbackRequestAfter] = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${rollbackCandidate.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          const [rollbackAttemptAfter] = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${rollbackCandidate.attemptId}
               AND workspace_id=${fixture.workspaceId}`;
          const rollbackAudit = await observerClient<{ id: string }[]>`
            SELECT id FROM identity_audit_events
             WHERE workspace_id=${fixture.workspaceId}
               AND target_id=${rollbackCandidate.requestId}`;
          expect(rollbackRequestAfter).toEqual(rollbackRequestBefore);
          expect(rollbackAttemptAfter).toEqual(rollbackAttemptBefore);
          expect(rollbackAudit).toEqual([]);
          expect(
            await nativeContentSnapshot(observerClient, fixture.workspaceId, [
              rollbackCandidate.requestId,
            ]),
          ).toEqual(rollbackRelatedBefore);

          await observerClient.unsafe(
            `UPDATE planning_requests
                SET next_attempt_at=clock_timestamp()+interval '1 day'
              WHERE workspace_id=$1 AND state='running'`,
            [fixture.workspaceId],
          );
          const requestDriftCases = [
            {
              label: "request state",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests SET state='failed'
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "initiator",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests SET actor_id=$3
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId, fixture.ownerId],
                ),
            },
            {
              label: "attempt ordinal",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests SET attempt=2
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "next attempt time",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests
                      SET next_attempt_at=clock_timestamp()+interval '1 hour'
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "request lease token",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests SET lease_token=gen_random_uuid()
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "request lease expiry",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests
                      SET lease_expires_at=clock_timestamp()+interval '1 hour'
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "cancel marker",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests SET cancel_requested_at=clock_timestamp()
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "request provider operation",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests
                      SET provider_operation_id='tuple-drift-operation'
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "request updated timestamp",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests
                      SET updated_at=clock_timestamp()+interval '1 hour'
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
          ] as const;
          for (const driftCase of requestDriftCases) {
            if (Date.now() >= nativeWorkDeadline)
              throw new Error("Native fixture exceeded its absolute work deadline.");
            const seeded = await seedNativeCandidate(observerClient, {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              phase: "dispatch_possible",
            });
            const currentCandidates = await observedCandidates.call(
              runtime.database,
              "expired_execution",
              20,
            );
            const current = currentCandidates.find(
              (candidate) => candidate.requestId === seeded.requestId,
            );
            if (!current)
              throw new Error(`Native ${driftCase.label} candidate was not discovered.`);
            if (driftCase === requestDriftCases[0])
              await seedNativeContent(observerClient, {
                workspaceId: fixture.workspaceId,
                initiatorId: liveInitiatorId,
                requestId: seeded.requestId,
              });
            await driftCase.mutate(seeded.requestId);
            const requestAtDrift = await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${seeded.requestId} AND workspace_id=${fixture.workspaceId}`;
            const attemptAtDrift = await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE id=${seeded.attemptId} AND workspace_id=${fixture.workspaceId}`;
            const relatedAtDrift = await nativeContentSnapshot(
              observerClient,
              fixture.workspaceId,
              [seeded.requestId],
            );
            await expect(
              guardedRecovery.call(runtime.database, current),
            ).resolves.toBe("stale");
            await expect(
              observerClient<{ row_data: unknown }[]>`
                SELECT to_jsonb(r) AS row_data FROM planning_requests r
                 WHERE id=${seeded.requestId} AND workspace_id=${fixture.workspaceId}`,
            ).resolves.toEqual(requestAtDrift);
            await expect(
              observerClient<{ row_data: unknown }[]>`
                SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
                 WHERE id=${seeded.attemptId} AND workspace_id=${fixture.workspaceId}`,
            ).resolves.toEqual(attemptAtDrift);
            expect(
              await observerClient<{ id: string }[]>`
                SELECT id FROM identity_audit_events
                 WHERE workspace_id=${fixture.workspaceId}
                   AND target_id=${seeded.requestId}`,
            ).toEqual([]);
            expect(
              await nativeContentSnapshot(observerClient, fixture.workspaceId, [
                seeded.requestId,
              ]),
            ).toEqual(relatedAtDrift);
          }

          const attemptDriftCases = [
            {
              label: "attempt phase",
              input: { phase: "dispatch_possible" },
              mutate: (row: { requestId: string; attemptId: string }) =>
                observerClient!.unsafe(
                  `UPDATE planning_request_attempts SET phase='completed'
                    WHERE id=$1 AND request_id=$2`,
                  [row.attemptId, row.requestId],
                ),
            },
            {
              label: "attempt token",
              input: { phase: "dispatch_possible" },
              mutate: (row: { requestId: string; attemptId: string }) =>
                observerClient!.unsafe(
                  `UPDATE planning_request_attempts SET lease_token=gen_random_uuid()
                    WHERE id=$1 AND request_id=$2`,
                  [row.attemptId, row.requestId],
                ),
            },
            {
              label: "attempt ordinal",
              input: { phase: "dispatch_possible" },
              mutate: (row: { requestId: string; attemptId: string }) =>
                observerClient!.unsafe(
                  `UPDATE planning_request_attempts SET ordinal=2
                    WHERE id=$1 AND request_id=$2`,
                  [row.attemptId, row.requestId],
                ),
            },
            {
              label: "attempt reservation binding",
              input: { phase: "dispatch_possible" },
              mutate: (row: { requestId: string; attemptId: string }) =>
                observerClient!.unsafe(
                  `UPDATE planning_request_attempts
                      SET billing_reservation_id='tuple-drift-reservation'
                    WHERE id=$1 AND request_id=$2`,
                  [row.attemptId, row.requestId],
                ),
            },
            {
              label: "attempt remote operation binding",
              input: {
                phase: "dispatch_possible",
                requestOperationId: "operation-bound-in-request",
                attemptOperationId: "operation-bound-in-request",
              },
              mutate: (row: { requestId: string; attemptId: string }) =>
                observerClient!.unsafe(
                  `UPDATE planning_request_attempts
                      SET remote_operation_id='attempt-operation-drift'
                    WHERE id=$1 AND request_id=$2`,
                  [row.attemptId, row.requestId],
                ),
            },
          ] as const;
          for (const driftCase of attemptDriftCases) {
            if (Date.now() >= nativeWorkDeadline)
              throw new Error("Native fixture exceeded its absolute work deadline.");
            const seeded = await seedNativeCandidate(observerClient, {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              ...driftCase.input,
            });
            const currentCandidates = await observedCandidates.call(
              runtime.database,
              "expired_execution",
              20,
            );
            const current = currentCandidates.find(
              (candidate) => candidate.requestId === seeded.requestId,
            );
            if (!current)
              throw new Error(`Native ${driftCase.label} candidate was not discovered.`);
            if (driftCase === attemptDriftCases[0])
              await seedNativeContent(observerClient, {
                workspaceId: fixture.workspaceId,
                initiatorId: liveInitiatorId,
                requestId: seeded.requestId,
              });
            await driftCase.mutate(seeded);
            const requestAtDrift = await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${seeded.requestId} AND workspace_id=${fixture.workspaceId}`;
            const attemptAtDrift = await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE id=${seeded.attemptId} AND workspace_id=${fixture.workspaceId}`;
            const relatedAtDrift = await nativeContentSnapshot(
              observerClient,
              fixture.workspaceId,
              [seeded.requestId],
            );
            await expect(
              guardedRecovery.call(runtime.database, current),
            ).resolves.toBe("stale");
            await expect(
              observerClient<{ row_data: unknown }[]>`
                SELECT to_jsonb(r) AS row_data FROM planning_requests r
                 WHERE id=${seeded.requestId} AND workspace_id=${fixture.workspaceId}`,
            ).resolves.toEqual(requestAtDrift);
            await expect(
              observerClient<{ row_data: unknown }[]>`
                SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
                 WHERE id=${seeded.attemptId} AND workspace_id=${fixture.workspaceId}`,
            ).resolves.toEqual(attemptAtDrift);
            expect(
              await observerClient<{ id: string }[]>`
                SELECT id FROM identity_audit_events
                 WHERE workspace_id=${fixture.workspaceId}
                   AND target_id=${seeded.requestId}`,
            ).toEqual([]);
            expect(
              await nativeContentSnapshot(observerClient, fixture.workspaceId, [
                seeded.requestId,
              ]),
            ).toEqual(relatedAtDrift);
          }

          const requestBindingCandidate = await seedNativeCandidate(
            observerClient,
            {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              phase: "dispatch_possible",
            },
          );
          await seedNativeContent(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            requestId: requestBindingCandidate.requestId,
          });
          const siblingRequestId = randomUUID();
          await observerClient.unsafe(
            `INSERT INTO planning_requests
               (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
                lease_token,lease_expires_at,next_attempt_at)
             VALUES ($1,$2,$3,$3,'chat','running','{}'::jsonb,$4,$5,
                     clock_timestamp()-interval '1 minute',
                     clock_timestamp()-interval '1 minute')`,
            [
              siblingRequestId,
              fixture.workspaceId,
              liveInitiatorId,
              createHash("sha256").update(siblingRequestId).digest("hex"),
              randomUUID(),
            ],
          );
          const requestBindingRows = await observedCandidates.call(
            runtime.database,
            "expired_execution",
            20,
          );
          const requestBindingObservation = requestBindingRows.find(
            (candidate) => candidate.requestId === requestBindingCandidate.requestId,
          );
          if (!requestBindingObservation)
            throw new Error("Native attempt request-binding candidate was not discovered.");
          const requestBindingBefore = await observerClient<{ row_data: unknown }[]>`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${requestBindingCandidate.attemptId}`;
          await observerClient.unsafe(
            `UPDATE planning_request_attempts SET request_id=$2
              WHERE id=$1 AND workspace_id=$3`,
            [
              requestBindingCandidate.attemptId,
              siblingRequestId,
              fixture.workspaceId,
            ],
          );
          const requestBindingAfterMutation = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${requestBindingCandidate.attemptId}`;
          const requestBindingContentAtDrift = await nativeContentSnapshot(
            observerClient,
            fixture.workspaceId,
            [requestBindingCandidate.requestId],
          );
          await expect(
            guardedRecovery.call(runtime.database, requestBindingObservation),
          ).resolves.toBe("stale");
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE id=${requestBindingCandidate.attemptId}`,
          ).resolves.toEqual(requestBindingAfterMutation);
          expect(requestBindingBefore).not.toEqual(requestBindingAfterMutation);
          expect(
            await nativeContentSnapshot(observerClient, fixture.workspaceId, [
              requestBindingCandidate.requestId,
            ]),
          ).toEqual(requestBindingContentAtDrift);

          const boundaryCandidate = await seedNativeCandidate(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            phase: "dispatch_possible",
          });
          await seedNativeContent(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            requestId: boundaryCandidate.requestId,
          });
          const boundaryCandidates = await observedCandidates.call(
            runtime.database,
            "expired_execution",
            20,
          );
          const wrongWorkspaceSource = boundaryCandidates.find(
            (candidate) => candidate.requestId === boundaryCandidate.requestId,
          );
          if (!wrongWorkspaceSource)
            throw new Error("Native workspace-boundary source candidate is missing.");
          const wrongWorkspaceSnapshot = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${wrongWorkspaceSource.requestId}
               AND workspace_id=${wrongWorkspaceSource.workspaceId}`;
          const wrongWorkspaceRelatedBefore = await nativeContentSnapshot(
            observerClient,
            fixture.workspaceId,
            [wrongWorkspaceSource.requestId],
          );
          await expect(
            guardedRecovery.call(runtime.database, {
              ...wrongWorkspaceSource,
              workspaceId: randomUUID(),
            }),
          ).resolves.toBe("stale");
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${wrongWorkspaceSource.requestId}
                 AND workspace_id=${wrongWorkspaceSource.workspaceId}`,
          ).resolves.toEqual(wrongWorkspaceSnapshot);
          expect(
            await nativeContentSnapshot(observerClient, fixture.workspaceId, [
              wrongWorkspaceSource.requestId,
            ]),
          ).toEqual(wrongWorkspaceRelatedBefore);
          await expect(
            guardedRecovery.call(runtime.database, {
              ...wrongWorkspaceSource,
              requestId: randomUUID(),
            }),
          ).resolves.toBe("stale");

          const malformedRequest = await seedNativeCandidate(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            phase: "dispatch_possible",
          });
          await seedNativeContent(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            requestId: malformedRequest.requestId,
          });
          const malformedCandidates = await observedCandidates.call(
            runtime.database,
            "expired_execution",
            20,
          );
          const malformedObservation = malformedCandidates.find(
            (candidate) => candidate.requestId === malformedRequest.requestId,
          );
          if (!malformedObservation)
            throw new Error("Malformed-observation candidate was not discovered.");
          const malformedBefore = await nativeContentSnapshot(
            observerClient,
            fixture.workspaceId,
            [malformedRequest.requestId],
          );
          const incompleteObservation = { ...malformedObservation };
          Reflect.deleteProperty(incompleteObservation, "updatedAt");
          await expect(
            Reflect.apply(guardedRecovery, runtime.database, [incompleteObservation]),
          ).resolves.toBe("stale");
          expect(
            await nativeContentSnapshot(observerClient, fixture.workspaceId, [
              malformedRequest.requestId,
            ]),
          ).toEqual(malformedBefore);

          const missingAttempt = await seedNativeCandidate(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            phase: "dispatch_possible",
          });
          await seedNativeContent(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            requestId: missingAttempt.requestId,
          });
          const missingAttemptCandidates = await observedCandidates.call(
            runtime.database,
            "expired_execution",
            20,
          );
          const missingAttemptObservation = missingAttemptCandidates.find(
            (candidate) => candidate.requestId === missingAttempt.requestId,
          );
          if (!missingAttemptObservation)
            throw new Error("Missing-attempt candidate was not discovered.");
          const missingAttemptRequestBefore = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${missingAttempt.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          await observerClient.unsafe(
            `DELETE FROM planning_request_attempts WHERE id=$1 AND workspace_id=$2`,
            [missingAttempt.attemptId, fixture.workspaceId],
          );
          const missingAttemptBefore = await nativeContentSnapshot(
            observerClient,
            fixture.workspaceId,
            [missingAttempt.requestId],
          );
          await expect(
            guardedRecovery.call(runtime.database, missingAttemptObservation),
          ).resolves.toBe("stale");
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${missingAttempt.requestId}
                 AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual(missingAttemptRequestBefore);
          expect(
            await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE id=${missingAttempt.attemptId}
                 AND workspace_id=${fixture.workspaceId}`,
          ).toEqual([]);
          expect(
            await nativeContentSnapshot(observerClient, fixture.workspaceId, [
              missingAttempt.requestId,
            ]),
          ).toEqual(missingAttemptBefore);

          process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
          const wrongPurposeCapability = serviceCapabilityForCli("creative.jobs.run");
          const wrongPurposeRuntime = createPlanningRelayRuntime(wrongPurposeCapability);
          const applicationBegin = vi.spyOn(applicationClient, "begin");
          await expect(
            wrongPurposeRuntime.database.recoverRevokedExpiredExecution?.(
              malformedObservation,
            ),
          ).rejects.toMatchObject({ code: "FORBIDDEN" });
          expect(applicationBegin).not.toHaveBeenCalled();
          applicationBegin.mockRestore();
          process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
        } finally {
          const cleanupFailures: string[] = [];
          deadlineGuard.phase = "cleanup";
          deadlineGuard.cleanupDeadline = Math.min(
            deadlineGuard.cleanupDeadline,
            Date.now() + 20_000,
          );
          try {
            releaseWorkspaceLock?.();
          } catch {
            cleanupFailures.push("workspace release signal");
          }
          try {
            let cancellationTasks: Promise<boolean>[] = [];
            if (Date.now() >= deadlineGuard.cleanupDeadline) {
              cleanupFailures.push("shared cleanup deadline expired before cancellation");
            } else {
              cancellationTasks = [...ownedWaiters.values()].map((identity) =>
                registerOwned(
                  (async () => {
                    if (!observerClient)
                      throw new Error("Owned observer client is unavailable for cancellation.");
                    const rows = await observerClient<{ cancelled: boolean }[]>`
                      SELECT pg_cancel_backend(a.pid) AS cancelled
                        FROM pg_stat_activity a
                       WHERE a.pid=${identity.pid}
                         AND a.backend_start::text=${identity.backend_start}
                         AND a.datid=${identity.datid}::oid
                         AND a.datname=${identity.datname}
                         AND a.usename=${identity.usename}
                         AND a.state='active'`;
                    return rows.length === 0 || rows.every((row) => row.cancelled);
                  })(),
                ),
              );
              const cancellationDeadline = Math.min(
                deadlineGuard.cleanupDeadline,
                Date.now() + 5_000,
              );
              try {
                await awaitBeforeDeadline(
                  Promise.allSettled(cancellationTasks),
                  cancellationDeadline,
                  "owned waiter cancellation",
                );
              } catch {
                cleanupFailures.push("owned waiter cancellation acknowledgement timed out");
              }
            }
            const closeTasks: Promise<unknown>[] = [];
            for (const client of [
              observerClient,
              blockerClient,
              applicationClient,
              ddlClient,
            ]) {
              if (!client) continue;
              if (Date.now() >= deadlineGuard.cleanupDeadline) {
                cleanupFailures.push("shared cleanup deadline expired before client close");
                break;
              }
              const closeTimeoutSeconds = Math.max(
                1,
                Math.min(
                  5,
                  Math.ceil((deadlineGuard.cleanupDeadline - Date.now()) / 1_000),
                ),
              );
              closeTasks.push(
                registerOwned(
                  Promise.resolve().then(() =>
                    client.end({ timeout: closeTimeoutSeconds }),
                  ),
                ),
              );
            }
            if (closeTasks.length === 0)
              cleanupFailures.push("no owned client close could start within the deadline");
            const pendingAcknowledgements = [
              ...ownedAcknowledgements,
              ...cancellationTasks,
              ...closeTasks,
            ];
            const allAcknowledgements = Promise.allSettled(pendingAcknowledgements);
            await awaitBeforeDeadline(
              allAcknowledgements,
              deadlineGuard.cleanupDeadline,
              "owned operation, cancellation, and close acknowledgements",
            );
            const cancellationResults = await Promise.allSettled(cancellationTasks);
            for (const [index, result] of cancellationResults.entries()) {
              if (result.status === "rejected")
                cleanupFailures.push(`owned waiter cancellation ${index + 1}`);
              else if (!result.value)
                cleanupFailures.push(`owned waiter cancellation acknowledgement ${index + 1}`);
            }
            const closeResults = await Promise.allSettled(closeTasks);
            for (const [index, result] of closeResults.entries())
              if (result.status === "rejected")
                cleanupFailures.push(`owned client close acknowledgement ${index + 1}`);
          } catch {
            cleanupFailures.push("bounded cancellation, drain, and close attempt");
          } finally {
            dbHarness.database = null;
            try {
              restoreNetworkGuards();
            } catch {
              cleanupFailures.push("network guard restoration");
            }
          }
          if (cleanupFailures.length > 0)
            throw new Error(
              `Native fixture cleanup was incomplete: ${cleanupFailures.join(", ")}.`,
            );
        }
      },
      45_000,
    );
  },
);
