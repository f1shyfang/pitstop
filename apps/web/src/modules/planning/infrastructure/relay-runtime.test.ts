import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import type { ServiceCapability } from "@/lib/jobs/service";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { ensurePlanningAuditActionsRegistered } from "./audit-actions";
import {
  auditWithTransaction,
  createPlanningRelayRuntime,
  normalizeRelayDriverRows,
} from "./relay-runtime";

describe("Planning Guido driver result normalization", () => {
  it.each([
    ["postgres-js RowList arrays", [{ id: "row-1" }]],
    ["PGlite rows objects", { rows: [{ id: "row-1" }] }],
  ])("accepts %s", (_driver, result) => {
    expect(normalizeRelayDriverRows<{ id: string }>(result)).toEqual([
      { id: "row-1" },
    ]);
  });

  it.each([null, undefined, {}, { rows: null }, { rows: {} }, "rows"])(
    "rejects unsupported driver result %j",
    (result) => {
      expect(() => normalizeRelayDriverRows(result)).toThrow(
        "Planning Guido database driver returned an unsupported result shape.",
      );
    },
  );
});

const dbHarness = vi.hoisted(() => ({ database: null as unknown }));
vi.mock("@/lib/db", () => ({ getDb: () => dbHarness.database }));

const envKeys = [
  "PLANNING_RELAY_GATEWAY_URL",
  "PLANNING_RELAY_GATEWAY_TOKEN",
  "PLANNING_RELAY_GATEWAY_MODEL",
  "PLANNING_RELAY_MODEL",
  "INTERNAL_JOB_TOKEN",
  "INTERNAL_JOB_SCOPES",
] as const;
const savedEnv = Object.fromEntries(
  envKeys.map((key) => [key, process.env[key]]),
);

afterEach(() => {
  for (const key of envKeys) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  vi.unstubAllGlobals();
});

function configure(model: { gateway?: string; legacy?: string }) {
  process.env.PLANNING_RELAY_GATEWAY_URL = "https://relay.example.test";
  process.env.PLANNING_RELAY_GATEWAY_TOKEN = "synthetic-test-credential";
  if (model.gateway === undefined)
    delete process.env.PLANNING_RELAY_GATEWAY_MODEL;
  else process.env.PLANNING_RELAY_GATEWAY_MODEL = model.gateway;
  if (model.legacy === undefined) delete process.env.PLANNING_RELAY_MODEL;
  else process.env.PLANNING_RELAY_MODEL = model.legacy;
}

async function selectedModel() {
  let body: unknown;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      body = JSON.parse(String(init?.body));
      return new Response(
        JSON.stringify({
          operationId: "synthetic-operation",
          state: "pending",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }),
  );
  const runtime = createPlanningRelayRuntime({
    purpose: "planning.jobs.run",
  } as ServiceCapability);
  if (!runtime.gateway) return null;
  await runtime.gateway.dispatch({
    requestId: "synthetic-request",
    attemptId: "synthetic-attempt",
    kind: "chat",
    input: {},
    idempotencyKey: "synthetic-idempotency-key",
  });
  return (body as { model?: string }).model ?? null;
}

describe("Planning Guido runtime gateway configuration", () => {
  it("prefers the declared gateway model and retains legacy compatibility", async () => {
    configure({ gateway: "declared-model", legacy: "legacy-model" });
    await expect(selectedModel()).resolves.toBe("declared-model");
  });

  it("falls back to the legacy model when the declared setting is absent", async () => {
    configure({ legacy: "legacy-model" });
    await expect(selectedModel()).resolves.toBe("legacy-model");
  });

  it("keeps an unconfigured model unavailable", async () => {
    configure({});
    await expect(selectedModel()).resolves.toBeNull();
  });

  it("keeps a blank declared model unavailable even when the legacy model is set", async () => {
    configure({ gateway: "", legacy: "legacy-model" });
    await expect(selectedModel()).resolves.toBeNull();
  });

  it("checks the live planning capability before opening the revoked-expiry transaction", async () => {
    configure({});
    process.env.INTERNAL_JOB_TOKEN =
      "r2-purpose-only-synthetic-test-token-value";
    process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
    const capability = serviceCapabilityForCli("planning.jobs.run");
    const transaction = vi.fn();
    dbHarness.database = { transaction };
    const runtime = createPlanningRelayRuntime(capability);
    process.env.INTERNAL_JOB_SCOPES = "";

    await expect(
      runtime.database.recoverRevokedExpiredExecution?.({
        candidateClass: "expired_execution",
        requestId: randomUUID(),
        workspaceId: randomUUID(),
        initiatorId: randomUUID(),
        state: "running",
        nextAttemptAt: new Date(),
        attempt: 1,
        leaseToken: randomUUID(),
        leaseExpiresAt: new Date(),
        cancelRequestedAt: null,
        providerOperationId: null,
        updatedAt: new Date(),
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("forwards a genuine user relay audit through the supplied embedded transaction", async () => {
    ensurePlanningAuditActionsRegistered();
    const database = new PGlite();
    try {
      for (const migration of [
        "0000_create_users.sql",
        "0001_sudden_salo.sql",
        "0002_identity_foundation.sql",
      ]) {
        const contents = await readFile(
          `${process.cwd()}/drizzle/${migration}`,
          "utf8",
        );
        await database.exec(contents);
      }

      const applicationDb = drizzle(database, { schema }) as unknown as AppDb;
      const workspaceId = "20000000-0000-4000-8000-000000000020";
      const actorUserId = "10000000-0000-4000-8000-000000000020";
      await database.transaction(async (tx) => {
        await tx.query(
          "INSERT INTO users (id,email) VALUES ($1,'relay-audit@example.test')",
          [actorUserId],
        );
        await tx.query(
          "INSERT INTO identity_workspaces (id,name,owner_user_id) VALUES ($1,'Guido audit',$2)",
          [workspaceId, actorUserId],
        );
        await tx.query(
          "INSERT INTO identity_memberships (workspace_id,user_id) VALUES ($1,$2)",
          [workspaceId, actorUserId],
        );
      });

      const event = {
        workspaceId,
        actorUserId,
        targetRequestId: "relay-request-opaque-1",
        state: "failed",
        phase: "unknown",
      } as const;
      await applicationDb.transaction((tx) =>
        auditWithTransaction(tx as unknown as AppTx, event),
      );

      const auditRows = await database.query<{
        actor_kind: string;
        actor_user_id: string;
        action: string;
        target_type: string;
        target_id: string;
        metadata: { state: string; phase: string };
      }>(
        `SELECT actor_kind,actor_user_id,action,target_type,target_id,metadata
           FROM identity_audit_events WHERE target_id=$1`,
        [event.targetRequestId],
      );
      expect(auditRows.rows).toEqual([
        {
          actor_kind: "user",
          actor_user_id: actorUserId,
          action: "planning.relay_job_changed",
          target_type: "request",
          target_id: event.targetRequestId,
          metadata: { state: "failed", phase: "unknown" },
        },
      ]);
    } finally {
      await database.close();
    }
  });

  it("filters orphan parents and Pilot work before each legacy class limit", async () => {
    const embedded = new PGlite();
    try {
      const migration = await readFile(
        `${process.cwd()}/drizzle/0005_planning.sql`,
        "utf8",
      );
      await embedded.exec(migration);
      await embedded.exec(
        "ALTER TABLE planning_requests ADD COLUMN pilot_protocol text",
      );
      await embedded.exec(
        "CREATE TABLE identity_workspaces (id uuid PRIMARY KEY)",
      );
      const database = drizzle(embedded, { schema }) as unknown as AppDb;
      dbHarness.database = database;

      const validWorkspaceId = "20000000-0000-4000-8000-000000000090";
      const actorId = "10000000-0000-4000-8000-000000000090";
      await embedded.query("INSERT INTO identity_workspaces (id) VALUES ($1)", [
        validWorkspaceId,
      ]);
      const insertRequest = async (input: {
        id: string;
        workspaceId: string;
        actorId: string;
        state: "pending" | "running" | "failed" | "succeeded";
        errorCode?: string;
        operationId?: string;
        leaseToken?: string;
      }) => {
        await embedded.query(
          `INSERT INTO planning_requests
             (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
              error_code,provider_operation_id,lease_token,lease_expires_at,
              next_attempt_at,created_at,updated_at)
           VALUES ($1,$2,$3,$3,'chat',$4,'{}'::jsonb,$5,$6,$7,$8,
                   CASE WHEN $9 THEN clock_timestamp()-interval '1 minute' ELSE NULL END,
                   clock_timestamp()-interval '1 minute',
                   clock_timestamp()-interval '1 day',clock_timestamp()-interval '1 day')`,
          [
            input.id,
            input.workspaceId,
            input.actorId,
            input.state,
            "a".repeat(64),
            input.errorCode ?? null,
            input.operationId ?? null,
            input.leaseToken ?? null,
            input.state === "running",
          ],
        );
      };

      const validIds = {
        pending: "30000000-0000-4000-8000-000000000091",
        expired: "30000000-0000-4000-8000-000000000092",
        reconciliation: "30000000-0000-4000-8000-000000000093",
        settlement: "30000000-0000-4000-8000-000000000094",
      };
      const orphanRequestIds: string[] = [];
      const orphanAttemptIds: string[] = [];
      for (const [candidateClass, validId] of Object.entries({
        pending_dispatch: validIds.pending,
        expired_execution: validIds.expired,
        provider_reconciliation: validIds.reconciliation,
      })) {
        const state =
          candidateClass === "pending_dispatch"
            ? "pending"
            : candidateClass === "expired_execution"
              ? "running"
              : "failed";
        for (let index = 0; index < 24; index++) {
          const orphanId = randomUUID();
          orphanRequestIds.push(orphanId);
          await insertRequest({
            id: orphanId,
            workspaceId: randomUUID(),
            actorId,
            state,
            ...(candidateClass === "expired_execution"
              ? { leaseToken: randomUUID() }
              : {}),
            ...(candidateClass === "provider_reconciliation"
              ? {
                  errorCode: "OUTCOME_UNKNOWN",
                  operationId: `orphan-operation-${index}`,
                }
              : {}),
          });
        }
        await insertRequest({
          id: validId,
          workspaceId: validWorkspaceId,
          actorId,
          state,
          ...(candidateClass === "expired_execution"
            ? { leaseToken: randomUUID() }
            : {}),
          ...(candidateClass === "provider_reconciliation"
            ? { errorCode: "OUTCOME_UNKNOWN", operationId: "valid-operation" }
            : {}),
        });
      }

      const pilotRequestId = randomUUID();
      await insertRequest({
        id: pilotRequestId,
        workspaceId: validWorkspaceId,
        actorId,
        state: "pending",
      });
      await embedded.query(
        `UPDATE planning_requests
            SET pilot_protocol='pilot_planning_relay_v1',
                next_attempt_at=clock_timestamp()-interval '2 minutes'
          WHERE id=$1`,
        [pilotRequestId],
      );

      const outboxRows: Array<{ id: string; workspaceId: string }> = [];
      for (let index = 0; index < 24; index++) {
        const workspaceId = randomUUID();
        const orphanRequestId = randomUUID();
        const attemptId = randomUUID();
        orphanRequestIds.push(orphanRequestId);
        orphanAttemptIds.push(attemptId);
        const token = randomUUID();
        await insertRequest({
          id: orphanRequestId,
          workspaceId,
          actorId,
          state: "succeeded",
        });
        await embedded.query(
          `INSERT INTO planning_request_attempts
             (id,workspace_id,request_id,ordinal,lease_token,phase)
           VALUES ($1,$2,$3,1,$4,'completed')`,
          [attemptId, workspaceId, orphanRequestId, token],
        );
        const outboxId = randomUUID();
        await embedded.query(
          `INSERT INTO planning_billing_settlement_outbox
             (id,workspace_id,request_id,attempt_id,reservation_id,action,idempotency_key,
              updated_at,created_at)
           VALUES ($1,$2,$3,$4,$5,'retain',$6,
                   clock_timestamp()-interval '1 day',clock_timestamp()-interval '1 day')`,
          [
            outboxId,
            workspaceId,
            orphanRequestId,
            attemptId,
            `orphan-${index}`,
            `orphan-${index}`,
          ],
        );
        outboxRows.push({ id: outboxId, workspaceId });
      }

      const validAttemptId = randomUUID();
      await insertRequest({
        id: validIds.settlement,
        workspaceId: validWorkspaceId,
        actorId,
        state: "succeeded",
      });
      await embedded.query(
        `INSERT INTO planning_request_attempts
           (id,workspace_id,request_id,ordinal,lease_token,phase)
         VALUES ($1,$2,$3,1,$4,'completed')`,
        [validAttemptId, validWorkspaceId, validIds.settlement, randomUUID()],
      );
      await embedded.query(
        `INSERT INTO planning_billing_settlement_outbox
           (id,workspace_id,request_id,attempt_id,reservation_id,action,idempotency_key,
            updated_at,created_at)
         VALUES ($1,$2,$3,$4,'valid-reservation','retain','valid-settlement',
                 clock_timestamp()-interval '1 day',clock_timestamp()-interval '1 day')`,
        [randomUUID(), validWorkspaceId, validIds.settlement, validAttemptId],
      );

      const orphanRequestRowsBefore = await embedded.query<{
        id: string;
        row_data: unknown;
      }>(
        `SELECT id,to_jsonb(r) AS row_data FROM planning_requests r
          WHERE id=ANY($1::uuid[]) ORDER BY id`,
        [orphanRequestIds],
      );
      const orphanOutboxRowsBefore = await embedded.query<{
        id: string;
        row_data: unknown;
      }>(
        `SELECT id,to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
          WHERE id=ANY($1::uuid[]) ORDER BY id`,
        [outboxRows.map((row) => row.id)],
      );
      const orphanAttemptRowsBefore = await embedded.query<{
        id: string;
        row_data: unknown;
      }>(
        `SELECT id,to_jsonb(a) AS row_data FROM planning_request_attempts a
          WHERE id=ANY($1::uuid[]) ORDER BY id`,
        [orphanAttemptIds],
      );

      process.env.INTERNAL_JOB_TOKEN =
        "r2-purpose-only-synthetic-test-token-value";
      process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
      const capability = serviceCapabilityForCli("planning.jobs.run");
      const runtime = createPlanningRelayRuntime(capability);
      const discover = runtime.database.listCandidatesByClass;
      if (!discover)
        throw new Error("Class-specific discovery is unavailable.");
      for (const [candidateClass, validId] of Object.entries({
        pending_dispatch: validIds.pending,
        expired_execution: validIds.expired,
        provider_reconciliation: validIds.reconciliation,
      }) as Array<
        [
          "pending_dispatch" | "expired_execution" | "provider_reconciliation",
          string,
        ]
      >) {
        const candidates = await discover.call(
          runtime.database,
          candidateClass,
          1,
        );
        expect(candidates.map((candidate) => candidate.requestId)).toEqual([
          validId,
        ]);
      }
      const settlementDiscovery =
        runtime.database.listSettlementCandidatesDetailed;
      if (!settlementDiscovery)
        throw new Error("Settlement class discovery is unavailable.");
      const settlements = await settlementDiscovery.call(runtime.database, 1);
      expect(settlements.map((candidate) => candidate.requestId)).toEqual([
        validIds.settlement,
      ]);
      const restartedRuntime = createPlanningRelayRuntime(capability);
      const restartedDiscovery =
        restartedRuntime.database.listCandidatesByClass;
      if (!restartedDiscovery)
        throw new Error("Restarted class discovery is unavailable.");
      expect(
        (
          await restartedDiscovery.call(
            restartedRuntime.database,
            "pending_dispatch",
            1,
          )
        ).map((candidate) => candidate.requestId),
      ).toEqual([validIds.pending]);
      expect(
        (
          await restartedRuntime.database.listSettlementCandidatesDetailed?.(1)
        )?.map((candidate) => candidate.requestId),
      ).toEqual([validIds.settlement]);
      const orphanState = await embedded.query<{
        count: number;
      }>(
        `SELECT count(*)::integer AS count FROM planning_billing_settlement_outbox
          WHERE id=ANY($1::uuid[]) AND updated_at<=clock_timestamp()-interval '1 day'`,
        [outboxRows.map((row) => row.id)],
      );
      expect(orphanState.rows[0]?.count).toBe(24);
      const orphanRequestsAfter = await embedded.query<{
        id: string;
        row_data: unknown;
      }>(
        `SELECT id,to_jsonb(r) AS row_data FROM planning_requests r
          WHERE id=ANY($1::uuid[]) ORDER BY id`,
        [orphanRequestIds],
      );
      expect(orphanRequestsAfter.rows).toEqual(orphanRequestRowsBefore.rows);
      const orphanOutboxRowsAfter = await embedded.query<{
        id: string;
        row_data: unknown;
      }>(
        `SELECT id,to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
          WHERE id=ANY($1::uuid[]) ORDER BY id`,
        [outboxRows.map((row) => row.id)],
      );
      expect(orphanOutboxRowsAfter.rows).toEqual(orphanOutboxRowsBefore.rows);
      const orphanAttemptRowsAfter = await embedded.query<{
        id: string;
        row_data: unknown;
      }>(
        `SELECT id,to_jsonb(a) AS row_data FROM planning_request_attempts a
          WHERE id=ANY($1::uuid[]) ORDER BY id`,
        [orphanAttemptIds],
      );
      expect(orphanAttemptRowsAfter.rows).toEqual(orphanAttemptRowsBefore.rows);

      const before = await embedded.query<{
        state: string;
        attempt: number;
        lease_token: string | null;
        next_attempt_at: Date;
        updated_at: Date;
      }>(
        `SELECT state,attempt,lease_token,next_attempt_at,updated_at
           FROM planning_requests WHERE id=$1 AND workspace_id=$2`,
        [validIds.pending, validWorkspaceId],
      );
      const beforeFullRow = await embedded.query<{
        row_data: Record<string, unknown>;
      }>(
        `SELECT to_jsonb(r) AS row_data FROM planning_requests r
          WHERE id=$1 AND workspace_id=$2`,
        [validIds.pending, validWorkspaceId],
      );
      const candidate = (
        await discover.call(runtime.database, "pending_dispatch", 1)
      )[0];
      if (!candidate)
        throw new Error("Seeded pending candidate was not found.");
      const deferCandidate = runtime.database.deferCandidateObservation;
      if (!deferCandidate)
        throw new Error("Purpose-only request deferral is unavailable.");
      await expect(
        deferCandidate.call(runtime.database, candidate),
      ).resolves.toBe(true);
      const after = await embedded.query<{
        state: string;
        attempt: number;
        lease_token: string | null;
        next_attempt_at: Date;
        updated_at: Date;
      }>(
        `SELECT state,attempt,lease_token,next_attempt_at,updated_at
           FROM planning_requests WHERE id=$1 AND workspace_id=$2`,
        [validIds.pending, validWorkspaceId],
      );
      expect(after.rows[0]).toMatchObject({
        state: before.rows[0]?.state,
        attempt: before.rows[0]?.attempt,
        lease_token: before.rows[0]?.lease_token,
      });
      expect(after.rows[0]?.next_attempt_at.getTime()).toBeGreaterThan(
        before.rows[0]?.next_attempt_at.getTime() ?? 0,
      );
      expect(after.rows[0]?.updated_at.getTime()).toBeGreaterThan(
        before.rows[0]?.updated_at.getTime() ?? 0,
      );
      const afterFullRow = await embedded.query<{
        row_data: Record<string, unknown>;
      }>(
        `SELECT to_jsonb(r) AS row_data FROM planning_requests r
          WHERE id=$1 AND workspace_id=$2`,
        [validIds.pending, validWorkspaceId],
      );
      const withoutSchedulingFields = (row: Record<string, unknown>) => {
        const {
          next_attempt_at: _next,
          updated_at: _updated,
          ...preserved
        } = row;
        return preserved;
      };
      expect(
        withoutSchedulingFields(afterFullRow.rows[0]?.row_data ?? {}),
      ).toEqual(withoutSchedulingFields(beforeFullRow.rows[0]?.row_data ?? {}));
      expect(
        await discover.call(runtime.database, "pending_dispatch", 1),
      ).toEqual([]);
      expect(capability.purpose).toBe("planning.jobs.run");
      process.env.INTERNAL_JOB_SCOPES = "billing.jobs.run";
      await expect(
        deferCandidate.call(runtime.database, candidate),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
      process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";

      const staleMutations: Array<{
        id: string;
        sql: string;
        parameters?: unknown[];
      }> = [];
      for (const mutation of [
        { sql: "attempt=2" },
        { sql: "actor_id=$3", parameters: [randomUUID()] },
        { sql: "state='cancelled'" },
        { sql: "cancel_requested_at=clock_timestamp()" },
        { sql: "lease_token=$3", parameters: [randomUUID()] },
        { sql: "lease_expires_at=clock_timestamp()+interval '1 minute'" },
        { sql: "updated_at=clock_timestamp()" },
        { sql: "next_attempt_at=clock_timestamp()+interval '1 minute'" },
      ]) {
        const workspaceId = randomUUID();
        const requestId = randomUUID();
        await embedded.query(
          "INSERT INTO identity_workspaces (id) VALUES ($1)",
          [workspaceId],
        );
        await insertRequest({
          id: requestId,
          workspaceId,
          actorId,
          state: "pending",
        });
        const [candidate] = await discover.call(
          runtime.database,
          "pending_dispatch",
          20,
        );
        const observed =
          candidate?.requestId === requestId
            ? candidate
            : (
                await discover.call(runtime.database, "pending_dispatch", 20)
              ).find((item) => item.requestId === requestId);
        if (!observed)
          throw new Error("A stale-candidate matrix row was not discovered.");
        const params = [requestId, workspaceId, ...(mutation.parameters ?? [])];
        await embedded.query(
          `UPDATE planning_requests SET ${mutation.sql} WHERE id=$1 AND workspace_id=$2`,
          params,
        );
        const beforeNoop = await embedded.query<{ row_data: unknown }>(
          `SELECT to_jsonb(r) AS row_data FROM planning_requests r
            WHERE id=$1 AND workspace_id=$2`,
          [requestId, workspaceId],
        );
        await expect(
          deferCandidate.call(runtime.database, observed),
        ).resolves.toBe(false);
        const afterNoop = await embedded.query<{ row_data: unknown }>(
          `SELECT to_jsonb(r) AS row_data FROM planning_requests r
            WHERE id=$1 AND workspace_id=$2`,
          [requestId, workspaceId],
        );
        expect(afterNoop.rows).toEqual(beforeNoop.rows);
        staleMutations.push({ id: requestId, sql: mutation.sql });
      }
      expect(staleMutations).toHaveLength(8);

      const removedWorkspaceId = randomUUID();
      const removedRequestId = randomUUID();
      await embedded.query("INSERT INTO identity_workspaces (id) VALUES ($1)", [
        removedWorkspaceId,
      ]);
      await insertRequest({
        id: removedRequestId,
        workspaceId: removedWorkspaceId,
        actorId,
        state: "pending",
      });
      const removedCandidate = (
        await discover.call(runtime.database, "pending_dispatch", 20)
      ).find((item) => item.requestId === removedRequestId);
      if (!removedCandidate)
        throw new Error("The parent-removal candidate was not discovered.");
      const orphanBefore = await embedded.query<{ row_data: unknown }>(
        `SELECT to_jsonb(r) AS row_data FROM planning_requests r
          WHERE id=$1 AND workspace_id=$2`,
        [removedRequestId, removedWorkspaceId],
      );
      await embedded.query("DELETE FROM identity_workspaces WHERE id=$1", [
        removedWorkspaceId,
      ]);
      await expect(
        deferCandidate.call(runtime.database, removedCandidate),
      ).resolves.toBe(false);
      const orphanAfter = await embedded.query<{ row_data: unknown }>(
        `SELECT to_jsonb(r) AS row_data FROM planning_requests r
          WHERE id=$1 AND workspace_id=$2`,
        [removedRequestId, removedWorkspaceId],
      );
      expect(orphanAfter.rows).toEqual(orphanBefore.rows);
      expect(
        (await discover.call(runtime.database, "pending_dispatch", 20)).some(
          (item) => item.requestId === removedRequestId,
        ),
      ).toBe(false);
    } finally {
      dbHarness.database = null;
      await embedded.close();
    }
  });
});
