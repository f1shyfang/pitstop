import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import { createPlanningSqlConnection } from "./planning-sql-connection";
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
      expect(thread.changed).toBe(true);
      const threadReplay = await repo.createThread({
        workspaceId,
        actorId,
        title: "Research",
        idempotencyKey: threadKey,
      });
      expect(threadReplay).toMatchObject({ id: thread.id, changed: false });
      const rename = await repo.renameThread({
        workspaceId,
        actorId,
        threadId: thread.id,
        expectedVersion: thread.version,
        title: "Research plan",
        idempotencyKey: "60000000-0000-4000-8000-000000000002",
      });
      const renameReplay = await repo.renameThread({
        workspaceId,
        actorId,
        threadId: thread.id,
        expectedVersion: thread.version,
        title: "Research plan",
        idempotencyKey: "60000000-0000-4000-8000-000000000002",
      });
      expect(rename).toMatchObject({
        changed: true,
        thread: { title: "Research plan", version: thread.version + 1 },
      });
      expect(renameReplay).toMatchObject({
        changed: false,
        thread: { id: thread.id, title: "Research plan" },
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
      expect(sent.changed).toBe(true);
      expect(sentReplay.changed).toBe(false);
      const requestId = String(sent.request.id);
      const status = await repo.getRequestStatus(workspaceId, requestId);
      expect(status).toMatchObject({
        id: requestId,
        state: "unavailable",
        canRetry: true,
        canCancel: false,
      });
      await expect(
        repo.retryRequest({
          workspaceId,
          requestId,
          actorId,
          idempotencyKey: "90000000-0000-4000-8000-000000000001",
          authorization: "allowed",
          executionAvailable: false,
        }),
      ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE" });
      const cancelKey = "80000000-0000-4000-8000-000000000001";
      const cancelled = await repo.cancelRequest({
        workspaceId,
        requestId,
        actorId,
        idempotencyKey: cancelKey,
      });
      const cancelReplay = await repo.cancelRequest({
        workspaceId,
        requestId,
        actorId,
        idempotencyKey: cancelKey,
      });
      expect(cancelled.request.state).toBe("cancelled");
      expect(cancelled.changed).toBe(true);
      expect(cancelReplay.changed).toBe(false);
    } finally {
      await db.close();
    }
  });

  it("preserves JSON receipt objects through the production Drizzle SQL adapter", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        await readFile(`${process.cwd()}/drizzle/0005_planning.sql`, "utf8"),
      );
      const database = drizzle(db);
      const result = await database.transaction(async (tx) => {
        const repo = new PlanningPostgresRepository(
          createPlanningSqlConnection((statement) => tx.execute(statement)),
        );
        const first = await repo.saveObjective({
          workspaceId: "10000000-0000-4000-8000-000000000001",
          actorId: "20000000-0000-4000-8000-000000000001",
          text: "Receipt result remains an object",
          expectedVersion: null,
          idempotencyKey: "30000000-0000-4000-8000-000000000099",
        });
        const replay = await repo.saveObjective({
          workspaceId: "10000000-0000-4000-8000-000000000001",
          actorId: "20000000-0000-4000-8000-000000000001",
          text: "Receipt result remains an object",
          expectedVersion: null,
          idempotencyKey: "30000000-0000-4000-8000-000000000099",
        });
        return { first, replay };
      });
      expect(result.replay).not.toBeTypeOf("string");
      expect(JSON.parse(JSON.stringify(result.replay))).toEqual(
        JSON.parse(JSON.stringify(result.first)),
      );
    } finally {
      await db.close();
    }
  });

  it("persists manual angles, paginates at exact timestamp precision, and gates campaign progression", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        await readFile(`${process.cwd()}/drizzle/0005_planning.sql`, "utf8"),
      );
      const workspaceId = "10000000-0000-4000-8000-000000000001";
      const actorId = "20000000-0000-4000-8000-000000000001";
      const audienceId = "60000000-0000-4000-8000-000000000001";
      const repo = new PlanningPostgresRepository({
        async query<T>(statement: string, parameters: readonly unknown[] = []) {
          const result = await db.query(statement, [...parameters]);
          return { rows: result.rows as T[], rowCount: result.affectedRows };
        },
      });
      const savedAngles = [];
      for (let index = 0; index < 6; index += 1) {
        const name = `Manual angle ${index + 1}`;
        const result = await repo.insertManualAngle({
          workspaceId,
          actorId,
          audienceId,
          name,
          normalizedName: name.toLowerCase(),
          description: `Description ${index + 1}`,
        });
        expect(result.angle).not.toBeNull();
        savedAngles.push(result.angle!);
      }
      await db.query(
        `UPDATE planning_angles SET created_at=CASE id
           WHEN $1 THEN '2026-01-01T00:00:00.000001Z'::timestamptz
           WHEN $2 THEN '2026-01-01T00:00:00.000002Z'::timestamptz
           ELSE '2026-01-01T00:00:00.000000Z'::timestamptz
         END WHERE id=ANY($3::uuid[])`,
        [savedAngles[0]!.id, savedAngles[1]!.id, savedAngles.map((angle) => angle!.id)],
      );
      const firstPage = await repo.listAngles(workspaceId, audienceId, null, 1);
      expect(firstPage[0]?.id).toBe(savedAngles[1]!.id);
      expect(firstPage[0]?.created_at).toMatch(/\.000002\+00/u);
      const secondPage = await repo.listAngles(
        workspaceId,
        audienceId,
        { createdAt: firstPage[0]!.created_at, id: firstPage[0]!.id },
        1,
      );
      expect(secondPage[0]?.id).toBe(savedAngles[0]!.id);

      const duplicate = await repo.insertManualAngle({
        workspaceId,
        actorId,
        audienceId,
        name: "manual angle 1",
        normalizedName: "manual angle 1",
        description: "Duplicate",
      });
      expect(duplicate).toEqual({
        angle: null,
        existingAngleId: savedAngles[0]!.id,
      });

      const campaign = await repo.createCampaign({
        workspaceId,
        actorId,
        idempotencyKey: "30000000-0000-4000-8000-000000000001",
      });
      const resolveAudience = async (id: string) => ({
        id,
        name: "Audience",
        version: 1,
      });
      const firstSave = await repo.patchCampaign({
        workspaceId,
        campaignId: campaign.id,
        actorId,
        idempotencyKey: "40000000-0000-4000-8000-000000000001",
        expectedVersion: 1,
        requestDigest: { expectedVersion: 1, patch: { audienceId } },
        resolveAudience,
        patch: { audienceId },
      });
      expect(firstSave).toMatchObject({
        audience_id: audienceId,
        audience_snapshot: { label: "Audience", version: 1 },
        current_step: 1,
      });
      const fourAngles = savedAngles.slice(0, 4).map((angle) => angle!.id);
      const partial = await repo.patchCampaign({
        workspaceId,
        campaignId: campaign.id,
        actorId,
        idempotencyKey: "40000000-0000-4000-8000-000000000002",
        expectedVersion: 2,
        requestDigest: { expectedVersion: 2, patch: { angleIds: fourAngles } },
        resolveAudience,
        patch: { angleIds: fourAngles },
      });
      expect(partial.current_step).toBe(1);
      await expect(
        repo.patchCampaign({
          workspaceId,
          campaignId: campaign.id,
          actorId,
          idempotencyKey: "40000000-0000-4000-8000-000000000003",
          expectedVersion: 3,
          requestDigest: {
            expectedVersion: 3,
            patch: { currentStep: 2 },
          },
          resolveAudience,
          patch: { currentStep: 2 },
        }),
      ).rejects.toMatchObject({ code: "INVALID_INPUT" });
      const fiveAngles = savedAngles.slice(0, 5).map((angle) => angle!.id);
      const progressed = await repo.patchCampaign({
        workspaceId,
        campaignId: campaign.id,
        actorId,
        idempotencyKey: "40000000-0000-4000-8000-000000000004",
        expectedVersion: 3,
        requestDigest: {
          expectedVersion: 3,
          patch: { angleIds: fiveAngles, currentStep: 2 },
        },
        resolveAudience,
        patch: { angleIds: fiveAngles, currentStep: 2 },
      });
      expect(progressed).toMatchObject({ current_step: 2, version: 4 });
      const replay = await repo.patchCampaign({
        workspaceId,
        campaignId: campaign.id,
        actorId,
        idempotencyKey: "40000000-0000-4000-8000-000000000004",
        expectedVersion: 3,
        requestDigest: {
          expectedVersion: 3,
          patch: { angleIds: fiveAngles, currentStep: 2 },
        },
        resolveAudience: async () => {
          throw new Error("replay must precede current audience lookup");
        },
        patch: { angleIds: fiveAngles, currentStep: 2 },
      });
      expect(replay).toEqual(progressed);
      const preserved = await repo.patchCampaign({
        workspaceId,
        campaignId: campaign.id,
        actorId,
        idempotencyKey: "40000000-0000-4000-8000-000000000005",
        expectedVersion: 4,
        requestDigest: {
          expectedVersion: 4,
          patch: { channel: "organic" },
        },
        resolveAudience,
        patch: { channel: "organic" },
      });
      expect(preserved.audience_snapshot).toEqual({
        label: "Audience",
        version: 1,
      });
      expect(await repo.getCampaignDetails(workspaceId, campaign.id)).toMatchObject({
        angleIds: fiveAngles,
      });
      await db.exec("BEGIN");
      try {
        await expect(
          repo.patchCampaign({
            workspaceId,
            campaignId: campaign.id,
            actorId,
            idempotencyKey: "40000000-0000-4000-8000-000000000007",
            expectedVersion: 5,
            requestDigest: {
              expectedVersion: 5,
              patch: { angleIds: fiveAngles },
            },
            resolveAudience,
            onApplied: async () => {
              throw new Error("audit write failed");
            },
            patch: { angleIds: fiveAngles },
          }),
        ).rejects.toThrow("audit write failed");
      } finally {
        await db.exec("ROLLBACK");
      }
      expect(await repo.getCampaignDetails(workspaceId, campaign.id)).toMatchObject({
        version: 5,
        angleIds: fiveAngles,
      });
      const anotherAudience = "60000000-0000-4000-8000-000000000002";
      const reset = await repo.patchCampaign({
        workspaceId,
        campaignId: campaign.id,
        actorId,
        idempotencyKey: "40000000-0000-4000-8000-000000000006",
        expectedVersion: 5,
        requestDigest: {
          expectedVersion: 5,
          patch: { audienceId: anotherAudience },
        },
        resolveAudience: async (id) => ({
          id,
          name: "Another Audience",
          version: 3,
        }),
        patch: { audienceId: anotherAudience },
      });
      expect(reset).toMatchObject({
        audience_id: anotherAudience,
        audience_snapshot: { label: "Another Audience", version: 3 },
        current_step: 1,
      });
      expect(await repo.getCampaignDetails(workspaceId, campaign.id)).toMatchObject({
        angleIds: [],
      });
    } finally {
      await db.close();
    }
  });
});

describe("Planning brief reads", () => {
  it("returns only workspace-owned current briefs in the review queue", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        await readFile(`${process.cwd()}/drizzle/0005_planning.sql`, "utf8"),
      );
      const workspaceId = "10000000-0000-4000-8000-000000000011";
      const otherWorkspaceId = "10000000-0000-4000-8000-000000000012";
      const actorId = "20000000-0000-4000-8000-000000000011";
      const repo = new PlanningPostgresRepository({
        async query<T>(statement: string, parameters: readonly unknown[] = []) {
          const result = await db.query(statement, [...parameters]);
          return { rows: result.rows as T[], rowCount: result.affectedRows };
        },
      });
      const campaign = await repo.createCampaign({
        workspaceId,
        actorId,
        idempotencyKey: "40000000-0000-4000-8000-000000000011",
      });
      const otherCampaign = await repo.createCampaign({
        workspaceId: otherWorkspaceId,
        actorId,
        idempotencyKey: "40000000-0000-4000-8000-000000000012",
      });
      const briefId = "50000000-0000-4000-8000-000000000011";
      const otherBriefId = "50000000-0000-4000-8000-000000000012";
      const snapshot = {
        schemaVersion: 1,
        objective: { text: "Test objective", version: 1 },
        audience: {
          id: "60000000-0000-4000-8000-000000000011",
          label: "Test audience",
          version: 1,
        },
        angles: [],
        accounts: [],
        channel: "organic",
        format: "mix",
        pace: "daily",
        spokenCaptions: false,
      };
      await db.query(
        `INSERT INTO planning_briefs
          (id,workspace_id,campaign_id,revision,source_campaign_version,snapshot,created_by)
         VALUES ($1,$2,$3,1,1,$4::jsonb,$5),($6,$7,$8,1,1,$4::jsonb,$5)`,
        [
          briefId,
          workspaceId,
          campaign.id,
          JSON.stringify(snapshot),
          actorId,
          otherBriefId,
          otherWorkspaceId,
          otherCampaign.id,
        ],
      );
      await db.query(
        `UPDATE planning_campaigns SET state='review',review_brief_id=$2,
            audience_id='60000000-0000-4000-8000-000000000011',objective_text='Test objective',
            channel='organic',format='mix',pace='daily',spoken_captions=false
          WHERE workspace_id=$1 AND id=$3`,
        [workspaceId, briefId, campaign.id],
      );
      await db.query(
        `UPDATE planning_campaigns SET state='review',review_brief_id=$2,
            audience_id='60000000-0000-4000-8000-000000000012',objective_text='Test objective',
            channel='organic',format='mix',pace='daily',spoken_captions=false
          WHERE workspace_id=$1 AND id=$3`,
        [otherWorkspaceId, otherBriefId, otherCampaign.id],
      );

      const brief = await repo.getBrief(workspaceId, briefId);
      expect(brief).toMatchObject({
        id: briefId,
        campaignId: campaign.id,
        snapshot,
      });
      expect(
        await repo.getCampaignBrief(workspaceId, campaign.id),
      ).toMatchObject({
        id: briefId,
        campaignId: campaign.id,
      });
      expect(await repo.listReviewQueue(workspaceId)).toMatchObject([
        { id: briefId, campaignId: campaign.id },
      ]);
      expect(await repo.getBrief(workspaceId, otherBriefId)).toBeNull();
      expect(await repo.listReviewQueue(workspaceId)).toHaveLength(1);
    } finally {
      await db.close();
    }
  });
});
