import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import { sql as drizzleSql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import { getDb } from "@/lib/db";
import * as schemaExports from "@/lib/db/schema";
import {
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import {
  clockSetupTimeout,
  clockTestUrl,
  openClockFixture,
} from "./performance-clock.test-fixture";
import {
  claimAttributionJob,
  completeAttributionJob,
  failAttributionJob,
  listRunnableAttributionJobs,
} from "./repository";

const performanceAttributionClockDbRef = vi.hoisted(() => ({
  current: null as unknown,
}));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () =>
      (performanceAttributionClockDbRef.current as ReturnType<
        typeof actual.getDb
      > | null) ?? actual.getDb(),
  };
});

const nativeUrl =
  process.env.SLOWLANE_PERFORMANCE_ATTRIBUTION_CLOCK_DATABASE_URL;
const targetDatabase = "slowlane_test_performance_attribution_clock_20261026";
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

type JobSeed = {
  state?: "queued" | "running";
  attempts?: number;
  fence?: number;
  leaseSeconds?: number;
  nextAttemptSeconds?: number | null;
  priorHead?: boolean;
};

function isValidAttestedServerAddress(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  const [host, prefix, ...remainder] = value.split("/");
  const family = host ? isIP(host) : 0;
  if (family === 0 || remainder.length > 0) return false;
  if (prefix === undefined) return true;
  const maximum = family === 4 ? 32 : 128;
  return /^\d+$/.test(prefix) && Number(prefix) <= maximum;
}

function isValidPostmasterStart(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function guardedTargetUrl(value: string | undefined) {
  if (!value)
    throw new Error("Performance attribution clock database is not configured");
  const url = new URL(value);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.hostname !== "127.0.0.1" ||
    url.port !== "55432" ||
    url.pathname !== `/${targetDatabase}` ||
    decodeURIComponent(url.username) !== "slowlane_test" ||
    url.password !== "" ||
    url.search ||
    url.hash ||
    value === process.env.DATABASE_URL ||
    value === process.env.DATABASE_URL_UNPOOLED ||
    value === process.env.TEST_DATABASE_URL ||
    value === process.env.TEST_DATABASE_URL_UNPOOLED
  )
    throw new Error(
      "Performance attribution clock database identity is invalid",
    );
  return url;
}

function matchesServerIdentity(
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

describe("Performance attribution native guard controls", () => {
  it.each([
    ["IPv4 address", "172.17.0.2", true],
    ["IPv4 CIDR", "172.17.0.2/32", true],
    ["IPv6 CIDR", "2001:db8::1/128", true],
    ["malformed address", "172.17.0.999/32", false],
    ["malformed prefix", "172.17.0.2/nope", false],
    ["out of range IPv4 prefix", "172.17.0.2/33", false],
    ["out of range IPv6 prefix", "2001:db8::1/129", false],
    ["extra CIDR segment", "172.17.0.2/32/1", false],
  ])(
    "validates %s without rewriting the attested value",
    (_label, value, valid) => {
      expect(isValidAttestedServerAddress(value)).toBe(valid);
    },
  );

  it("rejects passwords and unsafe URLs before a database client can be created", () => {
    const valid =
      "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_performance_attribution_clock_20261026";
    expect(guardedTargetUrl(valid).pathname).toBe(
      "/slowlane_test_performance_attribution_clock_20261026",
    );
    expect(() =>
      guardedTargetUrl(
        valid.replace("slowlane_test@", "slowlane_test:secret@"),
      ),
    ).toThrow("database identity is invalid");
    expect(() =>
      guardedTargetUrl(valid.replace("127.0.0.1", "localhost")),
    ).toThrow("database identity is invalid");
  });

  it("requires exact postmaster, session role, and current role attestations", () => {
    const expected = {
      databaseOid: 12345,
      serverAddress: "172.17.0.2/32",
      serverPort: 55432,
      postmasterStart: "2026-10-26 12:34:56+00",
    };
    const identity = {
      database_name: "slowlane_test_performance_attribution_clock_20261026",
      session_role: "slowlane_test",
      current_role: "slowlane_test",
      database_owner: "slowlane_test",
      database_oid: "12345",
      version: 180006,
      server_address: "172.17.0.2/32",
      server_port: 55432,
      postmaster_start: "2026-10-26 12:34:56+00",
    };
    expect(matchesServerIdentity(identity, expected)).toBe(true);
    expect(isValidPostmasterStart(undefined)).toBe(false);
    expect(isValidPostmasterStart("")).toBe(false);
    expect(isValidPostmasterStart(expected.postmasterStart)).toBe(true);
    expect(
      matchesServerIdentity(
        { ...identity, postmaster_start: undefined },
        expected,
      ),
    ).toBe(false);
    expect(
      matchesServerIdentity(
        { ...identity, postmaster_start: "other" },
        expected,
      ),
    ).toBe(false);
    expect(
      matchesServerIdentity(
        { ...identity, session_role: "postgres" },
        expected,
      ),
    ).toBe(false);
    expect(
      matchesServerIdentity(
        { ...identity, current_role: "postgres" },
        expected,
      ),
    ).toBe(false);
    expect(
      matchesServerIdentity(
        { ...identity, server_address: "172.17.0.2" },
        expected,
      ),
    ).toBe(false);
  });
});

describe.skipIf(!nativeUrl && !clockTestUrl)(
  "Performance attribution lease clocks on guarded native PostgreSQL",
  () => {
    let observedDatabase = targetDatabase;
    let observedRole = "slowlane_test";
    let canonical: Awaited<ReturnType<typeof openClockFixture>> | undefined;
    let admin: ReturnType<typeof postgres> | undefined;
    let observer: ReturnType<typeof postgres> | undefined;
    let fixture: ReturnType<typeof postgres> | undefined;
    let serviceClient: ReturnType<typeof postgres> | undefined;
    let previousDb: unknown;
    let previousFetchDescriptor: PropertyDescriptor | undefined;
    let previousScopes: string | undefined;
    let previousToken: string | undefined;
    let outboundFetchAttempts = 0;
    let schemaCreated = false;
    const runTag = randomUUID().replaceAll("-", "").slice(0, 12);
    const adminApplication = `perf-attrib-admin-${runTag}`;
    const observerApplication = `perf-attrib-observer-${runTag}`;
    const fixtureApplication = `perf-attrib-fixture-${runTag}`;
    const serviceApplication = `perf-attrib-service-${runTag}`;
    let schema = `performance_attribution_clock_${randomUUID().replaceAll("-", "")}`;
    const ownerId = randomUUID();
    const workspaceId = randomUUID();
    const activeReleases = new Set<() => void>();
    const activePromises = new Set<Promise<unknown>>();
    const observedServicePids = new Map<
      number,
      { backendStart: string; query: string }
    >();

    function track<T>(promise: Promise<T>): Promise<T> {
      activePromises.add(promise);
      void promise.then(
        () => activePromises.delete(promise),
        () => activePromises.delete(promise),
      );
      return promise;
    }

    function bounded<T>(promise: Promise<T>, label: string, timeoutMs = 8_000) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`${label} exceeded ${timeoutMs}ms`)),
            timeoutMs,
          );
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
    }

    function guardedUrl() {
      return guardedTargetUrl(nativeUrl);
    }

    async function prepareSchema() {
      if (clockTestUrl) {
        canonical = await openClockFixture(clockTestUrl, nativeUrl);
        admin = canonical.client;
        schema = canonical.namespace;
        const url = new URL(clockTestUrl);
        observedDatabase = url.pathname.slice(1);
        observedRole = decodeURIComponent(url.username);
        return url;
      }
      const url = guardedUrl();
      const expectedOid = Number(
        process.env
          .SLOWLANE_PERFORMANCE_ATTRIBUTION_CLOCK_EXPECTED_DATABASE_OID,
      );
      const expectedAddress =
        process.env
          .SLOWLANE_PERFORMANCE_ATTRIBUTION_CLOCK_EXPECTED_SERVER_ADDRESS;
      const expectedPort = Number(
        process.env.SLOWLANE_PERFORMANCE_ATTRIBUTION_CLOCK_EXPECTED_SERVER_PORT,
      );
      const expectedPostmasterStart =
        process.env
          .SLOWLANE_PERFORMANCE_ATTRIBUTION_CLOCK_EXPECTED_POSTMASTER_START;
      if (
        !Number.isSafeInteger(expectedOid) ||
        expectedOid <= 0 ||
        !expectedAddress ||
        !isValidAttestedServerAddress(expectedAddress) ||
        !Number.isSafeInteger(expectedPort) ||
        expectedPort < 1 ||
        expectedPort > 65535 ||
        !isValidPostmasterStart(expectedPostmasterStart)
      )
        throw new Error(
          "Performance attribution clock target attestation is incomplete",
        );

      admin = postgres(url.toString(), {
        max: 2,
        prepare: false,
        connect_timeout: 10,
        connection: {
          application_name: adminApplication,
          statement_timeout: 8_000,
          lock_timeout: 5_000,
        },
      });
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
        !matchesServerIdentity(identity, {
          databaseOid: expectedOid,
          serverAddress: expectedAddress,
          serverPort: expectedPort,
          postmasterStart: expectedPostmasterStart,
        })
      )
        throw new Error(
          "Performance attribution clock database identity is invalid",
        );

      await admin.unsafe(`create schema "${schema}"`);
      schemaCreated = true;
      return url;
    }

    async function applyLegacyPrefix(fixture: ReturnType<typeof postgres>) {
      for (const [name, expectedHash] of Object.entries(migrationHashes)) {
        const migrationBytes = await readFile(
          fileURLToPath(
            new URL(`../../../../drizzle/${name}`, import.meta.url),
          ),
        );
        if (
          createHash("sha256").update(migrationBytes).digest("hex") !==
          expectedHash
        )
          throw new Error(`Canonical migration hash mismatch: ${name}`);
        const migration = migrationBytes
          .toString("utf8")
          .replaceAll('"public".', `"${schema}".`)
          .replaceAll(/\bpublic\./g, `"${schema}".`);
        for (const statement of migration
          .split(/-->\s*statement-breakpoint/g)
          .map((part) => part.trim())
          .filter(Boolean))
          await fixture.unsafe(statement);
      }
    }

    beforeAll(async () => {
      previousDb = performanceAttributionClockDbRef.current;
      previousFetchDescriptor = Object.getOwnPropertyDescriptor(
        globalThis,
        "fetch",
      );
      previousScopes = process.env.INTERNAL_JOB_SCOPES;
      previousToken = process.env.INTERNAL_JOB_TOKEN;
      globalThis.fetch = (async () => {
        outboundFetchAttempts += 1;
        throw new Error(
          "Unexpected outbound request in Performance attribution clock test",
        );
      }) as typeof fetch;
      const url = await prepareSchema();
      const connectionOptions = {
        max: 8,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: `"${schema}",public`,
          statement_timeout: 8_000,
          lock_timeout: 8_000,
          idle_in_transaction_session_timeout: 12_000,
        },
      } as const;
      observer = postgres(url.toString(), {
        ...connectionOptions,
        max: 2,
        connection: {
          ...connectionOptions.connection,
          application_name: observerApplication,
        },
      });
      fixture = postgres(url.toString(), {
        ...connectionOptions,
        connection: {
          ...connectionOptions.connection,
          application_name: fixtureApplication,
        },
      });
      serviceClient = postgres(url.toString(), {
        ...connectionOptions,
        connection: {
          ...connectionOptions.connection,
          application_name: serviceApplication,
        },
      });

      if (!canonical) await applyLegacyPrefix(fixture);

      const drizzleDb = drizzle(serviceClient, { schema: schemaExports });
      const transactionLocalDb = new Proxy(drizzleDb, {
        get(target, property) {
          if (property === "transaction")
            return (callback: (tx: AppTx) => Promise<unknown>) =>
              target.transaction(async (tx) => {
                await tx.execute(
                  drizzleSql.raw(`SET LOCAL search_path TO "${schema}",public`),
                );
                return callback(tx as AppTx);
              });
          return Reflect.get(target, property, target);
        },
      }) as AppDb;
      performanceAttributionClockDbRef.current = transactionLocalDb;
      process.env.INTERNAL_JOB_SCOPES = "performance.jobs.run";
      process.env.INTERNAL_JOB_TOKEN =
        "synthetic-performance-attribution-clock-token-123456789";

      await getDb().transaction(async (tx) => {
        await tx.execute(
          drizzleSql`insert into users(id,email) values(${ownerId},${`attribution-clock-${ownerId}@fixture.invalid`})`,
        );
        await tx.execute(
          drizzleSql`insert into identity_workspaces(id,name,owner_user_id) values(${workspaceId},'Performance attribution clock fixture',${ownerId})`,
        );
        await tx.execute(
          drizzleSql`insert into identity_memberships(workspace_id,user_id) values(${workspaceId},${ownerId})`,
        );
      });
    }, clockSetupTimeout);

    afterAll(async () => {
      let cleanupFailure: unknown;
      try {
        expect(outboundFetchAttempts).toBe(0);
      } catch (error) {
        cleanupFailure = error;
      }
      try {
        for (const release of [...activeReleases]) release();
        if (activePromises.size) {
          try {
            await bounded(
              Promise.allSettled([...activePromises]),
              "draining Performance attribution clock operations",
              8_000,
            );
          } catch {
            await cancelOwnedBlockedBackends();
            try {
              await bounded(
                Promise.allSettled([...activePromises]),
                "draining cancelled Performance attribution clock operations",
                8_000,
              );
            } catch (error) {
              cleanupFailure ??= error;
            }
          }
        }
        const close = async (label: string, run: () => Promise<unknown>) => {
          try {
            await bounded(run(), `closing ${label}`, 7_000);
          } catch (error) {
            cleanupFailure ??= error;
          }
        };
        const serviceToClose = serviceClient;
        const fixtureToClose = fixture;
        const observerToClose = observer;
        const adminToClose = admin;
        if (serviceToClose)
          await close("Performance service client", () =>
            serviceToClose.end({ timeout: 5 }),
          );
        if (fixtureToClose)
          await close("Performance fixture client", () =>
            fixtureToClose.end({ timeout: 5 }),
          );
        if (observerToClose)
          await close("Performance observer client", () =>
            observerToClose.end({ timeout: 5 }),
          );
        if (adminToClose && schemaCreated)
          await close("owned Performance schema", () =>
            adminToClose.unsafe(`drop schema if exists "${schema}" cascade`),
          );
        if (canonical) await close("canonical clock schema", canonical.close);
        else if (adminToClose)
          await close("Performance admin client", () =>
            adminToClose.end({ timeout: 5 }),
          );
      } catch (error) {
        cleanupFailure ??= error;
      } finally {
        try {
          performanceAttributionClockDbRef.current = previousDb;
          if (previousScopes === undefined)
            delete process.env.INTERNAL_JOB_SCOPES;
          else process.env.INTERNAL_JOB_SCOPES = previousScopes;
          if (previousToken === undefined)
            delete process.env.INTERNAL_JOB_TOKEN;
          else process.env.INTERNAL_JOB_TOKEN = previousToken;
        } finally {
          if (previousFetchDescriptor)
            Object.defineProperty(globalThis, "fetch", previousFetchDescriptor);
          else Reflect.deleteProperty(globalThis, "fetch");
        }
      }
      if (cleanupFailure)
        throw new Error(
          `Performance attribution fixture cleanup failed: ${String(cleanupFailure)}`,
        );
    }, 30_000);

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

    function latch() {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => (resolve = done));
      return { promise, resolve };
    }

    async function waitForLockWait(queryFragment: string) {
      if (!admin)
        throw new Error(
          "Performance attribution clock admin connection is unavailable",
        );
      const deadline = Date.now() + 7_000;
      while (Date.now() < deadline) {
        const [activity] = await admin`
          select blocked.pid,blocked.wait_event_type,blocked.wait_event,blocked.query,
            blocked.backend_start::text as backend_start,
            exists (
              select 1 from pg_stat_activity blocker
              where blocker.pid=any(pg_blocking_pids(blocked.pid))
                and blocker.datname=${observedDatabase}
                and blocker.usename=${observedRole}
                and blocker.application_name=${fixtureApplication}
            ) as blocked_by_fixture
          from pg_stat_activity blocked
          where blocked.datname=${observedDatabase}
            and blocked.usename=${observedRole}
            and blocked.application_name=${serviceApplication}
            and blocked.wait_event_type='Lock'
            and blocked.query ilike ${`%${queryFragment}%`}
          limit 1
        `;
        if (activity) {
          const pid = Number(activity.pid);
          if (!Number.isSafeInteger(pid) || pid <= 0)
            throw new Error(
              "Observed Performance service backend PID is invalid",
            );
          if (!activity.blocked_by_fixture || !activity.backend_start)
            throw new Error(
              "Observed Performance service lock wait is not blocked by this fixture",
            );
          observedServicePids.set(pid, {
            backendStart: String(activity.backend_start),
            query: String(activity.query),
          });
          return activity;
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`No observed PostgreSQL lock wait for ${queryFragment}`);
    }

    async function waitUntilLeaseExpired(jobId: string) {
      if (!observer)
        throw new Error(
          "Performance attribution clock observer connection is unavailable",
        );
      const deadline = Date.now() + 7_000;
      while (Date.now() < deadline) {
        const [row] = await observer`
          select lease_until < clock_timestamp() as expired
          from performance_attribution_jobs where workspace_id=${workspaceId} and id=${jobId}
        `;
        if (row?.expired) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(
        `Database clock did not pass attribution lease expiry for ${jobId}`,
      );
    }

    async function assertLeaseLive(jobId: string) {
      if (!observer)
        throw new Error(
          "Performance attribution clock observer connection is unavailable",
        );
      const [row] = await observer`
        select lease_until > clock_timestamp() as live
        from performance_attribution_jobs where workspace_id=${workspaceId} and id=${jobId}
      `;
      expect(row?.live).toBe(true);
    }

    async function cancelOwnedBlockedBackends() {
      if (!admin) return;
      for (const [pid, observed] of observedServicePids)
        await admin`
          select pg_cancel_backend(blocked.pid)
          from pg_stat_activity blocked
          where blocked.pid=${pid}
            and blocked.datname=${observedDatabase}
            and blocked.usename=${observedRole}
            and blocked.application_name=${serviceApplication}
            and blocked.backend_start::text=${observed.backendStart}
            and blocked.wait_event_type='Lock'
            and blocked.query=${observed.query}
            and exists (
              select 1 from pg_stat_activity blocker
              where blocker.pid=any(pg_blocking_pids(blocked.pid))
                and blocker.datname=${observedDatabase}
                and blocker.usename=${observedRole}
                and blocker.application_name=${fixtureApplication}
            )
        `.catch(() => undefined);
    }

    async function seedJob(input: JobSeed = {}) {
      if (!fixture)
        throw new Error("Performance attribution fixture is unavailable");
      const sourceId = randomUUID();
      const jobId = randomUUID();
      const eventId = `conversion-${jobId}`;
      const namespaceId = randomUUID();
      const tokenHash = createHash("sha256")
        .update(`token-${jobId}`)
        .digest("hex");
      const revisionId = randomUUID();
      const occurredAt = new Date(Date.now() - 60 * 60_000);
      const clickedAt = new Date(occurredAt.getTime() - 60 * 60_000);
      const state = input.state ?? "running";
      const attempts = input.attempts ?? 1;
      const fence = input.fence ?? 1;
      const leaseSeconds = input.leaseSeconds ?? 300;
      const nextAttemptSeconds = input.nextAttemptSeconds ?? null;
      await fixture`
        insert into performance_sources(id,workspace_id,source_key,provider,state,fetch_generation,capabilities,token_namespace_id)
        values(${sourceId},${workspaceId},${`attribution-${sourceId}`},'meta','active',1,'{}'::jsonb,${namespaceId})
      `;
      await fixture`
        insert into performance_attribution_consent(workspace_id,enabled,generation)
        values(${workspaceId},true,1)
        on conflict(workspace_id) do update set enabled=true,generation=1
      `;
      await fixture`
        insert into performance_conversion_revisions(id,workspace_id,source_id,source_event_id,revision,payload_hash,conversion_type,occurred_at,token_hash,token_namespace_id,amount_minor,currency)
        values(${revisionId},${workspaceId},${sourceId},${eventId},1,${"a".repeat(64)},'purchase',${occurredAt},${tokenHash},${namespaceId},1250,'USD')
      `;
      await fixture`
        insert into performance_conversion_heads(workspace_id,source_id,source_event_id,revision_id,revision)
        values(${workspaceId},${sourceId},${eventId},${revisionId},1)
      `;
      await fixture`
        insert into performance_token_history_epochs(workspace_id,namespace_id,token_hash,epoch,consent_generation)
        values(${workspaceId},${namespaceId},${tokenHash},0,1)
      `;
      await fixture`
        insert into performance_history_coverage(workspace_id,namespace_id,token_hash,interval_start,interval_end,closed_through,complete,purged_gap,verified_at,epoch)
        values(${workspaceId},${namespaceId},${tokenHash},${new Date(occurredAt.getTime() - 7 * 86400000)},${occurredAt},${occurredAt},true,false,${occurredAt},0)
      `;
      await fixture`
        insert into performance_touchpoints(id,workspace_id,source_id,source_event_id,revision,payload_hash,namespace_id,token_hash,placement_id,clicked_at,consent_generation,expires_at)
        values(${randomUUID()},${workspaceId},${sourceId},${`click-${jobId}`},1,${"b".repeat(64)},${namespaceId},${tokenHash},${randomUUID()},${clickedAt},1,clock_timestamp()+interval '45 days')
      `;
      await fixture`
        insert into performance_attribution_jobs(id,workspace_id,initiator_user_id,namespace_id,token_hash,source_id,source_event_id,state,attempts,fence,lease_until,next_attempt_at)
        values(${jobId},${workspaceId},${ownerId},${namespaceId},${tokenHash},${sourceId},${eventId},${state},${attempts},${fence},
          clock_timestamp()+(${leaseSeconds} * interval '1 second'),
          CASE WHEN ${nextAttemptSeconds}::int IS NULL THEN clock_timestamp() ELSE clock_timestamp()+(${nextAttemptSeconds} * interval '1 second') END)
      `;
      if (input.priorHead) {
        const priorResultId = randomUUID();
        await fixture`
          insert into performance_attribution_results(id,workspace_id,source_id,source_event_id,conversion_revision_id,model_version,calculation_version,history_epoch,consent_generation,input_hash,touchpoint_id,state)
          values(${priorResultId},${workspaceId},${sourceId},${eventId},${revisionId},'last-click-7d-v1',1,0,1,${"c".repeat(64)},null,'unattributed')
        `;
        await fixture`
          insert into performance_attribution_heads(workspace_id,source_id,source_event_id,result_id,calculation_version)
          values(${workspaceId},${sourceId},${eventId},${priorResultId},1)
        `;
      }
      return {
        jobId,
        sourceId,
        eventId,
        namespaceId,
        tokenHash,
        revisionId,
        occurredAt,
      };
    }

    async function serviceMutation<T>(callback: (tx: AppTx) => Promise<T>) {
      const capability = serviceCapabilityForCli("performance.jobs.run");
      return withServiceWorkspaceMutation(
        capability,
        { workspaceId, initiatorUserId: ownerId },
        "owner",
        async (tx, context) => {
          expect(context.role).toBe("owner");
          expect(context.service.purpose).toBe("performance.jobs.run");
          return callback(tx);
        },
      );
    }

    async function jobState(jobId: string) {
      if (!fixture)
        throw new Error("Performance attribution fixture is unavailable");
      const [row] = await fixture`
        select state,attempts,fence,lease_until,next_attempt_at,namespace_id,token_hash
        from performance_attribution_jobs where workspace_id=${workspaceId} and id=${jobId}
      `;
      return row;
    }

    async function completionState(
      sourceId: string,
      eventId: string,
      jobId: string,
    ) {
      if (!fixture)
        throw new Error("Performance attribution fixture is unavailable");
      const [job] = await fixture`
        select state,attempts,fence,lease_until,next_attempt_at,namespace_id,token_hash
        from performance_attribution_jobs where workspace_id=${workspaceId} and id=${jobId}
      `;
      const results = await fixture`
        select id,calculation_version,state,touchpoint_id from performance_attribution_results
        where workspace_id=${workspaceId} and source_id=${sourceId} and source_event_id=${eventId}
        order by calculation_version,id
      `;
      const [head] = await fixture`
        select result_id,calculation_version from performance_attribution_heads
        where workspace_id=${workspaceId} and source_id=${sourceId} and source_event_id=${eventId}
      `;
      return { job, results, head: head ?? null };
    }

    async function assertFullLease(jobId: string) {
      if (!fixture)
        throw new Error("Performance attribution fixture is unavailable");
      const [row] = await fixture`
        select lease_until > clock_timestamp()+interval '59 seconds' as full_lease
        from performance_attribution_jobs where workspace_id=${workspaceId} and id=${jobId}
      `;
      expect(row?.full_lease).toBe(true);
    }

    async function startJobRowBlocker(jobId: string) {
      if (!fixture)
        throw new Error("Performance attribution fixture is unavailable");
      const locked = latch();
      const release = gate();
      const blocker = track(
        fixture.begin(async (tx) => {
          await tx`
            select id from performance_attribution_jobs
            where workspace_id=${workspaceId} and id=${jobId} for update
          `;
          locked.resolve();
          await release.promise;
        }),
      );
      return { locked, release, blocker };
    }

    async function startWorkspaceBlocker() {
      if (!fixture)
        throw new Error("Performance attribution fixture is unavailable");
      const locked = latch();
      const release = gate();
      const blocker = track(
        fixture.begin(async (tx) => {
          await tx`select id from identity_workspaces where id=${workspaceId} for update`;
          locked.resolve();
          await release.promise;
        }),
      );
      return { locked, release, blocker };
    }

    async function startConversionHeadBlocker(
      sourceId: string,
      eventId: string,
    ) {
      if (!fixture)
        throw new Error("Performance attribution fixture is unavailable");
      const locked = latch();
      const release = gate();
      const blocker = track(
        fixture.begin(async (tx) => {
          await tx`
            select revision_id from performance_conversion_heads
            where workspace_id=${workspaceId} and source_id=${sourceId} and source_event_id=${eventId}
            for update
          `;
          locked.resolve();
          await release.promise;
        }),
      );
      return { locked, release, blocker };
    }

    async function waitForBlocker(blocker: {
      locked: { promise: Promise<void> };
      blocker: Promise<unknown>;
    }) {
      await bounded(
        Promise.race([
          blocker.locked.promise,
          blocker.blocker.then(() => {
            throw new Error(
              "Performance attribution lock blocker exited early",
            );
          }),
        ]),
        "acquiring Performance attribution blocker lock",
        6_000,
      );
    }

    async function drainOperations(operations: readonly Promise<unknown>[]) {
      const unsettled = operations.filter((operation) =>
        activePromises.has(operation),
      );
      if (!unsettled.length) return;
      try {
        await bounded(
          Promise.allSettled(unsettled),
          "draining Performance attribution barrier operations",
          8_000,
        );
      } catch (error) {
        await cancelOwnedBlockedBackends();
        try {
          await bounded(
            Promise.allSettled(unsettled),
            "draining cancelled Performance attribution barrier operations",
            8_000,
          );
        } catch {
          throw new Error(
            `Performance attribution barrier cleanup failed after ${String(error)}`,
          );
        }
      }
    }

    async function withBarrierCleanup<T>(
      body: () => Promise<T>,
      cleanup: () => Promise<void>,
    ) {
      let primaryFailure: unknown;
      let result: T | undefined;
      try {
        result = await body();
      } catch (error) {
        primaryFailure = error;
      }
      let cleanupFailure: unknown;
      try {
        await cleanup();
      } catch (error) {
        cleanupFailure = error;
      }
      if (primaryFailure && cleanupFailure)
        throw new AggregateError(
          [primaryFailure, cleanupFailure],
          "Performance attribution barrier failed and cleanup also failed",
        );
      if (primaryFailure) throw primaryFailure;
      if (cleanupFailure) throw cleanupFailure;
      return result as T;
    }

    function outcome<T>(promise: Promise<T>) {
      return track(
        promise.then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        ),
      );
    }

    it("lists only due work and preserves claim fence, attempt, exhausted, and lease behavior", async () => {
      const due = await seedJob({ state: "queued", nextAttemptSeconds: -1 });
      const future = await seedJob({ state: "queued", nextAttemptSeconds: 30 });
      const expired = await seedJob({ leaseSeconds: -1 });
      const live = await seedJob({ leaseSeconds: 300 });
      const exhausted = await seedJob({
        state: "queued",
        attempts: 4,
        nextAttemptSeconds: -1,
      });
      const runnable = (await listRunnableAttributionJobs(20)) as Array<{
        id: string;
      }>;
      const runnableIds = runnable.map((row) => String(row.id));
      expect(runnableIds).toContain(due.jobId);
      expect(runnableIds).toContain(expired.jobId);
      expect(runnableIds).toContain(exhausted.jobId);
      expect(runnableIds).not.toContain(future.jobId);
      expect(runnableIds).not.toContain(live.jobId);

      const dueClaim = await serviceMutation((tx) =>
        claimAttributionJob(due.jobId, tx, 60),
      );
      expect(dueClaim).toMatchObject({
        id: due.jobId,
        state: "running",
        attempts: 2,
        fence: "2",
      });
      await assertFullLease(due.jobId);
      await expect(
        serviceMutation((tx) => claimAttributionJob(future.jobId, tx, 60)),
      ).resolves.toBeNull();
      await expect(
        serviceMutation((tx) => claimAttributionJob(live.jobId, tx, 60)),
      ).resolves.toBeNull();
      const blocked = await serviceMutation((tx) =>
        claimAttributionJob(exhausted.jobId, tx, 60),
      );
      expect(blocked).toMatchObject({
        state: "blocked",
        attempts: 5,
        fence: "2",
      });
      expect((await jobState(exhausted.jobId)).lease_until).toBeNull();
    });

    it("claims after waiting on the Identity workspace fence and grants a full fresh lease", async () => {
      const seeded = await seedJob({ leaseSeconds: 2 });
      const blocker = await startWorkspaceBlocker();
      let pending: Promise<{ value: unknown } | { error: unknown }> | undefined;
      await withBarrierCleanup(
        async () => {
          await waitForBlocker(blocker);
          pending = outcome(
            serviceMutation((tx) => claimAttributionJob(seeded.jobId, tx, 60)),
          );
          const activity = await waitForLockWait("identity_workspaces");
          expect(Number(activity.pid)).toBeGreaterThan(0);
          expect(activity.blocked_by_fixture).toBe(true);
          await assertLeaseLive(seeded.jobId);
          await waitUntilLeaseExpired(seeded.jobId);
        },
        async () => {
          blocker.release.release();
          await drainOperations([
            blocker.blocker,
            ...(pending ? [pending] : []),
          ]);
        },
      );
      if (!pending) throw new Error("Identity-fence claim did not start");
      const result = await pending;
      expect(result).toHaveProperty("value");
      if ("value" in result)
        expect(result.value).toMatchObject({
          id: seeded.jobId,
          attempts: 2,
          fence: "2",
          state: "running",
        });
      await assertFullLease(seeded.jobId);
    });

    it("reclaims after waiting on the unchanged exact job row and grants a full lease", async () => {
      const seeded = await seedJob({ leaseSeconds: 2 });
      const blocker = await startJobRowBlocker(seeded.jobId);
      let pending: Promise<{ value: unknown } | { error: unknown }> | undefined;
      await withBarrierCleanup(
        async () => {
          await waitForBlocker(blocker);
          pending = outcome(
            serviceMutation((tx) => claimAttributionJob(seeded.jobId, tx, 60)),
          );
          const activity = await waitForLockWait(
            "performance_attribution_jobs",
          );
          expect(Number(activity.pid)).toBeGreaterThan(0);
          expect(activity.blocked_by_fixture).toBe(true);
          await assertLeaseLive(seeded.jobId);
          await waitUntilLeaseExpired(seeded.jobId);
        },
        async () => {
          blocker.release.release();
          await drainOperations([
            blocker.blocker,
            ...(pending ? [pending] : []),
          ]);
        },
      );
      if (!pending) throw new Error("Exact-job claim did not start");
      const result = await pending;
      expect(result).toHaveProperty("value");
      if ("value" in result)
        expect(result.value).toMatchObject({
          id: seeded.jobId,
          attempts: 2,
          fence: "2",
          state: "running",
        });
      await assertFullLease(seeded.jobId);
    });

    it("rejects completion after waiting on the unchanged exact job row past expiry", async () => {
      const seeded = await seedJob({ leaseSeconds: 2, priorHead: true });
      const before = await completionState(
        seeded.sourceId,
        seeded.eventId,
        seeded.jobId,
      );
      const blocker = await startJobRowBlocker(seeded.jobId);
      let pending: Promise<{ value: unknown } | { error: unknown }> | undefined;
      await withBarrierCleanup(
        async () => {
          await waitForBlocker(blocker);
          pending = outcome(
            serviceMutation((tx) =>
              completeAttributionJob({
                workspaceId,
                id: seeded.jobId,
                fence: 1,
                transaction: tx,
              }),
            ),
          );
          const activity = await waitForLockWait(
            "performance_attribution_jobs",
          );
          expect(Number(activity.pid)).toBeGreaterThan(0);
          expect(activity.blocked_by_fixture).toBe(true);
          await assertLeaseLive(seeded.jobId);
          await waitUntilLeaseExpired(seeded.jobId);
        },
        async () => {
          blocker.release.release();
          await drainOperations([
            blocker.blocker,
            ...(pending ? [pending] : []),
          ]);
        },
      );
      if (!pending) throw new Error("Exact-job completion did not start");
      const result = await pending;
      expect(result).toHaveProperty("error");
      if ("error" in result)
        expect(result.error).toMatchObject({
          code: "CONFLICT",
          status: 409,
          message: "Attribution lease expired or was superseded",
        });
      expect(
        await completionState(seeded.sourceId, seeded.eventId, seeded.jobId),
      ).toEqual(before);
    });

    it("rolls back a valid result and head replacement when the final lease CAS expires after a head wait", async () => {
      const seeded = await seedJob({ leaseSeconds: 2, priorHead: true });
      const before = await completionState(
        seeded.sourceId,
        seeded.eventId,
        seeded.jobId,
      );
      const blocker = await startConversionHeadBlocker(
        seeded.sourceId,
        seeded.eventId,
      );
      let pending: Promise<{ value: unknown } | { error: unknown }> | undefined;
      await withBarrierCleanup(
        async () => {
          await waitForBlocker(blocker);
          pending = outcome(
            serviceMutation((tx) =>
              completeAttributionJob({
                workspaceId,
                id: seeded.jobId,
                fence: 1,
                transaction: tx,
              }),
            ),
          );
          const activity = await waitForLockWait(
            "performance_conversion_heads",
          );
          expect(Number(activity.pid)).toBeGreaterThan(0);
          expect(activity.blocked_by_fixture).toBe(true);
          await assertLeaseLive(seeded.jobId);
          await waitUntilLeaseExpired(seeded.jobId);
        },
        async () => {
          blocker.release.release();
          await drainOperations([
            blocker.blocker,
            ...(pending ? [pending] : []),
          ]);
        },
      );
      if (!pending) throw new Error("Head-wait completion did not start");
      const result = await pending;
      expect(result).toHaveProperty("error");
      if ("error" in result)
        expect(result.error).toMatchObject({
          code: "CONFLICT",
          status: 409,
          message: "Attribution lease expired before commit",
        });
      expect(
        await completionState(seeded.sourceId, seeded.eventId, seeded.jobId),
      ).toEqual(before);
      expect(before.results).toHaveLength(1);
      expect(before.head?.calculation_version).toBe("1");
    });

    it("returns superseded without changing failure state after a job-row wait passes expiry", async () => {
      const seeded = await seedJob({ leaseSeconds: 2 });
      const before = await jobState(seeded.jobId);
      const blocker = await startJobRowBlocker(seeded.jobId);
      let pending: Promise<{ value: unknown } | { error: unknown }> | undefined;
      await withBarrierCleanup(
        async () => {
          await waitForBlocker(blocker);
          pending = outcome(
            serviceMutation((tx) =>
              failAttributionJob({
                workspaceId,
                id: seeded.jobId,
                fence: 1,
                attempts: 1,
                transaction: tx,
              }),
            ),
          );
          const activity = await waitForLockWait(
            "performance_attribution_jobs",
          );
          expect(Number(activity.pid)).toBeGreaterThan(0);
          expect(activity.blocked_by_fixture).toBe(true);
          await assertLeaseLive(seeded.jobId);
          await waitUntilLeaseExpired(seeded.jobId);
        },
        async () => {
          blocker.release.release();
          await drainOperations([
            blocker.blocker,
            ...(pending ? [pending] : []),
          ]);
        },
      );
      if (!pending) throw new Error("Expired failure mutation did not start");
      await expect(pending).resolves.toMatchObject({ value: "superseded" });
      expect(await jobState(seeded.jobId)).toEqual(before);
    });

    it("completes live work, rejects stale duplicates, and rolls back when the caller aborts", async () => {
      const completed = await seedJob({ leaseSeconds: 60 });
      const result = await serviceMutation((tx) =>
        completeAttributionJob({
          workspaceId,
          id: completed.jobId,
          fence: 1,
          transaction: tx,
        }),
      );
      expect(result).toMatchObject({
        state: "attributed",
        calculationVersion: 1,
      });
      const doneState = await completionState(
        completed.sourceId,
        completed.eventId,
        completed.jobId,
      );
      expect(doneState.job.state).toBe("done");
      expect(doneState.results).toHaveLength(1);
      expect(doneState.results[0]?.touchpoint_id).not.toBeNull();
      expect(doneState.head).toMatchObject({
        result_id: result.id,
        calculation_version: "1",
      });
      await expect(
        serviceMutation((tx) =>
          completeAttributionJob({
            workspaceId,
            id: completed.jobId,
            fence: 1,
            transaction: tx,
          }),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
      expect(
        await completionState(
          completed.sourceId,
          completed.eventId,
          completed.jobId,
        ),
      ).toEqual(doneState);

      const aborted = await seedJob({ leaseSeconds: 60, priorHead: true });
      const beforeAbort = await completionState(
        aborted.sourceId,
        aborted.eventId,
        aborted.jobId,
      );
      const sentinel = new Error("caller aborted after attribution completion");
      await expect(
        serviceMutation(async (tx) => {
          await completeAttributionJob({
            workspaceId,
            id: aborted.jobId,
            fence: 1,
            transaction: tx,
          });
          throw sentinel;
        }),
      ).rejects.toBe(sentinel);
      expect(
        await completionState(aborted.sourceId, aborted.eventId, aborted.jobId),
      ).toEqual(beforeAbort);
    });

    it("applies live failure backoff and preserves stale and expired lease negatives", async () => {
      const failed = await seedJob({ leaseSeconds: 60, attempts: 2 });
      await expect(
        serviceMutation((tx) =>
          failAttributionJob({
            workspaceId,
            id: failed.jobId,
            fence: 1,
            attempts: 2,
            transaction: tx,
          }),
        ),
      ).resolves.toBe("queued");
      if (!fixture)
        throw new Error("Performance attribution fixture is unavailable");
      const [backoff] = await fixture`
        select state,attempts,fence,next_attempt_at > clock_timestamp()+interval '59 seconds' as fresh_backoff
        from performance_attribution_jobs where workspace_id=${workspaceId} and id=${failed.jobId}
      `;
      expect(backoff).toMatchObject({
        state: "queued",
        attempts: 2,
        fence: "1",
        fresh_backoff: true,
      });
      await expect(
        serviceMutation((tx) =>
          failAttributionJob({
            workspaceId,
            id: failed.jobId,
            fence: 1,
            attempts: 2,
            transaction: tx,
          }),
        ),
      ).resolves.toBe("superseded");

      const expired = await seedJob({ leaseSeconds: -1 });
      const beforeExpired = await completionState(
        expired.sourceId,
        expired.eventId,
        expired.jobId,
      );
      await expect(
        serviceMutation((tx) =>
          failAttributionJob({
            workspaceId,
            id: expired.jobId,
            fence: 1,
            attempts: 1,
            transaction: tx,
          }),
        ),
      ).resolves.toBe("superseded");
      await expect(
        serviceMutation((tx) =>
          completeAttributionJob({
            workspaceId,
            id: expired.jobId,
            fence: 1,
            transaction: tx,
          }),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
      expect(
        await completionState(expired.sourceId, expired.eventId, expired.jobId),
      ).toEqual(beforeExpired);
    });
  },
);
