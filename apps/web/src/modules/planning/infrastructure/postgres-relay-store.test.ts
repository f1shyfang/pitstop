import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import { setupPgliteTestPool } from "@/test/pglite-pool";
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

const databases = setupPgliteTestPool();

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
  await query.exec(`
    ALTER TABLE planning_briefs
      ADD COLUMN brand_snapshot jsonb,
      ADD COLUMN brand_snapshot_hash varchar(64),
      ADD COLUMN brand_knowledge_revision integer;
    ALTER TABLE planning_requests
      ADD COLUMN brand_snapshot jsonb,
      ADD COLUMN brand_snapshot_hash varchar(64),
      ADD COLUMN brand_knowledge_revision integer;
    ALTER TABLE planning_request_attempts
      ADD COLUMN brand_snapshot jsonb,
      ADD COLUMN brand_snapshot_hash varchar(64),
      ADD COLUMN brand_knowledge_revision integer;
  `);
  await query.exec(`CREATE TABLE identity_workspaces (id uuid PRIMARY KEY)`);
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
  await query.query(`INSERT INTO identity_workspaces (id) VALUES ($1)`, [
    ids.workspaceId,
  ]);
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
  await query.query(
    `UPDATE planning_billing_settlement_outbox SET updated_at=clock_timestamp()-interval '6 seconds'
      WHERE workspace_id=$1 AND request_id=$2`,
    [ids.workspaceId, ids.requestId],
  );
  return ids;
}

async function seedPendingRequest(
  query: PlanningSqlConnection,
  input: { workspaceId?: string; actorId?: string } = {},
): Promise<Pick<Fixture, "workspaceId" | "actorId" | "requestId">> {
  const workspaceId = input.workspaceId ?? randomUUID();
  const actorId = input.actorId ?? randomUUID();
  const requestId = randomUUID();
  await query.query(`INSERT INTO identity_workspaces (id) VALUES ($1)`, [
    workspaceId,
  ]);
  await query.query(
    `INSERT INTO planning_requests
       (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
        next_attempt_at,created_at,updated_at)
     VALUES ($1,$2,$3,$3,'chat','pending','{}'::jsonb,$4,
             clock_timestamp()-interval '1 minute',
             clock_timestamp()-interval '1 day',clock_timestamp()-interval '1 day')`,
    [requestId, workspaceId, actorId, "b".repeat(64)],
  );
  return { workspaceId, actorId, requestId };
}

function testDatabase(
  query: PlanningSqlConnection,
  auditEvents: RelayAuditEvent[],
  options: {
    failAudit?: boolean;
    deniedWorkspaceIds?: Set<string>;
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
    async listCandidates(limit) {
      const result = await query.query<RelayJobCandidate>(
        `SELECT id AS "requestId",workspace_id AS "workspaceId",actor_id AS "initiatorId"
           FROM planning_requests
          WHERE (state='pending' AND next_attempt_at<=now())
             OR (state='running' AND lease_expires_at<=now())
             OR (state='failed' AND error_code='OUTCOME_UNKNOWN'
                 AND provider_operation_id IS NOT NULL AND next_attempt_at<=now())
          ORDER BY next_attempt_at,created_at,id LIMIT $1`,
        [limit],
      );
      return result.rows;
    },
    async listCandidatesByClass(candidateClass, limit) {
      const predicate =
        candidateClass === "pending_dispatch"
          ? `r.state='pending' AND r.cancel_requested_at IS NULL
             AND r.next_attempt_at<=clock_timestamp()`
          : candidateClass === "expired_execution"
            ? `r.state='running' AND r.lease_expires_at<=clock_timestamp()
               AND r.next_attempt_at<=clock_timestamp()`
            : `r.state='failed' AND r.error_code='OUTCOME_UNKNOWN'
               AND r.provider_operation_id IS NOT NULL
               AND r.next_attempt_at<=clock_timestamp()
               AND r.cancel_requested_at IS NULL`;
      const result = await query.query<
        RelayJobCandidate & {
          state: string;
          nextAttemptAt: Date | string;
          attempt: number;
          leaseToken: string | null;
          leaseExpiresAt: Date | string | null;
          cancelRequestedAt: Date | string | null;
          providerOperationId: string | null;
          updatedAt: Date | string;
        }
      >(
        `SELECT r.id AS "requestId",r.workspace_id AS "workspaceId",
                r.actor_id AS "initiatorId",r.state,
                r.next_attempt_at::text AS "nextAttemptAt",r.attempt,
                r.lease_token AS "leaseToken",r.lease_expires_at::text AS "leaseExpiresAt",
                r.cancel_requested_at::text AS "cancelRequestedAt",
                r.provider_operation_id AS "providerOperationId",r.updated_at::text AS "updatedAt"
           FROM planning_requests r
          WHERE EXISTS (SELECT 1 FROM identity_workspaces w WHERE w.id=r.workspace_id)
            AND ${predicate}
          ORDER BY r.next_attempt_at,r.created_at,r.id LIMIT $1`,
        [limit],
      );
      return result.rows.map((row) => ({ ...row, candidateClass }));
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
          WHERE o.state IN ('pending','running')
          ORDER BY r.workspace_id,r.id LIMIT $1`,
        [limit],
      );
      return result.rows;
    },
    async listSettlementCandidatesDetailed(limit) {
      const result = await query.query<{
        requestId: string;
        workspaceId: string;
        initiatorId: string;
        requestState: string;
        dueRows: Array<{
          id: string;
          attemptId: string;
          reservationId: string;
          action: "capture" | "release" | "retain";
          deliveryReference: string | null;
          units: number | string | null;
          reason: string | null;
          state: "pending" | "running";
          leaseToken: string | null;
          leaseExpiresAt: Date | string | null;
          updatedAt: Date | string;
          createdAt: Date | string;
        }>;
      }>(
        `SELECT o.request_id AS "requestId",o.workspace_id AS "workspaceId",
                r.actor_id AS "initiatorId",r.state AS "requestState",
                jsonb_agg(jsonb_build_object(
                  'id',o.id,'attemptId',o.attempt_id,'reservationId',o.reservation_id,
                  'action',o.action,'deliveryReference',o.delivery_reference,
                  'units',o.units,'reason',o.reason,'state',o.state,
                  'leaseToken',o.lease_token,'leaseExpiresAt',o.lease_expires_at,
                  'updatedAt',o.updated_at,'createdAt',o.created_at
                ) ORDER BY o.updated_at,o.created_at,o.id) AS "dueRows"
           FROM planning_billing_settlement_outbox o
           JOIN planning_requests r ON r.id=o.request_id AND r.workspace_id=o.workspace_id
          WHERE EXISTS (SELECT 1 FROM identity_workspaces w WHERE w.id=o.workspace_id)
            AND ((o.state='pending' AND o.updated_at<=clock_timestamp()-interval '5 seconds')
              OR (o.state='running' AND o.lease_expires_at<=clock_timestamp()
                  AND o.updated_at<=clock_timestamp()-interval '5 seconds'))
          GROUP BY o.request_id,o.workspace_id,r.actor_id,r.state
          ORDER BY min(o.updated_at),min(o.created_at),o.request_id,o.workspace_id LIMIT $1`,
        [limit],
      );
      return result.rows;
    },
    async deferCandidateObservation(candidate) {
      const predicate =
        candidate.candidateClass === "pending_dispatch"
          ? `state='pending' AND cancel_requested_at IS NULL
             AND next_attempt_at<=clock_timestamp()`
          : candidate.candidateClass === "expired_execution"
            ? `state='running' AND lease_expires_at<=clock_timestamp()
               AND next_attempt_at<=clock_timestamp()`
            : `state='failed' AND error_code='OUTCOME_UNKNOWN'
               AND provider_operation_id IS NOT NULL
               AND next_attempt_at<=clock_timestamp()
               AND cancel_requested_at IS NULL`;
      const result = await query.query(
        `UPDATE planning_requests SET next_attempt_at=clock_timestamp()+interval '5 seconds',
             updated_at=clock_timestamp()
          WHERE id=$1 AND workspace_id=$2 AND actor_id=$3 AND state=$4
            AND next_attempt_at IS NOT DISTINCT FROM $5 AND attempt=$6
            AND lease_token IS NOT DISTINCT FROM $7
            AND lease_expires_at IS NOT DISTINCT FROM $8
            AND cancel_requested_at IS NOT DISTINCT FROM $9
            AND provider_operation_id IS NOT DISTINCT FROM $10
            AND updated_at IS NOT DISTINCT FROM $11 AND ${predicate}
            AND EXISTS (SELECT 1 FROM identity_workspaces w
                         WHERE w.id=planning_requests.workspace_id)
          RETURNING id`,
        [
          candidate.requestId,
          candidate.workspaceId,
          candidate.initiatorId,
          candidate.state,
          candidate.nextAttemptAt,
          candidate.attempt,
          candidate.leaseToken,
          candidate.leaseExpiresAt,
          candidate.cancelRequestedAt,
          candidate.providerOperationId,
          candidate.updatedAt,
        ],
      );
      return result.rows.length > 0;
    },
    async deferSettlementObservation(candidate) {
      if (!candidate.dueRows || !candidate.requestState) return 0;
      let count = 0;
      for (const row of candidate.dueRows) {
        const result = await query.query(
          `UPDATE planning_billing_settlement_outbox o SET updated_at=clock_timestamp()
            WHERE o.id=$1 AND o.workspace_id=$2 AND o.request_id=$3
              AND o.attempt_id=$4 AND o.reservation_id=$5 AND o.action=$6
              AND o.delivery_reference IS NOT DISTINCT FROM $7
              AND o.units IS NOT DISTINCT FROM $8 AND o.reason IS NOT DISTINCT FROM $9
              AND o.state=$10 AND o.lease_token IS NOT DISTINCT FROM $11
              AND o.lease_expires_at IS NOT DISTINCT FROM $12
              AND o.updated_at IS NOT DISTINCT FROM $13
              AND ((o.state='pending' AND o.updated_at<=clock_timestamp()-interval '5 seconds')
                OR (o.state='running' AND o.lease_expires_at<=clock_timestamp()
                    AND o.updated_at<=clock_timestamp()-interval '5 seconds'))
              AND EXISTS (SELECT 1 FROM identity_workspaces w WHERE w.id=o.workspace_id)
              AND EXISTS (SELECT 1 FROM planning_requests r WHERE r.id=o.request_id
                AND r.workspace_id=o.workspace_id AND r.actor_id=$14 AND r.state=$15)
            RETURNING o.id`,
          [
            row.id,
            candidate.workspaceId,
            candidate.requestId,
            row.attemptId,
            row.reservationId,
            row.action,
            row.deliveryReference,
            row.units,
            row.reason,
            row.state,
            row.leaseToken,
            row.leaseExpiresAt,
            row.updatedAt,
            candidate.initiatorId,
            candidate.requestState,
          ],
        );
        count += result.rows.length;
      }
      return count;
    },
    withServiceWorkspaceMutation<T>(
      scope: { workspaceId: string; initiatorUserId: string },
      callback: Parameters<
        PlanningRelayDatabase["withServiceWorkspaceMutation"]
      >[1],
    ) {
      if (options.deniedWorkspaceIds?.has(scope.workspaceId))
        throw new IdentityError("NOT_FOUND", "hidden workspace candidate");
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
  await connection.query(`INSERT INTO identity_workspaces (id) VALUES ($1)`, [
    workspaceId,
  ]);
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

describe("PostgresRelayJobStore revoked-expiry routing", () => {
  it("counts closed rows once and sends only current members to legacy recovery", async () => {
    const db = await databases.acquire();
    const auditEvents: RelayAuditEvent[] = [];
    try {
      await applyMigration(db);
      const connection = sqlConnection(db);
      const candidates = [
        { id: randomUUID(), actorId: randomUUID(), outcome: "recovered" },
        { id: randomUUID(), actorId: randomUUID(), outcome: "member" },
        { id: randomUUID(), actorId: randomUUID(), outcome: "stale" },
      ] as const;
      for (const candidate of candidates) {
        const workspaceId = randomUUID();
        await connection.query(
          `INSERT INTO identity_workspaces (id) VALUES ($1)`,
          [workspaceId],
        );
        await connection.query(
          `INSERT INTO planning_requests
             (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,
              lease_token,lease_expires_at,next_attempt_at,created_at,updated_at)
           VALUES ($1,$2,$3,$3,'chat','running','{}'::jsonb,$4,$5,
                   clock_timestamp()-interval '1 minute',
                   clock_timestamp()-interval '1 minute',
                   clock_timestamp()-interval '1 day',clock_timestamp()-interval '1 day')`,
          [
            candidate.id,
            workspaceId,
            candidate.actorId,
            "c".repeat(64),
            randomUUID(),
          ],
        );
      }
      const base = testDatabase(connection, auditEvents);
      const routed: string[] = [];
      const database: PlanningRelayDatabase = {
        ...base,
        async recoverRevokedExpiredExecution(candidate) {
          const outcome =
            candidates.find((item) => item.id === candidate.requestId)
              ?.outcome ?? "stale";
          routed.push(`${candidate.requestId}:${outcome}`);
          return outcome;
        },
      };
      const store = new PostgresRelayJobStore(database, async () => "allowed");
      await expect(store.recoverExpired(3)).resolves.toBe(2);
      expect(routed).toHaveLength(3);
      const rows = await connection.query<{
        id: string;
        state: string;
      }>(
        `SELECT id,state FROM planning_requests WHERE id=ANY($1::uuid[]) ORDER BY id`,
        [candidates.map((candidate) => candidate.id)],
      );
      expect(
        Object.fromEntries(rows.rows.map((row) => [row.id, row.state])),
      ).toEqual({
        [candidates[0].id]: "running",
        [candidates[1].id]: "failed",
        [candidates[2].id]: "running",
      });
      expect(auditEvents.map((event) => event.targetRequestId)).toEqual([
        candidates[1].id,
      ]);
    } finally {
      databases.release(db);
    }
  });
});

describe("PostgresRelayJobStore settlement outbox SQL", () => {
  it("defers only the observed revoked request and reaches the next dispatch candidate", async () => {
    const db = await databases.acquire();
    const auditEvents: RelayAuditEvent[] = [];
    try {
      await applyMigration(db);
      const query = sqlConnection(db);
      const revoked = await seedPendingRequest(query);
      const allowed = await seedPendingRequest(query);
      await query.query(
        `UPDATE planning_requests
            SET next_attempt_at=clock_timestamp()-interval '2 minutes',
                created_at=clock_timestamp()-interval '2 days'
          WHERE id=$1`,
        [revoked.requestId],
      );
      const denied = testDatabase(query, auditEvents, {
        deniedWorkspaceIds: new Set([revoked.workspaceId]),
      });
      const store = new PostgresRelayJobStore(denied, async () => "allowed");
      const [claimed] = await store.claim(1, 60_000);
      expect(claimed?.requestId).toBe(allowed.requestId);

      const rows = await db.query<{
        id: string;
        state: string;
        attempt: number;
        lease_token: string | null;
        next_attempt_at: Date;
        deferred_in_future: boolean;
      }>(
        `SELECT id,state,attempt,lease_token,next_attempt_at,
                next_attempt_at > clock_timestamp() AS deferred_in_future
           FROM planning_requests
          WHERE id=ANY($1::uuid[]) ORDER BY id`,
        [[revoked.requestId, allowed.requestId]],
      );
      const skipped = rows.rows.find((row) => row.id === revoked.requestId);
      const taken = rows.rows.find((row) => row.id === allowed.requestId);
      expect(skipped).toMatchObject({
        state: "pending",
        attempt: 1,
        lease_token: null,
      });
      expect(skipped?.deferred_in_future).toBe(true);
      expect(taken).toMatchObject({ state: "running", attempt: 1 });
      expect(taken?.lease_token).toBeTruthy();

      const restarted = new PostgresRelayJobStore(
        testDatabase(query, auditEvents),
        async () => "allowed",
      );
      const rediscovered = await restarted.claim(1, 60_000);
      expect(rediscovered).toEqual([]);
    } finally {
      databases.release(db);
    }
  });

  it("applies the five-second settlement age, persists deferral, and resumes after reconstruction", async () => {
    const db = await databases.acquire();
    const auditEvents: RelayAuditEvent[] = [];
    try {
      await applyMigration(db);
      const query = sqlConnection(db);
      const fixture = await seedSettlement(query);
      await query.query(
        `UPDATE planning_billing_settlement_outbox SET updated_at=clock_timestamp()
          WHERE workspace_id=$1 AND request_id=$2`,
        [fixture.workspaceId, fixture.requestId],
      );
      const fresh = new PostgresRelayJobStore(
        testDatabase(query, auditEvents),
        async () => "allowed",
      );
      await expect(fresh.pendingSettlements(1)).resolves.toEqual([]);

      await query.query(
        `UPDATE planning_billing_settlement_outbox SET updated_at=clock_timestamp()-interval '6 seconds'
          WHERE workspace_id=$1 AND request_id=$2`,
        [fixture.workspaceId, fixture.requestId],
      );
      const beforeDeferral = await db.query<{
        row_data: Record<string, unknown>;
      }>(
        `SELECT to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
          WHERE workspace_id=$1 AND request_id=$2`,
        [fixture.workspaceId, fixture.requestId],
      );
      const denied = new PostgresRelayJobStore(
        testDatabase(query, auditEvents, {
          deniedWorkspaceIds: new Set([fixture.workspaceId]),
        }),
        async () => "allowed",
      );
      await expect(denied.pendingSettlements(1)).resolves.toEqual([]);
      const deferred = await db.query<{
        row_data: Record<string, unknown>;
      }>(
        `SELECT to_jsonb(o) AS row_data FROM planning_billing_settlement_outbox o
          WHERE workspace_id=$1 AND request_id=$2`,
        [fixture.workspaceId, fixture.requestId],
      );
      const beforeRow = beforeDeferral.rows[0]?.row_data ?? {};
      const deferredRow = deferred.rows[0]?.row_data ?? {};
      expect(deferredRow).toMatchObject({ attempts: 0, state: "pending" });
      expect(deferredRow.updated_at).not.toBe(beforeRow.updated_at);
      const withoutUpdatedAt = (row: Record<string, unknown>) => {
        const preserved = { ...row };
        delete preserved.updated_at;
        return preserved;
      };
      expect(withoutUpdatedAt(deferredRow)).toEqual(
        withoutUpdatedAt(beforeRow),
      );
      const immediateRestart = new PostgresRelayJobStore(
        testDatabase(query, auditEvents),
        async () => "allowed",
      );
      await expect(immediateRestart.pendingSettlements(1)).resolves.toEqual([]);

      await query.query(
        `UPDATE planning_billing_settlement_outbox SET updated_at=clock_timestamp()-interval '6 seconds'
          WHERE workspace_id=$1 AND request_id=$2`,
        [fixture.workspaceId, fixture.requestId],
      );
      const restarted = new PostgresRelayJobStore(
        testDatabase(query, auditEvents),
        async () => "allowed",
      );
      const [claimed] = await restarted.pendingSettlements(1);
      expect(claimed?.requestId).toBe(fixture.requestId);
      const resumed = await db.query<{
        attempts: number;
        state: string;
        lease_token: string | null;
      }>(
        `SELECT attempts,state,lease_token FROM planning_billing_settlement_outbox
          WHERE workspace_id=$1 AND request_id=$2`,
        [fixture.workspaceId, fixture.requestId],
      );
      expect(resumed.rows[0]?.attempts).toBe(1);
      expect(resumed.rows[0]?.state).toBe("running");
      expect(resumed.rows[0]?.lease_token).toBeTruthy();
    } finally {
      databases.release(db);
    }
  });

  it("writes worker JSON through the production Drizzle adapter without object coercion", async () => {
    const db = await databases.acquire();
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
      databases.release(db);
    }
  });

  it("rolls back completion, JSON rows, outbox and audit when the second same-AppTx append fails", async () => {
    const db = await databases.acquire();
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
      databases.release(db);
    }
  });

  it("claims, settles, replays idempotently, and audits each committed transition", async () => {
    const db = await databases.acquire();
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
      databases.release(db);
    }
  });

  it("schedules, claims, and reschedules only the exact persisted reconciliation attempt", async () => {
    const db = await databases.acquire();
    const auditEvents: RelayAuditEvent[] = [];
    try {
      await applyMigration(db);
      const connection = sqlConnection(db);
      const fixture = await seedRunningSuggestion(connection);
      const store = new PostgresRelayJobStore(
        testDatabase(connection, auditEvents),
        async () => "allowed",
      );
      const operationId = "provider-operation-r1";
      const runAt = new Date(Date.now() - 1_000);

      await store.scheduleReconcile(fixture.job, operationId, runAt);
      const state = await db.query<{
        phase: string;
        remote_operation_id: string;
        state: string;
      }>(
        `SELECT a.phase,a.remote_operation_id,r.state
           FROM planning_request_attempts a JOIN planning_requests r
             ON r.id=a.request_id AND r.workspace_id=a.workspace_id
          WHERE a.id=$1 AND a.workspace_id=$2`,
        [fixture.job.attemptId, fixture.job.workspaceId],
      );
      expect(state.rows[0]).toEqual({
        phase: "unknown",
        remote_operation_id: operationId,
        state: "failed",
      });

      const [claimed] = await store.claimReconciliation(1, 60_000);
      expect(claimed).toMatchObject({
        requestId: fixture.job.requestId,
        workspaceId: fixture.job.workspaceId,
        attemptId: fixture.job.attemptId,
        providerOperationId: operationId,
      });
      if (!claimed)
        throw new Error("Expected the persisted attempt to be claimable.");

      await store.scheduleReconcile(claimed, operationId, runAt);
      const [repeatedClaim] = await store.claimReconciliation(1, 60_000);
      expect(repeatedClaim).toMatchObject({
        requestId: fixture.job.requestId,
        attemptId: fixture.job.attemptId,
        providerOperationId: operationId,
      });
      if (!repeatedClaim)
        throw new Error("Expected repeated scheduling to remain claimable.");

      const auditCount = auditEvents.length;
      await store.scheduleReconcile(
        { ...repeatedClaim, attemptId: randomUUID() },
        "wrong-attempt-operation",
        runAt,
      );
      await store.scheduleReconcile(
        { ...repeatedClaim, leaseToken: randomUUID() },
        "stale-lease-operation",
        runAt,
      );
      await connection.query(
        `UPDATE planning_requests SET lease_expires_at=clock_timestamp()-interval '1 second'
          WHERE id=$1 AND workspace_id=$2 AND lease_token=$3`,
        [
          fixture.job.requestId,
          fixture.job.workspaceId,
          repeatedClaim.leaseToken,
        ],
      );
      await store.scheduleReconcile(
        repeatedClaim,
        "expired-lease-operation",
        runAt,
      );
      const unchanged = await db.query<{
        request_state: string;
        request_operation: string;
        attempt_phase: string;
        attempt_operation: string;
      }>(
        `SELECT r.state AS request_state,r.provider_operation_id AS request_operation,
                a.phase AS attempt_phase,a.remote_operation_id AS attempt_operation
           FROM planning_requests r JOIN planning_request_attempts a
             ON a.request_id=r.id AND a.workspace_id=r.workspace_id
          WHERE r.id=$1 AND r.workspace_id=$2 AND a.id=$3`,
        [fixture.job.requestId, fixture.job.workspaceId, fixture.job.attemptId],
      );
      expect(unchanged.rows[0]).toEqual({
        request_state: "running",
        request_operation: operationId,
        attempt_phase: "unknown",
        attempt_operation: operationId,
      });
      expect(auditEvents).toHaveLength(auditCount);
    } finally {
      databases.release(db);
    }
  });

  it("rolls back attempt recovery when the request transition fails after its attempt update", async () => {
    const db = await databases.acquire();
    const auditEvents: RelayAuditEvent[] = [];
    try {
      await applyMigration(db);
      const connection = sqlConnection(db);
      const fixture = await seedRunningSuggestion(connection);
      await db.exec(`
        CREATE FUNCTION reject_relay_reconcile_transition() RETURNS trigger AS $$
        BEGIN
          IF OLD.state='running' AND NEW.state='failed'
             AND NEW.error_code='OUTCOME_UNKNOWN' THEN
            RAISE EXCEPTION 'INJECTED_RECONCILE_REQUEST_TRANSITION_FAILURE';
          END IF;
          RETURN NEW;
        END;
        $$ LANGUAGE plpgsql;
      `);
      await db.exec(`
        CREATE TRIGGER reject_relay_reconcile_transition
          BEFORE UPDATE ON planning_requests
          FOR EACH ROW EXECUTE FUNCTION reject_relay_reconcile_transition();
      `);
      const store = new PostgresRelayJobStore(
        testDatabase(connection, auditEvents),
        async () => "allowed",
      );

      await expect(
        store.scheduleReconcile(
          fixture.job,
          "provider-operation-rollback",
          new Date(Date.now() - 1_000),
        ),
      ).rejects.toThrow("INJECTED_RECONCILE_REQUEST_TRANSITION_FAILURE");

      const state = await db.query<{
        request_state: string;
        request_operation: string | null;
        request_error: string | null;
        attempt_phase: string;
        attempt_operation: string | null;
        attempt_evidence: string | null;
      }>(
        `SELECT r.state AS request_state,r.provider_operation_id AS request_operation,
                r.error_code AS request_error,a.phase AS attempt_phase,
                a.remote_operation_id AS attempt_operation,a.safe_evidence AS attempt_evidence
           FROM planning_requests r JOIN planning_request_attempts a
             ON a.request_id=r.id AND a.workspace_id=r.workspace_id
          WHERE r.id=$1 AND r.workspace_id=$2 AND a.id=$3`,
        [fixture.job.requestId, fixture.job.workspaceId, fixture.job.attemptId],
      );
      expect(state.rows[0]).toEqual({
        request_state: "running",
        request_operation: null,
        request_error: null,
        attempt_phase: "dispatch_possible",
        attempt_operation: null,
        attempt_evidence: null,
      });
      expect(auditEvents).toHaveLength(0);
      const auditRows = await db.query(
        `SELECT id FROM planning_test_audit WHERE target_request_id=$1`,
        [fixture.job.requestId],
      );
      expect(auditRows.rows).toHaveLength(0);
    } finally {
      databases.release(db);
    }
  });

  it("finishes a claimed settlement without candidate rediscovery and checks the persisted proof", async () => {
    const db = await databases.acquire();
    const auditEvents: RelayAuditEvent[] = [];
    try {
      await applyMigration(db);
      const connection = sqlConnection(db);
      const fixture = await seedSettlement(connection);
      const baseDatabase = testDatabase(connection, auditEvents);
      const store = new PostgresRelayJobStore(
        baseDatabase,
        async () => "allowed",
      );
      const [claimed] = await store.pendingSettlements(1);
      expect(claimed?.initiatorId).toBe(fixture.actorId);
      if (!claimed) throw new Error("Expected a claimed settlement.");
      const originalDiscovery = baseDatabase.listSettlementCandidates;
      baseDatabase.listSettlementCandidates = async () => {
        throw new Error("settlement completion must use persisted proof");
      };

      const invalidProofs: RelaySettlement[] = [
        { ...claimed, initiatorId: randomUUID() },
        { ...claimed, requestId: randomUUID() },
        { ...claimed, attemptId: randomUUID() },
        { ...claimed, reservationId: "different-reservation" },
        { ...claimed, action: "release" },
        { ...claimed, deliveryReference: "different-delivery" },
        { ...claimed, units: 2 },
        { ...claimed, leaseToken: randomUUID() },
      ];
      for (const proof of invalidProofs) {
        await store.finishSettlement(proof, "succeeded");
        const unchanged = await db.query<{ state: string }>(
          `SELECT state FROM planning_billing_settlement_outbox WHERE id=$1`,
          [claimed.id],
        );
        expect(unchanged.rows[0]?.state).toBe("running");
      }
      await store.finishSettlement(claimed as RelaySettlement, "succeeded");
      const outbox = await db.query<{ state: string }>(
        `SELECT state FROM planning_billing_settlement_outbox WHERE id=$1`,
        [claimed?.id],
      );
      expect(outbox.rows[0]?.state).toBe("succeeded");
      baseDatabase.listSettlementCandidates = originalDiscovery;
    } finally {
      databases.release(db);
    }
  });

  it("binds a late reservation once and rejects a different reservation without an outbox row", async () => {
    const db = await databases.acquire();
    const auditEvents: RelayAuditEvent[] = [];
    try {
      await applyMigration(db);
      const connection = sqlConnection(db);
      const fixture = await seedRunningSuggestion(connection);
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
        reservationId: "late-reservation-r1",
        reason: "DISPATCH_NOT_STARTED",
      });
      await store.queueSettlement(fixture.job, {
        action: "release",
        reservationId: "different-reservation-r1",
        reason: "DISPATCH_NOT_STARTED",
      });
      const rows = await db.query<{ reservation_id: string }>(
        `SELECT reservation_id FROM planning_billing_settlement_outbox
          WHERE workspace_id=$1 AND request_id=$2`,
        [fixture.job.workspaceId, fixture.job.requestId],
      );
      expect(rows.rows).toEqual([{ reservation_id: "late-reservation-r1" }]);
      expect(auditEvents).toHaveLength(1);
    } finally {
      databases.release(db);
    }
  });

  it("rolls back a settlement lease and outbox state when the same-transaction audit append fails", async () => {
    const db = await databases.acquire();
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
      databases.release(db);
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
            async listSettlementCandidatesDetailed(limit) {
              return client.begin(async (tx) => {
                await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
                const rows = await tx.unsafe(
                  `SELECT o.request_id AS "requestId",o.workspace_id AS "workspaceId",
                          r.actor_id AS "initiatorId",r.state AS "requestState",
                          jsonb_agg(jsonb_build_object(
                            'id',o.id,'attemptId',o.attempt_id,'reservationId',o.reservation_id,
                            'action',o.action,'deliveryReference',o.delivery_reference,
                            'units',o.units,'reason',o.reason,'state',o.state,
                            'leaseToken',o.lease_token,'leaseExpiresAt',o.lease_expires_at,
                            'updatedAt',o.updated_at,'createdAt',o.created_at
                          ) ORDER BY o.updated_at,o.created_at,o.id) AS "dueRows"
                     FROM planning_billing_settlement_outbox o
                     JOIN planning_requests r ON r.id=o.request_id AND r.workspace_id=o.workspace_id
                    WHERE ((o.state='pending' AND o.updated_at<=clock_timestamp()-interval '5 seconds')
                      OR (o.state='running' AND o.lease_expires_at<=clock_timestamp()
                          AND o.updated_at<=clock_timestamp()-interval '5 seconds'))
                    GROUP BY o.request_id,o.workspace_id,r.actor_id,r.state
                    ORDER BY min(o.updated_at),min(o.created_at),o.request_id,o.workspace_id LIMIT $1`,
                  [limit],
                );
                return rows as unknown as Awaited<
                  ReturnType<
                    NonNullable<
                      PlanningRelayDatabase["listSettlementCandidatesDetailed"]
                    >
                  >
                >;
              });
            },
            async withServiceWorkspaceMutation<T>(
              _scope: { workspaceId: string; initiatorUserId: string },
              run: (
                tx: PlanningSqlConnection,
                appendAudit: RelayAuditAppender,
              ) => Promise<T>,
            ): Promise<T> {
              const result = await drizzlePostgres(client).transaction(
                async (tx) => {
                  await tx.execute(
                    sql.raw(`SET LOCAL search_path TO ${schema}`),
                  );
                  const txConnection = createPlanningSqlConnection(
                    (statement) => tx.execute(statement),
                  );
                  const audit = async (event: RelayAuditEvent) => {
                    events.push(event);
                    await txConnection.query(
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
                },
              );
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
          await tx.unsafe(
            `UPDATE planning_billing_settlement_outbox
                SET updated_at=clock_timestamp()-interval '6 seconds'
              WHERE workspace_id=$1 AND request_id=$2`,
            [workspaceId, requestId],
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
