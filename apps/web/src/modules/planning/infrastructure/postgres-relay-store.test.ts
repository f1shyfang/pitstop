import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import type { RelaySettlement } from "../application/relay-worker";
import { createPlanningSqlConnection } from "./planning-sql-connection";
import {
  type PlanningRelayDatabase,
  PostgresRelayJobStore,
  type RelayAuditAppender,
  type RelayAuditEvent,
  type RelayJobCandidate,
} from "./postgres-relay-store";
import type { PlanningSqlConnection } from "./postgres-repository";

const testUrl = process.env.TEST_DATABASE_URL;
if (testUrl && testUrl === process.env.DATABASE_URL) {
  throw new Error(
    "TEST_DATABASE_URL must be isolated and cannot equal DATABASE_URL.",
  );
}
if (testUrl) {
  const databaseName = decodeURIComponent(new URL(testUrl).pathname.slice(1));
  if (!/(test|planning|slowlane)/iu.test(databaseName))
    throw new Error("TEST_DATABASE_URL must name an isolated test database.");
}

type Fixture = {
  workspaceId: string;
  actorId: string;
  requestId: string;
  attemptId: string;
  reservationId: string;
};

function sqlConnection(query: {
  query<T>(
    statement: string,
    parameters?: readonly unknown[],
  ): Promise<{
    rows: T[];
    rowCount?: number;
  }>;
}): PlanningSqlConnection {
  return {
    async query<T>(statement: string, parameters: readonly unknown[] = []) {
      const result = await query.query<T>(statement, parameters);
      return { rows: result.rows, rowCount: result.rowCount };
    },
  };
}

async function applyMigration(query: {
  exec(statement: string): Promise<unknown>;
}): Promise<void> {
  const migration = await readFile(
    `${process.cwd()}/drizzle/0005_planning.sql`,
    "utf8",
  );
  await query.exec(migration);
  await query.exec(
    `CREATE TABLE planning_test_audit (
       id bigserial PRIMARY KEY, workspace_id uuid NOT NULL, actor_user_id uuid NOT NULL,
       target_request_id uuid NOT NULL, state varchar(16) NOT NULL, phase varchar(32) NOT NULL
     )`,
  );
}

async function seedSettlement(
  query: PlanningSqlConnection,
  action: "capture" | "release" | "retain" = "capture",
): Promise<Fixture> {
  const ids: Fixture = {
    workspaceId: randomUUID(),
    actorId: randomUUID(),
    requestId: randomUUID(),
    attemptId: randomUUID(),
    reservationId: `billing-${randomUUID()}`,
  };
  await query.query(
    `INSERT INTO planning_requests
       (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,error_code)
     VALUES ($1,$2,$3,$3,'chat','succeeded','{}'::jsonb,$4,NULL)`,
    [ids.requestId, ids.workspaceId, ids.actorId, "a".repeat(64)],
  );
  await query.query(
    `INSERT INTO planning_request_attempts
       (id,workspace_id,request_id,ordinal,lease_token,phase,billing_reservation_id,settlement_state,
        delivery_reference,billable_units,completed_at,ended_at)
     VALUES ($1,$2,$3,1,$4,'completed',$5,'capture_pending','delivery-1',1,now(),now())`,
    [
      ids.attemptId,
      ids.workspaceId,
      ids.requestId,
      randomUUID(),
      ids.reservationId,
    ],
  );
  await query.query(
    `INSERT INTO planning_billing_settlement_outbox
       (workspace_id,request_id,attempt_id,reservation_id,action,delivery_reference,units,reason,idempotency_key)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      ids.workspaceId,
      ids.requestId,
      ids.attemptId,
      ids.reservationId,
      action,
      action === "capture" ? "delivery-1" : null,
      action === "capture" ? 1 : null,
      action === "release" ? "CONFIRMED_NO_EXECUTION" : null,
      `${ids.attemptId}:${action}`,
    ],
  );
  return ids;
}

function testDatabase(
  query: PlanningSqlConnection,
  auditEvents: RelayAuditEvent[],
  options: {
    failAudit?: boolean;
    transaction?: <T>(
      run: (tx: PlanningSqlConnection) => Promise<T>,
    ) => Promise<T>;
  } = {},
): PlanningRelayDatabase {
  const run = async <T>(
    callback: (
      tx: PlanningSqlConnection,
      appendAudit: (event: RelayAuditEvent) => Promise<void>,
    ) => Promise<T>,
  ) => {
    const transaction =
      options.transaction ??
      (async <R>(work: (tx: PlanningSqlConnection) => Promise<R>) =>
        work(query));
    return transaction(async (tx) =>
      callback(tx, async (event) => {
        auditEvents.push(event);
        await tx.query(
          `INSERT INTO planning_test_audit
             (workspace_id,actor_user_id,target_request_id,state,phase)
           VALUES ($1,$2,$3,$4,$5)`,
          [
            event.workspaceId,
            event.actorUserId,
            event.targetRequestId,
            event.state,
            event.phase,
          ],
        );
        if (options.failAudit) throw new Error("AUDIT_APPEND_FAILED");
      }),
    );
  };
  return {
    async listCandidates() {
      return [];
    },
    async listSettlementCandidates(limit) {
      const result = await query.query<{
        requestId: string;
        workspaceId: string;
        initiatorId: string;
      }>(
        `SELECT DISTINCT r.id AS "requestId",r.workspace_id AS "workspaceId",
                r.actor_id AS "initiatorId"
           FROM planning_billing_settlement_outbox o
           JOIN planning_requests r ON r.id=o.request_id AND r.workspace_id=o.workspace_id
          WHERE o.state='pending' OR (o.state='running' AND o.lease_expires_at <= now())
          ORDER BY r.workspace_id,r.id LIMIT $1`,
        [limit],
      );
      return result.rows;
    },
    withServiceWorkspaceMutation<T>(
      _scope: { workspaceId: string; initiatorUserId: string },
      callback: Parameters<
        PlanningRelayDatabase["withServiceWorkspaceMutation"]
      >[1],
    ) {
      return run((tx, appendAudit) => callback(tx, appendAudit)) as Promise<T>;
    },
  };
}

function drizzleTestDatabase(
  database: ReturnType<typeof drizzle>,
  auditEvents: RelayAuditEvent[],
  failAuditAt?: number,
): PlanningRelayDatabase {
  return {
    async listCandidates() {
      return [];
    },
    async listSettlementCandidates() {
      return [];
    },
    async withServiceWorkspaceMutation<T>(
      _scope: { workspaceId: string; initiatorUserId: string },
      run: (
        tx: PlanningSqlConnection,
        appendAudit: (event: RelayAuditEvent) => Promise<void>,
      ) => Promise<T>,
    ): Promise<T> {
      return database.transaction(async (tx) => {
        const connection = createPlanningSqlConnection((statement) =>
          tx.execute(statement),
        );
        let auditCount = 0;
        const appendAudit = async (event: RelayAuditEvent) => {
          auditCount++;
          auditEvents.push(event);
          await tx.execute(sql`
            INSERT INTO planning_test_audit
              (workspace_id,actor_user_id,target_request_id,state,phase)
            VALUES (${event.workspaceId},${event.actorUserId},${event.targetRequestId},${event.state},${event.phase})
          `);
          if (auditCount === failAuditAt)
            throw new Error("SAME_TRANSACTION_AUDIT_REJECTED");
        };
        return run(connection, appendAudit);
      });
    },
  };
}

async function seedRunningSuggestion(
  connection: PlanningSqlConnection,
): Promise<{ job: import("../application/relay-worker").RelayJob }> {
  const workspaceId = randomUUID();
  const actorId = randomUUID();
  const requestId = randomUUID();
  const attemptId = randomUUID();
  const leaseToken = randomUUID();
  const reservationId = `billing-${randomUUID()}`;
  await connection.query(
    `INSERT INTO planning_requests
       (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,lease_token,lease_expires_at)
     VALUES ($1,$2,$3,$3,'angle_suggestion','running','{}'::jsonb,$4,$5,now()+interval '2 minutes')`,
    [requestId, workspaceId, actorId, "c".repeat(64), leaseToken],
  );
  await connection.query(
    `INSERT INTO planning_request_attempts
       (id,workspace_id,request_id,ordinal,lease_token,phase,billing_reservation_id,settlement_state)
     VALUES ($1,$2,$3,1,$4,'dispatch_possible',$5,'reserved')`,
    [attemptId, workspaceId, requestId, leaseToken, reservationId],
  );
  return {
    job: {
      requestId,
      workspaceId,
      initiatorId: actorId,
      attemptId,
      attemptNumber: 1,
      kind: "angle_suggestion",
      input: {},
      leaseToken,
      leaseExpiresAt: new Date(Date.now() + 120_000),
    },
  };
}

describe("PostgresRelayJobStore settlement outbox SQL", () => {
  it("writes worker JSON through the production Drizzle adapter without object coercion", async () => {
    const db = new PGlite();
    const auditEvents: RelayAuditEvent[] = [];
    try {
      await applyMigration(db);
      const fixture = await seedRunningSuggestion(sqlConnection(db));
      const suggestions = Array.from({ length: 5 }, (_, index) => ({
        name: `Angle ${index + 1}`,
        description: `Description ${index + 1}`,
      }));
      const store = new PostgresRelayJobStore(
        drizzleTestDatabase(drizzle(db), auditEvents),
        async () => "allowed",
      );
      const completed = await store.finish(
        fixture.job,
        {
          operationId: "op-json",
          adapterId: "http-json",
          modelId: "test-model",
          state: "completed",
          output: { suggestions },
          billableDelivery: { reference: "delivery-json", units: 1 },
        },
        { kind: "angle_suggestion", suggestions },
      );
      expect(completed).toBe(true);
      const attempt = await db.query<{ validated_output: unknown }>(
        `SELECT validated_output FROM planning_request_attempts
          WHERE id=$1 AND workspace_id=$2`,
        [fixture.job.attemptId, fixture.job.workspaceId],
      );
      const result = await db.query<{
        suggestions: unknown;
        adapter_id: string;
        model_id: string;
      }>(
        `SELECT suggestions,adapter_id,model_id FROM planning_suggestion_results
          WHERE request_id=$1 AND workspace_id=$2`,
        [fixture.job.requestId, fixture.job.workspaceId],
      );
      const outbox = await db.query<{ action: string; state: string }>(
        `SELECT action,state FROM planning_billing_settlement_outbox
          WHERE request_id=$1 AND workspace_id=$2`,
        [fixture.job.requestId, fixture.job.workspaceId],
      );
      expect(attempt.rows[0]?.validated_output).toEqual({
        kind: "angle_suggestion",
        suggestions,
      });
      expect(result.rows[0]).toEqual({
        suggestions,
        adapter_id: "http-json",
        model_id: "test-model",
      });
      expect(outbox.rows[0]).toEqual({ action: "capture", state: "pending" });
      expect(auditEvents.map(({ state, phase }) => ({ state, phase }))).toEqual(
        [
          { state: "succeeded", phase: "completed" },
          { state: "succeeded", phase: "settlement_pending" },
        ],
      );
    } finally {
      await db.close();
    }
  });

  it("persists a scheduled provider reconciliation as an unknown attempt", async () => {
    const db = new PGlite();
    const auditEvents: RelayAuditEvent[] = [];
    try {
      await applyMigration(db);
      const connection = sqlConnection(db);
      const fixture = await seedRunningSuggestion(connection);
      const store = new PostgresRelayJobStore(
        testDatabase(connection, auditEvents),
        async () => "allowed",
      );

      await store.scheduleReconcile(
        fixture.job,
        "provider-operation-1",
        new Date(Date.now() + 60_000),
      );

      const attempt = await db.query<{ phase: string; remote_operation_id: string }>(
        `SELECT phase,remote_operation_id FROM planning_request_attempts
          WHERE id=$1 AND workspace_id=$2`,
        [fixture.job.attemptId, fixture.job.workspaceId],
      );
      const request = await db.query<{ state: string; error_code: string; provider_operation_id: string }>(
        `SELECT state,error_code,provider_operation_id FROM planning_requests
          WHERE id=$1 AND workspace_id=$2`,
        [fixture.job.requestId, fixture.job.workspaceId],
      );
      expect(attempt.rows[0]).toEqual({
        phase: "unknown",
        remote_operation_id: "provider-operation-1",
      });
      expect(request.rows[0]).toMatchObject({
        state: "failed",
        error_code: "OUTCOME_UNKNOWN",
        provider_operation_id: "provider-operation-1",
      });

      const recoveryToken = randomUUID();
      await connection.query(
        `UPDATE planning_requests
            SET state='running',lease_token=$2,lease_expires_at=now()+interval '2 minutes'
          WHERE id=$1 AND workspace_id=$3`,
        [fixture.job.requestId, recoveryToken, fixture.job.workspaceId],
      );
      await connection.query(
        `UPDATE planning_request_attempts SET lease_token=$2
          WHERE id=$1 AND workspace_id=$3`,
        [fixture.job.attemptId, recoveryToken, fixture.job.workspaceId],
      );
      await store.scheduleReconcile(
        { ...fixture.job, leaseToken: recoveryToken },
        "provider-operation-1",
        new Date(Date.now() + 60_000),
      );
      const repeated = await db.query<{ phase: string; remote_operation_id: string }>(
        `SELECT phase,remote_operation_id FROM planning_request_attempts
          WHERE id=$1 AND workspace_id=$2`,
        [fixture.job.attemptId, fixture.job.workspaceId],
      );
      expect(repeated.rows[0]).toEqual({
        phase: "unknown",
        remote_operation_id: "provider-operation-1",
      });

      const expiredToken = randomUUID();
      await connection.query(
        `UPDATE planning_requests
            SET state='running',lease_token=$2,lease_expires_at=now()-interval '1 second'
          WHERE id=$1 AND workspace_id=$3`,
        [fixture.job.requestId, expiredToken, fixture.job.workspaceId],
      );
      await connection.query(
        `UPDATE planning_request_attempts SET lease_token=$2
          WHERE id=$1 AND workspace_id=$3`,
        [fixture.job.attemptId, expiredToken, fixture.job.workspaceId],
      );
      await store.scheduleReconcile(
        { ...fixture.job, leaseToken: expiredToken },
        "stale-operation",
        new Date(Date.now() + 60_000),
      );
      const expiredRequest = await db.query<{ state: string; provider_operation_id: string }>(
        `SELECT state,provider_operation_id FROM planning_requests
          WHERE id=$1 AND workspace_id=$2`,
        [fixture.job.requestId, fixture.job.workspaceId],
      );
      expect(expiredRequest.rows[0]).toEqual({
        state: "running",
        provider_operation_id: "provider-operation-1",
      });

      const cancelledToken = randomUUID();
      await connection.query(
        `UPDATE planning_requests
            SET state='running',lease_token=$2,
                lease_expires_at=now()+interval '2 minutes',cancel_requested_at=now()
          WHERE id=$1 AND workspace_id=$3`,
        [fixture.job.requestId, cancelledToken, fixture.job.workspaceId],
      );
      await connection.query(
        `UPDATE planning_request_attempts SET lease_token=$2
          WHERE id=$1 AND workspace_id=$3`,
        [fixture.job.attemptId, cancelledToken, fixture.job.workspaceId],
      );
      await store.scheduleReconcile(
        { ...fixture.job, leaseToken: cancelledToken },
        "cancelled-operation",
        new Date(Date.now() + 60_000),
      );
      const cancelledRequest = await db.query<{ provider_operation_id: string }>(
        `SELECT provider_operation_id FROM planning_requests
          WHERE id=$1 AND workspace_id=$2`,
        [fixture.job.requestId, fixture.job.workspaceId],
      );
      expect(cancelledRequest.rows[0]?.provider_operation_id).toBe(
        "provider-operation-1",
      );
    } finally {
      await db.close();
    }
  });

  it("binds a late billing reservation to its attempt before enqueueing release", async () => {
    const db = new PGlite();
    const auditEvents: RelayAuditEvent[] = [];
    try {
      await applyMigration(db);
      const connection = sqlConnection(db);
      const fixture = await seedRunningSuggestion(connection);
      const reservationId = "late-billing-reservation";
      await connection.query(
        `UPDATE planning_request_attempts SET billing_reservation_id=NULL
          WHERE id=$1 AND workspace_id=$2 AND request_id=$3`,
        [fixture.job.attemptId, fixture.job.workspaceId, fixture.job.requestId],
      );
      const store = new PostgresRelayJobStore(
        testDatabase(connection, auditEvents),
        async () => "allowed",
      );

      await store.queueSettlement(fixture.job, {
        action: "release",
        reservationId,
        reason: "DISPATCH_NOT_STARTED",
      });

      const attempt = await db.query<{ billing_reservation_id: string; settlement_state: string }>(
        `SELECT billing_reservation_id,settlement_state
          FROM planning_request_attempts WHERE id=$1 AND workspace_id=$2`,
        [fixture.job.attemptId, fixture.job.workspaceId],
      );
      const settlement = await db.query<{ reservation_id: string; action: string }>(
        `SELECT reservation_id,action FROM planning_billing_settlement_outbox
          WHERE attempt_id=$1 AND workspace_id=$2`,
        [fixture.job.attemptId, fixture.job.workspaceId],
      );
      expect(attempt.rows[0]?.billing_reservation_id).toBe(reservationId);
      expect(settlement.rows[0]).toEqual({
        reservation_id: reservationId,
        action: "release",
      });
    } finally {
      await db.close();
    }
  });

  it("rolls back completion, JSON rows, outbox and audit when the second same-AppTx append fails", async () => {
    const db = new PGlite();
    const auditEvents: RelayAuditEvent[] = [];
    try {
      await applyMigration(db);
      const fixture = await seedRunningSuggestion(sqlConnection(db));
      const suggestions = Array.from({ length: 5 }, (_, index) => ({
        name: `Angle ${index + 1}`,
        description: `Description ${index + 1}`,
      }));
      const store = new PostgresRelayJobStore(
        drizzleTestDatabase(drizzle(db), auditEvents, 2),
        async () => "allowed",
      );
      await expect(
        store.finish(
          fixture.job,
          {
            operationId: "op-rollback",
            adapterId: "http-json",
            modelId: "test-model",
            state: "completed",
            output: { suggestions },
            billableDelivery: { reference: "delivery-rollback", units: 1 },
          },
          { kind: "angle_suggestion", suggestions },
        ),
      ).rejects.toThrow("SAME_TRANSACTION_AUDIT_REJECTED");
      const request = await db.query<{ state: string }>(
        `SELECT state FROM planning_requests WHERE id=$1 AND workspace_id=$2`,
        [fixture.job.requestId, fixture.job.workspaceId],
      );
      const attempt = await db.query<{
        phase: string;
        settlement_state: string;
      }>(
        `SELECT phase,settlement_state FROM planning_request_attempts
          WHERE id=$1 AND workspace_id=$2`,
        [fixture.job.attemptId, fixture.job.workspaceId],
      );
      const results = await db.query(
        `SELECT id FROM planning_suggestion_results WHERE request_id=$1 AND workspace_id=$2`,
        [fixture.job.requestId, fixture.job.workspaceId],
      );
      const outbox = await db.query(
        `SELECT id FROM planning_billing_settlement_outbox WHERE request_id=$1 AND workspace_id=$2`,
        [fixture.job.requestId, fixture.job.workspaceId],
      );
      const audits = await db.query(
        `SELECT id FROM planning_test_audit WHERE target_request_id=$1`,
        [fixture.job.requestId],
      );
      expect(request.rows[0]?.state).toBe("running");
      expect(attempt.rows[0]).toEqual({
        phase: "dispatch_possible",
        settlement_state: "reserved",
      });
      expect(results.rows).toHaveLength(0);
      expect(outbox.rows).toHaveLength(0);
      expect(audits.rows).toHaveLength(0);
    } finally {
      await db.close();
    }
  });

  it("claims, settles, replays idempotently, and audits each committed transition", async () => {
    const db = new PGlite();
    const auditEvents: RelayAuditEvent[] = [];
    try {
      await applyMigration(db);
      const connection = sqlConnection(db);
      const fixture = await seedSettlement(connection);
      const store = new PostgresRelayJobStore(
        testDatabase(connection, auditEvents),
        async () => "allowed",
      );

      const [settlement] = await store.pendingSettlements(1);
      expect(settlement).toMatchObject({
        workspaceId: fixture.workspaceId,
        initiatorId: fixture.actorId,
        requestId: fixture.requestId,
        attemptId: fixture.attemptId,
        reservationId: fixture.reservationId,
        action: "capture",
        deliveryReference: "delivery-1",
        units: 1,
      });
      expect(settlement?.leaseToken).toBeTruthy();
      await store.finishSettlement(
        { ...(settlement as RelaySettlement), leaseToken: randomUUID() },
        "succeeded",
      );
      const stillRunning = await db.query<{ state: string }>(
        `SELECT state FROM planning_billing_settlement_outbox
          WHERE id=$1 AND workspace_id=$2`,
        [settlement?.id, fixture.workspaceId],
      );
      expect(stillRunning.rows[0]?.state).toBe("running");
      await store.finishSettlement(settlement as RelaySettlement, "succeeded");
      await store.finishSettlement(settlement as RelaySettlement, "succeeded");

      const outbox = await db.query<{ state: string; attempts: number }>(
        `SELECT state,attempts FROM planning_billing_settlement_outbox
          WHERE workspace_id=$1 AND request_id=$2`,
        [fixture.workspaceId, fixture.requestId],
      );
      const attempt = await db.query<{ settlement_state: string }>(
        `SELECT settlement_state FROM planning_request_attempts WHERE id=$1 AND workspace_id=$2`,
        [fixture.attemptId, fixture.workspaceId],
      );
      const audits = await db.query<{ state: string; phase: string }>(
        `SELECT state,phase FROM planning_test_audit WHERE target_request_id=$1 ORDER BY id`,
        [fixture.requestId],
      );
      expect(outbox.rows[0]).toEqual({ state: "succeeded", attempts: 1 });
      expect(attempt.rows[0]?.settlement_state).toBe("captured");
      expect(audits.rows).toEqual([
        { state: "succeeded", phase: "settlement_pending" },
        { state: "succeeded", phase: "settlement_captured" },
      ]);
    } finally {
      await db.close();
    }
  });

  it("rolls back a settlement lease and outbox state when the same-transaction audit append fails", async () => {
    const db = new PGlite();
    const auditEvents: RelayAuditEvent[] = [];
    try {
      await applyMigration(db);
      const connection = sqlConnection(db);
      const fixture = await seedSettlement(connection);
      const database = testDatabase(connection, auditEvents, {
        failAudit: true,
        transaction: async <T>(
          run: (tx: PlanningSqlConnection) => Promise<T>,
        ) => {
          await db.exec("BEGIN");
          try {
            const result = await run(connection);
            await db.exec("COMMIT");
            return result;
          } catch (error) {
            await db.exec("ROLLBACK");
            throw error;
          }
        },
      });
      const store = new PostgresRelayJobStore(database, async () => "allowed");

      await expect(store.pendingSettlements(1)).rejects.toThrow(
        "AUDIT_APPEND_FAILED",
      );
      const rows = await db.query<{
        state: string;
        lease_token: string | null;
      }>(
        `SELECT state,lease_token FROM planning_billing_settlement_outbox
          WHERE workspace_id=$1 AND request_id=$2`,
        [fixture.workspaceId, fixture.requestId],
      );
      const audits = await db.query(
        `SELECT id FROM planning_test_audit WHERE target_request_id=$1`,
        [fixture.requestId],
      );
      expect(rows.rows[0]).toEqual({ state: "pending", lease_token: null });
      expect(audits.rows).toHaveLength(0);
    } finally {
      await db.close();
    }
  });
});

describe.skipIf(!testUrl)(
  "Relay settlement outbox PostgreSQL concurrency (isolated TEST_DATABASE_URL only)",
  () => {
    it("lets only one of two independent clients lease an outbox row and uses transaction-local audit", async () => {
      const schema = `planning_relay_it_${randomUUID().replaceAll("-", "")}`;
      const first = postgres(testUrl ?? "", { max: 2, idle_timeout: 1 });
      const second = postgres(testUrl ?? "", { max: 2, idle_timeout: 1 });
      const auditEvents: RelayAuditEvent[][] = [[], []];
      try {
        await first.unsafe(`CREATE SCHEMA ${schema}`);
        const migration = await readFile(
          `${process.cwd()}/drizzle/0005_planning.sql`,
          "utf8",
        );
        await first.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
          await tx.unsafe(migration);
          await tx.unsafe(
            `CREATE TABLE planning_test_audit (
               id bigserial PRIMARY KEY, workspace_id uuid NOT NULL, actor_user_id uuid NOT NULL,
               target_request_id uuid NOT NULL, state varchar(16) NOT NULL, phase varchar(32) NOT NULL
             )`,
          );
        });

        const makeDb = (
          client: typeof first,
          events: RelayAuditEvent[],
        ): PlanningRelayDatabase => {
          return {
            async listCandidates() {
              return [];
            },
            async listSettlementCandidates(limit) {
              return client.begin(async (tx) => {
                await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
                const rows = await tx.unsafe(
                  `SELECT DISTINCT r.id AS "requestId",r.workspace_id AS "workspaceId",
                          r.actor_id AS "initiatorId"
                     FROM planning_billing_settlement_outbox o
                     JOIN planning_requests r ON r.id=o.request_id AND r.workspace_id=o.workspace_id
                    WHERE o.state IN ('pending','running')
                    ORDER BY r.workspace_id,r.id LIMIT $1`,
                  [limit],
                );
                return rows as unknown as RelayJobCandidate[];
              });
            },
            async withServiceWorkspaceMutation<T>(
              _scope: { workspaceId: string; initiatorUserId: string },
              run: (
                tx: PlanningSqlConnection,
                appendAudit: RelayAuditAppender,
              ) => Promise<T>,
            ): Promise<T> {
              const result = await client.begin(async (tx) => {
                await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
                const txConnection: PlanningSqlConnection = {
                  async query<U>(
                    statement: string,
                    parameters: readonly unknown[] = [],
                  ) {
                    const rows = await tx.unsafe(statement, [
                      ...parameters,
                    ] as never[]);
                    return {
                      rows: rows as unknown as U[],
                      rowCount: rows.count,
                    };
                  },
                };
                const audit = async (event: RelayAuditEvent) => {
                  events.push(event);
                  await tx.unsafe(
                    `INSERT INTO planning_test_audit
                       (workspace_id,actor_user_id,target_request_id,state,phase)
                     VALUES ($1,$2,$3,$4,$5)`,
                    [
                      event.workspaceId,
                      event.actorUserId,
                      event.targetRequestId,
                      event.state,
                      event.phase,
                    ],
                  );
                };
                return run(txConnection, audit) as Promise<T>;
              });
              return result as unknown as T;
            },
          };
        };

        const workspaceId = randomUUID();
        const actorId = randomUUID();
        const requestId = randomUUID();
        const attemptId = randomUUID();
        const reservationId = `billing-${randomUUID()}`;
        await first.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
          await tx.unsafe(
            `INSERT INTO planning_requests(id,workspace_id,actor_id,created_by,kind,state,input,input_hash)
             VALUES ($1,$2,$3,$3,'chat','succeeded','{}'::jsonb,$4)`,
            [requestId, workspaceId, actorId, "b".repeat(64)],
          );
          await tx.unsafe(
            `INSERT INTO planning_request_attempts
               (id,workspace_id,request_id,ordinal,lease_token,phase,billing_reservation_id,settlement_state,
                delivery_reference,billable_units)
             VALUES ($1,$2,$3,1,$4,'completed',$5,'capture_pending','delivery-native',2)`,
            [attemptId, workspaceId, requestId, randomUUID(), reservationId],
          );
          await tx.unsafe(
            `INSERT INTO planning_billing_settlement_outbox
               (workspace_id,request_id,attempt_id,reservation_id,action,delivery_reference,units,idempotency_key)
             VALUES ($1,$2,$3,$4,'capture','delivery-native',2,$5)`,
            [
              workspaceId,
              requestId,
              attemptId,
              reservationId,
              `${attemptId}:capture`,
            ],
          );
        });

        const storeA = new PostgresRelayJobStore(
          makeDb(first, auditEvents[0] ?? []),
          async () => "allowed",
        );
        const storeB = new PostgresRelayJobStore(
          makeDb(second, auditEvents[1] ?? []),
          async () => "allowed",
        );
        const [left, right] = await Promise.all([
          storeA.pendingSettlements(1),
          storeB.pendingSettlements(1),
        ]);
        expect(left.length + right.length).toBe(1);
        expect([...left, ...right][0]).toMatchObject({
          workspaceId,
          requestId,
          action: "capture",
          deliveryReference: "delivery-native",
          units: 2,
        });
        const leased = await first.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
          return tx.unsafe(
            `SELECT state,attempts,lease_token FROM planning_billing_settlement_outbox
              WHERE workspace_id=$1 AND request_id=$2`,
            [workspaceId, requestId],
          );
        });
        expect(leased[0]?.state).toBe("running");
        expect(leased[0]?.attempts).toBe(1);
        expect(auditEvents.flat()).toHaveLength(1);
      } finally {
        await first.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await first.end();
        await second.end();
      }
    });
  },
);
