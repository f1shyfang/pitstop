import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { describe, expect, it } from "vitest";
import { createPlanningSqlConnection } from "./planning-sql-connection";
import { PlanningPostgresRepository } from "./postgres-repository";

const workspaceId = "10000000-0000-4000-8000-000000000031";
const actorId = "20000000-0000-4000-8000-000000000031";
const audienceId = "60000000-0000-4000-8000-000000000031";

async function createPlanningDatabase() {
  const db = new PGlite({ extensions: { vector } });
  const journal = JSON.parse(
    await readFile(`${process.cwd()}/drizzle/meta/_journal.json`, "utf8"),
  ) as { entries: Array<{ tag: string }> };
  for (const { tag } of journal.entries) {
    await db.exec(
      await readFile(`${process.cwd()}/drizzle/${tag}.sql`, "utf8"),
    );
  }
  await db.query("INSERT INTO users(id,email) VALUES($1,$2)", [
    actorId,
    "angle-lifecycle@example.test",
  ]);
  await db.exec("BEGIN");
  await db.exec("SET CONSTRAINTS ALL DEFERRED");
  await db.query(
    "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES($1,'Angle lifecycle',$2)",
    [workspaceId, actorId],
  );
  await db.query(
    "INSERT INTO identity_memberships(workspace_id,user_id) VALUES($1,$2)",
    [workspaceId, actorId],
  );
  await db.exec("COMMIT");
  return db;
}

describe("Planning angle lifecycle SQL", () => {
  it("preserves omitted fields and provenance, increments no-op edits, and archives without deleting history", async () => {
    const db = await createPlanningDatabase();
    try {
      await db.exec("SET TIME ZONE 'UTC'");
      const repo = new PlanningPostgresRepository({
        async query<T>(statement: string, parameters: readonly unknown[] = []) {
          const result = await db.query(statement, [...parameters]);
          return { rows: result.rows as T[], rowCount: result.affectedRows };
        },
      });
      const inserted = await repo.insertManualAngle({
        workspaceId,
        actorId,
        audienceId,
        name: "Manual angle",
        normalizedName: "manual angle",
        description: "Keep this description",
      });
      expect(inserted.angle).toBeTruthy();
      if (!inserted.angle) throw new Error("Expected inserted angle.");
      const id = inserted.angle.id;
      await db.exec("BEGIN");

      const partial = await repo.updateAngleLifecycle({
        workspaceId,
        angleId: id,
        audienceId,
        expectedVersion: 1,
        name: "Renamed angle",
      });
      expect(partial).toMatchObject({
        kind: "updated",
        angle: {
          id,
          name: "Renamed angle",
          description: "Keep this description",
          version: 2,
          provenance: "manual",
          request_id: null,
          archived_at: null,
        },
      });

      const noOp = await repo.updateAngleLifecycle({
        workspaceId,
        angleId: id,
        audienceId,
        expectedVersion: 2,
        name: "Renamed angle",
      });
      expect(noOp).toMatchObject({ kind: "updated", angle: { version: 3 } });

      // Provider-origin rows use the same lifecycle and retain request provenance.
      const providerId = "30000000-0000-4000-8000-000000000032";
      const requestId = "50000000-0000-4000-8000-000000000032";
      await db.query(
        `INSERT INTO planning_requests(id,workspace_id,actor_id,kind,state,input,input_hash,created_by)
         VALUES($1,$2,$3,'chat','unavailable','{}','fixture',$3)`,
        [requestId, workspaceId, actorId],
      );
      await db.query(
        `INSERT INTO planning_angles(id,workspace_id,audience_id,name,normalized_name,
          description,provenance,request_id,created_by)
         VALUES($1,$2,$3,'Provider angle','provider angle','Source text','provider',
          $4,$5)`,
        [providerId, workspaceId, audienceId, requestId, actorId],
      );
      const providerEdit = await repo.updateAngleLifecycle({
        workspaceId,
        angleId: providerId,
        audienceId,
        expectedVersion: 1,
        description: "Corrected source text",
      });
      expect(providerEdit).toMatchObject({
        kind: "updated",
        angle: {
          id: providerId,
          provenance: "provider",
          request_id: requestId,
          description: "Corrected source text",
          version: 2,
        },
      });

      const archived = await repo.archiveAngleLifecycle({
        workspaceId,
        angleId: id,
        audienceId,
        expectedVersion: 3,
      });
      expect(archived).toMatchObject({
        kind: "archived",
        angle: { id, archived_at: expect.anything(), version: 4 },
      });
      await db.exec("COMMIT");
      expect(await repo.getAngleLifecycleTarget(workspaceId, id)).toMatchObject(
        {
          id,
          archived_at: expect.anything(),
        },
      );
      expect(
        await repo.listAngles(workspaceId, audienceId, null, 20),
      ).toMatchObject([{ id: providerId, provenance: "provider" }]);
      expect(
        (
          await db.query(
            "SELECT count(*)::int AS count FROM planning_angles WHERE workspace_id=$1",
            [workspaceId],
          )
        ).rows[0]?.count,
      ).toBe(2);
    } finally {
      await db.close();
    }
  });

  it("recovers the transaction after a duplicate-name savepoint conflict and permits another audience", async () => {
    const db = await createPlanningDatabase();
    try {
      const repo = new PlanningPostgresRepository({
        async query<T>(statement: string, parameters: readonly unknown[] = []) {
          const result = await db.query(statement, [...parameters]);
          return { rows: result.rows as T[], rowCount: result.affectedRows };
        },
      });
      const first = await repo.insertManualAngle({
        workspaceId,
        actorId,
        audienceId,
        name: "First",
        normalizedName: "first",
        description: "One",
      });
      const second = await repo.insertManualAngle({
        workspaceId,
        actorId,
        audienceId,
        name: "Second",
        normalizedName: "second",
        description: "Two",
      });
      if (!first.angle || !second.angle)
        throw new Error("Expected fixture angles.");

      await db.exec("BEGIN");
      const duplicate = await repo.updateAngleLifecycle({
        workspaceId,
        angleId: second.angle.id,
        audienceId,
        expectedVersion: 1,
        name: "First",
      });
      expect(duplicate).toMatchObject({
        kind: "duplicate_name",
        existingAngleId: first.angle.id,
      });
      // A failed unique UPDATE must not leave the outer transaction aborted.
      const stillReadable = await repo.getAngleLifecycleTarget(
        workspaceId,
        second.angle.id,
      );
      expect(stillReadable).toMatchObject({ name: "Second", version: 1 });
      await db.exec("COMMIT");

      await db.exec("BEGIN");
      const otherAudience = await repo.updateAngleLifecycle({
        workspaceId,
        angleId: second.angle.id,
        audienceId,
        expectedVersion: 1,
        name: "Second",
        description: "Two",
      });
      expect(otherAudience).toMatchObject({ kind: "updated" });
      await db.exec("COMMIT");

      const crossAudience = await repo.insertManualAngle({
        workspaceId,
        actorId,
        audienceId: "60000000-0000-4000-8000-000000000032",
        name: "First",
        normalizedName: "first",
        description: "Other audience may reuse the name",
      });
      expect(crossAudience.angle).toBeTruthy();
    } finally {
      await db.close();
    }
  });
});
