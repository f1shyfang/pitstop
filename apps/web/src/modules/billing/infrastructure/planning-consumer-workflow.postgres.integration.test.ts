import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { runRelayBatch } from "@/modules/planning/application/relay-worker";
import { ensurePlanningAuditActionsRegistered } from "@/modules/planning/infrastructure/audit-actions";
import { hashPlanningBillingRecord } from "@/modules/planning/infrastructure/billing-consumer";
import { PostgresRelayJobStore } from "@/modules/planning/infrastructure/postgres-relay-store";
import {
  createRelayGateway,
  type RelayGateway,
} from "@/modules/planning/infrastructure/relay-gateway";
import { createPlanningRelayRuntime } from "@/modules/planning/infrastructure/relay-runtime";

const dbHarness = vi.hoisted(() => ({ database: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: () => dbHarness.database }));

const testUrl = process.env.TEST_DATABASE_URL;
if (testUrl) {
  const parsed = new URL(testUrl);
  const databaseName = decodeURIComponent(
    parsed.pathname.slice(1),
  ).toLowerCase();
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname) ||
    !/(^|[_-])test([_-]|$)/u.test(databaseName) ||
    testUrl === process.env.DATABASE_URL
  )
    throw new Error(
      "Planning/Billing native workflow requires an explicit loopback TEST_DATABASE_URL with a test-marked database name, distinct from DATABASE_URL.",
    );
}

const migrationsFolder = fileURLToPath(
  new URL("../../../../drizzle/", import.meta.url),
);
const stagingDraftPath = fileURLToPath(
  new URL(
    "../../../../../../.codex/planning-consumer-migration-draft.sql",
    import.meta.url,
  ),
);
const OWNER_UNITS = "13";
const APPROVED_STAGING_DRAFT_SHA256 =
  "9a81f24b56d8a3142ce4e51fbea390deaca3db00b134c147d92c8464bf56c301";
const PLANNING_INPUT_SCHEMA = {
  type: "object",
  properties: {
    prompt: { type: "string", minLength: 1, maxLength: 1000 },
  },
  required: ["prompt"],
  additionalProperties: false,
};
const GATEWAY_CONFIG = {
  endpoint: "http://127.0.0.1:8877",
  credential: "controlled-native-test-credential",
  model: "controlled-model",
  expectedProviderId: "controlled-provider",
  expectedProviderVersion: "provider-v1",
  expectedModelId: "controlled-model",
  expectedModelVersion: "model-v1",
};
const suggestions = [
  {
    name: "A quiet beginning",
    description: "A calm first step for the audience.",
  },
  {
    name: "A useful comparison",
    description: "Compare two practical choices.",
  },
  {
    name: "A behind-the-scenes view",
    description: "Show how the work comes together.",
  },
  {
    name: "A customer question",
    description: "Answer a common customer question.",
  },
  {
    name: "A small weekly habit",
    description: "Suggest an easy repeatable habit.",
  },
];

type Fixture = {
  workspaceId: string;
  ownerId: string;
  memberId: string;
  accountId: string;
  requestId: string;
};

let client: ReturnType<typeof postgres> | undefined;
let capability: ReturnType<typeof serviceCapabilityForCli>;
const originalJobToken = process.env.INTERNAL_JOB_TOKEN;
const originalJobScopes = process.env.INTERNAL_JOB_SCOPES;

async function seedFixture(label: string): Promise<Fixture> {
  if (!client) throw new Error("Native workflow database is unavailable");
  const workspaceId = randomUUID();
  const ownerId = randomUUID();
  const memberId = randomUUID();
  const accountId = randomUUID();
  const requestId = randomUUID();
  const threadId = randomUUID();
  const input = { topic: `Controlled relay ${label}` };
  const catalogVersion = `planning-relay-test-${randomUUID()}`;
  const snapshot = {
    features: { planning_relay: true },
    pricedActions: {
      "planning.relay": {
        feature: "planning_relay",
        units: OWNER_UNITS,
        inputSchema: PLANNING_INPUT_SCHEMA,
        outputPolicy: { mode: "fixed", outputCount: 1 },
      },
    },
  };

  await client`INSERT INTO users(id,email) VALUES
    (${ownerId},${`${ownerId}@planning-test.invalid`}),
    (${memberId},${`${memberId}@planning-test.invalid`})`;
  await client.begin(async (tx) => {
    await tx`INSERT INTO identity_workspaces(id,name,owner_user_id)
      VALUES(${workspaceId},${`Planning workflow ${label}`},${ownerId})`;
    await tx`INSERT INTO identity_memberships(workspace_id,user_id)
      VALUES(${workspaceId},${ownerId}),(${workspaceId},${memberId})`;
  });
  await client`INSERT INTO billing_accounts(id,owner_actor_id,state)
    VALUES(${accountId},${ownerId},'active')`;
  await client`INSERT INTO billing_workspace_links(account_id,workspace_id,ownership_version,state)
    VALUES(${accountId},${workspaceId},${ownerId},'active')`;
  await client`INSERT INTO billing_catalog_versions
    (version,snapshot,source_hash,approved_by,approved_at,enabled_at)
    VALUES(${catalogVersion},${JSON.stringify(snapshot)}::jsonb,${"a".repeat(64)},${ownerId},now(),now())`;
  await client`INSERT INTO billing_subscriptions
    (account_id,provider,status,catalog_version,paid_period_start,paid_period_end)
    VALUES(${accountId},'controlled-test','active',${catalogVersion},
      clock_timestamp()-interval '1 day',clock_timestamp()+interval '30 days')`;
  await client`INSERT INTO billing_credit_lots
    (account_id,origin_kind,origin_key,grant_period,units,available)
    VALUES(${accountId},'test_grant',${requestId},'workflow',100,100)`;

  await client`INSERT INTO planning_threads(id,workspace_id,title,created_by)
    VALUES(${threadId},${workspaceId},${`Thread ${label}`},${memberId})`;
  await client`INSERT INTO planning_requests
    (id,workspace_id,actor_id,created_by,kind,thread_id,state,input,input_hash)
    VALUES(${requestId},${workspaceId},${memberId},${memberId},'angle_suggestion',${threadId},'pending',
      ${JSON.stringify(input)}::jsonb,${hashPlanningBillingRecord(input)})`;
  return { workspaceId, ownerId, memberId, accountId, requestId };
}

function controlledGateway(
  state: "completed" | "unknown",
  options: {
    billableUnits?: number;
    reconcileState?: () => "completed" | "unknown";
    trace?: { postOperationIds: string[]; getOperationIds: string[] };
  } = {},
): RelayGateway {
  const known = new Map<string, Record<string, unknown>>();
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    let observation: Record<string, unknown> | undefined;
    if (init?.method === "POST") {
      const dispatch = JSON.parse(String(init.body)) as {
        requestId: string;
        attemptId: string;
      };
      const headers = new Headers(init.headers);
      observation = {
        requestId: dispatch.requestId,
        attemptId: dispatch.attemptId,
        clientOperationId: headers.get("idempotency-key"),
        operationId: randomUUID(),
        providerId: GATEWAY_CONFIG.expectedProviderId,
        providerVersion: GATEWAY_CONFIG.expectedProviderVersion,
        modelId: GATEWAY_CONFIG.expectedModelId,
        modelVersion: GATEWAY_CONFIG.expectedModelVersion,
        state,
        ...(state === "completed"
          ? {
              output: { suggestions },
              billableDelivery: {
                reference: `delivery-${randomUUID()}`,
                units: options.billableUnits ?? 0.5,
              },
            }
          : {}),
      };
      known.set(String(observation.operationId), observation);
      options.trace?.postOperationIds.push(String(observation.operationId));
    } else {
      const operationId = decodeURIComponent(
        url.pathname.split("/").at(-1) ?? "",
      );
      options.trace?.getOperationIds.push(operationId);
      const original = known.get(operationId);
      const reconcileState = options.reconcileState?.();
      observation = original
        ? {
            ...original,
            ...(reconcileState
              ? {
                  state: reconcileState,
                  ...(reconcileState === "completed"
                    ? {
                        output: { suggestions },
                        billableDelivery: {
                          reference: `delivery-${operationId}`,
                          units: options.billableUnits ?? 0.5,
                        },
                      }
                    : {}),
                }
              : {}),
          }
        : undefined;
    }
    return new Response(JSON.stringify(observation ?? {}), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  const gateway = createRelayGateway(GATEWAY_CONFIG, fetcher);
  if (!gateway)
    throw new Error("Controlled gateway configuration was rejected");
  return gateway;
}

async function runControlledBatch(gateway: RelayGateway, maxJobs = 1) {
  const runtime = createPlanningRelayRuntime(capability, { gateway });
  const store = new PostgresRelayJobStore(runtime.database, runtime.authorize);
  const result = await runRelayBatch({
    store,
    billing: runtime.billing,
    gateway: runtime.gateway,
    maxJobs,
  });
  return { runtime, store, result };
}

async function markSettlementDue(requestId: string) {
  if (!client) throw new Error("Native workflow database is unavailable");
  await client`UPDATE planning_billing_settlement_outbox
    SET updated_at=clock_timestamp()-interval '10 seconds'
    WHERE request_id=${requestId} AND state='pending'`;
}

async function waitForBlockedBillingLotLock(
  blockerPid: number,
  timeoutMs = 10_000,
) {
  if (!client) throw new Error("Native workflow database is unavailable");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [blocked] = await client<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity
       WHERE datname=current_database()
         AND pid<>pg_backend_pid()
         AND ${blockerPid}=ANY(pg_blocking_pids(pid))
         AND query ILIKE '%billing_credit_lots%'
       LIMIT 1`;
    if (blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    "Billing settlement did not wait on the controlled credit lot lock",
  );
}

async function waitForOutboxLeaseExpiry(requestId: string, timeoutMs = 75_000) {
  if (!client) throw new Error("Native workflow database is unavailable");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [expired] = await client<{ expired: boolean }[]>`
      SELECT EXISTS(
        SELECT 1 FROM planning_billing_settlement_outbox
         WHERE request_id=${requestId} AND state='running'
           AND lease_expires_at<=clock_timestamp()
      ) AS expired`;
    if (expired?.expired) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(
    "The active outbox lease did not expire before the bounded deadline",
  );
}

describe.skipIf(!testUrl)(
  "Planning + Billing public consumer workflow on isolated native PostgreSQL",
  () => {
    beforeAll(async () => {
      ensurePlanningAuditActionsRegistered();
      process.env.INTERNAL_JOB_TOKEN =
        "planning-billing-native-test-token-0001";
      process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
      capability = serviceCapabilityForCli("planning.jobs.run");
      client = postgres(testUrl as string, {
        max: 4,
        idle_timeout: 1,
        connect_timeout: 5,
        prepare: false,
      });
      const applicationDb = drizzle(client, { schema }) as unknown as AppDb;
      dbHarness.database = applicationDb;
      await migrate(applicationDb as never, { migrationsFolder });

      // Test-only fallback while the canonical Planning consumer migration is
      // awaiting root journal allocation. Once journal migrations create these
      // tables, the noncanonical staging SQL is not executed again.
      const [receiptTable] = await client<{ present: string | null }[]>`
        SELECT to_regclass('public.planning_relay_receipts')::text AS present`;
      if (!receiptTable?.present) {
        if (!APPROVED_STAGING_DRAFT_SHA256)
          throw new Error(
            "Planning staging migration draft has not passed independent review",
          );
        const stagingDraft = await readFile(stagingDraftPath, "utf8");
        const stagingHash = createHash("sha256")
          .update(stagingDraft)
          .digest("hex");
        if (stagingHash !== APPROVED_STAGING_DRAFT_SHA256)
          throw new Error(
            "Planning staging migration draft changed after review",
          );
        await client.unsafe(stagingDraft);
      }
      const [consumerSchema] = await client<{ column_count: number }[]>`
        SELECT count(*)::integer AS column_count
          FROM information_schema.columns
         WHERE table_schema='public' AND table_name='planning_request_attempts'
           AND column_name='protocol_version'`;
      if (consumerSchema?.column_count !== 1)
        throw new Error(
          "Planning consumer journal or test staging schema is unavailable",
        );
    }, 120_000);

    afterAll(async () => {
      await client?.end({ timeout: 5 });
      client = undefined;
      dbHarness.database = null;
      if (originalJobToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = originalJobToken;
      if (originalJobScopes === undefined)
        delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = originalJobScopes;
    });

    it("rolls back a hold when same-AppTx attempt binding fails and replays the exact committed binding", async () => {
      if (!client) throw new Error("Native workflow database is unavailable");
      const fixture = await seedFixture("reserve-replay");
      const runtime = createPlanningRelayRuntime(capability);
      const store = new PostgresRelayJobStore(
        runtime.database,
        runtime.authorize,
      );
      const [job] = await store.claim(1, 30_000);
      expect(job?.requestId).toBe(fixture.requestId);
      if (!job) throw new Error("Planning request was not claimed");
      expect(await store.authorize(job)).toBe("allowed");

      const triggerName = `test_fail_billing_bind_${randomUUID().replaceAll("-", "")}`;
      const functionName = `${triggerName}_fn`;
      await client?.unsafe(`CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF OLD.billing_reservation_id IS NULL AND NEW.billing_reservation_id IS NOT NULL THEN
            RAISE EXCEPTION 'test attempt binding failure' USING ERRCODE='23514';
          END IF;
          RETURN NEW;
        END $$`);
      await client?.unsafe(`CREATE TRIGGER ${triggerName} BEFORE UPDATE ON planning_request_attempts
        FOR EACH ROW EXECUTE FUNCTION ${functionName}()`);
      await expect(store.reserveAndBind(job, runtime.billing)).rejects.toThrow(
        "test attempt binding failure",
      );
      const [rolledBack] = await client<
        { operations: number; reserved: string; binding: string | null }[]
      >`
        SELECT
          (SELECT count(*)::integer FROM billing_operations WHERE workspace_id=${fixture.workspaceId}) AS operations,
          (SELECT reserved::text FROM billing_credit_lots WHERE account_id=${fixture.accountId}) AS reserved,
          (SELECT billing_reservation_id FROM planning_request_attempts WHERE id=${job.attemptId}) AS binding`;
      expect(rolledBack).toEqual({
        operations: 0,
        reserved: "0",
        binding: null,
      });

      await client?.unsafe(
        `DROP TRIGGER ${triggerName} ON planning_request_attempts`,
      );
      await client?.unsafe(`DROP FUNCTION ${functionName}()`);
      let committedOperationId: string | undefined;
      await expect(
        (async () => {
          const committed = await store.reserveAndBind(job, runtime.billing);
          if (!committed || "unavailable" in committed)
            throw new Error("Billing reservation did not commit");
          committedOperationId = committed?.operationId;
          throw new Error("simulated lost worker response after commit");
        })(),
      ).rejects.toThrow("simulated lost worker response after commit");
      const replay = await store.reserveAndBind(job, runtime.billing);
      if (!replay || "unavailable" in replay)
        throw new Error("Billing reservation replay was unavailable");
      expect(replay?.operationId).toBe(committedOperationId);
      const [committed] = await client<
        { operations: number; reserved: string }[]
      >`
        SELECT
          (SELECT count(*)::integer FROM billing_operations WHERE workspace_id=${fixture.workspaceId}) AS operations,
          (SELECT reserved::text FROM billing_credit_lots WHERE account_id=${fixture.accountId}) AS reserved`;
      expect(committed).toEqual({ operations: 1, reserved: OWNER_UNITS });
    }, 60_000);

    it("captures the original fixed credit quote after member revocation using the issued settlement context", async () => {
      if (!client) throw new Error("Native workflow database is unavailable");
      const fixture = await seedFixture("revoked-capture");
      const { runtime, store, result } = await runControlledBatch(
        controlledGateway("completed", { billableUnits: 0.5 }),
      );
      expect(result.completed).toBe(1);
      await markSettlementDue(fixture.requestId);
      await client`DELETE FROM identity_memberships
        WHERE workspace_id=${fixture.workspaceId} AND user_id=${fixture.memberId}`;

      const settlement = await store.settlePending(2, runtime.billing);
      expect(settlement).toEqual({ settled: 1, retained: 0 });
      const [operation] = await client<
        { state: string; action: string; units: string }[]
      >`
        SELECT state,action,units::text AS units FROM billing_operations
         WHERE workspace_id=${fixture.workspaceId}`;
      const [credits] = await client<
        { available: string; reserved: string; captured: string }[]
      >`
        SELECT available::text AS available,reserved::text AS reserved,captured::text AS captured
          FROM billing_credit_lots WHERE account_id=${fixture.accountId}`;
      const [outbox] = await client<
        { state: string; action: string; units: string }[]
      >`
        SELECT state,action,units::text AS units FROM planning_billing_settlement_outbox
         WHERE request_id=${fixture.requestId}`;
      expect(operation).toEqual({
        state: "captured",
        action: "planning.relay",
        units: OWNER_UNITS,
      });
      expect(credits).toEqual({
        available: "87",
        reserved: "0",
        captured: OWNER_UNITS,
      });
      expect(outbox).toEqual({
        state: "succeeded",
        action: "capture",
        units: "0.5",
      });
      const [membership] = await client<{ present: boolean }[]>`
        SELECT EXISTS(SELECT 1 FROM identity_memberships
          WHERE workspace_id=${fixture.workspaceId} AND user_id=${fixture.memberId}) AS present`;
      expect(membership?.present).toBe(false);
    }, 60_000);

    it("rolls back Billing capture when the real outbox lease expires while the credit lot is locked", async () => {
      if (!client) throw new Error("Native workflow database is unavailable");
      const fixture = await seedFixture("stale-outbox");
      const { runtime, store, result } = await runControlledBatch(
        controlledGateway("completed"),
      );
      expect(result.completed).toBe(1);
      await markSettlementDue(fixture.requestId);
      const blocker = postgres(testUrl as string, {
        max: 1,
        prepare: false,
        connection: { application_name: "planning-billing-credit-lot-blocker" },
      });
      let releaseBlocker: (() => void) | undefined;
      let signalBlockerReady: (() => void) | undefined;
      const blockerReady = new Promise<void>((resolve) => {
        signalBlockerReady = resolve;
      });
      const blockerGate = new Promise<void>((resolve) => {
        releaseBlocker = resolve;
      });
      let blockerPid = 0;
      const blockerTx = blocker.begin(async (tx) => {
        const [backend] = await tx<
          { pid: number }[]
        >`SELECT pg_backend_pid() AS pid`;
        await tx`SELECT id FROM billing_credit_lots
          WHERE account_id=${fixture.accountId} FOR UPDATE`;
        blockerPid = backend.pid;
        signalBlockerReady?.();
        await blockerGate;
      });
      await blockerReady;
      const settling = store.settlePending(2, runtime.billing);
      try {
        await waitForBlockedBillingLotLock(blockerPid);
        await waitForOutboxLeaseExpiry(fixture.requestId);
      } finally {
        releaseBlocker?.();
        await blockerTx;
        await blocker.end({ timeout: 5 });
      }
      await settling;
      const [operation] = await client<{ state: string }[]>`
        SELECT state FROM billing_operations WHERE workspace_id=${fixture.workspaceId}`;
      const [credits] = await client<{ reserved: string; captured: string }[]>`
        SELECT reserved::text AS reserved,captured::text AS captured
          FROM billing_credit_lots WHERE account_id=${fixture.accountId}`;
      const [outbox] = await client<{ state: string; expired: boolean }[]>`
        SELECT state,lease_expires_at<=clock_timestamp() AS expired
          FROM planning_billing_settlement_outbox WHERE request_id=${fixture.requestId}`;
      expect(operation?.state).toBe("reserved");
      expect(credits).toEqual({ reserved: OWNER_UNITS, captured: "0" });
      expect(outbox).toEqual({ state: "running", expired: true });

      const reclaimed = await store.settlePending(2, runtime.billing);
      expect(reclaimed.settled).toBe(1);
      const [recoveredOperation] = await client<{ state: string }[]>`
        SELECT state FROM billing_operations WHERE workspace_id=${fixture.workspaceId}`;
      const [recoveredOutbox] = await client<{ state: string }[]>`
        SELECT state FROM planning_billing_settlement_outbox WHERE request_id=${fixture.requestId}`;
      expect(recoveredOperation?.state).toBe("captured");
      expect(recoveredOutbox?.state).toBe("succeeded");
    }, 110_000);

    it("keeps the original credits reserved when the controlled provider outcome is unknown", async () => {
      if (!client) throw new Error("Native workflow database is unavailable");
      const fixture = await seedFixture("unknown-hold");
      await runControlledBatch(controlledGateway("unknown"));
      const [operation] = await client<{ state: string }[]>`
        SELECT state FROM billing_operations WHERE workspace_id=${fixture.workspaceId}`;
      const [credits] = await client<{ reserved: string; captured: string }[]>`
        SELECT reserved::text AS reserved,captured::text AS captured
          FROM billing_credit_lots WHERE account_id=${fixture.accountId}`;
      const [outbox] = await client<
        { state: string; action: string; proof_receipt_id: string | null }[]
      >`
        SELECT state,action,proof_receipt_id FROM planning_billing_settlement_outbox
         WHERE request_id=${fixture.requestId}`;
      expect(operation?.state).toBe("reserved");
      expect(credits).toEqual({ reserved: OWNER_UNITS, captured: "0" });
      expect(outbox).toEqual({
        state: "unknown",
        action: "retain",
        proof_receipt_id: null,
      });
    }, 60_000);

    it("uses only the exact authenticated GET to complete an existing hold after member revocation", async () => {
      if (!client) throw new Error("Native workflow database is unavailable");
      const fixture = await seedFixture("revoked-known-get");
      let reconciliationState: "completed" | "unknown" = "unknown";
      const gatewayTrace = { postOperationIds: [], getOperationIds: [] };
      const gateway = controlledGateway("unknown", {
        reconcileState: () => reconciliationState,
        billableUnits: 0.25,
        trace: gatewayTrace,
      });
      const first = await runControlledBatch(gateway);
      expect(first.result.failed).toBeGreaterThanOrEqual(1);
      const [before] = await client<
        {
          state: string;
          error_code: string;
          provider_operation_id: string;
        }[]
      >`
        SELECT state,error_code,provider_operation_id FROM planning_requests
         WHERE id=${fixture.requestId}`;
      expect(before?.state).toBe("failed");
      expect(before?.error_code).toBe("OUTCOME_UNKNOWN");
      expect(before?.provider_operation_id).toBeTruthy();
      const [pendingObservation] = await client<{ count: number }[]>`
        SELECT count(*)::integer AS count FROM planning_relay_receipts
         WHERE request_id=${fixture.requestId} AND kind='provider_observation'
           AND provider_operation_id=${before?.provider_operation_id}
           AND provider_status IN ('pending','unknown')`;
      expect(pendingObservation?.count).toBeGreaterThan(0);
      expect(gatewayTrace.postOperationIds).toHaveLength(1);
      expect(gatewayTrace.getOperationIds).toEqual([
        before?.provider_operation_id,
      ]);
      expect(first.result.completed).toBe(0);

      await client`DELETE FROM identity_memberships
        WHERE workspace_id=${fixture.workspaceId} AND user_id=${fixture.memberId}`;
      reconciliationState = "completed";
      await client`UPDATE planning_requests
        SET next_attempt_at=clock_timestamp()
        WHERE id=${fixture.requestId} AND state='failed'
          AND error_code='OUTCOME_UNKNOWN'`;
      const second = await runControlledBatch(gateway);
      expect(second.result.reconciled).toBe(1);
      expect(second.result.completed).toBe(1);
      await markSettlementDue(fixture.requestId);
      const settlement = await second.store.settlePending(
        2,
        second.runtime.billing,
      );
      expect(settlement.settled).toBe(1);
      const [request] = await client<
        { state: string; provider_operation_id: string }[]
      >`
        SELECT state,provider_operation_id FROM planning_requests WHERE id=${fixture.requestId}`;
      expect(request?.state).toBe("completed");
      expect(request?.provider_operation_id).toBe(
        before?.provider_operation_id,
      );
      expect(gatewayTrace.postOperationIds).toHaveLength(1);
      expect(gatewayTrace.getOperationIds).toEqual([
        before?.provider_operation_id,
        before?.provider_operation_id,
      ]);
      const [operation] = await client<{ state: string; units: string }[]>`
        SELECT state,units::text AS units FROM billing_operations
         WHERE workspace_id=${fixture.workspaceId}`;
      expect(operation).toEqual({ state: "captured", units: OWNER_UNITS });
      const [credits] = await client<{ reserved: string; captured: string }[]>`
        SELECT reserved::text AS reserved,captured::text AS captured
          FROM billing_credit_lots WHERE account_id=${fixture.accountId}`;
      expect(credits).toEqual({ reserved: "0", captured: OWNER_UNITS });
      const [membership] = await client<{ present: boolean }[]>`
        SELECT EXISTS(SELECT 1 FROM identity_memberships
          WHERE workspace_id=${fixture.workspaceId} AND user_id=${fixture.memberId}) AS present`;
      expect(membership?.present).toBe(false);
    }, 120_000);
  },
);
