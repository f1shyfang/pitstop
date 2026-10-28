import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { Socket } from "node:net";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres, { type Sql } from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";

const PLAN_SHA256 = "c874bb665fb04d01aba5fb0fe880af57e02f89c1a5aa6dc21cedb5a8bf6ae56d";
const TARGET_URL = "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_publishing_calendar_20261028";
const DATABASE_NAME = "slowlane_test_publishing_calendar_20261028";
const REPO_ROOT = moduleRootFromFile(fileURLToPath(import.meta.url));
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

const INHERITED_METADATA_INPUTS = {
  "apps/web/drizzle/meta/0000_snapshot.json": "1198d4ac892c648c4ce137060ce0c8908ec12b1fc9a6a1e1c497cc8d02c9b8eb",
  "apps/web/drizzle/meta/0001_snapshot.json": "b9aab7062f6272c139da1affb126e9f0d3f24594bc762ccfc6a656877c2de602",
  "apps/web/drizzle/meta/0002_snapshot.json": "ca6a8cd9f9d53f9ec3b3b1a7e419e9e2d3470bae8fcf78a8814827ce92216d8e",
  "apps/web/drizzle/meta/_journal.json": "a497cd30c33f01914c9e5e87e483cb6e6833a0c0888012f2c7a7cf22d8d90a1b",
} as const;
const INHERITED_METADATA_PATHS = Object.keys(INHERITED_METADATA_INPUTS);
const INHERITED_METADATA_HASHES = INHERITED_METADATA_PATHS.map((path) => INHERITED_METADATA_INPUTS[path as keyof typeof INHERITED_METADATA_INPUTS]);
const FORBIDDEN_ENV = [
  "DATABASE_URL", "DATABASE_URL_UNPOOLED", "CLERK_SECRET_KEY", "CLERK_PUBLISHABLE_KEY",
  "TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "META_APP_ID", "META_APP_SECRET", "META_GRAPH_VERSION",
  "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET",
  "LINKEDIN_VERSION", "PUBLISHING_KEYRING_ACTIVE_ID", "PUBLISHING_KEYRING_KEYS", "NODE_OPTIONS",
  "NODE_PATH", "NODE_V8_COVERAGE", "NODE_EXTRA_CA_CERTS", "NODE_TLS_REJECT_UNAUTHORIZED",
];
const CHILD_ENV_KEYS = ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"] as const;
const fixtureState = vi.hoisted(() => ({ clerkUserId: null as string | null, sessionId: null as string | null }));
const requireFromFixture = createRequire(import.meta.url);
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
    files: string[];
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

type OriginalTask = {
  id: number;
  label: string;
  startedAt: number;
  deadline: number;
  state: "pending" | "fulfilled" | "rejected";
  error?: unknown;
  requestContext?: RequestTaskContext;
  expectedFailure?: { response: Response; requestId: string; error: unknown };
  original: Promise<unknown>;
  acknowledged: Promise<void>;
};

type RequestTaskContext = {
  request: Request;
  transactionErrors: unknown[];
  response?: Response;
  body?: any;
};

type TrackedClient = {
  label: string;
  applicationName: string;
  sql: Sql;
  originalDescriptors: Map<string, PropertyDescriptor | undefined>;
  originalEnd?: Promise<unknown>;
};

type BackendIdentity = {
  pid: number;
  databaseOid: string;
  database: string;
  role: string;
  applicationName: string;
  backendStart: string;
  query: string;
  state: string;
  waitEventType: string | null;
  waitEvent: string | null;
  blockers: number[];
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
let activeGroupDeadline = 0;
let originalTaskSequence = 0;
let originalTasks: OriginalTask[] = [];
let trackedClients: TrackedClient[] = [];
const requestTaskContext = new AsyncLocalStorage<RequestTaskContext>();
let ownedRaceBackends = new Map<number, BackendIdentity>();
let blockerApplicationName: string | undefined;
let blockerTransactionOpen = false;
let blockerRollback: (() => Promise<void>) | undefined;
let savedDbDescriptors: Map<string, PropertyDescriptor | undefined> | undefined;
let savedSocketDescriptor: PropertyDescriptor | undefined;
let savedFetchDescriptor: PropertyDescriptor | undefined;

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

function moduleRootFromFile(moduleFile: string): string {
  let root = dirname(moduleFile);
  for (let level = 0; level < 6; level += 1) root = dirname(root);
  return root;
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
  const trackedPaths = trackedSourcePaths();
  const files = validateSourceInventoryKeyset(source.files, trackedPaths);
  const fixtureIndex = trackedPaths.indexOf(FIXTURE_PATH);
  if (fixtureIndex < 0 || files[fixtureIndex] !== source.fixtureSha256) throw new Error("Fixture pin differs from its complete source-inventory entry.");
  const sql = ownDataRecord(source.canonicalSql, CANONICAL_SQL, "Canonical SQL pins");
  for (const path of CANONICAL_SQL) if (!/^[0-9a-f]{64}$/.test(String(sql[path]))) throw new Error(`Canonical SQL pin is invalid for ${path}.`);
  const inherited = ownDataRecord(source.inheritedMetadataInputs, INHERITED_METADATA_PATHS, "Inherited metadata input pins");
  for (const path of INHERITED_METADATA_PATHS) if (inherited[path] !== INHERITED_METADATA_INPUTS[path as keyof typeof INHERITED_METADATA_INPUTS]) throw new Error(`Inherited metadata input pin differs from the independent raw-byte expectation: ${path}.`);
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
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(String(target.postmasterStartedAt)) || target.sessionUser !== "slowlane_test" || target.currentUser !== "slowlane_test") throw new Error("Pinned target session/server identity is invalid.");
  return { mode: "native", url, value: parsed as Authority };
}

function canonicalSocketConnectArgs(args: readonly unknown[]): unknown[] {
  if (typeof args[0] === "number") {
    if ((args.length !== 2 && args.length !== 3) || !Number.isSafeInteger(args[0]) || args[0] !== 55432 || args[1] !== "127.0.0.1" || (args.length === 3 && typeof args[2] !== "function")) throw new Error("PostgreSQL attempted an unsupported positional socket route.");
    return args.length === 3 ? [55432, "127.0.0.1", args[2]] : [55432, "127.0.0.1"];
  }
  if ((args.length !== 1 && args.length !== 2) || (args.length === 2 && typeof args[1] !== "function")) throw new Error("PostgreSQL attempted an unsupported object socket overload.");
  const options = ownDataRecord(args[0], ["port", "host"], "SocketConnectOpts");
  if (options.port !== 55432 || options.host !== "127.0.0.1") throw new Error("PostgreSQL attempted an unsupported object socket route.");
  const literalOptions = Object.freeze({ port: 55432, host: "127.0.0.1" });
  return args.length === 2 ? [literalOptions, args[1]] : [literalOptions];
}

function socketConnectGuard(original: (...args: unknown[]) => unknown, onConnect: () => void): (...args: unknown[]) => unknown {
  return function (this: Socket, ...args: unknown[]) {
    const canonicalArgs = canonicalSocketConnectArgs(args);
    onConnect();
    return Reflect.apply(original, this, canonicalArgs);
  };
}

function comparePostgresUuid(left: string, right: string): number {
  const leftValue = BigInt(`0x${left.replaceAll("-", "")}`);
  const rightValue = BigInt(`0x${right.replaceAll("-", "")}`);
  return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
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

function trackedSourcePaths(): string[] {
  const output = execFileSync("git", ["ls-files", "-z"], {
    cwd: REPO_ROOT,
    env: cleanChildEnv(),
    timeout: 2_000,
    maxBuffer: 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (output.length === 0 || output[output.length - 1] !== 0) throw new Error("Git tracked-source inventory is empty or truncated.");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const paths = output.subarray(0, -1).toString("binary").split("\0").map((encoded) => decoder.decode(Buffer.from(encoded, "binary")));
  if (paths.length < 1 || paths.length > 4_096 || new Set(paths).size !== paths.length) throw new Error("Git tracked-source inventory has an invalid bounded size or duplicate path.");
  for (const path of paths) {
    if (path.length > 4_096 || path.startsWith("/") || path.includes("\\") || path.split("/").some((part) => part === "" || part === "." || part === "..")) throw new Error("Git tracked-source inventory contains a non-canonical relative path.");
  }
  const canonicalPaths = canonicalTrackedPathOrder(paths);
  if (paths.some((path, index) => path !== canonicalPaths[index])) throw new Error("Git tracked-source inventory order is not canonical UTF-8 bytewise order.");
  return paths;
}

function canonicalTrackedPathOrder(paths: readonly string[]): string[] {
  return [...paths].sort((left, right) => Buffer.compare(Buffer.from(left), Buffer.from(right)));
}

function validateSourceInventoryKeyset(value: unknown, trackedPaths: readonly string[]): string[] {
  if (!Array.isArray(value) || value.length !== trackedPaths.length) throw new Error("Complete tracked source inventory has a missing or extra path entry.");
  const inventory = value as unknown[];
  for (let index = 0; index < trackedPaths.length; index += 1) {
    if (!/^[0-9a-f]{64}$/.test(String(inventory[index]))) throw new Error(`Raw source hash is invalid for ${trackedPaths[index]}.`);
  }
  return inventory as string[];
}

async function verifySourceFileInventory(
  expectedValue: unknown,
  trackedPaths: readonly string[],
  readBytes: (path: string) => Promise<Uint8Array>,
): Promise<void> {
  const expected = validateSourceInventoryKeyset(expectedValue, trackedPaths);
  let totalBytes = 0;
  for (let index = 0; index < trackedPaths.length; index += 1) {
    const path = trackedPaths[index]!;
    if (authority) assertWorkBudget();
    const bytes = await readBytes(path);
    totalBytes += bytes.byteLength;
    if (totalBytes > 256 * 1024 * 1024) throw new Error("Tracked raw source inventory exceeded its aggregate byte budget.");
    if (sha256(bytes) !== expected[index]) throw new Error(`Raw source bytes differ from root authority: ${path}`);
  }
}

async function readTrackedSourceBytes(path: string): Promise<Uint8Array> {
  const absolute = resolve(REPO_ROOT, path);
  if (!absolute.startsWith(`${REPO_ROOT}/`)) throw new Error("Tracked source path escaped the repository root.");
  const info = await lstat(absolute);
  if (info.isSymbolicLink()) return Buffer.from(await readlinkSafe(absolute));
  if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new Error(`Tracked source entry is not a bounded regular file: ${path}`);
  return readFile(absolute);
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
  const fileBytes = await readTrackedSourceBytes(FIXTURE_PATH);
  if (sha256(fileBytes) !== value.source.fixtureSha256) throw new Error("Native fixture bytes differ from root authority.");
  const trackedPaths = trackedSourcePaths();
  await verifySourceFileInventory(value.source.files, trackedPaths, readTrackedSourceBytes);
  for (const path of CANONICAL_SQL) {
    assertWorkBudget();
    if (sha256(await readFile(join(REPO_ROOT, path))) !== value.source.canonicalSql[path]) throw new Error(`Canonical SQL bytes differ from root authority: ${path}`);
  }
  await verifySourceFileInventory(INHERITED_METADATA_HASHES, INHERITED_METADATA_PATHS, readTrackedSourceBytes);
  if (sha256(JSON.stringify({ node: process.versions.node, icu: process.versions.icu, tz: process.env.TZ ?? null, zone: new Intl.DateTimeFormat().resolvedOptions().timeZone, temporal: "0.5.1" })) !== value.tools.intlProfileSha256) throw new Error("Node Intl/ICU/timezone profile differs from root authority.");
  const referentsHash = await hashInstalledReferents(value.tools.referents.roots);
  if (referentsHash !== value.tools.referents.sha256) throw new Error("Installed dependency referents differ from root authority.");
}

function assertWorkBudget(): void {
  if (performance.now() >= workDeadline || Date.now() >= workWallDeadline) throw new Error("Publishing calendar native work deadline expired.");
  if (activeGroupDeadline > 0 && performance.now() >= activeGroupDeadline) throw new Error("Publishing calendar matrix group deadline expired.");
}

function assertCurrentTaskBudget(): void {
  if (cleanupStarted) assertCleanupBudget();
  else assertWorkBudget();
}

function assertGroupBudget(start: number): void {
  assertWorkBudget();
  if (performance.now() - start >= GROUP_WORK_MS) throw new Error("Publishing calendar matrix group deadline expired.");
}

function startGroup(): number {
  assertWorkBudget();
  const started = performance.now();
  activeGroupDeadline = started + GROUP_WORK_MS;
  return started;
}

function currentTaskDeadline(): number {
  if (cleanupStarted) return cleanupDeadline;
  return Math.min(workDeadline, activeGroupDeadline > 0 ? activeGroupDeadline : Number.POSITIVE_INFINITY);
}

function registerOriginalTask<T>(label: string, promiseLike: PromiseLike<T> | Promise<T>, deadline = currentTaskDeadline()): Promise<T> {
  const startedAt = performance.now();
  const id = ++originalTaskSequence;
  let state: OriginalTask["state"] = "pending";
  let capturedError: unknown;
  const original = Promise.resolve(promiseLike);
  const acknowledged = original.then(
    () => { state = "fulfilled"; },
    (error: unknown) => { state = "rejected"; capturedError = error; },
  );
  const record: OriginalTask = {
    id,
    label,
    startedAt,
    deadline,
    get state() { return state; },
    get error() { return capturedError; },
    requestContext: requestTaskContext.getStore(),
    original: original as Promise<unknown>,
    acknowledged,
  };
  originalTasks.push(record);
  const remaining = deadline - performance.now();
  if (remaining <= 0) return Promise.reject(new Error(`Original task ${label} missed its absolute deadline before acknowledgement.`));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadlinePromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`Original task ${label} exceeded its absolute deadline.`)), remaining);
  });
  return Promise.race([original, deadlinePromise]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

const observedQueryPromises = new WeakMap<object, Promise<unknown>>();

function observeDispatchedQuery(queryTarget: object, rawThen: Function, label: string): Promise<unknown> {
  const existing = observedQueryPromises.get(queryTarget);
  if (existing) return existing;
  const original = new Promise<unknown>((resolveOriginal, rejectOriginal) => {
    Reflect.apply(rawThen, queryTarget, [resolveOriginal, rejectOriginal]);
  });
  observedQueryPromises.set(queryTarget, original);
  void registerOriginalTask(label, original).catch(() => undefined);
  return original;
}

function trackLazyQuery<T extends PromiseLike<unknown>>(query: T, label: string): T {
  const target = query as object;
  let proxy: object;
  proxy = new Proxy(target, {
    get(queryTarget, property) {
      const value = Reflect.get(queryTarget, property, queryTarget) as unknown;
      if (typeof value !== "function") return value;
      if (property === "then") {
        return (onFulfilled?: (value: unknown) => unknown, onRejected?: (error: unknown) => unknown) => {
          assertCurrentTaskBudget();
          const original = observeDispatchedQuery(queryTarget, value, `${label}.original`);
          return registerOriginalTask(`${label}.then`, original.then(onFulfilled, onRejected));
        };
      }
      return (...args: unknown[]) => {
        assertCurrentTaskBudget();
        let result: unknown;
        try {
          result = Reflect.apply(value, queryTarget, args);
        } catch (error) {
          return registerOriginalTask(`${label}.${String(property)}`, Promise.reject(error));
        }
        if (["execute", "forEach", "handle", "cancel", "catch", "finally", "readable", "writable"].includes(String(property))) {
          observeDispatchedQuery(queryTarget, Reflect.get(queryTarget, "then", queryTarget) as Function, `${label}.original`);
        }
        if (result === queryTarget) {
          return proxy;
        }
        if (property === "cursor" && result && typeof result === "object") {
          return new Proxy(result, {
            get(iteratorTarget, iteratorProperty, iteratorReceiver) {
              const iteratorMethod = Reflect.get(iteratorTarget, iteratorProperty, iteratorReceiver) as unknown;
              if (iteratorProperty !== Symbol.asyncIterator || typeof iteratorMethod !== "function") return iteratorMethod;
              return (...iteratorArgs: unknown[]) => {
                const iterator = Reflect.apply(iteratorMethod, iteratorTarget, iteratorArgs) as object;
                return new Proxy(iterator, {
                  get(nextTarget, nextProperty, nextReceiver) {
                    const next = Reflect.get(nextTarget, nextProperty, nextReceiver) as unknown;
                    if (nextProperty !== "next" || typeof next !== "function") return next;
                    return (...nextArgs: unknown[]) => {
                      const nextResult = Reflect.apply(next, nextTarget, nextArgs);
                      observeDispatchedQuery(queryTarget, Reflect.get(queryTarget, "then", queryTarget) as Function, `${label}.original`);
                      return nextResult;
                    };
                  },
                });
              };
            },
          });
        }
        if (property === "then" || property === "catch" || property === "finally") {
          return registerOriginalTask(`${label}.${String(property)}`, Promise.resolve(result) as Promise<unknown>);
        }
        if (result && (typeof result === "object" || typeof result === "function") && typeof (result as { then?: unknown }).then === "function") {
          return registerOriginalTask(`${label}.${String(property)}`, result as PromiseLike<unknown>);
        }
        return result;
      };
    },
  });
  return proxy as T;
}

function wrapTransactionSqlClient<T extends (...args: any[]) => any>(transactionClient: T, label: string): T {
  return new Proxy(transactionClient, {
    apply(target, thisArg, args) {
      assertCurrentTaskBudget();
      return trackLazyQuery(Reflect.apply(target, thisArg, args) as PromiseLike<unknown>, `${label}:tagged`);
    },
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (typeof value !== "function" || property !== "unsafe") return value;
      return (...args: unknown[]) => {
        assertCurrentTaskBudget();
        return trackLazyQuery(Reflect.apply(value, target, args) as PromiseLike<unknown>, `${label}:unsafe`);
      };
    },
  });
}

function applicationName(label: string): string {
  const runPart = (authority?.runId ?? "offline-calendar-control").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 32);
  return `slowlane-calendar-${runPart}-${label}`.slice(0, 63);
}

function installSqlTaskHooks(sqlClient: Sql, label: string): TrackedClient {
  const methodNames = ["unsafe", "begin", "end"] as const;
  const descriptors = new Map<string, PropertyDescriptor | undefined>();
  const tracked: TrackedClient = { label, applicationName: applicationName(label), sql: sqlClient, originalDescriptors: descriptors };
  for (const name of methodNames) {
    const descriptor = Object.getOwnPropertyDescriptor(sqlClient, name);
    if (!descriptor || !("value" in descriptor) || typeof descriptor.value !== "function" || !descriptor.configurable) throw new Error(`PostgreSQL client ${name} descriptor is not safely wrappable.`);
    descriptors.set(name, descriptor);
    const original = descriptor.value as (...args: unknown[]) => unknown;
    Object.defineProperty(sqlClient, name, {
      ...descriptor,
      value: function (...args: unknown[]) {
        assertCurrentTaskBudget();
        // postgres.js begin rejects only after its transaction scope awaits ROLLBACK;
        // the original begin promise is therefore the acknowledgement for that rollback.
        const callArgs = name === "begin"
          ? args.map((arg) => typeof arg === "function"
            ? async (transactionClient: unknown) => {
                const context = requestTaskContext.getStore();
                try {
                  return await Reflect.apply(arg, undefined, [wrapTransactionSqlClient(transactionClient as (...args: any[]) => any, `${label}:transaction`)]);
                } catch (error) {
                  context?.transactionErrors.push(error);
                  throw error;
                }
              }
            : arg)
          : args;
        const result = Reflect.apply(original, sqlClient, callArgs);
        if (name === "unsafe") return trackLazyQuery(result as PromiseLike<unknown>, `${label}:unsafe`);
        return registerOriginalTask(`${label}:${name}`, Promise.resolve(result) as Promise<unknown>);
      },
    });
  }
  trackedClients.push(tracked);
  return tracked;
}

function restoreSqlTaskHooks(): void {
  const errors: unknown[] = [];
  for (const tracked of trackedClients) {
    for (const [name, descriptor] of tracked.originalDescriptors) {
      try {
        if (descriptor) Object.defineProperty(tracked.sql, name, descriptor);
        else Reflect.deleteProperty(tracked.sql, name);
      } catch (error) { errors.push(error); }
    }
  }
  if (errors.length) throw new AggregateError(errors, "Failed to restore every PostgreSQL client method descriptor.");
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

function bindAppDb(database: ReturnType<typeof drizzle<typeof schema>>, sqlClient: Sql, saveOriginal: boolean): void {
  const globals = dbGlobal();
  if (saveOriginal && !savedDbDescriptors) savedDbDescriptors = new Map(["__slowlaneDb", "__slowlanePostgres"].map((key) => [key, Object.getOwnPropertyDescriptor(globals, key)]));
  for (const key of ["__slowlaneDb", "__slowlanePostgres"]) {
    const descriptor = Object.getOwnPropertyDescriptor(globals, key);
    if (descriptor && !descriptor.configurable) throw new Error(`Cannot safely bind existing global database descriptor ${key}.`);
  }
  Object.defineProperty(globals, "__slowlaneDb", { configurable: true, enumerable: true, writable: true, value: database });
  Object.defineProperty(globals, "__slowlanePostgres", { configurable: true, enumerable: true, writable: true, value: sqlClient });
}

function installAppDbBinding(database: ReturnType<typeof drizzle<typeof schema>>, sqlClient: Sql): void {
  bindAppDb(database, sqlClient, true);
}

function restoreDbBinding(): void {
  if (!savedDbDescriptors) return;
  const globals = dbGlobal();
  const errors: unknown[] = [];
  for (const [key, descriptor] of savedDbDescriptors) {
    try {
      if (descriptor) Object.defineProperty(globals, key, descriptor);
      else Reflect.deleteProperty(globals, key);
    } catch (error) { errors.push(error); }
  }
  savedDbDescriptors = undefined;
  if (errors.length) throw new AggregateError(errors, "Failed to restore every application database descriptor.");
}

async function installNetworkGuards(): Promise<void> {
  savedSocketDescriptor = Object.getOwnPropertyDescriptor(Socket.prototype, "connect");
  savedFetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  if (!savedSocketDescriptor || !("value" in savedSocketDescriptor) || typeof savedSocketDescriptor.value !== "function") throw new Error("Socket.connect descriptor is not an own function.");
  const originalConnect = savedSocketDescriptor.value as (...args: unknown[]) => unknown;
  Object.defineProperty(Socket.prototype, "connect", {
    ...savedSocketDescriptor,
    value: socketConnectGuard(originalConnect, () => { connectCount += 1; }),
  });
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    enumerable: savedFetchDescriptor?.enumerable ?? true,
    writable: true,
    value: async () => { fetchCount += 1; throw new Error("Publishing calendar GET attempted HTTP fetch."); },
  });
}

function restoreNetworkGuards(): void {
  const errors: unknown[] = [];
  try {
    if (savedSocketDescriptor) Object.defineProperty(Socket.prototype, "connect", savedSocketDescriptor);
  } catch (error) { errors.push(error); }
  try {
    if (savedFetchDescriptor) Object.defineProperty(globalThis, "fetch", savedFetchDescriptor);
    else Reflect.deleteProperty(globalThis, "fetch");
  } catch (error) { errors.push(error); }
  savedSocketDescriptor = undefined;
  savedFetchDescriptor = undefined;
  if (errors.length) throw new AggregateError(errors, "Failed to restore every network guard descriptor.");
}

function createTrackedClient(url: string, label: string, timeZone: string): Sql {
  const name = applicationName(label);
  const sqlClient = postgres(url, {
    max: 5,
    prepare: false,
    fetch_types: false,
    connect_timeout: CONNECT_TIMEOUT_SECONDS,
    idle_timeout: 10,
    connection: { statement_timeout: STATEMENT_TIMEOUT_MS, lock_timeout: LOCK_TIMEOUT_MS, timezone: timeZone, application_name: name },
    debug: (_connection, query, parameters, types) => {
      assertCurrentTaskBudget();
      if (query.includes("publishing_placement_snapshots") && query.includes("scheduled_at")) {
        if (/^\s*select\b/i.test(query)) calendarSelectCount += 1;
        const values = parameters.filter((item): item is string => typeof item === "string" && /^\d{4}-\d\d-\d\dT.*Z$/.test(item));
        calendarTimestampObservations.push({ parameterTypes: types.slice(), values });
      }
    },
  });
  installSqlTaskHooks(sqlClient, label);
  return sqlClient;
}

async function importActualAppModules(database: ReturnType<typeof drizzle<typeof schema>>): Promise<AppModules> {
  vi.resetModules();
  const [route, auth, identity, actualDb] = await registerOriginalTask("actual application module imports", Promise.all([
    import("@/app/api/publishing/workspaces/[workspaceId]/calendar/route"),
    import("@/lib/auth/actor"),
    import("@/modules/identity/application/workspaces"),
    import("@/lib/db"),
  ]));
  if (actualDb.getDb() !== database) throw new Error("Actual getDb() did not return the currently bound real PostgreSQL AppDb.");
  return { GET: route.GET, requireActor: auth.requireActor, removeMemberWithDb: identity.removeMemberWithDb as AppModules["removeMemberWithDb"] };
}

async function getWithSessionTimeZone(timeZone: string, workspaceId: string, query: string): Promise<{ sessionTimeZone: string; response: Response; body: any }> {
  if (!sqlUrl || !client || !appDb) throw new Error("Native database binding is unavailable.");
  const primaryClient = client;
  const primaryDb = appDb;
  const zonedClient = createTrackedClient(sqlUrl, "sydney", timeZone);
  const zonedDb = drizzle(zonedClient, { schema });
  try {
    bindAppDb(zonedDb, zonedClient, false);
    app = await importActualAppModules(zonedDb);
    const timezoneRows = await zonedClient.unsafe<{ timezone: string }[]>("SELECT current_setting('TimeZone') AS timezone");
    const sessionTimeZone = timezoneRows[0]?.timezone;
    if (!sessionTimeZone) throw new Error("The timezone fixture session did not report TimeZone.");
    const result = await getCalendar(workspaceId, query);
    return { sessionTimeZone, ...result };
  } finally {
    bindAppDb(primaryDb, primaryClient, false);
    vi.resetModules();
    app = await importActualAppModules(primaryDb);
  }
}

function makeRequest(workspaceId = OWNER_WORKSPACE, query = `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&limit=50`): Request {
  return new Request(`http://127.0.0.1:3200/api/publishing/workspaces/${workspaceId}/calendar?${query}`);
}

async function getCalendar(workspaceId?: string, query?: string): Promise<{ response: Response; body: any }> {
  assertCurrentTaskBudget();
  if (!app) throw new Error("Calendar application modules are not loaded.");
  const request = makeRequest(workspaceId, query);
  const requestContext: RequestTaskContext = { request, transactionErrors: [] };
  const response = await requestTaskContext.run(requestContext, () => registerOriginalTask(`calendar GET ${workspaceId ?? OWNER_WORKSPACE}`, app!.GET(request)));
  assertCurrentTaskBudget();
  let body: any;
  try { body = await registerOriginalTask(`calendar JSON ${workspaceId ?? OWNER_WORKSPACE}`, response.json()); } catch { throw new Error("Calendar GET returned invalid JSON."); }
  requestContext.response = response;
  requestContext.body = body;
  return { response, body };
}

function expectExpectedTransactionApiError(result: { response: Response; body: any }, status: number, code: string): void {
  expect(result.response.status).toBe(status);
  expect(result.body.error?.code).toBe(code);
  const requestId = result.body.error?.requestId;
  expect(typeof requestId).toBe("string");
  expect(result.response.headers.get("x-request-id")).toBe(requestId);
  const matchingTasks = originalTasks.filter((task) => {
    if (task.state !== "rejected" || task.requestContext?.response !== result.response) return false;
    if (!task.requestContext.transactionErrors.includes(task.error)) return false;
    const error = task.error as { code?: unknown; status?: unknown; message?: unknown } | undefined;
    return task.label.endsWith(":begin") && error?.code === code && error.status === status && error.message === result.body.error?.message;
  });
  if (matchingTasks.length !== 1) throw new Error(`HOLD: API error ${code}/${status} did not map to one exact request transaction failure.`);
  matchingTasks[0]!.expectedFailure = { response: result.response, requestId, error: matchingTasks[0]!.error };
}

function isExpectedTransactionRejection(task: OriginalTask): boolean {
  if (task.state !== "rejected") return false;
  const expected = task.expectedFailure;
  const context = task.requestContext;
  if (!expected || !context || expected.response !== context.response || !context.body) return false;
  const apiError = context.body.error as { requestId?: unknown; code?: unknown; message?: unknown } | undefined;
  const originalError = task.error as { code?: unknown; status?: unknown; message?: unknown } | undefined;
  return expected.error === task.error && expected.requestId === apiError?.requestId &&
    expected.requestId === expected.response.headers.get("x-request-id") &&
    context.transactionErrors.includes(task.error) && task.label.endsWith(":begin") &&
    originalError?.code === apiError?.code && originalError?.message === apiError?.message &&
    originalError?.status === expected.response.status;
}

async function loadInstalledPostgresQueryClass(): Promise<new (...args: any[]) => any> {
  const postgresEntry = requireFromFixture.resolve("postgres");
  const moduleUrl = pathToFileURL(join(dirname(postgresEntry), "query.js")).href;
  const module = await import(moduleUrl) as { Query: new (...args: any[]) => any };
  if (typeof module.Query !== "function") throw new Error("Installed postgres.js Query constructor is unavailable.");
  return module.Query;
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
      ('${TENANT_B_WORKSPACE}','${TENANT_B_OWNER_ID}')`);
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
  originalTasks = [];
  originalTaskSequence = 0;
  trackedClients = [];
  ownedRaceBackends = new Map();
  activeGroupDeadline = 0;
  blockerApplicationName = undefined;
  blockerTransactionOpen = false;
  blockerRollback = undefined;
  await verifySourceAndToolPins(value);
  assertWorkBudget();
  await installNetworkGuards();
  client = createTrackedClient(url, "main", "UTC");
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
  app = await importActualAppModules(appDb);
}

async function teardownNative(): Promise<void> {
  fixtureState.clerkUserId = null;
  fixtureState.sessionId = null;
  setCleanupDeadline();
  const errors: unknown[] = [];
  try {
    const blockerRelease = blockerTransactionOpen && blockerRollback
      ? blockerRollback().catch((error: unknown) => { errors.push(error); })
      : Promise.resolve();
    const initiallyPending = originalTasks.filter((task) => task.state === "pending");
    const cancellations = (initiallyPending.length ? [...ownedRaceBackends.values()] : []).map(async (expected) => {
      const actual = await backendIdentity(expected.pid);
      assertSameBackendIdentity(expected, actual, `owned cleanup backend ${expected.pid}`);
      await cancelExactOwnedQuery(expected);
    });
    // Invoke every close before awaiting any of them, under the one shared cleanup budget.
    const closes = trackedClients.map((tracked) => {
      if (tracked.originalEnd) return tracked.originalEnd;
      try {
        const promise = (tracked.sql.end as (options?: { timeout?: number }) => Promise<unknown>)(
          { timeout: Math.max(0.001, (cleanupDeadline - performance.now()) / 1000) },
        );
        tracked.originalEnd = Promise.resolve(promise);
        return tracked.originalEnd;
      } catch (error) {
        errors.push(error);
        return Promise.reject(error);
      }
    });
    const closeTimerState: { timer?: ReturnType<typeof setTimeout> } = {};
    const closeTimer = new Promise<never>((_resolve, reject) => { closeTimerState.timer = setTimeout(() => reject(new Error("Shared PostgreSQL cleanup deadline expired while closing clients.")), Math.max(0, cleanupDeadline - performance.now())); });
    try {
      const settled = await Promise.race([Promise.allSettled([...closes, ...cancellations, blockerRelease]), closeTimer]);
      for (const result of settled) if (result.status === "rejected") errors.push(result.reason);
    } catch (error) { errors.push(error); }
    finally { if (closeTimerState.timer !== undefined) clearTimeout(closeTimerState.timer); }

    const unsettled = originalTasks.filter((task) => task.state === "pending");
    if (unsettled.length > 0) {
      const drainTimerState: { timer?: ReturnType<typeof setTimeout> } = {};
      const drainTimer = new Promise<never>((_resolve, reject) => { drainTimerState.timer = setTimeout(() => reject(new Error("Shared PostgreSQL cleanup deadline expired while draining original tasks.")), Math.max(0, cleanupDeadline - performance.now())); });
      try { await Promise.race([Promise.allSettled(unsettled.map((task) => task.acknowledged)), drainTimer]); }
      catch (error) { errors.push(error); }
      finally { if (drainTimerState.timer !== undefined) clearTimeout(drainTimerState.timer); }
    }
    const pending = originalTasks.filter((task) => task.state === "pending");
    const rejected = originalTasks.filter((task) => task.state === "rejected" && !isExpectedTransactionRejection(task));
    if (pending.length || rejected.length) errors.push(new Error(`HOLD: original PostgreSQL work was not fully acknowledged (pending=${pending.map((task) => task.label).join(",")}; rejected=${rejected.map((task) => task.label).join(",")}).`));
  } finally {
    try { restoreDbBinding(); } catch (error) { errors.push(error); }
    try { restoreNetworkGuards(); } catch (error) { errors.push(error); }
    try { restoreSqlTaskHooks(); } catch (error) { errors.push(error); }
    client = undefined;
    appDb = undefined;
    app = undefined;
    vi.resetModules();
  }
  if (errors.length) throw new AggregateError(errors, "HOLD: native fixture cleanup did not complete with full acknowledgement.");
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
  expectedApplicationName: string;
  start: number;
}): Promise<BackendIdentity> {
  const deadline = Math.min(performance.now() + MAX_SQL_BARRIERS_MS, currentTaskDeadline());
  while (performance.now() < deadline) {
    assertGroupBudget(input.start);
    const rows = await client!.unsafe<BackendIdentity[]>(`SELECT a.pid, a.datid::text AS "databaseOid", a.datname AS database,
        a.usename AS role, a.application_name AS "applicationName",
        to_char(a.backend_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "backendStart",
        a.query, a.state, a.wait_event_type AS "waitEventType", a.wait_event AS "waitEvent", pg_blocking_pids(a.pid) AS blockers
      FROM pg_stat_activity a
      WHERE a.datid=$2::oid AND a.datname=$3 AND a.usename=$4 AND a.application_name=$5 AND a.pid<>pg_backend_pid()
        AND a.state='active' AND a.wait_event_type='Lock'
        AND a.query ILIKE $1
      ORDER BY a.backend_start`, [`%${input.queryFragment}%`, authority!.target.oid, DATABASE_NAME, "slowlane_test", input.expectedApplicationName]);
    const blocked = rows.find((row) => row.blockers.includes(input.blockerPid));
    if (blocked) {
      ownedRaceBackends.set(blocked.pid, blocked);
      return blocked;
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, Math.min(20, deadline - performance.now())));
  }
  throw new Error(`PostgreSQL did not expose the expected lock wait on ${input.queryFragment}.`);
}

async function backendIdentity(pid: number): Promise<BackendIdentity> {
  const rows = await client!.unsafe<BackendIdentity[]>(`SELECT pid, datid::text AS "databaseOid", datname AS database,
      usename AS role, application_name AS "applicationName",
      to_char(backend_start AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "backendStart"
      ,query,state,wait_event_type AS "waitEventType",wait_event AS "waitEvent",pg_blocking_pids(pid) AS blockers
    FROM pg_stat_activity WHERE pid=$1 AND datid=$2::oid AND datname=$3 AND usename=$4`, [pid, authority!.target.oid, DATABASE_NAME, "slowlane_test"]);
  if (!rows[0]) throw new Error(`Owned PostgreSQL backend ${pid} is absent.`);
  return rows[0];
}

function assertSameBackendIdentity(expected: BackendIdentity, actual: BackendIdentity, label: string): void {
  expect(actual, `${label} backend identity/query changed`).toEqual(expected);
}

async function cancelExactOwnedQuery(expected: BackendIdentity): Promise<boolean> {
  assertCleanupBudget();
  const rows = await client!.unsafe<{ cancelled: boolean }[]>(`SELECT pg_cancel_backend(a.pid) AS cancelled
    FROM pg_stat_activity a
    WHERE a.pid=$1 AND a.datid=$2::oid AND a.datname=$3 AND a.usename=$4 AND a.application_name=$5
      AND a.backend_start=$6::timestamptz AND a.state='active' AND a.query=$7`, [
    expected.pid, expected.databaseOid, expected.database, expected.role, expected.applicationName,
    expected.backendStart, expected.query,
  ]);
  return rows[0]?.cancelled === true;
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

function workloadMode(env: Record<string, string | undefined> = process.env): { mode: "skip" } | { mode: "native"; url: string; authority: Authority } {
  const selected = authorityFromEnvironment(env);
  const bench = env[OFFLINE_BENCHMARK_ENV];
  if (bench !== undefined && bench !== OFFLINE_BENCHMARK_VALUE) throw new Error(`${OFFLINE_BENCHMARK_ENV} is malformed.`);
  if (selected.mode === "skip") return { mode: "skip" };
  return { mode: "native", url: selected.url, authority: selected.value };
}

function validAuthorityForControl(): Authority {
  const issuedAt = new Date(Date.now() - 5_000);
  const workExpiresAt = new Date(issuedAt.getTime() + 240_000);
  const cleanupExpiresAt = new Date(workExpiresAt.getTime() + SHARED_CLEANUP_MS);
  return {
    version: 1,
    purpose: "slowlane-publishing-calendar-native-acceptance",
    runId: "offline-control-run-0001",
    issuedAt: issuedAt.toISOString(),
    workExpiresAt: workExpiresAt.toISOString(),
    cleanupExpiresAt: cleanupExpiresAt.toISOString(),
    source: {
      head: "1".repeat(40),
      tree: "2".repeat(40),
      planSha256: PLAN_SHA256,
      fixtureSha256: "4".repeat(64),
      files: trackedSourcePaths().map(() => "4".repeat(64)),
      canonicalSql: Object.fromEntries(CANONICAL_SQL.map((path) => [path, "5".repeat(64)])),
      inheritedMetadataInputs: { ...INHERITED_METADATA_INPUTS },
    },
    tools: {
      node: { path: NODE_PATH, version: "v24.22.1", sha256: "7".repeat(64) },
      pnpm: { path: PNPM_PATH, version: "12.14.0", sha256: "8".repeat(64) },
      postgresJs: { version: "3.4.9" },
      drizzleOrm: { version: "0.44.7" },
      temporalPolyfill: { version: "0.5.1" },
      intlProfileSha256: "9".repeat(64),
      referents: { roots: installedRoots(), sha256: "a".repeat(64) },
    },
    target: {
      database: DATABASE_NAME,
      oid: "123456",
      role: "slowlane_test",
      owner: "slowlane_test",
      serverVersionNum: 180006,
      serverAddressRaw: "172.17.0.2/32",
      serverPort: 5432,
      postmasterStartedAt: "2026-10-28T10:00:00.000000Z",
      sessionUser: "slowlane_test",
      currentUser: "slowlane_test",
      schema: "public",
      otherSessions: 0,
      applicationRelations: 0,
    },
  };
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
    const plannedDraftId = "40000000-0000-4000-8000-000000000007";
    await seedPlacement({ id: plannedDraftId, state: "draft", snapshots: [{ revision: 1, at: "2026-10-01T00:30:00.000001Z" }] });
    const boundaryBeforeRead = await readIdentityAndDomainSnapshot();
    actorSession(CLERK_OWNER);
    const boundary = await getCalendar();
    expect(boundary.response.status).toBe(200);
    expect(boundary.body.data.items.map((item: any) => item.placementId)).toEqual(ids.slice(1, 4));
    expect(boundary.body.data.items.map((item: any) => item.scheduledAt)).toEqual([
      "2026-10-01T00:00:00.000000Z", "2026-10-01T00:00:00.000001Z", "2026-10-01T23:59:59.999999Z",
    ]);
    expect(boundary.body.data.coverage).toEqual({ dateBasis: "current_snapshot_scheduled_at", plannedDrafts: "unavailable" });
    expect(boundary.body.data.items.some((item: any) => item.state === "draft")).toBe(false);
    expect(boundary.body.data.items.some((item: any) => item.placementId === plannedDraftId)).toBe(false);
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
    const tiedIds = ["40000000-0000-4000-8000-000000000021", "40000001-0000-0000-0000-000000000103", "ffffffff-ffff-ffff-ffff-fffffffffffe"];
    for (const id of tiedIds) await seedPlacement({ id, snapshots: [{ revision: 1, at: "2026-10-01T14:00:00.000001Z" }] });
    const pagingBeforeRead = await readIdentityAndDomainSnapshot();
    const expectedTuples = [
      { scheduledAt: "2026-10-01T00:00:00.000000Z", placementId: ids[1]! },
      { scheduledAt: "2026-10-01T00:00:00.000001Z", placementId: ids[2]! },
      { scheduledAt: "2026-10-01T12:00:00.000001Z", placementId: microId },
      { scheduledAt: "2026-10-01T12:00:00.000002Z", placementId: microNextId },
      { scheduledAt: "2026-10-01T14:00:00.000001Z", placementId: tiedIds[0]! },
      { scheduledAt: "2026-10-01T14:00:00.000001Z", placementId: tiedIds[1]! },
      { scheduledAt: "2026-10-01T14:00:00.000001Z", placementId: tiedIds[2]! },
      { scheduledAt: "2026-10-01T23:59:59.999999Z", placementId: ids[3]! },
    ].sort((left, right) => left.scheduledAt.localeCompare(right.scheduledAt) || comparePostgresUuid(left.placementId, right.placementId));
    const expectedPageIds = expectedTuples.map((tuple) => tuple.placementId);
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
    expect(pages).toEqual(expectedPageIds);
    const limitTwoPages: string[] = [];
    cursor = null;
    do {
      const query = `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
      const page = await getCalendar(OWNER_WORKSPACE, query);
      expect(page.response.status).toBe(200);
      const returned = page.body.data.items as Array<{ placementId: string; scheduledAt: string }>;
      limitTwoPages.push(...returned.map((item) => item.placementId));
      if (page.body.data.nextCursor) {
        const decoded = JSON.parse(Buffer.from(page.body.data.nextCursor, "base64url").toString("utf8"));
        expect(decoded).toMatchObject({ placementId: returned.at(-1)?.placementId, scheduledAt: returned.at(-1)?.scheduledAt });
      }
      cursor = page.body.data.nextCursor;
      assertGroupBudget(pagingStart);
    } while (cursor);
    expect(limitTwoPages).toEqual(expectedPageIds);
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
    const extremeIds = ["40000000-0000-4000-8000-000000000031", "40000000-0000-4000-8000-000000000032", "40000000-0000-4000-8000-000000000033", "40000000-0000-4000-8000-000000000034"];
    await seedPlacement({ id: extremeIds[0]!, snapshots: [{ revision: 1, at: "0001-01-01T00:00:00.000001Z" }] });
    await seedPlacement({ id: extremeIds[1]!, snapshots: [{ revision: 1, at: "0001-01-01T00:00:00.000002Z" }] });
    await seedPlacement({ id: extremeIds[2]!, snapshots: [{ revision: 1, at: "9999-12-31T12:00:00.000001Z" }] });
    await seedPlacement({ id: extremeIds[3]!, snapshots: [{ revision: 1, at: "9999-12-31T12:00:00.000002Z" }] });
    const rangeBeforeRead = await readIdentityAndDomainSnapshot();
    for (const [from, to] of [["0001-01-01T00:00:00.000000Z", "0001-01-01T00:00:00.000002Z"], ["9999-12-31T12:00:00.000000Z", "9999-12-31T12:00:00.000002Z"]]) {
      const edge = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&timezone=UTC`);
      expect(edge.response.status).toBe(200);
      expect(edge.body.data.items.map((item: any) => item.scheduledAt)).toContain(from.replace("000000Z", "000001Z"));
    }
    for (const [from, to, firstId, secondId, expectedTime] of [
      ["0001-01-01T00:00:00.000000Z", "0001-01-01T00:00:00.000003Z", extremeIds[0]!, extremeIds[1]!, "0001-01-01T00:00:00.000001Z"],
      ["9999-12-31T12:00:00.000000Z", "9999-12-31T12:00:00.000003Z", extremeIds[2]!, extremeIds[3]!, "9999-12-31T12:00:00.000001Z"],
    ]) {
      const first = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&timezone=UTC&limit=1`);
      expect(first.response.status).toBe(200);
      expect(first.body.data.items[0]).toMatchObject({ placementId: firstId, scheduledAt: expectedTime });
      expect(first.body.data.nextCursor).toBeTruthy();
      const second = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&timezone=UTC&limit=1&cursor=${encodeURIComponent(first.body.data.nextCursor)}`);
      expect(second.response.status).toBe(200);
      expect(second.body.data.items[0]).toMatchObject({ placementId: secondId, scheduledAt: expectedTime.replace("000001Z", "000002Z") });
      expect(second.body.data.nextCursor).toBeNull();
    }
    const year9999Local10000 = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent("9999-12-31T11:59:59.000000Z")}&to=${encodeURIComponent("9999-12-31T12:00:01.000000Z")}&timezone=Pacific/Kiritimati`);
    expect(year9999Local10000.body.data.items.find((item: any) => item.placementId === extremeIds[2])).toMatchObject({ scheduledAt: "9999-12-31T12:00:00.000001Z", displayDate: "+010000-01-01", displayTime: "02:00:00.000001", displayOffset: "+14:00" });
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
    expect(fold.body.data.coverage).toEqual({ dateBasis: "current_snapshot_scheduled_at", plannedDrafts: "unavailable" });
    expect(fold.body.data.items.filter((item: any) => dstIds.slice(0, 2).includes(item.placementId)).map((item: any) => [item.displayTime, item.displayOffset])).toEqual([["02:30:00.000001", "+11:00"], ["02:30:00.000001", "+10:00"]]);
    expect(fold.body.data.items.find((item: any) => item.placementId === dstIds[0])).toMatchObject({ scheduledAt: dstRows[0]![0], sourceTimeZone: "Australia/Sydney", chosenOffset: "+11:00" });
    expect(fold.body.data.items.find((item: any) => item.placementId === dstIds[1])).toMatchObject({ scheduledAt: dstRows[1]![0], sourceTimeZone: "Australia/Sydney", chosenOffset: "+10:00" });
    const sameRangeQuery = `from=${encodeURIComponent("2026-04-04T13:00:00Z")}&to=${encodeURIComponent("2026-04-05T14:00:00Z")}&timezone=UTC`;
    const sameRangeUtc = await getCalendar(OWNER_WORKSPACE, sameRangeQuery);
    expect(sameRangeUtc.body.data.items.map((item: any) => [item.placementId, item.scheduledAt])).toEqual(fold.body.data.items.map((item: any) => [item.placementId, item.scheduledAt]));
    const sydneySession = await getWithSessionTimeZone("Australia/Sydney", OWNER_WORKSPACE, sameRangeQuery);
    expect(sydneySession.sessionTimeZone).toBe("Australia/Sydney");
    expect(sydneySession.response.status).toBe(200);
    expect(sydneySession.body.data.items).toEqual(sameRangeUtc.body.data.items);
    const sydneySpring = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent("2026-10-03T14:00:00Z")}&to=${encodeURIComponent("2026-10-04T13:00:00Z")}&timezone=Australia/Sydney`);
    expect(sydneySpring.body.data.items.filter((item: any) => dstIds.slice(2, 4).includes(item.placementId)).map((item: any) => item.scheduledAt)).toEqual(dstRows.slice(2, 4).map(([at]) => at));
    const lordHowe = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent("2026-10-03T14:00:00Z")}&to=${encodeURIComponent("2026-10-04T13:00:00Z")}&timezone=Australia/Lord_Howe`);
    expect(lordHowe.body.data.items.filter((item: any) => dstIds.slice(2, 4).includes(item.placementId)).map((item: any) => [item.displayTime, item.displayOffset])).toEqual([["01:30:00.000001", "+10:30"], ["02:30:00.000001", "+11:00"]]);
    expect(lordHowe.body.data.items.find((item: any) => item.placementId === dstIds[2])).toMatchObject({ scheduledAt: dstRows[2]![0], sourceTimeZone: "Australia/Lord_Howe", chosenOffset: "+10:30" });
    expect(lordHowe.body.data.items.find((item: any) => item.placementId === dstIds[3])).toMatchObject({ scheduledAt: dstRows[3]![0], sourceTimeZone: "Australia/Lord_Howe", chosenOffset: "+11:00" });
    const rollover = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent("2026-12-31T00:00:00Z")}&to=${encodeURIComponent("2027-01-01T00:00:00Z")}&timezone=Pacific/Kiritimati`);
    expect(rollover.body.data.items.find((item: any) => item.placementId === dstIds[4])).toMatchObject({ displayDate: "2027-01-01", displayTime: "13:30:00.000001", displayOffset: "+14:00" });
    expect(rollover.body.data.items.find((item: any) => item.placementId === dstIds[4])).toMatchObject({ scheduledAt: dstRows[4]![0], sourceTimeZone: "Pacific/Kiritimati", chosenOffset: "+14:00" });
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
    const historicalInsideCurrentOutsideId = "40000000-0000-4000-8000-000000000056";
    const historicalOutsideCurrentInsideId = "40000000-0000-4000-8000-000000000057";
    await seedPlacement({ id: historicalOnlyId, currentRevision: 2, snapshots: [{ revision: 1, at: "2026-10-01T10:30:00.000001Z" }] });
    await seedPlacement({ id: unsnapshottedDraftId, state: "draft", snapshots: [] });
    await seedPlacement({ id: preservedStateId, state: "blocked", reason: "credentials_missing", snapshots: [{ revision: 1, at: "2026-10-01T11:00:00.000001Z" }] });
    await seedPlacement({ id: historicalInsideCurrentOutsideId, currentRevision: 2, snapshots: [
      { revision: 1, at: "2026-10-01T13:00:00.000001Z" },
      { revision: 2, at: DAY_TO },
    ] });
    await seedPlacement({ id: historicalOutsideCurrentInsideId, currentRevision: 2, snapshots: [
      { revision: 1, at: "2026-09-30T23:59:59.999999Z" },
      { revision: 2, at: "2026-10-01T13:00:00.000002Z" },
    ] });
    const revisionTwoBeforeRead = await readIdentityAndDomainSnapshot();
    const current = await getCalendar();
    expect(current.body.data.items.filter((item: any) => item.placementId === revisionId).map((item: any) => item.scheduledAt)).toEqual(["2026-10-01T09:00:00.000001Z"]);
    expect(current.body.data.items.some((item: any) => [historicalOnlyId, unsnapshottedDraftId].includes(item.placementId))).toBe(false);
    expect(current.body.data.items.some((item: any) => item.placementId === historicalInsideCurrentOutsideId)).toBe(false);
    expect(current.body.data.items.filter((item: any) => item.placementId === historicalOutsideCurrentInsideId).map((item: any) => item.scheduledAt)).toEqual(["2026-10-01T13:00:00.000002Z"]);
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
    expectExpectedTransactionApiError(outsider, 404, "NOT_FOUND");
    actorSession(null);
    const unauthenticated = await getCalendar();
    expect(unauthenticated.response.status).toBe(401);
    actorSession(CLERK_TENANT_B);
    const tenantBRequest = await getCalendar(TENANT_B_WORKSPACE);
    expect(tenantBRequest.body.data.items.map((item: any) => item.placementId)).toEqual(["40000000-0000-4000-8000-000000000052"]);
    const missingWorkspace = await getCalendar("00000000-0000-4000-8000-000000000099");
    expectExpectedTransactionApiError(missingWorkspace, 404, "NOT_FOUND");
    actorSession(CLERK_OWNER);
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
    const ownerActor = await registerOriginalTask("actual owner actor lookup", app!.requireActor());
    expect(ownerActor.userId).toBe(OWNER_ID);
    const firstPage = await getCalendar(OWNER_WORKSPACE, `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&limit=1`);
    expect(firstPage.response.status).toBe(200);
    const priorCursor = scopeCursor(firstPage.body.data.items[0].placementId, firstPage.body.data.items[0].scheduledAt);
    const preRemovalSnapshot = await readIdentityAndDomainSnapshot();
    const blocker = createTrackedClient(sqlUrl!, "membership-blocker", "UTC");
    blockerApplicationName = applicationName("membership-blocker");
    assertWorkBudget();
    await blocker.unsafe("BEGIN");
    blockerTransactionOpen = true;
    blockerRollback = async () => {
      if (!blockerTransactionOpen) return;
      await blocker.unsafe("ROLLBACK");
      blockerTransactionOpen = false;
    };
    assertWorkBudget();
    const blockerPidRows = await blocker.unsafe<{ pid: number }[]>("SELECT pg_backend_pid() AS pid");
    const blockerPid = blockerPidRows[0]?.pid;
    if (!blockerPid) throw new Error("Membership lock holder has no PostgreSQL PID.");
    assertWorkBudget();
    await blocker.unsafe("SELECT id FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2 FOR UPDATE", [OWNER_WORKSPACE, MEMBER_ID]);
    const blockerIdentity = await backendIdentity(blockerPid);
    if (blockerIdentity.applicationName !== blockerApplicationName || !/FOR UPDATE/i.test(blockerIdentity.query)) throw new Error("Membership lock holder identity did not match the owned blocker session.");
    actorSession(CLERK_MEMBER);
    let removalSettled = false;
    let removalValue: { removed: boolean } | undefined;
    let removalError: unknown;
    const removalPromise = registerOriginalTask("actual identity member removal", app!.removeMemberWithDb(appDb, ownerActor, OWNER_WORKSPACE, MEMBER_ID))
      .then((value) => { removalValue = value; removalSettled = true; return value; })
      .catch((error: unknown) => { removalError = error; removalSettled = true; throw error; });
    void removalPromise.catch(() => undefined);
    const removerApplicationName = applicationName("main");
    const observedRemovalBlock = await waitForObservedBlocker({ queryFragment: "identity_memberships", blockerPid, expectedApplicationName: removerApplicationName, start: revocationStart });
    expect(observedRemovalBlock.blockers).toContain(blockerPid);
    expect(observedRemovalBlock.query).toMatch(/^\s*delete\s+from\s+"?identity_memberships"?/i);
    const removerIdentity = await backendIdentity(observedRemovalBlock.pid);
    assertSameBackendIdentity(observedRemovalBlock, removerIdentity, "member-removal waiter");
    actorSession(CLERK_MEMBER);
    const calendarSelectsBeforeWait = calendarSelectCount;
    let memberGetSettled = false;
    let memberGetError: unknown;
    const memberRequest = makeRequest(OWNER_WORKSPACE, `from=${encodeURIComponent(DAY_FROM)}&to=${encodeURIComponent(DAY_TO)}&timezone=UTC&limit=1&cursor=${encodeURIComponent(priorCursor)}`);
    const memberRequestContext: RequestTaskContext = { request: memberRequest, transactionErrors: [] };
    const memberGetPromise = requestTaskContext.run(memberRequestContext, () => registerOriginalTask("actual member calendar GET", app!.GET(memberRequest)))
      .then((response) => { memberRequestContext.response = response; memberGetSettled = true; return response; })
      .catch((error: unknown) => { memberGetError = error; memberGetSettled = true; throw error; });
    void memberGetPromise.catch(() => undefined);
    let getBlockObserved = false;
    try {
      const observedWorkspaceBlock = await waitForObservedBlocker({ queryFragment: "identity_workspaces", blockerPid: observedRemovalBlock.pid, expectedApplicationName: removerApplicationName, start: revocationStart });
      getBlockObserved = true;
      expect(observedWorkspaceBlock.pid).not.toBe(observedRemovalBlock.pid);
      expect(observedWorkspaceBlock.blockers).toContain(observedRemovalBlock.pid);
      const liveGetWaiter = await backendIdentity(observedWorkspaceBlock.pid);
      assertSameBackendIdentity(observedWorkspaceBlock, liveGetWaiter, "member calendar GET waiter");
      const liveRemovalWaiter = await backendIdentity(observedRemovalBlock.pid);
      assertSameBackendIdentity(observedRemovalBlock, liveRemovalWaiter, "member-removal waiter during GET wait");
      assertSameBackendIdentity(blockerIdentity, await backendIdentity(blockerPid), "membership blocker during lock race");
      expect(calendarSelectCount).toBe(calendarSelectsBeforeWait);
    } finally {
      await blockerRollback();
    }
    expect(getBlockObserved).toBe(true);
    await removalPromise;
    const racedMember = await memberGetPromise;
    expect(removalSettled).toBe(true);
    expect(removalError).toBeUndefined();
    expect(removalValue?.removed).toBe(true);
    expect(racedMember.status).toBe(404);
    memberRequestContext.body = await registerOriginalTask("raced member calendar error JSON", racedMember.clone().json());
    expectExpectedTransactionApiError({ response: racedMember, body: memberRequestContext.body }, 404, "NOT_FOUND");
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
    expectExpectedTransactionApiError(revoked, 404, "NOT_FOUND");
    actorSession(CLERK_OWNER);
    await assertNoWriteAgainst(postRemovalSnapshot);
    actorSession(CLERK_OWNER);
    expect((await getCalendar()).response.status).toBe(200);
    await assertNoWriteAgainst(postRemovalSnapshot);
    const releasedBlocker = await backendIdentity(blockerPid);
    expect(releasedBlocker).toMatchObject({
      pid: blockerIdentity.pid, databaseOid: blockerIdentity.databaseOid, database: blockerIdentity.database,
      role: blockerIdentity.role, applicationName: blockerIdentity.applicationName, backendStart: blockerIdentity.backendStart,
    });
    expect(releasedBlocker.query).toMatch(/ROLLBACK/i);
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
    expect(workloadMode({}).mode).toBe("skip");
    expect(() => authorityFromEnvironment({ [NATIVE_DATABASE_ENV]: "postgres://localhost/anything", [NATIVE_AUTHORITY_ENV]: "{}" })).toThrow(/literal target/);
  });

  it("round-trips a complete strict native grant and resolves the actual module root", () => {
    const expectedRoot = resolve(process.cwd(), "../..");
    expect(REPO_ROOT).toBe(expectedRoot);
    expect(moduleRootFromFile(fileURLToPath(import.meta.url))).toBe(expectedRoot);
    const tempRoot = resolve(tmpdir(), "calendar-module-root-control");
    const nestedModule = join(tempRoot, "apps/web/src/modules/publishing/infrastructure/fixture.test.ts");
    expect(moduleRootFromFile(nestedModule)).toBe(tempRoot);

    const grant = validAuthorityForControl();
    const encoded = JSON.stringify(grant);
    const parsed = authorityFromEnvironment({ [NATIVE_DATABASE_ENV]: TARGET_URL, [NATIVE_AUTHORITY_ENV]: encoded });
    expect(parsed.mode).toBe("native");
    if (parsed.mode !== "native") throw new Error("Complete grant unexpectedly skipped.");
    expect(parsed.url).toBe(TARGET_URL);
    expect(parsed.value).toEqual(grant);
    expect(workloadMode({ [NATIVE_DATABASE_ENV]: TARGET_URL, [NATIVE_AUTHORITY_ENV]: encoded }).mode).toBe("native");
  });

  it("exercises the installed Socket guard's exact positional and own-data object overloads", () => {
    const forwarded: unknown[][] = [];
    let connectCalls = 0;
    const guarded = socketConnectGuard(function (...args: unknown[]) { forwarded.push(args); return "forwarded"; }, () => { connectCalls += 1; });
    const callback = () => undefined;
    expect(Reflect.apply(guarded, {}, [55432, "127.0.0.1"])).toBe("forwarded");
    expect(Reflect.apply(guarded, {}, [55432, "127.0.0.1", callback])).toBe("forwarded");
    expect(forwarded[0]).toEqual([55432, "127.0.0.1"]);
    expect(forwarded[1]).toEqual([55432, "127.0.0.1", callback]);
    const originalOptions = { port: 55432, host: "127.0.0.1" };
    Reflect.apply(guarded, {}, [originalOptions]);
    Reflect.apply(guarded, {}, [{ host: "127.0.0.1", port: 55432 }, callback]);
    expect(forwarded[2]?.[0]).toEqual({ port: 55432, host: "127.0.0.1" });
    expect(forwarded[2]?.[0]).not.toBe(originalOptions);
    expect(Object.isFrozen(forwarded[2]?.[0])).toBe(true);
    expect(forwarded[3]?.[1]).toBe(callback);
    expect(connectCalls).toBe(4);

    const inherited = Object.create({ host: "127.0.0.1" }) as Record<string, unknown>;
    inherited.port = 55432;
    const getter = Object.defineProperty({ port: 55432 }, "host", { enumerable: true, get: () => "127.0.0.1" });
    const hidden = Object.defineProperty({ port: 55432, host: "127.0.0.1" }, "family", { enumerable: false, value: 4 });
    const symbol = { port: 55432, host: "127.0.0.1", [Symbol("route")]: true };
    const adversaries: unknown[][] = [
      [5432, "127.0.0.1"], [55432, "localhost"], [55432, "127.0.0.1", 9], [55432, "127.0.0.1", callback, "extra"],
      ["127.0.0.1"], [{ port: 55432, host: "127.0.0.1", localAddress: "127.0.0.1" }], [inherited], [getter], [hidden], [symbol],
      [Object.assign(Object.create(null), { port: 55432, host: "127.0.0.1" }), callback, "extra"],
    ];
    for (const args of adversaries) expect(() => Reflect.apply(guarded, {}, args)).toThrow(/[Ss]ocket/);
    expect(connectCalls).toBe(4);
  });

  it("tracks self-returning dispatch and late acknowledgement on the installed postgres.js Query", async () => {
    const Query = await loadInstalledPostgresQueryClass();
    const saved = { tasks: originalTasks, sequence: originalTaskSequence, deadline: workDeadline, wall: workWallDeadline, group: activeGroupDeadline, cleanup: cleanupStarted };
    originalTasks = [];
    originalTaskSequence = 0;
    cleanupStarted = false;
    workDeadline = performance.now() + 2_000;
    workWallDeadline = Date.now() + 2_000;
    activeGroupDeadline = workDeadline;
    try {
      let dispatched: any;
      const retained = trackLazyQuery(new Query(["select 1"], [], (query: any) => { dispatched = query; }, () => {}, {}), "portable:installed-query");
      expect((retained as any).raw()).toBe(retained);
      expect(originalTasks).toHaveLength(0);
      expect((retained as any).execute()).toBe(retained);
      await new Promise<void>((resolvePromise) => setImmediate(resolvePromise));
      const originalTask = originalTasks.find((task) => task.label.endsWith(".original"));
      expect(originalTask?.state).toBe("pending");
      dispatched.resolve([{ value: 1 }]);
      await retained;
      await Promise.all(originalTasks.map((task) => task.acknowledged));
      expect(originalTask?.state).toBe("fulfilled");

      activeGroupDeadline = performance.now() + 20;
      let lateDispatched: any;
      const late = trackLazyQuery(new Query(["select 2"], [], (query: any) => { lateDispatched = query; }, () => {}, {}), "portable:late-query");
      expect((late as any).execute()).toBe(late);
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 30));
      const lateOriginal = originalTasks.find((task) => task.label.startsWith("portable:late-query") && task.label.endsWith(".original"));
      expect(lateOriginal?.state).toBe("pending");
      lateDispatched.resolve([{ value: 2 }]);
      await lateOriginal?.acknowledged;
      expect(lateOriginal?.state).toBe("fulfilled");
    } finally {
      originalTasks = saved.tasks;
      originalTaskSequence = saved.sequence;
      workDeadline = saved.deadline;
      workWallDeadline = saved.wall;
      activeGroupDeadline = saved.group;
      cleanupStarted = saved.cleanup;
    }
  });

  it("classifies only a transaction error tied to its exact asserted API response", async () => {
    const saved = { tasks: originalTasks, sequence: originalTaskSequence, deadline: workDeadline, wall: workWallDeadline, group: activeGroupDeadline, cleanup: cleanupStarted };
    originalTasks = [];
    originalTaskSequence = 0;
    cleanupStarted = false;
    workDeadline = performance.now() + 2_000;
    workWallDeadline = Date.now() + 2_000;
    activeGroupDeadline = workDeadline;
    try {
      const context: RequestTaskContext = { request: makeRequest(), transactionErrors: [] };
      const error = Object.assign(new Error("Resource not found"), { code: "NOT_FOUND", status: 404 });
      context.transactionErrors.push(error);
      const transactionTask = requestTaskContext.run(context, () => registerOriginalTask("portable:begin", Promise.reject(error)));
      await expect(transactionTask).rejects.toBe(error);
      await Promise.resolve();
      const response = Response.json({ error: { code: "NOT_FOUND", message: error.message, requestId: "portable-request" } }, { status: 404, headers: { "x-request-id": "portable-request" } });
      context.response = response;
      context.body = await response.clone().json();
      expectExpectedTransactionApiError({ response, body: context.body }, 404, "NOT_FOUND");
      const exactTask = originalTasks[0]!;
      expect(isExpectedTransactionRejection(exactTask)).toBe(true);
      const replacedResponse = Response.json(context.body, { status: 404, headers: { "x-request-id": "portable-request" } });
      expect(isExpectedTransactionRejection({ ...exactTask, expectedFailure: { ...exactTask.expectedFailure!, response: replacedResponse } })).toBe(false);
      expect(isExpectedTransactionRejection({ ...exactTask, error: new Error(error.message) })).toBe(false);
    } finally {
      originalTasks = saved.tasks;
      originalTaskSequence = saved.sequence;
      workDeadline = saved.deadline;
      workWallDeadline = saved.wall;
      activeGroupDeadline = saved.group;
      cleanupStarted = saved.cleanup;
    }
  });

  it("keeps the optional installed-tree benchmark explicit and offline-only", () => {
    expect(process.env[OFFLINE_BENCHMARK_ENV] === undefined || process.env[OFFLINE_BENCHMARK_ENV] === OFFLINE_BENCHMARK_VALUE).toBe(true);
    expect(installedRoots()).toHaveLength(3);
    expect(CANONICAL_SQL).toHaveLength(13);
    expect(trackedSourcePaths()).toContain(FIXTURE_PATH);
    expect(trackedSourcePaths()).toContain("packages/env/src/server.ts");
    expect(INHERITED_METADATA_PATHS).toHaveLength(4);
  });

  it("requires an exact complete inventory and verifies raw relative bytes", async () => {
    const paths = ["apps/web/next.config.ts", "packages/env/src/server.ts"];
    const expected = [sha256("next-config"), sha256("server-env")];
    expect(validateSourceInventoryKeyset(expected, paths)).toEqual(expected);
    expect(() => validateSourceInventoryKeyset(expected.slice(0, 1), paths)).toThrow(/missing or extra/i);
    expect(() => validateSourceInventoryKeyset([...expected, "f".repeat(64)], paths)).toThrow(/missing or extra/i);

    const root = await mkdtemp(join(tmpdir(), "publishing-calendar-inventory-"));
    try {
      await mkdir(join(root, "apps/web"), { recursive: true });
      await mkdir(join(root, "packages/env/src"), { recursive: true });
      await writeFile(join(root, paths[0]!), "next-config");
      await writeFile(join(root, paths[1]!), "server-env");
      const readRelativeBytes = (path: string) => readFile(join(root, path));
      await verifySourceFileInventory(expected, paths, readRelativeBytes);
      expect(canonicalTrackedPathOrder([paths[1]!, paths[0]!])).toEqual(paths);
      await expect(verifySourceFileInventory([...expected].reverse(), paths, readRelativeBytes)).rejects.toThrow(/raw source bytes differ/i);
      await expect(verifySourceFileInventory([expected[0]!, "e".repeat(64)], paths, readRelativeBytes)).rejects.toThrow(/raw source bytes differ/i);

      const actualMetadata = await verifySourceFileInventory(INHERITED_METADATA_HASHES, INHERITED_METADATA_PATHS, readTrackedSourceBytes);
      expect(actualMetadata).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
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
