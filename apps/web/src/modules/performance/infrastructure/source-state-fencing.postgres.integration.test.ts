import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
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
import { persistProviderPage } from "./repository";

const performanceStateDbRef = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/db", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/db")>();
  return {
    ...actual,
    getDb: () =>
      (performanceStateDbRef.current as ReturnType<
        typeof actual.getDb
      > | null) ?? actual.getDb(),
  };
});
const performanceStateUrl = process.env.SLOWLANE_PERFORMANCE_STATE_DATABASE_URL;
describe.skipIf(!performanceStateUrl && !clockTestUrl)(
  "Performance source-state page commit on guarded native PostgreSQL",
  () => {
    let canonical: Awaited<ReturnType<typeof openClockFixture>> | undefined;
    let admin: ReturnType<typeof postgres> | undefined;
    let fixture: ReturnType<typeof postgres> | undefined;
    let serviceClient: ReturnType<typeof postgres> | undefined;
    let previousDb: unknown;
    let schemaCreated = false;
    let previousScopes: string | undefined;
    let previousToken: string | undefined;
    let schema = `performance_state_${randomUUID().replaceAll("-", "")}`;
    const ownerId = randomUUID();
    const workspaceId = randomUUID();
    const rangeStart = new Date("2026-06-01T00:00:00.000Z");
    const rangeEnd = new Date("2026-06-02T00:00:00.000Z");

    function guardedUrl() {
      if (!performanceStateUrl)
        throw new Error("Performance state test database is not configured");
      const url = new URL(performanceStateUrl);
      if (
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        url.hostname !== "127.0.0.1" ||
        url.port !== "55432" ||
        url.pathname !== "/slowlane_test_performance_state_20261026" ||
        decodeURIComponent(url.username) !== "slowlane_test" ||
        url.search ||
        url.hash ||
        performanceStateUrl === process.env.DATABASE_URL ||
        performanceStateUrl === process.env.DATABASE_URL_UNPOOLED ||
        performanceStateUrl === process.env.TEST_DATABASE_URL ||
        performanceStateUrl === process.env.TEST_DATABASE_URL_UNPOOLED
      )
        throw new Error("Performance state test database identity is invalid");
      return url;
    }

    async function prepareSchema() {
      if (clockTestUrl) {
        canonical = await openClockFixture(clockTestUrl, performanceStateUrl);
        admin = canonical.client;
        schema = canonical.namespace;
        return new URL(clockTestUrl);
      }
      const url = guardedUrl();
      const expectedOid = Number(
        process.env.SLOWLANE_PERFORMANCE_STATE_EXPECTED_DATABASE_OID,
      );
      const expectedAddress =
        process.env.SLOWLANE_PERFORMANCE_STATE_EXPECTED_SERVER_ADDRESS;
      const expectedPort = Number(
        process.env.SLOWLANE_PERFORMANCE_STATE_EXPECTED_SERVER_PORT,
      );
      if (
        !Number.isSafeInteger(expectedOid) ||
        expectedOid <= 0 ||
        !expectedAddress ||
        !Number.isSafeInteger(expectedPort) ||
        expectedPort <= 0
      )
        throw new Error("Performance state test database guard is incomplete");

      admin = postgres(url.toString(), {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: { statement_timeout: 10_000, lock_timeout: 5_000 },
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
        identity?.database_name !==
          "slowlane_test_performance_state_20261026" ||
        identity?.role_name !== "slowlane_test" ||
        identity?.database_owner !== "slowlane_test" ||
        Number(identity?.database_oid) !== expectedOid ||
        Number(identity?.version) !== 180006 ||
        identity?.server_address !== expectedAddress ||
        Number(identity?.server_port) !== expectedPort
      )
        throw new Error("Performance state test database identity is invalid");

      await admin.unsafe(`create schema "${schema}"`);
      schemaCreated = true;
      return url;
    }

    async function applyLegacyPrefix(fixture: ReturnType<typeof postgres>) {
      const migrationNames = [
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
      ];
      for (const name of migrationNames) {
        const migration = (
          await readFile(
            fileURLToPath(
              new URL(`../../../../drizzle/${name}`, import.meta.url),
            ),
            "utf8",
          )
        )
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
      previousDb = performanceStateDbRef.current;
      previousScopes = process.env.INTERNAL_JOB_SCOPES;
      previousToken = process.env.INTERNAL_JOB_TOKEN;
      const url = await prepareSchema();
      fixture = postgres(url.toString(), {
        max: 2,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: `"${schema}",public`,
          statement_timeout: 10_000,
          lock_timeout: 5_000,
        },
      });
      if (!canonical) await applyLegacyPrefix(fixture);
      serviceClient = postgres(url.toString(), {
        max: 4,
        prepare: false,
        connect_timeout: 10,
        connection: {
          application_name: "performance-state-page-commit-test",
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
      performanceStateDbRef.current = transactionLocalDb;
      process.env.INTERNAL_JOB_SCOPES = "performance.jobs.run";
      process.env.INTERNAL_JOB_TOKEN =
        "synthetic-performance-state-test-token-123456789";
      await getDb().transaction(async (tx) => {
        await tx.execute(
          drizzleSql`insert into users(id,email) values(${ownerId},${`source-state-${ownerId}@fixture.invalid`})`,
        );
        await tx.execute(
          drizzleSql`insert into identity_workspaces(id,name,owner_user_id) values(${workspaceId},'Performance state fixture',${ownerId})`,
        );
        await tx.execute(
          drizzleSql`insert into identity_memberships(workspace_id,user_id) values(${workspaceId},${ownerId})`,
        );
      });
    }, clockSetupTimeout);

    afterAll(async () => {
      performanceStateDbRef.current = previousDb ?? null;
      if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previousToken;
      if (serviceClient) await serviceClient.end();
      if (fixture) await fixture.end();
      if (admin && schemaCreated) {
        await admin.unsafe(`drop schema if exists "${schema}" cascade`);
      }
      if (canonical) await canonical.close();
      else if (admin) await admin.end();
    });

    async function seedRunningRun(
      state: "active" | "unavailable" | "disabled" | "failed",
    ) {
      if (!fixture) throw new Error("Performance state fixture is unavailable");
      const sourceId = randomUUID();
      const runId = randomUUID();
      await fixture`
        insert into performance_sources(id,workspace_id,source_key,provider,state,fetch_generation,capabilities)
        values(${sourceId},${workspaceId},${`source-${sourceId}`},'youtube',${state},1,${fixture.json({ metrics: ["views"] })})
      `;
      await fixture`
        insert into performance_sync_runs(id,workspace_id,source_id,request_key,initiator_user_id,range_start,range_end,status,attempt,lease_fence,fetch_generation,lease_until)
        values(${runId},${workspaceId},${sourceId},${`request-${runId}`},${ownerId},${rangeStart},${rangeEnd},'running',1,1,1,now()+interval '5 minutes')
      `;
      return { sourceId, runId };
    }

    function validPage(): ProviderPage {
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
        cursor: "next-page",
        completeThrough: null,
        rangeComplete: false,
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

    async function commitPage(
      sourceId: string,
      runId: string,
      afterSave?: (tx: AppTx) => Promise<void>,
    ) {
      const capability = serviceCapabilityForCli("performance.jobs.run");
      return withServiceWorkspaceMutation(
        capability,
        { workspaceId, initiatorUserId: ownerId },
        "owner",
        async (tx, serviceContext) => {
          expect(serviceContext.role).toBe("owner");
          const saved = await persistProviderPage({
            workspaceId,
            runId,
            sourceId,
            fence: 1,
            page: validPage(),
            transaction: tx,
          });
          await afterSave?.(tx);
          return saved;
        },
      );
    }

    it("persists a valid active-source page in the supplied service transaction", async () => {
      if (!fixture) throw new Error("Performance state fixture is unavailable");
      const seeded = await seedRunningRun("active");
      await commitPage(seeded.sourceId, seeded.runId);
      const [run] = await fixture`
        select status,cursor from performance_sync_runs where workspace_id=${workspaceId} and id=${seeded.runId}
      `;
      const [counts] = await fixture`
        select
          (select count(*)::int from performance_metric_revisions where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as revisions,
          (select count(*)::int from performance_metric_heads where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as heads,
          (select count(*)::int from performance_sync_coverage_staging where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as staging
      `;
      expect(run).toMatchObject({ status: "running", cursor: "next-page" });
      expect(counts).toMatchObject({ revisions: 1, heads: 1, staging: 1 });
    });

    it("rolls back all page writes when the caller transaction fails after save", async () => {
      if (!fixture) throw new Error("Performance state fixture is unavailable");
      const seeded = await seedRunningRun("active");
      await expect(
        commitPage(seeded.sourceId, seeded.runId, async () => {
          throw new Error("controlled transaction rollback");
        }),
      ).rejects.toThrow("controlled transaction rollback");
      const [run] = await fixture`
        select status,cursor,lease_fence,fetch_generation from performance_sync_runs
        where workspace_id=${workspaceId} and id=${seeded.runId}
      `;
      const [counts] = await fixture`
        select
          (select count(*)::int from performance_metric_revisions where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as revisions,
          (select count(*)::int from performance_metric_heads where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as heads,
          (select count(*)::int from performance_sync_coverage_staging where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as staging,
          (select count(*)::int from performance_coverage_segments where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as coverage
      `;
      expect(run).toMatchObject({
        status: "running",
        cursor: null,
        lease_fence: "1",
        fetch_generation: "1",
      });
      expect(counts).toMatchObject({
        revisions: 0,
        heads: 0,
        staging: 0,
        coverage: 0,
      });
    });

    it("observes an inactive source update committed while page save waits for its row lock", async () => {
      if (!fixture || !admin)
        throw new Error("Performance state fixture is unavailable");
      const seeded = await seedRunningRun("active");
      let signalSourceLocked!: () => void;
      let releaseSourceLock!: () => void;
      const sourceLocked = new Promise<void>((resolve) => {
        signalSourceLocked = resolve;
      });
      const releaseBlocker = new Promise<void>((resolve) => {
        releaseSourceLock = resolve;
      });
      const blocker = fixture.begin(async (tx) => {
        await tx`
          select id from performance_sources
          where workspace_id=${workspaceId} and id=${seeded.sourceId}
          for update
        `;
        signalSourceLocked();
        await releaseBlocker;
        await tx`
          update performance_sources set state='disabled'
          where workspace_id=${workspaceId} and id=${seeded.sourceId}
        `;
      });
      await sourceLocked;
      const pending = commitPage(seeded.sourceId, seeded.runId).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      let observedBlockedPageCommit = false;
      try {
        const deadline = Date.now() + 4_000;
        while (Date.now() < deadline) {
          const [activity] = await admin`
            select pid from pg_stat_activity
            where datname=current_database()
              and application_name='performance-state-page-commit-test'
              and wait_event_type='Lock'
              and query ilike '%performance_sources%'
            limit 1
          `;
          if (activity) {
            observedBlockedPageCommit = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      } finally {
        releaseSourceLock();
        await blocker;
      }
      const result = await pending;
      expect(observedBlockedPageCommit).toBe(true);
      expect("error" in result).toBe(true);
      if ("error" in result)
        expect(result.error).toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: "Provider source is not active",
          status: 503,
        });
      const [run] = await fixture`
        select status,cursor,lease_fence,fetch_generation from performance_sync_runs
        where workspace_id=${workspaceId} and id=${seeded.runId}
      `;
      const [counts] = await fixture`
        select
          (select count(*)::int from performance_metric_revisions where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as revisions,
          (select count(*)::int from performance_metric_heads where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as heads,
          (select count(*)::int from performance_sync_coverage_staging where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as staging,
          (select count(*)::int from performance_coverage_segments where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as coverage
      `;
      expect(run).toMatchObject({
        status: "running",
        cursor: null,
        lease_fence: "1",
        fetch_generation: "1",
      });
      expect(counts).toMatchObject({
        revisions: 0,
        heads: 0,
        staging: 0,
        coverage: 0,
      });
    });

    it.each(["unavailable", "disabled", "failed"] as const)(
      "rejects inactive page commits with no writes when source state is %s",
      async (state) => {
        if (!fixture)
          throw new Error("Performance state fixture is unavailable");
        const seeded = await seedRunningRun("active");
        await fixture`
          update performance_sources set state=${state}
          where workspace_id=${workspaceId} and id=${seeded.sourceId}
        `;
        await expect(
          commitPage(seeded.sourceId, seeded.runId),
        ).rejects.toMatchObject({
          code: "PROVIDER_UNAVAILABLE",
          message: "Provider source is not active",
          status: 503,
        });
        const [run] = await fixture`
          select status,cursor,lease_fence,fetch_generation from performance_sync_runs
          where workspace_id=${workspaceId} and id=${seeded.runId}
        `;
        const [counts] = await fixture`
          select
            (select count(*)::int from performance_metric_revisions where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as revisions,
            (select count(*)::int from performance_metric_heads where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as heads,
            (select count(*)::int from performance_sync_coverage_staging where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as staging,
            (select count(*)::int from performance_coverage_segments where workspace_id=${workspaceId} and source_id=${seeded.sourceId}) as coverage,
            (select count(*)::int from identity_audit_events where workspace_id=${workspaceId} and actor_kind='system') as system_audits
        `;
        expect(run).toMatchObject({
          status: "running",
          cursor: null,
          lease_fence: "1",
          fetch_generation: "1",
        });
        expect(counts).toMatchObject({
          revisions: 0,
          heads: 0,
          staging: 0,
          coverage: 0,
          system_audits: 0,
        });
      },
    );
  },
);
