import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { describe, expect, it } from "vitest";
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
  },
);
