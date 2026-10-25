import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
import {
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
        client.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
          const connection: PlanningSqlConnection = {
            async query<R>(
              statement: string,
              parameters: readonly unknown[] = [],
            ) {
              const rows = await tx.unsafe(statement, [
                ...parameters,
              ] as never[]);
              return { rows: rows as unknown as R[], rowCount: rows.count };
            },
          };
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
          const result = await client.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL search_path TO ${schema}`);
            const connection: PlanningSqlConnection = {
              async query<R>(
                statement: string,
                parameters: readonly unknown[] = [],
              ) {
                const rows = await tx.unsafe(statement, [
                  ...parameters,
                ] as never[]);
                return { rows: rows as unknown as R[], rowCount: rows.count };
              },
            };
            return run(connection, async (event) => {
              auditEvents.push({ state: event.state, phase: event.phase });
            });
          });
          return result as unknown as T;
        },
      };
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
        await expect(
          new PostgresRelayJobStore(database, authorize).markDispatchPossible(
            job,
          ),
        ).resolves.toBe(false);
        await new PostgresRelayJobStore(database, authorize).claim(1, 120_000);
        const recovered = await withTransaction(first, async (tx) => {
          const result = await tx.query<{ state: string; error_code: string }>(
            "SELECT state,error_code FROM planning_requests WHERE id=$1 AND workspace_id=$2",
            [job.requestId, workspaceId],
          );
          return result.rows[0];
        });
        expect(recovered).toMatchObject({
          state: "failed",
          error_code: "OUTCOME_UNKNOWN",
        });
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
