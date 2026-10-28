import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as dbSchema from "@/lib/db/schema";
import type { AppDb } from "@/lib/db";
import { requireActor } from "@/lib/auth/actor";
import { removeMemberWithDb } from "@/modules/identity/application/workspaces";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { createMediaRecoveryRunner } from "../../application/media-recovery";
import type { MediaProbePort, MediaQuotaPort, MediaUploadRepository, PrivateObjectStoragePort, RecoverableMediaUpload } from "../../application/media-service";
import type { CreativeSql, CreativeSqlTransaction } from "../postgres-creative-repository";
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
const MIGRATION_ROOT = fileURLToPath(new URL("../../../../../drizzle/", import.meta.url));
const PLAN_PATH = fileURLToPath(new URL("../../../../../../../docs/slowlane/recovery/creative-c2-native-acceptance-plan-cloud-2026-10-28.md", import.meta.url));
const DATABASE_NAME = "slowlane_test_creative_c2_native_20261028";
const CLIENT_URL = `postgres://slowlane_test@127.0.0.1:55432/${DATABASE_NAME}`;
const PURPOSE = "slowlane-creative-c2-native-acceptance";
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
const nativeSuite = nativeEnabled ? describe : describe.skip;
const earlyAuthority = nativeEnabled ? parseAuthority() : undefined;
let authority: RootAuthority | undefined;
let client: ReturnType<typeof postgres> | undefined;
let appDb: ReturnType<typeof drizzle<typeof dbSchema>> | undefined;
let recovery: ReturnType<typeof createPostgresMediaRecoveryRepository> | undefined;
let uploads: ReturnType<typeof createPostgresMediaUploadRepository> | undefined;
let fixtureControlsCreated = false;
let restoreNetworkGuards: (() => void) | undefined;
let suiteCloseDeadline = 0;
const originalJobToken = process.env.INTERNAL_JOB_TOKEN;
const originalJobScopes = process.env.INTERNAL_JOB_SCOPES;

function sha256(bytes: Uint8Array | string) {
  return createHash("sha256").update(bytes).digest("hex");
}

function requireClient() {
  if (!client) throw new Error("Native Creative C2 client is not connected.");
  return client;
}

function requireRecovery() {
  if (!recovery || !uploads) throw new Error("Native Creative C2 repositories are not connected.");
  return { recovery, uploads };
}

function nativeCaseTimeout(maximumMs = 30_000) {
  if (!earlyAuthority) return maximumMs;
  return Math.max(1, Math.min(maximumMs, Date.parse(earlyAuthority.window.workUntil) - Date.now()));
}

async function closeOwned(...clients: Array<ReturnType<typeof postgres>>) {
  if (!clients.length) return;
  const acknowledgements = clients.map((owned) => owned.end({ timeout: 5 }));
  const remaining = suiteCloseDeadline - Date.now();
  if (remaining <= 0) throw new Error("Creative C2 shared cleanup allowance expired before close acknowledgements.");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all(acknowledgements),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Creative C2 shared cleanup allowance expired with original close work unresolved.")), remaining); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function parseAuthority(): RootAuthority {
  if (!rawUrl || !rawAuthority) throw new Error("Native Creative C2 authority is incomplete.");
  let value: unknown;
  try { value = JSON.parse(rawAuthority); } catch { throw new Error("Native Creative C2 root authority is malformed JSON."); }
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
  const parsed = new URL(rawUrl);
  const requiredHash = /^[a-f0-9]{64}$/;
  if (parsed.protocol !== "postgres:" || parsed.hostname !== "127.0.0.1" || parsed.port !== "55432"
    || decodeURIComponent(parsed.username) !== "slowlane_test" || parsed.password || parsed.pathname !== `/${DATABASE_NAME}`
    || parsed.search || parsed.hash || rawUrl !== CLIENT_URL)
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
  for (const pin of [grant.source.head, grant.source.tree, grant.source.planSha256, grant.source.fixtureSha256,
    grant.source.loadedSourceSha256, grant.source.lockSha256, grant.source.packageManifestSha256,
    grant.source.node.sha256, grant.source.pnpm.sha256]) {
    if (!requiredHash.test(pin)) throw new Error("Native Creative C2 source/tool pin is malformed.");
  }
  if (!Array.isArray(grant.source.resolvedDependencyRoots) || !grant.source.resolvedDependencyRoots.length
    || grant.source.resolvedDependencyRoots.some((entry) => !exactKeys(entry, ["path", "sha256"]) || !entry.path || !requiredHash.test(entry.sha256) || !entry.path.startsWith("/"))
    || new Set(grant.source.resolvedDependencyRoots.map((entry) => entry.path)).size !== grant.source.resolvedDependencyRoots.length)
    throw new Error("Native Creative C2 resolved dependency pin set is incomplete.");
  const actualHead = execFileSync("git", ["rev-parse", "HEAD"], { cwd: process.cwd(), encoding: "utf8" }).trim();
  const actualTree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: process.cwd(), encoding: "utf8" }).trim();
  if (actualHead !== grant.source.head || actualTree !== grant.source.tree)
    throw new Error("Native Creative C2 source commit/tree differs from the independently issued grant.");
  if (sha256(readFileSync(PLAN_PATH)) !== grant.source.planSha256 || grant.source.planSha256 !== "b195b20ba9c856d87c20a6f2a1236d28d98b11787addb3815c29d19a577e7c23")
    throw new Error("Native Creative C2 acceptance plan bytes changed from the reviewed authority.");
  if (realpathSync(process.execPath) !== grant.source.node.realpath || sha256(readFileSync(process.execPath)) !== grant.source.node.sha256
    || process.execPath !== grant.source.node.path || process.versions.node !== grant.source.node.version || grant.source.node.version !== "24.22.1")
    throw new Error("Native Creative C2 Node executable differs from the independently issued grant.");
  if (realpathSync(grant.source.pnpm.path) !== grant.source.pnpm.realpath
    || sha256(readFileSync(grant.source.pnpm.realpath)) !== grant.source.pnpm.sha256 || grant.source.pnpm.version !== "12.14.0")
    throw new Error("Native Creative C2 pnpm executable differs from the independently issued grant.");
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
  if (sha256(readFileSync(FIXTURE_PATH)) !== grant.source.fixtureSha256)
    throw new Error("Native Creative C2 fixture bytes differ from the independently pinned file.");
  return grant;
}

async function canonicalPreflight() {
  for (const [name, expected] of Object.entries(CANONICAL)) {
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
  return fixture;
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
    input.leaseInMs ?? 100_000, input.updatedAt ?? new Date(),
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

function makeBindings(database: AppDb = appDb as unknown as AppDb) {
  const db = requireClient();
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
  const access = createAppMediaRecoverySql({ database });
  return {
    access,
    uploads: createPostgresMediaUploadRepository(creative),
    recovery: createPostgresMediaRecoveryRepository(creative, access),
  };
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

function withoutClaimChanges(row: Record<string, unknown>) {
  const { recovery_lease_token: _token, recovery_lease_until: _lease, recovery_fence: _fence, updated_at: _updated, ...retained } = row;
  return retained;
}

function withoutClaimChangesInFamilies(snapshot: unknown[]) {
  const mediaRows = snapshot[0] as Array<{ row: Record<string, unknown> }>;
  return [mediaRows.map(({ row }) => withoutClaimChanges(row)), ...snapshot.slice(1)];
}

async function waitUntilBlocked(observer: ReturnType<typeof postgres>, pid: number, blockerPid: number) {
  const deadline = Date.now() + 12_000;
  let latest: unknown;
  while (Date.now() < deadline) {
    const [row] = await observer.unsafe(`SELECT pid,backend_start,query_start,pg_blocking_pids(pid) AS blockers,datid,datname,usename,application_name,query,state FROM pg_stat_activity WHERE pid=$1`, [pid]);
    latest = row;
    if (row?.blockers?.includes(blockerPid)) return row;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Native lock wait was not observable; last activity=${JSON.stringify(latest)}`);
}

async function waitForLockWaiter(observer: ReturnType<typeof postgres>, sql: string, args: (string | number | Date | string[] | null)[] = []) {
  const deadline = Date.now() + 12_000;
  while (Date.now() < deadline) {
    const [row] = await observer.unsafe(sql, args);
    if (row) return row as unknown as { pid: number };
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("Native lock waiter did not appear in pg_stat_activity.");
}

function installNativeSocketGuards() {
  const net = runtimeRequire("node:net") as typeof import("node:net");
  const tls = runtimeRequire("node:tls") as typeof import("node:tls");
  const http = runtimeRequire("node:http") as typeof import("node:http");
  const https = runtimeRequire("node:https") as typeof import("node:https");
  const dns = runtimeRequire("node:dns") as typeof import("node:dns");
  const dnsPromises = dns.promises;
  const descriptors = [
    [net.Socket.prototype, "connect"], [tls, "connect"], [http, "request"], [https, "request"],
    [dns, "lookup"], [dnsPromises, "lookup"], [globalThis, "fetch"],
  ] as const;
  const originals = descriptors.map(([target, key]) => Object.getOwnPropertyDescriptor(target, key));
  if (originals.some((descriptor) => !descriptor)) throw new Error("Native socket guard could not preserve an original property descriptor.");
  const setValue = (target: object, key: PropertyKey, value: unknown) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    Object.defineProperty(target, key, { ...descriptor, value });
  };
  const connectDescriptor = originals[0]!;
  setValue(net.Socket.prototype, "connect", function (this: import("node:net").Socket, ...args: unknown[]) {
    const first = args[0];
    const options = first && typeof first === "object" ? first as { host?: string; hostname?: string; port?: number } : undefined;
    const host = options?.host ?? options?.hostname ?? (typeof args[1] === "string" ? args[1] : undefined);
    const port = options?.port ?? (typeof first === "number" ? first : typeof args[1] === "number" ? args[1] : undefined);
    if (host !== "127.0.0.1" || port !== 55432) throw new Error("Creative C2 native guard rejected a non-target TCP socket.");
    return (connectDescriptor.value as (...values: unknown[]) => unknown).apply(this, args);
  });
  const deny = () => { throw new Error("Creative C2 native fixture forbids DNS, TLS, HTTP, and fetch."); };
  for (const [target, key] of descriptors.slice(1)) setValue(target, key, deny);
  return () => {
    descriptors.forEach(([target, key], index) => Object.defineProperty(target, key, originals[index]!));
  };
}

it("pins actual canonical migration bytes offline", async () => canonicalPreflight());

if (nativeRequested && !nativeEnabled) {
  it("rejects partial Creative C2 root authority before opening a socket", () => {
    expect(nativeEnabled).toBe(true);
  });
}

nativeSuite("Creative C2 native recovery progress and claim acceptance", () => {
  beforeAll(async () => {
    authority = earlyAuthority;
    if (!authority) throw new Error("Native Creative C2 authority was not parsed before fixture setup.");
    suiteCloseDeadline = Math.min(Date.parse(authority.window.cleanupUntil), Date.now() + authority.window.maximumSuiteMs + authority.window.maximumCleanupMs);
    await canonicalPreflight();
    const sourceFixture = await readFile(FIXTURE_PATH);
    expect(sha256(sourceFixture)).toBe(authority.source.fixtureSha256);
    restoreNetworkGuards = installNativeSocketGuards();
    client = postgres(rawUrl!, {
      max: 8, connect_timeout: 5, idle_timeout: 2, onnotice: () => {},
      connection: { statement_timeout: 10_000, lock_timeout: 3_000 },
    });
    const [identity] = await requireClient().unsafe(`SELECT current_database() AS database_name, current_user, session_user,
      (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS database_oid,
      (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) AS owner_name,
      current_setting('server_version_num')::int AS server_version_num, inet_server_addr()::text AS server_addr,
      inet_server_port() AS server_port, pg_postmaster_start_time()::text AS postmaster_start`);
    expect(identity).toEqual({ database_name: DATABASE_NAME, current_user: "slowlane_test", session_user: "slowlane_test",
      database_oid: authority!.target.oid, owner_name: authority!.target.owner, server_version_num: 180006,
      server_addr: authority!.target.serverAddress.replace("/32", ""), server_port: 5432,
      postmaster_start: authority!.target.postmasterStart });
    const [inventory] = await requireClient().unsafe(`SELECT
      (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S','f')) AS relations,
      (SELECT count(*)::int FROM pg_namespace WHERE nspname NOT IN ('public','pg_catalog','information_schema') AND nspname NOT LIKE 'pg_toast%') AS extra_schemas,
      (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public') AS public_functions,
      (SELECT count(*)::int FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal) AS public_triggers,
      (SELECT count(*)::int FROM pg_extension WHERE extname <> 'plpgsql') AS extra_extensions,
      (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()) AS other_sessions`);
    expect(inventory).toEqual({ relations: 0, extra_schemas: 0, public_functions: 0, public_triggers: 0, extra_extensions: 0, other_sessions: 0 });
    for (const [name] of Object.entries(CANONICAL)) {
      const migration = await readFile(new URL(name, `file://${MIGRATION_ROOT}/`), "utf8");
      await requireClient().unsafe(migration, [], { prepare: false });
    }
    appDb = drizzle(requireClient(), { schema: dbSchema });
    dbHarness.database = appDb;
    process.env.INTERNAL_JOB_TOKEN = `creative-c2-synthetic-${randomUUID()}-${randomUUID()}`;
    process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
    const accessDb = appDb as unknown as AppDb;
    const capability = serviceCapabilityForCli("creative.jobs.run");
    expect(capability.purpose).toBe("creative.jobs.run");
    // Keep the actual generated AppDb transaction bridge active for access.claim/effects.
    void accessDb;
    const bindings = makeBindings();
    recovery = bindings.recovery;
    uploads = bindings.uploads;
  }, 25_000);

  afterAll(async () => {
    const errors: unknown[] = [];
    if (fixtureControlsCreated && authority?.cleanup.allowFixtureControlRemoval) {
      try {
        await requireClient().unsafe("DROP TRIGGER IF EXISTS creative_c2_reject_finish_cleanup ON identity_audit_events; DROP FUNCTION IF EXISTS creative_c2_reject_finish_cleanup_fn()", [], { prepare: false });
      } catch (error) { errors.push(error); }
    }
    if (client) {
      try { await closeOwned(client); } catch (error) { errors.push(error); }
    }
    try { restoreNetworkGuards?.(); } catch (error) { errors.push(error); }
    if (originalJobToken === undefined) delete process.env.INTERNAL_JOB_TOKEN; else process.env.INTERNAL_JOB_TOKEN = originalJobToken;
    if (originalJobScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES; else process.env.INTERNAL_JOB_SCOPES = originalJobScopes;
    if (errors.length) throw new AggregateError(errors, "Creative C2 native cleanup did not receive all acknowledgements.");
  }, 20_000);

  it("makes bounded progress past malformed/deferred pre-LIMIT rows across reconstructed runners", async () => {
    const fixture = await seedWorkspace();
    const old = new Date(Date.now() - 60_000);
    const excluded: string[] = [];
    for (let i = 0; i < 11; i++) {
      excluded.push((await seedMedia(fixture, { status: "archived", uploadState: "initializing", updatedAt: old })).id as string);
      excluded.push((await seedMedia(fixture, { objectKey: `wrong/${randomUUID()}`, updatedAt: old })).id as string);
      excluded.push((await seedMedia(fixture, { recoveryFence: "9007199254740991", updatedAt: old })).id as string);
      excluded.push((await seedMedia(fixture, { workspaceId: randomUUID(), actorId: randomUUID(), updatedAt: old })).id as string);
    }
    const controls = [
      (await seedMedia(fixture, { status: "ready", uploadState: "complete", quotaState: "committed", storageVersion: "ready-control-version", byteSize: 100, expiresInMs: 600_000, updatedAt: old })).id as string,
      (await seedMedia(fixture, { expiresInMs: 600_000, updatedAt: old })).id as string,
      (await seedMedia(fixture, { leaseToken: randomUUID(), leaseInMs: 600_000, updatedAt: old })).id as string,
    ];
    const due = [] as string[];
    const tiedAt = new Date(old.getTime() + 1);
    for (let index = 0; index < 5; index++) due.push((await seedMedia(fixture, { updatedAt: tiedAt })).id as string);
    const beforeExcluded = await rowSnapshot(fixture.workspaceId, [...excluded, ...controls]);
    const first = createMediaRecoveryRunner({ repository: requireRecovery().recovery, ...adapters() });
    const firstResult = await first.run({ limit: 2 });
    expect(firstResult).toEqual({ visited: 2, ready: 0, cleaned: 0, deferred: 2, failed: 0 });
    const firstClaim = await requireClient().unsafe(`SELECT id,recovery_lease_token,recovery_lease_until,recovery_fence FROM creative_media WHERE id=ANY($1::uuid[]) ORDER BY updated_at,id`, [due]);
    expect(firstClaim.filter((row) => row.recovery_lease_token !== null)).toHaveLength(2);
    expect(firstClaim.filter((row) => row.recovery_lease_token !== null).map((row) => row.id)).toEqual([...due].sort().slice(0, 2));
    expect(new Set(firstClaim.filter((row) => row.recovery_lease_token !== null).map((row) => row.recovery_lease_token)).size).toBe(2);
    const second = createMediaRecoveryRunner({ repository: makeBindings().recovery, ...adapters() });
    const secondResult = await second.run({ limit: 2 });
    expect(secondResult).toEqual({ visited: 2, ready: 0, cleaned: 0, deferred: 2, failed: 0 });
    const third = createMediaRecoveryRunner({ repository: makeBindings().recovery, ...adapters() });
    expect(await third.run({ limit: 2 })).toEqual({ visited: 1, ready: 0, cleaned: 0, deferred: 1, failed: 0 });
    const afterExcluded = await rowSnapshot(fixture.workspaceId, [...excluded, ...controls]);
    expect(afterExcluded).toEqual(beforeExcluded);
    const claimed = await requireClient().unsafe(`SELECT count(*)::int AS count FROM creative_media WHERE id=ANY($1::uuid[]) AND recovery_lease_token IS NOT NULL`, [due]);
    expect(claimed[0].count).toBe(4);
    expect(due).toHaveLength(5);
  }, nativeCaseTimeout());

  it("persists only safely incrementable fence claims and rejects expired grants", async () => {
    const fixture = await seedWorkspace();
    const boundary = ["9007199254740990", "9007199254740991", "9007199254740992"];
    const ids: string[] = [];
    for (const recoveryFence of boundary) ids.push((await seedMedia(fixture, { recoveryFence })).id as string);
    const before = await rowSnapshot(fixture.workspaceId, ids);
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
    const id = (await seedMedia(fixture)).id as string;
    const beforeExpired = await rowSnapshot(fixture.workspaceId, [id]);
    const expired = await access.claim({ workspaceId: fixture.workspaceId, uploadId: id, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() - 1000) });
    expect(expired).toBeNull();
    expect(await rowSnapshot(fixture.workspaceId, [id])).toEqual(beforeExpired);
    expect(await access.claim({ workspaceId: fixture.workspaceId, uploadId: id, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) })).not.toBeNull();
  }, nativeCaseTimeout());

  it("honors canonical CHECK constraints and revalidates structural fields under row locks", async () => {
    const fixture = await seedWorkspace();
    const invalidFenceId = (await seedMedia(fixture)).id as string;
    const invalidFenceBefore = await rowSnapshot(fixture.workspaceId, [invalidFenceId]);
    await expect(requireClient().unsafe("UPDATE creative_media SET recovery_fence=-1 WHERE workspace_id=$1 AND id=$2", [fixture.workspaceId, invalidFenceId])).rejects.toMatchObject({ code: "23514" });
    expect(await rowSnapshot(fixture.workspaceId, [invalidFenceId])).toEqual(invalidFenceBefore);
    expect(await makeBindings().access.claim({ workspaceId: fixture.workspaceId, uploadId: invalidFenceId, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) })).not.toBeNull();
    await expect(seedMedia(fixture, { status: "ready", uploadState: "complete", quotaState: "committed" })).rejects.toMatchObject({ code: "23514" });

    const { access, uploads: uploadRepo } = makeBindings();
    const changedKeyId = (await seedMedia(fixture)).id as string;
    expect((await uploadRepo.listRecoverable({ limit: 200 })).some((row) => row.id === changedKeyId)).toBe(true);
    await requireClient().unsafe("UPDATE creative_media SET object_key=$3 WHERE workspace_id=$1 AND id=$2", [fixture.workspaceId, changedKeyId, `wrong/${changedKeyId}`]);
    const changedKey = await rowSnapshot(fixture.workspaceId, [changedKeyId]);
    expect(await access.claim({ workspaceId: fixture.workspaceId, uploadId: changedKeyId, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) })).toBeNull();
    expect(await rowSnapshot(fixture.workspaceId, [changedKeyId])).toEqual(changedKey);

    const lockedId = (await seedMedia(fixture)).id as string;
    const observer = postgres(rawUrl!, { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const blocker = postgres(rawUrl!, { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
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
      await closeOwned(blocker, observer);
    }

    const orphanWorkspace = randomUUID();
    const orphan = (await seedMedia(fixture, { workspaceId: orphanWorkspace, actorId: randomUUID() })).id as string;
    const beforeOrphan = await rowSnapshot(orphanWorkspace, [orphan]);
    expect((await uploadRepo.listRecoverable({ limit: 200 })).some((row) => row.id === orphan)).toBe(false);
    expect(await access.claim({ workspaceId: orphanWorkspace, uploadId: orphan, actorId: randomUUID(), leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) })).toBeNull();
    expect(await rowSnapshot(orphanWorkspace, [orphan])).toEqual(beforeOrphan);
  }, nativeCaseTimeout());

  it("serializes two real claims through the same locked workspace and gives only one lease", async () => {
    const fixture = await seedWorkspace();
    const candidate = await requireRecovery().uploads.listRecoverable({ limit: 200 });
    const row = candidate.find((item) => item.workspaceId === fixture.workspaceId);
    expect(row).toBeDefined();
    if (!row) throw new Error("Native claim fixture discovery did not return its scoped row.");
    const observer = postgres(rawUrl!, { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const blocker = postgres(rawUrl!, { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const claims: Array<Promise<number | null>> = [];
    try {
      await blocker.begin(async (tx) => {
        const [activity] = await tx.unsafe("SELECT pg_backend_pid() AS pid");
        const blockerPid = Number(activity.pid);
        await tx.unsafe("SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE", [fixture.workspaceId]);
        for (let index = 0; index < 2; index++) {
          const bound = makeBindings();
          claims.push(bound.access.claim({ workspaceId: row.workspaceId, uploadId: row.id, actorId: row.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) }));
        }
        const deadline = Date.now() + 8_000;
        let waiters: Array<{ pid: number }> = [];
        while (Date.now() < deadline) {
          waiters = await observer.unsafe("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pid<>$1 AND wait_event_type='Lock' AND query ILIKE '%FOR UPDATE%'", [blockerPid]);
          if (waiters.length >= 2) break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(waiters).toHaveLength(2);
        for (const waiter of waiters) await waitUntilBlocked(observer, Number(waiter.pid), blockerPid);
      });
      const claimResults = await Promise.all(claims);
      expect(claimResults.filter((claim) => claim !== null)).toHaveLength(1);
      expect(claimResults.filter((claim) => claim === null)).toHaveLength(1);
    } finally {
      await closeOwned(blocker, observer);
    }
  }, nativeCaseTimeout());

  it("claims a disjoint workspace while the first workspace row remains locked", async () => {
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture, { workspaceId: fixture.otherWorkspaceId, actorId: fixture.otherActorId, updatedAt: new Date(Date.now() + 1000) })).id as string;
    const blocker = postgres(rawUrl!, { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    try {
      await blocker.begin(async (tx) => {
        await tx.unsafe("SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE", [fixture.workspaceId]);
        const result = await makeBindings().access.claim({ workspaceId: fixture.otherWorkspaceId, uploadId: id, actorId: fixture.otherActorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) });
        expect(result).not.toBeNull();
      });
    } finally {
      await closeOwned(blocker);
    }
  }, nativeCaseTimeout());

  it("rechecks lease expiry after real workspace and media lock waits", async () => {
    const fixture = await seedWorkspace();
    const observer = postgres(rawUrl!, { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const blocker = postgres(rawUrl!, { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const longWindowClient = postgres(rawUrl!, {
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
        await blocker.begin(async (tx) => {
          const [activity] = await tx.unsafe("SELECT pg_backend_pid() AS pid");
          const blockerPid = Number(activity.pid);
          if (lockTarget === "workspace") await tx.unsafe("SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE", [fixture.workspaceId]);
          else await tx.unsafe("SELECT id FROM creative_media WHERE workspace_id=$1 AND id=$2 FOR UPDATE", [fixture.workspaceId, id]);
          const [timestamp] = await observer.unsafe("SELECT clock_timestamp() AS now");
          const leaseUntil = new Date(new Date(timestamp.now).getTime() + 3000);
          claim = access.claim({ workspaceId: fixture.workspaceId, uploadId: id, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil });
          const queryFilter = lockTarget === "workspace" ? "%identity_workspaces%FOR UPDATE%" : "%UPDATE creative_media%";
          const waiting = await waitForLockWaiter(observer, "SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND pid<>$1 AND query ILIKE $2 ORDER BY query_start DESC LIMIT 1", [blockerPid, queryFilter]);
          await waitUntilBlocked(observer, Number(waiting.pid), blockerPid);
          while (true) {
            const [clock] = await observer.unsafe("SELECT clock_timestamp() AS now");
            if (new Date(clock.now) >= leaseUntil) break;
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
        });
        expect(claim).toBeDefined();
        expect(await claim).toBeNull();
        expect(await rowSnapshot(fixture.workspaceId, [id])).toEqual(before);
        claim = undefined;
      }
    } finally {
      await closeOwned(blocker, observer, longWindowClient);
    }
  }, nativeCaseTimeout());

  it("rejects a service-purpose change that occurs while the real claim waits", async () => {
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture, { updatedAt: new Date(Date.now() + 1000) })).id as string;
    const before = await rowSnapshot(fixture.workspaceId, [id]);
    const observer = postgres(rawUrl!, { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const blocker = postgres(rawUrl!, { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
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
    } finally {
      if (savedScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES; else process.env.INTERNAL_JOB_SCOPES = savedScopes;
      await closeOwned(blocker, observer);
    }
  }, nativeCaseTimeout());

  it("rejects an initially disabled or wrong-purpose capability before any claim write", async () => {
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture)).id as string;
    const before = await rowSnapshot(fixture.workspaceId, [id]);
    const savedScopes = process.env.INTERNAL_JOB_SCOPES;
    try {
      process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
      const access = createAppMediaRecoverySql({ database: appDb as unknown as AppDb });
      expect(() => access.authorize()).toThrow(/service runner is not configured/i);
      await expect(access.claim({ workspaceId: fixture.workspaceId, uploadId: id, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) })).rejects.toThrow(/service runner is not configured/i);
      expect(await rowSnapshot(fixture.workspaceId, [id])).toEqual(before);
    } finally {
      if (savedScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES; else process.env.INTERNAL_JOB_SCOPES = savedScopes;
    }
  }, nativeCaseTimeout());

  it("defers unknown quota, missing-version cleanup, and committed cleanup without settlement authority", async () => {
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
    const runner = createMediaRecoveryRunner({ repository: requireRecovery().recovery, ...ports });
    expect(await runner.run({ limit: 3 })).toEqual({ visited: 3, ready: 0, cleaned: 0, deferred: 3, failed: 0 });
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
    expect(withoutClaimChangesInFamilies(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])))
      .toEqual(withoutClaimChangesInFamilies(beforeFamilies));
  }, nativeCaseTimeout());

  it("keeps incomplete multipart observations deferred after runner reconstruction", async () => {
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture, { uploadState: "multipart_completing", status: "validating", multipartState: "complete_pending", expiresInMs: -100_000 })).id as string;
    const before = await rowSnapshot(fixture.workspaceId, [id]);
    const beforeFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    const ports = adapters({ storageComplete: false });
    let lateCompletion: ((value: { state: "complete"; bytes: Uint8Array; objectVersion: string }) => void) | undefined;
    const lateExternalCompletion = new Promise<{ state: "complete"; bytes: Uint8Array; objectVersion: string }>((resolve) => { lateCompletion = resolve; });
    ports.storage.recoverMultipart = vi.fn(async () => Promise.race([lateExternalCompletion, Promise.resolve({ state: "incomplete" as const })]));
    const first = createMediaRecoveryRunner({ repository: requireRecovery().recovery, ...ports });
    const result = await first.run({ limit: 1 });
    expect(result).toEqual({ visited: 1, ready: 0, cleaned: 0, deferred: 1, failed: 0 });
    const restarted = createMediaRecoveryRunner({ repository: makeBindings().recovery, ...adapters({ storageComplete: false }) });
    const second = await restarted.run({ limit: 1 });
    expect(second).toEqual({ visited: 0, ready: 0, cleaned: 0, deferred: 0, failed: 0 });
    const after = await rowSnapshot(fixture.workspaceId, [id]);
    expect(after).not.toEqual(before);
    expect(after[0]).toMatchObject({ upload_state: "multipart_completing", status: "validating", multipart_state: "complete_pending", quota_state: "reserved" });
    expect(withoutClaimChangesInFamilies(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])))
      .toEqual(withoutClaimChangesInFamilies(beforeFamilies));
    expect(ports.storage.recoverMultipart).toHaveBeenCalledTimes(1);
    const afterRestart = await rowSnapshot(fixture.workspaceId, [id]);
    lateCompletion?.({ state: "complete", bytes: new Uint8Array([1]), objectVersion: "late" });
    await Promise.resolve();
    expect(await rowSnapshot(fixture.workspaceId, [id])).toEqual(afterRestart);
  }, nativeCaseTimeout());

  it("rolls back a real effect callback sentinel and denies stale claim tuples", async () => {
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture, { status: "rejected", uploadState: "cleanup_pending", quotaState: "release_pending" })).id as string;
    const referenceId = (await seedMedia(fixture)).id as string;
    await requireClient().unsafe("UPDATE creative_media SET context='ai_reference' WHERE workspace_id=$1 AND id=$2", [fixture.workspaceId, referenceId]);
    const bindings = await claimSpecific(fixture, id);
    const { row } = bindings;
    const setId = randomUUID();
    await requireClient().unsafe("INSERT INTO creative_sets (id,workspace_id,created_by,name,media_type) VALUES ($1,$2,$3,'Fixture set','image')", [setId, fixture.workspaceId, fixture.actorId]);
    await requireClient().unsafe("INSERT INTO creative_set_members (workspace_id,set_id,media_id,media_version,position) VALUES ($1,$2,$3,1,0)", [fixture.workspaceId, setId, id]);
    await requireClient().unsafe("INSERT INTO creative_personas (workspace_id,created_by,name,attributes,base_media_id,base_media_version) VALUES ($1,$2,'Fixture persona','{}'::jsonb,$3,1)", [fixture.workspaceId, fixture.actorId, referenceId]);
    await requireClient().unsafe(`INSERT INTO creative_media_effects
      (workspace_id,media_id,actor_id,effect_kind,reservation_key,object_key,object_version,command_binding_sha256,outcome,recovery_lease_token,recovery_lease_until,recovery_fence)
      VALUES ($1,$2,$3,'delete',$4,$5,'fixture-version',$6,'unknown',$7,$8,$9)`, [fixture.workspaceId, id, fixture.actorId, row.reservationKey, row.objectKey, "b".repeat(64), row.recoveryLeaseToken, row.recoveryLeaseUntil, row.recoveryFence]);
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
    expect(await tenantFamilySnapshot(fixture.workspaceId, [referenceId])).toEqual(before);
    await bindings.recovery.withEffect(row, "mark_quota_state", (repository) => repository.markQuotaState({ workspaceId: fixture.workspaceId, uploadId: id, state: "released" }));
    const afterPositive = await rowSnapshot(fixture.workspaceId, [id]);
    expect((afterPositive[0] as Record<string, unknown>).quota_state).toBe("released");
    const familiesAfterPositive = await tenantFamilySnapshot(fixture.workspaceId, [referenceId], [fixture.otherWorkspaceId]);
    expect(familiesAfterPositive.slice(1)).toEqual(before.slice(1));
    expect((familiesAfterPositive[0] as unknown as Array<{ row: Record<string, unknown> }>).find(({ row: media }) => media.id === id)?.row.quota_state).toBe("released");
  }, nativeCaseTimeout());

  it("rejects effects after lease expiry and replacement without invoking the caller", async () => {
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture, { status: "rejected", uploadState: "cleanup_pending", quotaState: "release_pending" })).id as string;
    const bindings = await claimSpecific(fixture, id, 1500);
    const callback = vi.fn(async (_repository: MediaUploadRepository) => "must not run");
    while (true) {
      const [clock] = await requireClient().unsafe("SELECT clock_timestamp() AS now");
      if (new Date(clock.now) >= bindings.row.recoveryLeaseUntil!) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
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

  it("rolls back finish_cleanup and its real audit insert when a fixture trigger rejects the audit", async () => {
    if (!authority?.cleanup.allowFixtureControlRemoval) throw new Error("Root authority did not permit fixture-control cleanup.");
    const fixture = await seedWorkspace();
    const id = (await seedMedia(fixture, { status: "rejected", uploadState: "cleanup_pending", quotaState: "release_pending" })).id as string;
    const bindings = await claimSpecific(fixture, id);
    const before = await rowSnapshot(fixture.workspaceId, [id]);
    const beforeFamilies = await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId]);
    const [beforeAudit] = await requireClient().unsafe("SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=$1", [fixture.workspaceId]);
    fixtureControlsCreated = true;
    await requireClient().unsafe(`CREATE FUNCTION public.creative_c2_reject_finish_cleanup_fn() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'fixture audit failure'; END $$;
      CREATE TRIGGER creative_c2_reject_finish_cleanup BEFORE INSERT ON identity_audit_events
      FOR EACH ROW EXECUTE FUNCTION public.creative_c2_reject_finish_cleanup_fn()`, [], { prepare: false });
    try {
      await expect(bindings.recovery.withEffect(bindings.row, "finish_cleanup", (repository) => repository.finishCleanup({ workspaceId: fixture.workspaceId, uploadId: id, state: "released" }))).rejects.toThrow(/fixture audit failure/i);
      expect(await rowSnapshot(fixture.workspaceId, [id])).toEqual(before);
      expect(await tenantFamilySnapshot(fixture.workspaceId, [], [fixture.otherWorkspaceId])).toEqual(beforeFamilies);
      const [afterAudit] = await requireClient().unsafe("SELECT count(*)::int AS count FROM identity_audit_events WHERE workspace_id=$1", [fixture.workspaceId]);
      expect(afterAudit).toEqual(beforeAudit);
    } finally {
      await requireClient().unsafe("DROP TRIGGER IF EXISTS creative_c2_reject_finish_cleanup ON identity_audit_events; DROP FUNCTION IF EXISTS public.creative_c2_reject_finish_cleanup_fn()", [], { prepare: false });
      fixtureControlsCreated = false;
    }
  }, nativeCaseTimeout());

  it("removes an actual Clerk-backed actor membership under the Identity writer lock", async () => {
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
    const observer = postgres(rawUrl!, { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    const blocker = postgres(rawUrl!, { max: 1, connect_timeout: 5, idle_timeout: 2, onnotice: () => {} });
    let removal: Promise<{ removed: boolean }> | undefined;
    let claim: Promise<number | null> | undefined;
    try {
      await blocker.begin(async (tx) => {
        const [activity] = await tx.unsafe("SELECT pg_backend_pid() AS pid");
        const blockerPid = Number(activity.pid);
        await tx.unsafe("SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE", [fixture.workspaceId]);
        removal = removeMemberWithDb(appDb as unknown as AppDb, actor, fixture.workspaceId, fixture.actorId);
        const deadline = Date.now() + 8_000;
        let waiters: Array<{ pid: number }> = [];
        while (Date.now() < deadline) {
          waiters = await observer.unsafe("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pid<>$1 AND wait_event_type='Lock' AND query ILIKE '%identity_workspaces%FOR UPDATE%'", [blockerPid]);
          if (waiters.length >= 1) break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(waiters.length).toBeGreaterThanOrEqual(1);
        const identityWriterPid = Number(waiters[0].pid);
        await waitUntilBlocked(observer, identityWriterPid, blockerPid);
        claim = bindings.access.claim({ workspaceId: fixture.workspaceId, uploadId: readyForRecovery, actorId: fixture.actorId, leaseToken: randomUUID(), leaseUntil: new Date(Date.now() + 60_000) });
        let bothWaiters: Array<{ pid: number }> = [];
        while (Date.now() < deadline) {
          bothWaiters = await observer.unsafe("SELECT pid FROM pg_stat_activity WHERE datname=current_database() AND pid<>$1 AND wait_event_type='Lock' AND query ILIKE '%identity_workspaces%FOR UPDATE%' ORDER BY query_start", [blockerPid]);
          if (bothWaiters.length >= 2) break;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        expect(bothWaiters).toHaveLength(2);
        const identityWait = await waitUntilBlocked(observer, identityWriterPid, blockerPid);
        const claimWait = await waitUntilBlocked(observer, Number(bothWaiters[1].pid), blockerPid);
        expect(identityWait.pid).toBe(identityWriterPid);
        expect(claimWait.blockers).toContain(blockerPid);
        const [queue] = await observer.unsafe("SELECT pg_blocking_pids($1) AS blockers", [Number(bothWaiters[1].pid)]);
        if (queue.blockers.includes(identityWriterPid)) expect(queue.blockers).toContain(identityWriterPid);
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
      await closeOwned(blocker, observer);
    }
  }, nativeCaseTimeout());
});

