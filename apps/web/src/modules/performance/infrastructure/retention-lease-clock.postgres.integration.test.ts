import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isIP } from "node:net";
import { fileURLToPath } from "node:url";
import { sql as drizzleSql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import * as schemaExports from "@/lib/db/schema";
import {
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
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
});

describe.skipIf(!nativeUrl)(
  "Performance retention lease clocks on guarded native PostgreSQL",
  () => {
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
    let workDeadline = 0;
    const runTag = randomUUID().replaceAll("-", "").slice(0, 12);
    const schema = `performance_retention_clock_${randomUUID().replaceAll("-", "")}`;
    const adminApplication = `perf-retention-admin-${runTag}`;
    const observerApplication = `perf-retention-observer-${runTag}`;
    const fixtureApplication = `perf-retention-fixture-${runTag}`;
    const serviceApplication = `perf-retention-service-${runTag}`;
    const activeReleases = new Set<() => void>();
    const activePromises = new Set<Promise<unknown>>();
    const observedServicePids = new Map<
      number,
      { backendStart: string; query: string; blockingPids: number[] }
    >();

    function remainingWork() {
      return Math.max(0, workDeadline - Date.now());
    }

    function track<T>(promise: Promise<T>): Promise<T> {
      activePromises.add(promise);
      void promise.then(
        () => activePromises.delete(promise),
        () => activePromises.delete(promise),
      );
      return promise;
    }

    async function within<T>(
      promise: Promise<T>,
      label: string,
      capMs: number,
      deadline = Date.now() + capMs,
    ) {
      const allowance = Math.min(capMs, deadline - Date.now());
      if (allowance <= 0)
        throw new Error(`${label} has no remaining bounded time`);
      let timer: ReturnType<typeof setTimeout> | undefined;
      return Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error(`${label} exceeded ${allowance}ms`)),
            allowance,
          );
        }),
      ]).finally(() => {
        if (timer) clearTimeout(timer);
      });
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
      let resolve!: (value: T | PromiseLike<T>) => void;
      const promise = new Promise<T>((done) => (resolve = done));
      return { promise, resolve };
    }

    function guardedUrl() {
      return guardedTargetUrl(nativeUrl);
    }

    beforeAll(async () => {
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

      admin = postgres(url.toString(), {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: {
          application_name: adminApplication,
          statement_timeout: 10_000,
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
        !matchesAttestedIdentity(identity, {
          databaseOid: expectedOid,
          serverAddress: expectedAddress,
          serverPort: expectedPort,
          postmasterStart: expectedPostmasterStart,
        })
      )
        throw new Error("Performance retention target identity is invalid");

      await admin.unsafe(`create schema "${schema}"`);
      schemaCreated = true;
      fixture = postgres(url.toString(), {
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
      });
      observer = postgres(url.toString(), {
        max: 2,
        prepare: false,
        connect_timeout: 10,
        connection: {
          application_name: observerApplication,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
        },
      });
      const migrationNames = Object.keys(migrationHashes);
      for (const name of migrationNames) {
        const canonical = await readFile(
          fileURLToPath(
            new URL(`../../../../drizzle/${name}`, import.meta.url),
          ),
          "utf8",
        );
        if (
          createHash("sha256").update(canonical).digest("hex") !==
          migrationHashes[name]
        )
          throw new Error(`Canonical fixture migration changed: ${name}`);
        const adapted = canonical
          .replaceAll('"public".', `"${schema}".`)
          .replaceAll(/\bpublic\./g, `"${schema}".`);
        for (const statement of adapted
          .split(/-->\s*statement-breakpoint/g)
          .map((part) => part.trim())
          .filter(Boolean))
          await fixture.unsafe(statement);
      }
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
      retentionClockDbRef.current = transactionLocalDb;
      process.env.INTERNAL_JOB_SCOPES = "performance.jobs.run";
      process.env.INTERNAL_JOB_TOKEN =
        "synthetic-performance-retention-clock-service-token-20261026";
      workDeadline = Date.now() + 240_000;
    }, 30_000);

    afterAll(async () => {
      const cleanupDeadline = Date.now() + 20_000;
      let cleanupFailure: unknown;
      try {
        expect(outboundFetchAttempts).toBe(0);
      } catch (error) {
        cleanupFailure = error;
      }
      const cleanupStep = async (
        label: string,
        dispatch: () => Promise<unknown>,
      ) => {
        const remaining = cleanupDeadline - Date.now();
        if (remaining <= 0) {
          cleanupFailure ??= new Error(
            `${label} skipped after cleanup deadline`,
          );
          return;
        }
        try {
          await within(dispatch(), label, remaining, cleanupDeadline);
        } catch (error) {
          cleanupFailure ??= error;
        }
      };
      try {
        for (const [pid, observed] of observedServicePids) {
          if (Date.now() >= cleanupDeadline) break;
          await cleanupStep(`cancelling owned retention backend ${pid}`, () =>
            cancelObservedBackend(pid, observed),
          );
        }
        for (const release of [...activeReleases]) release();
        if (activePromises.size)
          await cleanupStep("draining owned retention transactions", () =>
            Promise.allSettled([...activePromises]),
          );
        retentionClockDbRef.current = previousDb ?? null;
        if (previousScopes === undefined)
          delete process.env.INTERNAL_JOB_SCOPES;
        else process.env.INTERNAL_JOB_SCOPES = previousScopes;
        if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
        else process.env.INTERNAL_JOB_TOKEN = previousToken;
        const serviceToClose = serviceClient;
        if (serviceToClose)
          await cleanupStep("closing retention service client", () =>
            serviceToClose.end({ timeout: 5 }),
          );
        const fixtureToClose = fixture;
        if (fixtureToClose)
          await cleanupStep("closing retention fixture client", () =>
            fixtureToClose.end({ timeout: 5 }),
          );
        const observerToClose = observer;
        if (observerToClose)
          await cleanupStep("closing retention observer client", () =>
            observerToClose.end({ timeout: 5 }),
          );
        const adminToClose = admin;
        if (adminToClose && schemaCreated)
          await cleanupStep("dropping owned retention schema", () =>
            adminToClose.unsafe(`drop schema if exists "${schema}" cascade`),
          );
        if (adminToClose)
          await cleanupStep("closing retention admin client", () =>
            adminToClose.end({ timeout: 5 }),
          );
      } finally {
        try {
          retentionClockDbRef.current = previousDb ?? null;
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
          `Performance retention fixture cleanup failed: ${String(cleanupFailure)}`,
        );
    }, 20_000);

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
          return within(
            Promise.resolve().then(run),
            name,
            allowance,
            workDeadline,
          );
        },
        capMs,
      );
    }

    async function createWorkspace(label: string) {
      const sql = requiredFixture();
      const ownerId = randomUUID();
      const workspaceId = randomUUID();
      await sql`insert into users(id,email) values(${ownerId},${`retention-${label}-${ownerId}@fixture.invalid`})`;
      await sql`insert into identity_workspaces(id,name,owner_user_id) values(${workspaceId},${`Retention ${label}`},${ownerId})`;
      await sql`insert into identity_memberships(workspace_id,user_id) values(${workspaceId},${ownerId})`;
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
      const deadline = Math.min(Date.now() + timeoutMs, workDeadline);
      while (Date.now() < deadline) {
        const [activity] = await connection`
          select a.pid::int as pid,
                 a.backend_start::text as backend_start,
                 a.query,
                 pg_blocking_pids(a.pid) as blocking_pids,
                 coalesce(array_agg(b.application_name) filter (where b.application_name is not null), '{}') as blocking_apps
          from pg_stat_activity a
          left join pg_stat_activity b on b.pid=any(pg_blocking_pids(a.pid))
          where a.datname=current_database() and a.usename='slowlane_test'
            and a.application_name=${serviceApplication}
            and a.wait_event_type='Lock' and a.query ilike ${`%${queryFragment}%`}
          group by a.pid,a.backend_start,a.query
          limit 1`;
        if (activity) {
          const pid = Number(activity.pid);
          if (!Number.isSafeInteger(pid) || pid <= 0)
            throw new Error("Observed retention service PID was invalid");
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
      const deadline = Math.min(Date.now() + timeoutMs, workDeadline);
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
          and a.usename='slowlane_test'
          and a.application_name=${serviceApplication}
          and a.query=${observed.query}
          and a.wait_event_type='Lock'
          and pg_blocking_pids(a.pid) && ${connection.array(observed.blockingPids)}::int[]
          and exists (
            select 1 from pg_stat_activity b
            where b.pid=any(pg_blocking_pids(a.pid))
              and b.pid=any(${connection.array(observed.blockingPids)}::int[])
              and b.datname=current_database() and b.usename='slowlane_test'
              and b.application_name=${fixtureApplication}
          )`;
      return row?.cancelled === true;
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
      const currentMetricId = randomUUID();
      const oldMetricHeadKey = `old-${randomUUID()}`;
      const currentMetricHeadKey = `current-${randomUUID()}`;
      const oldCoverageId = randomUUID();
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
              (${currentMetricId},${workspaceId},${sourceId},${currentMetricHeadKey},'current-r1',1,${"8".repeat(64)},'impressions','impressions-v1',clock_timestamp()-interval '2 days',clock_timestamp()-interval '1 day','interval',20,null,null,'{}'::jsonb,clock_timestamp()-interval '1 day')`;
      await sql`insert into performance_metric_heads(workspace_id,source_id,logical_key,revision_id,revision_order)
        values(${workspaceId},${sourceId},${oldMetricHeadKey},${oldMetricId},1),
              (${workspaceId},${sourceId},${currentMetricHeadKey},${currentMetricId},1)`;
      await sql`insert into performance_learnings(id,workspace_id,canonical_query,policy_version,evidence_revision_ids,evidence_hash,numerator,denominator,status)
        values(${protectedLearningId},${workspaceId},'{}'::jsonb,'retention-fixture',${sql.array([currentMetricId])}::uuid[],${"9".repeat(64)},1,2,'ready')`;
      await sql`insert into performance_coverage_segments(id,workspace_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,revision_epoch,verified_at,complete)
        values(${oldCoverageId},${workspaceId},${sourceId},'subscribers','subscribers-v1',${"a".repeat(64)},clock_timestamp()-interval '501 days',clock_timestamp()-interval '500 days',1,clock_timestamp()-interval '500 days',true)`;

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
        currentMetricId,
        oldCoverageId,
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
        expect(before.performance_metric_revisions).toHaveLength(2);
        expect(before.performance_request_keys).toHaveLength(1);

        const acquired = latch<number>();
        const hold = gate();
        const blocker = track(
          sql.begin(async (tx) => {
            await tx`set local idle_in_transaction_session_timeout='90s'`;
            const [backend] = await tx`select pg_backend_pid()::int as pid`;
            await tx`select id from performance_request_keys
              where workspace_id=${workspace.workspaceId}
                and actor_id=${workspace.ownerId}
                and operation='retention-test'
                and idempotency_key=${`request-${workspace.workspaceId}`}
              for update`;
            acquired.resolve(Number(backend.pid));
            await hold.promise;
          }),
        );
        const blockerPid = await within(
          acquired.promise,
          "acquiring unchanged request-key blocker",
          5_000,
          workDeadline,
        );
        // The grant is after this pre-call database observation and before the
        // blocked DELETE. Therefore C_blocked < C_before+60 proves it is live at
        // the barrier, while C_blocked+60 is a conservative upper bound on expiry.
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
          await within(
            blocker,
            "releasing unchanged request-key blocker",
            5_000,
            workDeadline,
          );
        }
        const outcome = await within(
          pending,
          "settling expired retention sweep",
          10_000,
          workDeadline,
        );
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
        const [oldMetric] =
          await sql`select id from performance_metric_revisions where workspace_id=${workspace.workspaceId} and id=${seeded.oldMetricId}`;
        const [oldCoverage] =
          await sql`select id from performance_coverage_segments where workspace_id=${workspace.workspaceId} and id=${seeded.oldCoverageId}`;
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
        expect(currentAttribution).toMatchObject({
          result_id: seeded.currentResultId,
          touchpoint_id: null,
          state: "unknown_history",
        });
        expect(currentMetricHead?.revision_id).toBe(seeded.currentMetricId);
        expect(oldMetric).toBeUndefined();
        expect(oldCoverage).toBeUndefined();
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
          sql.begin(async (tx) => {
            const [backend] = await tx`select pg_backend_pid()::int as pid`;
            await tx`select id from performance_request_keys
            where workspace_id=${workspace.workspaceId}
              and actor_id=${workspace.ownerId}
              and operation='retention-test'
              and idempotency_key=${`request-${workspace.workspaceId}`}
            for update`;
            acquired.resolve(Number(backend.pid));
            await hold.promise;
          }),
        );
        const blockerPid = await within(
          acquired.promise,
          "acquiring cancellation blocker",
          5_000,
          workDeadline,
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
          await within(
            blocker,
            "releasing cancellation blocker",
            5_000,
            workDeadline,
          );
        }
        const outcome = await within(
          pending,
          "draining cancelled retention operation",
          10_000,
          workDeadline,
        );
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
          sql.begin(async (tx) => {
            const [backend] = await tx`select pg_backend_pid()::int as pid`;
            await tx`select id from identity_workspaces where id=${workspace.workspaceId} for update`;
            acquired.resolve(Number(backend.pid));
            await hold.promise;
          }),
        );
        const blockerPid = await within(
          acquired.promise,
          "acquiring Workspace blocker",
          5_000,
          workDeadline,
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
          await within(
            blocker,
            "releasing Workspace blocker",
            5_000,
            workDeadline,
          );
        }
        const outcome = await within(
          pending,
          "settling Workspace waiter",
          10_000,
          workDeadline,
        );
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
          sql.begin(async (tx) => {
            const [backend] = await tx`select pg_backend_pid()::int as pid`;
            await tx`select id from performance_retention_jobs where workspace_id=${workspace.workspaceId} and run_date=current_date for update`;
            acquired.resolve(Number(backend.pid));
            await hold.promise;
          }),
        );
        const blockerPid = await within(
          acquired.promise,
          "acquiring retention row blocker",
          5_000,
          workDeadline,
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
          await within(
            blocker,
            "releasing retention row blocker",
            5_000,
            workDeadline,
          );
        }
        const outcome = await within(
          pending,
          "settling retention row waiter",
          10_000,
          workDeadline,
        );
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
