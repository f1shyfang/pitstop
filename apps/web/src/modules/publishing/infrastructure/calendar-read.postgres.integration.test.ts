import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstat, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { Socket } from "node:net";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";

const PLAN_SHA256 = "c874bb665fb04d01aba5fb0fe880af57e02f89c1a5aa6dc21cedb5a8bf6ae56d";
const TARGET_URL = "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_publishing_calendar_20261028";
const DATABASE_NAME = "slowlane_test_publishing_calendar_20261028";
const REPO_ROOT = fileURLToPath(new URL("../../../../../../..", import.meta.url));
const PLAN_PATH = "docs/slowlane/recovery/publishing-calendar-native-acceptance-plan-cloud-2026-10-28.md";
const FIXTURE_PATH = "apps/web/src/modules/publishing/infrastructure/calendar-read.postgres.integration.test.ts";
const NODE_PATH = "/workspace/slowlane-toolchain/node_modules/.bin/node";
const PNPM_PATH = "/workspace/slowlane-toolchain/node_modules/pnpm/pnpm";
const NATIVE_DATABASE_ENV = "SLOWLANE_TEST_PUBLISHING_CALENDAR_DATABASE_URL";
const NATIVE_AUTHORITY_ENV = "SLOWLANE_TEST_PUBLISHING_CALENDAR_ROOT_AUTHORITY";
const OFFLINE_BENCHMARK_ENV = "SLOWLANE_PUBLISHING_CALENDAR_OFFLINE_TOOLCHAIN_BENCHMARK";
const OFFLINE_BENCHMARK_VALUE = "run-root-approved-offline-only";
const OWNER_WORKSPACE = "00000000-0000-4000-8000-000000000001";
const TENANT_B_WORKSPACE = "00000000-0000-4000-8000-000000000002";
const OWNER_ID = "00000000-0000-4000-8000-000000000011";
const MEMBER_ID = "00000000-0000-4000-8000-000000000012";
const OUTSIDER_ID = "00000000-0000-4000-8000-000000000013";
const TENANT_B_OWNER_ID = "00000000-0000-4000-8000-000000000014";
const ACCOUNT_A = "10000000-0000-4000-8000-000000000001";
const ACCOUNT_B = "10000000-0000-4000-8000-000000000002";
const CLERK_OWNER = "calendar-native-owner";
const CLERK_MEMBER = "calendar-native-member";
const CLERK_OUTSIDER = "calendar-native-outsider";
const CLERK_TENANT_B = "calendar-native-tenant-b";
const DAY_FROM = "2026-10-01T00:00:00.000000Z";
const DAY_TO = "2026-10-02T00:00:00.000000Z";

const CANONICAL_SQL = [
  "0000_create_users.sql", "0001_sudden_salo.sql", "0002_identity_foundation.sql",
  "0003_brand.sql", "0004_intelligence.sql", "0005_planning.sql", "0006_creative.sql",
  "0007_publishing.sql", "0008_advertising.sql", "0009_performance.sql", "0010_billing.sql",
  "0011_provisioning.sql", "0012_billing_resource_allocation_workspace_id_unique.sql",
].map((name) => `apps/web/drizzle/${name}`);

// This is the complete locally loaded application/config closure for this GET fixture.
// The external grant must repeat the exact set and pin the raw bytes of every entry.
const SOURCE_CLOSURE = [
  "apps/web/src/app/api/publishing/workspaces/[workspaceId]/calendar/route.ts",
  "apps/web/src/modules/publishing/presentation/handlers.ts",
  "apps/web/src/modules/publishing/presentation/errors.ts",
  "apps/web/src/modules/publishing/composition.ts",
  "apps/web/src/modules/publishing/application/calendar.ts",
  "apps/web/src/modules/publishing/contracts.ts",
  "apps/web/src/modules/publishing/domain/errors.ts",
  "apps/web/src/modules/publishing/domain/time.ts",
  "apps/web/src/modules/publishing/infrastructure/repository.ts",
  "apps/web/src/modules/publishing/infrastructure/schema.ts",
  "apps/web/src/modules/publishing/infrastructure/audit.ts",
  "apps/web/src/modules/publishing/infrastructure/secrets.ts",
  "apps/web/src/modules/publishing/infrastructure/transport.ts",
  "apps/web/src/modules/publishing/infrastructure/oauth-protocols.ts",
  "apps/web/src/modules/publishing/infrastructure/providers/contracts.ts",
  "apps/web/src/modules/publishing/infrastructure/providers/instagram.ts",
  "apps/web/src/modules/publishing/infrastructure/providers/linkedin.ts",
  "apps/web/src/modules/publishing/infrastructure/providers/tiktok.ts",
  "apps/web/src/modules/publishing/infrastructure/providers/youtube.ts",
  "apps/web/src/modules/publishing/domain/policy.ts",
  "apps/web/src/modules/publishing/application/oauth-candidates.ts",
  "apps/web/src/modules/publishing/application/oauth-maintenance.ts",
  "apps/web/src/modules/publishing/application/oauth-connections.ts",
  "apps/web/src/modules/publishing/application/ports.ts",
  "apps/web/src/modules/identity/application/workspaces.ts",
  "apps/web/src/lib/audit.ts",
  "apps/web/src/modules/identity/domain/ids.ts",
  "apps/web/src/modules/identity/domain/cursor.ts",
  "apps/web/src/modules/identity/infrastructure/schema.ts",
  "apps/web/src/modules/users/infrastructure/schema.ts",
  "apps/web/src/lib/auth/actor.ts",
  "apps/web/src/lib/auth/workspace.ts",
  "apps/web/src/lib/api/contracts.ts",
  "apps/web/src/lib/api/errors.ts",
  "apps/web/src/lib/api/route.ts",
  "apps/web/src/lib/api/validation.ts",
  "apps/web/src/lib/db/index.ts",
  "apps/web/src/lib/db/schema.ts",
  "apps/web/src/test/server-only.ts",
  "apps/web/src/modules/publishing/infrastructure/calendar-read.postgres.integration.test.ts",
  "apps/web/vitest.config.ts",
  "apps/web/next.config.ts",
  "apps/web/tsconfig.json",
  "apps/web/package.json",
  "package.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  "packages/env/package.json",
  "packages/env/src/server-env.ts",
  "packages/env/src/index.ts",
  "packages/env/tsconfig.json",
  "apps/web/drizzle.config.ts",
];

const INHERITED_METADATA_INPUT_NAMES = [
  "0000_create_users.sql", "0001_sudden_salo.sql", "0002_identity_foundation.sql", "0007_publishing.sql",
];
const FORBIDDEN_ENV = [
  "DATABASE_URL", "DATABASE_URL_UNPOOLED", "CLERK_SECRET_KEY", "CLERK_PUBLISHABLE_KEY",
  "TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "META_APP_ID", "META_APP_SECRET", "META_GRAPH_VERSION",
  "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET",
  "LINKEDIN_VERSION", "PUBLISHING_KEYRING_ACTIVE_ID", "PUBLISHING_KEYRING_KEYS", "NODE_OPTIONS",
  "NODE_PATH", "NODE_V8_COVERAGE", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED",
];
const CHILD_ENV_KEYS = ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"] as const;
const fixtureState = vi.hoisted(() => ({ clerkUserId: null as string | null, sessionId: null as string | null }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: fixtureState.clerkUserId, sessionId: fixtureState.sessionId }),
  currentUser: async () => null,
}));

type Authority = {
  version: 1;
  purpose: "slowlane-publishing-calendar-native-acceptance";
  runId: string;
  issuedAt: string;
  workExpiresAt: string;
  cleanupExpiresAt: string;
  source: {
    head: string;
    tree: string;
    planSha256: string;
    fixtureSha256: string;
    files: Record<string, string>;
    canonicalSql: Record<string, string>;
    inheritedMetadataInputs: Record<string, string>;
  };
  tools: {
    node: { path: string; version: string; sha256: string };
    pnpm: { path: string; version: string; sha256: string };
    postgresJs: { version: string };
    drizzleOrm: { version: string };
    temporalPolyfill: { version: string };
    intlProfileSha256: string;
    referents: { roots: string[]; sha256: string };
  };
  target: {
    database: string;
    oid: string;
    role: string;
    owner: string;
    serverVersionNum: number;
    serverAddressRaw: string;
    serverPort: number;
    postmasterStartedAt: string;
    sessionUser: string;
    currentUser: string;
    schema: "public";
    otherSessions: 0;
    applicationRelations: 0;
  };
};

type AppModules = {
  GET: (request: Request) => Promise<Response>;
  requireActor: () => Promise<{ userId: string; clerkUserId: string; sessionId: string }>;
  removeMemberWithDb: (db: unknown, actor: unknown, workspaceId: string, target: string) => Promise<{ removed: boolean }>;
};

const ABSOLUTE_WORK_MS = 300_000;
const GROUP_WORK_MS = 60_000;
const SHARED_CLEANUP_MS = 20_000;
const CONNECT_TIMEOUT_SECONDS = 10;
const LOCK_TIMEOUT_MS = 5_000;
const STATEMENT_TIMEOUT_MS = 15_000;
const MAX_SQL_BARRIERS_MS = 10_000;
let authority: Authority | undefined;
let sqlUrl: string | undefined;
let client: Sql | undefined;
let appDb: ReturnType<typeof drizzle<typeof schema>> | undefined;
let app: AppModules | undefined;
let workDeadline = 0;
let workWallDeadline = 0;
let cleanupDeadline = 0;
let cleanupStarted = false;
let connectCount = 0;
let fetchCount = 0;
let calendarTimestampObservations: Array<{ parameterTypes: number[]; values: string[] }> = [];
let calendarSelectCount = 0;
let savedDbDescriptors: Map<string, PropertyDescriptor | undefined> | undefined;
let savedSocketDescriptor: PropertyDescriptor | undefined;
let savedFetchDescriptor: PropertyDescriptor | undefined;
let cleanups: Array<() => Promise<void>> = [];

function ownDataRecord(value: unknown, keys: readonly string[], label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${label} must be an object.`);
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new Error(`${label} must be a plain object.`);
  const ownKeys = Reflect.ownKeys(value);
  if (ownKeys.some((key) => typeof key !== "string") || ownKeys.length !== keys.length) throw new Error(`${label} has unexpected keys.`);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !("value" in descriptor) || descriptor.get || descriptor.set || !descriptor.enumerable) {
      throw new Error(`${label}.${key} must be an enumerable own data property.`);
    }
  }
  return value as Record<string, unknown>;
}

function strictJson(text: string, label: string): unknown {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error(`${label} is not valid JSON.`); }
  return value;
}

function authorityFromEnvironment(env: Record<string, string | undefined>): { mode: "skip" } | { mode: "native"; url: string; value: Authority } {
  const url = env[NATIVE_DATABASE_ENV];
  const text = env[NATIVE_AUTHORITY_ENV];
  if (url === undefined && text === undefined) return { mode: "skip" };
  if (url === undefined || text === undefined) throw new Error("Publishing calendar native authority is partial.");
  if (url !== TARGET_URL) throw new Error("Publishing calendar native URL does not equal the dedicated literal target.");
  for (const key of FORBIDDEN_ENV) if (env[key] !== undefined) throw new Error(`Forbidden environment variable ${key} is present.`);
  const parsed = strictJson(text, "Root authority");
  const root = ownDataRecord(parsed, ["version", "purpose", "runId", "issuedAt", "workExpiresAt", "cleanupExpiresAt", "source", "tools", "target"], "Root authority");
  if (root.version !== 1 || root.purpose !== "slowlane-publishing-calendar-native-acceptance") throw new Error("Root authority version or purpose is invalid.");
  if (typeof root.runId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{7,127}$/.test(root.runId)) throw new Error("Root authority runId is invalid.");
  const issued = Date.parse(String(root.issuedAt));
  const workEnd = Date.parse(String(root.workExpiresAt));
  const cleanupEnd = Date.parse(String(root.cleanupExpiresAt));
  const now = Date.now();
  if (![issued, workEnd, cleanupEnd].every(Number.isFinite) || issued > now || workEnd <= now || workEnd - issued > ABSOLUTE_WORK_MS || cleanupEnd < workEnd || cleanupEnd - workEnd > SHARED_CLEANUP_MS) throw new Error("Root authority wall-clock window is invalid or expired.");
  const source = ownDataRecord(root.source, ["head", "tree", "planSha256", "fixtureSha256", "files", "canonicalSql", "inheritedMetadataInputs"], "Root authority source");
  if (!/^[0-9a-f]{40}$/.test(String(source.head)) || !/^[0-9a-f]{40}$/.test(String(source.tree)) || source.planSha256 !== PLAN_SHA256 || !/^[0-9a-f]{64}$/.test(String(source.fixtureSha256))) throw new Error("Root authority source identity is invalid.");
  const files = ownDataRecord(source.files, SOURCE_CLOSURE, "Root source files");
  for (const path of SOURCE_CLOSURE) if (!/^[0-9a-f]{64}$/.test(String(files[path]))) throw new Error(`Root source pin is invalid for ${path}.`);
  const sql = ownDataRecord(source.canonicalSql, CANONICAL_SQL, "Canonical SQL pins");
  for (const path of CANONICAL_SQL) if (!/^[0-9a-f]{64}$/.test(String(sql[path]))) throw new Error(`Canonical SQL pin is invalid for ${path}.`);
  const inherited = ownDataRecord(source.inheritedMetadataInputs, INHERITED_METADATA_INPUT_NAMES, "Inherited metadata input pins");
  for (const name of INHERITED_METADATA_INPUT_NAMES) if (!/^[0-9a-f]{64}$/.test(String(inherited[name]))) throw new Error(`Inherited metadata input pin is invalid for ${name}.`);
  const tools = ownDataRecord(root.tools, ["node", "pnpm", "postgresJs", "drizzleOrm", "temporalPolyfill", "intlProfileSha256", "referents"], "Root tool pins");
  const node = ownDataRecord(tools.node, ["path", "version", "sha256"], "Root Node pin");
  const pnpm = ownDataRecord(tools.pnpm, ["path", "version", "sha256"], "Root pnpm pin");
  if (node.path !== NODE_PATH || node.version !== "v24.22.1" || !/^[0-9a-f]{64}$/.test(String(node.sha256))) throw new Error("Pinned Node identity is invalid.");
  if (pnpm.path !== PNPM_PATH || pnpm.version !== "12.14.0" || !/^[0-9a-f]{64}$/.test(String(pnpm.sha256))) throw new Error("Pinned pnpm identity is invalid.");
  for (const [key, version] of [["postgresJs", "3.4.9"], ["drizzleOrm", "0.44.7"], ["temporalPolyfill", "0.5.1"]] as const) {
    const item = ownDataRecord(tools[key], ["version"], `Root ${key} pin`);
    if (item.version !== version) throw new Error(`Pinned ${key} version is invalid.`);
  }
  if (!/^[0-9a-f]{64}$/.test(String(tools.intlProfileSha256))) throw new Error("Pinned Intl profile hash is invalid.");
  const referents = ownDataRecord(tools.referents, ["roots", "sha256"], "Root installed referents");
  if (!Array.isArray(referents.roots) || JSON.stringify(referents.roots) !== JSON.stringify(installedRoots()) || !/^[0-9a-f]{64}$/.test(String(referents.sha256))) throw new Error("Installed referent pins are invalid.");
  const target = ownDataRecord(root.target, ["database", "oid", "role", "owner", "serverVersionNum", "serverAddressRaw", "serverPort", "postmasterStartedAt", "sessionUser", "currentUser", "schema", "otherSessions", "applicationRelations"], "Root target identity");
  if (target.database !== DATABASE_NAME || !/^[1-9][0-9]*$/.test(String(target.oid)) || target.role !== "slowlane_test" || target.owner !== "slowlane_test" || target.serverVersionNum !== 180006 || typeof target.serverAddressRaw !== "string" || !target.serverAddressRaw.includes("/") || target.serverPort !== 5432 || target.schema !== "public" || target.otherSessions !== 0 || target.applicationRelations !== 0) throw new Error("Pinned native target identity is invalid.");
  if (!/^d{4}-dd-ddTdd:dd:dd(?:.d+)?Z$/.test(String(target.postmasterStartedAt)) || target.sessionUser !== "slowlane_test" || target.currentUser !== "slowlane_test") throw new Error("Pinned target session/server identity is invalid.");
  return { mode: "native", url, value: parsed as Authority };
}

function connectTargetArgs(args: readonly unknown[]): unknown[] {
  if (args.length !== 2 || !Number.isSafeInteger(args[0]) || args[0] !== 55432 || args[1] !== "127.0.0.1") throw new Error("PostgreSQL attempted an unsupported socket route.");
  return [55432, "127.0.0.1"];
}

function installedRoots(): string[] {
  return [
    resolve(REPO_ROOT, "node_modules"),
    resolve(REPO_ROOT, "apps/web/node_modules"),
    resolve("/workspace/slowlane-toolchain/node_modules"),
  ];
}

function sha256(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function cleanChildEnv(): NodeJS.ProcessEnv {
  const clean = {} as NodeJS.ProcessEnv;
  for (const key of CHILD_ENV_KEYS) if (process.env[key] !== undefined) clean[key] = process.env[key];
  return clean;
}

function runBounded(executable: string, args: string[], timeout: number): string {
  const output = execFileSync(executable, args, { cwd: REPO_ROOT, env: cleanChildEnv(), encoding: "utf8", timeout, maxBuffer: 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  return output.trim();
}

async function hashInstalledReferents(roots: string[]): Promise<string> {
  const records: string[] = [];
  const seenDirectories = new Set<string>();
  const seenFiles = new Set<string>();
  const walk = async (absolute: string, logical: string): Promise<void> => {
    if (authority) assertWorkBudget();
    const info = await lstat(absolute);
    const mode = (info.mode & 0o7777).toString(8);
    if (info.isSymbolicLink()) {
      const target = await readlinkSafe(absolute);
      records.push(`L\0${logical}\0${mode}\0${target}`);
      const real = await realpath(absolute);
      const followed = await stat(absolute);
      if (followed.isDirectory()) await directory(real, logical);
      else if (followed.isFile()) await file(real, logical, followed, mode);
      return;
    }
    if (info.isDirectory()) await directory(absolute, logical);
    else if (info.isFile()) await file(absolute, logical, info, mode);
    else records.push(`O\0${logical}\0${mode}\0${info.size}`);
  };
  const directory = async (absolute: string, logical: string): Promise<void> => {
    if (authority) assertWorkBudget();
    const info = await stat(absolute);
    const id = `${info.dev}:${info.ino}`;
    if (seenDirectories.has(id)) { records.push(`DREF\0${logical}\0${id}`); return; }
    seenDirectories.add(id);
    records.push(`D\0${logical}\0${(info.mode & 0o7777).toString(8)}`);
    const names = (await readdir(absolute)).sort((a, b) => a.localeCompare(b, "en"));
    for (const name of names) await walk(join(absolute, name), logical ? `${logical}/${name}` : name);
  };
  const file = async (absolute: string, logical: string, info: Awaited<ReturnType<typeof stat>>, mode: string): Promise<void> => {
    if (authority) assertWorkBudget();
    const id = `${info.dev}:${info.ino}`;
    if (seenFiles.has(id)) { records.push(`FREF\0${logical}\0${id}`); return; }
    seenFiles.add(id);
    const bytes = await readFile(absolute);
    records.push(`F\0${logical}\0${mode}\0${info.size}\0${sha256(bytes)}`);
  };
  const pairs = roots.map((root) => [root, root] as const).sort(([a], [b]) => a.localeCompare(b, "en"));
  for (const [root, logical] of pairs) await walk(root, logical);
  return sha256(records.join("\n"));
}

async function readlinkSafe(path: string): Promise<string> {
  const { readlink } = await import("node:fs/promises");
  return readlink(path);
}

async function verifySourceAndToolPins(value: Authority): Promise<void> {
  assertWorkBudget();
  if (await realpath(process.execPath) !== await realpath(NODE_PATH) || process.version !== value.tools.node.version) throw new Error("Native process is not the pinned Node executable/version.");
  const nodeBytes = await readFile(NODE_PATH);
  if (sha256(nodeBytes) !== value.tools.node.sha256) throw new Error("Pinned Node executable bytes changed.");
  const pnpmBytes = await readFile(PNPM_PATH);
  if (sha256(pnpmBytes) !== value.tools.pnpm.sha256) throw new Error("Pinned pnpm executable bytes changed.");
  if (runBounded(PNPM_PATH, ["--version"], 2_000) !== value.tools.pnpm.version) throw new Error("Pinned pnpm executable reports the wrong version.");
  const git = runBounded("git", ["rev-parse", "HEAD", "HEAD^{tree}"], 1_000).split("\n");
  if (git[0] !== value.source.head || git[1] !== value.source.tree) throw new Error("Current Git HEAD/tree differs from root authority.");
  const status = runBounded("git", ["status", "--porcelain=v1", "--untracked-files=all"], 1_000);
  if (status !== "") throw new Error("Native source checkout is not clean.");
  if (sha256(await readFile(join(REPO_ROOT, PLAN_PATH))) !== PLAN_SHA256) throw new Error("Acceptance plan bytes changed.");
  const fileBytes = await readFile(join(REPO_ROOT, FIXTURE_PATH));
  if (sha256(fileBytes) !== value.source.fixtureSha256) throw new Error("Native fixture bytes differ from root authority.");
  for (const path of SOURCE_CLOSURE) {
    assertWorkBudget();
    if (sha256(await readFile(join(REPO_ROOT, path))) !== value.source.files[path]) throw new Error(`Source bytes differ from root authority: ${path}`);
  }
  for (const path of CANONICAL_SQL) {
    assertWorkBudget();
    if (sha256(await readFile(join(REPO_ROOT, path))) !== value.source.canonicalSql[path]) throw new Error(`Canonical SQL bytes differ from root authority: ${path}`);
  }
  for (const name of INHERITED_METADATA_INPUT_NAMES) {
    const path = `apps/web/drizzle/${name}`;
    if (value.source.inheritedMetadataInputs[name] !== value.source.canonicalSql[path]) throw new Error(`Inherited metadata raw input pin does not match canonical source bytes: ${name}`);
  }
  if (sha256(JSON.stringify({ node: process.versions.node, icu: process.versions.icu, tz: process.env.TZ ?? null, zone: new Intl.DateTimeFormat().resolvedOptions().timeZone, temporal: "0.5.1" })) !== value.tools.intlProfileSha256) throw new Error("Node Intl/ICU/timezone profile differs from root authority.");
  const referentsHash = await hashInstalledReferents(value.tools.referents.roots);
  if (referentsHash !== value.tools.referents.sha256) throw new Error("Installed dependency referents differ from root authority.");
}

function assertWorkBudget(): void {
  if (performance.now() >= workDeadline || Date.now() >= workWallDeadline) throw new Error("Publishing calendar native work deadline expired.");
}

function assertGroupBudget(start: number): void {
  assertWorkBudget();
  if (performance.now() - start >= GROUP_WORK_MS) throw new Error("Publishing calendar matrix group deadline expired.");
}

function startGroup(): number {
  assertWorkBudget();
  return performance.now();
}

function setCleanupDeadline(): void {
  if (cleanupStarted) return;
  cleanupStarted = true;
  const authorityCleanupRemaining = authority ? Date.parse(authority.cleanupExpiresAt) - Date.now() : SHARED_CLEANUP_MS;
  cleanupDeadline = Math.min(performance.now() + SHARED_CLEANUP_MS, workDeadline + SHARED_CLEANUP_MS, performance.now() + authorityCleanupRemaining);
}

function assertCleanupBudget(): void {
  if (!cleanupStarted || performance.now() >= cleanupDeadline || (authority && Date.now() >= Date.parse(authority.cleanupExpiresAt))) throw new Error("Shared native cleanup deadline expired.");
}

function dbGlobal(): Record<string, unknown> {
  return globalThis as typeof globalThis & Record<string, unknown>;
}

function installAppDbBinding(database: ReturnType<typeof drizzle<typeof schema>>, sqlClient: Sql): void {
  const globals = dbGlobal();
  savedDbDescriptors = new Map(["__slowlaneDb", "__slowlanePostgres"].map((key) => [key, Object.getOwnPropertyDescriptor(globals, key)]));
  for (const key of ["__slowlaneDb", "__slowlanePostgres"]) {
    const descriptor = Object.getOwnPropertyDescriptor(globals, key);
    if (descriptor && !descriptor.configurable) throw new Error(`Cannot safely bind existing global database descriptor ${key}.`);
  }
  Object.defineProperty(globals, "__slowlaneDb", { configurable: true, enumerable: true, writable: true, value: database });
  Object.defineProperty(globals, "__slowlanePostgres", { configurable: true, enumerable: true, writable: true, value: sqlClient });
}

function restoreDbBinding(): void {
  if (!savedDbDescriptors) return;
  const globals = dbGlobal();
  for (const [key, descriptor] of savedDbDescriptors) {
    if (descriptor) Object.defineProperty(globals, key, descriptor);
    else Reflect.deleteProperty(globals, key);
  }
  savedDbDescriptors = undefined;
}

async function installNetworkGuards(): Promise<void> {
  savedSocketDescriptor = Object.getOwnPropertyDescriptor(Socket.prototype, "connect");
  savedFetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  if (!savedSocketDescriptor || !("value" in savedSocketDescriptor) || typeof savedSocketDescriptor.value !== "function") throw new Error("Socket.connect descriptor is not an own function.");
  const originalConnect = savedSocketDescriptor.value as (...args: unknown[]) => unknown;
  Object.defineProperty(Socket.prototype, "connect", {
    ...savedSocketDescriptor,
    value: function (this: Socket, ...args: unknown[]) {
      connectCount += 1;
      const safeArgs = connectTargetArgs(args);
      return Reflect.apply(originalConnect, this, safeArgs);
    },
  });
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    enumerable: savedFetchDescriptor?.enumerable ?? true,
    writable: true,
    value: async () => { fetchCount += 1; throw new Error("Publishing calendar GET attempted HTTP fetch."); },
  });
}

function restoreNetworkGuards(): void {
  if (savedSocketDescriptor) Object.defineProperty(Socket.prototype, "connect", savedSocketDescriptor);
  if (savedFetchDescriptor) Object.defineProperty(globalThis, "fetch", savedFetchDescriptor);
  else Reflect.deleteProperty(globalThis, "fetch");
  savedSocketDescriptor = undefined;
  savedFetchDescriptor = undefined;
}

function makeRequest(workspaceId = OWNER_WORKSPACE, query = `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&limit=50`): Request {
  return new Request(`http://127.0.0.1:3200/api/publishing/workspaces/${workspaceId}/calendar?${query}`);
}

async function getCalendar(workspaceId?: string, query?: string): Promise<{ response: Response; body: any }> {
  assertWorkBudget();
  if (!app) throw new Error("Calendar application modules are not loaded.");
  const response = await app.GET(makeRequest(workspaceId, query));
  assertWorkBudget();
  let body: any;
  try { body = await response.json(); } catch { throw new Error("Calendar GET returned invalid JSON."); }
  return { response, body };
}

async function seedIdentity(): Promise<void> {
  assertWorkBudget();
  await client!.unsafe("SET TIME ZONE 'UTC'");
  await client!.begin(async (tx) => {
    await tx.unsafe(`INSERT INTO users(id,email,clerk_user_id) VALUES
      ('${OWNER_ID}','owner@calendar.test','${CLERK_OWNER}'),
      ('${MEMBER_ID}','member@calendar.test','${CLERK_MEMBER}'),
      ('${OUTSIDER_ID}','outsider@calendar.test','${CLERK_OUTSIDER}'),
      ('${TENANT_B_OWNER_ID}','tenant-b@calendar.test','${CLERK_TENANT_B}')`);
    await tx.unsafe(`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES
      ('${OWNER_WORKSPACE}','Calendar A','${OWNER_ID}'),
      ('${TENANT_B_WORKSPACE}','Calendar B','${TENANT_B_OWNER_ID}')`);
    await tx.unsafe(`INSERT INTO identity_memberships(workspace_id,user_id) VALUES
      ('${OWNER_WORKSPACE}','${OWNER_ID}'),('${OWNER_WORKSPACE}','${MEMBER_ID}'),
      ('${OWNER_WORKSPACE}','${OUTSIDER_ID}'),('${TENANT_B_WORKSPACE}','${TENANT_B_OWNER_ID}')`);
  });
  await client!.unsafe(`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name)
    VALUES ('${ACCOUNT_A}','${OWNER_WORKSPACE}','instagram','calendar-account-a','Calendar A'),
           ('${ACCOUNT_B}','${TENANT_B_WORKSPACE}','youtube','calendar-account-b','Calendar B')`);
}

async function seedPlacement(input: {
  id: string; workspaceId?: string; ownerId?: string; accountId?: string; state?: string; reason?: string | null;
  currentRevision?: number; snapshots: Array<{ revision: number; at: string; zone?: string; offset?: string }>;
}): Promise<void> {
  assertWorkBudget();
  const workspaceId = input.workspaceId ?? OWNER_WORKSPACE;
  const ownerId = input.ownerId ?? OWNER_ID;
  const accountId = input.accountId ?? ACCOUNT_A;
  await client!.begin(async (tx) => {
    await tx.unsafe(`INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,state,reason,current_revision,created_by)
      VALUES ($1,$2,$1,repeat('a',64),$3,$4,$5,$6)`, [input.id, workspaceId, input.state ?? "scheduled", input.reason ?? null, input.currentRevision ?? 1, ownerId]);
    for (const snapshot of input.snapshots) {
      await tx.unsafe(`INSERT INTO publishing_placement_snapshots(
        workspace_id,placement_id,revision,creative_version_id,media_id,media_sha256,media_bytes,
        media_content_type,account_id,mode,caption,audience,disclosures,disclosure_policy_revision,
        source_revision,provider_options,scheduled_at,time_zone,chosen_offset,snapshot_digest
      ) VALUES ($1,$2,$3,$4,$5,repeat('b',64),1,'image/png',$6,'instagram_reels','fixture','public',
        '[]'::jsonb,1,1,'{}'::jsonb,$7::timestamptz,$8,$9,repeat('c',64))`, [
        workspaceId, input.id, snapshot.revision,
        `20000000-0000-4000-8000-${String(snapshot.revision).padStart(12, "0")}`,
        `30000000-0000-4000-8000-${String(snapshot.revision).padStart(12, "0")}`,
        accountId, snapshot.at, snapshot.zone ?? "UTC", snapshot.offset ?? "+00:00",
      ]);
    }
  });
}

function actorSession(clerkUserId: string | null): void {
  fixtureState.clerkUserId = clerkUserId;
  fixtureState.sessionId = clerkUserId ? `session-${clerkUserId}` : null;
}

async function readIdentityAndDomainSnapshot(): Promise<Record<string, string>> {
  assertWorkBudget();
  const rows = await client!.unsafe<{ name: string }[]>(`SELECT tablename AS name FROM pg_tables
    WHERE schemaname='public' AND (tablename LIKE 'identity_%' OR tablename LIKE 'publishing_%'
      OR tablename LIKE 'billing_%' OR tablename LIKE 'creative_%' OR tablename='users') ORDER BY tablename`);
  const snapshot: Record<string, string> = {};
  for (const row of rows) {
    assertWorkBudget();
    const table = row.name;
    if (!/^[a-z0-9_]+$/.test(table)) throw new Error("Unexpected table name in whole-row snapshot.");
    const result = await client!.unsafe<{ rows: string | null }[]>(`SELECT jsonb_agg(to_jsonb(t)::text ORDER BY to_jsonb(t)::text)::text AS rows FROM public."${table}" t`);
    snapshot[table] = result[0]?.rows ?? "null";
  }
  return snapshot;
}

async function setupNative(value: Authority, url: string): Promise<void> {
  authority = value;
  sqlUrl = url;
  const windowStart = Date.now();
  workWallDeadline = Math.min(Date.parse(value.workExpiresAt), windowStart + ABSOLUTE_WORK_MS);
  workDeadline = performance.now() + Math.max(0, workWallDeadline - Date.now());
  cleanupStarted = false;
  cleanups = [];
  await verifySourceAndToolPins(value);
  assertWorkBudget();
  await installNetworkGuards();
  client = postgres(url, {
    max: 5,
    prepare: false,
    fetch_types: false,
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    idle_timeout: 10,
    connection: { statement_timeout: STATEMENT_TIMEOUT_MS, lock_timeout: LOCK_TIMEOUT_MS, timezone: "UTC" },
    debug: (_connection, query, parameters, types) => {
      assertWorkBudget();
      if (query.includes("publishing_placement_snapshots") && query.includes("scheduled_at")) {
        if (/^\s*select\b/i.test(query)) calendarSelectCount += 1;
        const values = parameters.filter((item): item is string => typeof item === "string" && /^\d{4}-\d\d-\d\dT.*Z$/.test(item));
        calendarTimestampObservations.push({ parameterTypes: types.slice(), values });
      }
    },
  });
  cleanups.push(async () => { setCleanupDeadline(); assertCleanupBudget(); await client!.end({ timeout: Math.max(0.001, (cleanupDeadline - performance.now()) / 1000) }); assertCleanupBudget(); });
  appDb = drizzle(client, { schema });
  installAppDbBinding(appDb, client);
  const preflight = await client.unsafe<{ database: string; oid: string; role: string; owner: string; version: number; address: string | null; port: number; started: string; sessionUser: string; currentUser: string; schema: string | null; otherSessions: number; applicationRelations: number }[]>(`SELECT current_database() AS database, d.oid::text AS oid, current_user AS role,
    pg_get_userbyid(d.datdba) AS owner, current_setting('server_version_num')::int AS version,
    inet_server_addr()::text AS address, inet_server_port() AS port,
    to_char(pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started,
    session_user AS "sessionUser", current_user AS "currentUser", current_schema() AS schema,
    (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS "otherSessions",
    (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')) AS "applicationRelations"
    FROM pg_database d WHERE d.datname=current_database()`);
  const actual = preflight[0];
  const target = value.target;
  if (!actual || actual.database !== target.database || actual.oid !== target.oid || actual.role !== target.role || actual.owner !== target.owner || actual.version !== target.serverVersionNum || actual.address !== target.serverAddressRaw || actual.port !== target.serverPort || actual.started !== target.postmasterStartedAt || actual.sessionUser !== target.sessionUser || actual.currentUser !== target.currentUser || actual.schema !== target.schema || actual.otherSessions !== 0 || actual.applicationRelations !== 0) throw new Error("Fresh native database preflight did not match Root's independent target attestation.");
  for (const path of CANONICAL_SQL) {
    assertWorkBudget();
    const contents = await readFile(join(REPO_ROOT, path), "utf8");
    if (sha256(contents) !== value.source.canonicalSql[path]) throw new Error(`Canonical SQL hash mismatch: ${path}`);
    await client.unsafe(contents);
  }
  await seedIdentity();
  vi.resetModules();
  const route = await import("@/app/api/publishing/workspaces/[workspaceId]/calendar/route");
  const auth = await import("@/lib/auth/actor");
  const identity = await import("@/modules/identity/application/workspaces");
  app = { GET: route.GET, requireActor: auth.requireActor, removeMemberWithDb: identity.removeMemberWithDb as AppModules["removeMemberWithDb"] };
  const actualDb = await import("@/lib/db");
  if (actualDb.getDb() !== appDb) throw new Error("Actual getDb() did not return the externally bound PostgreSQL AppDb.");
}

async function teardownNative(): Promise<void> {
  fixtureState.clerkUserId = null;
  fixtureState.sessionId = null;
  setCleanupDeadline();
  let cleanupError: unknown;
  try {
    for (const cleanup of [...cleanups].reverse()) {
      if (performance.now() >= cleanupDeadline) break;
      try { await cleanup(); } catch (error) { cleanupError ??= error; }
    }
  } finally {
    restoreDbBinding();
    restoreNetworkGuards();
    client = undefined;
    appDb = undefined;
    app = undefined;
    vi.resetModules();
  }
  if (cleanupError) throw cleanupError;
}

function makeCursor(payload: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}

function scopeCursor(id: string, at: string, zone = "UTC", from = DAY_FROM, to = DAY_TO): string {
  return makeCursor({ v: 1, workspaceId: OWNER_WORKSPACE, from, to, timeZone: zone, scheduledAt: at, placementId: id });
}

async function seedBoundaryRows(): Promise<string[]> {
  const instants = [
    "2026-09-30T23:59:59.999999Z", "2026-10-01T00:00:00.000000Z", "2026-10-01T00:00:00.000001Z",
    "2026-10-01T23:59:59.999999Z", "2026-10-02T00:00:00.000000Z", "2026-10-02T00:00:00.000001Z",
  ];
  const ids = ["40000000-0000-4000-8000-000000000001", "40000000-0000-4000-8000-000000000002", "40000001-0000-0000-0000-000000000003", "40000000-0000-4000-8000-000000000004", "40000000-0000-4000-8000-000000000005", "40000000-0000-4000-8000-000000000006"];
  for (let index = 0; index < ids.length; index += 1) await seedPlacement({ id: ids[index]!, snapshots: [{ revision: 1, at: instants[index]! }] });
  return ids;
}

async function expectValidation(query: string, workspaceId = OWNER_WORKSPACE): Promise<void> {
  const selectsBefore = calendarSelectCount;
  const { response, body } = await getCalendar(workspaceId, query);
  expect(response.status).toBe(400);
  expect(body.error?.code).toBe("VALIDATION_ERROR");
  expect(JSON.stringify(body)).not.toMatch(/postgres|postgresql|syntax error|database|driver/i);
  expect(calendarSelectCount).toBe(selectsBefore);
}

async function waitForObservedBlocker(input: {
  queryFragment: string;
  blockerPid: number;
  start: number;
}): Promise<{ pid: number; backendStart: string; query: string; blockers: number[] }> {
  const deadline = Math.min(performance.now() + MAX_SQL_BARRIERS_MS, workDeadline);
  while (performance.now() < deadline) {
    assertGroupBudget(input.start);
  const rows = await client!.unsafe<{ pid: number; backendStart: string; query: string; blockers: number[] }[]>(`SELECT a.pid,
        to_char(a.backend_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "backendStart",
        a.query, pg_blocking_pids(a.pid) AS blockers
      FROM pg_stat_activity a
      WHERE a.datname=current_database() AND a.pid<>pg_backend_pid()
        AND a.state='active' AND a.wait_event_type='Lock'
        AND a.query ILIKE $1
      ORDER BY a.backend_start`, [`%${input.queryFragment}%`]);
    const blocked = rows.find((row) => row.blockers.includes(input.blockerPid));
    if (blocked) return blocked;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
  }
  throw new Error(`PostgreSQL did not expose the expected lock wait on ${input.queryFragment}.`);
}

async function backendIdentity(pid: number): Promise<{ pid: number; backendStart: string }> {
  const rows = await client!.unsafe<{ pid: number; backendStart: string }[]>(`SELECT pid,
      to_char(backend_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "backendStart"
    FROM pg_stat_activity WHERE pid=$1 AND datname=current_database()`, [pid]);
  if (!rows[0]) throw new Error(`Owned PostgreSQL backend ${pid} is absent.`);
  return rows[0];
}

async function assertNoWriteAgainst(before: Record<string, string>): Promise<void> {
  expect(await readIdentityAndDomainSnapshot()).toEqual(before);
}

async function assertOnlyActualMemberRemoval(before: Record<string, string>, after: Record<string, string>): Promise<void> {
  const expectedTables = new Set(Object.keys(before));
  expect(Object.keys(after).sort()).toEqual([...expectedTables].sort());
  for (const table of expectedTables) {
    if (table !== "identity_memberships" && table !== "identity_audit_events") {
      expect(after[table], `${table} changed during member removal`).toBe(before[table]);
    }
  }
  const memberRows = (value: string) => (JSON.parse(value) as string[] | null ?? []).map((row) => JSON.parse(row) as Record<string, unknown>);
  const oldMemberships = memberRows(before.identity_memberships ?? "null");
  const newMemberships = memberRows(after.identity_memberships ?? "null");
  expect(oldMemberships.filter((row) => row.workspace_id === OWNER_WORKSPACE && row.user_id === MEMBER_ID)).toHaveLength(1);
  expect(newMemberships).toEqual(oldMemberships.filter((row) => !(row.workspace_id === OWNER_WORKSPACE && row.user_id === MEMBER_ID)));
  const oldAudit = memberRows(before.identity_audit_events ?? "null");
  const newAudit = memberRows(after.identity_audit_events ?? "null");
  expect(newAudit).toHaveLength(oldAudit.length + 1);
  expect(newAudit.filter((row) => row.action === "identity.member.removed" && row.target_id === MEMBER_ID && row.workspace_id === OWNER_WORKSPACE)).toHaveLength(1);
  expect(newAudit.filter((row) => !(row.action === "identity.member.removed" && row.target_id === MEMBER_ID && row.workspace_id === OWNER_WORKSPACE))).toEqual(oldAudit);
}

async function assertOnlyCurrentRevisionChange(
  before: Record<string, string>,
  after: Record<string, string>,
  placementId: string,
  expectedRevision: number,
): Promise<void> {
  for (const table of Object.keys(before)) if (table !== "publishing_placements") expect(after[table], `${table} changed during revision fixture setup`).toBe(before[table]);
  const parse = (value: string) => (JSON.parse(value) as string[] | null ?? []).map((row) => JSON.parse(row) as Record<string, unknown>);
  const oldRows = parse(before.publishing_placements ?? "null");
  const newRows = parse(after.publishing_placements ?? "null");
  expect(newRows).toHaveLength(oldRows.length);
  for (const previous of oldRows) {
    const current = newRows.find((row) => row.id === previous.id);
    expect(current).toBeDefined();
    if (previous.id === placementId) {
      expect(previous.current_revision).toBe(expectedRevision === 1 ? 2 : 1);
      expect(current?.current_revision).toBe(expectedRevision);
      const previousWithoutRevision = { ...previous };
      const currentWithoutRevision = { ...current };
      delete previousWithoutRevision.current_revision;
      delete currentWithoutRevision.current_revision;
      expect(currentWithoutRevision).toEqual(previousWithoutRevision);
    } else {
      expect(current).toEqual(previous);
    }
  }
}

function workloadMode(): { mode: "skip" } | { mode: "native"; url: string; authority: Authority } {
  const selected = authorityFromEnvironment(process.env);
  const bench = process.env[OFFLINE_BENCHMARK_ENV];
  if (bench !== undefined && bench !== OFFLINE_BENCHMARK_VALUE) throw new Error(`${OFFLINE_BENCHMARK_ENV} is malformed.`);
  if (selected.mode === "skip") return { mode: "skip" };
  return { mode: "native", url: selected.url, authority: selected.value };
}

const selectedMode = workloadMode();

describe("native Publishing current-snapshot calendar GET", () => {
  beforeAll(async () => {
    if (selectedMode.mode === "native") await setupNative(selectedMode.authority, selectedMode.url);
  }, 310_000);
  afterAll(async () => {
    if (selectedMode.mode === "native") await teardownNative();
  }, 25_000);

  it.skipIf(selectedMode.mode === "skip")("validates the native target and executes the bounded actual-GET matrix", async () => {
    if (selectedMode.mode !== "native") return;
    const start = startGroup();
    const ids = await seedBoundaryRows();
    const boundaryBeforeRead = await readIdentityAndDomainSnapshot();
    actorSession(CLERK_OWNER);
    const boundary = await getCalendar();
    expect(boundary.response.status).toBe(200);
    expect(boundary.body.data.items.map((item: any) => item.placementId)).toEqual(ids.slice(1, 4).sort((left, right) => left.localeCompare(right)));
    expect(boundary.body.data.items.map((item: any) => item.scheduledAt)).toEqual([
      "2026-10-01T00:00:00.000000Z", "2026-10-01T00:00:00.000001Z", "2026-10-01T23:59:59.999999Z",
    ]);
    expect(boundary.body.data.coverage).toEqual({ dateBasis: "current_snapshot_scheduled_at", plannedDrafts: "unavailable" });
    expect(calendarTimestampObservations.some((entry) => entry.values.includes(DAY_FROM) && entry.values.includes(DAY_TO))).toBe(true);
    await assertNoWriteAgainst(boundaryBeforeRead);
    assertGroupBudget(start);

    const microStart = startGroup();
    const microId = "40000000-0000-4000-8000-000000000010";
    const microNextId = "40000000-0000-4000-8000-000000000011";
    await seedPlacement({ id: microId, snapshots: [{ revision: 1, at: "2026-10-01T12:00:00.000001Z" }] });
    await seedPlacement({ id: microNextId, snapshots: [{ revision: 1, at: "2026-10-01T12:00:00.000002Z" }] });
    const microBeforeRead = await readIdentityAndDomainSnapshot();
    const micro = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent("2026-10-01T12:00:00.000001Z")}&to=${encodeURIComponent("2026-10-01T12:00:00.000002Z")}&timezone=UTC&limit=1`);
    expect(micro.response.status).toBe(200);
    expect(micro.body.data.items.map((item: any) => item.placementId)).toContain(microId);
    const microScope = `from=${encodeURIComponent("2026-10-01T12:00:00.000001Z")}&to=${encodeURIComponent("2026-10-01T12:00:00.000003Z")}&timezone=UTC&limit=1`;
    const firstMicroPage = await getCalendar(OWNER_WORKSPACE, microScope);
    expect(firstMicroPage.body.data.items[0]?.placementId).toBe(microId);
    expect(firstMicroPage.body.data.nextCursor).toBeTruthy();
    const resumed = await getCalendar(OWNER_WORKSPACE, `${microScope}&cursor=${encodeURIComponent(firstMicroPage.body.data.nextCursor)}`);
    expect(resumed.response.status).toBe(200);
    expect(resumed.body.data.items[0]?.placementId).toBe(microNextId);
    expect(resumed.body.data.items[0]?.scheduledAt).toBe("2026-10-01T12:00:00.000002Z");
    expect(calendarTimestampObservations.some((entry) => entry.values.includes("2026-10-01T12:00:00.000001Z"))).toBe(true);
    await assertNoWriteAgainst(microBeforeRead);
    assertGroupBudget(microStart);

    const pagingStart = startGroup();
    const tiedIds = ["40000000-0000-4000-8000-000000000021", "40000001-0000-0000-0000-000000000003", "ffffffff-ffff-ffff-ffff-ffffffffffff"];
    for (const id of tiedIds) await seedPlacement({ id, snapshots: [{ revision: 1, at: "2026-10-01T14:00:00.000001Z" }] });
    const pagingBeforeRead = await readIdentityAndDomainSnapshot();
    const all = [...tiedIds].sort((a, b) => a.localeCompare(b));
    const pages: string[] = [];
    let cursor: string | null = null;
    do {
      const query = `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const page = await getCalendar(OWNER_WORKSPACE, query);
      expect(page.response.status).toBe(200);
      pages.push(...page.body.data.items.map((item: any) => item.placementId));
      if (page.body.data.items.length === 1 && page.body.data.nextCursor) {
        const decoded = JSON.parse(Buffer.from(page.body.data.nextCursor, "base64url").toString("utf8"));
        expect(decoded.placementId).toBe(page.body.data.items[0].placementId);
      }
      cursor = page.body.data.nextCursor;
      assertGroupBudget(pagingStart);
    } while (cursor);
    expect(pages).toEqual([...ids.slice(1, 4), microId, microNextId, ...all].sort((a, b) => {
      const leftAt = ids.indexOf(a) >= 1 && ids.indexOf(a) <= 3 ? ["2026-10-01T00:00:00.000000Z", "2026-10-01T00:00:00.000001Z", "2026-10-01T23:59:59.999999Z"][ids.indexOf(a) - 1]! : a === microId ? "2026-10-01T12:00:00.000001Z" : a === microNextId ? "2026-10-01T12:00:00.000002Z" : "2026-10-01T14:00:00.000001Z";
      const rightAt = ids.indexOf(b) >= 1 && ids.indexOf(b) <= 3 ? ["2026-10-01T00:00:00.000000Z", "2026-10-01T00:00:00.000001Z", "2026-10-01T23:59:59.999999Z"][ids.indexOf(b) - 1]! : b === microId ? "2026-10-01T12:00:00.000001Z" : b === microNextId ? "2026-10-01T12:00:00.000002Z" : "2026-10-01T14:00:00.000001Z";
      return leftAt.localeCompare(rightAt) || a.localeCompare(b);
    }));
    await assertNoWriteAgainst(pagingBeforeRead);

    const validationStart = startGroup();
    const validationBeforeRead = await readIdentityAndDomainSnapshot();
    const goodCursorScope = { v: 1, workspaceId: OWNER_WORKSPACE, from: DAY_FROM, to: DAY_TO, timeZone: "UTC", scheduledAt: "2026-10-01T00:00:00.000001Z", placementId: ids[1] };
    const badCursor = [
      makeCursor({ workspaceId: OWNER_WORKSPACE, v: 1, from: DAY_FROM, to: DAY_TO, timeZone: "UTC", scheduledAt: goodCursorScope.scheduledAt, placementId: ids[1] }),
      makeCursor({ ...goodCursorScope, extra: true }),
      makeCursor({ v: 1, workspaceId: OWNER_WORKSPACE, from: DAY_FROM, to: DAY_TO, timeZone: "UTC", scheduledAt: goodCursorScope.scheduledAt }),
      makeCursor({ ...goodCursorScope, v: 2 }),
      makeCursor({ ...goodCursorScope, placementId: "00000000-0000-0000-0000-00000000000g" }),
      makeCursor({ ...goodCursorScope, scheduledAt: "2026-10-01T00:00:00.00001Z" }),
      makeCursor({ ...goodCursorScope, scheduledAt: DAY_TO }),
      makeCursor({ ...goodCursorScope, workspaceId: TENANT_B_WORKSPACE }),
      makeCursor({ ...goodCursorScope, from: "2026-10-01T00:00:00.000001Z" }),
      makeCursor({ ...goodCursorScope, timeZone: "Australia/Sydney" }),
    ];
    for (const query of [
      "from=bad&to=2026-10-02T00%3A00%3A00Z&timezone=UTC", `from=${encodeURIComponent("2026-10-01T00:00:00.000000001Z")}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC`,
      `from=${encodeURIComponent(DAY_TO)}&to=${encodeURIComponent(DAY_FROM)}&timezone=UTC`, `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent("2027-02-01T00:00:00Z")}&timezone=UTC`,
      `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=+05:30`, `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=Z`,
      `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&extra=1`,
      `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&limit=01`,
      `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&limit=101`,
      `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&limit=1.0`,
      `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&timezone=UTC`,
      `from=${encodeURIComponent(DAY_FROM)}&from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC`,
      ...badCursor.map((cursor) => `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&cursor=${encodeURIComponent(cursor)}`),
      `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&cursor=${encodeURIComponent(`${makeCursor(goodCursorScope)}=`)}`,
      `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&cursor=${"A".repeat(2049)}`,
      `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&cursor=${encodeURIComponent(makeCursor({ v: 1, workspaceId: OWNER_WORKSPACE, from: DAY_FROM, to: DAY_TO, timeZone: "UTC", scheduledAt: "2026-10-01T00:00:00.000000001Z", placementId: ids[1] }))}`,
    ]) { await expectValidation(query); assertGroupBudget(validationStart); }
    const malformed = await expectValidation(`from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&cursor=%25%25%25`);
    void malformed;
    await assertNoWriteAgainst(validationBeforeRead);
    assertGroupBudget(validationStart);

    const rangeStart = startGroup();
    const extremeIds = ["40000000-0000-4000-8000-000000000031", "40000000-0000-4000-8000-000000000032"];
    await seedPlacement({ id: extremeIds[0]!, snapshots: [{ revision: 1, at: "0001-01-01T00:00:00.000001Z" }] });
    await seedPlacement({ id: extremeIds[1]!, snapshots: [{ revision: 1, at: "9999-12-31T12:00:00.000001Z" }] });
    const rangeBeforeRead = await readIdentityAndDomainSnapshot();
    for (const [from, to] of [["0001-01-01T00:00:00.000000Z", "0001-01-01T00:00:00.000002Z"], ["9999-12-31T12:00:00.000000Z", "9999-12-31T12:00:00.000002Z"]]) {
      const edge = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&timezone=UTC`);
      expect(edge.response.status).toBe(200);
      expect(edge.body.data.items.map((item: any) => item.scheduledAt)).toContain(from.replace("000000Z", "000001Z"));
    }
    await expectValidation(`from=${encodeURIComponent("0000-12-31T23:59:59.000000Z")}&to=${encodeURIComponent("0001-01-01T00:00:01.000000Z")}&timezone=UTC`);
    await expectValidation(`from=${encodeURIComponent("+010000-01-01T00:00:00Z")}&to=${encodeURIComponent("+010000-01-01T00:00:01Z")}&timezone=UTC`);
    await assertNoWriteAgainst(rangeBeforeRead);
    assertGroupBudget(rangeStart);

    const dstStart = startGroup();
    const dstIds = ["40000000-0000-4000-8000-000000000041", "40000000-0000-4000-8000-000000000042", "40000000-0000-4000-8000-000000000043", "40000000-0000-4000-8000-000000000044", "40000000-0000-4000-8000-000000000045"];
    const dstRows = [
      ["2026-04-04T15:30:00.000001Z", "Australia/Sydney", "+11:00"],
      ["2026-04-04T16:30:00.000001Z", "Australia/Sydney", "+10:00"],
      ["2026-10-03T15:00:00.000001Z", "Australia/Lord_Howe", "+10:30"],
      ["2026-10-03T15:30:00.000001Z", "Australia/Lord_Howe", "+11:00"],
      ["2026-12-31T23:30:00.000001Z", "Pacific/Kiritimati", "+14:00"],
    ];
    for (let index = 0; index < dstRows.length; index += 1) {
      const [at, zone, offset] = dstRows[index]!;
      await seedPlacement({ id: dstIds[index]!, snapshots: [{ revision: 1, at, zone, offset }] });
    }
    const dstBeforeRead = await readIdentityAndDomainSnapshot();
    const foldQuery = `from=${encodeURIComponent("2026-04-04T13:00:00Z")}&to=${encodeURIComponent("2026-04-05T14:00:00Z")}&timezone=Australia/Sydney`;
    const fold = await getCalendar(OWNER_WORKSPACE, foldQuery);
    expect(fold.response.status).toBe(200);
    expect(fold.body.data.items.filter((item: any) => dstIds.slice(0, 2).includes(item.placementId)).map((item: any) => [item.displayTime, item.displayOffset])).toEqual([["02:30:00.000001", "+11:00"], ["02:30:00.000001", "+10:00"]]);
    const sameRangeUtc = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent("2026-04-04T13:00:00Z")}&to=${encodeURIComponent("2026-04-05T14:00:00Z")}&timezone=UTC`);
    expect(sameRangeUtc.body.data.items.map((item: any) => [item.placementId, item.scheduledAt])).toEqual(fold.body.data.items.map((item: any) => [item.placementId, item.scheduledAt]));
    const sydneySpring = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent("2026-10-03T14:00:00Z")}&to=${encodeURIComponent("2026-10-04T13:00:00Z")}&timezone=Australia/Sydney`);
    expect(sydneySpring.body.data.items.filter((item: any) => dstIds.slice(2, 4).includes(item.placementId)).map((item: any) => item.scheduledAt)).toEqual(dstRows.slice(2, 4).map(([at]) => at));
    const lordHowe = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent("2026-10-03T14:00:00Z")}&to=${encodeURIComponent("2026-10-04T13:00:00Z")}&timezone=Australia/Lord_Howe`);
    expect(lordHowe.body.data.items.filter((item: any) => dstIds.slice(2, 4).includes(item.placementId)).map((item: any) => [item.displayTime, item.displayOffset])).toEqual([["01:30:00.000001", "+10:30"], ["02:30:00.000001", "+11:00"]]);
    const rollover = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent("2026-12-31T00:00:00Z")}&to=${encodeURIComponent("2027-01-01T00:00:00Z")}&timezone=Pacific/Kiritimati`);
    expect(rollover.body.data.items.find((item: any) => item.placementId === dstIds[4])).toMatchObject({ displayDate: "2027-01-01", displayTime: "13:30:00.000001", displayOffset: "+14:00" });
    await assertNoWriteAgainst(dstBeforeRead);
    assertGroupBudget(dstStart);

    const revisionsStart = startGroup();
    const revisionId = "40000000-0000-4000-8000-000000000051";
    await seedPlacement({ id: revisionId, currentRevision: 2, snapshots: [
      { revision: 1, at: "2026-10-01T08:00:00.000001Z" },
      { revision: 2, at: "2026-10-01T09:00:00.000001Z" },
    ] });
    const historicalOnlyId = "40000000-0000-4000-8000-000000000053";
    const unsnapshottedDraftId = "40000000-0000-4000-8000-000000000054";
    const preservedStateId = "40000000-0000-4000-8000-000000000055";
    await seedPlacement({ id: historicalOnlyId, currentRevision: 2, snapshots: [{ revision: 1, at: "2026-10-01T10:30:00.000001Z" }] });
    await seedPlacement({ id: unsnapshottedDraftId, state: "draft", snapshots: [] });
    await seedPlacement({ id: preservedStateId, state: "blocked", reason: "credentials_missing", snapshots: [{ revision: 1, at: "2026-10-01T11:00:00.000001Z" }] });
    const revisionTwoBeforeRead = await readIdentityAndDomainSnapshot();
    const current = await getCalendar();
    expect(current.body.data.items.filter((item: any) => item.placementId === revisionId).map((item: any) => item.scheduledAt)).toEqual(["2026-10-01T09:00:00.000001Z"]);
    expect(current.body.data.items.some((item: any) => [historicalOnlyId, unsnapshottedDraftId].includes(item.placementId))).toBe(false);
    expect(current.body.data.items.find((item: any) => item.placementId === preservedStateId)).toMatchObject({ state: "blocked", reason: "credentials_missing" });
    await assertNoWriteAgainst(revisionTwoBeforeRead);
    await client!.unsafe("UPDATE publishing_placements SET current_revision=1 WHERE id=$1", [revisionId]);
    const revisionOneBeforeRead = await readIdentityAndDomainSnapshot();
    await assertOnlyCurrentRevisionChange(revisionTwoBeforeRead, revisionOneBeforeRead, revisionId, 1);
    const switched = await getCalendar();
    expect(switched.body.data.items.filter((item: any) => item.placementId === revisionId).map((item: any) => item.scheduledAt)).toEqual(["2026-10-01T08:00:00.000001Z"]);
    await assertNoWriteAgainst(revisionOneBeforeRead);
    const memberDeniedGroup = startGroup();
    await seedPlacement({ id: "40000000-0000-4000-8000-000000000052", workspaceId: TENANT_B_WORKSPACE, ownerId: TENANT_B_OWNER_ID, accountId: ACCOUNT_B, snapshots: [{ revision: 1, at: "2026-10-01T10:00:00.000001Z" }] });
    const authorizationBeforeRead = await readIdentityAndDomainSnapshot();
    actorSession(CLERK_MEMBER);
    const memberPage = await getCalendar();
    expect(memberPage.response.status).toBe(200);
    actorSession(CLERK_OUTSIDER);
    const outsider = await getCalendar();
    expect(outsider.response.status).toBe(404);
    actorSession(null);
    const unauthenticated = await getCalendar();
    expect(unauthenticated.response.status).toBe(401);
    actorSession(CLERK_OWNER);
    const tenantBRequest = await getCalendar(TENANT_B_WORKSPACE);
    expect(tenantBRequest.body.data.items.map((item: any) => item.placementId)).toEqual(["40000000-0000-4000-8000-000000000052"]);
    const missingWorkspace = await getCalendar("00000000-0000-4000-8000-000000000099");
    expect(missingWorkspace.response.status).toBe(404);
    const emptyPage = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent("2026-11-01T00:00:00Z")}&to=${encodeURIComponent("2026-11-02T00:00:00Z")}&timezone=UTC`);
    expect(emptyPage.response.status).toBe(200);
    expect(emptyPage.body.data.items).toEqual([]);
    await assertNoWriteAgainst(authorizationBeforeRead);
    assertGroupBudget(memberDeniedGroup);
    assertGroupBudget(revisionsStart);

    const cursorScopeStart = startGroup();
    actorSession(CLERK_TENANT_B);
    const transferred = await getCalendar(TENANT_B_WORKSPACE, `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&cursor=${encodeURIComponent(scopeCursor(revisionId, "2026-10-01T09:00:00.000001Z"))}`);
    expect(transferred.response.status).toBe(400);
    expect(transferred.body.error?.code).toBe("VALIDATION_ERROR");
    assertGroupBudget(cursorScopeStart);

    const revocationStart = startGroup();
    actorSession(CLERK_OWNER);
    const ownerActor = await app!.requireActor();
    expect(ownerActor.userId).toBe(OWNER_ID);
    const firstPage = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&limit=1`);
    expect(firstPage.response.status).toBe(200);
    const priorCursor = scopeCursor(firstPage.body.data.items[0].placementId, firstPage.body.data.items[0].scheduledAt);
    const preRemovalSnapshot = await readIdentityAndDomainSnapshot();
    const blocker = postgres(sqlUrl!, { max: 1, prepare: false, fetch_types: false, connect_timeout: CONNECT_TIMEOUT_SECONDS, idle_timeout: 10, connection: { statement_timeout: STATEMENT_TIMEOUT_MS, lock_timeout: LOCK_TIMEOUT_MS, timezone: "UTC" } });
    cleanups.push(async () => { setCleanupDeadline(); assertCleanupBudget(); await blocker.end({ timeout: Math.max(0.001, (cleanupDeadline - performance.now()) / 1000) }); assertCleanupBudget(); });
    assertWorkBudget();
    await blocker.unsafe("BEGIN");
    assertWorkBudget();
    const blockerPidRows = await blocker.unsafe<{ pid: number }[]>("SELECT pg_backend_pid() AS pid");
    const blockerPid = blockerPidRows[0]?.pid;
    if (!blockerPid) throw new Error("Membership lock holder has no PostgreSQL PID.");
    assertWorkBudget();
    await blocker.unsafe("SELECT id FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2 FOR UPDATE", [OWNER_WORKSPACE, MEMBER_ID]);
    const blockerIdentity = await backendIdentity(blockerPid);
    actorSession(CLERK_MEMBER);
    let removalSettled = false;
    let removalValue: { removed: boolean } | undefined;
    let removalError: unknown;
    const removalPromise = app!.removeMemberWithDb(appDb, ownerActor, OWNER_WORKSPACE, MEMBER_ID)
      .then((value) => { removalValue = value; removalSettled = true; return value; })
      .catch((error: unknown) => { removalError = error; removalSettled = true; throw error; });
    void removalPromise.catch(() => undefined);
    const observedRemovalBlock = await waitForObservedBlocker({ queryFragment: "identity_memberships", blockerPid, start: revocationStart });
    expect(observedRemovalBlock.query).toMatch(/^\s*delete\s+from\s+"?identity_memberships"?/i);
    const removerIdentity = await backendIdentity(observedRemovalBlock.pid);
    expect(removerIdentity.backendStart).toBe(observedRemovalBlock.backendStart);
    actorSession(CLERK_MEMBER);
    const calendarSelectsBeforeWait = calendarSelectCount;
    let memberGetSettled = false;
    let memberResponse: Response | undefined;
    let memberGetError: unknown;
    const memberGetPromise = app!.GET(makeRequest(OWNER_WORKSPACE, `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&limit=1&cursor=${encodeURIComponent(priorCursor)}`))
      .then((response) => { memberResponse = response; memberGetSettled = true; return response; })
      .catch((error: unknown) => { memberGetError = error; memberGetSettled = true; throw error; });
    void memberGetPromise.catch(() => undefined);
    let getBlockObserved = false;
    try {
      const observedWorkspaceBlock = await waitForObservedBlocker({ queryFragment: "identity_workspaces", blockerPid: observedRemovalBlock.pid, start: revocationStart });
      getBlockObserved = true;
      expect(observedWorkspaceBlock.pid).not.toBe(observedRemovalBlock.pid);
      expect((await backendIdentity(observedWorkspaceBlock.pid)).backendStart).toBe(observedWorkspaceBlock.backendStart);
      expect(calendarSelectCount).toBe(calendarSelectsBeforeWait);
    } finally {
      await blocker.unsafe("ROLLBACK");
    }
    expect(getBlockObserved).toBe(true);
    await removalPromise;
    const racedMember = await memberGetPromise;
    expect(removalSettled).toBe(true);
    expect(removalError).toBeUndefined();
    expect(removalValue?.removed).toBe(true);
    expect(racedMember.status).toBe(404);
    expect(memberGetSettled).toBe(true);
    expect(memberGetError).toBeUndefined();
    expect(calendarSelectCount).toBe(calendarSelectsBeforeWait);
    actorSession(CLERK_OWNER);
    const afterRemoval = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&limit=1`);
    expect(afterRemoval.response.status).toBe(200);
    const postRemovalSnapshot = await readIdentityAndDomainSnapshot();
    await assertOnlyActualMemberRemoval(preRemovalSnapshot, postRemovalSnapshot);
    actorSession(CLERK_MEMBER);
    const revoked = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&limit=1&cursor=${encodeURIComponent(priorCursor)}`);
    expect(revoked.response.status).toBe(404);
    actorSession(CLERK_OWNER);
    await assertNoWriteAgainst(postRemovalSnapshot);
    actorSession(CLERK_OWNER);
    expect((await getCalendar()).response.status).toBe(200);
    await assertNoWriteAgainst(postRemovalSnapshot);
    expect(await backendIdentity(blockerPid)).toEqual(blockerIdentity);
    assertGroupBudget(revocationStart);
    expect(fetchCount).toBe(0);
    expect(connectCount).toBeGreaterThan(0);
    expect(sqlUrl).toBe(TARGET_URL);
    expect(authority?.target.database).toBe(DATABASE_NAME);
  }, 305_000);
});

describe("portable publishing calendar native authority controls", () => {
  it("rejects partial native authority and malformed host-only opt-in before I/O", () => {
    expect(() => authorityFromEnvironment({ [NATIVE_DATABASE_ENV]: TARGET_URL })).toThrow(/partial/);
    expect(() => authorityFromEnvironment({ [NATIVE_AUTHORITY_ENV]: "{}" })).toThrow(/partial/);
    expect(() => workloadMode()).not.toThrow();
    expect(() => authorityFromEnvironment({ [NATIVE_DATABASE_ENV]: "postgres://localhost/anything", [NATIVE_AUTHORITY_ENV]: "{}" })).toThrow(/literal target/);
  });

  it("accepts only postgres-js's pinned positional TCP overload and rebuilds the target tuple", () => {
    expect(connectTargetArgs([55432, "127.0.0.1"])).toEqual([55432, "127.0.0.1"]);
    for (const args of [[5432, "127.0.0.1"], [55432, "localhost"], [55432, "127.0.0.1", () => undefined], ["127.0.0.1"], [{ port: 55432, host: "127.0.0.1" }]]) {
      expect(() => connectTargetArgs(args)).toThrow(/unsupported socket route/);
    }
    const inherited = Object.create({ host: "127.0.0.1" }) as Record<string, unknown>;
    inherited.port = 55432;
    expect(() => ownDataRecord(inherited, ["host", "port"], "socket descriptor")).toThrow();
    const getter = Object.defineProperty({}, "host", { enumerable: true, get: () => "127.0.0.1" });
    expect(() => ownDataRecord(getter, ["host"], "socket descriptor")).toThrow();
    expect(() => ownDataRecord({ port: 55432, host: "127.0.0.1", route: "other" }, ["host", "port"], "socket descriptor")).toThrow();
    expect(() => ownDataRecord({ host: "127.0.0.1", port: 55432, [Symbol("route")]: true }, ["host", "port"], "socket descriptor")).toThrow();
  });

  it("keeps the optional installed-tree benchmark explicit and offline-only", () => {
    expect(process.env[OFFLINE_BENCHMARK_ENV] === undefined || process.env[OFFLINE_BENCHMARK_ENV] === OFFLINE_BENCHMARK_VALUE).toBe(true);
    expect(installedRoots()).toHaveLength(3);
    expect(CANONICAL_SQL).toHaveLength(13);
    expect(SOURCE_CLOSURE).toContain(FIXTURE_PATH);
  });

  it("hashes ordinary temporary referent trees without consulting host toolchain paths", async () => {
    const root = await mkdtemp(join(tmpdir(), "publishing-calendar-tree-"));
    try {
      const actual = join(root, "actual");
      const alias = join(root, "alias");
      await writeFile(actual, "fixture-bytes");
      await symlink(actual, alias);
      const first = await hashInstalledReferents([root]);
      await writeFile(actual, "different-bytes");
      const second = await hashInstalledReferents([root]);
      expect(first).not.toBe(second);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.env[OFFLINE_BENCHMARK_ENV] !== OFFLINE_BENCHMARK_VALUE)("runs the explicitly authorized offline host toolchain benchmark", async () => {
    const digest = await hashInstalledReferents(installedRoots());
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
  }, 120_000);
});

void cleanups;
