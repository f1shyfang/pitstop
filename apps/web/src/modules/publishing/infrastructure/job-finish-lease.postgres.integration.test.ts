import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import net from "node:net";
import { performance } from "node:perf_hooks";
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
import { creativeDeletionNativeTarget } from "@/test/creative-deletion-native-target";
import { registeredMigrations } from "@/test/registered-native-migrations";
import { applyPublishingConnectionComponentColumns } from "./component-connection-columns.test-fixture";
import { PublishingRepository } from "./repository";

const nativeDatabase = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: () => nativeDatabase.current as AppDb }));

const canonicalUrl = process.env.PUBLISHING_FINISH_CANONICAL_URL;
if (process.env.PUBLISHING_FINISH_NATIVE_REQUIRED === "true" && !canonicalUrl)
  throw new Error("PUBLISHING_FINISH_CANONICAL_URL required");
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

function canonicalTarget(
  raw: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  if (
    Object.keys(env).some((key) =>
      key.startsWith("SLOWLANE_TEST_PUBLISHING_FINISH_"),
    ) ||
    env.TEST_DATABASE_URL !== undefined ||
    env.TEST_DATABASE_URL_UNPOOLED !== undefined
  )
    throw new Error(
      "Publishing finish requires a single dedicated test target",
    );
  const start = env.PUBLISHING_FINISH_POSTMASTER_START;
  if (!start)
    throw new Error("Publishing finish server start attestation required");
  return { target: creativeDeletionNativeTarget(raw, env), start };
}

function assertGuardedSocketTarget(
  port: unknown,
  host: unknown,
  expectedPort = 55432,
) {
  if (host !== "127.0.0.1" || port !== expectedPort)
    throw new Error("Native socket guard blocked a non-target connection");
}

async function runBeforeDeadline<T>(
  operation: () => Promise<T>,
  label: string,
  deadline: number,
  minimumRemainingMs = 0,
) {
  const remaining = deadline - performance.now();
  if (remaining <= minimumRemainingMs)
    throw new Error(`Deadline elapsed before ${label}; operation not started`);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`Timed out waiting for ${label}`)),
          remaining,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function cleanupPhaseDeadlines(now: number, deadline: number) {
  return {
    initialSettlement: Math.min(deadline, now + 3_000),
    cancelAndDrain: deadline - 5_000,
  };
}

function installSocketGuard(expectedPort = 55432) {
  const descriptor = Object.getOwnPropertyDescriptor(
    net.Socket.prototype,
    "connect",
  );
  if (!descriptor || typeof descriptor.value !== "function")
    throw new Error("Native socket guard could not inspect net.Socket.connect");
  const original = descriptor.value as (...args: unknown[]) => unknown;
  Object.defineProperty(net.Socket.prototype, "connect", {
    ...descriptor,
    value: function guardedConnect(this: net.Socket, ...args: unknown[]) {
      const [first, second] = args;
      if (typeof first === "object" && first !== null) {
        const options = first as {
          port?: unknown;
          host?: unknown;
          path?: unknown;
        };
        if (options.path !== undefined)
          throw new Error("Native socket guard blocked a socket path");
        assertGuardedSocketTarget(options.port, options.host, expectedPort);
      } else {
        assertGuardedSocketTarget(first, second, expectedPort);
      }
      return original.apply(this, args);
    },
  });
  return () =>
    Object.defineProperty(net.Socket.prototype, "connect", descriptor);
}

describe("Publishing native socket guard", () => {
  it("keeps the canonical allocation distinct from historical and ambient targets", () => {
    const raw = "postgres://fixture@127.0.0.1:55455/test_finish";
    const env = {
      PUBLISHING_FINISH_POSTMASTER_START: "2026-10-26 12:34:56+00",
    };
    for (const key of [
      "SLOWLANE_TEST_PUBLISHING_FINISH_DATABASE_URL_UNPOOLED",
      "SLOWLANE_TEST_PUBLISHING_FINISH_NATIVE",
      "TEST_DATABASE_URL",
      "TEST_DATABASE_URL_UNPOOLED",
    ])
      expect(() => canonicalTarget(raw, { ...env, [key]: raw })).toThrow(
        "single dedicated",
      );
    expect(() => canonicalTarget(raw, {})).toThrow("start attestation");
    expect(() => canonicalTarget(raw, env)).toThrow("allocation manifest");
    assertGuardedSocketTarget(55455, "127.0.0.1", 55455);
    expect(() => assertGuardedSocketTarget(55432, "127.0.0.1", 55455)).toThrow(
      "Native socket guard blocked",
    );
  });
  it("permits only the literal guarded PostgreSQL endpoint", () => {
    assertGuardedSocketTarget(55432, "127.0.0.1");
    expect(() => assertGuardedSocketTarget(5432, "127.0.0.1")).toThrow(
      "Native socket guard blocked",
    );
    expect(() => assertGuardedSocketTarget("55432", "127.0.0.1")).toThrow(
      "Native socket guard blocked",
    );
    expect(() => assertGuardedSocketTarget(55432, "localhost")).toThrow(
      "Native socket guard blocked",
    );
    expect(() => assertGuardedSocketTarget(55432, "192.0.2.1")).toThrow(
      "Native socket guard blocked",
    );
    const before = Object.getOwnPropertyDescriptor(
      net.Socket.prototype,
      "connect",
    );
    const restore = installSocketGuard();
    const socket = new net.Socket();
    try {
      expect(() => socket.connect(5432, "192.0.2.1")).toThrow(
        "Native socket guard blocked",
      );
      expect(
        Object.getOwnPropertyDescriptor(net.Socket.prototype, "connect")?.value,
      ).not.toBe(before?.value);
    } finally {
      socket.destroy();
      restore();
    }
    expect(
      Object.getOwnPropertyDescriptor(net.Socket.prototype, "connect"),
    ).toEqual(before);
  });
});

describe("Publishing native cleanup deadlines", () => {
  it("does not dispatch work after expiry and reserves cancel/drain/close time", async () => {
    let started = false;
    await expect(
      runBeforeDeadline(
        async () => {
          started = true;
          return "unexpected";
        },
        "expired operation",
        performance.now() - 1,
      ),
    ).rejects.toThrow("operation not started");
    expect(started).toBe(false);

    const phases = cleanupPhaseDeadlines(1_000, 30_000);
    expect(phases.initialSettlement).toBe(4_000);
    expect(phases.cancelAndDrain).toBe(25_000);
    expect(30_000 - phases.cancelAndDrain).toBe(5_000);
  });
});

const native = describe.skipIf(!canonicalUrl && (!nativeUrl || !nativeOptIn))(
  "Publishing finish lease fence on guarded native PostgreSQL",
  () => {
    const ownedSchema = `publishing_finish_${randomUUID().replaceAll("-", "")}`;
    let admin: ReturnType<typeof postgres> | undefined;
    let verifiedUrl: URL | undefined;
    let observer: ReturnType<typeof postgres> | undefined;
    let seedClient: ReturnType<typeof postgres> | undefined;
    let applicationDb: AppDb | undefined;
    let schemaCreated = false;
    let previousDatabase: unknown;
    let previousToken: string | undefined;
    let previousScopes: string | undefined;
    let previousFetchDescriptor: PropertyDescriptor | undefined;
    let restoreSocketGuard: (() => void) | undefined;
    let outboundCalls = 0;
    let cleanupDeadline: number | undefined;
    const ownedClients: ReturnType<typeof postgres>[] = [];
    const closeStartedClients = new Set<ReturnType<typeof postgres>>();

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

    function makeClient(
      applicationName: string,
      max = 1,
      statementTimeout = 15_000,
    ) {
      if (!admin || !verifiedUrl)
        throw new Error("Guarded native target is not connected");
      const url = canonicalUrl ? verifiedUrl : guardedUrl();
      const client = postgres(url.toString(), {
        max,
        prepare: false,
        connect_timeout: 10,
        connection: {
          search_path: `"${ownedSchema}",public`,
          application_name: applicationName,
          statement_timeout: statementTimeout,
          lock_timeout: 5_000,
        },
        onnotice: () => {},
      });
      ownedClients.push(client);
      return client;
    }

    async function closeClient(client: ReturnType<typeof postgres>) {
      closeStartedClients.add(client);
      await client.end({ timeout: 1 });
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

    function ownedActivityMatches(
      activity: Record<string, unknown> | undefined,
      applicationName: string,
    ): activity is Record<string, unknown> & {
      pid: number;
      backend_start: string;
      query: string;
    } {
      return Boolean(
        activity &&
          typeof activity.pid === "number" &&
          activity.pid > 0 &&
          verifiedUrl &&
          activity.datname === verifiedUrl.pathname.slice(1) &&
          activity.usename === decodeURIComponent(verifiedUrl.username) &&
          activity.application_name === applicationName &&
          typeof activity.backend_start === "string" &&
          typeof activity.query === "string" &&
          activity.query.includes("publishing_jobs"),
      );
    }

    async function cancelOwnedWaiter(
      applicationName: string,
      deadline: number,
    ) {
      if (!observer || !admin)
        throw new Error("Cannot safely cancel without fixture observer/admin");
      const fixtureObserver = observer;
      const fixtureAdmin = admin;
      const [candidate] = await runBeforeDeadline(
        () =>
          fixtureObserver.unsafe(
            `select pid, datname, usename, application_name, backend_start::text as backend_start,
                  query, clock_timestamp() as observed_at
           from pg_stat_activity
           where application_name=$1 and datname=current_database() and usename=current_user`,
            [applicationName],
          ),
        "waiter activity observation",
        deadline,
        3_000,
      );
      if (!ownedActivityMatches(candidate, applicationName))
        throw new Error("Refusing to cancel an unverified Publishing waiter");

      const [rechecked] = await runBeforeDeadline(
        () =>
          fixtureObserver.unsafe(
            `select pid, datname, usename, application_name, backend_start::text as backend_start,
                  query, clock_timestamp() as observed_at
           from pg_stat_activity where pid=$1`,
            [candidate.pid],
          ),
        "waiter activity revalidation",
        deadline,
        3_000,
      );
      if (
        !ownedActivityMatches(rechecked, applicationName) ||
        rechecked.backend_start !== candidate.backend_start ||
        rechecked.query !== candidate.query
      )
        throw new Error("Publishing waiter changed before safe cancellation");

      const [canceled] = await runBeforeDeadline(
        () => fixtureAdmin`with owned as materialized (
          select pid from pg_stat_activity
          where pid=${candidate.pid}
            and datname=current_database()
            and usename=current_user
            and application_name=${applicationName}
            and backend_start=${candidate.backend_start}::timestamptz
            and query=${candidate.query}
        )
        select pg_cancel_backend(pid) as canceled from owned`,
        "owned waiter cancellation",
        deadline,
        3_000,
      );
      if (canceled?.canceled !== true)
        throw new Error("PostgreSQL did not cancel the verified waiter");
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
          verifiedUrl &&
          activity.datname === verifiedUrl.pathname.slice(1) &&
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

    function connectAdmin(url: URL) {
      return postgres(url.toString(), {
        max: 1,
        prepare: false,
        connect_timeout: 10,
        connection: {
          statement_timeout: 2_000,
          lock_timeout: 5_000,
          application_name: `publishing-finish-admin-${randomUUID()}`,
        },
        onnotice: () => {},
      });
    }

    async function prepareHistorical() {
      const url = guardedUrl();
      restoreSocketGuard = installSocketGuard();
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

      admin = connectAdmin(url);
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

      return url;
    }

    async function prepareCanonical(raw: string) {
      const { target, start } = canonicalTarget(raw);
      const url = new URL(raw);
      restoreSocketGuard = installSocketGuard(Number(url.port));
      admin = connectAdmin(url);
      const [identity] = await admin`
        SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,
          current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,
          inet_server_port() AS port,d.oid::text AS oid,pg_postmaster_start_time()::text AS started,
          session_user AS session_role,current_setting('role') AS active_role,pg_get_userbyid(d.datdba) AS owner
        FROM pg_database d WHERE d.datname=current_database()`;
      if (
        !identity ||
        identity.started !== start ||
        identity.active_role !== "none" ||
        identity.session_role !== identity.role ||
        identity.owner !== identity.role
      )
        throw new Error(
          "Publishing finish session or postmaster identity changed",
        );
      target.assertIdentity({
        directory: identity.directory,
        version: identity.version,
        database: identity.database,
        role: identity.role,
        address: identity.address,
        port: identity.port,
        oid: identity.oid,
      });
      target.assertExtensions(
        await admin<{ extname: string; extversion: string; nspname: string }[]>`
        SELECT e.extname,e.extversion,n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace
        WHERE e.extname IN ('vector','pgcrypto')`,
      );
      return url;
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
      verifiedUrl = canonicalUrl
        ? await prepareCanonical(canonicalUrl)
        : await prepareHistorical();
      const migrations = canonicalUrl ? await registeredMigrations() : null;
      if (!admin) throw new Error("Publishing finish admin is unavailable");
      await admin.unsafe(`create schema "${ownedSchema}"`);
      schemaCreated = true;
      const appClient = makeClient(`publishing-finish-main-${randomUUID()}`, 3);
      seedClient = makeClient(`publishing-finish-seed-${randomUUID()}`, 2);
      observer = makeClient(
        `publishing-finish-observer-${randomUUID()}`,
        1,
        2_000,
      );
      applicationDb = drizzle(appClient, {
        schema: dbSchema,
      }) as unknown as AppDb;
      nativeDatabase.current = applicationDb;

      if (migrations) {
        // The registered chain already contains the connection columns and
        // requires the same enclosing transaction as the production migrator.
        await seedClient.begin(async (tx) => {
          const [row] = await tx`SELECT current_schema() AS namespace`;
          if (row?.namespace !== ownedSchema)
            throw new Error("Publishing finish migration schema changed");
          for (const source of Object.values(migrations)) {
            const adapted = source
              .replaceAll('"public".', `"${ownedSchema}".`)
              .replaceAll(/\bpublic\./g, `"${ownedSchema}".`);
            for (const statement of adapted
              .split(/-->\s*statement-breakpoint/g)
              .map((part) => part.trim())
              .filter(Boolean))
              await tx.unsafe(statement);
          }
        });
        return;
      }
      for (const [name, expectedHash] of Object.entries(canonicalHashes)) {
        const canonical = await readFile(`${migrationRoot}/${name}`, "utf8");
        if (
          createHash("sha256").update(canonical).digest("hex") !== expectedHash
        )
          throw new Error(`Canonical fixture migration changed: ${name}`);
        const migration = canonical
          .replaceAll('"public".', `"${ownedSchema}".`)
          .replaceAll(/(^|[\s,(])public\./gm, `$1"${ownedSchema}".`);
        for (const statement of migration
          .split(/-->\s*statement-breakpoint/g)
          .map((part) => part.trim())
          .filter(Boolean))
          await seedClient.unsafe(statement);
      }
      await applyPublishingConnectionComponentColumns({
        exec: (query) => appClient.unsafe(query),
      });
    }, 60_000);

    afterAll(async () => {
      const cleanupErrors: unknown[] = [];
      const deadline = cleanupDeadline ?? performance.now() + 20_000;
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
        const closeStarted = new Set<ReturnType<typeof postgres>>();
        let clientsClosed = true;
        try {
          const closed = await Promise.allSettled(
            ownedClients.map((client, index) =>
              runBeforeDeadline(
                () => {
                  closeStarted.add(client);
                  closeStartedClients.add(client);
                  return client.end({ timeout: 1 });
                },
                `fixture client ${index} close`,
                deadline,
                1_000,
              ),
            ),
          );
          for (const [index, result] of closed.entries()) {
            if (result.status !== "rejected") continue;
            clientsClosed = false;
            cleanupErrors.push(result.reason);
            const client = ownedClients[index];
            if (
              !client ||
              closeStarted.has(client) ||
              closeStartedClients.has(client)
            )
              continue;
            try {
              await within(
                client.end({ timeout: 1 }),
                `fixture client ${index} handle discard`,
                1_500,
              );
            } catch (discardError) {
              cleanupErrors.push(discardError);
            }
          }
        } catch (error) {
          clientsClosed = false;
          cleanupErrors.push(error);
        } finally {
          if (admin && schemaCreated && clientsClosed) {
            const fixtureAdmin = admin;
            try {
              await runBeforeDeadline(
                () =>
                  fixtureAdmin.unsafe(
                    `drop schema if exists "${ownedSchema}" cascade`,
                  ),
                "owned schema drop",
                deadline,
                3_000,
              );
            } catch (error) {
              cleanupErrors.push(error);
            }
          } else if (admin && schemaCreated) {
            cleanupErrors.push(
              new Error(
                "Fixture clients remain uncertain; preserving owned schema",
              ),
            );
          }
          if (admin) {
            const fixtureAdmin = admin;
            let adminEndStarted = false;
            try {
              await runBeforeDeadline(
                () => {
                  adminEndStarted = true;
                  return fixtureAdmin.end({ timeout: 1 });
                },
                "admin client close",
                deadline,
                1_000,
              );
            } catch (error) {
              cleanupErrors.push(error);
              if (!adminEndStarted) {
                try {
                  await within(
                    fixtureAdmin.end({ timeout: 1 }),
                    "admin handle discard",
                    1_500,
                  );
                } catch (discardError) {
                  cleanupErrors.push(discardError);
                }
              }
            }
          }
          try {
            restoreSocketGuard?.();
          } catch (error) {
            cleanupErrors.push(error);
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
      let waiter: ReturnType<typeof postgres> | undefined;
      let finishOutcome: ReturnType<typeof settle<boolean>> | undefined;
      let waiterName = "";
      let primaryError: unknown;
      const cleanupErrors: unknown[] = [];
      try {
        await within(blockerReady, "job blocker acquisition", 2_500);
        waiterName = `publishing-finish-waiter-${randomUUID()}`;
        waiter = makeClient(waiterName);
        nativeDatabase.current = drizzle(waiter, {
          schema: dbSchema,
        }) as unknown as AppDb;
        finishOutcome = settle(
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
      } catch (error) {
        primaryError = error;
      } finally {
        cleanupDeadline = performance.now() + 20_000;
        const phases = cleanupPhaseDeadlines(
          performance.now(),
          cleanupDeadline,
        );
        releaseBlocker();
        try {
          const blockerSettlement = await runBeforeDeadline(
            () => blockerOperation,
            "blocker transaction settlement",
            phases.initialSettlement,
          );
          if (blockerSettlement.status === "rejected")
            cleanupErrors.push(blockerSettlement.reason);
        } catch (error) {
          cleanupErrors.push(error);
        }
        const pendingFinish = finishOutcome;
        if (pendingFinish) {
          try {
            const finishSettlement = await runBeforeDeadline(
              () => pendingFinish,
              "finish waiter settlement",
              phases.initialSettlement,
            );
            if (finishSettlement.status === "rejected")
              cleanupErrors.push(finishSettlement.reason);
          } catch {
            try {
              await cancelOwnedWaiter(waiterName, phases.cancelAndDrain);
              const finishSettlement = await runBeforeDeadline(
                () => pendingFinish,
                "canceled finish waiter settlement",
                phases.cancelAndDrain,
              );
              if (finishSettlement.status === "rejected")
                cleanupErrors.push(finishSettlement.reason);
            } catch (cancelError) {
              cleanupErrors.push(cancelError);
            }
          }
        }
        for (const client of [waiter, blocker]) {
          if (!client) continue;
          try {
            await runBeforeDeadline(
              () => closeClient(client),
              "contender client close",
              cleanupDeadline,
              1_000,
            );
          } catch (error) {
            cleanupErrors.push(error);
          }
        }
        const postCloseSettlements: Array<[string, Promise<unknown>]> = [
          ["blocker post-close settlement", blockerOperation],
        ];
        if (finishOutcome)
          postCloseSettlements.push([
            "waiter post-close settlement",
            finishOutcome,
          ]);
        for (const [label, pending] of postCloseSettlements) {
          try {
            const settlement = await runBeforeDeadline(
              () => pending,
              label,
              cleanupDeadline,
            );
            if (
              settlement &&
              typeof settlement === "object" &&
              "status" in settlement &&
              settlement.status === "rejected" &&
              "reason" in settlement
            )
              cleanupErrors.push(settlement.reason);
          } catch (error) {
            cleanupErrors.push(error);
          }
        }
      }
      nativeDatabase.current = applicationDb;
      if (cleanupErrors.length) {
        const errors = primaryError
          ? [primaryError, ...cleanupErrors]
          : cleanupErrors;
        throw new AggregateError(errors, "Publishing waiter cleanup failed");
      }
      if (primaryError) throw primaryError;
      expect(await readJob(jobId)).toEqual(before);
    }, 30_000);
  },
);

void native;
