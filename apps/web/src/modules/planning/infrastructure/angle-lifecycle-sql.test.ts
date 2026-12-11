import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { vector } from "@electric-sql/pglite-pgvector";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { createPlanningSqlConnection } from "./planning-sql-connection";
import { PlanningPostgresRepository } from "./postgres-repository";

const workspaceId = "10000000-0000-4000-8000-000000000031";
const foreignWorkspaceId = "10000000-0000-4000-8000-000000000032";
const actorId = "20000000-0000-4000-8000-000000000031";
const audienceId = "60000000-0000-4000-8000-000000000031";
const otherAudienceId = "60000000-0000-4000-8000-000000000032";

async function createPlanningDatabase() {
  const db = new PGlite({ extensions: { vector, pgcrypto } });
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
  await db.query(
    "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES($1,'Foreign angle workspace',$2)",
    [foreignWorkspaceId, actorId],
  );
  await db.query(
    "INSERT INTO identity_memberships(workspace_id,user_id) VALUES($1,$2)",
    [foreignWorkspaceId, actorId],
  );
  await db.exec("COMMIT");
  return db;
}

function createRepository(db: PGlite) {
  const tx = drizzle(db);
  return new PlanningPostgresRepository(
    createPlanningSqlConnection((statement) => tx.execute(statement)),
  );
}

describe("Planning angle lifecycle SQL", () => {
  it("preserves omitted fields and provenance, increments no-op edits, and archives without deleting history", async () => {
    const db = await createPlanningDatabase();
    try {
      await db.exec("SET TIME ZONE 'UTC'");
      const repo = createRepository(db);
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

      const campaignId = "70000000-0000-4000-8000-000000000031";
      const briefId = "80000000-0000-4000-8000-000000000031";
      const briefEventId = "90000000-0000-4000-8000-000000000031";
      await db.query(
        `INSERT INTO planning_campaigns(id,workspace_id,audience_id,objective_text,
          channel,format,pace,spoken_captions,created_by)
         VALUES($1,$2,$3,'Historical objective','organic','video','daily',false,$4)`,
        [campaignId, workspaceId, audienceId, actorId],
      );
      await db.query(
        `INSERT INTO planning_campaign_angles(workspace_id,campaign_id,angle_id,position)
         VALUES($1,$2,$3,0)`,
        [workspaceId, campaignId, id],
      );
      // Raw historical snapshot for angle preservation, not a real review flow.
      // Canonical0024 requires its explicit no-link marker in the same transaction.
      await db.transaction(async (tx) => {
        await tx.query(
          `INSERT INTO planning_briefs(id,workspace_id,campaign_id,revision,
          source_campaign_version,snapshot,created_by)
         VALUES($1,$2,$3,1,1,$4::jsonb,$5)`,
          [
            briefId,
            workspaceId,
            campaignId,
            JSON.stringify({
              objective: "Historical objective",
              angles: [
                {
                  id,
                  name: "Manual angle",
                  description: "Keep this description",
                  provenance: "manual",
                },
              ],
            }),
            actorId,
          ],
        );
        await tx.query(
          `INSERT INTO planning_campaign_research_review_bindings(workspace_id,brief_id,campaign_id,selected_use_version,research_epoch)
         VALUES($1,$2,$3,NULL,0)`,
          [workspaceId, briefId, campaignId],
        );
        await tx.query(
          "UPDATE planning_campaigns SET review_brief_id=$3 WHERE workspace_id=$1 AND id=$2",
          [workspaceId, campaignId, briefId],
        );
        await tx.query(
          `INSERT INTO planning_brief_events(id,workspace_id,brief_id,kind,actor_id,campaign_version)
         VALUES($1,$2,$3,'submitted',$4,1)`,
          [briefEventId, workspaceId, briefId, actorId],
        );
      });
      const historicalRows = async () => {
        const result = await db.query(
          `SELECT 'campaign' AS kind,to_jsonb(c) AS row FROM planning_campaigns c
             WHERE workspace_id=$1 AND id=$2
           UNION ALL
           SELECT 'selection',to_jsonb(ca) FROM planning_campaign_angles ca
             WHERE workspace_id=$1 AND campaign_id=$2
           UNION ALL
           SELECT 'brief',to_jsonb(b) FROM planning_briefs b
             WHERE workspace_id=$1 AND campaign_id=$2
           UNION ALL
           SELECT 'event',to_jsonb(e) FROM planning_brief_events e
             WHERE workspace_id=$1 AND brief_id=$3
           UNION ALL
           SELECT 'research-binding',to_jsonb(rb) FROM planning_campaign_research_review_bindings rb
             WHERE workspace_id=$1 AND brief_id=$3
           ORDER BY kind`,
          [workspaceId, campaignId, briefId],
        );
        return JSON.stringify(result.rows);
      };
      const historicalBefore = await historicalRows();
      const originalProvenance = await db.query(
        "SELECT created_by,created_at::text AS created_at FROM planning_angles WHERE workspace_id=$1 AND id=$2",
        [workspaceId, id],
      );
      await db.exec("BEGIN");

      const stale = await repo.updateAngleLifecycle({
        workspaceId,
        angleId: id,
        audienceId,
        expectedVersion: 99,
        name: "Stale write",
      });
      expect(stale).toEqual({ kind: "version_conflict" });

      const missing = await repo.updateAngleLifecycle({
        workspaceId,
        angleId: "40000000-0000-4000-8000-000000000031",
        audienceId,
        expectedVersion: 1,
        name: "Missing angle",
      });
      expect(missing).toEqual({ kind: "missing" });

      await db.query(
        `INSERT INTO planning_angles(id,workspace_id,audience_id,name,normalized_name,
          description,provenance,created_by)
         VALUES('40000000-0000-4000-8000-000000000032',$1,$2,'Foreign','foreign','Foreign','manual',$3)`,
        [foreignWorkspaceId, audienceId, actorId],
      );
      const foreign = await repo.updateAngleLifecycle({
        workspaceId,
        angleId: "40000000-0000-4000-8000-000000000032",
        audienceId,
        expectedVersion: 1,
        name: "Foreign angle",
      });
      expect(foreign).toEqual({ kind: "missing" });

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
      const providerCreation = await db.query(
        "SELECT created_by,created_at::text AS created_at FROM planning_angles WHERE workspace_id=$1 AND id=$2",
        [workspaceId, providerId],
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
      expect(
        (
          await db.query(
            "SELECT created_by,created_at::text AS created_at FROM planning_angles WHERE workspace_id=$1 AND id=$2",
            [workspaceId, providerId],
          )
        ).rows,
      ).toEqual(providerCreation.rows);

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
      expect(await historicalRows()).toBe(historicalBefore);
      expect(
        (
          await db.query(
            "SELECT created_by,created_at::text AS created_at FROM planning_angles WHERE workspace_id=$1 AND id=$2",
            [workspaceId, id],
          )
        ).rows,
      ).toEqual(originalProvenance.rows);
      const repeatedArchive = await repo.archiveAngleLifecycle({
        workspaceId,
        angleId: id,
        audienceId,
        expectedVersion: 4,
      });
      expect(repeatedArchive).toEqual({ kind: "already_archived" });
      const archivedEdit = await repo.updateAngleLifecycle({
        workspaceId,
        angleId: id,
        audienceId,
        expectedVersion: 4,
        description: "Cannot edit archived history",
      });
      expect(archivedEdit).toEqual({ kind: "archived" });
      expect(
        (
          await db.query<{ count: number }>(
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
      const repo = createRepository(db);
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
        audienceId: otherAudienceId,
        name: "Other audience angle",
        normalizedName: "other audience angle",
        description: "Other audience may reuse the name",
      });
      expect(crossAudience.angle).toBeTruthy();
      if (!crossAudience.angle)
        throw new Error("Expected other-audience angle.");
      await db.exec("BEGIN");
      const crossAudienceRename = await repo.updateAngleLifecycle({
        workspaceId,
        angleId: crossAudience.angle.id,
        audienceId: otherAudienceId,
        expectedVersion: 1,
        name: "First",
      });
      expect(crossAudienceRename).toMatchObject({
        kind: "updated",
        angle: { name: "First", normalized_name: "first", version: 2 },
      });
      await db.exec("COMMIT");
    } finally {
      await db.close();
    }
  });
});
