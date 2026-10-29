import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { PGlite } from "@electric-sql/pglite";
import type { SQL } from "drizzle-orm";
import { count, eq, getTableName, inArray, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import * as coreSchema from "@/lib/db/schema";
import { createWorkspaceWithDb } from "@/modules/identity/application/core";
import { userId } from "@/modules/identity/domain/ids";
import * as publishingSchema from "@/modules/publishing/infrastructure/schema";
import { createCredentialVault } from "@/modules/publishing/infrastructure/secrets";
import { createMetaOAuthCredentialTransactionPort } from "./meta-credentials";
import { sessionBindingHash, sha256 } from "./meta-oauth";
import { createMetaOAuthStore } from "./meta-oauth-store";
import * as advertisingSchema from "./schema";
import {
  advertisingAccountSelections,
  advertisingAccounts,
  advertisingConnections,
  advertisingOauthStates,
} from "./schema";

const databaseSchema = {
  ...coreSchema,
  ...publishingSchema,
  ...advertisingSchema,
};

vi.mock("server-only", () => ({}));
const dbHarness = vi.hoisted(() => ({ database: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: () => dbHarness.database }));

const cursorSecret = "meta-portable-store-test-secret-32-bytes";
let embedded: PGlite | null = null;

const NATIVE_OPT_IN = "SLOWLANE_ADVERTISING_A1_NATIVE";
const NATIVE_GRANT = "SLOWLANE_ADVERTISING_A1_NATIVE_GRANT";
const NATIVE_TARGET_NAME = "slowlane_test_mvp_advertising_a1_20261029";
const NATIVE_TEST_ROLE = "slowlane_test";
const NATIVE_MIGRATIONS = [
  "0000_create_users.sql",
  "0001_sudden_salo.sql",
  "0002_identity_foundation.sql",
  "0003_brand.sql",
  "0007_publishing.sql",
  "0008_advertising.sql",
] as const;

type NativeGrant = Readonly<{
  format: "slowlane-advertising-a1-native-grant-v1";
  grantId: string;
  issuedAt: string;
  expiresAt: string;
  workSeconds: 360;
  cleanupSeconds: 20;
  target: Readonly<{
    database: typeof NATIVE_TARGET_NAME;
    role: typeof NATIVE_TEST_ROLE;
    owner: typeof NATIVE_TEST_ROLE;
    currentRole: typeof NATIVE_TEST_ROLE;
    sessionRole: typeof NATIVE_TEST_ROLE;
    host: "127.0.0.1" | "::1";
    address: "127.0.0.1" | "::1";
    port: number;
    databaseOid: number;
    serverVersion: string;
    postmasterStart: string;
  }>;
  databaseUrl: string;
  hashes: Readonly<{
    fixtureSource: string;
    pnpmLock: string;
    migrations: string;
    toolchain: string;
  }>;
  controlDdlPermissions: readonly [];
}>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

function parseNativeGrant(raw: string | undefined): NativeGrant {
  if (!raw)
    throw new Error(`${NATIVE_GRANT} is required when native mode is enabled.`);
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error(`${NATIVE_GRANT} must contain valid JSON.`);
  }
  if (!isRecord(value)) throw new Error("Native grant must be an object.");
  const exactKeys = (
    object: Record<string, unknown>,
    keys: readonly string[],
  ) =>
    Object.keys(object).length === keys.length &&
    keys.every((key) => key in object);
  if (
    !exactKeys(value, [
      "format",
      "grantId",
      "issuedAt",
      "expiresAt",
      "workSeconds",
      "cleanupSeconds",
      "target",
      "databaseUrl",
      "hashes",
      "controlDdlPermissions",
    ]) ||
    value.format !== "slowlane-advertising-a1-native-grant-v1" ||
    typeof value.grantId !== "string" ||
    !/^[A-Za-z0-9_-]{16,80}$/.test(value.grantId) ||
    typeof value.issuedAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.issuedAt) ||
    typeof value.expiresAt !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value.expiresAt) ||
    value.workSeconds !== 360 ||
    value.cleanupSeconds !== 20 ||
    typeof value.databaseUrl !== "string" ||
    !Array.isArray(value.controlDdlPermissions) ||
    !isRecord(value.target) ||
    !isRecord(value.hashes)
  )
    throw new Error(
      "Native grant is malformed or contains unsupported authority.",
    );
  const issuedAt = Date.parse(value.issuedAt);
  const expiresAt = Date.parse(value.expiresAt);
  const now = Date.now();
  if (
    !Number.isFinite(issuedAt) ||
    !Number.isFinite(expiresAt) ||
    issuedAt > now ||
    expiresAt <= now ||
    expiresAt <= issuedAt ||
    expiresAt - issuedAt > 10 * 60_000
  )
    throw new Error("Native grant issue or expiry bounds are invalid.");
  const target = value.target;
  if (
    !exactKeys(target, [
      "database",
      "role",
      "owner",
      "currentRole",
      "sessionRole",
      "host",
      "address",
      "port",
      "databaseOid",
      "serverVersion",
      "postmasterStart",
    ]) ||
    target.database !== NATIVE_TARGET_NAME ||
    target.role !== NATIVE_TEST_ROLE ||
    target.owner !== NATIVE_TEST_ROLE ||
    target.currentRole !== NATIVE_TEST_ROLE ||
    target.sessionRole !== NATIVE_TEST_ROLE ||
    (target.host !== "127.0.0.1" && target.host !== "::1") ||
    (target.address !== "127.0.0.1" && target.address !== "::1") ||
    !Number.isSafeInteger(target.port) ||
    (target.port as number) < 1 ||
    (target.port as number) > 65535 ||
    !Number.isSafeInteger(target.databaseOid) ||
    (target.databaseOid as number) <= 0 ||
    typeof target.serverVersion !== "string" ||
    !/^\d+(?:\.\d+){1,3}(?:\s.*)?$/.test(target.serverVersion) ||
    typeof target.postmasterStart !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(
      target.postmasterStart,
    ) ||
    !Number.isFinite(Date.parse(target.postmasterStart))
  )
    throw new Error(
      "Native grant target identity is malformed or outside the fixed local target.",
    );
  const hashes = value.hashes;
  if (
    !exactKeys(hashes, [
      "fixtureSource",
      "pnpmLock",
      "migrations",
      "toolchain",
    ]) ||
    !Object.values(hashes).every(isSha256)
  )
    throw new Error("Native grant hashes are incomplete or malformed.");
  // This source batch issues no target DDL. A nonempty DDL permission is
  // rejected until exact source-pinned statements and cases are reviewed.
  if (value.controlDdlPermissions.length !== 0)
    throw new Error(
      "Native grant contains an unsupported control-DDL permission.",
    );
  let url: URL;
  try {
    url = new URL(value.databaseUrl);
  } catch {
    throw new Error("Native grant database URL is malformed.");
  }
  const dbName = decodeURIComponent(url.pathname.slice(1));
  const user = decodeURIComponent(url.username);
  const host = url.hostname === "[::1]" ? "::1" : url.hostname;
  if (
    (url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
    user !== NATIVE_TEST_ROLE ||
    dbName !== NATIVE_TARGET_NAME ||
    host !== target.host ||
    Number(url.port) !== target.port ||
    !url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      "Native grant URL does not match the exact fixed target before connection.",
    );
  return value as NativeGrant;
}

function sha256Hex(value: Uint8Array | string): string {
  return createHash("sha256").update(value).digest("hex");
}

type NativeBackendIdentity = Readonly<{
  pid: number;
  start: string;
  applicationName: string;
}>;

type NativeTask = {
  label: string;
  state: "pending" | "fulfilled" | "rejected";
  backend: NativeBackendIdentity | null;
  original: Promise<unknown>;
  settled: Promise<void>;
};

class NativeTaskRegistry {
  readonly tasks: NativeTask[] = [];
  backend: NativeBackendIdentity | null = null;

  track<T>(
    label: string,
    original: PromiseLike<T> | Promise<T>,
    backend = this.backend,
  ): Promise<T> {
    const taskPromise = Promise.resolve(original);
    const task: NativeTask = {
      label,
      state: "pending",
      backend,
      original: taskPromise,
      settled: Promise.resolve(),
    };
    task.settled = taskPromise.then(
      () => {
        task.state = "fulfilled";
      },
      () => {
        task.state = "rejected";
      },
    );
    this.tasks.push(task);
    return taskPromise;
  }

  pending(): NativeTask[] {
    return this.tasks.filter((task) => task.state === "pending");
  }

  async settleUntil(deadline: number): Promise<boolean> {
    while (true) {
      const pending = this.pending();
      if (!pending.length) return true;
      const remaining = deadline - performance.now();
      if (remaining <= 0) return false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        ...pending.map((task) => task.settled),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, remaining);
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
  }
}

class NativeWorkAdmission {
  readonly wallDeadline: number;
  readonly monotonicDeadline: number;
  private cleanupDeadline: number | null = null;

  constructor(grant: NativeGrant) {
    const nowWall = Date.now();
    const nowMono = performance.now();
    const workWall = Math.min(
      nowWall + grant.workSeconds * 1000,
      Date.parse(grant.expiresAt) - grant.cleanupSeconds * 1000,
    );
    this.wallDeadline = workWall;
    this.monotonicDeadline = nowMono + Math.max(0, workWall - nowWall);
  }

  assertWork(label: string): void {
    if (
      Date.now() >= this.wallDeadline ||
      performance.now() >= this.monotonicDeadline
    )
      throw new Error(`Native A1 work window expired before ${label}; HOLD.`);
  }

  beginCleanup(): number {
    if (this.cleanupDeadline === null)
      this.cleanupDeadline = performance.now() + 20_000;
    return this.cleanupDeadline;
  }

  assertCleanup(label: string): void {
    const deadline = this.beginCleanup();
    if (performance.now() >= deadline)
      throw new Error(`Native A1 cleanup window expired before ${label}; HOLD.`);
  }
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

function callNativeApi<T>(
  admission: NativeWorkAdmission,
  registry: NativeTaskRegistry,
  label: string,
  dispatch: () => PromiseLike<T> | T,
): Promise<T> {
  admission.assertWork(`${label} dispatch`);
  let original: PromiseLike<T> | T;
  try {
    original = dispatch();
  } catch (error) {
    return Promise.reject(error);
  }
  const tracked = registry.track(label, Promise.resolve(original));
  return tracked.then((value) => {
    admission.assertWork(`${label} continuation`);
    return value;
  });
}

function wrapNativeQuery<T extends object>(
  target: T,
  admission: NativeWorkAdmission,
  registry: NativeTaskRegistry,
  label: string,
): T {
  return new Proxy(target, {
    get(query, property, receiver) {
      const member = Reflect.get(query, property, receiver);
      if (property === "then" && typeof member === "function")
        return (
          resolve: (value: unknown) => unknown,
          reject: (error: unknown) => unknown,
        ) => {
          try {
            admission.assertWork(`${label} SQL dispatch`);
          } catch (error) {
            reject(error);
            return;
          }
          const original = new Promise<unknown>((settle, fail) => {
            try {
              const returned = Reflect.apply(member, query, [settle, fail]);
              if (isPromiseLike(returned))
                void Promise.resolve(returned).catch(fail);
            } catch (error) {
              fail(error);
            }
          });
          const tracked = registry.track(`${label} original SQL`, original);
          void tracked.then(
            (value) => {
              try {
                admission.assertWork(`${label} SQL continuation`);
                resolve(value);
              } catch (error) {
                reject(error);
              }
            },
            reject,
          );
        };
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        admission.assertWork(`${label}.${String(property)} dispatch`);
        const result = Reflect.apply(member, query, args);
        if (isPromiseLike(result)) {
          const tracked = registry.track(
            `${label}.${String(property)} original`,
            Promise.resolve(result),
          );
          return tracked.then((value) => {
            admission.assertWork(
              `${label}.${String(property)} continuation`,
            );
            return value;
          });
        }
        return result && typeof result === "object"
          ? wrapNativeQuery(result, admission, registry, label)
          : result;
      };
    },
  });
}

function wrapNativePostgresClient<T extends object>(
  target: T,
  admission: NativeWorkAdmission,
  registry: NativeTaskRegistry,
  label: string,
): T {
  return new Proxy(target, {
    get(client, property, receiver) {
      const member = Reflect.get(client, property, receiver);
      if (property === "unsafe" && typeof member === "function")
        return (...args: unknown[]) => {
          admission.assertWork(`${label} SQL construction`);
          const query = Reflect.apply(member, client, args);
          return wrapNativeQuery(query, admission, registry, label);
        };
      if (property === "begin" && typeof member === "function")
        return (...args: unknown[]) => {
          admission.assertWork(`${label} transaction begin`);
          const callbackIndex = typeof args[0] === "function" ? 0 : 1;
          const callback = args[callbackIndex];
          if (typeof callback !== "function")
            throw new Error("Native transaction callback is missing.");
          const wrappedArgs = [...args];
          wrappedArgs[callbackIndex] = async (scoped: object) => {
            admission.assertWork(`${label} transaction callback`);
            const result = await Reflect.apply(callback, undefined, [
              wrapNativePostgresClient(
                scoped,
                admission,
                registry,
                `${label} transaction`,
              ),
            ]);
            admission.assertWork(`${label} COMMIT dispatch boundary`);
            return result;
          };
          const original = Promise.resolve(
            Reflect.apply(member, client, wrappedArgs),
          );
          const tracked = registry.track(
            `${label} original transaction/COMMIT`,
            original,
          );
          return tracked.then((value) => {
            admission.assertWork(`${label} transaction continuation`);
            return value;
          });
        };
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        admission.assertWork(`${label}.${String(property)} dispatch`);
        const result = Reflect.apply(member, client, args);
        if (isPromiseLike(result))
          return registry.track(
            `${label}.${String(property)} original`,
            Promise.resolve(result),
          );
        return result && typeof result === "object"
          ? wrapNativeQuery(result, admission, registry, label)
          : result;
      };
    },
  });
}

function wrapNativeDrizzle<T extends object>(
  target: T,
  admission: NativeWorkAdmission,
  registry: NativeTaskRegistry,
  label: string,
): T {
  return new Proxy(target, {
    get(database, property, receiver) {
      const member = Reflect.get(database, property, receiver);
      if (property === "transaction" && typeof member === "function")
        return (
          callback: (tx: AppTx) => Promise<unknown>,
          ...args: unknown[]
        ) => {
          admission.assertWork(`${label} transaction dispatch`);
          const original = Promise.resolve(
            Reflect.apply(member, database, [
              async (tx: AppTx) => {
                const result = await callback(
                  wrapNativeDrizzle(
                    tx,
                    admission,
                    registry,
                    `${label} transaction`,
                  ),
                );
                admission.assertWork(`${label} transaction callback/COMMIT`);
                return result;
              },
              ...args,
            ]),
          );
          const tracked = registry.track(
            `${label} original transaction`,
            original,
          );
          return tracked.then((result) => {
            admission.assertWork(`${label} transaction continuation`);
            return result;
          });
        };
      if (typeof member !== "function") return member;
      return (...args: unknown[]) => {
        admission.assertWork(`${label}.${String(property)} dispatch`);
        const result = Reflect.apply(member, database, args);
        if (isPromiseLike(result)) {
          const tracked = registry.track(
            `${label}.${String(property)} original`,
            Promise.resolve(result),
          );
          return tracked.then((value) => {
            admission.assertWork(
              `${label}.${String(property)} continuation`,
            );
            return value;
          });
        }
        return result && typeof result === "object"
          ? wrapNativeQuery(result, admission, registry, label)
          : result;
      };
    },
  });
}

async function cancelOwnedNativeBackend(
  client: ReturnType<typeof postgres>,
  grant: NativeGrant,
  backend: NativeBackendIdentity,
  expectedApplicationName: string,
): Promise<boolean> {
  const targetRows = await client.unsafe<
    {
      database: string;
      databaseOid: number;
      owner: string;
      currentRole: string;
      sessionRole: string;
      address: string;
      port: number;
      serverVersion: string;
      postmasterStart: string;
      applicationName: string;
      pid: number;
      backendStart: string;
    }[]
  >(`
    select current_database() as database,
      (select oid::int from pg_database where datname = current_database()) as "databaseOid",
      (select pg_get_userbyid(datdba) from pg_database where datname = current_database()) as owner,
      current_user as "currentRole", session_user as "sessionRole",
      inet_server_addr()::text as address, inet_server_port() as port,
      current_setting('server_version') as "serverVersion",
      to_char(pg_postmaster_start_time() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "postmasterStart",
      current_setting('application_name') as "applicationName",
      pg_backend_pid() as pid,
      to_char((select backend_start from pg_stat_activity where pid = pg_backend_pid()) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "backendStart"
  `);
  const cancelIdentity = targetRows[0];
  if (
    !cancelIdentity ||
    cancelIdentity.database !== NATIVE_TARGET_NAME ||
    cancelIdentity.databaseOid !== grant.target.databaseOid ||
    cancelIdentity.owner !== grant.target.owner ||
    cancelIdentity.currentRole !== grant.target.currentRole ||
    cancelIdentity.sessionRole !== grant.target.sessionRole ||
    cancelIdentity.address !== grant.target.address ||
    cancelIdentity.port !== grant.target.port ||
    cancelIdentity.serverVersion !== grant.target.serverVersion ||
    cancelIdentity.postmasterStart !== grant.target.postmasterStart ||
    cancelIdentity.applicationName !== expectedApplicationName ||
    !Number.isSafeInteger(cancelIdentity.pid) ||
    cancelIdentity.pid <= 0 ||
    !Number.isFinite(Date.parse(cancelIdentity.backendStart))
  )
    throw new Error("Cleanup client failed exact target/backend reattestation; HOLD.");
  const cancelled = await client.unsafe<{ cancelled: boolean }[]>(
    `select pg_cancel_backend(pid) as cancelled
       from pg_stat_activity
      where pid = $1
        and datid = $2
        and application_name = $3
        and backend_type = 'client backend'
        and to_char(backend_start at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') = $4`,
    [backend.pid, grant.target.databaseOid, backend.applicationName, backend.start],
  );
  return cancelled[0]?.cancelled === true;
}

let nativeHoldWithoutRestoration = false;

async function nativeSourceHashes() {
  const fixtureSource = await readFile(
    join(
      process.cwd(),
      "src/modules/advertising/infrastructure/meta-connections.postgres.integration.test.ts",
    ),
  );
  const pnpmLock = await readFile(join(process.cwd(), "../../pnpm-lock.yaml"));
  const migrationBytes = await Promise.all(
    NATIVE_MIGRATIONS.map((file) =>
      readFile(join(process.cwd(), "drizzle", file)),
    ),
  );
  const migrations = migrationBytes
    .map((bytes, index) => `${NATIVE_MIGRATIONS[index]}\0${sha256Hex(bytes)}`)
    .join("\0");
  const [postgresPackage, drizzlePackage, workspacePackage] = await Promise.all(
    [
      readFile(
        join(process.cwd(), "node_modules/postgres/package.json"),
        "utf8",
      ).then(JSON.parse) as Promise<{ version: string }>,
      readFile(
        join(process.cwd(), "node_modules/drizzle-orm/package.json"),
        "utf8",
      ).then(JSON.parse) as Promise<{ version: string }>,
      readFile(join(process.cwd(), "../../package.json"), "utf8").then(
        JSON.parse,
      ) as Promise<{ packageManager?: string }>,
    ],
  );
  if (postgresPackage.version !== "3.4.9")
    throw new Error("Native COMMIT analysis is pinned to postgres-js 3.4.9.");
  const toolchain = [
    process.version,
    workspacePackage.packageManager ?? "package-manager-unpinned",
    postgresPackage.version,
    drizzlePackage.version,
  ].join("\0");
  return {
    fixtureSource: sha256Hex(fixtureSource),
    pnpmLock: sha256Hex(pnpmLock),
    migrations: sha256Hex(migrations),
    toolchain: sha256Hex(toolchain),
  };
}

async function fixture() {
  embedded = new PGlite();
  for (const migration of [
    "0000_create_users.sql",
    "0001_sudden_salo.sql",
    "0002_identity_foundation.sql",
    "0003_brand.sql",
    "0007_publishing.sql",
    "0008_advertising.sql",
  ]) {
    await embedded.exec(
      await readFile(join(process.cwd(), "drizzle", migration), "utf8"),
    );
  }
  const db = drizzle(embedded, { schema: databaseSchema }) as unknown as AppDb;
  dbHarness.database = db;
  const clerkUserId = `clerk_${randomUUID()}`;
  const [user] = await db
    .insert(coreSchema.users)
    .values({ clerkUserId, displayName: "Meta owner" })
    .returning({ id: coreSchema.users.id });
  const actor = {
    userId: userId(user.id),
    clerkUserId,
    sessionId: `session_${randomUUID()}`,
  } as Actor;
  const workspace = await createWorkspaceWithDb(db, actor, {
    name: "Meta portable store regression",
    operationId: randomUUID(),
  });
  const credentials = createMetaOAuthCredentialTransactionPort({
    keyring: null,
  });
  const store = createMetaOAuthStore({
    actor,
    workspaceId: workspace.id,
    credentials,
    cursorSecret,
  });
  return { db, actor, workspaceId: workspace.id, credentials, store };
}

async function seedLifecycleRows(db: AppDb, actor: Actor, workspaceId: string) {
  const connectionId = randomUUID();
  const credentialRef = randomUUID();
  const stateId = randomUUID();
  const selectionId = randomUUID();
  const now = new Date();
  await db.insert(publishingSchema.publishingCredentialVault).values({
    id: credentialRef,
    workspaceId,
    provider: "meta",
    purpose: "advertising",
    subjectRef: `meta-user-${actor.userId}`,
    keyId: "test-key",
    payloadVersion: 1,
    sealedPayload: Buffer.alloc(29, 7),
  });
  await db.insert(advertisingConnections).values({
    id: connectionId,
    workspaceId,
    provider: "meta",
    providerSubject: "synthetic-provider-subject",
    secretRef: credentialRef,
    state: "connected",
    revision: 3,
    verifiedAt: now,
  });
  await db.insert(advertisingOauthStates).values({
    id: stateId,
    workspaceId,
    actorId: actor.userId,
    initiatingSessionHash: "a".repeat(64),
    stateHash: "b".repeat(64),
    flowMode: "confidential_code",
    provider: "meta",
    redirectKey: "meta-callback-v1",
    redirectUri: "https://app.example.test/api/advertising/oauth/meta/callback",
    expiresAt: new Date(now.getTime() + 600_000),
  });
  await db.insert(advertisingAccountSelections).values({
    id: selectionId,
    workspaceId,
    connectionId,
    actorId: actor.userId,
    initiatingSessionHash: "c".repeat(64),
    selectionHash: "d".repeat(64),
    provider: "meta",
    externalAccountId: "act_12345",
    name: "Synthetic account",
    currency: "USD",
    minorUnitExponent: 2,
    providerTimezone: "UTC",
    accountStatus: 1,
    expiresAt: new Date(now.getTime() + 600_000),
  });
  return { connectionId, credentialRef, stateId, selectionId };
}

afterEach(async () => {
  if (nativeHoldWithoutRestoration) return;
  dbHarness.database = null;
  if (embedded) await embedded.close();
  embedded = null;
  vi.restoreAllMocks();
});

describe("Advertising Meta lifecycle on portable Drizzle/PostgreSQL semantics", () => {
  it("revokes the local vault row and cancels selectors/flow atomically, including disconnected replay", async () => {
    const context = await fixture();
    const seeded = await seedLifecycleRows(
      context.db,
      context.actor,
      context.workspaceId,
    );
    await expect(
      context.store.disconnect({
        actor: context.actor,
        workspaceId: context.workspaceId,
        connectionId: seeded.connectionId,
        expectedRevision: 3,
      }),
    ).resolves.toMatchObject({ state: "disconnected", revision: 4 });

    const [connection] = await context.db
      .select()
      .from(advertisingConnections)
      .where(eq(advertisingConnections.id, seeded.connectionId));
    const [credential] = await context.db
      .select()
      .from(publishingSchema.publishingCredentialVault)
      .where(
        eq(publishingSchema.publishingCredentialVault.id, seeded.credentialRef),
      );
    const [selection] = await context.db
      .select()
      .from(advertisingAccountSelections)
      .where(eq(advertisingAccountSelections.id, seeded.selectionId));
    const [flow] = await context.db
      .select()
      .from(advertisingOauthStates)
      .where(eq(advertisingOauthStates.id, seeded.stateId));
    expect(connection).toMatchObject({
      state: "disconnected",
      revision: 4,
      secretRef: null,
    });
    expect(credential.revokedAt).toBeInstanceOf(Date);
    expect(selection.consumedAt).toBeInstanceOf(Date);
    expect(flow.consumedStatus).toBe("cancelled");

    const replayStateId = randomUUID();
    const replaySelectionId = randomUUID();
    await context.db.insert(advertisingOauthStates).values({
      id: replayStateId,
      workspaceId: context.workspaceId,
      actorId: context.actor.userId,
      initiatingSessionHash: "e".repeat(64),
      stateHash: "f".repeat(64),
      flowMode: "confidential_code",
      provider: "meta",
      redirectKey: "meta-callback-v1",
      redirectUri:
        "https://app.example.test/api/advertising/oauth/meta/callback",
      expiresAt: new Date(Date.now() + 600_000),
    });
    await context.db.insert(advertisingAccountSelections).values({
      id: replaySelectionId,
      workspaceId: context.workspaceId,
      connectionId: seeded.connectionId,
      actorId: context.actor.userId,
      initiatingSessionHash: "1".repeat(64),
      selectionHash: "2".repeat(64),
      provider: "meta",
      externalAccountId: "act_98765",
      name: "Replay account",
      currency: "USD",
      minorUnitExponent: 2,
      providerTimezone: "UTC",
      accountStatus: 1,
      expiresAt: new Date(Date.now() + 600_000),
    });
    await context.store.disconnect({
      actor: context.actor,
      workspaceId: context.workspaceId,
      connectionId: seeded.connectionId,
      expectedRevision: 3,
    });
    const [replayState] = await context.db
      .select()
      .from(advertisingOauthStates)
      .where(eq(advertisingOauthStates.id, replayStateId));
    const [replaySelection] = await context.db
      .select()
      .from(advertisingAccountSelections)
      .where(eq(advertisingAccountSelections.id, replaySelectionId));
    const [afterReplay] = await context.db
      .select({ revision: advertisingConnections.revision })
      .from(advertisingConnections)
      .where(eq(advertisingConnections.id, seeded.connectionId));
    expect(replayState.consumedStatus).toBe("cancelled");
    expect(replaySelection.consumedAt).toBeInstanceOf(Date);
    expect(afterReplay.revision).toBe(4);
  });

  it("rolls back vault revocation, flow cancellation, selectors and connection update when a later port step fails", async () => {
    const context = await fixture();
    const seeded = await seedLifecycleRows(
      context.db,
      context.actor,
      context.workspaceId,
    );
    const failingCredentials = {
      ...context.credentials,
      async revoke(
        tx: Parameters<typeof context.credentials.revoke>[0],
        actor: Actor,
        workspaceId: string,
        credentialRef: string,
      ) {
        await context.credentials.revoke(tx, actor, workspaceId, credentialRef);
        throw new Error("injected failure after real vault revoke");
      },
    };
    const failingStore = createMetaOAuthStore({
      actor: context.actor,
      workspaceId: context.workspaceId,
      credentials: failingCredentials,
      cursorSecret,
    });
    await expect(
      failingStore.disconnect({
        actor: context.actor,
        workspaceId: context.workspaceId,
        connectionId: seeded.connectionId,
        expectedRevision: 3,
      }),
    ).rejects.toThrow("injected failure");
    const [connection] = await context.db
      .select()
      .from(advertisingConnections)
      .where(eq(advertisingConnections.id, seeded.connectionId));
    const [credential] = await context.db
      .select()
      .from(publishingSchema.publishingCredentialVault)
      .where(
        eq(publishingSchema.publishingCredentialVault.id, seeded.credentialRef),
      );
    const [selection] = await context.db
      .select()
      .from(advertisingAccountSelections)
      .where(eq(advertisingAccountSelections.id, seeded.selectionId));
    const [flow] = await context.db
      .select()
      .from(advertisingOauthStates)
      .where(eq(advertisingOauthStates.id, seeded.stateId));
    expect(connection).toMatchObject({
      state: "connected",
      revision: 3,
      secretRef: seeded.credentialRef,
    });
    expect(credential.revokedAt).toBeNull();
    expect(selection.consumedAt).toBeNull();
    expect(flow.consumedStatus).toBeNull();
  });

  it("pauses after the real Identity audit insert and rejects to prove all staged lifecycle writes roll back", async () => {
    const context = await fixture();
    const seeded = await seedLifecycleRows(
      context.db,
      context.actor,
      context.workspaceId,
    );
    let announceAudit!: () => void;
    let releaseAudit!: () => void;
    const auditReached = new Promise<void>((resolve) => {
      announceAudit = resolve;
    });
    const auditGate = new Promise<void>((resolve) => {
      releaseAudit = resolve;
    });
    const initialAudit = await context.db
      .select({ id: coreSchema.identityAuditEvents.id })
      .from(coreSchema.identityAuditEvents)
      .where(
        eq(coreSchema.identityAuditEvents.workspaceId, context.workspaceId),
      );
    let insertedAuditAtBarrier = false;
    let insertedAuditResult: unknown;
    let observedAuditValues: Record<string, unknown> | null = null;

    const wrapAuditBuilder = (builder: object): object =>
      new Proxy(builder, {
        get(target, property) {
          const value = Reflect.get(target, property, target);
          if (property === "then" && typeof value === "function")
            return (
              resolve: (value: unknown) => unknown,
              reject: (error: unknown) => unknown,
            ) =>
              Reflect.apply(value, target, [
                (result: unknown) => {
                  if (
                    observedAuditValues?.action !==
                    "advertising.connection.updated"
                  ) {
                    resolve(result);
                    return;
                  }
                  void (async () => {
                    insertedAuditResult = result;
                    insertedAuditAtBarrier = true;
                    announceAudit();
                    await auditGate;
                    throw new Error(
                      "injected failure after actual Identity audit insert",
                    );
                  })().then(() => resolve(result), reject);
                },
                reject,
              ]);
          if (property === "values" && typeof value === "function")
            return (...args: unknown[]) => {
              if (
                isRecord(args[0]) &&
                args[0].action === "advertising.connection.updated"
              )
                observedAuditValues = args[0];
              const result = Reflect.apply(value, target, args);
              return result && typeof result === "object"
                ? wrapAuditBuilder(result)
                : result;
            };
          if (typeof value !== "function") return value;
          return (...args: unknown[]) => {
            const result = Reflect.apply(value, target, args);
            return result && typeof result === "object"
              ? wrapAuditBuilder(result)
              : result;
          };
        },
      });
    const barrierDb = new Proxy(context.db as AppDb, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (property !== "transaction" || typeof value !== "function")
          return value;
        return (
          callback: (tx: AppTx) => Promise<unknown>,
          ...args: unknown[]
        ) =>
          Reflect.apply(value, target, [
            (tx: AppTx) =>
              callback(
                new Proxy(tx, {
                  get(txTarget, txProperty, txReceiver) {
                    const txValue = Reflect.get(
                      txTarget,
                      txProperty,
                      txReceiver,
                    );
                    if (
                      txProperty !== "insert" ||
                      typeof txValue !== "function"
                    )
                      return txValue;
                    return (table: unknown, ...insertArgs: unknown[]) => {
                      if (
                        !isRecord(table) ||
                        getTableName(table as never) !== "identity_audit_events"
                      )
                        return Reflect.apply(txValue, txTarget, [
                          table,
                          ...insertArgs,
                        ]);
                      const builder = Reflect.apply(txValue, txTarget, [
                        table,
                        ...insertArgs,
                      ]);
                      return builder && typeof builder === "object"
                        ? wrapAuditBuilder(builder)
                        : builder;
                    };
                  },
                }),
              ),
            ...args,
          ]);
      },
    });
    dbHarness.database = barrierDb;
    const operation = context.store.disconnect({
      actor: context.actor,
      workspaceId: context.workspaceId,
      connectionId: seeded.connectionId,
      expectedRevision: 3,
    });
    const entered = await Promise.race([
      auditReached.then(() => "entered" as const),
      new Promise<"timeout">((resolve) =>
        setTimeout(() => resolve("timeout"), 5_000),
      ),
    ]);
    if (entered !== "entered") {
      releaseAudit();
      await operation.catch(() => undefined);
      throw new Error(
        "Timed out waiting for the actual Identity audit insert barrier.",
      );
    }
    const auditResultAtBarrier = insertedAuditResult;
    const auditValuesAtBarrier = observedAuditValues;
    releaseAudit();
    await expect(operation).rejects.toThrow(
      "injected failure after actual Identity audit insert",
    );
    expect(insertedAuditAtBarrier).toBe(true);
    expect(auditResultAtBarrier).toEqual([
      expect.objectContaining({ id: expect.any(String) }),
    ]);
    expect(auditValuesAtBarrier).toMatchObject({
      workspaceId: context.workspaceId,
      action: "advertising.connection.updated",
      targetType: "connection",
      targetId: seeded.connectionId,
    });

    const [connection] = await context.db
      .select()
      .from(advertisingConnections)
      .where(eq(advertisingConnections.id, seeded.connectionId));
    const [credential] = await context.db
      .select()
      .from(publishingSchema.publishingCredentialVault)
      .where(
        eq(publishingSchema.publishingCredentialVault.id, seeded.credentialRef),
      );
    const [selection] = await context.db
      .select()
      .from(advertisingAccountSelections)
      .where(eq(advertisingAccountSelections.id, seeded.selectionId));
    const [flow] = await context.db
      .select()
      .from(advertisingOauthStates)
      .where(eq(advertisingOauthStates.id, seeded.stateId));
    const finalAudit = await context.db
      .select({ id: coreSchema.identityAuditEvents.id })
      .from(coreSchema.identityAuditEvents)
      .where(
        eq(coreSchema.identityAuditEvents.workspaceId, context.workspaceId),
      );
    expect(connection).toMatchObject({
      state: "connected",
      revision: 3,
      secretRef: seeded.credentialRef,
    });
    expect(credential.revokedAt).toBeNull();
    expect(selection.consumedAt).toBeNull();
    expect(flow.consumedStatus).toBeNull();
    expect(finalAudit).toEqual(initialAudit);
  });

  it("rejects asynchronously when refreshing statement_timeout fails instead of leaving the query pending", async () => {
    const context = await fixture();
    let workspaceLockCompleted = false;
    let timeoutRefreshRejected = false;
    const database = new Proxy(context.db as AppDb, {
      get(target, property, receiver) {
        const value = Reflect.get(target, property, receiver);
        if (property !== "transaction" || typeof value !== "function")
          return value;
        return (
          callback: (tx: AppTx) => Promise<unknown>,
          ...args: unknown[]
        ) =>
          Reflect.apply(value, target, [
            (tx: AppTx) =>
              callback(
                new Proxy(tx, {
                  get(txTarget, txProperty, txReceiver) {
                    const txValue = Reflect.get(
                      txTarget,
                      txProperty,
                      txReceiver,
                    );
                    if (txProperty === "execute")
                      return (...executeArgs: unknown[]) => {
                        const queryText = new PgDialect()
                          .sqlToQuery(executeArgs[0] as SQL)
                          .sql.toLowerCase();
                        const isWorkspaceLock =
                          queryText.includes(
                            "select id from identity_workspaces",
                          ) && queryText.includes("for update");
                        if (
                          workspaceLockCompleted &&
                          queryText.includes("set_config") &&
                          !timeoutRefreshRejected
                        ) {
                          timeoutRefreshRejected = true;
                          return Promise.reject(
                            new Error("injected set_config failure"),
                          );
                        }
                        const result = Reflect.apply(
                          txValue,
                          txTarget,
                          executeArgs,
                        );
                        if (isWorkspaceLock)
                          return Promise.resolve(result).then((value) => {
                            workspaceLockCompleted = true;
                            return value;
                          });
                        return result;
                      };
                    return typeof txValue === "function"
                      ? txValue.bind(txTarget)
                      : txValue;
                  },
                }),
              ),
            ...args,
          ]);
      },
    });
    dbHarness.database = database;
    await expect(
      context.store.list({
        actor: context.actor,
        workspaceId: context.workspaceId,
        kind: "connections",
        limit: 10,
        cursor: null,
        connectionId: null,
      }),
    ).rejects.toThrow("injected set_config failure");
    expect(workspaceLockCompleted).toBe(true);
    expect(timeoutRefreshRejected).toBe(true);
    await expect(
      context.db
        .select({ id: coreSchema.identityWorkspaces.id })
        .from(coreSchema.identityWorkspaces)
        .where(eq(coreSchema.identityWorkspaces.id, context.workspaceId)),
    ).resolves.toHaveLength(1);
  });

  it("uses valid UUID connection filters and advances a real flat cursor across SQL pages", async () => {
    const context = await fixture();
    const connectionIds = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of connectionIds) {
      await context.db.insert(advertisingConnections).values({
        id,
        workspaceId: context.workspaceId,
        provider: "meta",
        providerSubject: `subject-${id}`,
        state: "disconnected",
        revision: 1,
      });
    }
    const first = await context.store.list({
      actor: context.actor,
      workspaceId: context.workspaceId,
      kind: "connections",
      limit: 2,
      cursor: null,
      connectionId: null,
    });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
    const second = await context.store.list({
      actor: context.actor,
      workspaceId: context.workspaceId,
      kind: "connections",
      limit: 2,
      cursor: first.nextCursor,
      connectionId: null,
    });
    expect(second.items).toHaveLength(1);
    expect(
      new Set([...first.items, ...second.items].map((item) => item.id)).size,
    ).toBe(3);

    const filterConnectionId = connectionIds[0];
    if (!filterConnectionId)
      throw new Error("Fixture connection ID is missing.");
    const accountId = randomUUID();
    await context.db.insert(advertisingAccounts).values({
      id: accountId,
      workspaceId: context.workspaceId,
      connectionId: filterConnectionId,
      provider: "meta",
      externalAccountId: "act_23456",
      name: "Filtered account",
      currency: "USD",
      minorUnitExponent: 2,
      providerTimezone: "UTC",
      state: "error",
      revision: 1,
      verifiedAt: new Date(),
    });
    await expect(
      context.store.list({
        actor: context.actor,
        workspaceId: context.workspaceId,
        kind: "accounts",
        limit: 10,
        cursor: null,
        connectionId: filterConnectionId,
      }),
    ).resolves.toMatchObject({
      items: [{ id: accountId, connectionId: filterConnectionId }],
    });
  });

  it("attaches a valid session-bound selection and permits only its exact usable-credential replay", async () => {
    const context = await fixture();
    const keyring = {
      async getKey(keyId: string) {
        return keyId === "test-key" ? new Uint8Array(32).fill(9) : null;
      },
    };
    const credentialRef = randomUUID();
    const connectionId = randomUUID();
    const stateHash = "4".repeat(64);
    const selectionId = randomUUID();
    const expiresAt = new Date(Date.now() + 600_000);
    const sealed = await createCredentialVault(keyring).seal(
      {
        workspaceId: context.workspaceId,
        provider: "meta",
        purpose: "advertising",
        subjectRef: `meta-user-${context.actor.userId}`,
        keyId: "test-key",
      },
      {
        accessToken: "synthetic-token-for-store-test",
        refreshToken: null,
        scopes: ["ads_read", "ads_management"],
        expiresAt: null,
      },
    );
    await context.db.insert(publishingSchema.publishingCredentialVault).values({
      id: credentialRef,
      workspaceId: context.workspaceId,
      provider: "meta",
      purpose: "advertising",
      subjectRef: `meta-user-${context.actor.userId}`,
      keyId: sealed.keyId,
      payloadVersion: sealed.payloadVersion,
      sealedPayload: Buffer.concat([
        Buffer.from(sealed.nonce),
        Buffer.from(sealed.authTag),
        Buffer.from(sealed.ciphertext),
      ]),
    });
    await context.db.insert(advertisingConnections).values({
      id: connectionId,
      workspaceId: context.workspaceId,
      provider: "meta",
      providerSubject: "synthetic-selection-owner",
      secretRef: credentialRef,
      state: "connected",
      revision: 1,
      verifiedAt: new Date(),
    });
    await context.db.insert(advertisingOauthStates).values({
      workspaceId: context.workspaceId,
      actorId: context.actor.userId,
      initiatingSessionHash: "5".repeat(64),
      stateHash,
      flowMode: "confidential_code",
      provider: "meta",
      redirectKey: "meta-callback-v1",
      redirectUri:
        "https://app.example.test/api/advertising/oauth/meta/callback",
      expiresAt,
      consumedAt: new Date(),
      consumedStatus: "completed",
    });
    const [workspace] = await context.db
      .select({ version: coreSchema.identityWorkspaces.version })
      .from(coreSchema.identityWorkspaces)
      .where(eq(coreSchema.identityWorkspaces.id, context.workspaceId));
    const [membership] = await context.db
      .select({ id: coreSchema.identityMemberships.id })
      .from(coreSchema.identityMemberships)
      .where(
        eq(coreSchema.identityMemberships.workspaceId, context.workspaceId),
      );
    const sessionHash = sessionBindingHash(
      cursorSecret,
      context.actor.sessionId,
    );
    const authority = createHmac("sha256", cursorSecret)
      .update(
        `advertising-meta-authority-v1|${context.workspaceId}|${context.actor.userId}|${sessionHash}|${workspace.version}|${membership.id}`,
      )
      .digest("hex");
    const selectionBinding = createHmac("sha256", cursorSecret)
      .update(
        `advertising-meta-selection-binding-v1|${authority}|${stateHash}|${connectionId}|1|${expiresAt.toISOString()}|${context.actor.userId}`,
      )
      .digest("hex");
    const selectionToken = createHmac("sha256", cursorSecret)
      .update(
        `advertising-meta-selection-token-v1|${selectionId}|${context.workspaceId}|${context.actor.userId}|${stateHash}|1|${expiresAt.toISOString()}|${selectionBinding}`,
      )
      .digest("base64url");
    await context.db.insert(advertisingAccountSelections).values({
      id: selectionId,
      workspaceId: context.workspaceId,
      connectionId,
      actorId: context.actor.userId,
      initiatingSessionHash: selectionBinding,
      selectionHash: sha256(selectionToken),
      provider: "meta",
      externalAccountId: "act_56789",
      name: "Synthetic selected account",
      currency: "USD",
      minorUnitExponent: 2,
      providerTimezone: "UTC",
      accountStatus: 1,
      expiresAt,
    });
    const credentials = createMetaOAuthCredentialTransactionPort({ keyring });
    const store = createMetaOAuthStore({
      actor: context.actor,
      workspaceId: context.workspaceId,
      credentials,
      cursorSecret,
    });
    const request = {
      selectionHash: sha256(selectionToken),
      workspaceId: context.workspaceId,
      actorId: context.actor.userId,
      sessionBindingHash: sessionHash,
      deadlineAt: performance.now() + 60_000,
    };
    const first = await store.selectDiscoveredAccount(request);
    const replay = await store.selectDiscoveredAccount(request);
    expect(replay).toEqual(first);
    let statusCalls = 0;
    const expiresDuringFinalCheckCredentials = {
      ...credentials,
      async status(
        tx: Parameters<typeof credentials.status>[0],
        actor: Actor,
        workspaceId: string,
        ref: string,
      ) {
        const status = await credentials.status(tx, actor, workspaceId, ref);
        statusCalls += 1;
        if (statusCalls !== 2) return status;
        const expiresAt = new Date(Date.now() + 30).toISOString();
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { status: "available", expiresAt };
      },
    };
    const expiringReplayStore = createMetaOAuthStore({
      actor: context.actor,
      workspaceId: context.workspaceId,
      credentials: expiresDuringFinalCheckCredentials,
      cursorSecret,
    });
    await expect(
      expiringReplayStore.selectDiscoveredAccount(request),
    ).rejects.toThrow();
    const [account] = await context.db
      .select()
      .from(advertisingAccounts)
      .where(eq(advertisingAccounts.id, first.id));
    const [selection] = await context.db
      .select({ consumedAt: advertisingAccountSelections.consumedAt })
      .from(advertisingAccountSelections)
      .where(eq(advertisingAccountSelections.id, selectionId));
    expect(account).toMatchObject({
      connectionId,
      externalAccountId: "act_56789",
      state: "error",
      revision: 1,
    });
    expect(selection.consumedAt).toBeInstanceOf(Date);
  });

  it("rejects ambiguous act_ legacy aliases with a bounded SQL guard before any vault write", async () => {
    const context = await fixture();
    const seeded = await seedLifecycleRows(
      context.db,
      context.actor,
      context.workspaceId,
    );
    for (const externalAccountId of ["12345", "act_12345"]) {
      await context.db.insert(advertisingAccounts).values({
        workspaceId: context.workspaceId,
        connectionId: seeded.connectionId,
        provider: "meta",
        externalAccountId,
        name: "Legacy duplicate",
        currency: "USD",
        minorUnitExponent: 2,
        providerTimezone: "UTC",
        state: "error",
        revision: 1,
        verifiedAt: new Date(),
      });
    }
    const [workspace] = await context.db
      .select({ version: coreSchema.identityWorkspaces.version })
      .from(coreSchema.identityWorkspaces)
      .where(eq(coreSchema.identityWorkspaces.id, context.workspaceId));
    const [membership] = await context.db
      .select({ id: coreSchema.identityMemberships.id })
      .from(coreSchema.identityMemberships)
      .where(
        eq(coreSchema.identityMemberships.workspaceId, context.workspaceId),
      );
    const sessionHash = sessionBindingHash(
      cursorSecret,
      context.actor.sessionId,
    );
    const authority = createHmac("sha256", cursorSecret)
      .update(
        `advertising-meta-authority-v1|${context.workspaceId}|${context.actor.userId}|${sessionHash}|${workspace.version}|${membership.id}`,
      )
      .digest("hex");
    const stateHash = "3".repeat(64);
    const flowBinding = createHmac("sha256", cursorSecret)
      .update(
        `advertising-meta-flow-v1|${authority}|reconnect|${seeded.connectionId}|3`,
      )
      .digest("hex");
    await context.db.insert(advertisingOauthStates).values({
      workspaceId: context.workspaceId,
      actorId: context.actor.userId,
      initiatingSessionHash: flowBinding,
      stateHash,
      flowMode: "confidential_code",
      provider: "meta",
      redirectKey: "meta-callback-v1",
      redirectUri:
        "https://app.example.test/api/advertising/oauth/meta/callback",
      expiresAt: new Date(Date.now() + 600_000),
      consumedAt: new Date(),
      consumedStatus: "callback",
    });
    await expect(
      context.store.completeConnection({
        workspaceId: context.workspaceId,
        actorId: context.actor.userId,
        sessionBindingHash: sessionHash,
        stateHash,
        intent: {
          mode: "reconnect",
          connectionId: seeded.connectionId,
          expectedRevision: 3,
        },
        subject: "synthetic-provider-subject",
        accessToken: "synthetic-token",
        accounts: [],
        verifiedAt: new Date(),
        deadlineAt: performance.now() + 60_000,
      }),
    ).rejects.toThrow("ambiguous legacy ad account identities");
    const [connection] = await context.db
      .select({ secretRef: advertisingConnections.secretRef })
      .from(advertisingConnections)
      .where(eq(advertisingConnections.id, seeded.connectionId));
    const [credential] = await context.db
      .select({
        revokedAt: publishingSchema.publishingCredentialVault.revokedAt,
      })
      .from(publishingSchema.publishingCredentialVault)
      .where(
        eq(publishingSchema.publishingCredentialVault.id, seeded.credentialRef),
      );
    expect(connection.secretRef).toBe(seeded.credentialRef);
    expect(credential.revokedAt).toBeNull();
  });
});

describe("Advertising Meta native grant parser (offline only)", () => {
  function syntheticGrantForParserOnly() {
    const issuedAt = new Date();
    return {
      format: "slowlane-advertising-a1-native-grant-v1",
      grantId: "offline-parser-fixture-001",
      issuedAt: issuedAt.toISOString(),
      expiresAt: new Date(issuedAt.getTime() + 5 * 60_000).toISOString(),
      workSeconds: 360,
      cleanupSeconds: 20,
      target: {
        database: NATIVE_TARGET_NAME,
        role: NATIVE_TEST_ROLE,
        owner: NATIVE_TEST_ROLE,
        currentRole: NATIVE_TEST_ROLE,
        sessionRole: NATIVE_TEST_ROLE,
        host: "127.0.0.1",
        address: "127.0.0.1",
        port: 55432,
        databaseOid: 12345,
        serverVersion: "17.6",
        postmasterStart: `${issuedAt.toISOString().slice(0, -1)}000Z`,
      },
      databaseUrl: `postgres://slowlane_test:offline-only@127.0.0.1:55432/${NATIVE_TARGET_NAME}`,
      hashes: {
        fixtureSource: "a".repeat(64),
        pnpmLock: "b".repeat(64),
        migrations: "c".repeat(64),
        toolchain: "d".repeat(64),
      },
      controlDdlPermissions: [],
    };
  }

  it("rejects absent or malformed authority before any database constructor is reachable", () => {
    expect(() => parseNativeGrant(undefined)).toThrow("is required");
    expect(() => parseNativeGrant("{")).toThrow("valid JSON");
    const wrongTarget = syntheticGrantForParserOnly();
    wrongTarget.databaseUrl = `postgres://slowlane_test:offline-only@127.0.0.1:55432/${NATIVE_TARGET_NAME}_other`;
    expect(() => parseNativeGrant(JSON.stringify(wrongTarget))).toThrow(
      "exact fixed target",
    );
    const extraAuthority = {
      ...syntheticGrantForParserOnly(),
      allowBootstrap: true,
    };
    expect(() => parseNativeGrant(JSON.stringify(extraAuthority))).toThrow(
      "unsupported authority",
    );
  });
});

const nativeOptIn = process.env[NATIVE_OPT_IN];
if (nativeOptIn !== undefined && nativeOptIn !== "1")
  throw new Error(`${NATIVE_OPT_IN} must be exactly "1" when supplied.`);

describe.skipIf(nativeOptIn !== "1")(
  "Advertising Meta native fixture source controls (exact Root grant required)",
  () => {
    it("runs a bounded native Identity-to-vault lifecycle and audit-fault rollback on the exact target", async () => {
      const grant = parseNativeGrant(process.env[NATIVE_GRANT]);
      const observedHashes = await nativeSourceHashes();
      expect(grant.hashes).toEqual(observedHashes);
      if (Date.parse(grant.expiresAt) - Date.now() < 380_000)
        throw new Error(
          "Native grant lacks the full 360-second work and 20-second cleanup window.",
        );

      const admission = new NativeWorkAdmission(grant);
      const taskRegistry = new NativeTaskRegistry();
      const applicationName = `slowlane-advertising-a1-${grant.grantId}`;
      const postgresClient = postgres(grant.databaseUrl, {
        max: 1,
        prepare: false,
        connect_timeout: 5,
        idle_timeout: 0,
        connection: {
          application_name: applicationName,
          statement_timeout: 10_000,
          lock_timeout: 3_000,
        },
      });
      const admittedPostgresClient = wrapNativePostgresClient(
        postgresClient as unknown as object,
        admission,
        taskRegistry,
        "Advertising A1 application client",
      ) as unknown as typeof postgresClient;
      const cancellationClient = postgres(grant.databaseUrl, {
        max: 1,
        prepare: false,
        connect_timeout: 5,
        idle_timeout: 0,
        connection: {
          application_name: `${applicationName}-cleanup`,
          statement_timeout: 2_000,
          lock_timeout: 1_000,
        },
      });
      const globalBindings = globalThis as typeof globalThis & {
        __slowlanePostgres?: ReturnType<typeof postgres>;
        __slowlaneDb?: unknown;
      };
      const priorClient = Object.getOwnPropertyDescriptor(
        globalBindings,
        "__slowlanePostgres",
      );
      const priorDatabase = Object.getOwnPropertyDescriptor(
        globalBindings,
        "__slowlaneDb",
      );
      let actualDbModule: typeof import("@/lib/db") | null = null;
      let auditFault: {
        announce: () => void;
        wait: Promise<void>;
        auditValues: Record<string, unknown> | null;
        auditResult: unknown;
      } | null = null;
      let releaseAuditFault: (() => void) | null = null;
      const priorActiveKeyIdWasSet = Object.hasOwn(
        process.env,
        "PUBLISHING_KEYRING_ACTIVE_ID",
      );
      const priorActiveKeyId = process.env.PUBLISHING_KEYRING_ACTIVE_ID;
      let keyringEnvTouched = false;
      let failure: unknown;
      try {
        // Reload real schemas and modules only after removing the portable
        // getDb factory. Clerk auth remains the sole synthetic Identity edge.
        vi.doUnmock("@/lib/db");
        vi.resetModules();
        let clerkUserId = `clerk_a1_${randomUUID()}`;
        let clerkSessionId = `session_a1_${randomUUID()}`;
        const primaryClerkUserId = clerkUserId;
        const primaryClerkSessionId = clerkSessionId;
        vi.doMock("@clerk/nextjs/server", () => ({
          auth: async () => ({
            userId: clerkUserId,
            sessionId: clerkSessionId,
          }),
          currentUser: async () => null,
        }));
        const [
          nativeCoreSchema,
          nativePublishingSchema,
          nativeAdvertisingSchema,
        ] = await Promise.all([
          import("@/lib/db/schema"),
          import("@/modules/publishing/infrastructure/schema"),
          import("./schema"),
        ]);
        const nativeSchema = {
          ...nativeCoreSchema,
          ...nativePublishingSchema,
          ...nativeAdvertisingSchema,
        };
        const nativeAdvertising = nativeAdvertisingSchema;
        const realDatabase = drizzlePostgres(admittedPostgresClient, {
          schema: nativeSchema,
        });
        const admittedDatabase = wrapNativeDrizzle(
          realDatabase,
          admission,
          taskRegistry,
          "Advertising A1 AppDb",
        );
        const db = new Proxy(admittedDatabase, {
          get(target, property, receiver) {
            const value = Reflect.get(target, property, receiver);
            if (property !== "transaction" || typeof value !== "function")
              return value;
            return (
              callback: (tx: AppTx) => Promise<unknown>,
              ...args: unknown[]
            ) =>
              Reflect.apply(value, target, [
                (tx: AppTx) =>
                  callback(
                    auditFault
                      ? new Proxy(tx, {
                          get(txTarget, txProperty, txReceiver) {
                            const txValue = Reflect.get(
                              txTarget,
                              txProperty,
                              txReceiver,
                            );
                            if (
                              txProperty !== "insert" ||
                              typeof txValue !== "function"
                            )
                              return txValue;
                            return (
                              table: unknown,
                              ...insertArgs: unknown[]
                            ) => {
                              if (
                                !isRecord(table) ||
                                getTableName(table as never) !==
                                  "identity_audit_events"
                              )
                                return Reflect.apply(txValue, txTarget, [
                                  table,
                                  ...insertArgs,
                                ]);
                              const builder = Reflect.apply(txValue, txTarget, [
                                table,
                                ...insertArgs,
                              ]);
                              const wrapBuilder = (current: object): object =>
                                new Proxy(current, {
                                  get(builderTarget, builderProperty) {
                                    const builderValue = Reflect.get(
                                      builderTarget,
                                      builderProperty,
                                      builderTarget,
                                    );
                                    if (
                                      builderProperty === "values" &&
                                      typeof builderValue === "function"
                                    )
                                      return (...valuesArgs: unknown[]) => {
                                        if (
                                          auditFault &&
                                          isRecord(valuesArgs[0]) &&
                                          valuesArgs[0].action ===
                                            "advertising.connection.updated"
                                        )
                                          auditFault.auditValues =
                                            valuesArgs[0];
                                        const result = Reflect.apply(
                                          builderValue,
                                          builderTarget,
                                          valuesArgs,
                                        );
                                        return result &&
                                          typeof result === "object"
                                          ? wrapBuilder(result)
                                          : result;
                                      };
                                    if (
                                      builderProperty === "then" &&
                                      typeof builderValue === "function"
                                    )
                                      return (
                                        resolve: (value: unknown) => unknown,
                                        reject: (error: unknown) => unknown,
                                      ) =>
                                        Reflect.apply(
                                          builderValue,
                                          builderTarget,
                                          [
                                            (result: unknown) => {
                                              if (auditFault?.auditValues)
                                                auditFault.auditResult = result;
                                              else {
                                                resolve(result);
                                                return;
                                              }
                                              void (async () => {
                                                if (!auditFault)
                                                  throw new Error(
                                                    "Audit fault gate was cleared before acknowledgement.",
                                                  );
                                                auditFault.announce();
                                                await auditFault.wait;
                                                throw new Error(
                                                  "A1 exact post-audit fault",
                                                );
                                              })().then(
                                                () => resolve(result),
                                                reject,
                                              );
                                            },
                                            reject,
                                          ],
                                        );
                                    if (typeof builderValue !== "function")
                                      return builderValue;
                                    return (...methodArgs: unknown[]) => {
                                      const result = Reflect.apply(
                                        builderValue,
                                        builderTarget,
                                        methodArgs,
                                      );
                                      return result &&
                                        typeof result === "object"
                                        ? wrapBuilder(result)
                                        : result;
                                    };
                                  },
                                });
                              return builder && typeof builder === "object"
                                ? wrapBuilder(builder)
                                : builder;
                            };
                          },
                        })
                      : tx,
                  ),
                ...args,
              ]);
          },
        }) as unknown as AppDb;
        Object.defineProperty(globalBindings, "__slowlanePostgres", {
          configurable: true,
          enumerable: false,
          writable: true,
          value: postgresClient,
        });
        Object.defineProperty(globalBindings, "__slowlaneDb", {
          configurable: true,
          enumerable: false,
          writable: true,
          value: db,
        });

        actualDbModule = await import("@/lib/db");
        expect(actualDbModule.getDb()).toBe(db);

        const rows = await callNativeApi(
          admission,
          taskRegistry,
          "exact target identity query",
          () =>
            admittedPostgresClient.unsafe<{
            database: string;
            databaseOid: number;
            currentRole: string;
            sessionRole: string;
            owner: string;
            applicationName: string;
            address: string;
            port: number;
            serverVersion: string;
            postmasterStart: string;
            backendPid: number;
            backendStart: string;
            }[]>(`
            select current_database() as database,
              (select oid::int from pg_database where datname = current_database()) as "databaseOid",
              (select pg_get_userbyid(datdba) from pg_database where datname = current_database()) as owner,
              current_user as "currentRole", session_user as "sessionRole",
              current_setting('application_name') as "applicationName",
              inet_server_addr()::text as address, inet_server_port() as port,
              current_setting('server_version') as "serverVersion",
              to_char(pg_postmaster_start_time() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "postmasterStart",
              pg_backend_pid() as "backendPid",
              to_char((select backend_start from pg_stat_activity where pid = pg_backend_pid()) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as "backendStart"
            `),
        );
        const target = rows[0];
        if (!target)
          throw new Error("Native target identity query returned no row.");
        expect(target.database).toBe(NATIVE_TARGET_NAME);
        expect(target.databaseOid).toBe(grant.target.databaseOid);
        expect(target.currentRole).toBe(grant.target.currentRole);
        expect(target.sessionRole).toBe(grant.target.sessionRole);
        expect(target.owner).toBe(grant.target.owner);
        expect(target.applicationName).toBe(
          `slowlane-advertising-a1-${grant.grantId}`,
        );
        expect(target.address).toBe(grant.target.address);
        expect(target.port).toBe(grant.target.port);
        expect(target.serverVersion).toBe(grant.target.serverVersion);
        expect(target.postmasterStart).toBe(grant.target.postmasterStart);
        expect(target.backendPid).toBeGreaterThan(0);
        expect(Number.isFinite(Date.parse(target.backendStart))).toBe(true);
        expect(target.backendStart).not.toBe("");
        taskRegistry.backend = {
          pid: target.backendPid,
          start: target.backendStart,
          applicationName,
        };

        const nativeIdentity = await import(
          "@/modules/identity/application/core"
        );
        const nativeAuth = await import("@/lib/auth/actor");
        const [user] = await callNativeApi(
          admission,
          taskRegistry,
          "native user seed API",
          () =>
            db
              .insert(nativeCoreSchema.users)
              .values({
                clerkUserId,
                displayName: "A1 native fixture owner",
              })
              .returning({ id: nativeCoreSchema.users.id }),
        );
        if (!user)
          throw new Error("Native identity user seed returned no row.");
        const actor = await callNativeApi(
          admission,
          taskRegistry,
          "actual requireActor API",
          () => nativeAuth.requireActor(),
        );
        expect(actor.userId).toBe(user.id);
        expect(actor.sessionId).toBe(clerkSessionId);
        const workspace = await callNativeApi(
          admission,
          taskRegistry,
          "actual Identity workspace API",
          () =>
            nativeIdentity.createWorkspaceWithDb(db, actor, {
              name: "Advertising A1 native lifecycle",
              operationId: randomUUID(),
            }),
        );

        process.env.PUBLISHING_KEYRING_ACTIVE_ID = "a1-native-ephemeral";
        keyringEnvTouched = true;
        const ephemeralKey = randomBytes(32);
        const cursorSecret = randomBytes(32).toString("hex");
        const nativeCredentials = await import("./meta-credentials");
        const nativeStoreModule = await import("./meta-oauth-store");
        const nativeOAuth = await import("./meta-oauth");
        const credentials =
          nativeCredentials.createMetaOAuthCredentialTransactionPort({
            keyring: {
              async getKey(keyId: string) {
                return keyId === "a1-native-ephemeral" ? ephemeralKey : null;
              },
            },
          });
        const store = nativeStoreModule.createMetaOAuthStore({
          actor,
          workspaceId: workspace.id,
          credentials,
          cursorSecret,
        });
        const config = {
          // Synthetic protocol/configuration control only; this does not
          // establish real Meta app approval or live deployment settings.
          appId: "a1-synthetic-app-id",
          appSecret: "a1-synthetic-app-secret",
          apiVersion: "v26.0",
          redirectUri:
            "https://advertising-a1.example.test/api/advertising/oauth/meta/callback",
          redirectKey: "a1-native-callback-v1",
          confidentialFlowApproved: true,
          sessionBindingSecret: cursorSecret,
        };
        const providerCalls: string[] = [];
        const transport = (
          url: URL,
          init: RequestInit,
        ): Promise<Response> =>
          callNativeApi(admission, taskRegistry, "synthetic provider transport", () => {
            if (init.signal?.aborted)
              throw new Error("Synthetic provider request aborted.");
            const path = url.pathname;
            providerCalls.push(path);
            if (path.endsWith("/oauth/access_token"))
              return Response.json({
                access_token: "a1-synthetic-access-token",
                expires_in: 3600,
              });
            if (path.endsWith("/me/permissions"))
              return Response.json({
                data: [
                  { permission: "ads_read", status: "granted" },
                  { permission: "ads_management", status: "granted" },
                ],
              });
            if (path.endsWith("/me/adaccounts"))
              return Response.json({
                data: [
                  {
                    id: "act_12345",
                    name: "A1 synthetic account",
                    currency: "USD",
                    timezone_name: "UTC",
                    account_status: 1,
                  },
                ],
              });
            if (path.endsWith("/me"))
              return Response.json({ id: "a1-synthetic-provider-user" });
            throw new Error("Unexpected synthetic provider endpoint.");
          });
        const service = nativeOAuth.createMetaOAuthService({
          config,
          store,
          transport,
        });
        const trusted = {
          workspaceId: workspace.id,
          userId: actor.userId,
          clerkUserId: actor.clerkUserId,
          sessionId: actor.sessionId,
        };
        const started = await callNativeApi(
          admission,
          taskRegistry,
          "OAuth start API",
          () => service.start(trusted),
        );
        const rawState = new URL(started.redirectUrl).searchParams.get("state");
        expect(rawState).toBeTruthy();
        const callback = await callNativeApi(
          admission,
          taskRegistry,
          "OAuth callback API",
          () =>
            service.callback({
              context: trusted,
              requestUrl: `${config.redirectUri}?state=${encodeURIComponent(rawState as string)}&code=a1-synthetic-code`,
              state: rawState as string,
              code: "a1-synthetic-code",
            }),
        );
        expect(callback.status).toBe("connected");
        if (callback.status !== "connected")
          throw new Error("Synthetic native callback did not connect.");
        const pending = await callNativeApi(
          admission,
          taskRegistry,
          "pending selections API",
          () =>
            store.pending({
              actor,
              workspaceId: workspace.id,
              limit: 10,
              cursor: null,
            }),
        );
        expect(pending.items).toHaveLength(1);
        const pendingSelection = pending.items[0];
        if (!pendingSelection)
          throw new Error("Native callback produced no pending account.");
        const selection = await callNativeApi(
          admission,
          taskRegistry,
          "account selection API",
          () =>
            service.selectAccount(trusted, pendingSelection.selectionId),
        );
        expect(selection).toMatchObject({
          name: "A1 synthetic account",
          currency: "USD",
          timezone: "UTC",
        });
        expect(providerCalls).toEqual([
          "/v26.0/oauth/access_token",
          "/v26.0/me",
          "/v26.0/me/permissions",
          "/v26.0/me/adaccounts",
        ]);

        // A second actual Identity workspace supplies an unrelated, nonempty
        // control family for the exact audit-fault rollback comparison.
        const unrelatedClerkUserId = `clerk_a1_${randomUUID()}`;
        const unrelatedClerkSessionId = `session_a1_${randomUUID()}`;
        const [unrelatedUser] = await callNativeApi(
          admission,
          taskRegistry,
          "unrelated native user seed API",
          () =>
            db
              .insert(nativeCoreSchema.users)
              .values({
                clerkUserId: unrelatedClerkUserId,
                displayName: "A1 native unrelated control",
              })
              .returning({ id: nativeCoreSchema.users.id }),
        );
        if (!unrelatedUser)
          throw new Error("Native unrelated identity user seed returned no row.");
        clerkUserId = unrelatedClerkUserId;
        clerkSessionId = unrelatedClerkSessionId;
        const unrelatedActor = await callNativeApi(
          admission,
          taskRegistry,
          "actual unrelated requireActor API",
          () => nativeAuth.requireActor(),
        );
        const unrelatedWorkspace = await callNativeApi(
          admission,
          taskRegistry,
          "actual unrelated Identity workspace API",
          () =>
            nativeIdentity.createWorkspaceWithDb(db, unrelatedActor, {
              name: "Advertising A1 native unrelated control",
              operationId: randomUUID(),
            }),
        );
        clerkUserId = primaryClerkUserId;
        clerkSessionId = primaryClerkSessionId;

        const snapshot = async () => {
          const workspaceIds = [workspace.id, unrelatedWorkspace.id];
          const userIds = [user.id, unrelatedUser.id];
          const [
            users,
            workspaces,
            memberships,
            preferences,
            workspacePreferences,
            operations,
            identityAudits,
            allConnections,
            allAccounts,
            allFlows,
            allSelections,
            vaultRows,
          ] = await Promise.all([
            db.select().from(nativeCoreSchema.users).where(inArray(nativeCoreSchema.users.id, userIds)),
            db.select().from(nativeCoreSchema.identityWorkspaces).where(inArray(nativeCoreSchema.identityWorkspaces.id, workspaceIds)),
            db.select().from(nativeCoreSchema.identityMemberships).where(inArray(nativeCoreSchema.identityMemberships.workspaceId, workspaceIds)),
            db.select().from(nativeCoreSchema.identityPreferences).where(inArray(nativeCoreSchema.identityPreferences.userId, userIds)),
            db.select().from(nativeCoreSchema.identityWorkspacePreferences).where(inArray(nativeCoreSchema.identityWorkspacePreferences.workspaceId, workspaceIds)),
            db.select().from(nativeCoreSchema.identityOperations).where(inArray(nativeCoreSchema.identityOperations.actorUserId, userIds)),
            db.select().from(nativeCoreSchema.identityAuditEvents).where(inArray(nativeCoreSchema.identityAuditEvents.workspaceId, workspaceIds)),
            db.select().from(nativeAdvertising.advertisingConnections).where(inArray(nativeAdvertising.advertisingConnections.workspaceId, workspaceIds)),
            db.select().from(nativeAdvertising.advertisingAccounts).where(inArray(nativeAdvertising.advertisingAccounts.workspaceId, workspaceIds)),
            db.select().from(nativeAdvertising.advertisingOauthStates).where(inArray(nativeAdvertising.advertisingOauthStates.workspaceId, workspaceIds)),
            db.select().from(nativeAdvertising.advertisingAccountSelections).where(inArray(nativeAdvertising.advertisingAccountSelections.workspaceId, workspaceIds)),
            db.select().from(nativePublishingSchema.publishingCredentialVault).where(inArray(nativePublishingSchema.publishingCredentialVault.workspaceId, workspaceIds)),
          ]);
          const stable = (value: unknown): unknown => {
            if (value instanceof Date) return value.toISOString();
            if (value instanceof Uint8Array)
              return { bytes: Buffer.from(value).toString("base64") };
            if (typeof value === "bigint") return { bigint: value.toString() };
            if (Array.isArray(value)) return value.map(stable);
            if (isRecord(value))
              return Object.fromEntries(
                Object.keys(value)
                  .sort()
                  .map((key) => [key, stable(value[key])]),
              );
            return value;
          };
          const stableRows = (rows: readonly unknown[]) =>
            rows
              .map(stable)
              .sort((left, right) =>
                (JSON.stringify(left) ?? "").localeCompare(
                  JSON.stringify(right) ?? "",
                ),
              );
          const fullRows = {
            users: stableRows(users),
            workspaces: stableRows(workspaces),
            memberships: stableRows(memberships),
            preferences: stableRows(preferences),
            workspacePreferences: stableRows(workspacePreferences),
            operations: stableRows(operations),
            identityAudits: stableRows(identityAudits),
            advertisingConnections: stableRows(allConnections),
            advertisingAccounts: stableRows(allAccounts),
            advertisingOauthStates: stableRows(allFlows),
            advertisingAccountSelections: stableRows(allSelections),
            publishingCredentialVault: stableRows(vaultRows),
          };
          const canonicalRows = JSON.stringify(fullRows);
          const privateFullRowHash = sha256Hex(canonicalRows);
          if (
            !workspaces.some((row) => row.id === unrelatedWorkspace.id) ||
            !memberships.some((row) => row.workspaceId === unrelatedWorkspace.id) ||
            !operations.some(
              (row) => row.actorUserId === unrelatedUser.id,
            )
          )
            throw new Error(
              "Unrelated Identity rollback control is not populated; HOLD.",
            );
          const [connection] = await db
            .select({
              state: nativeAdvertising.advertisingConnections.state,
              revision: nativeAdvertising.advertisingConnections.revision,
              hasSecretRef: sql`(${nativeAdvertising.advertisingConnections.secretRef} is not null)`,
            })
            .from(nativeAdvertising.advertisingConnections)
            .where(
              eq(
                nativeAdvertising.advertisingConnections.id,
                callback.connectionId,
              ),
            );

          const vault = await db
            .select({
              revoked: sql`(${nativePublishingSchema.publishingCredentialVault.revokedAt} is not null)`,
              payloadVersion:
                nativePublishingSchema.publishingCredentialVault.payloadVersion,
            })
            .from(nativePublishingSchema.publishingCredentialVault)
            .where(
              eq(
                nativePublishingSchema.publishingCredentialVault.workspaceId,
                workspace.id,
              ),
            );
          const accounts = await db
            .select({
              state: nativeAdvertising.advertisingAccounts.state,
              revision: nativeAdvertising.advertisingAccounts.revision,
            })
            .from(nativeAdvertising.advertisingAccounts)
            .where(
              eq(
                nativeAdvertising.advertisingAccounts.workspaceId,
                workspace.id,
              ),
            );
          const selections = await db
            .select({
              consumed: sql`(${nativeAdvertising.advertisingAccountSelections.consumedAt} is not null)`,
            })
            .from(nativeAdvertising.advertisingAccountSelections)
            .where(
              eq(
                nativeAdvertising.advertisingAccountSelections.workspaceId,
                workspace.id,
              ),
            );
          const flows = await db
            .select({
              status: nativeAdvertising.advertisingOauthStates.consumedStatus,
            })
            .from(nativeAdvertising.advertisingOauthStates)
            .where(
              eq(
                nativeAdvertising.advertisingOauthStates.workspaceId,
                workspace.id,
              ),
            );
          const [audits] = await db
            .select({ count: count() })
            .from(nativeCoreSchema.identityAuditEvents)
            .where(
              eq(
                nativeCoreSchema.identityAuditEvents.workspaceId,
                workspace.id,
              ),
            );
          return {
            privateFullRowHash,
            connection,
            vault,
            accounts,
            selections,
            flows,
            auditCount: audits?.count,
          };
        };
        const beforeFault = await snapshot();
        expect(beforeFault.connection).toMatchObject({
          state: "connected",
          revision: 1,
          hasSecretRef: true,
        });
        expect(beforeFault.vault).toEqual([
          { revoked: false, payloadVersion: 1 },
        ]);
        expect(beforeFault.accounts).toEqual([{ state: "error", revision: 1 }]);
        expect(beforeFault.selections).toEqual([{ consumed: true }]);
        expect(beforeFault.flows).toEqual([{ status: "completed" }]);

        let announceFault!: () => void;
        let releaseFault!: () => void;
        const faultReached = new Promise<void>((resolve) => {
          announceFault = resolve;
        });
        const faultGate = new Promise<void>((resolve) => {
          releaseFault = resolve;
        });
        releaseAuditFault = releaseFault;
        auditFault = {
          announce: announceFault,
          wait: faultGate,
          auditValues: null,
          auditResult: null,
        };
        const failedDisconnectSettled = callNativeApi(
          admission,
          taskRegistry,
          "audit-fault disconnect API",
          () =>
            store.disconnect({
              actor,
              workspaceId: workspace.id,
              connectionId: callback.connectionId,
              expectedRevision: 1,
            }),
        )
          .then(
            (value) => ({ status: "fulfilled" as const, value }),
            (error: unknown) => ({ status: "rejected" as const, error }),
          );
        const faultWait = await Promise.race([
          faultReached.then(() => "entered" as const),
          new Promise<"timeout">((resolve) =>
            setTimeout(() => resolve("timeout"), 5_000),
          ),
        ]);
        if (faultWait !== "entered") {
          releaseFault();
          auditFault = null;
          throw new Error(
            "Timed out waiting for exact native Identity audit insert.",
          );
        }
        const auditValuesAtBarrier = auditFault.auditValues;
        const auditResultAtBarrier = auditFault.auditResult;
        releaseFault();
        const disconnectOutcome = await failedDisconnectSettled;
        auditFault = null;
        if (disconnectOutcome.status !== "rejected")
          throw new Error(
            "Native audit-fault disconnect unexpectedly committed.",
          );
        expect((disconnectOutcome.error as Error).message).toBe(
          "A1 exact post-audit fault",
        );
        expect(auditValuesAtBarrier).toMatchObject({
          workspaceId: workspace.id,
          action: "advertising.connection.updated",
          targetType: "connection",
          targetId: callback.connectionId,
        });
        expect(auditResultAtBarrier).toEqual([
          expect.objectContaining({ id: expect.any(String) }),
        ]);
        const afterFault = await snapshot();
        expect(afterFault.privateFullRowHash).toBe(
          beforeFault.privateFullRowHash,
        );
        expect(afterFault.connection).toEqual(beforeFault.connection);
        expect(afterFault.vault).toEqual(beforeFault.vault);
        expect(afterFault.accounts).toEqual(beforeFault.accounts);
        expect(afterFault.selections).toEqual(beforeFault.selections);
        expect(afterFault.flows).toEqual(beforeFault.flows);
        expect(afterFault.auditCount).toBe(beforeFault.auditCount);

        const positiveDisconnectSettled = callNativeApi(
          admission,
          taskRegistry,
          "positive disconnect API",
          () =>
            store.disconnect({
              actor,
              workspaceId: workspace.id,
              connectionId: callback.connectionId,
              expectedRevision: 1,
            }),
        )
          .then(
            (value) => ({ status: "fulfilled" as const, value }),
            (error: unknown) => ({ status: "rejected" as const, error }),
          );
        const positiveDisconnectOutcome = await positiveDisconnectSettled;
        if (positiveDisconnectOutcome.status !== "fulfilled")
          throw new Error("Native positive disconnect failed.");
        const afterDisconnect = await snapshot();
        expect(afterDisconnect.connection).toMatchObject({
          state: "disconnected",
          revision: 2,
          hasSecretRef: false,
        });
        expect(afterDisconnect.vault).toEqual([
          { revoked: true, payloadVersion: 1 },
        ]);
        expect(afterDisconnect.accounts).toEqual([
          { state: "disconnected", revision: 2 },
        ]);
        expect(afterDisconnect.selections).toEqual([{ consumed: true }]);
        expect(afterDisconnect.flows).toEqual([{ status: "cancelled" }]);
        expect(afterDisconnect.auditCount).toBe(
          (beforeFault.auditCount as number) + 2,
        );
        const storedCredential = await db
          .select({
            sealedPayload:
              nativePublishingSchema.publishingCredentialVault.sealedPayload,
          })
          .from(nativePublishingSchema.publishingCredentialVault)
          .where(
            eq(
              nativePublishingSchema.publishingCredentialVault.workspaceId,
              workspace.id,
            ),
          );
        expect(
          storedCredential[0]?.sealedPayload
            .toString("utf8")
            .includes("a1-synthetic-access-token"),
        ).toBe(false);
      } catch (error) {
        failure = error;
      } finally {
        if (releaseAuditFault) releaseAuditFault();
        auditFault = null;
        const cleanupDeadline = admission.beginCleanup();
        const awaitCleanupTask = async <T>(
          label: string,
          task: Promise<T>,
        ): Promise<T> => {
          const remaining = cleanupDeadline - performance.now();
          if (remaining <= 0)
            throw new Error(`Cleanup allowance expired before ${label}; HOLD.`);
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            return await Promise.race([
              task,
              new Promise<T>((_, reject) => {
                timer = setTimeout(
                  () => reject(new Error(`Cleanup deadline reached during ${label}; HOLD.`)),
                  remaining,
                );
              }),
            ]);
          } finally {
            if (timer) clearTimeout(timer);
          }
        };
        let cleanupHeld = false;
        try {
          if (taskRegistry.pending().length) {
            const backend = taskRegistry.pending().find((task) => task.backend)
              ?.backend;
            if (!backend)
              throw new Error(
                "Pending native work has no reattested owned backend identity; HOLD.",
              );
            admission.assertCleanup("independent backend cancellation");
            const originalCancel = cancelOwnedNativeBackend(
              cancellationClient,
              grant,
              backend,
              `${applicationName}-cleanup`,
            );
            const cancelTask = taskRegistry.track(
              "independent exact-target cancel/reattest original",
              originalCancel,
              null,
            );
            const cancelled = await awaitCleanupTask(
              "independent exact-target cancellation",
              cancelTask,
            );
            if (!cancelled) {
              const settledWithoutCancel = await taskRegistry.settleUntil(
                cleanupDeadline,
              );
              if (!settledWithoutCancel)
                throw new Error(
                  "Owned backend was not cancellable and original work remains pending; HOLD.",
                );
            }
          }
          const originalsSettled = await taskRegistry.settleUntil(
            cleanupDeadline,
          );
          if (!originalsSettled)
            throw new Error(
              "Original API/query/transaction work did not settle within cleanup; HOLD.",
            );

          admission.assertCleanup("client close dispatch");
          const appClose = actualDbModule
            ? actualDbModule.closeDb()
            : postgresClient.end({ timeout: 5 });
          const cancelClose = cancellationClient.end({ timeout: 5 });
          const appCloseTracked = taskRegistry.track(
            "original application client close",
            appClose,
            null,
          );
          const cancelCloseTracked = taskRegistry.track(
            "original cancellation client close",
            cancelClose,
            null,
          );
          await awaitCleanupTask(
            "concurrent client close acknowledgements",
            Promise.all([appCloseTracked, cancelCloseTracked]),
          );
          const closeTasksSettled = await taskRegistry.settleUntil(
            cleanupDeadline,
          );
          if (!closeTasksSettled)
            throw new Error(
              "Client close task did not settle within cleanup; HOLD.",
            );
        } catch (cleanupError) {
          cleanupHeld = true;
          nativeHoldWithoutRestoration = true;
          failure ??= cleanupError;
        }
        if (cleanupHeld) {
          failure ??= new Error(
            "Native fixture cleanup is unresolved; target and process state remain on HOLD.",
          );
        } else {
          if (keyringEnvTouched) {
            if (priorActiveKeyIdWasSet)
              process.env.PUBLISHING_KEYRING_ACTIVE_ID = priorActiveKeyId;
            else delete process.env.PUBLISHING_KEYRING_ACTIVE_ID;
          }
          if (priorClient)
            Object.defineProperty(
              globalBindings,
              "__slowlanePostgres",
              priorClient,
            );
          else delete globalBindings.__slowlanePostgres;
          if (priorDatabase)
            Object.defineProperty(globalBindings, "__slowlaneDb", priorDatabase);
          else delete globalBindings.__slowlaneDb;
          vi.doUnmock("@clerk/nextjs/server");
          // Restore the exact portable factory removed above. restoreAllMocks()
          // does not reinstate a vi.doUnmock'd module factory.
          vi.doMock("@/lib/db", () => ({ getDb: () => dbHarness.database }));
          vi.resetModules();
        }
      }
      if (failure !== undefined) throw failure;
    }, 390_000);
  },
);

// OPEN/HOLD: installed postgres-js 3.4.9 `cjs/src/index.js` runs the callback
// inside `scope`'s try/catch, where callback errors send ROLLBACK. Its
// `await sql`commit`` is after that catch, and Drizzle's PostgresJsSession
// delegates to `client.begin` without another rollback handler. A COMMIT
// rejection therefore does not establish backend/server transaction
// settlement. Native deadline acceptance must observe that settlement; this
// source does not infer an explicit ROLLBACK.
describe("Advertising Meta native acceptance (Root fixture required)", () => {
  it.todo(
    "races serialized workspace starts and rejects callback completion after supersession or disconnect",
  );
  it.todo(
    "rechecks owner transfer-away/back, membership removal/rejoin, and different-session fences against native Identity",
  );
  it.todo(
    "uses the Root-approved Meta protocol, app settings, and confidential-flow approval for the provider callback",
  );
  it.todo(
    "stores the exchanged credential with the real keyring and rolls back vault, connection, selector, and audit writes together",
  );
  it.todo(
    "recovers only current session-bound selections with a real usable vault credential and exact replay semantics",
  );
  it.todo(
    "cancels a deliberately blocked database statement within the remaining operation budget and proves transaction rollback",
  );
  it.todo(
    "bounds native COMMIT to the remaining deadline and sanitizes global provider-subject unique races",
  );
});
