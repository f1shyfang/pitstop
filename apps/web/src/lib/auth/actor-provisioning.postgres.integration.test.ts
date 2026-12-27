import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import dns from "node:dns";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST as bootstrapPost } from "@/app/api/identity/bootstrap/route";
import { POST as retiredUsersPost } from "@/app/api/users/route";
import { IdentityError } from "@/lib/api/errors";
import { provisionActor, requireActor } from "@/lib/auth/actor";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import {
  captureFixtureOutcome,
  finishFixtureOutcome,
} from "@/test/fixture-outcome";

type Session = { userId: string | null; sessionId: string | null };
type ClerkProfile = {
  id: string;
  emailAddresses: Array<{
    id: string;
    emailAddress: string;
    verification?: { status: string } | null;
  }>;
  primaryEmailAddressId: string | null;
  firstName?: string | null;
  lastName?: string | null;
  imageUrl?: string | null;
};
type Invocation = {
  db?: AppDb;
  session?: Session;
  profile?: ClerkProfile | null;
  currentUserCalls?: number;
};

const { invocation } = vi.hoisted(() => {
  const AsyncLocalStorageClass = process.getBuiltinModule("node:async_hooks")
    .AsyncLocalStorage as typeof import("node:async_hooks").AsyncLocalStorage;
  return { invocation: new AsyncLocalStorageClass<Invocation>() };
});

vi.mock("@clerk/nextjs/server", () => ({
  auth: async () =>
    invocation.getStore()?.session ?? { userId: null, sessionId: null },
  currentUser: async () => {
    const current = invocation.getStore();
    if (current) current.currentUserCalls = (current.currentUserCalls ?? 0) + 1;
    return current?.profile ?? null;
  },
}));

vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () => {
      const db = invocation.getStore()?.db;
      if (!db)
        throw new Error("Identity fixture has no invocation-scoped AppDb.");
      return db;
    },
  };
});

type NativeAuthority = {
  version: 1;
  reviewHead: string;
  fixtureSha256: string;
  issuedAt: string;
  workDeadline: string;
  cleanupDeadline: string;
  expiresAt: string;
  conditionalSuccessTeardown: boolean;
  pins: {
    repositorySha256: string;
    dependencyRoots: Array<{ path: string; sha256: string; files: number }>;
    tools: {
      node: { path: string; realPath: string; sha256: string; version: string };
      pnpm: { path: string; realPath: string; sha256: string; version: string };
    };
  };
  identity: {
    dbname: string;
    positiveOid: number;
    serverCIDRraw: string;
    serverPort: number;
    serverVersion: string;
    postmaster: string;
    currentUser: string;
    sessionUser: string;
    owner: string;
    migrationSha256: Record<string, string>;
  };
};
type OwnedBackend = {
  pid: number;
  backendStart: string;
  applicationName: string;
};
type TrackedProvision = {
  promise: ReturnType<typeof provisionActor>;
  settled: boolean;
  failure?: unknown;
  acknowledgement: Promise<void>;
};
type BoundedNativeWork = { promise: Promise<unknown>; settled: boolean };

const DB_ENV = "SLOWLANE_TEST_IDENTITY_ACTOR_PROVISIONING_DATABASE_URL";
const AUTHORITY_ENV =
  "SLOWLANE_TEST_IDENTITY_ACTOR_PROVISIONING_ROOT_AUTHORITY";
const TARGET_DATABASE = "slowlane_test_identity_actor_provisioning_20261027";
const APP_ORIGIN = "http://127.0.0.1:3200";
const SUBJECT_A = "fixture_identity_actor_subject_a";
const SUBJECT_B = "fixture_identity_actor_subject_b";
const LEGACY_ONE = "50000000-0000-4000-8000-000000000001";
const LEGACY_TWO = "50000000-0000-4000-8000-000000000002";
const MIGRATIONS = [
  "0000_create_users.sql",
  "0001_sudden_salo.sql",
  "0002_identity_foundation.sql",
] as const;
const CANONICAL_MIGRATION_SHA256: Record<(typeof MIGRATIONS)[number], string> =
  {
    "0000_create_users.sql":
      "f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f",
    "0001_sudden_salo.sql":
      "7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070",
    "0002_identity_foundation.sql":
      "cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e",
  };
const fixturePath = fileURLToPath(import.meta.url);
const fixtureSha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
let preflightDeadline = Number.POSITIVE_INFINITY;
let rootWorkDeadline = Number.POSITIVE_INFINITY;
let nativeWorkDeadline = Number.POSITIVE_INFINITY;
const outstandingNativeWork = new Set<BoundedNativeWork>();
let abortNativeWork: (() => Promise<unknown>) | undefined;
let nativeCleanupDeadline: number | undefined;
const nativeCleanupFailures: unknown[] = [];

function ensurePreflight(): void {
  if (Date.now() >= preflightDeadline || Date.now() >= rootWorkDeadline)
    throw new Error(
      "HOLD: source or target preflight exceeded its 22-second bound.",
    );
}

function acquireAfterPreflight<T>(label: string, acquire: () => T): T {
  ensurePreflight();
  assertBefore(rootWorkDeadline, label);
  return acquire();
}

function assertBefore(deadline: number, label: string): void {
  if (Date.now() >= deadline)
    throw new Error(`HOLD: ${label} exceeded its absolute deadline.`);
}

function latchNativeCleanupDeadline(
  rootCleanupDeadline: number,
  rootExpiry: number,
): number {
  nativeCleanupDeadline = selectNativeCleanupDeadline(
    nativeCleanupDeadline,
    Date.now(),
    rootCleanupDeadline,
    rootExpiry,
  );
  return nativeCleanupDeadline;
}

function selectNativeCleanupDeadline(
  existing: number | undefined,
  startedAt: number,
  rootCleanupDeadline: number,
  rootExpiry: number,
): number {
  return (
    existing ?? Math.min(startedAt + 20_000, rootCleanupDeadline, rootExpiry)
  );
}

function startOwnedClientShutdown(
  clients: Array<ReturnType<typeof postgres>>,
  deadline: number,
  label: string,
): Promise<PromiseSettledResult<void>[]> {
  const endings: Promise<void>[] = [];
  for (const client of clients) {
    try {
      assertBefore(deadline, `${label} client.end`);
      endings.push(client.end({ timeout: 5 }));
    } catch (error) {
      nativeCleanupFailures.push(error);
    }
  }
  return Promise.allSettled(endings);
}

function boundedNativePromise<T>(
  original: Promise<T>,
  label: string,
): Promise<T> {
  assertBefore(nativeWorkDeadline, label);
  const tracked: BoundedNativeWork = { promise: original, settled: false };
  outstandingNativeWork.add(tracked);
  void original.then(
    () => {
      tracked.settled = true;
      outstandingNativeWork.delete(tracked);
    },
    () => {
      tracked.settled = true;
      outstandingNativeWork.delete(tracked);
    },
  );
  const remaining = Math.max(1, nativeWorkDeadline - Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      try {
        const cleanup = abortNativeWork?.();
        if (cleanup)
          void cleanup.catch((error) => {
            nativeCleanupFailures.push(error);
          });
      } catch (error) {
        nativeCleanupFailures.push(error);
      }
      reject(
        new Error(`HOLD: ${label} reached the absolute native work deadline.`),
      );
    }, remaining);
  });
  return Promise.race([original, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function promiseFromStartedResult(result: unknown): Promise<unknown> | null {
  if (!result || (typeof result !== "object" && typeof result !== "function"))
    return null;
  if (result instanceof Promise) {
    return new Promise((resolvePromise, rejectPromise) => {
      Promise.prototype.then.call(result, resolvePromise, rejectPromise);
    });
  }
  const then = Reflect.get(result, "then", result);
  if (typeof then !== "function") return null;
  return new Promise((resolvePromise, rejectPromise) => {
    Reflect.apply(then, result, [resolvePromise, rejectPromise]);
  });
}

function boundedSqlClient<T extends (...args: any[]) => any>(
  client: T,
  label: string,
): T {
  const wrapResult = (result: unknown, operation: string): unknown => {
    if (!result || (typeof result !== "object" && typeof result !== "function"))
      return result;
    return new Proxy(result as object, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (typeof value === "function") {
          return (...args: unknown[]) => {
            assertBefore(
              nativeWorkDeadline,
              `${label} ${operation}.${String(key)} dispatch`,
            );
            if (key === "then") {
              const original = new Promise<unknown>(
                (resolvePromise, rejectPromise) => {
                  Reflect.apply(value, target, [resolvePromise, rejectPromise]);
                },
              );
              return boundedNativePromise(
                original,
                `${label} ${operation}.then`,
              ).then(
                args[0] as ((value: unknown) => unknown) | undefined,
                args[1] as ((reason: unknown) => unknown) | undefined,
              );
            }
            const result = Reflect.apply(value, target, args);
            const started = new Set([
              "catch",
              "finally",
              "execute",
              "forEach",
              "handle",
              "readable",
              "writable",
            ]);
            if (started.has(String(key))) {
              const original = promiseFromStartedResult(result);
              if (original)
                return boundedNativePromise(
                  original,
                  `${label} ${operation}.${String(key)}`,
                );
            }
            return wrapResult(result, `${operation}.${String(key)}`);
          };
        }
        return value;
      },
    });
  };
  return new Proxy(client, {
    apply(target, thisArg, args) {
      assertBefore(nativeWorkDeadline, `${label} query dispatch`);
      return wrapResult(Reflect.apply(target, thisArg, args), "query");
    },
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (key === "end" && typeof value === "function")
        return value.bind(target);
      if (typeof value === "function") {
        return (...args: unknown[]) => {
          assertBefore(nativeWorkDeadline, `${label} ${String(key)} dispatch`);
          const callArgs =
            key === "begin"
              ? args.map((arg) =>
                  typeof arg === "function"
                    ? (transactionClient: unknown) =>
                        Reflect.apply(arg, undefined, [
                          boundedSqlClient(
                            transactionClient as T,
                            `${label} transaction`,
                          ),
                        ])
                    : arg,
                )
              : args;
          const result = Reflect.apply(value, target, callArgs);
          if (key === "begin") {
            const original = promiseFromStartedResult(result);
            if (original)
              return boundedNativePromise(original, `${label} begin`);
          }
          return wrapResult(result, String(key));
        };
      }
      return value;
    },
  }) as T;
}

function authorityFrom(
  url: string | undefined,
  raw: string | undefined,
):
  | { kind: "absent" }
  | { kind: "ready"; url: string; authority: NativeAuthority }
  | { kind: "invalid"; reason: string } {
  if (url === undefined && raw === undefined) return { kind: "absent" };
  if (!url || !raw)
    return {
      kind: "invalid",
      reason: "Root database URL and authority must be supplied together.",
    };
  let authority: NativeAuthority;
  try {
    authority = JSON.parse(raw) as NativeAuthority;
  } catch {
    return { kind: "invalid", reason: "Root authority JSON is malformed." };
  }
  return { kind: "ready", url, authority };
}

const envAuthority = authorityFrom(
  process.env[DB_ENV],
  process.env[AUTHORITY_ENV],
);
if (envAuthority.kind === "invalid") throw new Error(envAuthority.reason);

function runAs<T>(
  db: AppDb,
  session: Session,
  profile: ClerkProfile | null,
  task: () => Promise<T>,
): Promise<T> {
  assertBefore(nativeWorkDeadline, "identity application invocation dispatch");
  return boundedNativePromise(
    invocation.run({ db, session, profile }, task),
    "identity application invocation",
  );
}

function withinDeadline<T>(
  promise: Promise<T>,
  deadline: number,
  label: string,
): Promise<T> {
  assertBefore(deadline, `${label} start`);
  const remaining = Math.max(1, deadline - Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`HOLD: ${label} exceeded its absolute deadline.`)),
      remaining,
    );
  });
  return Promise.race([promise, expired]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function profile(
  id: string,
  addresses: ClerkProfile["emailAddresses"] = [],
  primaryEmailAddressId: string | null = null,
  extra: Partial<
    Pick<ClerkProfile, "firstName" | "lastName" | "imageUrl">
  > = {},
): ClerkProfile {
  return { id, emailAddresses: addresses, primaryEmailAddressId, ...extra };
}

function validSession(userId: string): Session {
  return { userId, sessionId: `session_${userId}` };
}

function routeRequest(path: string, body = "{}") {
  return new Request(`${APP_ORIGIN}${path}`, {
    method: "POST",
    headers: {
      origin: APP_ORIGIN,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body,
  });
}

function parseTargetUrl(raw: string): URL {
  const url = new URL(raw);
  if (
    url.protocol !== "postgres:" ||
    url.hostname !== "127.0.0.1" ||
    url.port !== "55432" ||
    url.pathname !== `/${TARGET_DATABASE}` ||
    url.username !== "slowlane_test" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  )
    throw new Error(
      "Native identity target must be the exact credential-free local database URL.",
    );
  return url;
}

function assertAuthorityShape(authority: NativeAuthority): void {
  if (authority.version !== 1)
    throw new Error("Unsupported native authority version.");
  if (
    !/^[a-f0-9]{40}$/.test(authority.reviewHead) ||
    !/^[a-f0-9]{64}$/.test(authority.fixtureSha256)
  )
    throw new Error("Root authority has an invalid source pin.");
  if (
    !Number.isSafeInteger(authority.identity?.positiveOid) ||
    authority.identity.positiveOid <= 0
  )
    throw new Error("Root authority requires a positive database OID.");
  if (
    authority.identity.dbname !== TARGET_DATABASE ||
    !isRawIPv4ServerCIDR(authority.identity.serverCIDRraw) ||
    !Number.isInteger(authority.identity.serverPort) ||
    authority.identity.serverPort < 1 ||
    authority.identity.serverPort > 65535 ||
    authority.identity.serverVersion !== "180006" ||
    authority.identity.currentUser !== "slowlane_test" ||
    authority.identity.sessionUser !== "slowlane_test" ||
    authority.identity.owner !== "slowlane_test"
  )
    throw new Error(
      "Root authority does not describe the exact isolated PostgreSQL target.",
    );
  for (const key of [
    "issuedAt",
    "workDeadline",
    "cleanupDeadline",
    "expiresAt",
  ] as const) {
    if (!Number.isFinite(Date.parse(authority[key])))
      throw new Error(`Root authority has an invalid ${key}.`);
  }
  if (
    Date.parse(authority.issuedAt) >= Date.parse(authority.workDeadline) ||
    Date.parse(authority.workDeadline) >
      Date.parse(authority.cleanupDeadline) ||
    Date.parse(authority.cleanupDeadline) > Date.parse(authority.expiresAt)
  )
    throw new Error("Root authority deadlines are not ordered.");
  if (
    !/^[a-f0-9]{64}$/.test(authority.pins?.repositorySha256 ?? "") ||
    !authority.pins.tools?.node ||
    !authority.pins.tools?.pnpm
  )
    throw new Error("Root authority is missing source or tool pins.");
  if (
    !Array.isArray(authority.pins.dependencyRoots) ||
    authority.pins.dependencyRoots.length === 0
  )
    throw new Error(
      "Root authority is missing the complete installed dependency closure.",
    );
  const dependencyPaths = new Set<string>();
  for (const dependency of authority.pins.dependencyRoots) {
    if (
      !dependency ||
      !dependency.path.startsWith("/") ||
      !/^[a-f0-9]{64}$/.test(dependency.sha256) ||
      !Number.isSafeInteger(dependency.files) ||
      dependency.files <= 0 ||
      dependencyPaths.has(dependency.path)
    )
      throw new Error("Root dependency closure is incomplete or malformed.");
    dependencyPaths.add(dependency.path);
  }
  for (const tool of [authority.pins.tools.node, authority.pins.tools.pnpm]) {
    if (
      !tool.path.startsWith("/") ||
      !tool.realPath.startsWith("/") ||
      !/^[a-f0-9]{64}$/.test(tool.sha256) ||
      !tool.version
    )
      throw new Error("Root tool path/version/hash pin is incomplete.");
  }
  for (const migration of MIGRATIONS) {
    if (
      authority.identity.migrationSha256?.[migration] !==
      CANONICAL_MIGRATION_SHA256[migration]
    )
      throw new Error(
        `Root authority is missing the canonical ${migration} hash.`,
      );
  }
  if (authority.conditionalSuccessTeardown !== true)
    throw new Error(
      "Root authority has not granted conditional fixture teardown.",
    );
}

function isRawIPv4ServerCIDR(value: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/32$/.exec(value);
  return Boolean(
    match && match.slice(1).every((octet) => Number(octet) <= 255),
  );
}

function offlineAuthority(
  serverCIDRraw: string,
  serverPort: number,
): NativeAuthority {
  return {
    version: 1,
    reviewHead: "a".repeat(40),
    fixtureSha256: "b".repeat(64),
    issuedAt: "2026-10-28T07:00:00.000Z",
    workDeadline: "2026-10-28T07:02:00.000Z",
    cleanupDeadline: "2026-10-28T07:02:20.000Z",
    expiresAt: "2026-10-28T07:03:00.000Z",
    conditionalSuccessTeardown: true,
    pins: {
      repositorySha256: "c".repeat(64),
      dependencyRoots: [
        { path: "/tmp/fixture-dependencies", sha256: "d".repeat(64), files: 1 },
      ],
      tools: {
        node: {
          path: "/tmp/node",
          realPath: "/tmp/node",
          sha256: "e".repeat(64),
          version: "v24.22.1",
        },
        pnpm: {
          path: "/tmp/pnpm",
          realPath: "/tmp/pnpm",
          sha256: "f".repeat(64),
          version: "12.14.0",
        },
      },
    },
    identity: {
      dbname: TARGET_DATABASE,
      positiveOid: 12345,
      serverCIDRraw,
      serverPort,
      serverVersion: "180006",
      postmaster: "2026-10-28 07:29:37.219887+00",
      currentUser: "slowlane_test",
      sessionUser: "slowlane_test",
      owner: "slowlane_test",
      migrationSha256: CANONICAL_MIGRATION_SHA256,
    },
  };
}

const pure = describe("actor provisioning fixture authority guards", () => {
  it("accepts only the exact literal local target and rejects credential or query overrides", () => {
    expect(
      parseTargetUrl(
        `postgres://slowlane_test@127.0.0.1:55432/${TARGET_DATABASE}`,
      ).pathname,
    ).toBe(`/${TARGET_DATABASE}`);
    for (const invalid of [
      `postgres://slowlane_test:secret@127.0.0.1:55432/${TARGET_DATABASE}`,
      `postgres://slowlane_test@localhost:55432/${TARGET_DATABASE}`,
      `postgres://slowlane_test@127.0.0.1:5432/${TARGET_DATABASE}`,
      `postgres://slowlane_test@127.0.0.1:55432/${TARGET_DATABASE}?sslmode=require`,
      `postgres://slowlane_test@127.0.0.1:55432/${TARGET_DATABASE}#other`,
      "postgres://slowlane_test@127.0.0.1:55432/slowlane_master_test_20261026",
    ])
      expect(() => parseTargetUrl(invalid)).toThrow();
  });

  it("fails closed for partial root authority and keeps missing authority visibly skipped", () => {
    expect(authorityFrom(undefined, undefined)).toEqual({ kind: "absent" });
    expect(authorityFrom("postgres://test", undefined)).toMatchObject({
      kind: "invalid",
    });
    expect(authorityFrom(undefined, "{} ")).toMatchObject({ kind: "invalid" });
    expect(authorityFrom("postgres://test", "{")).toMatchObject({
      kind: "invalid",
    });
  });

  it("keeps client endpoint and attested PostgreSQL server address as separate authority fields", () => {
    const clientEndpoint = parseTargetUrl(
      `postgres://slowlane_test@127.0.0.1:55432/${TARGET_DATABASE}`,
    );
    expect(clientEndpoint.hostname).toBe("127.0.0.1");
    const authority = offlineAuthority("172.17.0.2/32", 5432);
    expect(() => assertAuthorityShape(authority)).not.toThrow();
    authority.identity.serverCIDRraw = "10.24.8.9/32";
    expect(() => assertAuthorityShape(authority)).not.toThrow();
    expect(() =>
      assertServerIdentity("172.17.0.2/32", 5432, {
        serverCIDRraw: "172.17.0.3/32",
        serverPort: 5432,
      }),
    ).toThrow();
    expect(() =>
      assertServerIdentity("172.17.0.2/32", 5432, {
        serverCIDRraw: "172.17.0.2/32",
        serverPort: 55432,
      }),
    ).toThrow();
    expect(() =>
      assertServerIdentity("172.17.0.2/32", 5432, {
        serverCIDRraw: "172.17.0.2/32",
        serverPort: 5432,
      }),
    ).not.toThrow();
  });

  it("finds pnpm's bundle manifest at the package root for both pinned layouts", () => {
    expect(
      pnpmPackageManifestPath(
        "/workspace/slowlane-toolchain/node_modules/pnpm/bin/pnpm.cjs",
      ),
    ).toBe("/workspace/slowlane-toolchain/node_modules/pnpm/package.json");
    expect(
      pnpmPackageManifestPath(
        "/workspace/slowlane-toolchain/node_modules/pnpm/pnpm",
      ),
    ).toBe("/workspace/slowlane-toolchain/node_modules/pnpm/package.json");
  });

  it("recognizes only the genuine current pnpm native package layout", () => {
    const packageName = `@pnpm/exe.${process.platform}-${process.arch}`;
    const binaryName = process.platform === "win32" ? "pnpm.exe" : "pnpm";
    const path = `/toolchain/node_modules/${packageName}/${binaryName}`;
    const manifest: PnpmPackageManifest = {
      name: packageName,
      os: [process.platform],
      cpu: [process.arch],
      ...(process.platform === "linux" ? { libc: ["glibc"] } : {}),
      publishConfig: { executableFiles: [`./${binaryName}`] },
    };
    expect(matchesPnpmPackageLayout(path, manifest)).toBe(true);
    expect(
      matchesPnpmPackageLayout(path, { ...manifest, name: "untrusted-pnpm" }),
    ).toBe(false);
    expect(
      matchesPnpmPackageLayout(path, {
        ...manifest,
        cpu: ["wrong-architecture"],
      }),
    ).toBe(false);
    expect(
      matchesPnpmPackageLayout(path, { ...manifest, os: ["wrong-platform"] }),
    ).toBe(false);
    expect(
      matchesPnpmPackageLayout(path, {
        ...manifest,
        publishConfig: { executableFiles: [] },
      }),
    ).toBe(false);
    expect(matchesPnpmPackageLayout(`${path}.other`, manifest)).toBe(false);
    expect(matchesPnpmPackageLayout(path, { name: packageName })).toBe(false);
    expect(
      matchesPnpmPackageLayout("/toolchain/node_modules/pnpm/bin/pnpm.cjs", {
        name: "pnpm",
      }),
    ).toBe(true);
    expect(
      matchesPnpmPackageLayout("/toolchain/node_modules/pnpm/pnpm", {
        name: "pnpm",
      }),
    ).toBe(true);
    expect(
      matchesPnpmPackageLayout("/toolchain/node_modules/other/pnpm", {
        name: "pnpm",
      }),
    ).toBe(false);
    if (process.platform === "linux") {
      const musl = { ...manifest, name: `${packageName}-musl`, libc: ["musl"] };
      expect(
        matchesPnpmPackageLayout(
          `/toolchain/node_modules/${packageName}-musl/pnpm`,
          musl,
        ),
      ).toBe(true);
      expect(
        matchesPnpmPackageLayout(path, { ...manifest, libc: ["unknown-libc"] }),
      ).toBe(false);
    }
  });

  it("checks Corepack's native pnpm against the package, path, version and byte pins", async () => {
    const root = mkdtempSync(join(tmpdir(), "identity-corepack-"));
    try {
      const version = "12.14.0";
      const directory = join(root, "v1", "pnpm", version);
      mkdirSync(directory, { recursive: true });
      const binary =
        process.platform === "win32" ? "pnpm-native.exe" : "pnpm-native";
      const path = join(directory, binary);
      const manifest = {
        name: "pnpm",
        version,
        bin: { pnpm: "pnpm" },
        optionalDependencies: {
          [`@pnpm/exe.${process.platform}-${process.arch}`]: version,
        },
      };
      writeFileSync(join(directory, "package.json"), JSON.stringify(manifest));
      writeFileSync(path, "pinned bytes");
      const tool = {
        path,
        realPath: realpathSync(path),
        version,
        sha256: fixtureSha256(readFileSync(path)),
      };
      await verifyPnpmTool(tool);
      expect(matchesPnpmPackageLayout(join(root, binary), manifest)).toBe(
        false,
      );
      expect(
        matchesPnpmPackageLayout(path, { ...manifest, name: "other" }),
      ).toBe(false);
      expect(
        matchesPnpmPackageLayout(path, { ...manifest, version: "0.0.0" }),
      ).toBe(false);
      expect(
        matchesPnpmPackageLayout(path, {
          ...manifest,
          optionalDependencies: {},
        }),
      ).toBe(false);
      await expect(
        verifyPnpmTool({ ...tool, version: "0.0.0" }),
      ).rejects.toThrow(/root tool authority/);
      await expect(verifyPnpmTool({ ...tool, realPath: root })).rejects.toThrow(
        /root tool authority/,
      );
      writeFileSync(path, "replacement bytes");
      await expect(verifyPnpmTool(tool)).rejects.toThrow(/root tool authority/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("pins the actual bytes of every canonical identity migration", async () => {
    for (const migration of MIGRATIONS) {
      const bytes = await readFile(
        new URL(`../../../drizzle/${migration}`, import.meta.url),
      );
      expect(fixtureSha256(bytes), migration).toBe(
        CANONICAL_MIGRATION_SHA256[migration],
      );
    }
  });

  it("preserves symlink target bytes and first-visited directory paths in the tree digest", () => {
    const root = mkdtempSync(join(tmpdir(), "identity-actor-tree-digest-"));
    try {
      mkdirSync(join(root, "nested"));
      writeFileSync(join(root, "nested", "value.txt"), "nested-content");
      writeFileSync(join(root, "z-target.txt"), "file-content");
      symlinkSync("nested", join(root, "a-dir-link"), "dir");
      symlinkSync("nested", join(root, "b-dir-alias"), "dir");
      symlinkSync("z-target.txt", join(root, "c-file-link"), "file");
      const records: Array<[string, string]> = [
        ["@root", fixtureSha256(Buffer.from(realpathSync(root)))],
        ["a-dir-link", fixtureSha256(Buffer.from("symlink\0nested"))],
        ["a-dir-link/value.txt", fixtureSha256(Buffer.from("nested-content"))],
        ["b-dir-alias", fixtureSha256(Buffer.from("symlink\0nested"))],
        ["c-file-link", fixtureSha256(Buffer.from("symlink\0z-target.txt"))],
        ["c-file-link/@target", fixtureSha256(Buffer.from("file-content"))],
        ["z-target.txt", fixtureSha256(Buffer.from("file-content"))],
      ];
      records.sort(([left], [right]) => left.localeCompare(right));
      const expected = createHash("sha256");
      for (const [path, digest] of records)
        expected.update(`${path}\0${digest}\n`);
      expect(hashTree(root, Date.now() + 5_000)).toEqual({
        sha256: expected.digest("hex"),
        files: records.length,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reads fresh bytes through deep directory aliases without replaying the symlink chain", () => {
    const root = mkdtempSync(join(tmpdir(), "identity-deep-tree-"));
    try {
      const dirs = Array.from({ length: 48 }, (_, i) =>
        join(root, String(i).padStart(2, "0")),
      );
      for (const dir of dirs) mkdirSync(dir);
      for (const [i, dir] of dirs.entries())
        symlinkSync(dirs[(i + 1) % dirs.length], join(dir, "next"), "dir");
      const file = join(dirs[dirs.length - 1], "payload");
      const bytes = Buffer.alloc(2 * 1024 * 1024 + 1, 1);
      writeFileSync(file, bytes);
      expect(fileHasher(() => {})(file, bytes.length)).toBe(
        fixtureSha256(bytes),
      );
      const before = hashTree(root, Date.now() + 5_000);
      expect(before.files).toBe(dirs.length + 2);
      bytes[bytes.length - 1] = 2;
      writeFileSync(file, bytes);
      expect(hashTree(root, Date.now() + 5_000).sha256).not.toBe(before.sha256);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("holds expired dependency preflight before any socket acquisition", () => {
    const previousPreflight = preflightDeadline;
    const previousRootDeadline = rootWorkDeadline;
    const socketConnect = vi
      .spyOn(net.Socket.prototype, "connect")
      .mockImplementation(() => {
        throw new Error("offline control observed a forbidden socket attempt");
      });
    preflightDeadline = Date.now() - 1;
    rootWorkDeadline = Date.now() + 22_000;
    try {
      const repositoryRoot = execFileSync(
        "git",
        ["-C", dirname(fixturePath), "rev-parse", "--show-toplevel"],
        { encoding: "utf8" },
      ).trim();
      expect(() =>
        hashTree(join(repositoryRoot, "node_modules"), preflightDeadline),
      ).toThrow(/closure scan exceeded/);
      expect(() =>
        acquireAfterPreflight("offline socket acquisition", () => {
          const socket = new net.Socket();
          return socket.connect({ host: "127.0.0.1", port: 55432 });
        }),
      ).toThrow(/preflight exceeded/);
      expect(socketConnect).not.toHaveBeenCalled();
    } finally {
      socketConnect.mockRestore();
      preflightDeadline = previousPreflight;
      rootWorkDeadline = previousRootDeadline;
    }
  });

  it("restores APP_ORIGIN only after a captured descriptor was changed", () => {
    const prior = {
      configurable: true,
      enumerable: false,
      writable: true,
      value: "http://existing.test",
    };
    expect(originRestorePlan(undefined, false)).toEqual({ action: "none" });
    expect(originRestorePlan(prior, false)).toEqual({ action: "none" });
    expect(originRestorePlan(prior, true)).toEqual({
      action: "restore",
      descriptor: prior,
    });
  });

  it("detects any changed field or identity claim in complete legacy row images", () => {
    const before = [
      {
        id: LEGACY_ONE,
        email: "legacy-contact@example.test",
        created_at: new Date("2020-01-02T03:04:05Z"),
        updated_at: new Date("2020-01-02T03:04:05Z"),
        clerk_user_id: null,
        display_name: null,
        image_url: null,
        profile_synced_at: null,
      },
    ];
    const separatelyReadRow = {
      ...before[0],
      created_at: new Date(before[0].created_at.getTime()),
      updated_at: new Date(before[0].updated_at.getTime()),
    };
    expect(legacyRowsUnchanged(before, [separatelyReadRow])).toBe(true);
    expect(
      legacyRowsUnchanged(before, [{ ...before[0], clerk_user_id: "claimed" }]),
    ).toBe(false);
    expect(
      legacyRowsUnchanged(before, [
        { ...before[0], email: "changed@example.test" },
      ]),
    ).toBe(false);
    expect(
      legacyRowsUnchanged(before, [
        { ...separatelyReadRow, updated_at: new Date("2020-01-02T03:04:06Z") },
      ]),
    ).toBe(false);
    expect(legacyRowsUnchanged(before, [])).toBe(false);
  });

  it("blocks lazy query dispatch after the absolute deadline and bounds unresolved cleanup work", async () => {
    const priorDeadline = nativeWorkDeadline;
    const rawClient = postgres(
      `postgres://slowlane_test@127.0.0.1:55432/${TARGET_DATABASE}`,
      {
        max: 1,
        prepare: false,
        ssl: false,
        connect_timeout: 1,
      },
    );
    try {
      const client = boundedSqlClient(rawClient, "offline control");
      const lazyQuery = client`select 1`;
      nativeWorkDeadline = Date.now() - 1;
      await expect(Promise.resolve(lazyQuery)).rejects.toThrow(
        /absolute deadline/,
      );
      expect(() => lazyQuery.catch(() => {})).toThrow(/absolute deadline/);
      expect(() => lazyQuery.finally(() => {})).toThrow(/absolute deadline/);
      expect(() => lazyQuery.execute()).toThrow(/absolute deadline/);
      expect(() => lazyQuery.forEach(() => {})).toThrow(/absolute deadline/);
      expect((lazyQuery as unknown as { executed: boolean }).executed).toBe(
        false,
      );
      await expect(
        withinDeadline(
          new Promise<never>(() => {}),
          Date.now() + 5,
          "offline drain",
        ),
      ).rejects.toThrow(/absolute deadline/);
    } finally {
      nativeWorkDeadline = priorDeadline;
      await rawClient.end({ timeout: 1 });
    }
  });

  it("runs the complete pin-verification path within the unchanged 22-second preflight", async () => {
    const previousPreflight = preflightDeadline;
    const previousRootDeadline = rootWorkDeadline;
    const repositoryRoot = execFileSync(
      "git",
      ["-C", dirname(fixturePath), "rev-parse", "--show-toplevel"],
      { encoding: "utf8" },
    ).trim();
    let authority: NativeAuthority;
    if (envAuthority.kind === "ready") {
      authority = envAuthority.authority;
    } else {
      const dependencyRoots = [
        "node_modules",
        "apps/web/node_modules",
        "packages/env/node_modules",
      ].map((relative) => {
        const path = resolve(repositoryRoot, relative);
        return { path, ...hashTree(path, Date.now() + 22_000) };
      });
      const nodePath = realpathSync(process.execPath);
      const invokedPnpm = process.env.npm_execpath;
      if (!invokedPnpm)
        throw new Error(
          "Run this fixture through pnpm to verify the active toolchain.",
        );
      const pnpmPath = realpathSync(invokedPnpm);
      const pnpmManifest = JSON.parse(
        readFileSync(pnpmPackageManifestPath(pnpmPath), "utf8"),
      ) as { version: string };
      authority = {
        version: 1,
        reviewHead: execFileSync(
          "git",
          ["-C", repositoryRoot, "rev-parse", "HEAD"],
          { encoding: "utf8" },
        ).trim(),
        fixtureSha256: fixtureSha256(readFileSync(fixturePath)),
        issuedAt: new Date().toISOString(),
        workDeadline: new Date(Date.now() + 120_000).toISOString(),
        cleanupDeadline: new Date(Date.now() + 140_000).toISOString(),
        expiresAt: new Date(Date.now() + 180_000).toISOString(),
        conditionalSuccessTeardown: false,
        pins: {
          repositorySha256: trackedRepositoryHash(repositoryRoot),
          dependencyRoots,
          tools: {
            node: {
              path: process.execPath,
              realPath: nodePath,
              sha256: fixtureSha256(readFileSync(nodePath)),
              version: process.version,
            },
            pnpm: {
              path: pnpmPath,
              realPath: realpathSync(pnpmPath),
              sha256: fixtureSha256(readFileSync(pnpmPath)),
              version: pnpmManifest.version,
            },
          },
        },
        identity: {
          dbname: TARGET_DATABASE,
          positiveOid: 1,
          serverCIDRraw: "172.17.0.2/32",
          serverPort: 5432,
          serverVersion: "PostgreSQL 18.0",
          postmaster: "offline-control",
          currentUser: "slowlane_test",
          sessionUser: "slowlane_test",
          owner: "slowlane_test",
          migrationSha256: CANONICAL_MIGRATION_SHA256,
        },
      };
    }
    const stageDurations: Record<string, number> = {};
    const previousProfile = pinVerificationProfile;
    pinVerificationProfile = (stage, milliseconds) => {
      stageDurations[stage] = milliseconds;
    };
    const started = Date.now();
    const deadline = started + 22_000;
    preflightDeadline = deadline;
    rootWorkDeadline = deadline;
    try {
      await verifyCompletePins(authority);
      console.info(
        "identity full preflight stage milliseconds",
        JSON.stringify(stageDurations),
        Date.now() - started,
      );
      expect(Date.now() - started).toBeLessThan(22_000);
      expect(stageDurations).toMatchObject({
        checkout: expect.any(Number),
        repository: expect.any(Number),
        dependencies: expect.any(Number),
        tools: expect.any(Number),
      });
      expect(
        Object.values(stageDurations).reduce(
          (sum, elapsed) => sum + elapsed,
          0,
        ),
      ).toBeLessThan(22_000);
    } finally {
      preflightDeadline = previousPreflight;
      rootWorkDeadline = previousRootDeadline;
      pinVerificationProfile = previousProfile;
    }
  }, 60_000);

  it("latches one cleanup deadline and respects root cleanup and expiry bounds", () => {
    const first = selectNativeCleanupDeadline(undefined, 1000, 25_000, 30_000);
    expect(first).toBe(21_000);
    expect(selectNativeCleanupDeadline(first, 10_000, 50_000, 60_000)).toBe(
      first,
    );
    expect(selectNativeCleanupDeadline(undefined, 1000, 8_000, 30_000)).toBe(
      8_000,
    );
    expect(selectNativeCleanupDeadline(undefined, 1000, 30_000, 7_000)).toBe(
      7_000,
    );
  });
});

function assertServerIdentity(
  observedAddress: string,
  observedPort: number,
  expected: Pick<NativeAuthority["identity"], "serverCIDRraw" | "serverPort">,
): void {
  if (
    observedAddress !== expected.serverCIDRraw ||
    observedPort !== expected.serverPort
  )
    throw new Error(
      "Live PostgreSQL server address differs from root authority.",
    );
}

type PnpmPackageManifest = {
  name?: string;
  version?: string;
  bin?: { pnpm?: string };
  optionalDependencies?: Record<string, string>;
  os?: string[];
  cpu?: string[];
  libc?: string[];
  publishConfig?: { executableFiles?: string[] };
};

function matchesPnpmPackageLayout(
  executablePath: string,
  manifest: PnpmPackageManifest,
): boolean {
  const normalized = executablePath.replaceAll("\\", "/");
  if (manifest.name === "pnpm") {
    // Corepack runs bin/pnpm.mjs, which places the native executable next
    // to the wrapper manifest in the versioned cache. Pin that executable.
    const binary =
      process.platform === "win32" ? "pnpm-native.exe" : "pnpm-native";
    const target = `@pnpm/exe.${process.platform}-${process.arch}`;
    const version = manifest.version;
    if (version && normalized.endsWith(`/v1/pnpm/${version}/${binary}`))
      return (
        manifest.bin?.pnpm === "pnpm" &&
        (manifest.optionalDependencies?.[target] === version ||
          (process.platform === "linux" &&
            manifest.optionalDependencies?.[`${target}-musl`] === version))
      );
    return (
      normalized.endsWith("/pnpm/bin/pnpm.cjs") ||
      normalized.endsWith("/pnpm/pnpm") ||
      normalized.endsWith("/pnpm/pnpm.exe")
    );
  }
  if (
    process.platform === "linux" &&
    (manifest.libc?.length !== 1 ||
      !["glibc", "musl"].includes(manifest.libc[0]))
  )
    return false;
  const musl =
    process.platform === "linux" &&
    manifest.libc?.length === 1 &&
    manifest.libc[0] === "musl";
  const expectedName = `@pnpm/exe.${process.platform}-${process.arch}${musl ? "-musl" : ""}`;
  const binaryName = process.platform === "win32" ? "pnpm.exe" : "pnpm";
  return (
    manifest.name === expectedName &&
    normalized.endsWith(`/${expectedName}/${binaryName}`) &&
    manifest.os?.length === 1 &&
    manifest.os[0] === process.platform &&
    manifest.cpu?.length === 1 &&
    manifest.cpu[0] === process.arch &&
    manifest.publishConfig?.executableFiles?.includes(`./${binaryName}`) ===
      true
  );
}

function pnpmPackageManifestPath(executablePath: string): string {
  const normalized = executablePath.replaceAll("\\", "/");
  const packageRoot = normalized.endsWith("/bin/pnpm.cjs")
    ? dirname(dirname(normalized))
    : dirname(normalized);
  return join(packageRoot, "package.json");
}

function originRestorePlan(
  descriptor: PropertyDescriptor | undefined,
  changed: boolean,
): { action: "none" } | { action: "restore"; descriptor: PropertyDescriptor } {
  return changed && descriptor
    ? { action: "restore", descriptor }
    : { action: "none" };
}

function legacyRowsUnchanged(
  before: Array<Record<string, unknown>>,
  after: Array<Record<string, unknown> & { clerk_user_id?: string | null }>,
): boolean {
  if (before.length !== after.length) return false;
  return before.every(
    (row, index) =>
      after[index]?.clerk_user_id === null &&
      structurallyEqual(row, after[index]),
  );
}

function structurallyEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (left instanceof Date || right instanceof Date)
    return (
      left instanceof Date &&
      right instanceof Date &&
      left.getTime() === right.getTime()
    );
  if (Array.isArray(left) || Array.isArray(right))
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => structurallyEqual(value, right[index]))
    );
  if (!left || !right || typeof left !== "object" || typeof right !== "object")
    return false;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return (
    structurallyEqual(leftKeys, rightKeys) &&
    leftKeys.every((key) =>
      structurallyEqual(
        (left as Record<string, unknown>)[key],
        (right as Record<string, unknown>)[key],
      ),
    )
  );
}

type NetworkGuards = { restore(): void };
function installLocalOnlyNetworkGuards(): NetworkGuards {
  const descriptors: Array<{
    target: object;
    key: PropertyKey;
    descriptor?: PropertyDescriptor;
  }> = [];
  const replace = (target: object, key: PropertyKey, value: unknown) => {
    descriptors.push({
      target,
      key,
      descriptor: Object.getOwnPropertyDescriptor(target, key),
    });
    Object.defineProperty(target, key, {
      configurable: true,
      writable: true,
      value,
    });
  };
  const socketConnect = net.Socket.prototype.connect;
  replace(
    net.Socket.prototype,
    "connect",
    function (this: net.Socket, ...args: unknown[]) {
      const first = args[0];
      const options =
        typeof first === "object" && first !== null
          ? (first as {
              host?: string;
              hostname?: string;
              port?: number;
              path?: string;
            })
          : typeof first === "number"
            ? {
                port: first,
                host: typeof args[1] === "string" ? args[1] : undefined,
              }
            : null;
      const host = options?.host ?? options?.hostname;
      if (
        !options ||
        options.path ||
        host !== "127.0.0.1" ||
        options.port !== 55432
      )
        throw new Error(
          "Identity fixture blocked a non-target TCP connection.",
        );
      return Reflect.apply(
        socketConnect,
        this,
        args as Parameters<typeof socketConnect>,
      );
    },
  );
  replace(dns, "lookup", (..._args: unknown[]) => {
    throw new Error("Identity fixture blocked DNS access.");
  });
  replace(tls, "connect", (..._args: unknown[]) => {
    throw new Error("Identity fixture blocked TLS access.");
  });
  replace(globalThis, "fetch", (..._args: unknown[]) => {
    throw new Error("Identity fixture blocked HTTP access.");
  });
  return {
    restore() {
      for (const { target, key, descriptor } of descriptors.reverse()) {
        if (descriptor) Object.defineProperty(target, key, descriptor);
        else Reflect.deleteProperty(target, key);
      }
    },
  };
}

// Read every byte on each scan. A single reusable buffer keeps large tracked
// media and dependency binaries from displacing the rest of the working set.
function fileHasher(checkDeadline: () => void) {
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  return (path: string, size: number): string => {
    checkDeadline();
    if (size <= chunk.length) {
      const bytes = readFileSync(path);
      checkDeadline();
      if (bytes.length !== size)
        throw new Error("File size changed during pin verification.");
      return fixtureSha256(bytes);
    }
    const hash = createHash("sha256");
    const fd = openSync(path, "r");
    try {
      let total = 0;
      while (true) {
        checkDeadline();
        const count = readSync(fd, chunk, 0, chunk.length, null);
        checkDeadline();
        if (!count) break;
        total += count;
        if (total > size) break;
        hash.update(chunk.subarray(0, count));
      }
      if (total !== size)
        throw new Error("File size changed during pin verification.");
      return hash.digest("hex");
    } finally {
      closeSync(fd);
    }
  };
}

function hashTree(
  root: string,
  deadline = preflightDeadline,
): { sha256: string; files: number } {
  const maxRecords = 200_000;
  const maxFileBytes = 256 * 1024 * 1024;
  const checkDeadline = () => {
    if (Date.now() >= deadline || Date.now() >= rootWorkDeadline)
      throw new Error(
        "HOLD: installed dependency closure scan exceeded the bounded preflight.",
      );
  };
  const boundedSync = <T>(action: () => T): T => {
    checkDeadline();
    const result = action();
    checkDeadline();
    return result;
  };
  const rootLinkInfo = boundedSync(() => lstatSync(root));
  const rootLink = rootLinkInfo.isSymbolicLink()
    ? boundedSync(() => readlinkSync(root))
    : null;
  const rootPath = boundedSync(() => realpathSync(root));
  const visited = new Set<string>();
  const entries: Array<[string, string]> = [];
  const record = (path: string, digest: string) => {
    checkDeadline();
    entries.push([path, digest]);
    if (entries.length > maxRecords)
      throw new Error(
        "HOLD: installed dependency closure exceeded the bounded record cap.",
      );
    checkDeadline();
  };
  const hashFile = fileHasher(checkDeadline);
  function readFileDigest(resolved: string, fileSize: number): string {
    if (fileSize > maxFileBytes)
      throw new Error(
        "HOLD: dependency closure contains a file above the bounded size cap.",
      );
    return hashFile(resolved, fileSize);
  }
  function walk(current: string, relative: string): void {
    checkDeadline();
    const info = boundedSync(() => lstatSync(current));
    if (info.isSymbolicLink()) {
      const resolved = boundedSync(() => realpathSync(current));
      const target = boundedSync(() => readlinkSync(current));
      record(relative, fixtureSha256(Buffer.from(`symlink\0${target}`)));
      const targetInfo = boundedSync(() => statSync(resolved));
      if (targetInfo.isFile()) {
        record(
          `${relative}/@target`,
          readFileDigest(resolved, targetInfo.size),
        );
        return;
      }
      if (!targetInfo.isDirectory())
        throw new Error(
          "Dependency symlink target is not a file or directory.",
        );
      walkDirectory(resolved, relative);
      return;
    }
    if (info.isDirectory()) {
      walkDirectory(current, relative);
      return;
    }
    if (!info.isFile())
      throw new Error(
        "Dependency closure contains a non-file, non-directory entry.",
      );
    record(relative, readFileDigest(current, info.size));
  }
  // The root and each symlink target are canonical. Descend from that
  // physical path, keeping the first logical alias only for digest records.
  function walkDirectory(resolved: string, relative: string): void {
    if (visited.has(resolved)) return;
    visited.add(resolved);
    const children = boundedSync(() => readdirSync(resolved));
    if (entries.length + children.length > maxRecords)
      throw new Error(
        "HOLD: installed dependency closure exceeded the bounded record cap.",
      );
    children.sort((a, b) => a.localeCompare(b));
    for (const child of children)
      walk(join(resolved, child), join(relative, child));
  }
  record("@root", fixtureSha256(Buffer.from(rootPath)));
  if (rootLink) record("@root-link", fixtureSha256(Buffer.from(rootLink)));
  walk(rootPath, "");
  entries.sort(([a], [b]) => a.localeCompare(b));
  const hash = createHash("sha256");
  for (const [path, digest] of entries) hash.update(`${path}\0${digest}\n`);
  return { sha256: hash.digest("hex"), files: entries.length };
}

function trackedRepositoryHash(repositoryRoot: string): string {
  const tracked = execFileSync(
    "git",
    ["-C", repositoryRoot, "ls-files", "-z"],
    { encoding: "buffer", maxBuffer: 4 * 1024 * 1024 },
  )
    .toString("utf8")
    .split("\0")
    .filter(Boolean)
    .sort();
  const hash = createHash("sha256");
  const checkDeadline = () => {
    if (Date.now() >= preflightDeadline)
      throw new Error(
        "HOLD: tracked source closure scan exceeded the bounded preflight.",
      );
  };
  const hashFile = fileHasher(checkDeadline);
  for (const relative of tracked) {
    checkDeadline();
    const path = join(repositoryRoot, relative);
    const info = lstatSync(path);
    const digest = info.isSymbolicLink()
      ? fixtureSha256(Buffer.from(readlinkSync(path)))
      : hashFile(path, info.size);
    checkDeadline();
    hash.update(`${relative}\0${digest}\n`);
  }
  return hash.digest("hex");
}

let pinVerificationProfile:
  | ((stage: string, milliseconds: number) => void)
  | undefined;
async function verifyCompletePins(authority: NativeAuthority): Promise<string> {
  const profileStage = (name: string, start: number) =>
    pinVerificationProfile?.(name, Date.now() - start);
  const checkoutStarted = Date.now();
  const repositoryRoot = execFileSync(
    "git",
    ["-C", dirname(fixturePath), "rev-parse", "--show-toplevel"],
    { encoding: "utf8" },
  ).trim();
  const head = execFileSync(
    "git",
    ["-C", repositoryRoot, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim();
  if (head !== authority.reviewHead)
    throw new Error(
      "Checkout HEAD does not match root-reviewed source authority.",
    );
  if (fixtureSha256(await readFile(fixturePath)) !== authority.fixtureSha256)
    throw new Error(
      "Actor fixture bytes do not match root-reviewed source authority.",
    );
  profileStage("checkout", checkoutStarted);
  const repositoryStarted = Date.now();
  if (trackedRepositoryHash(repositoryRoot) !== authority.pins.repositorySha256)
    throw new Error("Tracked source closure does not match root authority.");
  profileStage("repository", repositoryStarted);
  const dependencyPaths = new Set(
    authority.pins.dependencyRoots.map((dependency) =>
      resolve(dependency.path),
    ),
  );
  for (const workspaceRoot of [
    "node_modules",
    "apps/web/node_modules",
    "packages/env/node_modules",
  ]) {
    if (!dependencyPaths.has(resolve(repositoryRoot, workspaceRoot)))
      throw new Error("Root dependency pins omit a workspace resolution tree.");
  }
  const dependenciesStarted = Date.now();
  for (const dependency of authority.pins.dependencyRoots) {
    const observed = hashTree(dependency.path);
    if (
      observed.sha256 !== dependency.sha256 ||
      observed.files !== dependency.files
    )
      throw new Error(
        "Installed dependency closure does not match root authority.",
      );
  }
  profileStage("dependencies", dependenciesStarted);
  const toolsStarted = Date.now();
  const nodeTool = authority.pins.tools.node;
  const actualNodePath = await realpath(process.execPath);
  if (
    actualNodePath !== nodeTool.realPath ||
    process.version !== nodeTool.version ||
    fixtureSha256(await readFile(actualNodePath)) !== nodeTool.sha256
  )
    throw new Error("Node executable does not match root tool authority.");
  await verifyPnpmTool(authority.pins.tools.pnpm);
  profileStage("tools", toolsStarted);
  return repositoryRoot;
}

async function verifyPnpmTool(
  pnpmTool: NativeAuthority["pins"]["tools"]["pnpm"],
): Promise<void> {
  const actualPnpmPath = await realpath(pnpmTool.path);
  const pnpmPackage = JSON.parse(
    await readFile(pnpmPackageManifestPath(actualPnpmPath), "utf8"),
  ) as PnpmPackageManifest;
  if (
    actualPnpmPath !== pnpmTool.realPath ||
    !matchesPnpmPackageLayout(actualPnpmPath, pnpmPackage) ||
    pnpmPackage.version !== pnpmTool.version ||
    fixtureSha256(await readFile(actualPnpmPath)) !== pnpmTool.sha256
  )
    throw new Error("pnpm executable does not match root tool authority.");
}

const native = describe.skipIf(envAuthority.kind === "absent")(
  "actual Actor provisioning on root-authorized PostgreSQL",
  () => {
    let authority: NativeAuthority;
    let connectionString: string;
    let admin: ReturnType<typeof postgres> | undefined;
    let clientOne: ReturnType<typeof postgres> | undefined;
    let clientTwo: ReturnType<typeof postgres> | undefined;
    let dbOne: AppDb;
    let dbTwo: AppDb;
    let guards: NetworkGuards | undefined;
    let originDescriptor: PropertyDescriptor | undefined;
    let originDescriptorCaptured = false;
    let originChanged = false;
    let suiteDeadline = Number.POSITIVE_INFINITY;
    let nativeSuiteAborted = false;
    let abortAcknowledgement: Promise<PromiseSettledResult<void>[]> | undefined;
    let legacyBefore: Array<Record<string, unknown>> = [];
    let legacyBaseline: Array<Record<string, unknown>> = [];
    let ownedClientOne: OwnedBackend | undefined;
    let ownedClientTwo: OwnedBackend | undefined;

    function getAdmin(): ReturnType<typeof postgres> {
      if (!admin)
        throw new Error("Identity fixture observer client is not initialized.");
      return admin;
    }

    function trackProvision(
      promise: ReturnType<typeof provisionActor>,
    ): TrackedProvision {
      const tracked: TrackedProvision = {
        promise,
        settled: false,
        acknowledgement: Promise.resolve(),
      };
      tracked.acknowledgement = promise.then(
        () => {
          tracked.settled = true;
        },
        (error: unknown) => {
          tracked.settled = true;
          tracked.failure = error;
        },
      );
      return tracked;
    }

    async function readOwnedBackend(
      client: ReturnType<typeof postgres>,
      applicationName: string,
    ): Promise<OwnedBackend> {
      const [backend] = await client`
        select pid,backend_start::text,application_name,datname,usename
        from pg_stat_activity where pid=pg_backend_pid()
      `;
      if (
        Number(backend.pid) <= 0 ||
        backend.application_name !== applicationName ||
        backend.datname !== TARGET_DATABASE ||
        backend.usename !== "slowlane_test"
      )
        throw new Error(
          "Client connection does not match its exact owned PostgreSQL identity.",
        );
      return {
        pid: Number(backend.pid),
        backendStart: backend.backend_start,
        applicationName,
      };
    }

    async function cancelOwnedProvision(
      backend: OwnedBackend,
    ): Promise<boolean> {
      const [result] = await getAdmin()`
        select pg_cancel_backend(activity.pid) as cancelled
        from pg_stat_activity activity
        where activity.pid=${backend.pid}
          and activity.backend_start=${backend.backendStart}::timestamptz
          and activity.application_name=${backend.applicationName}
          and activity.datname=${TARGET_DATABASE}
          and activity.usename='slowlane_test'
          and activity.state='active'
          and activity.query ilike '%insert into%users%'
      `;
      return result?.cancelled === true;
    }

    async function preflight(): Promise<void> {
      preflightDeadline = Date.now() + 22_000;
      ensurePreflight();
      if (envAuthority.kind !== "ready")
        throw new Error("Root authority is incomplete.");
      authority = envAuthority.authority;
      assertAuthorityShape(authority);
      rootWorkDeadline = Math.min(
        Date.now() + 120_000,
        Date.parse(authority.workDeadline),
      );
      suiteDeadline = rootWorkDeadline;
      nativeWorkDeadline = Math.min(preflightDeadline, suiteDeadline);
      connectionString = envAuthority.url;
      parseTargetUrl(connectionString);
      if (Date.now() >= Date.parse(authority.workDeadline))
        throw new Error("Root work deadline already expired.");
      const file = await readFile(fixturePath);
      if (fixtureSha256(file) !== authority.fixtureSha256)
        throw new Error("Fixture hash differs from root authority.");
      for (const migration of MIGRATIONS) {
        const bytes = await readFile(
          new URL(`../../../drizzle/${migration}`, import.meta.url),
        );
        if (
          fixtureSha256(bytes) !==
            authority.identity.migrationSha256[migration] ||
          fixtureSha256(bytes) !== CANONICAL_MIGRATION_SHA256[migration]
        )
          throw new Error(`Canonical migration hash changed: ${migration}.`);
      }
      await verifyCompletePins(authority);
      ensurePreflight();
      parseTargetUrl(connectionString);
      originDescriptor = Object.getOwnPropertyDescriptor(
        process.env,
        "APP_ORIGIN",
      );
      originDescriptorCaptured = true;
      originChanged = true;
      Object.defineProperty(process.env, "APP_ORIGIN", {
        configurable: true,
        enumerable: true,
        writable: true,
        value: APP_ORIGIN,
      });
      guards = installLocalOnlyNetworkGuards();
      admin = acquireAfterPreflight("database observer acquisition", () =>
        boundedSqlClient(
          postgres(connectionString, {
            max: 1,
            prepare: false,
            ssl: false,
            connect_timeout: 5,
            idle_timeout: 5,
            connection: {
              application_name: "identity_actor_fixture_observer",
              statement_timeout: 15_000,
              lock_timeout: 10_000,
            },
          }),
          "identity observer",
        ),
      );
      ensurePreflight();
      const identity = await admin`
        select current_database() as dbname,
          (select oid::bigint from pg_database where datname=current_database()) as oid,
          inet_server_addr()::cidr::text as server_address,
          inet_server_port() as server_port,
          current_setting('server_version_num') as server_version_num,
          pg_postmaster_start_time()::text as postmaster,
          current_user as current_user,
          session_user as session_user,
          (select pg_get_userbyid(datdba) from pg_database where datname=current_database()) as owner
      `;
      ensurePreflight();
      const actual = identity[0];
      assertServerIdentity(
        actual.server_address,
        Number(actual.server_port),
        authority.identity,
      );
      if (
        actual.dbname !== authority.identity.dbname ||
        Number(actual.oid) !== authority.identity.positiveOid ||
        actual.server_version_num !== authority.identity.serverVersion ||
        actual.postmaster !== authority.identity.postmaster ||
        actual.current_user !== authority.identity.currentUser ||
        actual.session_user !== authority.identity.sessionUser ||
        actual.owner !== authority.identity.owner
      )
        throw new Error(
          "Live PostgreSQL identity differs from root authority.",
        );
      const inventory = await admin`
        select n.nspname, c.relname, c.relkind
        from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='public' and c.relkind in ('r','p','v','m','S','f')
          and c.relname not like 'pg_%' and c.relname <> 'sql_features'
        order by c.relname
      `;
      ensurePreflight();
      if (inventory.length !== 0)
        throw new Error("Fresh target already contains application relations.");
      const canonical = new Map<string, string>();
      for (const migration of MIGRATIONS) {
        const sqlText = await readFile(
          new URL(`../../../drizzle/${migration}`, import.meta.url),
          "utf8",
        );
        ensurePreflight();
        if (migration === "0000_create_users.sql") {
          await runMigration(sqlText);
          ensurePreflight();
          await admin`insert into users (id,email,created_at,updated_at) values
            (${LEGACY_ONE},'legacy-contact@example.test','2020-01-02T03:04:05Z','2020-01-02T03:04:05Z')`;
          ensurePreflight();
          legacyBefore =
            await admin`select id,email,created_at,updated_at from users where id=${LEGACY_ONE}`;
          ensurePreflight();
          canonical.set(migration, fixtureSha256(Buffer.from(sqlText)));
        } else {
          await runMigration(sqlText);
          ensurePreflight();
          canonical.set(migration, fixtureSha256(Buffer.from(sqlText)));
          if (migration === "0002_identity_foundation.sql") {
            await admin`insert into users (id,email,created_at,updated_at) values
              (${LEGACY_TWO},'legacy-contact@example.test','2021-02-03T04:05:06Z','2021-02-03T04:05:06Z')`;
            ensurePreflight();
            legacyBaseline =
              await admin`select * from users where id in (${LEGACY_ONE},${LEGACY_TWO}) order by id`;
            ensurePreflight();
          }
        }
      }
      if (canonical.size !== 3)
        throw new Error("Canonical migration sequence is incomplete.");
      const options = {
        max: 1,
        prepare: false,
        ssl: false,
        connect_timeout: 5,
        idle_timeout: 5,
        connection: {
          application_name: "identity_actor_fixture_client",
          statement_timeout: 15_000,
          lock_timeout: 10_000,
        },
      } as const;
      clientOne = boundedSqlClient(
        postgres(connectionString, options),
        "identity client one",
      );
      clientTwo = boundedSqlClient(
        postgres(connectionString, {
          ...options,
          connection: {
            ...options.connection,
            application_name: "identity_actor_fixture_client_two",
          },
        }),
        "identity client two",
      );
      dbOne = drizzle(clientOne, { schema });
      dbTwo = drizzle(clientTwo, { schema });
      ownedClientOne = await readOwnedBackend(
        clientOne,
        "identity_actor_fixture_client",
      );
      ownedClientTwo = await readOwnedBackend(
        clientTwo,
        "identity_actor_fixture_client_two",
      );
      if (ownedClientOne.pid === ownedClientTwo.pid)
        throw new Error(
          "Provisioning clients are not independent PostgreSQL sessions.",
        );
      ensurePreflight();
      const preservedAcrossMigration =
        await admin`select id,email,created_at,updated_at from users where id=${LEGACY_ONE}`;
      ensurePreflight();
      expect(preservedAcrossMigration).toEqual(legacyBefore);
      const preserved =
        await admin`select * from users where id in (${LEGACY_ONE},${LEGACY_TWO}) order by id`;
      ensurePreflight();
      expect(preserved).toEqual(legacyBaseline);
      const noClaims =
        await admin`select id,clerk_user_id from users where id in (${LEGACY_ONE},${LEGACY_TWO}) order by id`;
      ensurePreflight();
      expect(noClaims).toEqual([
        { id: LEGACY_ONE, clerk_user_id: null },
        { id: LEGACY_TWO, clerk_user_id: null },
      ]);
      if (Date.now() >= suiteDeadline)
        throw new Error("Fixture setup exceeded the absolute work deadline.");
      nativeWorkDeadline = suiteDeadline;
    }

    async function runMigration(sqlText: string): Promise<void> {
      const statements = sqlText
        .split(/-->\s*statement-breakpoint/g)
        .map((part) => part.trim())
        .filter(Boolean);
      for (const statement of statements) {
        ensurePreflight();
        if (Date.now() >= suiteDeadline && Number.isFinite(suiteDeadline))
          throw new Error("Migration exceeded the work deadline.");
        await getAdmin().unsafe(statement);
        ensurePreflight();
      }
    }

    async function snapshot() {
      return {
        users: await getAdmin()`select * from users order by id`,
        preferences:
          await getAdmin()`select * from identity_preferences order by user_id`,
        workspacePreferences:
          await getAdmin()`select * from identity_workspace_preferences order by workspace_id`,
        memberPreferences:
          await getAdmin()`select * from identity_member_preferences order by workspace_id,user_id`,
        workspaces:
          await getAdmin()`select * from identity_workspaces order by id`,
        memberships:
          await getAdmin()`select * from identity_memberships order by workspace_id,user_id`,
        operations:
          await getAdmin()`select * from identity_operations order by id`,
        invitations:
          await getAdmin()`select * from identity_invitations order by id`,
        attempts:
          await getAdmin()`select * from identity_invitation_attempts order by id`,
        audit:
          await getAdmin()`select * from identity_audit_events order by id`,
      };
    }

    async function effectCounts() {
      return {
        workspaces:
          await getAdmin()`select count(*)::int as count from identity_workspaces`,
        memberships:
          await getAdmin()`select count(*)::int as count from identity_memberships`,
        invitations:
          await getAdmin()`select count(*)::int as count from identity_invitations`,
        attempts:
          await getAdmin()`select count(*)::int as count from identity_invitation_attempts`,
        audit:
          await getAdmin()`select count(*)::int as count from identity_audit_events`,
        operations:
          await getAdmin()`select count(*)::int as count from identity_operations`,
        workspacePreferences:
          await getAdmin()`select count(*)::int as count from identity_workspace_preferences`,
        memberPreferences:
          await getAdmin()`select count(*)::int as count from identity_member_preferences`,
      };
    }

    async function ensureBudget(): Promise<void> {
      if (Date.now() >= suiteDeadline)
        throw new Error("Identity fixture suite work deadline expired.");
    }

    async function observeUntil<T>(
      label: string,
      observe: () => Promise<T | null>,
      timeoutMs = 5_000,
    ): Promise<T> {
      const end = Math.min(Date.now() + timeoutMs, suiteDeadline);
      while (Date.now() < end) {
        const value = await observe();
        if (value !== null) return value;
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 20));
      }
      throw new Error(`Timed out observing owned PostgreSQL state: ${label}.`);
    }

    beforeAll(preflight, 25_000);
    beforeEach(() => {
      if (nativeSuiteAborted)
        throw new Error(
          "HOLD: prior native work exceeded its deadline; fixture suite is stopped.",
        );
      nativeWorkDeadline = Math.min(suiteDeadline, Date.now() + 24_000);
    });
    afterEach(() => {
      nativeWorkDeadline = suiteDeadline;
    });

    afterAll(async () => {
      const rootCleanupDeadline =
        envAuthority.kind === "ready"
          ? Date.parse(envAuthority.authority.cleanupDeadline)
          : Date.now() + 20_000;
      const rootExpiry =
        envAuthority.kind === "ready"
          ? Date.parse(envAuthority.authority.expiresAt)
          : rootCleanupDeadline;
      const cleanupDeadline = latchNativeCleanupDeadline(
        rootCleanupDeadline,
        rootExpiry,
      );
      nativeWorkDeadline = Date.now();
      try {
        const clients = [clientOne, clientTwo, admin].filter(
          (client): client is ReturnType<typeof postgres> =>
            client !== undefined,
        );
        const closing =
          abortAcknowledgement ??
          startOwnedClientShutdown(clients, cleanupDeadline, "afterAll");
        const acknowledgements = await withinDeadline(
          closing,
          cleanupDeadline,
          "connection shutdown",
        );
        const originalWork = Promise.allSettled(
          [...outstandingNativeWork].map(({ promise }) => promise),
        );
        const drained = await withinDeadline(
          originalWork,
          cleanupDeadline,
          "original query and application promises drain",
        );
        if (
          Date.now() >= cleanupDeadline ||
          acknowledgements.some((result) => result.status === "rejected") ||
          drained.some((result) => result.status === "rejected") ||
          nativeCleanupFailures.length > 0
        )
          throw new Error(
            "Identity fixture connection cleanup did not finish within its shared bound.",
          );
      } finally {
        guards?.restore();
        if (originDescriptorCaptured && originChanged) {
          const restore = originRestorePlan(originDescriptor, true);
          if (restore.action === "restore")
            Object.defineProperty(
              process.env,
              "APP_ORIGIN",
              restore.descriptor,
            );
          else Reflect.deleteProperty(process.env, "APP_ORIGIN");
        }
      }
    }, 20_000);

    abortNativeWork = () => {
      nativeSuiteAborted = true;
      if (abortAcknowledgement) return abortAcknowledgement;
      const cleanupDeadline = latchNativeCleanupDeadline(
        Date.parse(authority.cleanupDeadline),
        Date.parse(authority.expiresAt),
      );
      const clients = [clientOne, clientTwo, admin].filter(
        (client): client is ReturnType<typeof postgres> => client !== undefined,
      );
      const shutdown = startOwnedClientShutdown(
        clients,
        cleanupDeadline,
        "deadline-triggered shutdown",
      );
      abortAcknowledgement = withinDeadline(
        shutdown,
        cleanupDeadline,
        "deadline-triggered owned connection shutdown",
      );
      return abortAcknowledgement;
    };

    it("provisions the actual subject, resolves it by subject, and bootstraps without inventing a workspace", async () => {
      await ensureBudget();
      const session = validSession(SUBJECT_A);
      const effectsBeforeProvisioning = await effectCounts();
      const primary = {
        id: "email_primary_a",
        emailAddress: "Legacy-Contact@Example.Test",
        verification: { status: "verified" },
      };
      const actor = await runAs(
        dbOne,
        session,
        profile(SUBJECT_A, [primary], primary.id),
        () => provisionActor(),
      );
      const replay = await runAs(
        dbOne,
        session,
        profile(SUBJECT_A, [primary], primary.id),
        () => provisionActor(),
      );
      const resolved = await runAs(dbOne, session, null, () => requireActor());
      expect(actor.userId).toMatch(/^[0-9a-f-]{36}$/i);
      expect(replay.userId).toBe(actor.userId);
      expect(resolved).toMatchObject({
        userId: actor.userId,
        clerkUserId: SUBJECT_A,
        sessionId: session.sessionId,
      });
      expect(await effectCounts()).toEqual(effectsBeforeProvisioning);
      expect(
        await getAdmin()`select id,clerk_user_id,email from users where clerk_user_id=${SUBJECT_A}`,
      ).toEqual([
        {
          id: actor.userId,
          clerk_user_id: SUBJECT_A,
          email: "legacy-contact@example.test",
        },
      ]);
      expect(await getAdmin()`select id from identity_workspaces`).toHaveLength(
        0,
      );
      expect(
        await getAdmin()`select id from identity_memberships`,
      ).toHaveLength(0);

      const response = await runAs(
        dbOne,
        session,
        profile(SUBJECT_A, [primary], primary.id),
        () => bootstrapPost(routeRequest("/api/identity/bootstrap")),
      );
      expect(response.status).toBe(200);
      const payload = await response.json();
      expect(payload.data.actor.id).toBe(actor.userId);
      expect(payload.data.workspaces).toEqual([]);
      expect(payload.data.selectedWorkspaceId).toBeNull();
      expect(await effectCounts()).toEqual(effectsBeforeProvisioning);
      expect(
        await getAdmin()`select user_id from identity_preferences where user_id=${actor.userId}`,
      ).toEqual([{ user_id: actor.userId }]);
      expect(await getAdmin()`select id from identity_workspaces`).toHaveLength(
        0,
      );
      expect(
        await getAdmin()`select id from identity_memberships`,
      ).toHaveLength(0);
      expect(
        await getAdmin()`select id from identity_invitations`,
      ).toHaveLength(0);
      expect(
        await getAdmin()`select id from identity_audit_events`,
      ).toHaveLength(0);
    }, 25_000);

    it("keeps contact email nullable, verified-primary-only, lowercased, and independent from identity", async () => {
      await ensureBudget();
      const cases: Array<[string, ClerkProfile]> = [
        ["fixture_email_absent", profile("fixture_email_absent")],
        ["fixture_email_empty", profile("fixture_email_empty", [])],
        [
          "fixture_primary_absent",
          profile("fixture_primary_absent", [
            {
              id: "e",
              emailAddress: "ignored@example.test",
              verification: { status: "verified" },
            },
          ]),
        ],
        [
          "fixture_primary_unverified",
          profile(
            "fixture_primary_unverified",
            [
              {
                id: "e",
                emailAddress: "ignored@example.test",
                verification: { status: "unverified" },
              },
            ],
            "e",
          ),
        ],
        [
          "fixture_secondary_verified",
          profile(
            "fixture_secondary_verified",
            [
              {
                id: "primary",
                emailAddress: "unverified@example.test",
                verification: { status: "unverified" },
              },
              {
                id: "secondary",
                emailAddress: "verified-secondary@example.test",
                verification: { status: "verified" },
              },
            ],
            "primary",
          ),
        ],
      ];
      for (const [subject, user] of cases) {
        await runAs(dbOne, validSession(subject), user, () => provisionActor());
        const [row] =
          await getAdmin()`select email from users where clerk_user_id=${subject}`;
        expect(row.email).toBeNull();
      }
      const shared = "LEGACY-CONTACT@example.test";
      const sharedProfile = (subject: string) =>
        profile(
          subject,
          [
            {
              id: `${subject}_mail`,
              emailAddress: shared,
              verification: { status: "verified" },
            },
          ],
          `${subject}_mail`,
        );
      const actorA = await runAs(
        dbOne,
        validSession(SUBJECT_A),
        sharedProfile(SUBJECT_A),
        () => provisionActor(),
      );
      const actorB = await runAs(
        dbTwo,
        validSession(SUBJECT_B),
        sharedProfile(SUBJECT_B),
        () => provisionActor(),
      );
      expect(actorA.userId).not.toBe(actorB.userId);
      expect(
        await getAdmin()`select clerk_user_id,email from users where clerk_user_id in (${SUBJECT_A},${SUBJECT_B}) order by clerk_user_id`,
      ).toEqual([
        { clerk_user_id: SUBJECT_A, email: "legacy-contact@example.test" },
        { clerk_user_id: SUBJECT_B, email: "legacy-contact@example.test" },
      ]);
      const collisionRows =
        await getAdmin()`select id,email,clerk_user_id from users where email='legacy-contact@example.test' order by id`;
      expect(collisionRows).toHaveLength(4);
      expect(new Set(collisionRows.map(({ id }) => id)).size).toBe(4);
      expect(collisionRows.map(({ id }) => id)).toContain(LEGACY_ONE);
      expect(collisionRows.map(({ id }) => id)).toContain(LEGACY_TWO);
      expect(
        new Set(
          collisionRows
            .map(({ clerk_user_id }) => clerk_user_id)
            .filter(Boolean),
        ),
      ).toEqual(new Set([SUBJECT_A, SUBJECT_B]));
      const retainedWorkspace = "60000000-0000-4000-8000-000000000001";
      await getAdmin().begin(async (tx) => {
        await tx`insert into identity_workspaces (id,name,owner_user_id) values (${retainedWorkspace},'Fixture retained workspace',${actorA.userId})`;
        await tx`insert into identity_memberships (workspace_id,user_id) values (${retainedWorkspace},${actorA.userId})`;
      });
      const referencesBeforeResync =
        await getAdmin()`select w.id,m.user_id from identity_workspaces w join identity_memberships m on m.workspace_id=w.id where w.id=${retainedWorkspace}`;
      const changed = profile(
        SUBJECT_A,
        [
          {
            id: "new_primary",
            emailAddress: "Changed@Example.Test",
            verification: { status: "verified" },
          },
        ],
        "new_primary",
        {
          firstName: "Ada",
          lastName: "Lovelace",
          imageUrl: "https://images.example.test/ada.png",
        },
      );
      const changedActor = await runAs(
        dbOne,
        validSession(SUBJECT_A),
        changed,
        () => provisionActor(),
      );
      expect(changedActor.userId).toBe(actorA.userId);
      expect(
        await getAdmin()`select email,display_name,image_url from users where clerk_user_id=${SUBJECT_A}`,
      ).toEqual([
        {
          email: "changed@example.test",
          display_name: "Ada Lovelace",
          image_url: "https://images.example.test/ada.png",
        },
      ]);
      expect(
        await getAdmin()`select w.id,m.user_id from identity_workspaces w join identity_memberships m on m.workspace_id=w.id where w.id=${retainedWorkspace}`,
      ).toEqual(referencesBeforeResync);
      const legacy =
        await getAdmin()`select * from users where id in (${LEGACY_ONE},${LEGACY_TWO}) order by id`;
      expect(legacyRowsUnchanged(legacyBaseline, legacy)).toBe(true);
    }, 25_000);

    it("rejects missing or mismatched Clerk identity before changing any application rows", async () => {
      await ensureBudget();
      const unchanged = await snapshot();
      const badCases: Array<{
        session: Session;
        profile: ClerkProfile | null;
        currentUserCalls: number;
      }> = [
        {
          session: { userId: null, sessionId: "session_missing_subject" },
          profile: null,
          currentUserCalls: 0,
        },
        {
          session: { userId: SUBJECT_A, sessionId: null },
          profile: null,
          currentUserCalls: 0,
        },
        {
          session: validSession("fixture_missing_profile"),
          profile: null,
          currentUserCalls: 1,
        },
        {
          session: validSession("fixture_mismatched_profile"),
          profile: profile("different_profile_subject"),
          currentUserCalls: 1,
        },
      ];
      for (const testCase of badCases) {
        const context: Invocation = {
          db: dbOne,
          session: testCase.session,
          profile: testCase.profile,
          currentUserCalls: 0,
        };
        await expect(
          invocation.run(context, () => provisionActor()),
        ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
        expect(context.currentUserCalls).toBe(testCase.currentUserCalls);
        expect(await snapshot()).toEqual(unchanged);
      }
      await expect(
        runAs(
          dbOne,
          validSession(SUBJECT_A),
          profile("another_subject", [], null, { firstName: "Unauthorized" }),
          () => provisionActor(),
        ),
      ).rejects.toBeInstanceOf(IdentityError);
      expect(await snapshot()).toEqual(unchanged);

      const strict = await runAs(
        dbOne,
        validSession(SUBJECT_A),
        profile(SUBJECT_A),
        () =>
          bootstrapPost(
            routeRequest(
              "/api/identity/bootstrap",
              JSON.stringify({
                actorId: LEGACY_ONE,
                email: "override@example.test",
                role: "owner",
              }),
            ),
          ),
      );
      expect(strict.status).toBe(400);
      expect(await snapshot()).toEqual(unchanged);
      const noOrigin = await runAs(
        dbOne,
        validSession(SUBJECT_A),
        profile(SUBJECT_A),
        () =>
          bootstrapPost(
            new Request(`${APP_ORIGIN}/api/identity/bootstrap`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: "{}",
            }),
          ),
      );
      expect(noOrigin.status).toBe(403);
      expect(await snapshot()).toEqual(unchanged);
    }, 25_000);

    it("retires the actual users route after real subject authentication without accepting submitted identity", async () => {
      await ensureBudget();
      const before = await snapshot();
      const response = await runAs(dbOne, validSession(SUBJECT_A), null, () =>
        retiredUsersPost(
          routeRequest(
            "/api/users",
            JSON.stringify({
              email: "attacker@example.test",
              actorId: LEGACY_ONE,
            }),
          ),
        ),
      );
      expect(response.status).toBe(410);
      expect(await snapshot()).toEqual(before);
      const signedOut = await runAs(
        dbOne,
        { userId: null, sessionId: null },
        null,
        () =>
          retiredUsersPost(
            routeRequest(
              "/api/users",
              JSON.stringify({ email: "attacker@example.test" }),
            ),
          ),
      );
      expect(signedOut.status).toBe(401);
      expect(await snapshot()).toEqual(before);
    }, 25_000);

    it("uses two independent real clients for stable same-subject concurrent provisioning", async () => {
      await ensureBudget();
      const subject = "fixture_same_subject_concurrent";
      const effectsBefore = await effectCounts();
      const session = validSession(subject);
      const user = profile(
        subject,
        [
          {
            id: "same_mail",
            emailAddress: "race@example.test",
            verification: { status: "verified" },
          },
        ],
        "same_mail",
      );
      const [left, right] = await Promise.all([
        runAs(dbOne, session, user, () => provisionActor()),
        runAs(dbTwo, session, user, () => provisionActor()),
      ]);
      expect(left.userId).toBe(right.userId);
      expect(
        await getAdmin()`select id,clerk_user_id from users where clerk_user_id=${subject}`,
      ).toEqual([{ id: left.userId, clerk_user_id: subject }]);
      expect(await effectCounts()).toEqual(effectsBefore);
    }, 25_000);

    it("observes actual AFTER INSERT subject-key blocking before releasing the owned advisory gate", async () => {
      await ensureBudget();
      const subject = "fixture_subject_unique_gate";
      const appNameOne = "identity_actor_fixture_client";
      const appNameTwo = "identity_actor_fixture_client_two";
      const firstOwned = ownedClientOne;
      const secondOwned = ownedClientTwo;
      if (!firstOwned || !secondOwned)
        throw new Error("Root-owned PID registry is incomplete.");
      const firstPid = firstOwned.pid;
      const secondPid = secondOwned.pid;
      const gateKey = [712601, 271828];
      let firstProvision: TrackedProvision | undefined;
      let secondProvision: TrackedProvision | undefined;
      let gateAcquired = false;
      let released = false;
      let gateSucceeded = false;
      let workAcknowledged = false;
      const bodyOutcome = await captureFixtureOutcome(async () => {
        await getAdmin()`select pg_advisory_lock(${gateKey[0]},${gateKey[1]})`;
        gateAcquired = true;
        await ensureBudget();
        await getAdmin().unsafe(`
          create function public.identity_actor_fixture_gate() returns trigger language plpgsql as $$
          begin
            if new.clerk_user_id = '${subject}' then
              perform pg_advisory_lock(${gateKey[0]},${gateKey[1]});
              perform pg_advisory_unlock(${gateKey[0]},${gateKey[1]});
            end if;
            return new;
          end $$
        `);
        await ensureBudget();
        await getAdmin().unsafe(
          `create trigger identity_actor_fixture_gate_after_insert after insert on public.users for each row execute function public.identity_actor_fixture_gate()`,
        );
        await ensureBudget();
        const session = validSession(subject);
        const user = profile(
          subject,
          [
            {
              id: "gate_email",
              emailAddress: "gate@example.test",
              verification: { status: "verified" },
            },
          ],
          "gate_email",
        );
        firstProvision = trackProvision(
          runAs(dbOne, session, user, () => provisionActor()),
        );
        const firstWaiting = await observeUntil(
          "first AFTER INSERT advisory wait",
          async () => {
            const [row] = await getAdmin()`
            select pid,backend_start::text,application_name,state,wait_event_type,wait_event,query
            from pg_stat_activity where pid=${firstPid}
          `;
            return row &&
              row.backend_start === firstOwned.backendStart &&
              row.application_name === appNameOne &&
              row.state === "active" &&
              row.wait_event_type === "Lock" &&
              row.wait_event === "advisory" &&
              row.query.toLowerCase().includes("insert into")
              ? row
              : null;
          },
        );
        expect(Number(firstWaiting.pid)).toBe(firstPid);
        secondProvision = trackProvision(
          runAs(dbTwo, session, user, () => provisionActor()),
        );
        const secondWaiting = await observeUntil(
          "second subject-unique-key blocker",
          async () => {
            const [row] = await getAdmin()`
            select a.pid,a.backend_start::text,a.application_name,a.state,a.wait_event_type,a.wait_event,
              pg_blocking_pids(a.pid) as blockers
            from pg_stat_activity a where a.pid=${secondPid}
          `;
            return row &&
              row.backend_start === secondOwned.backendStart &&
              row.application_name === appNameTwo &&
              row.state === "active" &&
              row.wait_event_type === "Lock" &&
              row.blockers.includes(firstPid)
              ? row
              : null;
          },
        );
        expect(Number(secondWaiting.pid)).toBe(secondPid);
        const [firstLock] = await getAdmin()`
          select l.pid,l.locktype,l.classid,l.objid,l.granted
          from pg_locks l where l.pid=${firstPid} and l.locktype='advisory'
            and l.classid=${gateKey[0]}::oid and l.objid=${gateKey[1]}::oid
        `;
        expect(firstLock).toMatchObject({
          pid: firstPid,
          locktype: "advisory",
          granted: false,
        });
        const [blocker] = await getAdmin()`
          select unnest(pg_blocking_pids(${secondPid}))::integer as blocker
        `;
        expect(Number(blocker.blocker)).toBe(firstPid);
        expect(
          await getAdmin()`select count(*)::int as count from users where clerk_user_id=${subject}`,
        ).toEqual([{ count: 0 }]);
        await getAdmin()`select pg_advisory_unlock(${gateKey[0]},${gateKey[1]})`;
        released = true;
        const results = await Promise.all([
          firstProvision.promise,
          secondProvision.promise,
        ]);
        expect(results[0].userId).toBe(results[1].userId);
        expect(
          await getAdmin()`select id,clerk_user_id from users where clerk_user_id=${subject}`,
        ).toEqual([{ id: results[0].userId, clerk_user_id: subject }]);
        gateSucceeded = true;
      });
      const cleanupOutcome = await captureFixtureOutcome(async () => {
        const gateCleanupDeadline = latchNativeCleanupDeadline(
          Date.parse(authority.cleanupDeadline),
          Date.parse(authority.expiresAt),
        );
        nativeWorkDeadline = gateCleanupDeadline;
        let releaseFailure: unknown;
        if (gateAcquired && !released) {
          try {
            assertBefore(gateCleanupDeadline, "owned advisory gate release");
            await getAdmin()`select pg_advisory_unlock(${gateKey[0]},${gateKey[1]})`;
          } catch (error) {
            releaseFailure = error;
          }
        }
        const cancellations = await withinDeadline(
          Promise.allSettled([
            (async () => {
              assertBefore(
                gateCleanupDeadline,
                "first exact owned-query cancellation",
              );
              return firstProvision && !firstProvision.settled
                ? cancelOwnedProvision(firstOwned)
                : false;
            })(),
            (async () => {
              assertBefore(
                gateCleanupDeadline,
                "second exact owned-query cancellation",
              );
              return secondProvision && !secondProvision.settled
                ? cancelOwnedProvision(secondOwned)
                : false;
            })(),
          ]),
          gateCleanupDeadline,
          "owned PostgreSQL query cancellation",
        );
        await withinDeadline(
          Promise.all([
            firstProvision?.acknowledgement ?? Promise.resolve(),
            secondProvision?.acknowledgement ?? Promise.resolve(),
          ]),
          gateCleanupDeadline,
          "original provisioning promise acknowledgement",
        );
        workAcknowledged =
          (!firstProvision || firstProvision.settled) &&
          (!secondProvision || secondProvision.settled);
        const cleanupFailures: unknown[] = [];
        if (!workAcknowledged)
          cleanupFailures.push(
            new Error(
              "Owned provisioning query did not acknowledge completion.",
            ),
          );
        if (
          firstProvision?.failure !== undefined ||
          secondProvision?.failure !== undefined
        )
          cleanupFailures.push(
            new Error(
              "Original provisioning promise rejection was observed; fixture state is preserved.",
            ),
          );
        if (releaseFailure) cleanupFailures.push(releaseFailure);
        const cancellationFailures = cancellations
          .filter((result) => result.status === "rejected")
          .map((result) =>
            result.status === "rejected" ? result.reason : undefined,
          );
        if (cancellationFailures.length > 0)
          cleanupFailures.push(
            new AggregateError(
              cancellationFailures,
              "Exact owned-query cancellation could not be acknowledged; fixture state is preserved.",
            ),
          );
        if (cleanupFailures.length > 0)
          throw new AggregateError(
            cleanupFailures,
            "Owned provisioning fixture cleanup was incomplete.",
          );
        if (
          gateSucceeded &&
          workAcknowledged &&
          Date.now() < Date.parse(authority.cleanupDeadline)
        ) {
          assertBefore(
            gateCleanupDeadline,
            "successful fixture trigger teardown",
          );
          await getAdmin().unsafe(
            "drop trigger if exists identity_actor_fixture_gate_after_insert on public.users",
          );
          assertBefore(
            gateCleanupDeadline,
            "successful fixture function teardown",
          );
          await getAdmin().unsafe(
            "drop function if exists public.identity_actor_fixture_gate()",
          );
        }
      });
      finishFixtureOutcome(bodyOutcome, cleanupOutcome);
    }, 25_000);
  },
);

void pure;
void native;
