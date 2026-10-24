import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { describe, expect, it } from "vitest";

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

describe.skipIf(!testUrl)(
  "Planning postgres.js integration (isolated TEST_DATABASE_URL only)",
  () => {
    it("applies 0005 and verifies workspace FKs, partial drafts and optimistic locking", async () => {
      const client = postgres(testUrl!, { max: 1, idle_timeout: 1 });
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
        await client`UPDATE planning_campaigns SET state='archived' WHERE workspace_id=${workspace} AND id=${campaign!.id}`;
        const [archived] = await client<
          { state: string; objective_text: string | null }[]
        >`
        SELECT state,objective_text FROM planning_campaigns WHERE workspace_id=${workspace} AND id=${campaign!.id}`;
        expect(archived).toEqual({ state: "archived", objective_text: null });
        await expect(client`
        INSERT INTO planning_campaign_angles(workspace_id,campaign_id,angle_id,position)
        VALUES(${otherWorkspace},${campaign!.id},${randomUUID()},0)`).rejects.toThrow();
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
  },
);
