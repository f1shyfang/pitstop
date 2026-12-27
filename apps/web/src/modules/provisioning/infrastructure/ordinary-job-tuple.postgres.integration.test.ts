import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import {
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import { transferOwnershipWithDb } from "@/modules/identity/application/workspaces";
import { creativeDeletionNativeTarget } from "@/test/creative-deletion-native-target";
import {
  captureFixtureOutcome,
  finishFixtureOutcome,
} from "@/test/fixture-outcome";
import { registeredMigrations } from "@/test/registered-native-migrations";
import { createDrizzleProvisioningRunnerStore } from "./drizzle-provisioning-repository";
import {
  provisioningEvents,
  provisioningOperations,
  provisioningOrders,
  provisioningOutbox,
  provisioningReservations,
  provisioningUnits,
} from "./schema";

const binding = vi.hoisted(() => ({ database: undefined as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return { ...actual, getDb: () => binding.database as AppDb };
});

const nativeUrl = process.env.SLOWLANE_PROVISIONING_ORDINARY_TUPLE_DATABASE_URL;
const nativeOid =
  process.env.SLOWLANE_PROVISIONING_ORDINARY_TUPLE_EXPECTED_DATABASE_OID;
const nativeOptIn =
  process.env.SLOWLANE_PROVISIONING_ORDINARY_TUPLE_NATIVE_OPT_IN;
const nativeServerCidr =
  process.env.SLOWLANE_PROVISIONING_ORDINARY_TUPLE_EXPECTED_SERVER_CIDR;
const nativeServerPort =
  process.env.SLOWLANE_PROVISIONING_ORDINARY_TUPLE_EXPECTED_SERVER_PORT;
const nativePostmasterStart =
  process.env.SLOWLANE_PROVISIONING_ORDINARY_TUPLE_EXPECTED_POSTMASTER_START;
const nativeTargetName = "slowlane_test_ordinary_job_tuple_20261026";

const migrationFiles = [
  "0000_create_users.sql",
  "0001_sudden_salo.sql",
  "0002_identity_foundation.sql",
  "0003_brand.sql",
  "0004_intelligence.sql",
  "0005_planning.sql",
  "0006_creative.sql",
  "0007_publishing.sql",
  "0008_advertising.sql",
  "0009_performance.sql",
  "0010_billing.sql",
  "0011_provisioning.sql",
  "0012_billing_resource_allocation_workspace_id_unique.sql",
] as const;

const migrationHashes: Record<(typeof migrationFiles)[number], string> = {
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
  "0010_billing.sql":
    "a52acf0071196059101dbe33790f8f296f9aca9677fa8bd0148226b66bbe01ce",
  "0011_provisioning.sql":
    "6a0656d3a7eb66df3e1650cc1e4d7875947b2d3beff4c78cdb9943f0027428fe",
  "0012_billing_resource_allocation_workspace_id_unique.sql":
    "643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de",
};
const pinnedAppPackageHash =
  "9001f4b7851f865b012f46a80737c5f4bbfb50934e9ebb5684a2b071473e5ba5";
const pinnedLockHash =
  "b3a00ec31aca2f7601d5144320570fff012ec7f0f6adef04d421dfff61e5b2ff";
const pinnedRootPackageHash =
  "7a567da65f5df9360f81f976d604536a9f6b22534b1797aea133a459a35855d9";
const pinnedRunnerSourceHash =
  "dcf8c48eaadf73e7747fbf67ee8d4acd4bd1e34e881ebf38aaa08744f27abaa7";

// Formatting 84fd38ae's pinned runner with the locked Biome version produces
// the current file byte for byte. Keep the historical rehearsal pin separate.
const canonicalRunnerSourceHash =
  "d2a97f4e4803b94cdea1523ae4301b4dd369238f50d1200b11b3f6d3dbe37616";

function canonicalConfig(env: Readonly<Record<string, string | undefined>>) {
  const url = env.PROVISIONING_TUPLE_CANONICAL_URL;
  if (url === undefined) return;
  if (
    Object.keys(env).some(
      (key) =>
        (key.startsWith("SLOWLANE_PROVISIONING_ORDINARY_TUPLE_") ||
          key === "TEST_DATABASE_URL" ||
          key === "TEST_DATABASE_URL_UNPOOLED") &&
        env[key] !== undefined,
    )
  )
    throw new Error("Ordinary tuple requires one dedicated test allocation");
  const postmasterStart = env.PROVISIONING_TUPLE_POSTMASTER_START;
  if (
    !postmasterStart ||
    postmasterStart.length < 10 ||
    postmasterStart.length > 64
  )
    throw new Error("Ordinary tuple requires the attested server start");
  return {
    url,
    target: creativeDeletionNativeTarget(url, env),
    postmasterStart,
  };
}
const canonical = canonicalConfig(process.env);

type NativeConfig = {
  url: string;
  databaseOid: string;
  serverCidr: string;
  serverPort: number;
  postmasterStart: string;
};

function guardDeferredQuery<T>(
  pending: T,
  label: string,
  checkDeadline: (label: string) => void,
): T {
  if (
    !pending ||
    (typeof pending !== "object" && typeof pending !== "function") ||
    typeof (pending as { then?: unknown }).then !== "function"
  )
    return pending;
  return new Proxy(pending as object, {
    get(target, key) {
      const value = Reflect.get(target, key, target) as unknown;
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        checkDeadline(`${label}.${String(key)}`);
        return guardDeferredQuery(
          Reflect.apply(value, target, args),
          `${label}.${String(key)}`,
          checkDeadline,
        );
      };
    },
  }) as T;
}

function parseNativeConfig(input: {
  url?: string;
  databaseOid?: string;
  optIn?: string;
  serverCidr?: string;
  serverPort?: string;
  postmasterStart?: string;
}): NativeConfig {
  if (
    input.optIn !== "root-approved-local-only" ||
    !input.url ||
    !input.databaseOid ||
    !input.serverCidr ||
    !input.serverPort ||
    !input.postmasterStart
  )
    throw new Error("Root-approved native target identity is required");
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new Error("Native provisioning target URL is invalid");
  }
  const serverPort = Number(input.serverPort);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.hostname !== "127.0.0.1" ||
    url.port !== "55432" ||
    url.pathname !== `/${nativeTargetName}` ||
    url.username !== "slowlane_test" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== "" ||
    !/^[1-9][0-9]*$/.test(input.databaseOid) ||
    !Number.isSafeInteger(Number(input.databaseOid)) ||
    !/^(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\/32$/.test(
      input.serverCidr,
    ) ||
    !Number.isSafeInteger(serverPort) ||
    serverPort < 1 ||
    serverPort > 65_535 ||
    String(serverPort) !== input.serverPort ||
    input.postmasterStart.length < 10 ||
    input.postmasterStart.length > 64
  )
    throw new Error(
      "Native provisioning target identity is not the reviewed local target",
    );
  return {
    url: input.url,
    databaseOid: input.databaseOid,
    serverCidr: input.serverCidr,
    serverPort,
    postmasterStart: input.postmasterStart,
  };
}

function testTarget() {
  return (
    canonical ??
    parseNativeConfig({
      url: nativeUrl,
      databaseOid: nativeOid,
      optIn: nativeOptIn,
      serverCidr: nativeServerCidr,
      serverPort: nativeServerPort,
      postmasterStart: nativePostmasterStart,
    })
  );
}

describe("ordinary provisioning native target guard", () => {
  it("rejects mixed, unallocated or unpinned canonical targets before connecting", () => {
    const url = "postgres://tester@127.0.0.1:55432/test_ordinary_tuple";
    const env = {
      PROVISIONING_TUPLE_CANONICAL_URL: url,
      PROVISIONING_TUPLE_POSTMASTER_START: "2026-10-26 00:00:00+00",
    };
    for (const key of [
      "TEST_DATABASE_URL",
      "TEST_DATABASE_URL_UNPOOLED",
      "SLOWLANE_PROVISIONING_ORDINARY_TUPLE_DATABASE_URL",
      "SLOWLANE_PROVISIONING_ORDINARY_TUPLE_NATIVE_OPT_IN",
      "SLOWLANE_PROVISIONING_ORDINARY_TUPLE_EXPECTED_DATABASE_OID",
    ])
      expect(() => canonicalConfig({ ...env, [key]: url })).toThrow(
        "one dedicated test allocation",
      );
    expect(() => canonicalConfig({ ...env, DATABASE_URL: url })).toThrow(
      "must differ",
    );
    expect(() =>
      canonicalConfig({
        ...env,
        PROVISIONING_TUPLE_POSTMASTER_START: undefined,
      }),
    ).toThrow("attested server start");
    expect(() => canonicalConfig(env)).toThrow("allocation manifest");
  });

  it("rejects password, URL overrides, wrong target, and unpinned server identity before connecting", () => {
    const common = {
      url: `postgres://slowlane_test@127.0.0.1:55432/${nativeTargetName}`,
      databaseOid: "12345",
      optIn: "root-approved-local-only",
      serverCidr: "127.0.0.1/32",
      serverPort: "55432",
      postmasterStart: "2026-10-26 00:00:00+00",
    };
    expect(() =>
      parseNativeConfig({
        ...common,
        url: common.url.replace("slowlane_test@", "slowlane_test:secret@"),
      }),
    ).toThrow();
    expect(() =>
      parseNativeConfig({ ...common, url: `${common.url}?sslmode=disable` }),
    ).toThrow();
    expect(() =>
      parseNativeConfig({
        ...common,
        url: common.url.replace(nativeTargetName, "postgres"),
      }),
    ).toThrow();
    expect(() =>
      parseNativeConfig({ ...common, serverCidr: "127.0.0.1" }),
    ).toThrow();
    expect(() =>
      parseNativeConfig({ ...common, serverCidr: "127.0.0.1/32/32" }),
    ).toThrow();
    expect(() =>
      parseNativeConfig({ ...common, serverPort: "055432" }),
    ).toThrow();
  });

  it("keeps postgres query-chain methods guarded through values() and deferred await", async () => {
    let allowed = true;
    let dispatches = 0;
    const query = {
      values() {
        return this;
      },
      // biome-ignore lint/suspicious/noThenProperty: The SQL test double intentionally implements the promise protocol.
      then(resolve: (value: string) => unknown) {
        dispatches += 1;
        return Promise.resolve("rows").then(resolve);
      },
    };
    const checkDeadline = (label: string) => {
      if (!allowed) throw new Error(`expired before ${label}`);
    };
    const guarded = guardDeferredQuery(query, "query", checkDeadline);
    const valueQuery = guarded.values();
    allowed = false;
    expect(() => valueQuery.then((value) => value)).toThrow(
      "expired before query.values.then",
    );
    expect(dispatches).toBe(0);
  });
});

describe.skipIf(
  !canonical &&
    (!nativeUrl ||
      !nativeOid ||
      !nativeServerCidr ||
      !nativeServerPort ||
      !nativePostmasterStart ||
      nativeOptIn !== "root-approved-local-only"),
)("guarded native ordinary provisioning job tuple", () => {
  let admin: ReturnType<typeof postgres> | undefined;
  let client: ReturnType<typeof postgres> | undefined;
  let observer: ReturnType<typeof postgres> | undefined;
  let database: ReturnType<typeof drizzle<typeof schema>> | undefined;
  let runner:
    | ReturnType<typeof createDrizzleProvisioningRunnerStore>
    | undefined;
  let capability: ReturnType<typeof serviceCapabilityForCli> | undefined;
  let schemaCreated = false;
  let workDeadline = 0;
  let cleanupDeadline = 0;
  const ownedBackendPids = new Map<
    string,
    { pid: number; backendStart: string }
  >();
  const barrierReleases = new Set<() => void>();
  const ownedTasks: Promise<unknown>[] = [];
  const ownedConnections = new Set<ReturnType<typeof postgres>>();
  const testSchema = `ordinary_tuple_${randomUUID().replaceAll("-", "")}`;
  const ownerId = "10000000-0000-4000-8000-000000000001";
  const workspaceId = "20000000-0000-4000-8000-000000000001";
  const secondWorkspaceId = "20000000-0000-4000-8000-000000000002";
  const offerId = "50000000-0000-4000-8000-000000000001";
  const serviceApplicationName = `ordinary-tuple-${testSchema.slice(-10)}`;
  const observerApplicationName = `ordinary-observer-${testSchema.slice(-10)}`;
  const adminApplicationName = `ordinary-admin-${testSchema.slice(-10)}`;
  let idCounter = 10;
  const outbound = vi.fn(() => {
    throw new Error(
      "Provider and external HTTP calls are forbidden in this fixture",
    );
  });

  function newId(): string {
    idCounter += 1;
    return `70000000-0000-4000-8000-${String(idCounter).padStart(12, "0")}`;
  }

  function currentDb() {
    if (!database)
      throw new Error("Guarded native database is not initialized");
    return database;
  }

  async function snapshotProvisioningState() {
    return {
      orders: await currentDb().select().from(provisioningOrders),
      operations: await currentDb().select().from(provisioningOperations),
      outboxes: await currentDb().select().from(provisioningOutbox),
      events: await currentDb().select().from(provisioningEvents),
      reservations: await currentDb().select().from(provisioningReservations),
      units: await currentDb().select().from(provisioningUnits),
      identityAudits: await currentDb()
        .select()
        .from(schema.identityAuditEvents),
    };
  }

  function remainingWork(label: string): void {
    if (!workDeadline || Date.now() >= workDeadline)
      throw new Error(`Native whole-work deadline expired before ${label}`);
  }

  async function drainWithin(
    tasks: readonly Promise<unknown>[],
    deadline: number,
    label: string,
  ): Promise<void> {
    const remaining = deadline - Date.now();
    if (remaining <= 0)
      throw new Error(`Deadline expired before draining ${label}`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const outcome = await Promise.race([
        Promise.allSettled(tasks).then(() => true),
        new Promise<false>((resolve) => {
          timer = setTimeout(() => resolve(false), remaining);
        }),
      ]);
      if (!outcome) throw new Error(`Deadline expired while draining ${label}`);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function awaitWithin<T>(
    action: () => Promise<T>,
    deadline: number,
    label: string,
  ): Promise<T> {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`Deadline expired before ${label}`);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const pending = action();
      const waitRemaining = deadline - Date.now();
      if (waitRemaining <= 0)
        throw new Error(`Deadline expired while starting ${label}`);
      const outcome = await Promise.race([
        Promise.resolve(pending).then((value) => ({
          completed: true as const,
          value,
        })),
        new Promise<{ completed: false }>((resolve) => {
          timer = setTimeout(
            () => resolve({ completed: false }),
            waitRemaining,
          );
        }),
      ]);
      if (!outcome.completed)
        throw new Error(`Deadline expired while awaiting ${label}`);
      return outcome.value;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function guardedSql<T extends (...args: any[]) => any>(sqlClient: T): T {
    return new Proxy(sqlClient, {
      apply(target, thisArg, args) {
        remainingWork("PostgreSQL query dispatch");
        return guardedPending(
          Reflect.apply(target, thisArg, args),
          "tagged query await",
        );
      },
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver) as unknown;
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          remainingWork(`PostgreSQL ${String(key)} dispatch`);
          if (key === "begin" && typeof args[0] === "function") {
            const callback = args[0] as (tx: T) => unknown;
            args[0] = (tx: T) => callback(guardedSql(tx));
          }
          const result = Reflect.apply(value, target, args);
          return key === "begin" || key === "end"
            ? result
            : guardedPending(result, `${String(key)} await`);
        };
      },
    }) as T;
  }

  function guardedPending<T>(pending: T, label: string): T {
    return guardDeferredQuery(pending, label, remainingWork);
  }

  function currentClient() {
    if (!client) throw new Error("Guarded native client is not initialized");
    return guardedSql(client);
  }

  function makeOwnedClient(applicationName: string) {
    const config = testTarget();
    const handle = postgres(config.url, {
      max: 1,
      prepare: false,
      connect_timeout: 10,
      connection: {
        search_path: testSchema,
        application_name: applicationName,
        statement_timeout: 15_000,
        lock_timeout: 3_000,
      },
      onnotice: () => {},
    });
    ownedConnections.add(handle);
    return handle;
  }

  function matchesExpectedBackend(row: postgres.Row) {
    if (canonical) {
      canonical.target.assertIdentity({
        directory: row.directory,
        version: row.version,
        database: row.database_name,
        role: row.current_user,
        address: row.address,
        port: row.server_port,
        oid: row.database_oid,
      });
      return (
        row.postmaster_start === canonical.postmasterStart &&
        row.session_user === row.current_user &&
        row.database_owner === row.current_user
      );
    }
    return (
      row.database_name === nativeTargetName &&
      row.database_oid === nativeOid &&
      row.database_owner === "slowlane_test" &&
      row.session_user === "slowlane_test" &&
      row.current_user === "slowlane_test" &&
      row.server_cidr === nativeServerCidr &&
      row.server_port === Number(nativeServerPort) &&
      row.postmaster_start === nativePostmasterStart
    );
  }

  async function trackOwnedBackend(
    handle: ReturnType<typeof postgres>,
    name: string,
  ) {
    const [row] = await guardedSql(handle)`
				select case when ${!!canonical}::boolean then current_setting('data_directory') end as directory,current_setting('server_version_num') as version,
          host(inet_server_addr()) as address,pg_backend_pid() as pid,backend_start::text as backend_start,
					current_database() as database_name,d.oid::text as database_oid,pg_get_userbyid(d.datdba) as database_owner,
					session_user,current_user,application_name,
					inet_server_addr()::cidr::text as server_cidr,inet_server_port() as server_port,
					pg_postmaster_start_time()::text as postmaster_start
				from pg_stat_activity a cross join pg_database d where d.datname=current_database() and a.pid=pg_backend_pid()
			`;
    if (!row || !matchesExpectedBackend(row) || row.application_name !== name)
      throw new Error("Owned native backend identity changed");
    ownedBackendPids.set(name, {
      pid: Number(row.pid),
      backendStart: row.backend_start,
    });
    return Number(row.pid);
  }

  async function waitForBlockingQuery(
    applicationName: string,
    blockerPid: number,
    workerPid: number,
    relation: string,
  ): Promise<void> {
    if (!observer) throw new Error("Owned observer connection is unavailable");
    const deadline = Math.min(workDeadline, Date.now() + 30_000);
    const owned = ownedBackendPids.get(applicationName);
    if (!owned) throw new Error("Blocked worker PID was not recorded as owned");
    while (Date.now() < deadline) {
      const [row] = await guardedSql(observer)`
					select pid,backend_start::text as backend_start,wait_event_type,query,pg_blocking_pids(pid) as blockers
					from pg_stat_activity where pid=${workerPid} and application_name=${applicationName}
				`;
      if (
        row?.wait_event_type === "Lock" &&
        row.backend_start === owned.backendStart &&
        row.blockers.some(
          (pid: number | string) => Number(pid) === blockerPid,
        ) &&
        row.query.toLowerCase().includes(relation.toLowerCase())
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`Owned backend was not observed blocked on ${relation}`);
  }

  async function verifyAdminStillOwned(): Promise<void> {
    if (!admin) throw new Error("Owned native admin connection is unavailable");
    if (!cleanupDeadline || Date.now() >= cleanupDeadline)
      throw new Error(
        "Native cleanup deadline expired before ownership recheck",
      );
    const expected = ownedBackendPids.get(adminApplicationName);
    if (!expected)
      throw new Error("Native admin PID ownership was not recorded");
    const [row] = await admin`
				select case when ${!!canonical}::boolean then current_setting('data_directory') end as directory,current_setting('server_version_num') as version,
          host(inet_server_addr()) as address,pg_backend_pid() as pid,backend_start::text as backend_start,current_database() as database_name,d.oid::text as database_oid,
					session_user,current_user,pg_get_userbyid(d.datdba) as database_owner,
					inet_server_addr()::cidr::text as server_cidr,inet_server_port() as server_port,
					pg_postmaster_start_time()::text as postmaster_start,application_name
				from pg_stat_activity a cross join pg_database d where d.datname=current_database() and a.pid=pg_backend_pid()
			`;
    if (
      Number(row?.pid) !== expected.pid ||
      row.backend_start !== expected.backendStart ||
      !matchesExpectedBackend(row) ||
      row.application_name !== adminApplicationName
    )
      throw new Error(
        "Refusing cleanup after owned native target identity changed",
      );
  }

  async function assertNotBlockedByOwnedPid(
    applicationName: string,
    blockerPid: number,
    workerPid: number,
    lockedRelation: string,
  ): Promise<void> {
    if (!observer) throw new Error("Owned observer connection is unavailable");
    const owned = ownedBackendPids.get(applicationName);
    if (!owned) throw new Error("Worker PID was not recorded as owned");
    const blockerEntry = [...ownedBackendPids.entries()].find(
      ([, identity]) => identity.pid === blockerPid,
    );
    if (!blockerEntry)
      throw new Error("Foreign-row blocker PID was not recorded as owned");
    const [blocker] = await guardedSql(observer)`
				select backend_start::text as backend_start,application_name,state,query
				from pg_stat_activity where pid=${blockerPid}
			`;
    if (
      !blocker ||
      blocker.backend_start !== blockerEntry[1].backendStart ||
      blocker.application_name !== blockerEntry[0] ||
      blocker.state !== "idle in transaction" ||
      !blocker.query.toLowerCase().includes(lockedRelation.toLowerCase())
    )
      throw new Error(
        "Expected owned foreign-row blocker was not still holding its recorded lock",
      );
    const [row] = await guardedSql(observer)`
				select backend_start::text as backend_start,state,wait_event_type,pg_blocking_pids(pid) as blockers
				from pg_stat_activity where pid=${workerPid} and application_name=${applicationName}
			`;
    if (
      !row ||
      row.backend_start !== owned.backendStart ||
      row.state !== "idle" ||
      row.blockers.some((pid: number | string) => Number(pid) === blockerPid)
    )
      throw new Error(
        "Invalid tuple result waited on an owned foreign-row blocker",
      );
  }

  async function seedOrder(input: {
    id?: string;
    workspaceId?: string;
    creatorId?: string;
    kind?: string;
    operationId?: string;
    namespace?: string;
    topic?: string;
    payload?: unknown;
    createdAt?: string;
    externalReference?: string | null;
    billingAuthorizationRef?: string | null;
    quoteSnapshot?: Record<string, unknown>;
    noOutbox?: boolean;
  }) {
    const client = currentClient();
    const localOrder = input.id ?? newId();
    const localWorkspace = input.workspaceId ?? workspaceId;
    const operationId = input.operationId ?? newId();
    const topic = input.topic ?? "provisioning.payment.reserve";
    const namespace =
      input.namespace ??
      (topic.startsWith("provisioning.supplier.")
        ? "supplier"
        : "purchase-payment");
    const kind =
      input.kind ??
      (topic.startsWith("provisioning.supplier.") ? "submit" : "checkout");
    const eventId = newId();
    const payload =
      Object.hasOwn(input, "payload") && input.payload !== undefined
        ? input.payload
        : {
            orderId: localOrder,
            operationId,
            nextOperationId: newId(),
          };
    const snapshot = input.quoteSnapshot ?? {
      supplierId: "ordinary-tuple-supplier",
      externalOfferId: "ordinary-tuple-offer",
      availabilityMode: "indicative",
      platform: "tiktok",
      attributes: {},
      priceMinor: 1000,
      currency: "USD",
    };
    await client.begin(async (tx) => {
      await tx`
					insert into provisioning_orders
					(id,workspace_id,creator_actor_id,offer_id,offer_version,quote_price_minor,currency,quote_snapshot,billing_authorization_ref,billing_authorization_expires_at)
					values (${localOrder},${localWorkspace},${input.creatorId ?? ownerId},${offerId},1,1000,'USD',${JSON.stringify(snapshot)}::jsonb,${input.billingAuthorizationRef === undefined ? (kind === "submit" ? "tuple-auth" : null) : input.billingAuthorizationRef},${input.billingAuthorizationRef || kind === "submit" ? new Date(Date.now() + 86_400_000).toISOString() : null})
				`;
      await tx`
					insert into provisioning_operations
					(workspace_id,order_id,kind,operation_id,generation,provider_namespace,request_hash,dispatch_status,external_reference)
					values (${localWorkspace},${localOrder},${kind},${operationId},1,${namespace},'tuple-fixture-request','queued',${input.externalReference ?? null})
				`;
      if (!input.noOutbox)
        await tx`
					insert into provisioning_outbox
					(event_id,workspace_id,order_id,topic,idempotency_key,payload,status,created_at)
					values (${eventId},${localWorkspace},${localOrder},${topic},${`ordinary-tuple:${eventId}`},${JSON.stringify(payload)}::jsonb,'pending',${input.createdAt ?? new Date().toISOString()})
				`;
    });
    return {
      orderId: localOrder,
      workspaceId: localWorkspace,
      operationId,
      eventId,
      topic,
    };
  }

  async function makeRetryDue(eventId: string) {
    // PostgreSQL records microseconds while the runner reads milliseconds.
    // A retry scheduled for now() can still be in the future at claim time.
    const rows =
      await currentClient()`update provisioning_outbox set status='pending',lease_owner=null,lease_until=null,
      next_attempt_at=now()-interval '1 second' where event_id=${eventId} returning event_id`;
    expect(rows).toEqual([{ event_id: eventId }]);
  }

  async function deferIntentionalFixtureRetry(
    job: {
      id: string;
      eventId: string;
      workspaceId: string;
      orderId: string;
      operationId: string;
    },
    label: string,
  ): Promise<void> {
    const [deferred] = await currentClient()`
				update provisioning_outbox as o
				set next_attempt_at=now()+interval '1 hour'
				from provisioning_operations as op
				where o.id=${job.id} and o.event_id=${job.eventId}
					and o.workspace_id=${job.workspaceId} and o.order_id=${job.orderId}
					and o.topic='provisioning.supplier.lookup' and o.status='pending'
					and o.next_attempt_at is not null
					and op.operation_id=${job.operationId} and op.workspace_id=o.workspace_id
					and op.order_id=o.order_id and op.dispatch_status='unknown'
				returning o.id
			`;
    if (deferred?.id !== job.id)
      throw new Error(
        `Could not isolate the exact intentional nonterminal fixture retry: ${label}`,
      );
  }

  async function seedOutboxPointingAt(input: {
    localOrderId: string;
    localWorkspaceId?: string;
    foreignOperationId: string;
    createdAt: string;
  }) {
    const eventId = newId();
    await currentClient()`
				insert into provisioning_outbox
				(event_id,workspace_id,order_id,topic,idempotency_key,payload,status,created_at)
				values (${eventId},${input.localWorkspaceId ?? workspaceId},${input.localOrderId},'provisioning.payment.reserve',${`ordinary-tuple:${eventId}`},${JSON.stringify({ orderId: input.localOrderId, operationId: input.foreignOperationId, nextOperationId: newId() })}::jsonb,'pending',${input.createdAt})
			`;
    return eventId;
  }

  async function createRunner() {
    const serviceCapability = capability;
    if (!serviceCapability)
      throw new Error("Guarded service capability is not initialized");
    return createDrizzleProvisioningRunnerStore(
      currentDb() as unknown as AppDb,
      (job, run) =>
        withServiceWorkspaceMutation(serviceCapability, job, "owner", (tx) =>
          run(tx),
        ),
    );
  }

  beforeAll(async () => {
    workDeadline = Date.now() + 180_000;
    vi.stubGlobal("fetch", outbound);
    if (process.version !== "v24.22.1")
      throw new Error(
        "Ordinary tuple native fixture requires pinned Node v24.22.1",
      );
    const appPackage = await readFile(
      new URL("../../../../package.json", import.meta.url),
    );
    const rootPackage = await readFile(
      new URL("../../../../../../package.json", import.meta.url),
    );
    const workspaceLock = await readFile(
      new URL("../../../../../../pnpm-lock.yaml", import.meta.url),
    );
    const runnerSource = await readFile(
      new URL("./drizzle-provisioning-repository.ts", import.meta.url),
    );
    remainingWork("pinned pnpm version verification");
    const pnpmVersion = execFileSync(
      canonical
        ? "pnpm"
        : "/workspace/slowlane-toolchain/node_modules/.bin/pnpm",
      ["--version"],
      {
        encoding: "utf8",
        timeout: 2_000,
        env: {
          NODE_ENV: "test",
          PATH: canonical
            ? process.env.PATH
            : "/workspace/slowlane-toolchain/node_modules/.bin:/usr/bin:/bin",
          HOME: process.env.HOME ?? "/tmp",
          TMPDIR: "/tmp",
          TMP: "/tmp",
          TEMP: "/tmp",
          LANG: "C.UTF-8",
          LC_ALL: "C.UTF-8",
        },
      },
    ).trim();
    if (
      createHash("sha256").update(appPackage).digest("hex") !==
        pinnedAppPackageHash ||
      createHash("sha256").update(rootPackage).digest("hex") !==
        pinnedRootPackageHash ||
      createHash("sha256").update(workspaceLock).digest("hex") !==
        pinnedLockHash ||
      createHash("sha256").update(runnerSource).digest("hex") !==
        (canonical ? canonicalRunnerSourceHash : pinnedRunnerSourceHash) ||
      JSON.parse(rootPackage.toString("utf8")).packageManager !==
        "pnpm@12.14.0" ||
      pnpmVersion !== "12.14.0"
    )
      throw new Error(
        "Ordinary tuple dependency or package-manager pins changed",
      );
    const config = testTarget();
    const registered = canonical ? await registeredMigrations() : undefined;
    const migrationTexts = await Promise.all(
      migrationFiles.map(async (file) => {
        const contents = await readFile(
          new URL(`../../../../drizzle/${file}`, import.meta.url),
          "utf8",
        );
        const digest = createHash("sha256").update(contents).digest("hex");
        if (digest !== migrationHashes[file])
          throw new Error(`Canonical migration changed: ${file}`);
        return [file, contents] as const;
      }),
    );
    admin = postgres(config.url, {
      max: 1,
      prepare: false,
      connect_timeout: 10,
      connection: {
        application_name: adminApplicationName,
        statement_timeout: 10_000,
        lock_timeout: 3_000,
      },
      onnotice: () => {},
    });
    ownedConnections.add(admin);
    await trackOwnedBackend(admin, adminApplicationName);
    if ("target" in config) {
      config.target.assertExtensions(
        await guardedSql(admin)<
          { extname: string; extversion: string; nspname: string }[]
        >`
          SELECT e.extname,e.extversion,n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
          WHERE e.extname IN ('vector','pgcrypto')`,
      );
    } else {
      remainingWork("native target identity query");
      const [target] = await admin`
				select current_database() as database_name,d.oid::text as database_oid,
					session_user as session_user,current_user as current_user,
					pg_get_userbyid(d.datdba) as database_owner,
				current_setting('server_version_num')::int as version_num,
				inet_server_addr()::cidr::text as server_cidr,inet_server_port() as server_port,
					pg_postmaster_start_time()::text as postmaster_start
				from pg_database d where d.datname=current_database()
			`;
      if (
        target?.database_name !== nativeTargetName ||
        target.database_oid !== config.databaseOid ||
        target.session_user !== "slowlane_test" ||
        target.current_user !== "slowlane_test" ||
        target.database_owner !== "slowlane_test" ||
        target.version_num !== 180006 ||
        target.server_cidr !== config.serverCidr ||
        target.server_port !== config.serverPort ||
        target.postmaster_start !== config.postmasterStart
      )
        throw new Error(
          "Native server, database, postmaster, role, or owner identity changed",
        );
      remainingWork("native target profile query");
      const [profile] = await admin`
				select
					(select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace
					 where n.nspname not in ('pg_catalog','information_schema','public') and n.nspname not like 'pg_toast%'
					 and c.relkind in ('r','p','v','m','S','f')) as user_relation_count,
					(select count(*)::int from pg_proc p join pg_namespace n on n.oid=p.pronamespace
					 where n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%') as user_function_count,
					(select count(*)::int from pg_type t join pg_namespace n on n.oid=t.typnamespace
					 where n.nspname not in ('pg_catalog','information_schema') and n.nspname not like 'pg_toast%'
					 and t.typtype in ('e','d','c')) as user_type_count,
					(select count(*)::int from pg_namespace n where n.nspname not in ('pg_catalog','information_schema','public')
					 and n.nspname not like 'pg_toast%') as user_schema_count
			`;
      if (
        profile?.user_relation_count !== 0 ||
        profile.user_function_count !== 0 ||
        profile.user_type_count !== 0 ||
        profile.user_schema_count !== 0
      )
        throw new Error(
          "Native target database does not have the reviewed fresh profile",
        );
    }
    remainingWork("owned schema creation");
    await admin.unsafe(`create schema "${testSchema}"`);
    schemaCreated = true;
    remainingWork("owned schema profile query");
    const [emptyProfile] = await admin`
				select
					(select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace
					 where n.nspname=${testSchema} and c.relkind in ('r','p','v','m','S','f')) as relation_count,
					(select count(*)::int from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname=${testSchema}) as function_count,
					(select count(*)::int from pg_type t join pg_namespace n on n.oid=t.typnamespace where n.nspname=${testSchema} and t.typtype in ('e','d','c')) as user_type_count
			`;
    if (
      emptyProfile?.relation_count !== 0 ||
      emptyProfile.function_count !== 0 ||
      emptyProfile.user_type_count !== 0
    )
      throw new Error(
        "Newly owned native schema was not empty before canonical migrations",
      );
    client = postgres(config.url, {
      max: 1,
      prepare: false,
      connect_timeout: 10,
      connection: {
        search_path: testSchema,
        application_name: serviceApplicationName,
        statement_timeout: 15_000,
        lock_timeout: 3_000,
      },
      onnotice: () => {},
    });
    ownedConnections.add(client);
    observer = postgres(config.url, {
      max: 1,
      prepare: false,
      connect_timeout: 10,
      connection: {
        application_name: observerApplicationName,
        statement_timeout: 15_000,
        lock_timeout: 3_000,
      },
      onnotice: () => {},
    });
    ownedConnections.add(observer);
    await trackOwnedBackend(client, serviceApplicationName);
    await trackOwnedBackend(observer, observerApplicationName);
    database = drizzle(guardedSql(client), { schema });
    binding.database = database as unknown as AppDb;
    if (registered) {
      // The registered chain needs the same transaction for LOCK TABLE as
      // the migrator. Expose public only for the two verified extensions.
      await currentClient().begin(async (tx) => {
        await tx.unsafe(`SET LOCAL search_path TO "${testSchema}",public`);
        for (const migration of Object.values(registered)) {
          const adapted = migration
            .replaceAll('"public".', `"${testSchema}".`)
            .replaceAll(/\bpublic\./g, `"${testSchema}".`);
          for (const statement of adapted
            .split(/-->\s*statement-breakpoint/g)
            .map((part) => part.trim())
            .filter(Boolean))
            await tx.unsafe(statement);
        }
      });
    } else {
      for (const [file, source] of migrationTexts) {
        let migration = source;
        if (file === "0002_identity_foundation.sql")
          migration = migration.replaceAll('"public".', `"${testSchema}".`);
        for (const statement of migration
          .split(/-->\s*statement-breakpoint/g)
          .map((part) => part.trim())
          .filter(Boolean))
          await currentClient().unsafe(statement);
      }
    }
    await currentClient().begin(async (tx) => {
      await tx`insert into users (id,email,clerk_user_id) values (${ownerId},'ordinary-tuple-owner@example.invalid','ordinary-tuple-owner')`;
      await tx`insert into identity_workspaces (id,name,owner_user_id) values (${workspaceId},'ordinary tuple workspace',${ownerId}),(${secondWorkspaceId},'ordinary tuple second workspace',${ownerId})`;
      await tx`insert into identity_memberships (id,workspace_id,user_id) values (${newId()},${workspaceId},${ownerId}),(${newId()},${secondWorkspaceId},${ownerId})`;
      await tx`insert into provisioning_offers (id,supplier_id,external_offer_id,platform,version,attributes,price_minor,currency,available_count,verified_at,valid_until,active,source_evidence_ref,availability_mode) values (${offerId},'ordinary-tuple-supplier','ordinary-tuple-offer','tiktok',1,'{}'::jsonb,1000,'USD',1,now(),now()+interval '1 day',true,'tuple-catalog','indicative')`;
    });
    vi.stubEnv(
      "INTERNAL_JOB_TOKEN",
      "ordinary-tuple-native-capability-token-0000000000000000",
    );
    vi.stubEnv("INTERNAL_JOB_SCOPES", "provisioning.jobs.run");
    capability = serviceCapabilityForCli("provisioning.jobs.run");
    runner = await createRunner();
  }, 180_000);

  afterAll(async () => {
    const cleanupErrors: unknown[] = [];
    cleanupDeadline = Date.now() + 20_000;
    let tasksDrained = false;
    let fixtureConnectionsClosed = false;
    try {
      expect(outbound).not.toHaveBeenCalled();
    } catch (error) {
      cleanupErrors.push(error);
    } finally {
      for (const release of barrierReleases) release();
      try {
        await drainWithin(
          ownedTasks,
          cleanupDeadline - 5_000,
          "owned native tasks before reserved connection-close window",
        );
        tasksDrained = true;
      } catch (error) {
        cleanupErrors.push(error);
      }
      const fixtureHandles = [...ownedConnections].filter(
        (handle) => handle !== admin,
      );
      try {
        const closeResults = await awaitWithin(
          () =>
            Promise.allSettled(
              fixtureHandles.map((handle) => {
                try {
                  return Promise.resolve(handle.end({ timeout: 5 })).then(
                    () => {
                      ownedConnections.delete(handle);
                    },
                  );
                } catch (error) {
                  return Promise.reject(error);
                }
              }),
            ),
          cleanupDeadline,
          "owned fixture connection closes",
        );
        for (const result of closeResults)
          if (result.status === "rejected") cleanupErrors.push(result.reason);
      } catch (error) {
        cleanupErrors.push(error);
      }
      fixtureConnectionsClosed = ![...ownedConnections].some(
        (handle) => handle !== admin,
      );
      if (!tasksDrained && fixtureConnectionsClosed) {
        try {
          await drainWithin(
            ownedTasks,
            cleanupDeadline,
            "owned native tasks after socket closure",
          );
          tasksDrained = true;
        } catch (error) {
          cleanupErrors.push(error);
        }
      }
      if (tasksDrained && fixtureConnectionsClosed && admin && schemaCreated) {
        const ownedAdmin = admin;
        try {
          await awaitWithin(
            () => verifyAdminStillOwned(),
            cleanupDeadline,
            "native admin ownership verification",
          );
          await awaitWithin(
            () => ownedAdmin.unsafe(`drop schema "${testSchema}" cascade`),
            cleanupDeadline,
            "owned schema drop",
          );
          schemaCreated = false;
          const [cleanup] = await awaitWithin(
            async () =>
              ownedAdmin`SELECT to_regnamespace(${testSchema}) IS NULL AS absent`,
            cleanupDeadline,
            "owned schema absence check",
          );
          expect(cleanup?.absent).toBe(true);
        } catch (error) {
          cleanupErrors.push(error);
        }
      }
      if (admin) {
        const ownedAdmin = admin;
        try {
          await awaitWithin(
            () => ownedAdmin.end({ timeout: 5 }),
            cleanupDeadline,
            "owned admin connection close",
          );
          ownedConnections.delete(admin);
        } catch (error) {
          cleanupErrors.push(error);
        }
      }
      binding.database = undefined;
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
    if (cleanupErrors.length === 1) throw cleanupErrors[0];
    if (cleanupErrors.length > 1)
      throw new AggregateError(
        cleanupErrors,
        "Native tuple assertion or cleanup failed",
      );
  }, 25_000);

  it("claims valid work past eleven unchanged foreign-operation candidates and accepts ordinary success transitions", async () => {
    const invalidOrder = newId();
    await currentClient()`
				insert into provisioning_orders (id,workspace_id,creator_actor_id,offer_id,offer_version,quote_price_minor,currency,quote_snapshot)
				values (${invalidOrder},${workspaceId},${ownerId},${offerId},1,1000,'USD','{}'::jsonb)
			`;
    const base = Date.now() - 60_000;
    const invalidOutboxes: string[] = [];
    const foreignOperationIds: string[] = [];
    const foreignOrderIds: string[] = [];
    for (let index = 0; index < 11; index += 1) {
      const foreignWorkspace =
        index % 2 === 0 ? workspaceId : secondWorkspaceId;
      const foreignTuple = await seedOrder({
        workspaceId: foreignWorkspace,
        noOutbox: true,
      });
      foreignOperationIds.push(foreignTuple.operationId);
      foreignOrderIds.push(foreignTuple.orderId);
      invalidOutboxes.push(
        await seedOutboxPointingAt({
          localOrderId: invalidOrder,
          foreignOperationId: foreignTuple.operationId,
          createdAt: new Date(base + index).toISOString(),
        }),
      );
    }
    const valid = await seedOrder({
      id: newId(),
      payload: undefined,
      createdAt: new Date(base + 1000).toISOString(),
    });
    const before = await currentDb()
      .select()
      .from(provisioningOutbox)
      .where(inArray(provisioningOutbox.eventId, invalidOutboxes));
    const beforeForeignOperations = await currentDb()
      .select()
      .from(provisioningOperations)
      .where(inArray(provisioningOperations.operationId, foreignOperationIds));
    const beforeForeignOrders = await currentDb()
      .select()
      .from(provisioningOrders)
      .where(inArray(provisioningOrders.id, foreignOrderIds));
    const beforeInvalidOrder = await currentDb()
      .select()
      .from(provisioningOrders)
      .where(eq(provisioningOrders.id, invalidOrder));
    const claimStore = runner ?? (await createRunner());
    const job = await claimStore.claimNext({
      workerId: "ordinary-native-worker",
      leaseMilliseconds: 30_000,
    });
    expect(job).toMatchObject({
      id: expect.any(String),
      orderId: valid.orderId,
      operationId: valid.operationId,
      kind: "payment.reserve",
    });
    if (!job)
      throw new Error("valid job behind invalid tuple prefix was not claimed");
    if (job?.kind !== "payment.reserve")
      throw new Error("reservation route was not claimed");
    await claimStore.recordPaymentReservation(job, {
      authorizationRef: "native-reservation-auth",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      evidenceRef: "native-reservation-evidence",
    });
    const [reservationOutbox] = await currentDb()
      .select()
      .from(provisioningOutbox)
      .where(eq(provisioningOutbox.eventId, valid.eventId));
    const nextOperationId = (
      reservationOutbox?.payload as Record<string, unknown> | undefined
    )?.nextOperationId;
    if (
      typeof nextOperationId !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        nextOperationId,
      ) ||
      nextOperationId.toLowerCase() === valid.operationId.toLowerCase()
    )
      throw new Error(
        "checkout reservation did not persist its distinct nextOperationId",
      );
    const submit = await claimStore.claimNext({
      workerId: "ordinary-native-supplier-worker",
      leaseMilliseconds: 30_000,
    });
    if (
      submit?.kind !== "supplier.submit" ||
      submit.operationId !== nextOperationId
    )
      throw new Error("reservation did not queue its ordinary supplier submit");
    await claimStore.recordSupplierOutcome(submit, {
      operationId: submit.operationId,
      status: "accepted",
      externalReference: "native-supplier-reference",
      sourceVersion: "10",
    });
    const [retryOutbox] = await currentDb()
      .select()
      .from(provisioningOutbox)
      .where(eq(provisioningOutbox.id, submit.id));
    const [retryOperation] = await currentDb()
      .select()
      .from(provisioningOperations)
      .where(eq(provisioningOperations.operationId, submit.operationId));
    expect(retryOutbox).toMatchObject({
      id: submit.id,
      eventId: submit.eventId,
      orderId: submit.orderId,
      workspaceId: submit.workspaceId,
      topic: "provisioning.supplier.lookup",
      status: "pending",
    });
    expect(retryOperation?.dispatchStatus).toBe("unknown");
    const after = await currentDb()
      .select()
      .from(provisioningOutbox)
      .where(inArray(provisioningOutbox.eventId, invalidOutboxes));
    expect(after).toEqual(before);
    expect(
      await currentDb()
        .select()
        .from(provisioningOperations)
        .where(
          inArray(provisioningOperations.operationId, foreignOperationIds),
        ),
    ).toEqual(beforeForeignOperations);
    expect(
      await currentDb()
        .select()
        .from(provisioningOrders)
        .where(inArray(provisioningOrders.id, foreignOrderIds)),
    ).toEqual(beforeForeignOrders);
    expect(
      await currentDb()
        .select()
        .from(provisioningOrders)
        .where(eq(provisioningOrders.id, invalidOrder)),
    ).toEqual(beforeInvalidOrder);
    const recreated = await createRunner();
    await expect(
      recreated.claimNext({
        workerId: "ordinary-native-worker-2",
        leaseMilliseconds: 30_000,
      }),
    ).resolves.toBeNull();
    expect(outbound).not.toHaveBeenCalled();
    await deferIntentionalFixtureRetry(
      submit,
      "invalid-prefix progress accepted supplier result",
    );
  });

  it("revalidates an Order tuple changed by a separately observed fixture lock race", async () => {
    const tuple = await seedOrder({
      createdAt: new Date(Date.now() - 5_000).toISOString(),
    });
    const foreign = await seedOrder({
      workspaceId: secondWorkspaceId,
      noOutbox: true,
    });
    const before = {
      order: await currentDb()
        .select()
        .from(provisioningOrders)
        .where(eq(provisioningOrders.id, tuple.orderId)),
      operation: await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, tuple.operationId)),
      outbox: await currentDb()
        .select()
        .from(provisioningOutbox)
        .where(eq(provisioningOutbox.eventId, tuple.eventId)),
      foreignOrder: await currentDb()
        .select()
        .from(provisioningOrders)
        .where(eq(provisioningOrders.id, foreign.orderId)),
      foreignOperation: await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, foreign.operationId)),
    };
    const beforeWhole = await snapshotProvisioningState();
    const blockerName = `ordinary-order-fixture-${randomUUID().slice(0, 8)}`;
    const blocker = makeOwnedClient(blockerName);
    const blockerPid = await trackOwnedBackend(blocker, blockerName);
    const servicePid = await trackOwnedBackend(
      currentClient(),
      serviceApplicationName,
    );
    let signalLocked!: () => void;
    let allowCorruption!: () => void;
    const locked = new Promise<void>((resolve) => {
      signalLocked = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      allowCorruption = resolve;
    });
    barrierReleases.add(allowCorruption);
    const fixtureTransaction = guardedSql(blocker).begin(async (tx) => {
      await tx`select id from provisioning_orders where id=${tuple.orderId} for update`;
      signalLocked();
      await gate;
      await tx`update provisioning_outbox set topic='provisioning.payment.capture_lookup' where event_id=${tuple.eventId}`;
    });
    ownedTasks.push(fixtureTransaction);
    await locked;
    const claimTask = (runner ?? (await createRunner())).claimNext({
      workerId: "ordinary-order-race-worker",
      leaseMilliseconds: 30_000,
    });
    ownedTasks.push(claimTask);
    try {
      await waitForBlockingQuery(
        serviceApplicationName,
        blockerPid,
        servicePid,
        "provisioning_orders",
      );
      allowCorruption();
      barrierReleases.delete(allowCorruption);
      await expect(claimTask).resolves.toBeNull();
      await fixtureTransaction;
      const expectedOutbox = [
        { ...before.outbox[0]!, topic: "provisioning.payment.capture_lookup" },
      ];
      expect(
        await currentDb()
          .select()
          .from(provisioningOrders)
          .where(eq(provisioningOrders.id, tuple.orderId)),
      ).toEqual(before.order);
      expect(
        await currentDb()
          .select()
          .from(provisioningOperations)
          .where(eq(provisioningOperations.operationId, tuple.operationId)),
      ).toEqual(before.operation);
      expect(
        await currentDb()
          .select()
          .from(provisioningOutbox)
          .where(eq(provisioningOutbox.eventId, tuple.eventId)),
      ).toEqual(expectedOutbox);
      expect(
        await currentDb()
          .select()
          .from(provisioningOrders)
          .where(eq(provisioningOrders.id, foreign.orderId)),
      ).toEqual(before.foreignOrder);
      expect(
        await currentDb()
          .select()
          .from(provisioningOperations)
          .where(eq(provisioningOperations.operationId, foreign.operationId)),
      ).toEqual(before.foreignOperation);
      const expectedWhole = {
        ...beforeWhole,
        outboxes: beforeWhole.outboxes.map((row) =>
          row.eventId === tuple.eventId
            ? { ...row, topic: "provisioning.payment.capture_lookup" }
            : row,
        ),
      };
      expect(await snapshotProvisioningState()).toEqual(expectedWhole);
    } finally {
      allowCorruption();
      barrierReleases.delete(allowCorruption);
      await drainWithin(
        [fixtureTransaction, claimTask],
        Math.min(workDeadline, Date.now() + 30_000),
        "Order fixture race",
      );
    }
  }, 30_000);

  it("waits behind the genuine Identity ownership transfer before rejecting stale service ownership", async () => {
    const tuple = await seedOrder({
      createdAt: new Date(Date.now() - 5_000).toISOString(),
    });
    const successorId = newId();
    await currentClient()`insert into users (id,email,clerk_user_id) values (${successorId},${`tuple-successor-${successorId}@example.invalid`},${`tuple-successor-${successorId}`})`;
    await currentClient()`insert into identity_memberships (id,workspace_id,user_id) values (${newId()},${workspaceId},${successorId})`;
    const actor = {
      userId: ownerId,
      clerkUserId: "ordinary-tuple-owner",
      sessionId: "ordinary-tuple-transfer",
    } as unknown as Actor;
    const transferApp = `ordinary-identity-transfer-${randomUUID().slice(0, 8)}`;
    const transferClient = makeOwnedClient(transferApp);
    const transferPid = await trackOwnedBackend(transferClient, transferApp);
    const transferDb = drizzle(guardedSql(transferClient), {
      schema,
    }) as unknown as AppDb;
    let signalWorkspaceLocked!: () => void;
    let allowTransferCommit!: () => void;
    const workspaceLocked = new Promise<void>((resolve) => {
      signalWorkspaceLocked = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      allowTransferCommit = resolve;
    });
    barrierReleases.add(allowTransferCommit);
    let signaled = false;
    const gatedTransferDb = new Proxy(transferDb, {
      get(target, property) {
        if (property === "transaction")
          return (callback: (tx: AppTx) => Promise<unknown>) =>
            transferDb.transaction(async (tx) => {
              const wrapped = new Proxy(tx, {
                get(txTarget, txProperty) {
                  const value = Reflect.get(
                    txTarget,
                    txProperty,
                    txTarget,
                  ) as unknown;
                  if (txProperty === "execute")
                    return async (...args: unknown[]) => {
                      const result = await Reflect.apply(
                        value as (...values: unknown[]) => unknown,
                        txTarget,
                        args,
                      );
                      if (!signaled) {
                        signaled = true;
                        signalWorkspaceLocked();
                        await gate;
                      }
                      return result;
                    };
                  return typeof value === "function"
                    ? value.bind(txTarget)
                    : value;
                },
              });
              return callback(wrapped as AppTx);
            });
        return Reflect.get(target, property);
      },
    }) as AppDb;
    const transferTask = transferOwnershipWithDb(
      gatedTransferDb,
      actor,
      workspaceId,
      successorId,
      1,
    );
    ownedTasks.push(transferTask);
    const claimStore = runner ?? (await createRunner());
    const servicePid = await trackOwnedBackend(
      currentClient(),
      serviceApplicationName,
    );
    let claimTask: Promise<unknown> | undefined;
    const bodyOutcome = await captureFixtureOutcome(async () => {
      await workspaceLocked;
      const before = {
        order: await currentDb()
          .select()
          .from(provisioningOrders)
          .where(eq(provisioningOrders.id, tuple.orderId)),
        operation: await currentDb()
          .select()
          .from(provisioningOperations)
          .where(eq(provisioningOperations.operationId, tuple.operationId)),
        outbox: await currentDb()
          .select()
          .from(provisioningOutbox)
          .where(eq(provisioningOutbox.eventId, tuple.eventId)),
      };
      claimTask = claimStore.claimNext({
        workerId: "ordinary-identity-race-worker",
        leaseMilliseconds: 30_000,
      });
      ownedTasks.push(claimTask);
      await waitForBlockingQuery(
        serviceApplicationName,
        transferPid,
        servicePid,
        "identity_workspaces",
      );
      allowTransferCommit();
      barrierReleases.delete(allowTransferCommit);
      await transferTask;
      await expect(claimTask).resolves.toBeNull();
      expect(
        await currentDb()
          .select()
          .from(provisioningOrders)
          .where(eq(provisioningOrders.id, tuple.orderId)),
      ).toEqual(before.order);
      expect(
        await currentDb()
          .select()
          .from(provisioningOperations)
          .where(eq(provisioningOperations.operationId, tuple.operationId)),
      ).toEqual(before.operation);
      expect(
        await currentDb()
          .select()
          .from(provisioningOutbox)
          .where(eq(provisioningOutbox.eventId, tuple.eventId)),
      ).toEqual(before.outbox);
    });
    const cleanupOutcome = await captureFixtureOutcome(async () => {
      allowTransferCommit();
      barrierReleases.delete(allowTransferCommit);
      await drainWithin(
        claimTask ? [claimTask, transferTask] : [transferTask],
        Math.min(workDeadline, Date.now() + 30_000),
        "Identity authorization race",
      );
      const [currentWorkspace] =
        await currentClient()`select owner_user_id,version from identity_workspaces where id=${workspaceId}`;
      if (currentWorkspace?.owner_user_id === successorId) {
        const successorActor = {
          userId: successorId,
          clerkUserId: `tuple-successor-${successorId}`,
          sessionId: "ordinary-tuple-transfer-restore",
        } as unknown as Actor;
        await transferOwnershipWithDb(
          currentDb() as unknown as AppDb,
          successorActor,
          workspaceId,
          ownerId,
          currentWorkspace.version,
        );
      }
      const [restoredWorkspace] =
        await currentClient()`select owner_user_id from identity_workspaces where id=${workspaceId}`;
      if (restoredWorkspace?.owner_user_id !== ownerId)
        throw new Error("Genuine Identity owner restoration did not complete");
      const freshPositive = await claimStore.claimNext({
        workerId: "ordinary-identity-restored-positive",
        leaseMilliseconds: 30_000,
      });
      if (
        freshPositive?.kind !== "payment.reserve" ||
        freshPositive.orderId !== tuple.orderId ||
        freshPositive.operationId !== tuple.operationId
      )
        throw new Error(
          "Restored owner did not regain ordinary positive claim eligibility",
        );
      await claimStore.recordPaymentReservation(freshPositive, {
        authorizationRef: "restored-owner-positive-auth",
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        evidenceRef: "restored-owner-positive-evidence",
      });
      const [reservationOutbox] = await currentDb()
        .select()
        .from(provisioningOutbox)
        .where(eq(provisioningOutbox.eventId, tuple.eventId));
      const nextOperationId = (
        reservationOutbox?.payload as Record<string, unknown> | undefined
      )?.nextOperationId;
      const submit = await claimStore.claimNext({
        workerId: "ordinary-identity-restored-followup",
        leaseMilliseconds: 30_000,
      });
      if (
        submit?.kind !== "supplier.submit" ||
        submit.operationId !== nextOperationId
      )
        throw new Error(
          "Restored owner positive result did not complete its paired supplier route",
        );
      await claimStore.recordSupplierOutcome(submit, {
        operationId: submit.operationId,
        status: "accepted",
        externalReference: "restored-owner-supplier-reference",
        sourceVersion: "10",
      });
      const [retryOutbox] = await currentDb()
        .select()
        .from(provisioningOutbox)
        .where(eq(provisioningOutbox.id, submit.id));
      const [retryOperation] = await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, submit.operationId));
      expect(retryOutbox).toMatchObject({
        id: submit.id,
        eventId: submit.eventId,
        orderId: submit.orderId,
        workspaceId: submit.workspaceId,
        topic: "provisioning.supplier.lookup",
        status: "pending",
      });
      expect(retryOperation?.dispatchStatus).toBe("unknown");
      await deferIntentionalFixtureRetry(
        submit,
        "restored Identity owner accepted supplier result",
      );
    });
    finishFixtureOutcome(bodyOutcome, cleanupOutcome);
  }, 30_000);

  it("rejects a foreign Event tuple while its row is locked without waiting for that row", async () => {
    const foreign = await seedOrder({
      workspaceId: secondWorkspaceId,
      kind: "submit",
      namespace: "supplier",
      topic: "provisioning.supplier.submit",
      noOutbox: true,
    });
    const local = await seedOrder({
      kind: "submit",
      namespace: "supplier",
      topic: "provisioning.supplier.submit",
      createdAt: new Date(Date.now() - 5_000).toISOString(),
    });
    const claimStore = runner ?? (await createRunner());
    const job = await claimStore.claimNext({
      workerId: "ordinary-event-lock-worker",
      leaseMilliseconds: 30_000,
    });
    if (
      job?.kind !== "supplier.submit" ||
      job.operationId !== local.operationId
    )
      throw new Error(
        "foreign Event lock control did not claim its local supplier tuple",
      );
    const eventId = `${local.operationId}:rejected`;
    await currentClient()`insert into provisioning_events (provider_namespace,event_id,payload_digest,sanitized_payload,operation_id,processing_status) values ('supplier',${eventId},'foreign-lock-digest','{}'::jsonb,${foreign.operationId},'processed')`;
    const [validOutbox] = await currentDb()
      .select()
      .from(provisioningOutbox)
      .where(eq(provisioningOutbox.id, job.id));
    expect(
      (validOutbox?.payload as Record<string, unknown> | undefined)
        ?.operationId,
    ).toBe(local.operationId);
    const before = {
      localOrder: await currentDb()
        .select()
        .from(provisioningOrders)
        .where(eq(provisioningOrders.id, local.orderId)),
      foreignOrder: await currentDb()
        .select()
        .from(provisioningOrders)
        .where(eq(provisioningOrders.id, foreign.orderId)),
      localOperation: await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, local.operationId)),
      foreignOperation: await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, foreign.operationId)),
      outbox: await currentDb()
        .select()
        .from(provisioningOutbox)
        .where(eq(provisioningOutbox.id, job.id)),
      event: await currentDb()
        .select()
        .from(provisioningEvents)
        .where(eq(provisioningEvents.eventId, eventId)),
    };
    const beforeWhole = await snapshotProvisioningState();
    const blockerName = `ordinary-event-blocker-${randomUUID().slice(0, 8)}`;
    const blocker = makeOwnedClient(blockerName);
    const blockerPid = await trackOwnedBackend(blocker, blockerName);
    let lockedEvent!: () => void;
    let releaseEvent!: () => void;
    const lockReady = new Promise<void>((resolve) => {
      lockedEvent = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseEvent = resolve;
    });
    barrierReleases.add(releaseEvent);
    const lockTask = guardedSql(blocker).begin(async (tx) => {
      await tx`select id from provisioning_events where provider_namespace='supplier' and event_id=${eventId} for update`;
      lockedEvent();
      await gate;
    });
    ownedTasks.push(lockTask);
    await lockReady;
    const servicePid = await trackOwnedBackend(
      currentClient(),
      serviceApplicationName,
    );
    const outcome = claimStore.recordSupplierOutcome(job, {
      operationId: local.operationId,
      status: "rejected",
    });
    ownedTasks.push(outcome);
    try {
      await expect(outcome).rejects.toThrow(
        "Supplier event identity is no longer valid",
      );
      await assertNotBlockedByOwnedPid(
        serviceApplicationName,
        blockerPid,
        servicePid,
        "provisioning_events",
      );
      expect(
        await currentDb()
          .select()
          .from(provisioningOrders)
          .where(eq(provisioningOrders.id, local.orderId)),
      ).toEqual(before.localOrder);
      expect(
        await currentDb()
          .select()
          .from(provisioningOrders)
          .where(eq(provisioningOrders.id, foreign.orderId)),
      ).toEqual(before.foreignOrder);
      expect(
        await currentDb()
          .select()
          .from(provisioningOperations)
          .where(eq(provisioningOperations.operationId, local.operationId)),
      ).toEqual(before.localOperation);
      expect(
        await currentDb()
          .select()
          .from(provisioningOperations)
          .where(eq(provisioningOperations.operationId, foreign.operationId)),
      ).toEqual(before.foreignOperation);
      expect(
        await currentDb()
          .select()
          .from(provisioningOutbox)
          .where(eq(provisioningOutbox.id, job.id)),
      ).toEqual(before.outbox);
      expect(
        await currentDb()
          .select()
          .from(provisioningEvents)
          .where(eq(provisioningEvents.eventId, eventId)),
      ).toEqual(before.event);
      expect(await snapshotProvisioningState()).toEqual(beforeWhole);
    } finally {
      releaseEvent();
      barrierReleases.delete(releaseEvent);
      await drainWithin(
        [lockTask, outcome],
        Math.min(workDeadline, Date.now() + 30_000),
        "foreign Event lock control",
      );
    }
  }, 30_000);

  it("denies a corrupted local tuple without waiting for its foreign operation lock", async () => {
    const foreign = await seedOrder({
      workspaceId: secondWorkspaceId,
      kind: "submit",
      namespace: "supplier",
      topic: "provisioning.supplier.submit",
      noOutbox: true,
    });
    const local = await seedOrder({
      kind: "submit",
      namespace: "supplier",
      topic: "provisioning.supplier.submit",
      createdAt: new Date(Date.now() - 5_000).toISOString(),
    });
    const claimStore = runner ?? (await createRunner());
    const job = await claimStore.claimNext({
      workerId: "ordinary-operation-lock-worker",
      leaseMilliseconds: 30_000,
    });
    if (
      job?.kind !== "supplier.submit" ||
      job.operationId !== local.operationId
    )
      throw new Error(
        "foreign operation lock control did not claim its local supplier tuple",
      );
    await currentClient()`update provisioning_outbox set payload=${JSON.stringify({ operationId: foreign.operationId })}::jsonb where id=${job.id}`;
    const before = {
      localOrder: await currentDb()
        .select()
        .from(provisioningOrders)
        .where(eq(provisioningOrders.id, local.orderId)),
      foreignOrder: await currentDb()
        .select()
        .from(provisioningOrders)
        .where(eq(provisioningOrders.id, foreign.orderId)),
      localOperation: await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, local.operationId)),
      foreignOperation: await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, foreign.operationId)),
      outbox: await currentDb()
        .select()
        .from(provisioningOutbox)
        .where(eq(provisioningOutbox.id, job.id)),
    };
    const beforeWhole = await snapshotProvisioningState();
    const blockerName = `ordinary-operation-blocker-${randomUUID().slice(0, 8)}`;
    const blocker = makeOwnedClient(blockerName);
    const blockerPid = await trackOwnedBackend(blocker, blockerName);
    let lockedOperation!: () => void;
    let releaseOperation!: () => void;
    const lockReady = new Promise<void>((resolve) => {
      lockedOperation = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseOperation = resolve;
    });
    barrierReleases.add(releaseOperation);
    const lockTask = guardedSql(blocker).begin(async (tx) => {
      await tx`select id from provisioning_operations where operation_id=${foreign.operationId} for update`;
      lockedOperation();
      await gate;
    });
    ownedTasks.push(lockTask);
    await lockReady;
    const servicePid = await trackOwnedBackend(
      currentClient(),
      serviceApplicationName,
    );
    const outcome = claimStore.recordSupplierOutcome(job, {
      operationId: local.operationId,
      status: "rejected",
    });
    ownedTasks.push(outcome);
    try {
      await expect(outcome).rejects.toThrow(
        "Provisioning job identity is no longer valid",
      );
      await assertNotBlockedByOwnedPid(
        serviceApplicationName,
        blockerPid,
        servicePid,
        "provisioning_operations",
      );
      expect(
        await currentDb()
          .select()
          .from(provisioningOrders)
          .where(eq(provisioningOrders.id, local.orderId)),
      ).toEqual(before.localOrder);
      expect(
        await currentDb()
          .select()
          .from(provisioningOrders)
          .where(eq(provisioningOrders.id, foreign.orderId)),
      ).toEqual(before.foreignOrder);
      expect(
        await currentDb()
          .select()
          .from(provisioningOperations)
          .where(eq(provisioningOperations.operationId, local.operationId)),
      ).toEqual(before.localOperation);
      expect(
        await currentDb()
          .select()
          .from(provisioningOperations)
          .where(eq(provisioningOperations.operationId, foreign.operationId)),
      ).toEqual(before.foreignOperation);
      expect(
        await currentDb()
          .select()
          .from(provisioningOutbox)
          .where(eq(provisioningOutbox.id, job.id)),
      ).toEqual(before.outbox);
      expect(await snapshotProvisioningState()).toEqual(beforeWhole);
    } finally {
      releaseOperation();
      barrierReleases.delete(releaseOperation);
      await drainWithin(
        [lockTask, outcome],
        Math.min(workDeadline, Date.now() + 30_000),
        "foreign operation lock control",
      );
    }
  }, 30_000);

  it("rejects a forged foreign outbox locator before waiting for its row lock", async () => {
    const local = await seedOrder({ noOutbox: true });
    const foreign = await seedOrder({
      workspaceId: secondWorkspaceId,
      createdAt: new Date(Date.now() - 5_000).toISOString(),
    });
    const claimStore = runner ?? (await createRunner());
    const claimed = await claimStore.claimNext({
      workerId: "ordinary-outbox-lock-worker",
      leaseMilliseconds: 30_000,
    });
    if (
      claimed?.kind !== "payment.reserve" ||
      claimed.operationId !== foreign.operationId
    )
      throw new Error(
        "foreign outbox lock control did not claim its genuine foreign job",
      );
    const beforeWhole = await snapshotProvisioningState();
    const blockerName = `ordinary-outbox-blocker-${randomUUID().slice(0, 8)}`;
    const blocker = makeOwnedClient(blockerName);
    const blockerPid = await trackOwnedBackend(blocker, blockerName);
    let lockedOutbox!: () => void;
    let releaseOutbox!: () => void;
    const lockReady = new Promise<void>((resolve) => {
      lockedOutbox = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      releaseOutbox = resolve;
    });
    barrierReleases.add(releaseOutbox);
    const lockTask = guardedSql(blocker).begin(async (tx) => {
      await tx`select id from provisioning_outbox where id=${claimed.id} for update`;
      lockedOutbox();
      await gate;
    });
    ownedTasks.push(lockTask);
    await lockReady;
    const servicePid = await trackOwnedBackend(
      currentClient(),
      serviceApplicationName,
    );
    const forged = { ...claimed, operationId: local.operationId };
    const outcome = claimStore.recordPaymentReservation(forged as never, {
      authorizationRef: "forged-outbox-auth",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      evidenceRef: "forged-outbox-evidence",
    });
    ownedTasks.push(outcome);
    try {
      await expect(outcome).rejects.toThrow(
        "Provisioning job identity is no longer valid",
      );
      await assertNotBlockedByOwnedPid(
        serviceApplicationName,
        blockerPid,
        servicePid,
        "provisioning_outbox",
      );
      expect(
        (
          await currentDb()
            .select()
            .from(provisioningOrders)
            .where(eq(provisioningOrders.id, local.orderId))
        )[0]?.id,
      ).toBe(local.orderId);
      expect(
        (
          await currentDb()
            .select()
            .from(provisioningOperations)
            .where(eq(provisioningOperations.operationId, local.operationId))
        )[0]?.dispatchStatus,
      ).toBe("queued");
      expect(
        (
          await currentDb()
            .select()
            .from(provisioningOutbox)
            .where(eq(provisioningOutbox.id, claimed.id))
        )[0]?.status,
      ).toBe("leased");
      expect(await snapshotProvisioningState()).toEqual(beforeWhole);
    } finally {
      releaseOutbox();
      barrierReleases.delete(releaseOutbox);
      await drainWithin(
        [lockTask, outcome],
        Math.min(workDeadline, Date.now() + 30_000),
        "foreign outbox lock control",
      );
    }
  }, 30_000);

  it.each([
    [
      "payment lookup",
      "provisioning.payment.lookup",
      "checkout",
      "purchase-payment",
      "payment.lookup",
    ],
    [
      "payment cancellation",
      "provisioning.payment.cancel_or_refund",
      "refund",
      "purchase-payment",
      "payment.cancel_or_refund",
    ],
    [
      "payment cancellation lookup",
      "provisioning.payment.cancel_lookup",
      "refund",
      "purchase-payment",
      "payment.cancel_lookup",
    ],
    [
      "payment capture",
      "provisioning.payment.capture",
      "handoff",
      "purchase-payment",
      "payment.capture",
    ],
    [
      "supplier lookup",
      "provisioning.supplier.lookup",
      "submit",
      "supplier",
      "supplier.lookup",
    ],
    [
      "supplier submission",
      "provisioning.supplier.submit",
      "submit",
      "supplier",
      "supplier.submit",
    ],
    [
      "supplier cancellation",
      "provisioning.supplier.cancel",
      "cancel",
      "supplier",
      "supplier.cancel",
    ],
  ] as const)(
    "claims the valid %s route and records its success result through the genuine store",
    async (label, topic, kind, namespace, expectedKind) => {
      const routeOrderId = newId();
      const routeOperationId = newId();
      const payload: Record<string, unknown> = {
        orderId: routeOrderId,
        operationId: routeOperationId,
      };
      if (topic === "provisioning.payment.lookup")
        payload.nextOperationId = newId();
      const isCapture = topic === "provisioning.payment.capture";
      if (isCapture) {
        payload.supplierEvidenceRef = "synthetic-delivery-evidence";
        payload.supplierEvidenceId = newId();
      }
      const tuple = await seedOrder({
        id: routeOrderId,
        operationId: routeOperationId,
        kind,
        namespace,
        topic,
        payload,
        billingAuthorizationRef:
          isCapture || kind === "submit" || kind === "refund"
            ? `auth-${label}`
            : null,
        externalReference: kind === "cancel" ? `supplier-ref-${label}` : null,
      });
      if (isCapture) {
        await currentClient()`
					update provisioning_orders set fulfillment_state='fulfilled'
					where id=${tuple.orderId}
				`;
        await currentClient()`
					insert into provisioning_units
					(supplier_id,external_unit_id,offer_id,platform,state,source_evidence_ref,origin_workspace_id,origin_order_id)
					values ('ordinary-tuple-supplier',${`unit-${label}`},${offerId},'tiktok','delivered','synthetic-delivery-evidence',${workspaceId},${tuple.orderId})
				`;
      }
      const claimStore = runner ?? (await createRunner());
      const job = await claimStore.claimNext({
        workerId: `route-worker-${label}`.slice(0, 128),
        leaseMilliseconds: 30_000,
      });
      if (
        !job ||
        job.kind !== expectedKind ||
        job.operationId !== tuple.operationId
      )
        throw new Error(`valid ${label} route was not claimed`);
      if (job.kind === "payment.lookup") {
        await claimStore.recordPaymentReservation(job, {
          authorizationRef: `route-auth-${label}`,
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
          evidenceRef: `route-evidence-${label}`,
        });
        if (job.kind === "payment.lookup") {
          const submit = await claimStore.claimNext({
            workerId: `route-followup-${label}`.slice(0, 128),
            leaseMilliseconds: 30_000,
          });
          if (
            submit?.kind !== "supplier.submit" ||
            submit.orderId !== tuple.orderId
          )
            throw new Error(
              "payment lookup success did not produce its paired supplier submit",
            );
          await claimStore.recordSupplierOutcome(submit, {
            operationId: submit.operationId,
            status: "delivered",
            externalReference: `route-followup-supplier-${label}`,
            sourceVersion: "10",
            unitId: `route-followup-unit-${label}`,
            platform: "tiktok",
            evidenceRef: `route-followup-evidence-${label}`,
          });
          const capture = await claimStore.claimNext({
            workerId: `route-capture-${label}`.slice(0, 128),
            leaseMilliseconds: 30_000,
          });
          if (
            capture?.kind !== "payment.capture" ||
            capture.orderId !== tuple.orderId
          )
            throw new Error(
              "supplier delivery did not produce its paired payment capture",
            );
          await claimStore.recordPaymentCapture(capture, {
            status: "confirmed",
            evidenceRef: `route-capture-evidence-${label}`,
          });
        }
      } else if (
        job.kind === "payment.cancel_or_refund" ||
        job.kind === "payment.cancel_lookup"
      ) {
        await claimStore.recordPaymentCancellation(job, {
          status: "confirmed",
          paymentState: "failed",
          evidenceRef: `route-evidence-${label}`,
        });
      } else if (job.kind === "payment.capture") {
        await claimStore.recordPaymentCapture(job, {
          status: "confirmed",
          evidenceRef: `route-capture-${label}`,
        });
      } else {
        const supplierDelivery =
          job.kind === "supplier.submit" || job.kind === "supplier.lookup";
        await claimStore.recordSupplierOutcome(job, {
          operationId: job.operationId,
          status: supplierDelivery ? "delivered" : "cancelled",
          externalReference: `route-supplier-${label}`,
          sourceVersion: "10",
          ...(supplierDelivery
            ? {
                unitId: `route-unit-${label}`,
                platform: "tiktok",
                evidenceRef: `route-evidence-${label}`,
              }
            : {}),
        });
        if (supplierDelivery) {
          const capture = await claimStore.claimNext({
            workerId: `route-capture-${label}`.slice(0, 128),
            leaseMilliseconds: 30_000,
          });
          if (
            capture?.kind !== "payment.capture" ||
            capture.orderId !== tuple.orderId
          )
            throw new Error(
              "supplier delivery did not produce its paired payment capture",
            );
          await claimStore.recordPaymentCapture(capture, {
            status: "confirmed",
            evidenceRef: `route-capture-evidence-${label}`,
          });
        }
      }
      const [outbox] = await currentDb()
        .select()
        .from(provisioningOutbox)
        .where(eq(provisioningOutbox.id, job.id));
      const [operation] = await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, tuple.operationId));
      expect(outbox?.status).toBe("delivered");
      expect(operation?.dispatchStatus).toBe("confirmed");
      expect(outbound).not.toHaveBeenCalled();
    },
  );

  it("uses the guarded definite-failure reservation result path", async () => {
    const tuple = await seedOrder({
      createdAt: new Date(Date.now() - 5_000).toISOString(),
    });
    const claimStore = runner ?? (await createRunner());
    const job = await claimStore.claimNext({
      workerId: "ordinary-definite-failure",
      leaseMilliseconds: 30_000,
    });
    if (
      job?.kind !== "payment.reserve" ||
      job.operationId !== tuple.operationId
    )
      throw new Error("definite-failure reservation was not claimed");
    await claimStore.markDefiniteFailure(job, "payment_rejected");
    const [order] = await currentDb()
      .select()
      .from(provisioningOrders)
      .where(eq(provisioningOrders.id, tuple.orderId));
    const [operation] = await currentDb()
      .select()
      .from(provisioningOperations)
      .where(eq(provisioningOperations.operationId, tuple.operationId));
    const [outbox] = await currentDb()
      .select()
      .from(provisioningOutbox)
      .where(eq(provisioningOutbox.eventId, tuple.eventId));
    expect(order).toMatchObject({
      id: tuple.orderId,
      workspaceId: tuple.workspaceId,
      fulfillment: "rejected",
      payment: "failed",
      recovery: "clear",
    });
    expect(operation?.dispatchStatus).toBe("failed");
    expect(outbox).toMatchObject({
      eventId: tuple.eventId,
      orderId: tuple.orderId,
      workspaceId: tuple.workspaceId,
      status: "delivered",
    });
  });

  it("keeps the dedicated capture_lookup transition outside ordinary claim discovery", async () => {
    const orderId = newId();
    const operationId = newId();
    const evidenceId = newId();
    const tuple = await seedOrder({
      id: orderId,
      operationId,
      kind: "handoff",
      namespace: "purchase-payment",
      topic: "provisioning.payment.capture",
      billingAuthorizationRef: "capture-lookup-auth",
      payload: {
        orderId,
        operationId,
        supplierEvidenceRef: "capture-lookup-evidence",
        supplierEvidenceId: evidenceId,
      },
      createdAt: new Date(Date.now() - 5_000).toISOString(),
    });
    await currentClient()`update provisioning_orders set fulfillment_state='fulfilled' where id=${tuple.orderId}`;
    await currentClient()`insert into provisioning_units (supplier_id,external_unit_id,offer_id,platform,state,source_evidence_ref,origin_workspace_id,origin_order_id) values ('ordinary-tuple-supplier',${`capture-lookup-unit-${evidenceId}`},${offerId},'tiktok','delivered','capture-lookup-evidence',${workspaceId},${tuple.orderId})`;
    const claimStore = runner ?? (await createRunner());
    const job = await claimStore.claimNext({
      workerId: "ordinary-capture-lookup-worker",
      leaseMilliseconds: 30_000,
    });
    if (
      job?.kind !== "payment.capture" ||
      job.operationId !== tuple.operationId
    )
      throw new Error(
        "ordinary capture was not claimed before lookup exclusion check",
      );
    await claimStore.recordPaymentCapture(job, { status: "unknown" });
    await makeRetryDue(tuple.eventId);
    const before = {
      order: await currentDb()
        .select()
        .from(provisioningOrders)
        .where(eq(provisioningOrders.id, tuple.orderId)),
      operation: await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, tuple.operationId)),
      outbox: await currentDb()
        .select()
        .from(provisioningOutbox)
        .where(eq(provisioningOutbox.eventId, tuple.eventId)),
    };
    expect(before.outbox[0]?.topic).toBe("provisioning.payment.capture_lookup");
    await expect(
      claimStore.claimNext({
        workerId: "ordinary-capture-lookup-must-skip",
        leaseMilliseconds: 30_000,
      }),
    ).resolves.toBeNull();
    expect(
      await currentDb()
        .select()
        .from(provisioningOrders)
        .where(eq(provisioningOrders.id, tuple.orderId)),
    ).toEqual(before.order);
    expect(
      await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, tuple.operationId)),
    ).toEqual(before.operation);
    expect(
      await currentDb()
        .select()
        .from(provisioningOutbox)
        .where(eq(provisioningOutbox.eventId, tuple.eventId)),
    ).toEqual(before.outbox);
  });

  it("preserves same-operation supplier repeat, stale-version, higher-version, and digest-quarantine behavior", async () => {
    const tuple = await seedOrder({
      kind: "submit",
      namespace: "supplier",
      topic: "provisioning.supplier.lookup",
      externalReference: "native-supplier-reference",
      createdAt: new Date(Date.now() - 5_000).toISOString(),
    });
    await currentClient()`update provisioning_operations set dispatch_status='unknown' where operation_id=${tuple.operationId}`;
    const claimStore = runner ?? (await createRunner());
    const claimLookup = async () => {
      await makeRetryDue(tuple.eventId);
      await currentClient()`update provisioning_operations set dispatch_status='unknown',lease_owner=null,lease_until=null where operation_id=${tuple.operationId}`;
      const job = await claimStore.claimNext({
        workerId: "ordinary-supplier-control",
        leaseMilliseconds: 30_000,
      });
      if (
        job?.kind !== "supplier.lookup" ||
        job.operationId !== tuple.operationId
      )
        throw new Error(
          "same-operation supplier lookup control was not claimed",
        );
      return job;
    };
    const first = await claimLookup();
    const version10 = {
      operationId: tuple.operationId,
      status: "accepted" as const,
      externalReference: "native-supplier-reference",
      sourceVersion: "10",
    };
    await claimStore.recordSupplierOutcome(first, version10);
    const event10Id = `${tuple.operationId}:10`;
    const [version10Event] = await currentDb()
      .select()
      .from(provisioningEvents)
      .where(eq(provisioningEvents.eventId, event10Id));
    expect(version10Event?.operationId).toBe(tuple.operationId);
    expect(version10Event?.processingStatus).toBe("processed");
    const duplicate = await claimLookup();
    await claimStore.recordSupplierOutcome(duplicate, version10);
    expect(
      (
        await currentDb()
          .select()
          .from(provisioningEvents)
          .where(eq(provisioningEvents.eventId, event10Id))
      )[0]?.processingStatus,
    ).toBe("processed");
    const stale = await claimLookup();
    await claimStore.recordSupplierOutcome(stale, {
      ...version10,
      sourceVersion: "9",
    });
    expect(
      (
        await currentDb()
          .select()
          .from(provisioningEvents)
          .where(eq(provisioningEvents.eventId, `${tuple.operationId}:9`))
      )[0]?.processingStatus,
    ).toBe("quarantined");
    const higher = await claimLookup();
    await claimStore.recordSupplierOutcome(higher, {
      ...version10,
      sourceVersion: "12",
    });
    expect(
      (
        await currentDb()
          .select()
          .from(provisioningEvents)
          .where(eq(provisioningEvents.eventId, `${tuple.operationId}:12`))
      )[0]?.processingStatus,
    ).toBe("processed");
    const conflict = await claimLookup();
    await claimStore.recordSupplierOutcome(conflict, {
      ...version10,
      sourceVersion: "12",
      status: "rejected",
    });
    const [quarantined] = await currentDb()
      .select()
      .from(provisioningEvents)
      .where(eq(provisioningEvents.eventId, `${tuple.operationId}:12`));
    expect(quarantined?.operationId).toBe(tuple.operationId);
    expect(quarantined?.processingStatus).toBe("quarantined");
    const [retryOutbox] = await currentDb()
      .select()
      .from(provisioningOutbox)
      .where(eq(provisioningOutbox.id, conflict.id));
    const [retryOperation] = await currentDb()
      .select()
      .from(provisioningOperations)
      .where(eq(provisioningOperations.operationId, conflict.operationId));
    expect(retryOutbox).toMatchObject({
      id: conflict.id,
      eventId: conflict.eventId,
      orderId: conflict.orderId,
      workspaceId: conflict.workspaceId,
      topic: "provisioning.supplier.lookup",
      status: "pending",
    });
    expect(retryOperation?.dispatchStatus).toBe("unknown");
    expect(outbound).not.toHaveBeenCalled();
    await deferIntentionalFixtureRetry(
      conflict,
      "supplier digest conflict quarantine retry",
    );
  });

  it("claims and finishes at MAX-1 while leaving every unincrementable MAX counter unchanged", async () => {
    const base = Date.now() - 30_000;
    const nearLimit = await seedOrder({
      createdAt: new Date(base).toISOString(),
    });
    await currentClient()`update provisioning_operations set fence_version=2147483646 where operation_id=${nearLimit.operationId}`;
    const invalid: Array<{
      orderId: string;
      operationId: string;
      eventId: string;
      dimension: string;
    }> = [];
    for (const dimension of [
      "fence",
      "operation attempts",
      "outbox attempts",
    ]) {
      const tuple = await seedOrder({
        createdAt: new Date(base + 1).toISOString(),
      });
      if (dimension === "fence")
        await currentClient()`update provisioning_operations set fence_version=2147483647 where operation_id=${tuple.operationId}`;
      if (dimension === "operation attempts")
        await currentClient()`update provisioning_operations set attempts=2147483647 where operation_id=${tuple.operationId}`;
      if (dimension === "outbox attempts")
        await currentClient()`update provisioning_outbox set attempts=2147483647 where event_id=${tuple.eventId}`;
      invalid.push({ ...tuple, dimension });
    }
    const invalidOutboxBefore = await currentDb()
      .select()
      .from(provisioningOutbox)
      .where(
        inArray(
          provisioningOutbox.eventId,
          invalid.map((tuple) => tuple.eventId),
        ),
      );
    const invalidOperationsBefore = await currentDb()
      .select()
      .from(provisioningOperations)
      .where(
        inArray(
          provisioningOperations.operationId,
          invalid.map((tuple) => tuple.operationId),
        ),
      );
    const claimStore = runner ?? (await createRunner());
    const job = await claimStore.claimNext({
      workerId: "ordinary-counter-boundary",
      leaseMilliseconds: 30_000,
    });
    if (
      job?.kind !== "payment.reserve" ||
      job.operationId !== nearLimit.operationId
    )
      throw new Error(
        "MAX-1 candidate was not claimed ahead of unincrementable rows",
      );
    expect(job.fenceVersion).toBe(2_147_483_647);
    await claimStore.recordPaymentReservation(job, {
      authorizationRef: "native-max-fence-auth",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      evidenceRef: "native-max-fence-evidence",
    });
    const [reservationOutbox] = await currentDb()
      .select()
      .from(provisioningOutbox)
      .where(eq(provisioningOutbox.eventId, nearLimit.eventId));
    const nextOperationId = (
      reservationOutbox?.payload as Record<string, unknown> | undefined
    )?.nextOperationId;
    const submit = await claimStore.claimNext({
      workerId: "ordinary-max-boundary-followup",
      leaseMilliseconds: 30_000,
    });
    if (
      submit?.kind !== "supplier.submit" ||
      submit.operationId !== nextOperationId
    )
      throw new Error(
        "MAX fence result did not create its paired supplier route",
      );
    await claimStore.recordSupplierOutcome(submit, {
      operationId: submit.operationId,
      status: "accepted",
      externalReference: "native-max-supplier",
      sourceVersion: "10",
    });
    const [finished] = await currentDb()
      .select()
      .from(provisioningOperations)
      .where(eq(provisioningOperations.operationId, nearLimit.operationId));
    expect(finished?.fenceVersion).toBe(2_147_483_647);
    expect(finished?.dispatchStatus).toBe("confirmed");
    expect(
      await currentDb()
        .select()
        .from(provisioningOutbox)
        .where(
          inArray(
            provisioningOutbox.eventId,
            invalid.map((tuple) => tuple.eventId),
          ),
        ),
    ).toEqual(invalidOutboxBefore);
    expect(
      await currentDb()
        .select()
        .from(provisioningOperations)
        .where(
          inArray(
            provisioningOperations.operationId,
            invalid.map((tuple) => tuple.operationId),
          ),
        ),
    ).toEqual(invalidOperationsBefore);
    const [retryOutbox] = await currentDb()
      .select()
      .from(provisioningOutbox)
      .where(eq(provisioningOutbox.id, submit.id));
    const [retryOperation] = await currentDb()
      .select()
      .from(provisioningOperations)
      .where(eq(provisioningOperations.operationId, submit.operationId));
    expect(retryOutbox).toMatchObject({
      id: submit.id,
      eventId: submit.eventId,
      orderId: submit.orderId,
      workspaceId: submit.workspaceId,
      topic: "provisioning.supplier.lookup",
      status: "pending",
    });
    expect(retryOperation?.dispatchStatus).toBe("unknown");
    await deferIntentionalFixtureRetry(
      submit,
      "MAX-1 boundary accepted supplier result",
    );
  });

  it.each([
    ["null JSON", null, undefined, undefined, undefined],
    ["primitive JSON", 7, undefined, undefined, undefined],
    ["missing operationId", {}, undefined, undefined, undefined],
    [
      "non-string operationId",
      { operationId: 7 },
      undefined,
      undefined,
      undefined,
    ],
    [
      "malformed UUID text",
      { operationId: "not-a-uuid" },
      undefined,
      undefined,
      undefined,
    ],
    [
      "nonexistent operation",
      (orderId: string, _operationId: string) => ({
        orderId,
        operationId: newId(),
        nextOperationId: newId(),
      }),
      undefined,
      undefined,
      undefined,
    ],
    [
      "conflicting optional orderId",
      (orderId: string, operationId: string) => ({
        orderId: newId(),
        operationId,
        nextOperationId: newId(),
      }),
      undefined,
      undefined,
      undefined,
    ],
    [
      "null optional orderId",
      (orderId: string, operationId: string) => ({
        orderId: null,
        operationId,
        nextOperationId: newId(),
      }),
      undefined,
      undefined,
      undefined,
    ],
    ["wrong operation kind", undefined, "refund", undefined, undefined],
    ["wrong namespace", undefined, undefined, "supplier", undefined],
    ["unsupported generation", undefined, undefined, undefined, 2],
  ] as const)(
    "skips malformed or mismatched tuple: %s",
    async (_label, payloadValue, kind, namespace, generation) => {
      const tuple = await seedOrder({
        createdAt: new Date(Date.now() - 10_000).toISOString(),
        kind: kind as string | undefined,
        namespace: namespace as string | undefined,
        payload: typeof payloadValue === "function" ? undefined : payloadValue,
      });
      if (generation !== undefined)
        await currentClient()`update provisioning_operations set generation=${generation} where operation_id=${tuple.operationId}`;
      if (typeof payloadValue === "function") {
        const [row] = await currentDb()
          .select()
          .from(provisioningOutbox)
          .where(eq(provisioningOutbox.eventId, tuple.eventId));
        await currentClient()`update provisioning_outbox set payload=${JSON.stringify(payloadValue(tuple.orderId, tuple.operationId))}::jsonb where id=${row!.id}`;
      }
      const [beforeOrder] = await currentDb()
        .select()
        .from(provisioningOrders)
        .where(eq(provisioningOrders.id, tuple.orderId));
      const [beforeOperation] = await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, tuple.operationId));
      const [beforeOutbox] = await currentDb()
        .select()
        .from(provisioningOutbox)
        .where(eq(provisioningOutbox.eventId, tuple.eventId));
      const wholeBefore = await snapshotProvisioningState();
      const result = await (runner ?? (await createRunner())).claimNext({
        workerId: `malformed-${_label}`.slice(0, 128),
        leaseMilliseconds: 30_000,
      });
      expect(result?.id).not.toBe(beforeOutbox?.id);
      expect(
        await currentDb()
          .select()
          .from(provisioningOrders)
          .where(eq(provisioningOrders.id, tuple.orderId)),
      ).toEqual([beforeOrder]);
      expect(
        await currentDb()
          .select()
          .from(provisioningOperations)
          .where(eq(provisioningOperations.operationId, tuple.operationId)),
      ).toEqual([beforeOperation]);
      expect(
        await currentDb()
          .select()
          .from(provisioningOutbox)
          .where(eq(provisioningOutbox.eventId, tuple.eventId)),
      ).toEqual([beforeOutbox]);
      expect(await snapshotProvisioningState()).toEqual(wholeBefore);
    },
  );

  it.each([
    [
      "capture evidence prerequisites",
      "provisioning.payment.capture",
      "handoff",
      "purchase-payment",
      null,
      {},
    ],
    [
      "supplier submit offer and authorization prerequisites",
      "provisioning.supplier.submit",
      "submit",
      "supplier",
      null,
      {},
    ],
    [
      "supplier cancel external reference prerequisite",
      "provisioning.supplier.cancel",
      "cancel",
      "supplier",
      null,
      undefined,
    ],
  ] as const)(
    "skips missing route mapping prerequisite: %s",
    async (_label, topic, kind, namespace, billingAuthorizationRef, quoteSnapshot) => {
      const tuple = await seedOrder({
        topic,
        kind,
        namespace,
        billingAuthorizationRef,
        quoteSnapshot: quoteSnapshot ?? undefined,
        createdAt: new Date(Date.now() - 5_000).toISOString(),
      });
      const [beforeOrder] = await currentDb()
        .select()
        .from(provisioningOrders)
        .where(eq(provisioningOrders.id, tuple.orderId));
      const [beforeOperation] = await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, tuple.operationId));
      const [beforeOutbox] = await currentDb()
        .select()
        .from(provisioningOutbox)
        .where(eq(provisioningOutbox.eventId, tuple.eventId));
      const wholeBefore = await snapshotProvisioningState();
      const result = await (runner ?? (await createRunner())).claimNext({
        workerId: `map-prerequisite-${_label}`.slice(0, 128),
        leaseMilliseconds: 30_000,
      });
      expect(result?.id).not.toBe(beforeOutbox?.id);
      expect(
        await currentDb()
          .select()
          .from(provisioningOrders)
          .where(eq(provisioningOrders.id, tuple.orderId)),
      ).toEqual([beforeOrder]);
      expect(
        await currentDb()
          .select()
          .from(provisioningOperations)
          .where(eq(provisioningOperations.operationId, tuple.operationId)),
      ).toEqual([beforeOperation]);
      expect(
        await currentDb()
          .select()
          .from(provisioningOutbox)
          .where(eq(provisioningOutbox.eventId, tuple.eventId)),
      ).toEqual([beforeOutbox]);
      expect(await snapshotProvisioningState()).toEqual(wholeBefore);
    },
  );

  it("rejects stale result locators, family, fence and derived variants without mutation, then rolls back partial success", async () => {
    const tuple = await seedOrder({
      createdAt: new Date(Date.now() - 5_000).toISOString(),
    });
    const claimStore = runner ?? (await createRunner());
    const job = await claimStore.claimNext({
      workerId: "ordinary-result-fence",
      leaseMilliseconds: 30_000,
    });
    if (
      job?.kind !== "payment.reserve" ||
      job.operationId !== tuple.operationId
    )
      throw new Error("result-fencing target was not claimed");
    const rows = async () => ({
      order: await currentDb()
        .select()
        .from(provisioningOrders)
        .where(eq(provisioningOrders.id, tuple.orderId)),
      operation: await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, tuple.operationId)),
      outbox: await currentDb()
        .select()
        .from(provisioningOutbox)
        .where(eq(provisioningOutbox.eventId, tuple.eventId)),
      events: await currentDb()
        .select()
        .from(provisioningEvents)
        .where(eq(provisioningEvents.operationId, tuple.operationId)),
    });
    const baseline = await rows();
    const wholeBaseline = await snapshotProvisioningState();
    const result = {
      authorizationRef: "rollback-auth",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      evidenceRef: "rollback-evidence",
    };
    const identityError = "Provisioning job identity is no longer valid";
    const membershipError = "Resource not found.";
    const supersededError = "Provisioning job lease has been superseded";
    const malformed: Array<{ job: unknown; message: string }> = [
      { job: { ...job, id: "not-a-uuid" }, message: identityError },
      {
        job: { ...job, workspaceId: secondWorkspaceId },
        message: identityError,
      },
      { job: { ...job, orderId: newId() }, message: identityError },
      { job: { ...job, initiatorUserId: newId() }, message: membershipError },
      { job: { ...job, operationId: newId() }, message: identityError },
      { job: { ...job, eventId: newId() }, message: identityError },
      {
        job: { ...job, kind: "payment.cancel_or_refund" },
        message: identityError,
      },
      {
        job: { ...job, fenceVersion: job.fenceVersion + 1 },
        message: supersededError,
      },
      { job: { ...job, leaseOwner: "" }, message: identityError },
      { job: { ...job, leaseOwner: "x".repeat(129) }, message: identityError },
      { job: { ...job, fenceVersion: 0 }, message: identityError },
      {
        job: { ...job, amountMinor: job.amountMinor + 1 },
        message: supersededError,
      },
      { job: { ...job, currency: "EUR" }, message: supersededError },
    ];
    for (const variant of malformed) {
      await expect(
        claimStore.recordPaymentReservation(variant.job as never, result),
      ).rejects.toThrow(variant.message);
      expect(await rows()).toEqual(baseline);
      expect(await snapshotProvisioningState()).toEqual(wholeBaseline);
    }
    const persistedMutations = [
      {
        table: "provisioning_operations",
        column: "lease_owner",
        set: "foreign-worker",
      },
      {
        table: "provisioning_operations",
        column: "dispatch_status",
        set: "unknown",
      },
      {
        table: "provisioning_outbox",
        column: "lease_owner",
        set: "foreign-worker",
      },
      { table: "provisioning_outbox", column: "status", set: "pending" },
    ] as const;
    for (const mutation of persistedMutations) {
      if (mutation.table === "provisioning_operations")
        await currentClient().unsafe(
          `update ${mutation.table} set ${mutation.column}='${mutation.set}' where operation_id='${tuple.operationId}'`,
        );
      else
        await currentClient().unsafe(
          `update ${mutation.table} set ${mutation.column}='${mutation.set}' where event_id='${tuple.eventId}'`,
        );
      const changedBaseline = await rows();
      const changedWholeBaseline = await snapshotProvisioningState();
      await expect(
        claimStore.recordPaymentReservation(job, result),
      ).rejects.toThrow(supersededError);
      expect(await rows()).toEqual(changedBaseline);
      expect(await snapshotProvisioningState()).toEqual(changedWholeBaseline);
      if (mutation.table === "provisioning_operations") {
        if (mutation.column === "lease_owner")
          await currentClient()`update provisioning_operations set lease_owner=${job.leaseOwner} where operation_id=${tuple.operationId}`;
        else
          await currentClient()`update provisioning_operations set dispatch_status='dispatching' where operation_id=${tuple.operationId}`;
      } else {
        if (mutation.column === "lease_owner")
          await currentClient()`update provisioning_outbox set lease_owner=${job.leaseOwner} where event_id=${tuple.eventId}`;
        else
          await currentClient()`update provisioning_outbox set status='leased' where event_id=${tuple.eventId}`;
      }
    }
    await currentClient().unsafe(
      `create function tuple_force_order_rollback() returns trigger language plpgsql as $$ begin raise exception 'tuple rollback sentinel'; end $$`,
    );
    await currentClient().unsafe(
      `create trigger tuple_force_order_rollback before update on provisioning_orders for each row execute function tuple_force_order_rollback()`,
    );
    try {
      let rollbackError: unknown;
      try {
        await claimStore.recordPaymentReservation(job, result);
      } catch (error) {
        rollbackError = error;
      }
      expect(rollbackError).toBeInstanceOf(Error);
      const driverCause = (
        rollbackError as { cause?: { code?: string; message?: string } }
      ).cause;
      expect(driverCause?.code).toBe("P0001");
      expect(driverCause?.message).toBe("tuple rollback sentinel");
    } finally {
      await currentClient().unsafe(
        "drop trigger if exists tuple_force_order_rollback on provisioning_orders",
      );
      await currentClient().unsafe(
        "drop function if exists tuple_force_order_rollback()",
      );
    }
    expect(await rows()).toEqual(baseline);
    expect(await snapshotProvisioningState()).toEqual(wholeBaseline);
  });

  it.each([
    ["same-workspace event", "same" as const, "match" as const],
    ["same-workspace conflicting event", "same" as const, "different" as const],
    ["cross-workspace event", "cross" as const, "match" as const],
    [
      "cross-workspace conflicting event",
      "cross" as const,
      "different" as const,
    ],
    ["null-owner event", "null" as const, "match" as const],
    ["null-owner conflicting event", "null" as const, "different" as const],
  ])(
    "rejects a %s without changing either tuple or event",
    async (_label, ownership, digestMode) => {
      const foreignWorkspace =
        ownership === "cross" ? secondWorkspaceId : workspaceId;
      const foreign = await seedOrder({
        workspaceId: foreignWorkspace,
        kind: "submit",
        namespace: "supplier",
        topic: "provisioning.supplier.submit",
        noOutbox: true,
      });
      const local = await seedOrder({
        kind: "submit",
        namespace: "supplier",
        topic: "provisioning.supplier.submit",
      });
      const claimStore = runner ?? (await createRunner());
      const job = await claimStore.claimNext({
        workerId: "supplier-native-worker",
        leaseMilliseconds: 30_000,
      });
      if (
        !job ||
        job.kind !== "supplier.submit" ||
        job.operationId !== local.operationId
      )
        throw new Error(
          "target supplier job was not claimed from its genuine tuple",
        );
      const beforeWrongFamily = {
        order: await currentDb()
          .select()
          .from(provisioningOrders)
          .where(eq(provisioningOrders.id, local.orderId)),
        operation: await currentDb()
          .select()
          .from(provisioningOperations)
          .where(eq(provisioningOperations.operationId, local.operationId)),
        outbox: await currentDb()
          .select()
          .from(provisioningOutbox)
          .where(eq(provisioningOutbox.eventId, local.eventId)),
      };
      const beforeWrongFamilyWhole = await snapshotProvisioningState();
      await expect(
        claimStore.recordPaymentCancellation(job as never, {
          status: "unknown",
          paymentState: "failed",
        }),
      ).rejects.toThrow("Provisioning job identity is no longer valid");
      expect(
        await currentDb()
          .select()
          .from(provisioningOrders)
          .where(eq(provisioningOrders.id, local.orderId)),
      ).toEqual(beforeWrongFamily.order);
      expect(
        await currentDb()
          .select()
          .from(provisioningOperations)
          .where(eq(provisioningOperations.operationId, local.operationId)),
      ).toEqual(beforeWrongFamily.operation);
      expect(
        await currentDb()
          .select()
          .from(provisioningOutbox)
          .where(eq(provisioningOutbox.eventId, local.eventId)),
      ).toEqual(beforeWrongFamily.outbox);
      expect(await snapshotProvisioningState()).toEqual(beforeWrongFamilyWhole);
      const result = {
        operationId: local.operationId,
        status: "rejected" as const,
      };
      const safePayload = {
        operationId: result.operationId,
        status: result.status,
        externalReference: null,
        evidenceRef: null,
        sourceVersion: null,
        unitId: null,
        platform: null,
      };
      const matchingDigest = createHash("sha256")
        .update(JSON.stringify(safePayload))
        .digest("hex");
      const eventId = `${local.operationId}:rejected`;
      await currentClient()`
				insert into provisioning_events (provider_namespace,event_id,payload_digest,sanitized_payload,operation_id,processing_status)
				values ('supplier',${eventId},${digestMode === "match" ? matchingDigest : "foreign-payload-digest"},${JSON.stringify(safePayload)}::jsonb,${ownership === "null" ? null : foreign.operationId},'processed')
			`;
      const beforeEvent = await currentDb()
        .select()
        .from(provisioningEvents)
        .where(eq(provisioningEvents.eventId, eventId));
      const beforeOrder = await currentDb()
        .select()
        .from(provisioningOrders)
        .where(eq(provisioningOrders.id, local.orderId));
      const beforeOperation = await currentDb()
        .select()
        .from(provisioningOperations)
        .where(eq(provisioningOperations.operationId, local.operationId));
      const beforeOutbox = await currentDb()
        .select()
        .from(provisioningOutbox)
        .where(eq(provisioningOutbox.eventId, local.eventId));
      const beforeResultWhole = await snapshotProvisioningState();
      await expect(
        claimStore.recordSupplierOutcome(job, {
          ...result,
          operationId: foreign.operationId,
        }),
      ).rejects.toThrow("Provisioning job identity is no longer valid");
      await expect(
        claimStore.recordSupplierOutcome(job, result),
      ).rejects.toThrow("Supplier event identity is no longer valid");
      expect(
        await currentDb()
          .select()
          .from(provisioningEvents)
          .where(eq(provisioningEvents.eventId, eventId)),
      ).toEqual(beforeEvent);
      expect(
        await currentDb()
          .select()
          .from(provisioningOrders)
          .where(eq(provisioningOrders.id, local.orderId)),
      ).toEqual(beforeOrder);
      expect(
        await currentDb()
          .select()
          .from(provisioningOperations)
          .where(eq(provisioningOperations.operationId, local.operationId)),
      ).toEqual(beforeOperation);
      expect(
        await currentDb()
          .select()
          .from(provisioningOutbox)
          .where(eq(provisioningOutbox.eventId, local.eventId)),
      ).toEqual(beforeOutbox);
      expect(await snapshotProvisioningState()).toEqual(beforeResultWhole);
      expect(outbound).not.toHaveBeenCalled();
    },
    180_000,
  );
});
