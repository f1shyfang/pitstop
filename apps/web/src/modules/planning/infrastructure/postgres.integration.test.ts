import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import { createPlanningSqlConnection } from "./planning-sql-connection";
import {
  type ObservedRelayJobCandidate,
  type PlanningRelayDatabase,
  PostgresRelayJobStore,
  type RelayAuditAppender,
  type RelayJobCandidate,
} from "./postgres-relay-store";
import type { PlanningSqlConnection } from "./postgres-repository";
import { PlanningPostgresRepository } from "./postgres-repository";

const testUrl = process.env.TEST_DATABASE_URL;
if (testUrl && testUrl === process.env.DATABASE_URL) {
  throw new Error(
    "TEST_DATABASE_URL must be an isolated database and cannot equal DATABASE_URL.",
  );
}
if (testUrl) {
  const databaseName = decodeURIComponent(
    new URL(testUrl).pathname.slice(1),
  ).toLowerCase();
  if (!/(test|planning|slowlane)/u.test(databaseName)) {
    throw new Error(
      "TEST_DATABASE_URL database name must identify an isolated test/planning/slowlane database.",
    );
  }
}
function requireTestUrl(): string {
  if (!testUrl)
    throw new Error(
      "TEST_DATABASE_URL is required for native PostgreSQL integration tests.",
    );
  return testUrl;
}

describe.skipIf(!testUrl)(
  "Planning postgres.js integration (isolated TEST_DATABASE_URL only)",
  () => {
    it("applies 0005 and verifies workspace FKs, partial drafts and optimistic locking", async () => {
      const client = postgres(requireTestUrl(), { max: 1, idle_timeout: 1 });
      const schema = `planning_it_${randomUUID().replaceAll("-", "")}`;
      try {
        await client.unsafe(`CREATE SCHEMA ${schema}`);
        await client.unsafe(`SET search_path TO ${schema}`);
        const migration = await readFile(
          `${process.cwd()}/drizzle/0005_planning.sql`,
          "utf8",
        );
        await client.unsafe(migration);
        const workspace = randomUUID();
        const otherWorkspace = randomUUID();
        const actor = randomUUID();
        const [campaign] = await client<{ id: string }[]>`
        INSERT INTO planning_campaigns(workspace_id,created_by) VALUES(${workspace},${actor}) RETURNING id`;
        if (!campaign) throw new Error("Campaign insert returned no row.");
        await client`UPDATE planning_campaigns SET state='archived' WHERE workspace_id=${workspace} AND id=${campaign.id}`;
        const [archived] = await client<
          { state: string; objective_text: string | null }[]
        >`
        SELECT state,objective_text FROM planning_campaigns WHERE workspace_id=${workspace} AND id=${campaign.id}`;
        expect(archived).toEqual({ state: "archived", objective_text: null });
        await expect(client`
        INSERT INTO planning_campaign_angles(workspace_id,campaign_id,angle_id,position)
        VALUES(${otherWorkspace},${campaign.id},${randomUUID()},0)`).rejects.toThrow();
        await client`INSERT INTO planning_objectives(workspace_id,created_by,text) VALUES(${workspace},${actor},'first')`;
        const firstUpdate = await client`
        UPDATE planning_objectives SET text='winner',version=version+1
        WHERE workspace_id=${workspace} AND version=1 RETURNING version`;
        const staleUpdate = await client`
        UPDATE planning_objectives SET text='lost update',version=version+1
        WHERE workspace_id=${workspace} AND version=1 RETURNING version`;
        expect(firstUpdate).toHaveLength(1);
        expect(staleUpdate).toHaveLength(0);
        const hidden =
          await client`SELECT id FROM planning_objectives WHERE workspace_id=${otherWorkspace}`;
        expect(hidden).toHaveLength(0);
      } finally {
        await client.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await client.end();
      }
    });

    it("runs the repository concurrently on two PostgreSQL connections with exact idempotent replay", async () => {
      const first = postgres(requireTestUrl(), { max: 1, idle_timeout: 1 });
      const second = postgres(requireTestUrl(), { max: 1, idle_timeout: 1 });
      const schema = `planning_it_${randomUUID().replaceAll("-", "")}`;
      type QuerySession = Pick<typeof first, "unsafe">;
      const connection = (session: QuerySession): PlanningSqlConnection => ({
        async query<T>(statement: string, parameters: readonly unknown[] = []) {
          const rows = await session.unsafe(statement, [
            ...parameters,
          ] as never[]);
          return { rows: rows as unknown as T[], rowCount: rows.count };
        },
      });
      const workspace = randomUUID();
      const actor = randomUUID();
      const key = randomUUID();
      try {
        await first.unsafe(`CREATE SCHEMA ${schema}`);
        const migration = await readFile(
          `${process.cwd()}/drizzle/0005_planning.sql`,
          "utf8",
        );
        await first.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
          await tx.unsafe(migration);
        });
        const [left, right] = await Promise.all([
          first.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
            return new PlanningPostgresRepository(connection(tx)).saveObjective(
              {
                workspaceId: workspace,
                actorId: actor,
                text: "One durable result",
                expectedVersion: null,
                idempotencyKey: key,
              },
            );
          }),
          second.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
            return new PlanningPostgresRepository(connection(tx)).saveObjective(
              {
                workspaceId: workspace,
                actorId: actor,
                text: "One durable result",
                expectedVersion: null,
                idempotencyKey: key,
              },
            );
          }),
        ]);
        expect(JSON.parse(JSON.stringify(right))).toEqual(
          JSON.parse(JSON.stringify(left)),
        );
        const rows = await first.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
          return tx<{ id: string }[]>`
            SELECT id FROM planning_objectives WHERE workspace_id=${workspace}`;
        });
        expect(rows).toHaveLength(1);
        const unrelatedWorkspace = randomUUID();
        const hidden = await first.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
          return tx<{ id: string }[]>`
            SELECT id FROM planning_objectives WHERE workspace_id=${unrelatedWorkspace}`;
        });
        expect(hidden).toHaveLength(0);
      } finally {
        await first.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await Promise.all([first.end(), second.end()]);
      }
    });

    it("claims durable Relay work once across two connections and recovers an expired dispatch fence", async () => {
      const first = postgres(requireTestUrl(), { max: 1, idle_timeout: 1 });
      const second = postgres(requireTestUrl(), { max: 1, idle_timeout: 1 });
      const schema = `planning_it_${randomUUID().replaceAll("-", "")}`;
      const auditEvents: Array<{ state: string; phase: string }> = [];
      const workspaceId = randomUUID();
      const actorId = randomUUID();
      const threadId = randomUUID();
      let transactionNumber = 0;
      const withTransaction = async <T>(
        client: typeof first,
        run: (tx: PlanningSqlConnection) => Promise<T>,
      ) =>
        drizzlePostgres(client).transaction(async (tx) => {
          await tx.execute(sql.raw(`SET LOCAL search_path TO ${schema}`));
          const connection = createPlanningSqlConnection((statement) =>
            tx.execute(statement),
          );
          return run(connection);
        });
      const database: PlanningRelayDatabase = {
        async listCandidates(limit): Promise<RelayJobCandidate[]> {
          return withTransaction(first, async (tx) => {
            const result = await tx.query<RelayJobCandidate>(
              `SELECT id AS "requestId",workspace_id AS "workspaceId",actor_id AS "initiatorId"
                 FROM planning_requests
                WHERE state='pending' OR (state='running' AND lease_expires_at<=now())
                   OR (state='failed' AND error_code='OUTCOME_UNKNOWN' AND provider_operation_id IS NOT NULL)
                ORDER BY created_at LIMIT $1`,
              [limit],
            );
            return result.rows;
          });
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
          return withTransaction(first, async (tx) => {
            const result = await tx.query<
              Omit<ObservedRelayJobCandidate, "candidateClass">
            >(
              `SELECT r.id AS "requestId",r.workspace_id AS "workspaceId",
                      r.actor_id AS "initiatorId",r.state,
                      r.next_attempt_at::text AS "nextAttemptAt",r.attempt,
                      r.lease_token AS "leaseToken",r.lease_expires_at::text AS "leaseExpiresAt",
                      r.cancel_requested_at::text AS "cancelRequestedAt",
                      r.provider_operation_id AS "providerOperationId",
                      r.updated_at::text AS "updatedAt"
                 FROM planning_requests r
                WHERE ${predicate}
                ORDER BY r.next_attempt_at,r.created_at,r.id LIMIT $1`,
              [limit],
            );
            return result.rows.map((candidate) => ({
              ...candidate,
              candidateClass,
            }));
          });
        },
        async listSettlementCandidates() {
          return [];
        },
        async withServiceWorkspaceMutation<T>(
          scope: { workspaceId: string; initiatorUserId: string },
          run: (
            tx: PlanningSqlConnection,
            appendAudit: RelayAuditAppender,
          ) => Promise<T>,
        ): Promise<T> {
          if (!scope.workspaceId || !scope.initiatorUserId)
            throw new Error("Missing durable job scope.");
          const client = transactionNumber++ % 2 === 0 ? first : second;
          const result = await withTransaction(client, (connection) =>
            run(connection, async (event) => {
              auditEvents.push({ state: event.state, phase: event.phase });
            }),
          );
          return result as unknown as T;
        },
      };
      try {
        await first.unsafe(`CREATE SCHEMA ${schema}`);
        const migration = await readFile(
          `${process.cwd()}/drizzle/0005_planning.sql`,
          "utf8",
        );
        // Keep this isolated Relay fixture on the current consumer schema by
        // applying the exact Planning DDL section from canonical 0013 without
        // pulling unrelated Brand or Creative tables into this test schema.
        const additiveMigration = await readFile(
          `${process.cwd()}/drizzle/0013_brand_demo_refresh_admission.sql`,
          "utf8",
        );
        const planningUpgradeStart = additiveMigration.indexOf(
          "ALTER TABLE planning_briefs",
        );
        const planningUpgradeEnd = additiveMigration.indexOf(
          "-- Creative persists Brand capture",
          planningUpgradeStart,
        );
        if (planningUpgradeStart < 0 || planningUpgradeEnd < 0)
          throw new Error("Brand snapshot migration section was not found.");
        const planningUpgrade = additiveMigration
          .slice(planningUpgradeStart, planningUpgradeEnd)
          .trim();
        await first.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
          await tx.unsafe(migration);
          await tx.unsafe(planningUpgrade);
        });
        const consumerColumns = await first.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
          return tx<{ table_name: string; column_name: string }[]>`
            SELECT table_name, column_name
            FROM information_schema.columns
            WHERE table_schema=${schema}
              AND table_name IN ('planning_briefs','planning_requests','planning_request_attempts')
              AND column_name IN ('brand_snapshot','brand_snapshot_hash','brand_knowledge_revision')
            ORDER BY table_name, column_name`;
        });
        expect(consumerColumns).toEqual([
          {
            table_name: "planning_briefs",
            column_name: "brand_knowledge_revision",
          },
          { table_name: "planning_briefs", column_name: "brand_snapshot" },
          { table_name: "planning_briefs", column_name: "brand_snapshot_hash" },
          {
            table_name: "planning_request_attempts",
            column_name: "brand_knowledge_revision",
          },
          {
            table_name: "planning_request_attempts",
            column_name: "brand_snapshot",
          },
          {
            table_name: "planning_request_attempts",
            column_name: "brand_snapshot_hash",
          },
          {
            table_name: "planning_requests",
            column_name: "brand_knowledge_revision",
          },
          { table_name: "planning_requests", column_name: "brand_snapshot" },
          {
            table_name: "planning_requests",
            column_name: "brand_snapshot_hash",
          },
        ]);
        await withTransaction(first, async (tx) => {
          await tx.query(
            `INSERT INTO planning_threads(id,workspace_id,created_by,title)
             VALUES($1,$2,$3,'Relay')`,
            [threadId, workspaceId, actorId],
          );
          const inserted = await tx.query<{ id: string }>(
            `INSERT INTO planning_requests(workspace_id,actor_id,created_by,kind,thread_id,state,input,input_hash)
             VALUES($1,$2,$2,'chat',$3,'pending',$4::text::jsonb,$5) RETURNING id`,
            [
              workspaceId,
              actorId,
              threadId,
              JSON.stringify({ intent: "general" }),
              "a".repeat(64),
            ],
          );
          const requestId = inserted.rows[0]?.id;
          if (!requestId) throw new Error("Request insert returned no id.");
          await tx.query(
            `INSERT INTO planning_messages(workspace_id,thread_id,sequence,role,text,intent,request_id,created_by)
             VALUES($1,$2,1,'user','Hello Relay','general',$3,$4)`,
            [workspaceId, threadId, requestId, actorId],
          );
        });
        const authorize = async () => "allowed" as const;
        const [left, right] = await Promise.all([
          new PostgresRelayJobStore(database, authorize).claim(1, 120_000),
          new PostgresRelayJobStore(database, authorize).claim(1, 120_000),
        ]);
        const claimed = [...left, ...right];
        expect(claimed).toHaveLength(1);
        const job = claimed[0];
        if (!job) throw new Error("No Relay job was claimed.");
        expect(job.input).toEqual({ intent: "general", text: "Hello Relay" });
        await withTransaction(first, (tx) =>
          tx
            .query(
              `UPDATE planning_requests SET lease_expires_at=now()-interval '1 second'
                WHERE id=$1 AND workspace_id=$2`,
              [job.requestId, workspaceId],
            )
            .then(() => undefined),
        );
        const store = new PostgresRelayJobStore(database, authorize);
        await expect(store.markDispatchPossible(job)).resolves.toBe(false);
        await expect(store.recoverExpired(1)).resolves.toBe(1);
        const recovered = await withTransaction(first, async (tx) => {
          const result = await tx.query<{
            state: string;
            error_code: string;
            attempt_phase: string;
            settlement_action: string;
          }>(
            `SELECT r.state,r.error_code,a.phase AS attempt_phase,s.action AS settlement_action
               FROM planning_requests r
               JOIN planning_request_attempts a ON a.request_id=r.id AND a.workspace_id=r.workspace_id
               LEFT JOIN planning_billing_settlement_outbox s ON s.attempt_id=a.id
              WHERE r.id=$1 AND r.workspace_id=$2`,
            [job.requestId, workspaceId],
          );
          return result.rows[0];
        });
        expect(recovered).toMatchObject({
          state: "failed",
          error_code: "PROVIDER_FAILED",
          attempt_phase: "confirmed_no_execution",
          settlement_action: null,
        });
        expect(auditEvents).toContainEqual({
          state: "failed",
          phase: "confirmed_no_execution",
        });

        const secondThreadId = randomUUID();
        const secondInserted = await withTransaction(first, async (tx) => {
          await tx.query(
            `INSERT INTO planning_threads(id,workspace_id,created_by,title)
             VALUES($1,$2,$3,'Relay dispatch recovery')`,
            [secondThreadId, workspaceId, actorId],
          );
          const inserted = await tx.query<{ id: string }>(
            `INSERT INTO planning_requests(workspace_id,actor_id,created_by,kind,thread_id,state,input,input_hash)
             VALUES($1,$2,$2,'chat',$3,'pending',$4::text::jsonb,$5) RETURNING id`,
            [
              workspaceId,
              actorId,
              secondThreadId,
              JSON.stringify({ intent: "general" }),
              "c".repeat(64),
            ],
          );
          return inserted.rows[0]?.id;
        });
        if (!secondInserted)
          throw new Error("Second request insert returned no id.");
        await withTransaction(first, async (tx) => {
          await tx.query(
            `INSERT INTO planning_messages(workspace_id,thread_id,sequence,role,text,intent,request_id,created_by)
             VALUES($1,$2,1,'user','Dispatch may have reached provider','general',$3,$4)`,
            [workspaceId, secondThreadId, secondInserted, actorId],
          );
        });
        const [dispatchJob] = await store.claim(1, 120_000);
        if (!dispatchJob) throw new Error("Second Relay job was not claimed.");
        await expect(
          store.recordReservation(dispatchJob, "reservation-unknown-1"),
        ).resolves.toBe(true);
        await expect(store.markDispatchPossible(dispatchJob)).resolves.toBe(
          true,
        );
        await store.recordOperation(dispatchJob, "remote-operation-unknown-1");
        await withTransaction(first, (tx) =>
          tx
            .query(
              `UPDATE planning_requests SET lease_expires_at=now()-interval '1 second'
              WHERE id=$1 AND workspace_id=$2`,
              [dispatchJob.requestId, workspaceId],
            )
            .then(() => undefined),
        );
        await expect(store.recoverExpired(1)).resolves.toBe(1);
        const unknown = await withTransaction(first, async (tx) => {
          const result = await tx.query<{
            state: string;
            error_code: string;
            provider_operation_id: string;
            attempt_phase: string;
            reservation_id: string;
            settlement_action: string;
            settlement_count: number;
          }>(
            `SELECT r.state,r.error_code,r.provider_operation_id,a.phase AS attempt_phase,
                    a.billing_reservation_id AS reservation_id,s.action AS settlement_action,
                    (SELECT count(*)::int FROM planning_billing_settlement_outbox x
                      WHERE x.attempt_id=a.id) AS settlement_count
               FROM planning_requests r
               JOIN planning_request_attempts a ON a.request_id=r.id AND a.workspace_id=r.workspace_id
               LEFT JOIN planning_billing_settlement_outbox s ON s.attempt_id=a.id
              WHERE r.id=$1 AND r.workspace_id=$2`,
            [dispatchJob.requestId, workspaceId],
          );
          return result.rows[0];
        });
        expect(unknown).toMatchObject({
          state: "failed",
          error_code: "OUTCOME_UNKNOWN",
          provider_operation_id: "remote-operation-unknown-1",
          attempt_phase: "unknown",
          reservation_id: "reservation-unknown-1",
          settlement_action: "retain",
          settlement_count: 1,
        });
        await expect(store.markDispatchPossible(dispatchJob)).resolves.toBe(
          false,
        );
        const recoveryClaims = await store.claimReconciliation(1, 120_000);
        expect(recoveryClaims).toHaveLength(1);
        expect(recoveryClaims[0]).toMatchObject({
          requestId: dispatchJob.requestId,
          attemptId: dispatchJob.attemptId,
          providerOperationId: "remote-operation-unknown-1",
        });
        expect(recoveryClaims[0]?.leaseToken).not.toBe(dispatchJob.leaseToken);
        await expect(store.claim(1, 120_000)).resolves.toHaveLength(0);
        const effects = await withTransaction(first, async (tx) => {
          const result = await tx.query<{
            actions: string[];
            settlement_effect_count: number;
          }>(
            `SELECT array_agg(action ORDER BY action) AS actions,
                    count(*) FILTER (WHERE action IN ('capture','release'))::int AS settlement_effect_count
               FROM planning_billing_settlement_outbox WHERE request_id=$1 AND workspace_id=$2`,
            [dispatchJob.requestId, workspaceId],
          );
          return result.rows[0];
        });
        expect(effects?.actions).toEqual(["retain"]);
        expect(effects?.settlement_effect_count).toBe(0);
        expect(auditEvents.length).toBeGreaterThan(0);
        expect(auditEvents.every((event) => event.state && event.phase)).toBe(
          true,
        );
      } finally {
        await first.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        await Promise.all([first.end(), second.end()]);
      }
    });
  },
);
