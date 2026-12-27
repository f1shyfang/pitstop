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
import type { ProviderPage } from "./provider-adapter";
import {
  claimSyncBatch,
  claimSyncRun,
  finishSync,
  listRunnableSyncIds,
  persistProviderPage,
} from "./repository";

const performanceSyncClockDbRef = vi.hoisted(() => ({
  current: null as unknown,
}));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () =>
      (performanceSyncClockDbRef.current as ReturnType<
        typeof actual.getDb
      > | null) ?? actual.getDb(),
  };
});

const nativeUrl = process.env.SLOWLANE_PERFORMANCE_SYNC_CLOCK_DATABASE_URL;
const targetDatabase = "slowlane_test_performance_sync_clock_20261026";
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

describe.skipIf(!nativeUrl && !clockTestUrl)(
  "Performance sync lease clocks on guarded native PostgreSQL",
  () => {
    let canonical: Awaited<ReturnType<typeof openClockFixture>> | undefined;
    let admin: ReturnType<typeof postgres> | undefined;
    let observer: ReturnType<typeof postgres> | undefined;
    let fixture: ReturnType<typeof postgres> | undefined;
    let serviceClient: ReturnType<typeof postgres> | undefined;
    let previousDb: unknown;
    let previousFetch: typeof globalThis.fetch | undefined;
    let schemaCreated = false;
    let previousScopes: string | undefined;
    let previousToken: string | undefined;
    let schema = `performance_sync_clock_${randomUUID().replaceAll("-", "")}`;
    const ownerId = randomUUID();
    const workspaceId = randomUUID();
    const rangeStart = new Date("2026-06-01T00:00:00.000Z");
    const rangeEnd = new Date("2026-06-02T00:00:00.000Z");
    const serviceApplication = "performance-sync-clock-service";

    function guardedUrl() {
      if (!nativeUrl)
        throw new Error("Performance sync clock database is not configured");
      const url = new URL(nativeUrl);
      if (
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        url.hostname !== "127.0.0.1" ||
        url.port !== "55432" ||
        url.pathname !== `/${targetDatabase}` ||
        decodeURIComponent(url.username) !== "slowlane_test" ||
        url.search ||
        url.hash ||
        nativeUrl === process.env.DATABASE_URL ||
        nativeUrl === process.env.DATABASE_URL_UNPOOLED ||
        nativeUrl === process.env.TEST_DATABASE_URL ||
        nativeUrl === process.env.TEST_DATABASE_URL_UNPOOLED
      )
        throw new Error("Performance sync clock database identity is invalid");
      return url;
    }

    async function prepareSchema() {
      if (clockTestUrl) {
        canonical = await openClockFixture(clockTestUrl, nativeUrl);
        admin = canonical.client;
        schema = canonical.namespace;
        return new URL(clockTestUrl);
      }
      const url = guardedUrl();
      const expectedOid = Number(
        process.env.SLOWLANE_PERFORMANCE_SYNC_CLOCK_EXPECTED_DATABASE_OID,
      );
      const expectedAddress =
        process.env.SLOWLANE_PERFORMANCE_SYNC_CLOCK_EXPECTED_SERVER_ADDRESS;
      const expectedPort = Number(
        process.env.SLOWLANE_PERFORMANCE_SYNC_CLOCK_EXPECTED_SERVER_PORT,
      );
      const [expectedAddressHost, expectedAddressPrefix] = (
        expectedAddress ?? ""
      ).split("/");
      const expectedAddressFamily = expectedAddressHost
        ? isIP(expectedAddressHost)
        : 0;
      const validAddressPrefix =
        expectedAddressPrefix === undefined ||
        (/^\d+$/.test(expectedAddressPrefix) &&
          Number(expectedAddressPrefix) <=
            (expectedAddressFamily === 4
              ? 32
              : expectedAddressFamily === 6
                ? 128
                : 0));
      if (
        !Number.isSafeInteger(expectedOid) ||
        expectedOid <= 0 ||
        !expectedAddress ||
        expectedAddress.split("/").length > 2 ||
        expectedAddressFamily === 0 ||
        !validAddressPrefix ||
        !Number.isSafeInteger(expectedPort) ||
        expectedPort < 1 ||
        expectedPort > 65535
      )
        throw new Error(
          "Performance sync clock target attestation is incomplete",
        );

      admin = postgres(url.toString(), {
        max: 2,
        prepare: false,
        connect_timeout: 10,
        connection: {
          application_name: "performance-sync-clock-admin",
          statement_timeout: 10_000,
          lock_timeout: 5_000,
        },
      });
      const [identity] = await admin`
        select current_database() as database_name,
               current_user as role_name,
               d.oid::text as database_oid,
               pg_get_userbyid(d.datdba) as database_owner,
               current_setting('server_version_num')::int as version,
               inet_server_addr()::text as server_address,
               inet_server_port() as server_port
        from pg_database d where d.datname=current_database()
      `;
      if (
        identity?.database_name !== targetDatabase ||
        identity?.role_name !== "slowlane_test" ||
        identity?.database_owner !== "slowlane_test" ||
        Number(identity?.database_oid) !== expectedOid ||
        Number(identity?.version) !== 180006 ||
        identity?.server_address !== expectedAddress ||
        Number(identity?.server_port) !== expectedPort
      )
        throw new Error("Performance sync clock database identity is invalid");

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
      previousDb = performanceSyncClockDbRef.current;
      previousFetch = globalThis.fetch;
      previousScopes = process.env.INTERNAL_JOB_SCOPES;
      previousToken = process.env.INTERNAL_JOB_TOKEN;
      globalThis.fetch = (async () => {
        throw new Error(
          "Unexpected outbound request in Performance sync clock test",
        );
      }) as typeof fetch;
      const url = await prepareSchema();
      observer = postgres(url.toString(), {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: {
          application_name: "performance-sync-clock-observer",
          search_path: `"${schema}",public`,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
        },
      });
      fixture = postgres(url.toString(), {
        max: 8,
        prepare: false,
        connect_timeout: 10,
        connection: {
          application_name: "performance-sync-clock-fixture",
          search_path: `"${schema}",public`,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
        },
      });
      if (!canonical) await applyLegacyPrefix(fixture);
      serviceClient = postgres(url.toString(), {
        max: 8,
        prepare: false,
        connect_timeout: 10,
        connection: {
          application_name: serviceApplication,
          search_path: `"${schema}",public`,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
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
      performanceSyncClockDbRef.current = transactionLocalDb;
      process.env.INTERNAL_JOB_SCOPES = "performance.jobs.run";
      process.env.INTERNAL_JOB_TOKEN =
        "synthetic-performance-sync-clock-test-token-123456789";
      await getDb().transaction(async (tx) => {
        await tx.execute(
          drizzleSql`insert into users(id,email) values(${ownerId},${`sync-clock-${ownerId}@fixture.invalid`})`,
        );
        await tx.execute(
          drizzleSql`insert into identity_workspaces(id,name,owner_user_id) values(${workspaceId},'Performance sync clock fixture',${ownerId})`,
        );
        await tx.execute(
          drizzleSql`insert into identity_memberships(workspace_id,user_id) values(${workspaceId},${ownerId})`,
        );
      });
    }, clockSetupTimeout);

    afterAll(async () => {
      performanceSyncClockDbRef.current = previousDb ?? null;
      if (previousFetch) globalThis.fetch = previousFetch;
      if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previousToken;
      if (serviceClient) await serviceClient.end();
      if (fixture) await fixture.end();
      if (observer) await observer.end();
      if (admin && schemaCreated)
        await admin.unsafe(`drop schema if exists "${schema}" cascade`);
      if (canonical) await canonical.close();
      else if (admin) await admin.end();
    });

    async function seedRun(
      input: {
        status?: "queued" | "running";
        attempt?: number;
        fence?: number;
        generation?: number;
        leaseSeconds?: number;
        nextAttemptSeconds?: number | null;
        sourceState?: "active" | "unavailable" | "disabled" | "failed";
      } = {},
    ) {
      if (!fixture)
        throw new Error("Performance sync clock fixture is unavailable");
      const sourceId = randomUUID();
      const runId = randomUUID();
      const generation = input.generation ?? 1;
      const status = input.status ?? "running";
      const leaseSeconds = input.leaseSeconds ?? 300;
      const nextAttemptSeconds = input.nextAttemptSeconds ?? null;
      await fixture`
        insert into performance_sources(id,workspace_id,source_key,provider,state,fetch_generation,capabilities)
        values(${sourceId},${workspaceId},${`source-${sourceId}`},'youtube',${input.sourceState ?? "active"},${generation},${fixture.json({ metrics: ["views"] })})
      `;
      await fixture`
        insert into performance_sync_runs(id,workspace_id,source_id,request_key,initiator_user_id,range_start,range_end,status,attempt,lease_fence,fetch_generation,lease_until,next_attempt_at)
        values(${runId},${workspaceId},${sourceId},${`request-${runId}`},${ownerId},${rangeStart},${rangeEnd},${status},${input.attempt ?? 1},${input.fence ?? 1},${generation},
          clock_timestamp()+(${leaseSeconds} * interval '1 second'),
          CASE WHEN ${nextAttemptSeconds}::int IS NULL THEN NULL ELSE clock_timestamp()+(${nextAttemptSeconds} * interval '1 second') END)
      `;
      return { sourceId, runId };
    }

    function validPage(
      input: { cursor?: string | null; final?: boolean } = {},
    ): ProviderPage {
      const normalized = {
        logicalKey: "account:views:2026-06-01",
        metric: "views" as const,
        definitionVersion: "views-v1",
        intervalStart: rangeStart.toISOString(),
        intervalEnd: rangeEnd.toISOString(),
        kind: "interval" as const,
        value: "12",
        amountMinor: null,
        currency: null,
        dimensions: {},
      };
      return {
        observations: [
          {
            ...normalized,
            revisionKey: "page-1",
            revisionOrder: 1,
            payloadHash: createHash("sha256")
              .update(JSON.stringify(normalized))
              .digest("hex"),
            providerAsOf: rangeEnd.toISOString(),
          },
        ],
        cursor: input.cursor === undefined ? "next-page" : input.cursor,
        completeThrough: input.final ? rangeEnd.toISOString() : null,
        rangeComplete: input.final ?? false,
        coverage: [
          {
            metric: "views",
            definitionVersion: "views-v1",
            dimensions: {},
            start: rangeStart.toISOString(),
            end: rangeEnd.toISOString(),
            complete: true,
            baselineAvailable: false,
          },
        ],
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
          return callback(tx);
        },
      );
    }

    async function commitPage(
      sourceId: string,
      runId: string,
      page: ProviderPage = validPage(),
      afterSave?: (tx: AppTx) => Promise<void>,
    ) {
      return serviceMutation(async (tx) => {
        const saved = await persistProviderPage({
          workspaceId,
          runId,
          sourceId,
          fence: 1,
          page,
          transaction: tx,
        });
        await afterSave?.(tx);
        return saved;
      });
    }

    async function waitForLockWait(queryFragment: string) {
      if (!admin)
        throw new Error(
          "Performance sync clock admin connection is unavailable",
        );
      const deadline = Date.now() + 6_000;
      while (Date.now() < deadline) {
        const [activity] = await admin`
          select pid,wait_event_type,wait_event,query
          from pg_stat_activity
          where datname=current_database()
            and application_name=${serviceApplication}
            and wait_event_type='Lock'
            and query ilike ${`%${queryFragment}%`}
          limit 1
        `;
        if (activity) return activity;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`No observed PostgreSQL lock wait for ${queryFragment}`);
    }

    async function waitUntilExpired(runId: string) {
      if (!observer)
        throw new Error(
          "Performance sync clock observer connection is unavailable",
        );
      const deadline = Date.now() + 6_000;
      while (Date.now() < deadline) {
        const [row] = await observer`
          select lease_until < clock_timestamp() as expired
          from performance_sync_runs where workspace_id=${workspaceId} and id=${runId}
        `;
        if (row?.expired) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`Database clock did not pass lease expiry for ${runId}`);
    }

    async function pageEffectCounts(sourceId: string) {
      if (!fixture)
        throw new Error("Performance sync clock fixture is unavailable");
      const [counts] = await fixture`
        select
          (select count(*)::int from performance_metric_revisions where workspace_id=${workspaceId} and source_id=${sourceId}) as revisions,
          (select count(*)::int from performance_metric_heads where workspace_id=${workspaceId} and source_id=${sourceId}) as heads,
          (select count(*)::int from performance_sync_coverage_staging where workspace_id=${workspaceId} and source_id=${sourceId}) as staging,
          (select count(*)::int from performance_coverage_segments where workspace_id=${workspaceId} and source_id=${sourceId}) as coverage
      `;
      return counts;
    }

    it.each([
      ["cursor renewal", validPage()],
      ["final completion", validPage({ cursor: null, final: true })],
    ] as const)(
      "rejects %s after a real source-row wait crosses database lease expiry",
      async (_branch, page) => {
        if (!fixture || !admin)
          throw new Error("Performance sync clock fixture is unavailable");
        const seeded = await seedRun({ leaseSeconds: 2 });
        let signalLocked!: () => void;
        let releaseLock!: () => void;
        const locked = new Promise<void>((resolve) => (signalLocked = resolve));
        const release = new Promise<void>((resolve) => (releaseLock = resolve));
        const blocker = fixture.begin(async (tx) => {
          await tx`select id from performance_sources where workspace_id=${workspaceId} and id=${seeded.sourceId} for update`;
          signalLocked();
          await release;
        });
        await locked;
        const pending = commitPage(seeded.sourceId, seeded.runId, page).then(
          (value) => ({ value }),
          (error: unknown) => ({ error }),
        );
        try {
          const observed = await waitForLockWait("performance_sources");
          expect(Number(observed.pid)).toBeGreaterThan(0);
          await waitUntilExpired(seeded.runId);
        } finally {
          releaseLock();
          await blocker;
        }
        const result = await pending;
        expect("error" in result).toBe(true);
        if ("error" in result)
          expect(result.error).toMatchObject({ code: "CONFLICT", status: 409 });
        const [run] = await fixture`
          select status,cursor,lease_fence,fetch_generation from performance_sync_runs
          where workspace_id=${workspaceId} and id=${seeded.runId}
        `;
        expect(run).toMatchObject({
          status: "running",
          cursor: null,
          lease_fence: "1",
          fetch_generation: "1",
        });
        expect(await pageEffectCounts(seeded.sourceId)).toMatchObject({
          revisions: 0,
          heads: 0,
          staging: 0,
          coverage: 0,
        });
      },
    );

    it("does not finish after waiting on an unchanged exact run row beyond expiry", async () => {
      if (!fixture)
        throw new Error("Performance sync clock fixture is unavailable");
      const seeded = await seedRun({ leaseSeconds: 2 });
      let signalLocked!: () => void;
      let releaseLock!: () => void;
      const locked = new Promise<void>((resolve) => (signalLocked = resolve));
      const release = new Promise<void>((resolve) => (releaseLock = resolve));
      const blocker = fixture.begin(async (tx) => {
        await tx`select id from performance_sync_runs where workspace_id=${workspaceId} and id=${seeded.runId} for update`;
        signalLocked();
        await release;
      });
      await locked;
      const pending = serviceMutation((tx) =>
        finishSync({
          workspaceId,
          runId: seeded.runId,
          fence: 1,
          status: "succeeded",
          transaction: tx,
        }),
      ).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      try {
        const activity = await waitForLockWait("performance_sync_runs");
        expect(Number(activity.pid)).toBeGreaterThan(0);
        await waitUntilExpired(seeded.runId);
      } finally {
        releaseLock();
        await blocker;
      }
      const result = await pending;
      expect("error" in result).toBe(true);
      if ("error" in result)
        expect(result.error).toMatchObject({ code: "CONFLICT", status: 409 });
      const [run] = await fixture`
        select status,attempt,lease_fence,lease_until,next_attempt_at from performance_sync_runs
        where workspace_id=${workspaceId} and id=${seeded.runId}
      `;
      expect(run).toMatchObject({
        status: "running",
        attempt: 1,
        lease_fence: "1",
      });
      expect(run.lease_until).not.toBeNull();
      expect(run.next_attempt_at).toBeNull();
    });

    it("reclaims only after the Identity fence wait and grants a full fresh lease", async () => {
      if (!fixture)
        throw new Error("Performance sync clock fixture is unavailable");
      const seeded = await seedRun({ leaseSeconds: 2 });
      let signalLocked!: () => void;
      let releaseLock!: () => void;
      const locked = new Promise<void>((resolve) => (signalLocked = resolve));
      const release = new Promise<void>((resolve) => (releaseLock = resolve));
      const blocker = fixture.begin(async (tx) => {
        await tx`select id from identity_workspaces where id=${workspaceId} for update`;
        signalLocked();
        await release;
      });
      await locked;
      const pending = serviceMutation((tx) =>
        claimSyncRun(seeded.runId, tx, 60),
      );
      try {
        const activity = await waitForLockWait("identity_workspaces");
        expect(Number(activity.pid)).toBeGreaterThan(0);
        await waitUntilExpired(seeded.runId);
      } finally {
        releaseLock();
        await blocker;
      }
      const claimed = await pending;
      expect(claimed).toMatchObject({
        id: seeded.runId,
        attempt: 2,
        lease_fence: "2",
      });
      const [claimedState] = await fixture`
        select status from performance_sync_runs
        where workspace_id=${workspaceId} and id=${seeded.runId}
      `;
      expect(claimedState.status).toBe("running");
      const [lease] = await fixture`
        select lease_until > clock_timestamp()+interval '59 seconds' as full_lease
        from performance_sync_runs where workspace_id=${workspaceId} and id=${seeded.runId}
      `;
      expect(lease.full_lease).toBe(true);
    });

    it("reclaims only after waiting on the unchanged exact run row and calculates expiry afterward", async () => {
      if (!fixture)
        throw new Error("Performance sync clock fixture is unavailable");
      const seeded = await seedRun({ leaseSeconds: 2 });
      let signalLocked!: () => void;
      let releaseLock!: () => void;
      const locked = new Promise<void>((resolve) => (signalLocked = resolve));
      const release = new Promise<void>((resolve) => (releaseLock = resolve));
      const blocker = fixture.begin(async (tx) => {
        await tx`select id from performance_sync_runs where workspace_id=${workspaceId} and id=${seeded.runId} for update`;
        signalLocked();
        await release;
      });
      await locked;
      const pending = serviceMutation((tx) =>
        claimSyncRun(seeded.runId, tx, 60),
      );
      try {
        const activity = await waitForLockWait("performance_sync_runs");
        expect(Number(activity.pid)).toBeGreaterThan(0);
        await waitUntilExpired(seeded.runId);
      } finally {
        releaseLock();
        await blocker;
      }
      const claimed = await pending;
      expect(claimed).toMatchObject({
        id: seeded.runId,
        attempt: 2,
        lease_fence: "2",
      });
      const [claimedState] = await fixture`
        select status from performance_sync_runs
        where workspace_id=${workspaceId} and id=${seeded.runId}
      `;
      expect(claimedState.status).toBe("running");
      const [lease] = await fixture`
        select lease_until > clock_timestamp()+interval '59 seconds' as full_lease
        from performance_sync_runs where workspace_id=${workspaceId} and id=${seeded.runId}
      `;
      expect(lease.full_lease).toBe(true);
    });

    it("checks retry due time after locking and calculates failure backoff with database time", async () => {
      if (!fixture)
        throw new Error("Performance sync clock fixture is unavailable");
      const futureRetry = await seedRun({
        status: "queued",
        nextAttemptSeconds: 30,
      });
      await expect(
        serviceMutation((tx) => claimSyncRun(futureRetry.runId, tx, 60)),
      ).resolves.toBeNull();
      const [notYetDue] = await fixture`
        select status,attempt,lease_fence from performance_sync_runs
        where workspace_id=${workspaceId} and id=${futureRetry.runId}
      `;
      expect(notYetDue).toMatchObject({
        status: "queued",
        attempt: 1,
        lease_fence: "1",
      });

      const dueRetry = await seedRun({
        status: "queued",
        nextAttemptSeconds: -1,
      });
      const claimed = await serviceMutation((tx) =>
        claimSyncRun(dueRetry.runId, tx, 60),
      );
      expect(claimed).toMatchObject({
        id: dueRetry.runId,
        attempt: 2,
        lease_fence: "2",
      });
      await serviceMutation((tx) =>
        finishSync({
          workspaceId,
          runId: dueRetry.runId,
          fence: 2,
          status: "failed",
          sanitizedError: "controlled_failure",
          transaction: tx,
        }),
      );
      const [backoff] = await fixture`
        select status,next_attempt_at > clock_timestamp()+interval '59 seconds' as fresh_backoff
        from performance_sync_runs where workspace_id=${workspaceId} and id=${dueRetry.runId}
      `;
      expect(backoff).toMatchObject({ status: "queued", fresh_backoff: true });
    });

    it("uses database time for retry-due listing and bounded batch lease grants", async () => {
      const futureRetry = await seedRun({
        status: "queued",
        nextAttemptSeconds: 30,
      });
      const dueRetry = await seedRun({
        status: "queued",
        nextAttemptSeconds: -1,
      });
      const expiredLease = await seedRun({ leaseSeconds: -1 });
      const runnable = (await listRunnableSyncIds(20)) as Array<{ id: string }>;
      const runnableIds = runnable.map((row) => String(row.id));
      expect(runnableIds).toContain(dueRetry.runId);
      expect(runnableIds).toContain(expiredLease.runId);
      expect(runnableIds).not.toContain(futureRetry.runId);

      const claimed = (await claimSyncBatch(
        10,
        60,
        undefined,
        workspaceId,
      )) as Array<{
        id: string;
        lease_fence: string;
        attempt: number;
      }>;
      const claimedIds = claimed.map((row) => String(row.id));
      expect(claimedIds).toContain(dueRetry.runId);
      expect(claimedIds).toContain(expiredLease.runId);
      expect(claimedIds).toContain(futureRetry.runId);
      if (!fixture)
        throw new Error("Performance sync clock fixture is unavailable");
      const [lease] = await fixture`
        select lease_until > clock_timestamp()+interval '59 seconds' as full_lease
        from performance_sync_runs where workspace_id=${workspaceId} and id=${expiredLease.runId}
      `;
      expect(lease.full_lease).toBe(true);
    });

    it("accepts live page renewal, final completion, and terminal completion", async () => {
      if (!fixture)
        throw new Error("Performance sync clock fixture is unavailable");
      const cursorRun = await seedRun();
      await expect(
        commitPage(cursorRun.sourceId, cursorRun.runId),
      ).resolves.toMatchObject({ status: "running", nextCursor: "next-page" });
      const [renewed] = await fixture`
        select lease_until > clock_timestamp()+interval '59 seconds' as renewed,cursor
        from performance_sync_runs where workspace_id=${workspaceId} and id=${cursorRun.runId}
      `;
      expect(renewed).toMatchObject({ renewed: true, cursor: "next-page" });

      const finalRun = await seedRun();
      await expect(
        commitPage(
          finalRun.sourceId,
          finalRun.runId,
          validPage({ cursor: null, final: true }),
        ),
      ).resolves.toMatchObject({ status: "succeeded" });
      const [finalState] =
        await fixture`select status,lease_until from performance_sync_runs where workspace_id=${workspaceId} and id=${finalRun.runId}`;
      expect(finalState).toMatchObject({
        status: "succeeded",
        lease_until: null,
      });

      const finishRun = await seedRun();
      await expect(
        serviceMutation((tx) =>
          finishSync({
            workspaceId,
            runId: finishRun.runId,
            fence: 1,
            status: "succeeded",
            transaction: tx,
          }),
        ),
      ).resolves.toMatchObject({ status: "succeeded" });
      await expect(
        serviceMutation((tx) =>
          finishSync({
            workspaceId,
            runId: finishRun.runId,
            fence: 1,
            status: "succeeded",
            transaction: tx,
          }),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });
    });

    it("rejects stale fences, superseded generations, and inactive sources without page effects", async () => {
      if (!fixture)
        throw new Error("Performance sync clock fixture is unavailable");
      const stale = await seedRun();
      await expect(
        serviceMutation((tx) =>
          persistProviderPage({
            workspaceId,
            runId: stale.runId,
            sourceId: stale.sourceId,
            fence: 9,
            page: validPage(),
            transaction: tx,
          }),
        ),
      ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

      const superseded = await seedRun();
      await fixture`update performance_sources set fetch_generation=2 where workspace_id=${workspaceId} and id=${superseded.sourceId}`;
      await expect(
        commitPage(superseded.sourceId, superseded.runId),
      ).rejects.toMatchObject({ code: "CONFLICT", status: 409 });

      const inactive = await seedRun({ sourceState: "disabled" });
      await expect(
        commitPage(inactive.sourceId, inactive.runId),
      ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE", status: 503 });
      for (const sourceId of [
        stale.sourceId,
        superseded.sourceId,
        inactive.sourceId,
      ])
        expect(await pageEffectCounts(sourceId)).toMatchObject({
          revisions: 0,
          heads: 0,
          staging: 0,
          coverage: 0,
        });
    });

    it("rolls back every page effect and lease renewal when the caller aborts after a valid save", async () => {
      if (!fixture)
        throw new Error("Performance sync clock fixture is unavailable");
      const seeded = await seedRun();
      await expect(
        commitPage(seeded.sourceId, seeded.runId, validPage(), async () => {
          throw new Error("controlled caller rollback");
        }),
      ).rejects.toThrow("controlled caller rollback");
      const [run] = await fixture`
        select status,cursor,lease_fence,fetch_generation from performance_sync_runs
        where workspace_id=${workspaceId} and id=${seeded.runId}
      `;
      expect(run).toMatchObject({
        status: "running",
        cursor: null,
        lease_fence: "1",
        fetch_generation: "1",
      });
      expect(await pageEffectCounts(seeded.sourceId)).toMatchObject({
        revisions: 0,
        heads: 0,
        staging: 0,
        coverage: 0,
      });
    });
  },
);
