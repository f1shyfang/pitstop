import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import * as dbSchema from "@/lib/db/schema";
import {
  requireServiceCapability,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import { PublishingRepository } from "./repository";

const nativeDatabase = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: () => nativeDatabase.current as AppDb }));

const nativeUrl =
  process.env.SLOWLANE_TEST_PUBLISHING_FINISH_DATABASE_URL_UNPOOLED;
const nativeOptIn = process.env.SLOWLANE_TEST_PUBLISHING_FINISH_NATIVE === "1";
const canonicalHashes: Record<string, string> = {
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
};
const migrationRoot = fileURLToPath(
  new URL("../../../../drizzle/", import.meta.url),
);
const targetName = "slowlane_test_publishing_finish_lease_20261026";
const serviceToken = "publishing-finish-native-test-token-0123456789";
const native = describe.skipIf(!nativeUrl || !nativeOptIn)(
  "Publishing finish lease fence on guarded native PostgreSQL",
  () => {
    const ownedSchema = `publishing_finish_${randomUUID().replaceAll("-", "")}`;
    let admin: ReturnType<typeof postgres> | undefined;
    let observer: ReturnType<typeof postgres> | undefined;
    let seedClient: ReturnType<typeof postgres> | undefined;
    let applicationDb: AppDb | undefined;
    let schemaCreated = false;
    let previousDatabase: unknown;
    let previousToken: string | undefined;
    let previousScopes: string | undefined;
    let previousFetchDescriptor: PropertyDescriptor | undefined;
    let outboundCalls = 0;
    const ownedClients: ReturnType<typeof postgres>[] = [];

    function guardedUrl() {
      if (!nativeUrl)
        throw new Error("Dedicated Publishing finish target is not configured");
      if (!nativeOptIn)
        throw new Error("Dedicated Publishing finish native opt-in is absent");
      const url = new URL(nativeUrl);
      if (
        !["postgres:", "postgresql:"].includes(url.protocol) ||
        url.hostname !== "127.0.0.1" ||
        url.port !== "55432" ||
        url.pathname !== `/${targetName}` ||
        decodeURIComponent(url.username) !== "slowlane_test" ||
        url.password ||
        url.search ||
        url.hash ||
        nativeUrl === process.env.DATABASE_URL ||
        nativeUrl === process.env.DATABASE_URL_UNPOOLED ||
        nativeUrl === process.env.TEST_DATABASE_URL ||
        nativeUrl === process.env.TEST_DATABASE_URL_UNPOOLED
      )
        throw new Error("Dedicated Publishing finish target URL is invalid");
      return url;
    }

    function makeClient(applicationName: string, max = 1) {
      if (!admin) throw new Error("Guarded native target is not connected");
      const client = postgres(guardedUrl().toString(), {
        max,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: `"${ownedSchema}",public`,
          application_name: applicationName,
          statement_timeout: 15_000,
          lock_timeout: 5_000,
        },
        onnotice: () => {},
      });
      ownedClients.push(client);
      return client;
    }

    async function closeClient(client: ReturnType<typeof postgres>) {
      await client.end({ timeout: 5 });
      const index = ownedClients.indexOf(client);
      if (index >= 0) ownedClients.splice(index, 1);
    }

    function issueCapability() {
      process.env.INTERNAL_JOB_TOKEN = serviceToken;
      process.env.INTERNAL_JOB_SCOPES = "publishing.jobs.run";
      return requireServiceCapability(
        new Request("http://127.0.0.1:3200/api/internal/publishing", {
          headers: { authorization: `Bearer ${serviceToken}` },
        }),
        "publishing.jobs.run",
      );
    }

    function settle<T>(promise: Promise<T>) {
      return promise.then(
        (value) => ({ status: "fulfilled" as const, value }),
        (reason: unknown) => ({ status: "rejected" as const, reason }),
      );
    }

    async function within<T>(promise: Promise<T>, label: string, ms = 8_000) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          promise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Timed out waiting for ${label}`)),
              ms,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    async function readJob(jobId: string) {
      if (!seedClient)
        throw new Error("Native Publishing seed client is absent");
      const [row] = await seedClient.unsafe(
        `select * from "${ownedSchema}".publishing_jobs where id=$1`,
        [jobId],
      );
      return row as Record<string, unknown> | undefined;
    }

    async function createWorkspace(actorId: string) {
      if (!seedClient)
        throw new Error("Native Publishing seed client is absent");
      const workspaceId = randomUUID();
      await seedClient.begin(async (tx) => {
        await tx`insert into users(id,email,clerk_user_id)
          values (${actorId},${`publishing-${actorId}@example.test`},${`publishing_${actorId}`})`;
        await tx`insert into identity_workspaces(id,name,owner_user_id)
          values (${workspaceId},'Publishing finish fixture',${actorId})`;
        await tx`insert into identity_memberships(workspace_id,user_id)
          values (${workspaceId},${actorId})`;
      });
      return workspaceId;
    }

    async function createJob(
      workspaceId: string,
      ownerId: string,
      leaseSeconds: number,
    ) {
      if (!seedClient)
        throw new Error("Native Publishing seed client is absent");
      const placementId = randomUUID();
      const jobId = randomUUID();
      await seedClient`
        insert into publishing_placements
          (id,workspace_id,request_key,request_digest,created_by)
        values (${placementId},${workspaceId},${randomUUID()},'finish-lease-native',${ownerId})
      `;
      await seedClient`
        insert into publishing_jobs
          (id,workspace_id,placement_id,initiator_user_id,job_kind,status,reason,
           not_before,lease_until,fence,effect_started_at,attempts,created_at)
        values (${jobId},${workspaceId},${placementId},${ownerId},'publish','leased',
          'original reason',clock_timestamp()-interval '1 minute',
          clock_timestamp()+(${leaseSeconds} * interval '1 second'),7,
          clock_timestamp()-interval '5 minutes',4,clock_timestamp()-interval '10 minutes')
      `;
      return jobId;
    }

    async function finish(
      workspaceId: string,
      ownerId: string,
      override: (tx: AppTx) => Promise<boolean>,
    ) {
      return withServiceWorkspaceMutation(
        issueCapability(),
        { workspaceId, initiatorUserId: ownerId },
        "owner",
        override,
      );
    }

    async function waitForJobBlocker(
      applicationName: string,
      jobId: string,
      blockerPid: number,
    ) {
      if (!observer) throw new Error("Native observer is not connected");
      const deadline = Date.now() + 2_500;
      while (Date.now() < deadline) {
        const [activity] = await observer.unsafe(
          `select a.pid,
                  a.datname,
                  a.wait_event_type,
                  a.query,
                  a.query_start,
                  a.xact_start,
                  pg_blocking_pids(a.pid) as blocker_pids,
                  j.lease_until,
                  clock_timestamp() as observed_at
           from pg_stat_activity a
           join "${ownedSchema}".publishing_jobs j on j.id=$1
           where a.application_name=$2`,
          [jobId, applicationName],
        );
        if (
          activity?.wait_event_type === "Lock" &&
          activity.pid > 0 &&
          activity.datname === targetName &&
          activity.query?.includes("publishing_jobs") &&
          activity.query_start < activity.lease_until &&
          activity.xact_start < activity.lease_until &&
          activity.observed_at < activity.lease_until &&
          activity.blocker_pids.includes(blockerPid)
        )
          return activity;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error(
        "Publishing finish waiter did not observe the live job lock",
      );
    }

    async function waitUntilExpired(jobId: string) {
      if (!observer) throw new Error("Native observer is not connected");
      const deadline = Date.now() + 5_000;
      while (Date.now() < deadline) {
        const [row] = await observer.unsafe(
          `select lease_until, clock_timestamp() as observed_at
           from "${ownedSchema}".publishing_jobs where id=$1`,
          [jobId],
        );
        if (row && row.observed_at >= row.lease_until) return row;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      throw new Error("Publishing finish lease did not expire before deadline");
    }

    beforeAll(async () => {
      previousDatabase = nativeDatabase.current;
      previousToken = process.env.INTERNAL_JOB_TOKEN;
      previousScopes = process.env.INTERNAL_JOB_SCOPES;
      previousFetchDescriptor = Object.getOwnPropertyDescriptor(
        globalThis,
        "fetch",
      );
      outboundCalls = 0;
      globalThis.fetch = async () => {
        outboundCalls += 1;
        throw new Error(
          "Unexpected outbound request blocked by native fixture",
        );
      };
      process.env.INTERNAL_JOB_TOKEN = serviceToken;
      process.env.INTERNAL_JOB_SCOPES = "publishing.jobs.run";
      const url = guardedUrl();
      const expectedOid = Number(
        process.env.SLOWLANE_TEST_PUBLISHING_FINISH_DATABASE_OID,
      );
      const expectedAddress =
        process.env.SLOWLANE_TEST_PUBLISHING_FINISH_SERVER_ADDRESS;
      const expectedPort = Number(
        process.env.SLOWLANE_TEST_PUBLISHING_FINISH_SERVER_PORT,
      );
      const expectedPostmasterStart =
        process.env.SLOWLANE_TEST_PUBLISHING_FINISH_POSTMASTER_START;
      if (
        !Number.isSafeInteger(expectedOid) ||
        expectedOid <= 0 ||
        !expectedAddress ||
        !Number.isSafeInteger(expectedPort) ||
        expectedPort <= 0 ||
        !expectedPostmasterStart
      )
        throw new Error("Publishing finish target attestation is incomplete");

      admin = postgres(url.toString(), {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: { statement_timeout: 15_000, lock_timeout: 5_000 },
        onnotice: () => {},
      });
      const [identity] = await admin`
        select current_database() as database_name,
               session_user as session_user,
               current_user as current_user,
               d.oid::text as database_oid,
               pg_get_userbyid(d.datdba) as database_owner,
               current_setting('server_version_num')::int as version_num,
               inet_server_addr()::text as server_address,
               inet_server_port() as server_port,
               pg_postmaster_start_time()::text as postmaster_start
        from pg_database d where d.datname=current_database()
      `;
      if (
        identity?.database_name !== targetName ||
        identity.session_user !== "slowlane_test" ||
        identity.current_user !== "slowlane_test" ||
        identity.database_owner !== "slowlane_test" ||
        Number(identity.database_oid) !== expectedOid ||
        identity.version_num !== 180006 ||
        identity.server_address !== expectedAddress ||
        Number(identity.server_port) !== expectedPort ||
        identity.postmaster_start !== expectedPostmasterStart
      )
        throw new Error("Publishing finish target identity changed");

      await admin.unsafe(`create schema "${ownedSchema}"`);
      schemaCreated = true;
      const appClient = makeClient(
        `publishing-finish-main-${ownedSchema.slice(-8)}`,
        3,
      );
      seedClient = makeClient(
        `publishing-finish-seed-${ownedSchema.slice(-8)}`,
        2,
      );
      observer = makeClient(
        `publishing-finish-observer-${ownedSchema.slice(-8)}`,
      );
      applicationDb = drizzle(appClient, {
        schema: dbSchema,
      }) as unknown as AppDb;
      nativeDatabase.current = applicationDb;

      for (const [name, expectedHash] of Object.entries(canonicalHashes)) {
        const canonical = await readFile(`${migrationRoot}/${name}`, "utf8");
        if (
          createHash("sha256").update(canonical).digest("hex") !== expectedHash
        )
          throw new Error(`Canonical fixture migration changed: ${name}`);
        // Only canonical public-schema qualification is adapted after hashing.
        const migration = canonical
          .replaceAll('"public".', `"${ownedSchema}".`)
          .replaceAll(/(^|[\s,(])public\./gm, `$1"${ownedSchema}".`);
        for (const statement of migration
          .split(/-->\s*statement-breakpoint/g)
          .map((part) => part.trim())
          .filter(Boolean))
          await seedClient.unsafe(statement);
      }
    }, 60_000);

    afterAll(async () => {
      const cleanupErrors: unknown[] = [];
      try {
        expect(outboundCalls).toBe(0);
      } catch (error) {
        cleanupErrors.push(error);
      } finally {
        nativeDatabase.current = previousDatabase;
        if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
        else process.env.INTERNAL_JOB_TOKEN = previousToken;
        if (previousScopes === undefined)
          delete process.env.INTERNAL_JOB_SCOPES;
        else process.env.INTERNAL_JOB_SCOPES = previousScopes;
        try {
          const closed = await Promise.allSettled(
            ownedClients.map((client) => client.end({ timeout: 5 })),
          );
          for (const result of closed)
            if (result.status === "rejected") cleanupErrors.push(result.reason);
          if (admin && schemaCreated)
            await admin.unsafe(
              `drop schema if exists "${ownedSchema}" cascade`,
            );
        } catch (error) {
          cleanupErrors.push(error);
        } finally {
          if (admin) {
            try {
              await admin.end({ timeout: 5 });
            } catch (error) {
              cleanupErrors.push(error);
            }
          }
          if (previousFetchDescriptor)
            Object.defineProperty(globalThis, "fetch", previousFetchDescriptor);
          else Reflect.deleteProperty(globalThis, "fetch");
        }
      }
      if (cleanupErrors.length)
        throw new AggregateError(
          cleanupErrors,
          "Publishing native sentinel or cleanup failed",
        );
    }, 25_000);

    it("finishes a live leased job and rolls the result back with its caller", async () => {
      if (!seedClient || !applicationDb)
        throw new Error("Native fixture is not connected");
      const ownerId = randomUUID();
      const workspaceId = await createWorkspace(ownerId);
      const jobId = await createJob(workspaceId, ownerId, 60);
      const before = await readJob(jobId);
      const result = await finish(workspaceId, ownerId, (tx) =>
        new PublishingRepository(tx, workspaceId).finishJob({
          jobId,
          fence: 7,
          status: "complete",
          reason: null,
        }),
      );
      expect(result).toBe(true);
      const after = await readJob(jobId);
      expect(after).toEqual({
        ...before,
        status: "complete",
        reason: null,
        lease_until: null,
      });

      const rollbackJob = await createJob(workspaceId, ownerId, 60);
      const rollbackBefore = await readJob(rollbackJob);
      await expect(
        withServiceWorkspaceMutation(
          issueCapability(),
          { workspaceId, initiatorUserId: ownerId },
          "owner",
          async (tx) => {
            const finished = await new PublishingRepository(
              tx,
              workspaceId,
            ).finishJob({
              jobId: rollbackJob,
              fence: 7,
              status: "attention",
              reason: "rolled back",
              notBefore: new Date(Date.now() + 120_000),
            });
            expect(finished).toBe(true);
            throw new Error("caller rollback");
          },
        ),
      ).rejects.toThrow("caller rollback");
      expect(await readJob(rollbackJob)).toEqual(rollbackBefore);
    }, 30_000);

    it("rejects finish when an unchanged row lock outlives the live lease", async () => {
      if (!seedClient || !applicationDb || !observer)
        throw new Error("Native fixture is not connected");
      const ownerId = randomUUID();
      const workspaceId = await createWorkspace(ownerId);
      const jobId = await createJob(workspaceId, ownerId, 3);
      const before = await readJob(jobId);
      const [liveStart] = await observer.unsafe(
        `select clock_timestamp() as observed_at, lease_until
         from "${ownedSchema}".publishing_jobs where id=$1`,
        [jobId],
      );
      expect(liveStart.observed_at < liveStart.lease_until).toBe(true);

      const blockerName = `publishing-finish-blocker-${ownedSchema.slice(-8)}`;
      const blocker = makeClient(blockerName);
      let releaseBlocker!: () => void;
      let blocked!: () => void;
      const releaseGate = new Promise<void>(
        (resolve) => (releaseBlocker = resolve),
      );
      const blockerReady = new Promise<void>((resolve) => (blocked = resolve));
      let blockerPid = 0;
      const blockerOperation = settle(
        blocker.begin(async (tx) => {
          const [pidRow] = await tx`select pg_backend_pid()::int as pid`;
          blockerPid = pidRow.pid;
          await tx.unsafe(
            `select id from "${ownedSchema}".publishing_jobs
             where workspace_id=$1 and id=$2 for update`,
            [workspaceId, jobId],
          );
          blocked();
          await releaseGate;
        }),
      );

      const waiterName = `publishing-finish-waiter-${ownedSchema.slice(-8)}`;
      const waiter = makeClient(waiterName);
      nativeDatabase.current = drizzle(waiter, {
        schema: dbSchema,
      }) as unknown as AppDb;
      const finishOutcome = settle(
        withServiceWorkspaceMutation(
          issueCapability(),
          { workspaceId, initiatorUserId: ownerId },
          "owner",
          (tx) =>
            new PublishingRepository(tx, workspaceId).finishJob({
              jobId,
              fence: 7,
              status: "complete",
              reason: "must not finish after expiry",
            }),
        ),
      );
      try {
        await within(blockerReady, "job blocker acquisition", 2_500);
        const blockedActivity = await waitForJobBlocker(
          waiterName,
          jobId,
          blockerPid,
        );
        expect(blockedActivity.query_start < blockedActivity.lease_until).toBe(
          true,
        );
        const expired = await waitUntilExpired(jobId);
        expect(expired.observed_at >= expired.lease_until).toBe(true);
        releaseBlocker();
        expect(
          await within(blockerOperation, "blocker release", 4_000),
        ).toMatchObject({
          status: "fulfilled",
        });
        expect(
          await within(finishOutcome, "finish waiter result", 4_000),
        ).toMatchObject({
          status: "fulfilled",
          value: false,
        });
      } finally {
        releaseBlocker();
        await Promise.all([
          within(blockerOperation, "blocker cleanup", 4_000).catch(
            () => undefined,
          ),
          within(finishOutcome, "finish waiter cleanup", 4_000).catch(
            () => undefined,
          ),
        ]);
        await Promise.all([closeClient(waiter), closeClient(blocker)]);
      }
      nativeDatabase.current = applicationDb;
      expect(await readJob(jobId)).toEqual(before);
    }, 30_000);
  },
);

void native;
