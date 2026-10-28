import { randomUUID } from "node:crypto";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { Socket } from "node:net";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import type { Actor } from "@/lib/auth/actor";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { userId } from "@/modules/identity/domain/ids";
import { removeMemberWithDb } from "@/modules/identity/application/workspaces";
import { runRelayBatch } from "../application/relay-worker";
import { ensurePlanningAuditActionsRegistered } from "./audit-actions";
import { PostgresRelayJobStore } from "./postgres-relay-store";
import { createPlanningRelayRuntime } from "./relay-runtime";

// This suite exercises the real Drizzle/AppTx/runtime/store path against a
// canonical embedded schema. It is synthetic adapter evidence, not native PG,
// provider, Billing, or production-worker-duration evidence.
const dbHarness = vi.hoisted(() => ({ database: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: () => dbHarness.database }));

const envKeys = [
  "INTERNAL_JOB_TOKEN",
  "INTERNAL_JOB_SCOPES",
  "PLANNING_RELAY_GATEWAY_URL",
  "PLANNING_RELAY_GATEWAY_TOKEN",
  "PLANNING_RELAY_GATEWAY_MODEL",
  "PLANNING_RELAY_MODEL",
] as const;
const originalEnv = new Map(
  envKeys.map((key) => [key, Object.getOwnPropertyDescriptor(process.env, key)]),
);

afterEach(() => {
  for (const key of envKeys) {
    const descriptor = originalEnv.get(key);
    if (descriptor) Object.defineProperty(process.env, key, descriptor);
    else delete process.env[key];
  }
  dbHarness.database = null;
  vi.restoreAllMocks();
});

async function createEmbeddedAppDb() {
  ensurePlanningAuditActionsRegistered();
  const embedded = new PGlite();
  for (const migration of [
    "0000_create_users.sql",
    "0001_sudden_salo.sql",
    "0002_identity_foundation.sql",
    "0005_planning.sql",
  ]) {
    await embedded.exec(
      await readFile(`${process.cwd()}/drizzle/${migration}`, "utf8"),
    );
  }
  const applicationDb = drizzle(embedded, { schema }) as unknown as AppDb;
  dbHarness.database = applicationDb;
  return embedded;
}

function configurePlanningRunner() {
  process.env.INTERNAL_JOB_TOKEN = "synthetic-planning-job-token-value-32";
  process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
  for (const key of [
    "PLANNING_RELAY_GATEWAY_URL",
    "PLANNING_RELAY_GATEWAY_TOKEN",
    "PLANNING_RELAY_GATEWAY_MODEL",
    "PLANNING_RELAY_MODEL",
  ])
    delete process.env[key];
  return serviceCapabilityForCli("planning.jobs.run");
}

type Fixture = {
  workspaceId: string;
  ownerId: string;
  initiatorId: string;
  requestId: string;
  attemptId: string;
  leaseToken: string;
};

const nativeDatabaseUrl = process.env.TEST_DATABASE_URL;
const nativeSourcePaths = [
  "apps/web/src/modules/planning/infrastructure/relay-runtime.ts",
  "apps/web/src/modules/planning/infrastructure/postgres-relay-store.ts",
  "apps/web/src/modules/planning/infrastructure/relay-revoked-expiry.ts",
  "apps/web/src/modules/planning/infrastructure/relay-runtime.test.ts",
  "apps/web/src/modules/planning/infrastructure/postgres-relay-store.test.ts",
  "apps/web/src/modules/planning/infrastructure/relay-revoked-expiry.postgres.integration.test.ts",
  "apps/web/src/modules/planning/infrastructure/identity-runtime.ts",
  "apps/web/src/modules/planning/infrastructure/planning-sql-connection.ts",
  "apps/web/src/modules/planning/infrastructure/audit-actions.ts",
  "apps/web/src/modules/planning/infrastructure/relay-gateway.ts",
  "apps/web/src/modules/planning/application/relay-worker.ts",
  "apps/web/src/lib/api/contracts.ts",
  "apps/web/src/lib/api/errors.ts",
  "apps/web/src/lib/audit.ts",
  "apps/web/src/lib/jobs/service.ts",
  "apps/web/src/lib/auth/workspace.ts",
  "apps/web/src/lib/db/index.ts",
  "apps/web/src/lib/db/schema.ts",
  "apps/web/src/modules/identity/application/workspaces.ts",
  "apps/web/src/modules/identity/domain/ids.ts",
  "package.json",
  "pnpm-workspace.yaml",
  "apps/web/package.json",
  "apps/web/vitest.config.ts",
  "pnpm-lock.yaml",
];
const nativeMigrationPaths = Array.from(
  { length: 13 },
  (_, index) =>
    `apps/web/drizzle/${String(index).padStart(4, "0")}_${
      [
        "create_users",
        "sudden_salo",
        "identity_foundation",
        "brand",
        "intelligence",
        "planning",
        "creative",
        "publishing",
        "advertising",
        "performance",
        "billing",
        "provisioning",
        "billing_resource_allocation_workspace_id_unique",
      ][index]
    }.sql`,
);

type NativeAuthorization = {
  head: string;
  files: Record<string, string>;
};

function assertNativeDatabaseUrl(value: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Native test URL is outside its exact local target.");
  }
  let username = "";
  let database = "";
  try {
    username = decodeURIComponent(parsed.username);
    database = decodeURIComponent(parsed.pathname.slice(1));
  } catch {
    throw new Error("Native test URL is outside its exact local target.");
  }
  if (
    !["postgres:", "postgresql:"].includes(parsed.protocol) ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.port !== "55432" ||
    username !== "slowlane_test" ||
    parsed.password.length > 0 ||
    parsed.search.length > 0 ||
    parsed.hash.length > 0 ||
    database !== "slowlane_test_planning_revoked_expiry_20261027"
  ) {
    throw new Error("Native test URL is outside its exact local target.");
  }
}

function nativeConfigValue(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required native test guard: ${name}`);
  return value;
}

async function verifyNativeSourcePinManifest(): Promise<{
  schema: string;
  cleanupSchema: string | null;
}> {
  if (!nativeDatabaseUrl)
    throw new Error("Native TEST_DATABASE_URL is required.");
  if (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED)
    throw new Error("Native tests reject application database variables.");
  for (const key of [
    "CLERK_SECRET_KEY",
    "STRIPE_SECRET_KEY",
    "BILLING_PROVIDER_TOKEN",
    "PLANNING_RELAY_GATEWAY_URL",
    "PLANNING_RELAY_GATEWAY_TOKEN",
  ]) {
    if (process.env[key])
      throw new Error("Native tests reject provider or production credentials.");
  }

  assertNativeDatabaseUrl(nativeDatabaseUrl);

  if (process.version !== nativeConfigValue("PLANNING_REVOKED_EXPIRY_NODE_VERSION"))
    throw new Error("Native Node version does not match the reviewed pin.");
  const schema = nativeConfigValue("PLANNING_REVOKED_EXPIRY_SCHEMA");
  if (!/^slowlane_planning_revoked_expiry_[a-z0-9_]{1,48}$/u.test(schema))
    throw new Error("Native schema name is not an approved identifier.");
  const cleanupValue = process.env.PLANNING_REVOKED_EXPIRY_CLEANUP_SCHEMA;
  if (cleanupValue && cleanupValue !== schema)
    throw new Error("Native cleanup authorization does not match its schema.");

  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: process.cwd(),
    encoding: "utf8",
  }).trim();
  const currentHead = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim();
  let authorization: NativeAuthorization;
  try {
    authorization = JSON.parse(
      nativeConfigValue("PLANNING_REVOKED_EXPIRY_REVIEWED_PIN_MANIFEST"),
    ) as NativeAuthorization;
  } catch {
    throw new Error("Native reviewed source pin manifest is malformed.");
  }
  if (
    authorization.head !== currentHead ||
    !/^[0-9a-f]{40}$/u.test(authorization.head)
  )
    throw new Error("Native source HEAD does not match the reviewed pin.");
  const requiredPaths = [...nativeSourcePaths, ...nativeMigrationPaths].sort();
  const pinnedPaths = Object.keys(authorization.files).sort();
  if (JSON.stringify(pinnedPaths) !== JSON.stringify(requiredPaths))
    throw new Error("Native source pin manifest has an unexpected file scope.");
  for (const path of requiredPaths) {
    const source = await readFile(`${root}/${path}`);
    const actualHash = createHash("sha256").update(source).digest("hex");
    if (actualHash !== authorization.files[path])
      throw new Error(`Native source pin mismatch: ${path}`);
  }
  return {
    schema,
    cleanupSchema: cleanupValue === schema ? schema : null,
  };
}

function installNativeSocketAndFetchGuards(): () => void {
  const socketDescriptor = Object.getOwnPropertyDescriptor(
    Socket.prototype,
    "connect",
  );
  if (!socketDescriptor || typeof socketDescriptor.value !== "function")
    throw new Error("Native socket guard could not inspect connect.");
  const originalConnect = socketDescriptor.value as (...args: unknown[]) => Socket;
  const originalFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  const guardedConnect = function (this: Socket, ...args: unknown[]) {
    const first = args[0];
    const options =
      first !== null && typeof first === "object"
        ? (first as { host?: unknown; port?: unknown; path?: unknown })
        : null;
    const host = options
      ? options.host
      : typeof args[1] === "string"
        ? args[1]
        : undefined;
    const port = options ? options.port : first;
    if (host !== "127.0.0.1" || port !== 55432 || options?.path)
      throw new Error("Native socket guard rejected a non-target connection.");
    return Reflect.apply(originalConnect, this, args) as Socket;
  };
  Object.defineProperty(Socket.prototype, "connect", {
    ...socketDescriptor,
    value: guardedConnect,
  });
  Object.defineProperty(globalThis, "fetch", {
    configurable: true,
    writable: true,
    value: async () => {
      throw new Error("Native test network access is disabled.");
    },
  });
  return () => {
    Object.defineProperty(Socket.prototype, "connect", socketDescriptor);
    if (originalFetch) Object.defineProperty(globalThis, "fetch", originalFetch);
    else Reflect.deleteProperty(globalThis, "fetch");
  };
}

describe("Planning native target guard controls", () => {
  it("accepts only the pinned password-free local test database URL", () => {
    expect(() =>
      assertNativeDatabaseUrl(
        "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_planning_revoked_expiry_20261027",
      ),
    ).not.toThrow();
    for (const url of [
      "postgres://slowlane_test:secret@127.0.0.1:55432/slowlane_test_planning_revoked_expiry_20261027",
      "postgres://slowlane_test@localhost:55432/slowlane_test_planning_revoked_expiry_20261027",
      "postgres://slowlane_test@127.0.0.1:55433/slowlane_test_planning_revoked_expiry_20261027",
      "postgres://other@127.0.0.1:55432/slowlane_test_planning_revoked_expiry_20261027",
      "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_planning_revoked_expiry_20261027?sslmode=require",
      "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_planning_revoked_expiry_20261027#fragment",
      "postgres://slowlane_test@127.0.0.1:55432/other_test_db",
    ]) {
      expect(() => assertNativeDatabaseUrl(url)).toThrow(
        "Native test URL is outside its exact local target.",
      );
    }
  });

  it("blocks non-target TCP and fetch access and restores exact descriptors", async () => {
    const socketDescriptor = Object.getOwnPropertyDescriptor(
      Socket.prototype,
      "connect",
    );
    const fetchDescriptor = Object.getOwnPropertyDescriptor(globalThis, "fetch");
    const restore = installNativeSocketAndFetchGuards();
    try {
      const guardedConnect = Socket.prototype.connect as (
        this: Socket,
        ...args: unknown[]
      ) => Socket;
      expect(() =>
        guardedConnect.call({} as Socket, {
          host: "127.0.0.1",
          port: 55433,
        }),
      ).toThrow("Native socket guard rejected a non-target connection.");
      expect(() =>
        guardedConnect.call({} as Socket, {
          host: "example.invalid",
          port: 55432,
        }),
      ).toThrow("Native socket guard rejected a non-target connection.");
      await expect(fetch("https://example.invalid")).rejects.toThrow(
        "Native test network access is disabled.",
      );
    } finally {
      restore();
    }
    expect(
      Object.getOwnPropertyDescriptor(Socket.prototype, "connect"),
    ).toEqual(socketDescriptor);
    expect(Object.getOwnPropertyDescriptor(globalThis, "fetch")).toEqual(
      fetchDescriptor,
    );
  });
});

async function assertNativeDatabaseAttestation(
  client: ReturnType<typeof postgres>,
) {
  const [actual] = await client<{
    database_name: string;
    database_oid: string;
    server_address: string;
    server_port: number;
    server_version_num: string;
    postmaster_start: string;
    session_user: string;
    current_user: string;
  }[]>`
    SELECT current_database() AS database_name,d.oid::text AS database_oid,
           inet_server_addr()::text AS server_address,
           inet_server_port() AS server_port,
           current_setting('server_version_num') AS server_version_num,
           pg_postmaster_start_time()::text AS postmaster_start,
           session_user,current_user
      FROM pg_database d WHERE d.datname=current_database()`;
  if (
    !actual ||
    actual.database_name !==
      "slowlane_test_planning_revoked_expiry_20261027" ||
    actual.database_oid !== nativeConfigValue("PLANNING_REVOKED_EXPIRY_DATABASE_OID") ||
    actual.server_address !== nativeConfigValue("PLANNING_REVOKED_EXPIRY_SERVER_ADDRESS") ||
    String(actual.server_port) !== nativeConfigValue("PLANNING_REVOKED_EXPIRY_SERVER_PORT") ||
    actual.server_version_num !== nativeConfigValue("PLANNING_REVOKED_EXPIRY_SERVER_VERSION_NUM") ||
    actual.postmaster_start !== nativeConfigValue("PLANNING_REVOKED_EXPIRY_POSTMASTER_START") ||
    actual.session_user !== "slowlane_test" ||
    actual.current_user !== "slowlane_test"
  ) {
    throw new Error("Native database identity did not match the reviewed target.");
  }
}

async function seedNativeCandidate(
  client: ReturnType<typeof postgres>,
  input: {
    workspaceId: string;
    initiatorId: string;
    phase: string;
    reservationId?: string | null;
    settlementState?: string;
    requestOperationId?: string | null;
    attemptOperationId?: string | null;
    requestVersion?: number;
  },
): Promise<{ requestId: string; attemptId: string; leaseToken: string }> {
  const requestId = randomUUID();
  const attemptId = randomUUID();
  const leaseToken = randomUUID();
  await client.unsafe(
    `INSERT INTO planning_requests
       (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
        version,provider_operation_id,lease_token,lease_expires_at,
        next_attempt_at,created_at,updated_at)
     VALUES ($1,$2,$3,$3,'chat','running','{}'::jsonb,$4,$5,$6,$7,
             clock_timestamp()-interval '1 minute',
             clock_timestamp()-interval '1 minute',
             clock_timestamp()-interval '2 minutes',
             clock_timestamp()-interval '1 minute')`,
    [
      requestId,
      input.workspaceId,
      input.initiatorId,
      createHash("sha256").update(requestId).digest("hex"),
      input.requestVersion ?? 1,
      input.requestOperationId ?? null,
      leaseToken,
    ],
  );
  await client.unsafe(
    `INSERT INTO planning_request_attempts
       (id,workspace_id,request_id,ordinal,lease_token,phase,
        billing_reservation_id,settlement_state,remote_operation_id)
     VALUES ($1,$2,$3,1,$4,$5,$6,$7,$8)`,
    [
      attemptId,
      input.workspaceId,
      requestId,
      leaseToken,
      input.phase,
      input.reservationId ?? null,
      input.settlementState ?? "not_reserved",
      input.attemptOperationId ?? null,
    ],
  );
  return { requestId, attemptId, leaseToken };
}

async function seedExpiredExecution(
  embedded: PGlite,
  input: { initiatorStillMember: boolean },
): Promise<Fixture> {
  const fixture: Fixture = {
    workspaceId: randomUUID(),
    ownerId: randomUUID(),
    initiatorId: randomUUID(),
    requestId: randomUUID(),
    attemptId: randomUUID(),
    leaseToken: randomUUID(),
  };
  await embedded.query(
    `INSERT INTO users (id,email) VALUES ($1,$2),($3,$4)`,
    [
      fixture.ownerId,
      `owner-${fixture.ownerId}@example.test`,
      fixture.initiatorId,
      `initiator-${fixture.initiatorId}@example.test`,
    ],
  );
  await embedded.transaction(async (tx) => {
    await tx.query(
      `INSERT INTO identity_workspaces (id,name,owner_user_id)
       VALUES ($1,'Revoked expiry fixture',$2)`,
      [fixture.workspaceId, fixture.ownerId],
    );
    await tx.query(
      `INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2)`,
      [fixture.workspaceId, fixture.ownerId],
    );
    await tx.query(
      `INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2)`,
      [fixture.workspaceId, fixture.initiatorId],
    );
  });
  await embedded.query(
    `INSERT INTO planning_requests
       (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
        lease_token,lease_expires_at,next_attempt_at,created_at,updated_at)
     VALUES ($1,$2,$3,$3,'chat','running','{}'::jsonb,$4,$5,
             clock_timestamp()-interval '1 minute',
             clock_timestamp()-interval '1 minute',
             clock_timestamp()-interval '2 minutes',clock_timestamp()-interval '1 minute')`,
    [
      fixture.requestId,
      fixture.workspaceId,
      fixture.initiatorId,
      "d".repeat(64),
      fixture.leaseToken,
    ],
  );
  await embedded.query(
    `INSERT INTO planning_request_attempts
       (id,workspace_id,request_id,ordinal,lease_token,phase,
        billing_reservation_id,settlement_state,dispatch_marked_at)
     VALUES ($1,$2,$3,1,$4,'dispatch_possible','synthetic-reservation',
             'reserved',clock_timestamp()-interval '1 minute')`,
    [fixture.attemptId, fixture.workspaceId, fixture.requestId, fixture.leaseToken],
  );
  if (!input.initiatorStillMember) {
    const applicationDb = dbHarness.database as AppDb | null;
    if (!applicationDb) throw new Error("Embedded AppDb was not installed.");
    await removeMemberWithDb(
      applicationDb,
      {
        userId: userId(fixture.ownerId),
        clerkUserId: `synthetic-${fixture.ownerId}`,
        sessionId: `synthetic-session-${fixture.ownerId}`,
      } as Actor,
      fixture.workspaceId,
      fixture.initiatorId,
    );
  }
  return fixture;
}

async function persistedSnapshot(embedded: PGlite, fixture: Fixture) {
  const requests = await embedded.query<{ row_data: unknown }>(
    `SELECT to_jsonb(r) AS row_data FROM planning_requests r
      WHERE r.id=$1 AND r.workspace_id=$2`,
    [fixture.requestId, fixture.workspaceId],
  );
  const attempts = await embedded.query<{ row_data: unknown }>(
    `SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
      WHERE a.id=$1 AND a.workspace_id=$2`,
    [fixture.attemptId, fixture.workspaceId],
  );
  const outbox = await embedded.query<{ row_data: unknown }>(
    `SELECT to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
      WHERE o.request_id=$1 AND o.workspace_id=$2 ORDER BY o.id`,
    [fixture.requestId, fixture.workspaceId],
  );
  const content = await embedded.query<{ table_name: string; row_count: number }>(
    `SELECT 'planning_messages' AS table_name,
            count(*)::integer AS row_count FROM planning_messages
       WHERE workspace_id=$1 AND request_id=$2
     UNION ALL SELECT 'planning_suggestion_results',count(*)::integer
       FROM planning_suggestion_results WHERE workspace_id=$1 AND request_id=$2
     UNION ALL SELECT 'planning_proposals',count(*)::integer
       FROM planning_proposals WHERE workspace_id=$1 AND request_id=$2`,
    [fixture.workspaceId, fixture.requestId],
  );
  const audit = await embedded.query<{ row_data: unknown }>(
    `SELECT to_jsonb(a) AS row_data FROM identity_audit_events a
      WHERE a.workspace_id=$1 AND a.target_id=$2
      ORDER BY a.created_at,a.id`,
    [fixture.workspaceId, fixture.requestId],
  );
  return {
    requests: requests.rows,
    attempts: attempts.rows,
    outbox: outbox.rows,
    content: content.rows,
    audit: audit.rows,
  };
}

describe("Planning revoked expired execution (embedded AppTx integration)", () => {
  it("records one unresolved terminal row through runtime, store, and worker, then replays idempotently", async () => {
    const embedded = await createEmbeddedAppDb();
    try {
      const fixture = await seedExpiredExecution(embedded, {
        initiatorStillMember: false,
      });
      const capability = configurePlanningRunner();
      const runtime = createPlanningRelayRuntime(capability);
      expect(runtime.gateway).toBeNull();
      const billingCalls = {
        reserve: vi.spyOn(runtime.billing, "reserve"),
        capture: vi.spyOn(runtime.billing, "capture"),
        release: vi.spyOn(runtime.billing, "release"),
        retain: vi.spyOn(runtime.billing, "retainForReconciliation"),
      };
      const store = new PostgresRelayJobStore(runtime.database, runtime.authorize);
      const before = await persistedSnapshot(embedded, fixture);
      expect(before).toMatchObject({ outbox: [], audit: [] });

      const result = await runRelayBatch({
        store,
        billing: runtime.billing,
        gateway: runtime.gateway,
        maxJobs: 1,
      });
      expect(result).toEqual({
        recovered: 1,
        claimed: 0,
        reconciled: 0,
        completed: 0,
        unavailable: 0,
        failed: 0,
      });
      expect(Object.values(billingCalls).every((call) => call.mock.calls.length === 0)).toBe(true);

      const after = await persistedSnapshot(embedded, fixture);
      expect(after.requests[0]?.row_data).toMatchObject({
        state: "failed",
        error_code: "OUTCOME_UNKNOWN",
        lease_token: null,
        lease_expires_at: null,
        attempt: 1,
        provider_operation_id: null,
      });
      expect(after.attempts[0]?.row_data).toMatchObject({
        phase: "unknown",
        safe_evidence: "INITIATOR_REVOKED_EXPIRED",
        billing_reservation_id: "synthetic-reservation",
        settlement_state: "unknown",
        remote_operation_id: null,
      });
      expect(after.outbox).toEqual([]);
      expect(after.content.map((row) => row.row_count)).toEqual([0, 0, 0]);
      expect(after.audit).toHaveLength(1);
      expect(after.audit[0]?.row_data).toMatchObject({
        actor_user_id: fixture.initiatorId,
        actor_kind: "user",
        action: "planning.relay_job_changed",
        target_type: "request",
        target_id: fixture.requestId,
        metadata: { state: "failed", phase: "unknown" },
      });

      const restartedRuntime = createPlanningRelayRuntime(capability);
      const restartedStore = new PostgresRelayJobStore(
        restartedRuntime.database,
        restartedRuntime.authorize,
      );
      await expect(restartedStore.recoverExpired(5)).resolves.toBe(0);
      expect(await persistedSnapshot(embedded, fixture)).toEqual(after);
    } finally {
      await embedded.close();
    }
  });

  it("keeps the existing current-member recovery and reservation settlement policy", async () => {
    const embedded = await createEmbeddedAppDb();
    try {
      const fixture = await seedExpiredExecution(embedded, {
        initiatorStillMember: true,
      });
      const capability = configurePlanningRunner();
      const runtime = createPlanningRelayRuntime(capability);
      const store = new PostgresRelayJobStore(runtime.database, runtime.authorize);

      await expect(store.recoverExpired(1)).resolves.toBe(1);
      const after = await persistedSnapshot(embedded, fixture);
      expect(after.requests[0]?.row_data).toMatchObject({
        state: "failed",
        error_code: "OUTCOME_UNKNOWN",
        lease_token: null,
        lease_expires_at: null,
      });
      expect(after.attempts[0]?.row_data).toMatchObject({
        phase: "unknown",
        safe_evidence: "LEASE_EXPIRED_RECOVERY",
        settlement_state: "unknown",
      });
      expect(after.outbox).toHaveLength(1);
      expect(after.audit).toHaveLength(2);
    } finally {
      await embedded.close();
    }
  });

  it("rolls request, attempt, and audit writes back when same-transaction audit fails", async () => {
    const embedded = await createEmbeddedAppDb();
    try {
      const fixture = await seedExpiredExecution(embedded, {
        initiatorStillMember: false,
      });
      const capability = configurePlanningRunner();
      const runtime = createPlanningRelayRuntime(capability);
      const store = new PostgresRelayJobStore(runtime.database, runtime.authorize);
      const before = await persistedSnapshot(embedded, fixture);
      await embedded.exec(
        `ALTER TABLE identity_audit_events
         ADD CONSTRAINT reject_planning_recovery_audit
         CHECK (action <> 'planning.relay_job_changed')`,
      );

      await expect(store.recoverExpired(1)).rejects.toThrow();
      const after = await persistedSnapshot(embedded, fixture);
      expect(after).toEqual(before);
    } finally {
      await embedded.close();
    }
  });
});

describe.skipIf(!nativeDatabaseUrl)(
  "Planning revoked expiry (explicitly guarded native PostgreSQL fixture)",
  () => {
    it(
      "observes revocation committed while the real workspace fence is blocked",
      async () => {
        const { schema: schemaName, cleanupSchema } =
          await verifyNativeSourcePinManifest();
        const restoreNetworkGuards = installNativeSocketAndFetchGuards();
        const nativeWorkDeadline = Date.now() + 30_000;
        const applicationName = `planning-revoked-expiry-${randomUUID().slice(0, 8)}`;
        let ddlClient: ReturnType<typeof postgres> | undefined;
        let applicationClient: ReturnType<typeof postgres> | undefined;
        let blockerClient: ReturnType<typeof postgres> | undefined;
        let observerClient: ReturnType<typeof postgres> | undefined;
        let createdSchema: string | null = null;
        let releaseWorkspaceLock: (() => void) | undefined;
        let blockerTransaction: Promise<unknown> | undefined;
        let membershipRemoval: Promise<unknown> | undefined;
        let pendingRecovery: Promise<unknown> | undefined;
        let worker: Promise<Awaited<ReturnType<typeof runRelayBatch>>> | undefined;
        try {
          ddlClient = postgres(nativeDatabaseUrl ?? "", {
            max: 1,
            connect_timeout: 5,
            idle_timeout: 1,
            prepare: false,
            connection: { application_name: `${applicationName}-setup` },
          });
          await assertNativeDatabaseAttestation(ddlClient);
          const schemaRows = await ddlClient<{ schema_name: string }[]>`
            SELECT schema_name FROM information_schema.schemata
             WHERE schema_name=${schemaName}`;
          if (schemaRows.length > 0)
            throw new Error("The root-authorized native schema already exists.");

          await ddlClient.unsafe(`CREATE SCHEMA ${schemaName}`);
          createdSchema = schemaName;
          const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
            cwd: process.cwd(),
            encoding: "utf8",
          }).trim();
          await ddlClient.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL search_path TO ${schemaName}`);
            for (const path of nativeMigrationPaths) {
              await tx.unsafe(await readFile(`${root}/${path}`, "utf8"));
            }
          });

          applicationClient = postgres(nativeDatabaseUrl ?? "", {
            max: 2,
            connect_timeout: 5,
            idle_timeout: 1,
            prepare: false,
            connection: {
              application_name: applicationName,
              search_path: schemaName,
              lock_timeout: 15_000,
              statement_timeout: 10_000,
            },
          });
          blockerClient = postgres(nativeDatabaseUrl ?? "", {
            max: 1,
            connect_timeout: 5,
            idle_timeout: 1,
            prepare: false,
            connection: {
              application_name: `${applicationName}-blocker`,
              search_path: schemaName,
              lock_timeout: 15_000,
              statement_timeout: 10_000,
            },
          });
          observerClient = postgres(nativeDatabaseUrl ?? "", {
            max: 1,
            connect_timeout: 5,
            idle_timeout: 1,
            prepare: false,
            connection: {
              application_name: `${applicationName}-observer`,
              search_path: schemaName,
              lock_timeout: 15_000,
              statement_timeout: 10_000,
            },
          });
          const applicationDb = drizzlePostgres(
            applicationClient,
            { schema },
          ) as unknown as AppDb;
          dbHarness.database = applicationDb;
          ensurePlanningAuditActionsRegistered();
          process.env.INTERNAL_JOB_TOKEN =
            "synthetic-planning-job-token-value-32";
          process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
          for (const key of [
            "PLANNING_RELAY_GATEWAY_URL",
            "PLANNING_RELAY_GATEWAY_TOKEN",
            "PLANNING_RELAY_GATEWAY_MODEL",
            "PLANNING_RELAY_MODEL",
          ])
            delete process.env[key];
          const capability = serviceCapabilityForCli("planning.jobs.run");
          const fixture: Fixture = {
            workspaceId: randomUUID(),
            ownerId: randomUUID(),
            initiatorId: randomUUID(),
            requestId: randomUUID(),
            attemptId: randomUUID(),
            leaseToken: randomUUID(),
          };
          await observerClient.begin(async (tx) => {
            await tx.unsafe(
              `INSERT INTO users (id,email) VALUES ($1,$2),($3,$4)`,
              [
                fixture.ownerId,
                `owner-${fixture.ownerId}@example.test`,
                fixture.initiatorId,
                `initiator-${fixture.initiatorId}@example.test`,
              ],
            );
            await tx.unsafe(
              `INSERT INTO identity_workspaces (id,name,owner_user_id)
               VALUES ($1,'Native revoked expiry fixture',$2)`,
              [fixture.workspaceId, fixture.ownerId],
            );
            await tx.unsafe(
              `INSERT INTO identity_memberships (workspace_id,user_id)
               VALUES ($1,$2),($1,$3)`,
              [fixture.workspaceId, fixture.ownerId, fixture.initiatorId],
            );
            await tx.unsafe(
              `INSERT INTO planning_requests
                 (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
                  lease_token,lease_expires_at,next_attempt_at,created_at,updated_at)
               VALUES ($1,$2,$3,$3,'chat','running','{}'::jsonb,$4,$5,
                       clock_timestamp()-interval '1 minute',
                       clock_timestamp()-interval '1 minute',
                       clock_timestamp()-interval '2 minutes',
                       clock_timestamp()-interval '1 minute')`,
              [
                fixture.requestId,
                fixture.workspaceId,
                fixture.initiatorId,
                "e".repeat(64),
                fixture.leaseToken,
              ],
            );
            await tx.unsafe(
              `INSERT INTO planning_request_attempts
                 (id,workspace_id,request_id,ordinal,lease_token,phase,
                  billing_reservation_id,settlement_state,dispatch_marked_at)
               VALUES ($1,$2,$3,1,$4,'dispatch_possible','native-held-reservation',
                       'reserved',clock_timestamp()-interval '1 minute')`,
              [
                fixture.attemptId,
                fixture.workspaceId,
                fixture.requestId,
                fixture.leaseToken,
              ],
            );
          });

          let signalLockHeld!: () => void;
          let signalLockFailure!: (error: unknown) => void;
          const lockHeld = new Promise<void>((resolve, reject) => {
            signalLockHeld = resolve;
            signalLockFailure = reject;
          });
          let releaseBlocker!: () => void;
          const blockerGate = new Promise<void>((resolve) => {
            releaseBlocker = resolve;
          });
          releaseWorkspaceLock = releaseBlocker;
          blockerTransaction = blockerClient
            .begin(async (tx) => {
              await tx.unsafe(
                `SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE`,
                [fixture.workspaceId],
              );
              signalLockHeld();
              await blockerGate;
            })
            .catch((error: unknown) => {
              signalLockFailure(error);
              throw error;
            });
          void blockerTransaction.catch(() => undefined);
          await lockHeld;

          const runtime = createPlanningRelayRuntime(capability);
          expect(runtime.gateway).toBeNull();
          const billingCalls = {
            reserve: vi.spyOn(runtime.billing, "reserve"),
            capture: vi.spyOn(runtime.billing, "capture"),
            release: vi.spyOn(runtime.billing, "release"),
            retain: vi.spyOn(runtime.billing, "retainForReconciliation"),
          };
          const store = new PostgresRelayJobStore(
            runtime.database,
            runtime.authorize,
          );
          membershipRemoval = removeMemberWithDb(
            applicationDb,
            {
              userId: userId(fixture.ownerId),
              clerkUserId: `synthetic-${fixture.ownerId}`,
              sessionId: `synthetic-session-${fixture.ownerId}`,
            } as Actor,
            fixture.workspaceId,
            fixture.initiatorId,
          );
          void membershipRemoval.catch(() => undefined);

          const waitDeadline = Math.min(nativeWorkDeadline, Date.now() + 12_000);
          let observedRemovalWait = false;
          while (Date.now() < waitDeadline) {
            const waiting = await observerClient<
              { pid: number; query: string; wait_event_type: string | null }[]
            >`
              SELECT pid,query,wait_event_type FROM pg_stat_activity
               WHERE application_name=${applicationName}
                 AND state='active' AND wait_event_type='Lock'
                 AND query ILIKE '%identity_workspaces%'
            `;
            if (waiting.length === 1) {
              observedRemovalWait = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          if (!observedRemovalWait)
            throw new Error("Native Identity removal lock wait was not observed.");

          worker = runRelayBatch({
            store,
            billing: runtime.billing,
            gateway: runtime.gateway,
            maxJobs: 1,
          });
          void worker.catch(() => undefined);

          const workerWaitDeadline = Math.min(
            nativeWorkDeadline,
            Date.now() + 12_000,
          );
          let observedLockWait = false;
          while (Date.now() < workerWaitDeadline) {
            const waiting = await observerClient<
              { pid: number; query: string; wait_event_type: string | null }[]
            >`
              SELECT pid,query,wait_event_type FROM pg_stat_activity
               WHERE application_name=${applicationName}
                 AND state='active' AND wait_event_type='Lock'
                 AND query ILIKE '%FROM identity_workspaces%'
            `;
            if (waiting.length >= 2) {
              observedLockWait = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          if (!observedLockWait)
            throw new Error("Native worker workspace lock wait was not observed.");
          releaseBlocker();
          releaseWorkspaceLock = undefined;
          await blockerTransaction;
          await membershipRemoval;
          const result = await worker;
          expect(result).toMatchObject({ recovered: 1, claimed: 0 });
          expect(
            Object.values(billingCalls).every((call) => call.mock.calls.length === 0),
          ).toBe(true);

          const [request] = await observerClient<
            { state: string; error_code: string; lease_token: string | null }[]
          >`
            SELECT state,error_code,lease_token FROM planning_requests
             WHERE id=${fixture.requestId} AND workspace_id=${fixture.workspaceId}`;
          const [attempt] = await observerClient<
            { phase: string; safe_evidence: string; settlement_state: string }[]
          >`
            SELECT phase,safe_evidence,settlement_state
              FROM planning_request_attempts
             WHERE id=${fixture.attemptId} AND workspace_id=${fixture.workspaceId}`;
          const audit = await observerClient<
            { actor_user_id: string; action: string; metadata: unknown }[]
          >`
            SELECT actor_user_id,action,metadata FROM identity_audit_events
             WHERE workspace_id=${fixture.workspaceId}
               AND target_id=${fixture.requestId}`;
          const outbox = await observerClient<{ id: string }[]>`
            SELECT id FROM planning_billing_settlement_outbox
             WHERE workspace_id=${fixture.workspaceId}
               AND request_id=${fixture.requestId}`;
          expect(request).toEqual({
            state: "failed",
            error_code: "OUTCOME_UNKNOWN",
            lease_token: null,
          });
          expect(attempt).toEqual({
            phase: "unknown",
            safe_evidence: "INITIATOR_REVOKED_EXPIRED",
            settlement_state: "unknown",
          });
          expect(audit).toEqual([
            {
              actor_user_id: fixture.initiatorId,
              action: "planning.relay_job_changed",
              metadata: { state: "failed", phase: "unknown" },
            },
          ]);
          expect(outbox).toEqual([]);

          const liveInitiatorId = randomUUID();
          const liveRequestId = randomUUID();
          await observerClient.begin(async (tx) => {
            await tx.unsafe(`INSERT INTO users (id,email) VALUES ($1,$2)`, [
              liveInitiatorId,
              `live-${liveInitiatorId}@example.test`,
            ]);
            await tx.unsafe(
              `INSERT INTO identity_memberships (workspace_id,user_id)
               VALUES ($1,$2)`,
              [fixture.workspaceId, liveInitiatorId],
            );
            await tx.unsafe(
              `INSERT INTO planning_requests
                 (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
                  next_attempt_at,created_at,updated_at)
               VALUES ($1,$2,$3,$3,'chat','pending','{}'::jsonb,$4,
                       clock_timestamp()-interval '1 minute',
                       clock_timestamp()-interval '1 minute',
                       clock_timestamp()-interval '1 minute')`,
              [
                liveRequestId,
                fixture.workspaceId,
                liveInitiatorId,
                "f".repeat(64),
              ],
            );
          });
          const [liveJob] = await store.claim(1, 5_000);
          expect(liveJob?.requestId).toBe(liveRequestId);
          const liveRequestBefore = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`;
          const liveAttemptBefore = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE request_id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`;
          const discoverExpired = runtime.database.listCandidatesByClass;
          if (!discoverExpired)
            throw new Error("Expired execution discovery is unavailable.");
          await expect(
            discoverExpired.call(
              runtime.database,
              "expired_execution",
              5,
            ),
          ).resolves.toEqual([]);

          await removeMemberWithDb(
            applicationDb,
            {
              userId: userId(fixture.ownerId),
              clerkUserId: `synthetic-${fixture.ownerId}`,
              sessionId: `synthetic-session-${fixture.ownerId}`,
            } as Actor,
            fixture.workspaceId,
            liveInitiatorId,
          );
          await expect(store.recoverExpired(5)).resolves.toBe(0);
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual(liveRequestBefore);
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE request_id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual(liveAttemptBefore);

          const leaseDeadline = Math.min(nativeWorkDeadline, Date.now() + 9_000);
          let expiredByDatabaseClock = false;
          while (Date.now() < leaseDeadline) {
            const [clock] = await observerClient<
              { expired: boolean }[]
            >`
              SELECT lease_expires_at<=clock_timestamp() AS expired
                FROM planning_requests
               WHERE id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`;
            if (clock?.expired) {
              expiredByDatabaseClock = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          expect(expiredByDatabaseClock).toBe(true);
          const expiredRun = await runRelayBatch({
            store,
            billing: runtime.billing,
            gateway: runtime.gateway,
            maxJobs: 1,
          });
          expect(expiredRun).toMatchObject({ recovered: 1, claimed: 0 });
          expect(
            Object.values(billingCalls).every((call) => call.mock.calls.length === 0),
          ).toBe(true);
          const [afterExpiredRequest] = await observerClient<
            { state: string; error_code: string; lease_token: string | null }[]
          >`
            SELECT state,error_code,lease_token FROM planning_requests
             WHERE id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`;
          const [afterExpiredAttempt] = await observerClient<
            { phase: string; settlement_state: string; safe_evidence: string }[]
          >`
            SELECT phase,settlement_state,safe_evidence
              FROM planning_request_attempts
             WHERE request_id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`;
          const liveOutbox = await observerClient<{ id: string }[]>`
            SELECT id FROM planning_billing_settlement_outbox
             WHERE request_id=${liveRequestId} AND workspace_id=${fixture.workspaceId}`;
          expect(afterExpiredRequest).toEqual({
            state: "failed",
            error_code: "OUTCOME_UNKNOWN",
            lease_token: null,
          });
          expect(afterExpiredAttempt).toEqual({
            phase: "unknown",
            settlement_state: "not_reserved",
            safe_evidence: "INITIATOR_REVOKED_EXPIRED",
          });
          expect(liveOutbox).toEqual([]);

          const liveCurrentMemberId = randomUUID();
          await observerClient.unsafe(`INSERT INTO users (id,email) VALUES ($1,$2)`, [
            liveCurrentMemberId,
            `current-${liveCurrentMemberId}@example.test`,
          ]);
          await observerClient.unsafe(
            `INSERT INTO identity_memberships (workspace_id,user_id)
             VALUES ($1,$2)`,
            [fixture.workspaceId, liveCurrentMemberId],
          );
          const matrix = [
            {
              case: "prepared without reservation",
              phase: "prepared",
              reservationId: null,
              settlementState: "not_reserved",
              supported: true,
            },
            {
              case: "dispatch possible with reservation",
              phase: "dispatch_possible",
              reservationId: "native-matrix-reserved",
              settlementState: "reserved",
              supported: true,
            },
            {
              case: "unknown with reserved but unresolved funds",
              phase: "unknown",
              reservationId: "native-matrix-unknown",
              settlementState: "unknown",
              supported: true,
            },
            {
              case: "completed attempt",
              phase: "completed",
              reservationId: null,
              settlementState: "not_reserved",
              supported: false,
            },
            {
              case: "confirmed no execution with pending release",
              phase: "confirmed_no_execution",
              reservationId: "native-matrix-release-pending",
              settlementState: "release_pending",
              supported: false,
            },
            {
              case: "capture pending",
              phase: "unknown",
              reservationId: "native-matrix-capture-pending",
              settlementState: "capture_pending",
              supported: false,
            },
            {
              case: "captured",
              phase: "unknown",
              reservationId: "native-matrix-captured",
              settlementState: "captured",
              supported: false,
            },
            {
              case: "released",
              phase: "unknown",
              reservationId: "native-matrix-released",
              settlementState: "released",
              supported: false,
            },
            {
              case: "release pending",
              phase: "unknown",
              reservationId: "native-matrix-release-pending-2",
              settlementState: "release_pending",
              supported: false,
            },
            {
              case: "unknown settlement without reservation",
              phase: "unknown",
              reservationId: null,
              settlementState: "unknown",
              supported: false,
            },
          ] as const;
          const matrixCandidates = [] as Array<
            Awaited<ReturnType<typeof seedNativeCandidate>> & {
              case: string;
              supported: boolean;
            }
          >;
          for (const item of matrix) {
            const seeded = await seedNativeCandidate(observerClient, {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              phase: item.phase,
              reservationId: item.reservationId,
              settlementState: item.settlementState,
            });
            matrixCandidates.push({
              ...seeded,
              case: item.case,
              supported: item.supported,
            });
          }
          const existingRetainedAttempt = matrixCandidates.find(
            (candidate) =>
              candidate.case === "unknown with reserved but unresolved funds",
          );
          if (!existingRetainedAttempt)
            throw new Error("Native unresolved reservation control was not seeded.");
          const existingOutboxId = randomUUID();
          await observerClient.unsafe(
            `INSERT INTO planning_billing_settlement_outbox
               (id,workspace_id,request_id,attempt_id,reservation_id,action,
                idempotency_key,state,created_at,updated_at)
             VALUES ($1,$2,$3,$4,'native-matrix-unknown','retain',$5,'pending',
                     clock_timestamp(),clock_timestamp())`,
            [
              existingOutboxId,
              fixture.workspaceId,
              existingRetainedAttempt.requestId,
              existingRetainedAttempt.attemptId,
              `${existingRetainedAttempt.attemptId}:retain`,
            ],
          );
          const existingOutboxBefore = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
             WHERE id=${existingOutboxId} AND workspace_id=${fixture.workspaceId}`;
          const contradictory = await seedNativeCandidate(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            phase: "dispatch_possible",
            reservationId: "native-contradictory-reservation",
            settlementState: "reserved",
            requestOperationId: "operation-recorded-on-request",
            attemptOperationId: "contradictory-attempt-operation",
          });
          matrixCandidates.push({
            ...contradictory,
            case: "contradictory persisted remote operation binding",
            supported: false,
          });
          const maxVersion = await seedNativeCandidate(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            phase: "prepared",
            requestVersion: 2_147_483_647,
          });
          matrixCandidates.push({
            ...maxVersion,
            case: "non-incrementable request version",
            supported: false,
          });
          const memberPositive = await seedNativeCandidate(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveCurrentMemberId,
            phase: "dispatch_possible",
            reservationId: "native-current-member-reservation",
            settlementState: "reserved",
          });

          const unsupportedIds = matrixCandidates
            .filter((candidate) => !candidate.supported)
            .map((candidate) => candidate.requestId);
          const unsupportedBefore = {
            requests: await observerClient<{ id: string; row_data: unknown }[]>`
              SELECT id,to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=ANY(${unsupportedIds}::uuid[]) ORDER BY id`,
            attempts: await observerClient<{ id: string; row_data: unknown }[]>`
              SELECT id,to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE request_id=ANY(${unsupportedIds}::uuid[]) ORDER BY id`,
            outbox: await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
               WHERE request_id=ANY(${unsupportedIds}::uuid[]) ORDER BY id`,
          };
          const otherWorkspace = {
            id: randomUUID(),
            ownerId: randomUUID(),
            initiatorId: randomUUID(),
            requestId: randomUUID(),
            attemptId: randomUUID(),
            leaseToken: randomUUID(),
          };
          await observerClient.begin(async (tx) => {
            await tx.unsafe(
              `INSERT INTO users (id,email) VALUES ($1,$2),($3,$4),($5,$6)`,
              [
                otherWorkspace.ownerId,
                `other-owner-${otherWorkspace.ownerId}@example.test`,
                otherWorkspace.initiatorId,
                `other-initiator-${otherWorkspace.initiatorId}@example.test`,
                randomUUID(),
                `other-unused-${randomUUID()}@example.test`,
              ],
            );
            await tx.unsafe(
              `INSERT INTO identity_workspaces (id,name,owner_user_id)
               VALUES ($1,'Unrelated workspace',$2)`,
              [otherWorkspace.id, otherWorkspace.ownerId],
            );
            await tx.unsafe(
              `INSERT INTO identity_memberships (workspace_id,user_id)
               VALUES ($1,$2),($1,$3)`,
              [otherWorkspace.id, otherWorkspace.ownerId, otherWorkspace.initiatorId],
            );
            await tx.unsafe(
              `INSERT INTO planning_requests
                 (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
                  lease_token,lease_expires_at,next_attempt_at,created_at,updated_at)
               VALUES ($1,$2,$3,$3,'chat','running','{}'::jsonb,$4,$5,
                       clock_timestamp()+interval '1 day',
                       clock_timestamp()-interval '1 minute',
                       clock_timestamp()-interval '2 minutes',
                       clock_timestamp()-interval '1 minute')`,
              [
                otherWorkspace.requestId,
                otherWorkspace.id,
                otherWorkspace.initiatorId,
                createHash("sha256").update(otherWorkspace.requestId).digest("hex"),
                otherWorkspace.leaseToken,
              ],
            );
            await tx.unsafe(
              `INSERT INTO planning_request_attempts
                 (id,workspace_id,request_id,ordinal,lease_token,phase)
               VALUES ($1,$2,$3,1,$4,'dispatch_possible')`,
              [
                otherWorkspace.attemptId,
                otherWorkspace.id,
                otherWorkspace.requestId,
                otherWorkspace.leaseToken,
              ],
            );
          });
          const otherWorkspaceBefore = {
            request: await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${otherWorkspace.requestId}
                 AND workspace_id=${otherWorkspace.id}`,
            attempt: await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE id=${otherWorkspace.attemptId}
                 AND workspace_id=${otherWorkspace.id}`,
          };
          const matrixRun = await runRelayBatch({
            store,
            billing: runtime.billing,
            gateway: runtime.gateway,
            maxJobs: 5,
          });
          expect(matrixRun).toMatchObject({ recovered: 4, claimed: 0 });
          expect(
            Object.values(billingCalls).every((call) => call.mock.calls.length === 0),
          ).toBe(true);
          const unsupportedAfter = {
            requests: await observerClient<{ id: string; row_data: unknown }[]>`
              SELECT id,to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=ANY(${unsupportedIds}::uuid[]) ORDER BY id`,
            attempts: await observerClient<{ id: string; row_data: unknown }[]>`
              SELECT id,to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE request_id=ANY(${unsupportedIds}::uuid[]) ORDER BY id`,
            outbox: await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
               WHERE request_id=ANY(${unsupportedIds}::uuid[]) ORDER BY id`,
          };
          expect(unsupportedAfter).toEqual(unsupportedBefore);
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
               WHERE id=${existingOutboxId} AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual(existingOutboxBefore);
          const nativeContentAfter = await observerClient<
            { table_name: string; row_count: number }[]
          >`
            SELECT 'planning_messages' AS table_name,count(*)::integer AS row_count
              FROM planning_messages WHERE workspace_id=${fixture.workspaceId}
               AND request_id=ANY(${matrixCandidates.map((candidate) => candidate.requestId)}::uuid[])
            UNION ALL SELECT 'planning_suggestion_results',count(*)::integer
              FROM planning_suggestion_results WHERE workspace_id=${fixture.workspaceId}
               AND request_id=ANY(${matrixCandidates.map((candidate) => candidate.requestId)}::uuid[])
            UNION ALL SELECT 'planning_proposals',count(*)::integer
              FROM planning_proposals WHERE workspace_id=${fixture.workspaceId}
               AND request_id=ANY(${matrixCandidates.map((candidate) => candidate.requestId)}::uuid[])
            UNION ALL SELECT 'planning_angles',count(*)::integer
              FROM planning_angles WHERE workspace_id=${fixture.workspaceId}
               AND request_id=ANY(${matrixCandidates.map((candidate) => candidate.requestId)}::uuid[])`;
          expect(nativeContentAfter.map((row) => row.row_count)).toEqual([0, 0, 0, 0]);
          const otherWorkspaceAfter = {
            request: await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${otherWorkspace.requestId}
                 AND workspace_id=${otherWorkspace.id}`,
            attempt: await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE id=${otherWorkspace.attemptId}
                 AND workspace_id=${otherWorkspace.id}`,
          };
          expect(otherWorkspaceAfter).toEqual(otherWorkspaceBefore);
          const supportedIds = matrixCandidates
            .filter((candidate) => candidate.supported)
            .map((candidate) => candidate.requestId);
          const supportedRows = await observerClient<
            { id: string; state: string; error_code: string }[]
          >`
            SELECT id,state,error_code FROM planning_requests
             WHERE id=ANY(${supportedIds}::uuid[]) ORDER BY id`;
          expect(supportedRows).toHaveLength(3);
          expect(
            supportedRows.every(
              (row) => row.state === "failed" && row.error_code === "OUTCOME_UNKNOWN",
            ),
          ).toBe(true);
          const supportedAttempts = await observerClient<
            { request_id: string; phase: string; settlement_state: string; safe_evidence: string }[]
          >`
            SELECT request_id,phase,settlement_state,safe_evidence
              FROM planning_request_attempts
             WHERE request_id=ANY(${supportedIds}::uuid[]) ORDER BY request_id`;
          expect(
            supportedAttempts.every(
              (row) =>
                row.phase === "unknown" &&
                row.safe_evidence === "INITIATOR_REVOKED_EXPIRED",
            ),
          ).toBe(true);
          const memberRequest = await observerClient<
            { state: string; error_code: string }[]
          >`
            SELECT state,error_code FROM planning_requests
             WHERE id=${memberPositive.requestId} AND workspace_id=${fixture.workspaceId}`;
          const memberAttempt = await observerClient<
            { phase: string; settlement_state: string; safe_evidence: string }[]
          >`
            SELECT phase,settlement_state,safe_evidence FROM planning_request_attempts
             WHERE request_id=${memberPositive.requestId} AND workspace_id=${fixture.workspaceId}`;
          const memberOutbox = await observerClient<
            { action: string; state: string }[]
          >`
            SELECT action,state FROM planning_billing_settlement_outbox
             WHERE request_id=${memberPositive.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          expect(memberRequest).toEqual([
            { state: "failed", error_code: "OUTCOME_UNKNOWN" },
          ]);
          expect(memberAttempt).toEqual([
            {
              phase: "unknown",
              settlement_state: "unknown",
              safe_evidence: "LEASE_EXPIRED_RECOVERY",
            },
          ]);
          expect(memberOutbox).toEqual([{ action: "retain", state: "pending" }]);

          const requestWaitCandidate = await seedNativeCandidate(
            observerClient,
            {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              phase: "dispatch_possible",
              requestOperationId: "request-operation-observed",
              attemptOperationId: "request-operation-observed",
            },
          );
          const requestBeforeWait = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${requestWaitCandidate.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          const attemptBeforeWait = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${requestWaitCandidate.attemptId}
               AND workspace_id=${fixture.workspaceId}`;
          let requestLocked!: () => void;
          let requestLockFailed!: (error: unknown) => void;
          const requestLockHeld = new Promise<void>((resolve, reject) => {
            requestLocked = resolve;
            requestLockFailed = reject;
          });
          let releaseRequest!: () => void;
          const requestLockGate = new Promise<void>((resolve) => {
            releaseRequest = resolve;
          });
          releaseWorkspaceLock = releaseRequest;
          blockerTransaction = blockerClient
            .begin(async (tx) => {
              await tx.unsafe(
                `SELECT id FROM planning_requests WHERE id=$1 AND workspace_id=$2 FOR UPDATE`,
                [requestWaitCandidate.requestId, fixture.workspaceId],
              );
              requestLocked();
              await requestLockGate;
            })
            .catch((error: unknown) => {
              requestLockFailed(error);
              throw error;
            });
          void blockerTransaction.catch(() => undefined);
          await requestLockHeld;
          const requestWaitRecovery = store.recoverExpired(5);
          pendingRecovery = requestWaitRecovery;
          void requestWaitRecovery.catch(() => undefined);
          const requestWaitDeadline = Math.min(
            nativeWorkDeadline,
            Date.now() + 12_000,
          );
          let observedRequestWait = false;
          while (Date.now() < requestWaitDeadline) {
            const waiting = await observerClient<
              { pid: number; query: string; wait_event_type: string | null }[]
            >`
              SELECT pid,query,wait_event_type FROM pg_stat_activity
               WHERE application_name=${applicationName}
                 AND state='active' AND wait_event_type='Lock'
                 AND query ILIKE '%FROM planning_requests r%'
            `;
            if (waiting.length > 0) {
              observedRequestWait = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          if (!observedRequestWait)
            throw new Error("Native request-row lock wait was not observed.");
          await observerClient.unsafe(
            `UPDATE planning_request_attempts
                SET remote_operation_id='operation-changed-behind-request-lock'
              WHERE id=$1 AND workspace_id=$2 AND request_id=$3`,
            [
              requestWaitCandidate.attemptId,
              fixture.workspaceId,
              requestWaitCandidate.requestId,
            ],
          );
          releaseRequest();
          releaseWorkspaceLock = undefined;
          await blockerTransaction;
          await expect(requestWaitRecovery).resolves.toBe(0);
          pendingRecovery = undefined;
          const requestAfterWait = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${requestWaitCandidate.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          const attemptAfterWait = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${requestWaitCandidate.attemptId}
               AND workspace_id=${fixture.workspaceId}`;
          expect(requestAfterWait).toEqual(requestBeforeWait);
          expect(attemptAfterWait[0]?.row_data).toMatchObject({
            remote_operation_id: "operation-changed-behind-request-lock",
            phase: "dispatch_possible",
          });
          const requestWaitAudit = await observerClient<{ id: string }[]>`
            SELECT id FROM identity_audit_events
             WHERE workspace_id=${fixture.workspaceId}
               AND target_id=${requestWaitCandidate.requestId}`;
          expect(requestWaitAudit).toEqual([]);

          const attemptWaitCandidate = await seedNativeCandidate(
            observerClient,
            {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              phase: "unknown",
            },
          );
          let attemptLocked!: () => void;
          let attemptLockFailed!: (error: unknown) => void;
          const attemptLockHeld = new Promise<void>((resolve, reject) => {
            attemptLocked = resolve;
            attemptLockFailed = reject;
          });
          let releaseAttempt!: () => void;
          const attemptLockGate = new Promise<void>((resolve) => {
            releaseAttempt = resolve;
          });
          releaseWorkspaceLock = releaseAttempt;
          blockerTransaction = blockerClient
            .begin(async (tx) => {
              await tx.unsafe(
                `SELECT id FROM planning_request_attempts
                  WHERE id=$1 AND workspace_id=$2 FOR UPDATE`,
                [attemptWaitCandidate.attemptId, fixture.workspaceId],
              );
              attemptLocked();
              await attemptLockGate;
            })
            .catch((error: unknown) => {
              attemptLockFailed(error);
              throw error;
            });
          void blockerTransaction.catch(() => undefined);
          await attemptLockHeld;
          const attemptWaitRecovery = store.recoverExpired(5);
          pendingRecovery = attemptWaitRecovery;
          void attemptWaitRecovery.catch(() => undefined);
          const attemptWaitDeadline = Math.min(
            nativeWorkDeadline,
            Date.now() + 12_000,
          );
          let observedAttemptWait = false;
          while (Date.now() < attemptWaitDeadline) {
            const waiting = await observerClient<
              { pid: number; query: string; wait_event_type: string | null }[]
            >`
              SELECT pid,query,wait_event_type FROM pg_stat_activity
               WHERE application_name=${applicationName}
                 AND state='active' AND wait_event_type='Lock'
                 AND query ILIKE '%FROM planning_request_attempts a%'
            `;
            if (waiting.length > 0) {
              observedAttemptWait = true;
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
          if (!observedAttemptWait)
            throw new Error("Native attempt-row lock wait was not observed.");
          const expiryAtAttemptWait = await observerClient<
            { expired: boolean }[]
          >`
            SELECT lease_expires_at<=clock_timestamp() AS expired
              FROM planning_requests
             WHERE id=${attemptWaitCandidate.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          expect(expiryAtAttemptWait).toEqual([{ expired: true }]);
          releaseAttempt();
          releaseWorkspaceLock = undefined;
          await blockerTransaction;
          await expect(attemptWaitRecovery).resolves.toBe(1);
          pendingRecovery = undefined;
          const attemptAfterLock = await observerClient<
            { phase: string; safe_evidence: string; settlement_state: string }[]
          >`
            SELECT phase,safe_evidence,settlement_state
              FROM planning_request_attempts
             WHERE id=${attemptWaitCandidate.attemptId}
               AND workspace_id=${fixture.workspaceId}`;
          expect(attemptAfterLock).toEqual([
            {
              phase: "unknown",
              safe_evidence: "INITIATOR_REVOKED_EXPIRED",
              settlement_state: "not_reserved",
            },
          ]);

          const capabilityWaitCandidate = await seedNativeCandidate(
            observerClient,
            {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              phase: "dispatch_possible",
            },
          );
          const observedCandidates = runtime.database.listCandidatesByClass;
          const guardedRecovery =
            runtime.database.recoverRevokedExpiredExecution;
          if (!observedCandidates || !guardedRecovery)
            throw new Error("Guarded revoked-expiry runtime binding is unavailable.");
          const observed = await observedCandidates.call(
            runtime.database,
            "expired_execution",
            20,
          );
          const capabilityWaitObservation = observed.find(
            (candidate) => candidate.requestId === capabilityWaitCandidate.requestId,
          );
          if (!capabilityWaitObservation)
            throw new Error("Capability-wait candidate was not discovered.");
          const capabilityRequestBefore = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${capabilityWaitCandidate.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          const capabilityAttemptBefore = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${capabilityWaitCandidate.attemptId}
               AND workspace_id=${fixture.workspaceId}`;
          let capabilityLockHeld!: () => void;
          let capabilityLockFailed!: (error: unknown) => void;
          const capabilityWorkspaceHeld = new Promise<void>((resolve, reject) => {
            capabilityLockHeld = resolve;
            capabilityLockFailed = reject;
          });
          let releaseCapability!: () => void;
          const capabilityLockGate = new Promise<void>((resolve) => {
            releaseCapability = resolve;
          });
          releaseWorkspaceLock = releaseCapability;
          blockerTransaction = blockerClient
            .begin(async (tx) => {
              await tx.unsafe(
                `SELECT id FROM identity_workspaces WHERE id=$1 FOR UPDATE`,
                [fixture.workspaceId],
              );
              capabilityLockHeld();
              await capabilityLockGate;
            })
            .catch((error: unknown) => {
              capabilityLockFailed(error);
              throw error;
            });
          void blockerTransaction.catch(() => undefined);
          await capabilityWorkspaceHeld;
          const capabilityWait = guardedRecovery.call(
            runtime.database,
            capabilityWaitObservation,
          );
          pendingRecovery = capabilityWait;
          void capabilityWait.catch(() => undefined);
          try {
            const capabilityWaitDeadline = Math.min(
              nativeWorkDeadline,
              Date.now() + 12_000,
            );
            let capabilityBlocked = false;
            while (Date.now() < capabilityWaitDeadline) {
              const waiting = await observerClient<
                { pid: number; query: string; wait_event_type: string | null }[]
              >`
                SELECT pid,query,wait_event_type FROM pg_stat_activity
                 WHERE application_name=${applicationName}
                   AND state='active' AND wait_event_type='Lock'
                   AND query ILIKE '%FROM identity_workspaces%'
              `;
              if (waiting.length > 0) {
                capabilityBlocked = true;
                break;
              }
              await new Promise((resolve) => setTimeout(resolve, 25));
            }
            if (!capabilityBlocked)
              throw new Error("Native capability revocation wait was not observed.");
            process.env.INTERNAL_JOB_SCOPES = "";
            releaseCapability();
            releaseWorkspaceLock = undefined;
            await blockerTransaction;
            await expect(capabilityWait).rejects.toMatchObject({
              code: "FORBIDDEN",
            });
            pendingRecovery = undefined;
          } finally {
            process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
            releaseCapability();
            await blockerTransaction?.catch(() => undefined);
            releaseWorkspaceLock = undefined;
          }
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${capabilityWaitCandidate.requestId}
                 AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual(capabilityRequestBefore);
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE id=${capabilityWaitCandidate.attemptId}
                 AND workspace_id=${fixture.workspaceId}`,
          ).resolves.toEqual(capabilityAttemptBefore);

          const rollbackCandidate = await seedNativeCandidate(observerClient, {
            workspaceId: fixture.workspaceId,
            initiatorId: liveInitiatorId,
            phase: "unknown",
          });
          const [rollbackRequestBefore] = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${rollbackCandidate.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          const [rollbackAttemptBefore] = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${rollbackCandidate.attemptId}
               AND workspace_id=${fixture.workspaceId}`;
          await observerClient.unsafe(
            `ALTER TABLE identity_audit_events
             ADD CONSTRAINT reject_one_revoked_expiry_audit
             CHECK (action <> 'planning.relay_job_changed'
                    OR target_id <> '${rollbackCandidate.requestId}')`,
          );
          const rollbackObserved = await observedCandidates.call(
            runtime.database,
            "expired_execution",
            20,
          );
          const exactRollbackObservation = rollbackObserved.find(
            (candidate) => candidate.requestId === rollbackCandidate.requestId,
          );
          if (!exactRollbackObservation)
            throw new Error("Rollback candidate was not discovered.");
          await expect(
            guardedRecovery.call(runtime.database, exactRollbackObservation),
          ).rejects.toThrow();
          pendingRecovery = undefined;
          const [rollbackRequestAfter] = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${rollbackCandidate.requestId}
               AND workspace_id=${fixture.workspaceId}`;
          const [rollbackAttemptAfter] = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${rollbackCandidate.attemptId}
               AND workspace_id=${fixture.workspaceId}`;
          const rollbackAudit = await observerClient<{ id: string }[]>`
            SELECT id FROM identity_audit_events
             WHERE workspace_id=${fixture.workspaceId}
               AND target_id=${rollbackCandidate.requestId}`;
          expect(rollbackRequestAfter).toEqual(rollbackRequestBefore);
          expect(rollbackAttemptAfter).toEqual(rollbackAttemptBefore);
          expect(rollbackAudit).toEqual([]);

          await observerClient.unsafe(
            `UPDATE planning_requests
                SET next_attempt_at=clock_timestamp()+interval '1 day'
              WHERE workspace_id=$1 AND state='running'`,
            [fixture.workspaceId],
          );
          const requestDriftCases = [
            {
              label: "request state",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests SET state='failed'
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "initiator",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests SET actor_id=$3
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId, fixture.ownerId],
                ),
            },
            {
              label: "attempt ordinal",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests SET attempt=2
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "next attempt time",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests
                      SET next_attempt_at=clock_timestamp()+interval '1 hour'
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "request lease token",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests SET lease_token=gen_random_uuid()
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "request lease expiry",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests
                      SET lease_expires_at=clock_timestamp()+interval '1 hour'
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "cancel marker",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests SET cancel_requested_at=clock_timestamp()
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "request provider operation",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests
                      SET provider_operation_id='tuple-drift-operation'
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
            {
              label: "request updated timestamp",
              mutate: (requestId: string) =>
                observerClient!.unsafe(
                  `UPDATE planning_requests
                      SET updated_at=clock_timestamp()+interval '1 hour'
                    WHERE id=$1 AND workspace_id=$2`,
                  [requestId, fixture.workspaceId],
                ),
            },
          ] as const;
          for (const driftCase of requestDriftCases) {
            if (Date.now() >= nativeWorkDeadline)
              throw new Error("Native fixture exceeded its absolute work deadline.");
            const seeded = await seedNativeCandidate(observerClient, {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              phase: "dispatch_possible",
            });
            const currentCandidates = await observedCandidates.call(
              runtime.database,
              "expired_execution",
              20,
            );
            const current = currentCandidates.find(
              (candidate) => candidate.requestId === seeded.requestId,
            );
            if (!current)
              throw new Error(`Native ${driftCase.label} candidate was not discovered.`);
            await driftCase.mutate(seeded.requestId);
            const requestAtDrift = await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${seeded.requestId} AND workspace_id=${fixture.workspaceId}`;
            const attemptAtDrift = await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE id=${seeded.attemptId} AND workspace_id=${fixture.workspaceId}`;
            await expect(
              guardedRecovery.call(runtime.database, current),
            ).resolves.toBe("stale");
            await expect(
              observerClient<{ row_data: unknown }[]>`
                SELECT to_jsonb(r) AS row_data FROM planning_requests r
                 WHERE id=${seeded.requestId} AND workspace_id=${fixture.workspaceId}`,
            ).resolves.toEqual(requestAtDrift);
            await expect(
              observerClient<{ row_data: unknown }[]>`
                SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
                 WHERE id=${seeded.attemptId} AND workspace_id=${fixture.workspaceId}`,
            ).resolves.toEqual(attemptAtDrift);
            expect(
              await observerClient<{ id: string }[]>`
                SELECT id FROM identity_audit_events
                 WHERE workspace_id=${fixture.workspaceId}
                   AND target_id=${seeded.requestId}`,
            ).toEqual([]);
          }

          const attemptDriftCases = [
            {
              label: "attempt phase",
              input: { phase: "dispatch_possible" },
              mutate: (row: { requestId: string; attemptId: string }) =>
                observerClient!.unsafe(
                  `UPDATE planning_request_attempts SET phase='completed'
                    WHERE id=$1 AND request_id=$2`,
                  [row.attemptId, row.requestId],
                ),
            },
            {
              label: "attempt token",
              input: { phase: "dispatch_possible" },
              mutate: (row: { requestId: string; attemptId: string }) =>
                observerClient!.unsafe(
                  `UPDATE planning_request_attempts SET lease_token=gen_random_uuid()
                    WHERE id=$1 AND request_id=$2`,
                  [row.attemptId, row.requestId],
                ),
            },
            {
              label: "attempt ordinal",
              input: { phase: "dispatch_possible" },
              mutate: (row: { requestId: string; attemptId: string }) =>
                observerClient!.unsafe(
                  `UPDATE planning_request_attempts SET ordinal=2
                    WHERE id=$1 AND request_id=$2`,
                  [row.attemptId, row.requestId],
                ),
            },
            {
              label: "attempt reservation binding",
              input: { phase: "dispatch_possible" },
              mutate: (row: { requestId: string; attemptId: string }) =>
                observerClient!.unsafe(
                  `UPDATE planning_request_attempts
                      SET billing_reservation_id='tuple-drift-reservation'
                    WHERE id=$1 AND request_id=$2`,
                  [row.attemptId, row.requestId],
                ),
            },
            {
              label: "attempt remote operation binding",
              input: {
                phase: "dispatch_possible",
                requestOperationId: "operation-bound-in-request",
                attemptOperationId: "operation-bound-in-request",
              },
              mutate: (row: { requestId: string; attemptId: string }) =>
                observerClient!.unsafe(
                  `UPDATE planning_request_attempts
                      SET remote_operation_id='attempt-operation-drift'
                    WHERE id=$1 AND request_id=$2`,
                  [row.attemptId, row.requestId],
                ),
            },
          ] as const;
          for (const driftCase of attemptDriftCases) {
            if (Date.now() >= nativeWorkDeadline)
              throw new Error("Native fixture exceeded its absolute work deadline.");
            const seeded = await seedNativeCandidate(observerClient, {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              ...driftCase.input,
            });
            const currentCandidates = await observedCandidates.call(
              runtime.database,
              "expired_execution",
              20,
            );
            const current = currentCandidates.find(
              (candidate) => candidate.requestId === seeded.requestId,
            );
            if (!current)
              throw new Error(`Native ${driftCase.label} candidate was not discovered.`);
            await driftCase.mutate(seeded);
            const requestAtDrift = await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${seeded.requestId} AND workspace_id=${fixture.workspaceId}`;
            const attemptAtDrift = await observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE id=${seeded.attemptId} AND workspace_id=${fixture.workspaceId}`;
            await expect(
              guardedRecovery.call(runtime.database, current),
            ).resolves.toBe("stale");
            await expect(
              observerClient<{ row_data: unknown }[]>`
                SELECT to_jsonb(r) AS row_data FROM planning_requests r
                 WHERE id=${seeded.requestId} AND workspace_id=${fixture.workspaceId}`,
            ).resolves.toEqual(requestAtDrift);
            await expect(
              observerClient<{ row_data: unknown }[]>`
                SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
                 WHERE id=${seeded.attemptId} AND workspace_id=${fixture.workspaceId}`,
            ).resolves.toEqual(attemptAtDrift);
            expect(
              await observerClient<{ id: string }[]>`
                SELECT id FROM identity_audit_events
                 WHERE workspace_id=${fixture.workspaceId}
                   AND target_id=${seeded.requestId}`,
            ).toEqual([]);
          }

          const requestBindingCandidate = await seedNativeCandidate(
            observerClient,
            {
              workspaceId: fixture.workspaceId,
              initiatorId: liveInitiatorId,
              phase: "dispatch_possible",
            },
          );
          const siblingRequestId = randomUUID();
          await observerClient.unsafe(
            `INSERT INTO planning_requests
               (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
                lease_token,lease_expires_at,next_attempt_at)
             VALUES ($1,$2,$3,$3,'chat','running','{}'::jsonb,$4,$5,
                     clock_timestamp()-interval '1 minute',
                     clock_timestamp()-interval '1 minute')`,
            [
              siblingRequestId,
              fixture.workspaceId,
              liveInitiatorId,
              createHash("sha256").update(siblingRequestId).digest("hex"),
              randomUUID(),
            ],
          );
          const requestBindingRows = await observedCandidates.call(
            runtime.database,
            "expired_execution",
            20,
          );
          const requestBindingObservation = requestBindingRows.find(
            (candidate) => candidate.requestId === requestBindingCandidate.requestId,
          );
          if (!requestBindingObservation)
            throw new Error("Native attempt request-binding candidate was not discovered.");
          const requestBindingBefore = await observerClient<{ row_data: unknown }[]>`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${requestBindingCandidate.attemptId}`;
          await observerClient.unsafe(
            `UPDATE planning_request_attempts SET request_id=$2
              WHERE id=$1 AND workspace_id=$3`,
            [
              requestBindingCandidate.attemptId,
              siblingRequestId,
              fixture.workspaceId,
            ],
          );
          const requestBindingAfterMutation = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
             WHERE id=${requestBindingCandidate.attemptId}`;
          await expect(
            guardedRecovery.call(runtime.database, requestBindingObservation),
          ).resolves.toBe("stale");
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(a) AS row_data FROM planning_request_attempts a
               WHERE id=${requestBindingCandidate.attemptId}`,
          ).resolves.toEqual(requestBindingAfterMutation);
          expect(requestBindingBefore).not.toEqual(requestBindingAfterMutation);

          const [wrongWorkspaceSource] = await observedCandidates.call(
            runtime.database,
            "expired_execution",
            20,
          );
          if (!wrongWorkspaceSource)
            throw new Error("Native workspace-boundary source candidate is missing.");
          const wrongWorkspaceSnapshot = await observerClient<
            { row_data: unknown }[]
          >`
            SELECT to_jsonb(r) AS row_data FROM planning_requests r
             WHERE id=${wrongWorkspaceSource.requestId}
               AND workspace_id=${wrongWorkspaceSource.workspaceId}`;
          await expect(
            guardedRecovery.call(runtime.database, {
              ...wrongWorkspaceSource,
              workspaceId: randomUUID(),
            }),
          ).resolves.toBe("stale");
          await expect(
            observerClient<{ row_data: unknown }[]>`
              SELECT to_jsonb(r) AS row_data FROM planning_requests r
               WHERE id=${wrongWorkspaceSource.requestId}
                 AND workspace_id=${wrongWorkspaceSource.workspaceId}`,
          ).resolves.toEqual(wrongWorkspaceSnapshot);
          await expect(
            guardedRecovery.call(runtime.database, {
              ...wrongWorkspaceSource,
              requestId: randomUUID(),
            }),
          ).resolves.toBe("stale");
        } finally {
          releaseWorkspaceLock?.();
          const cleanupFailures: string[] = [];
          const attemptCleanup = async (
            name: string,
            action: (() => Promise<unknown>) | undefined,
          ) => {
            if (!action) return true;
            try {
              await action();
              return true;
            } catch {
              cleanupFailures.push(name);
              return false;
            }
          };
          let operationsDrained = true;
          operationsDrained =
            (await attemptCleanup("membership removal drain", () =>
              membershipRemoval ?? Promise.resolve(),
            )) && operationsDrained;
          operationsDrained =
            (await attemptCleanup("workspace blocker drain", () =>
              blockerTransaction ?? Promise.resolve(),
            )) && operationsDrained;
          operationsDrained =
            (await attemptCleanup("worker drain", () => worker ?? Promise.resolve())) &&
            operationsDrained;
          operationsDrained =
            (await attemptCleanup("recovery drain", () =>
              pendingRecovery ?? Promise.resolve(),
            )) && operationsDrained;
          dbHarness.database = null;
          let clientsClosed = true;
          clientsClosed =
            (await attemptCleanup("observer client close", () =>
              observerClient?.end({ timeout: 5 }) ?? Promise.resolve(),
            )) && clientsClosed;
          clientsClosed =
            (await attemptCleanup("blocker client close", () =>
              blockerClient?.end({ timeout: 5 }) ?? Promise.resolve(),
            )) && clientsClosed;
          clientsClosed =
            (await attemptCleanup("application client close", () =>
              applicationClient?.end({ timeout: 5 }) ?? Promise.resolve(),
            )) && clientsClosed;
          if (
            createdSchema &&
            cleanupSchema === createdSchema &&
            ddlClient &&
            operationsDrained &&
            clientsClosed
          ) {
            await attemptCleanup("authorized fixture schema cleanup", () =>
              ddlClient?.unsafe(`DROP SCHEMA IF EXISTS ${createdSchema} CASCADE`) ??
                Promise.resolve(),
            );
          }
          await attemptCleanup("setup client close", () =>
            ddlClient?.end({ timeout: 5 }) ?? Promise.resolve(),
          );
          try {
            restoreNetworkGuards();
          } catch {
            cleanupFailures.push("network guard restoration");
          }
          if (cleanupFailures.length > 0)
            throw new Error(
              `Native fixture cleanup was incomplete: ${cleanupFailures.join(", ")}.`,
            );
        }
      },
      45_000,
    );
  },
);
