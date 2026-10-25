import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import { PlanningPostgresRepository } from "./postgres-repository";

describe("PlanningPostgresRepository with embedded PostgreSQL", () => {
  it("persists initial writes, exact replays original results, rejects key reuse and rolls back", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        await readFile(`${process.cwd()}/drizzle/0005_planning.sql`, "utf8"),
      );
      const workspaceId = "10000000-0000-4000-8000-000000000001";
      const actorId = "20000000-0000-4000-8000-000000000001";
      const repo = new PlanningPostgresRepository({
        async query<T>(statement: string, parameters: readonly unknown[] = []) {
          const result = await db.query(statement, [...parameters]);
          return { rows: result.rows as T[], rowCount: result.affectedRows };
        },
      });
      const first = await repo.saveObjective({
        workspaceId,
        actorId,
        text: "First goal",
        expectedVersion: null,
        idempotencyKey: "30000000-0000-4000-8000-000000000001",
      });
      const updated = await repo.saveObjective({
        workspaceId,
        actorId,
        text: "Second goal",
        expectedVersion: 1,
        idempotencyKey: "30000000-0000-4000-8000-000000000002",
      });
      const replay = await repo.saveObjective({
        workspaceId,
        actorId,
        text: "First goal",
        expectedVersion: null,
        idempotencyKey: "30000000-0000-4000-8000-000000000001",
      });
      expect(first.text).toBe("First goal");
      expect(updated.version).toBe(2);
      expect(replay).toMatchObject({ text: "First goal", version: 1 });
      await expect(
        repo.saveObjective({
          workspaceId,
          actorId,
          text: "Conflicting reuse",
          expectedVersion: null,
          idempotencyKey: "30000000-0000-4000-8000-000000000001",
        }),
      ).rejects.toMatchObject({
        code: "IDEMPOTENCY_CONFLICT",
      });

      await db.exec("BEGIN");
      await repo.createCampaign({
        workspaceId,
        actorId,
        idempotencyKey: "40000000-0000-4000-8000-000000000001",
      });
      await db.exec("ROLLBACK");
      const campaigns = await db.query(
        "SELECT id FROM planning_campaigns WHERE workspace_id=$1",
        [workspaceId],
      );
      expect(campaigns.rows).toHaveLength(0);
      const campaign = await repo.createCampaign({
        workspaceId,
        actorId,
        idempotencyKey: "40000000-0000-4000-8000-000000000001",
      });
      const campaignReplay = await repo.createCampaign({
        workspaceId,
        actorId,
        idempotencyKey: "40000000-0000-4000-8000-000000000001",
      });
      expect(campaignReplay).toEqual(campaign);
      expect(
        (
          await db.query(
            "SELECT id FROM planning_campaigns WHERE workspace_id=$1",
            [workspaceId],
          )
        ).rows,
      ).toHaveLength(1);
      const archived = await repo.transitionCampaign({
        workspaceId,
        campaignId: campaign.id,
        actorId,
        expectedVersion: 1,
        idempotencyKey: "50000000-0000-4000-8000-000000000001",
        action: "archive",
      });
      const archiveReplay = await repo.transitionCampaign({
        workspaceId,
        campaignId: campaign.id,
        actorId,
        expectedVersion: 1,
        idempotencyKey: "50000000-0000-4000-8000-000000000001",
        action: "archive",
      });
      expect(archived.state).toBe("archived");
      expect(archiveReplay).toMatchObject({
        id: archived.id,
        version: archived.version,
        state: archived.state,
      });

      const threadKey = "60000000-0000-4000-8000-000000000001";
      const thread = await repo.createThread({
        workspaceId,
        actorId,
        title: "Research",
        idempotencyKey: threadKey,
      });
      const sendKey = "70000000-0000-4000-8000-000000000001";
      const sent = await repo.appendMessage({
        workspaceId,
        actorId,
        threadId: thread.id,
        text: "Find a campaign angle",
        intent: "campaign",
        idempotencyKey: sendKey,
        executionAvailable: false,
      });
      const sentReplay = await repo.appendMessage({
        workspaceId,
        actorId,
        threadId: thread.id,
        text: "Find a campaign angle",
        intent: "campaign",
        idempotencyKey: sendKey,
        executionAvailable: false,
      });
      expect(sent.message).toMatchObject({
        text: "Find a campaign angle",
        intent: "campaign",
      });
      expect(sent.request.state).toBe("unavailable");
      expect(sentReplay.message).toMatchObject({
        id: sent.message.id,
        sequence: sent.message.sequence,
      });
    } finally {
      await db.close();
    }
  });
});
