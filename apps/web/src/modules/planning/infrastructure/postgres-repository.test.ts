import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import type { BrandConsumerSnapshotV2 } from "@/modules/brand/domain/consumer-snapshot";
import { createCampaignReviewService } from "../application/campaign-review";
import type { BriefSnapshot } from "../domain/model";
import { createPlanningSqlConnection } from "./planning-sql-connection";
import { PlanningPostgresRepository } from "./postgres-repository";

async function applyPlanningSchema(db: PGlite) {
  await db.exec(
    await readFile(`${process.cwd()}/drizzle/0005_planning.sql`, "utf8"),
  );
  await db.exec(`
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
    ALTER TABLE planning_briefs ADD CONSTRAINT planning_briefs_brand_snapshot_identity
      CHECK ((brand_snapshot IS NULL AND brand_snapshot_hash IS NULL AND brand_knowledge_revision IS NULL)
        OR (brand_snapshot IS NOT NULL AND brand_snapshot_hash IS NOT NULL AND brand_knowledge_revision IS NOT NULL
          AND brand_snapshot_hash ~ '^[0-9a-f]{64}$' AND brand_knowledge_revision >= 0));
    ALTER TABLE planning_requests ADD CONSTRAINT planning_requests_brand_snapshot_identity
      CHECK ((brand_snapshot IS NULL AND brand_snapshot_hash IS NULL AND brand_knowledge_revision IS NULL)
        OR (brand_snapshot IS NOT NULL AND brand_snapshot_hash IS NOT NULL AND brand_knowledge_revision IS NOT NULL
          AND brand_snapshot_hash ~ '^[0-9a-f]{64}$' AND brand_knowledge_revision >= 0));
    ALTER TABLE planning_request_attempts ADD CONSTRAINT planning_attempt_brand_snapshot_identity
      CHECK ((brand_snapshot IS NULL AND brand_snapshot_hash IS NULL AND brand_knowledge_revision IS NULL)
        OR (brand_snapshot IS NOT NULL AND brand_snapshot_hash IS NOT NULL AND brand_knowledge_revision IS NOT NULL
          AND brand_snapshot_hash ~ '^[0-9a-f]{64}$' AND brand_knowledge_revision >= 0));
  `);
}

describe("PlanningPostgresRepository with embedded PostgreSQL", () => {
  it("replays a campaign review by stable command identity without snapshot recapture", async () => {
    const db = new PGlite();
    try {
      await applyPlanningSchema(db);
      const workspaceId = "10000000-0000-4000-8000-000000000001";
      const actorId = "20000000-0000-4000-8000-000000000001";
      const campaignId = "30000000-0000-4000-8000-000000000001";
      const key = "40000000-0000-4000-8000-000000000001";
      const brandReference = {
        kind: "current" as const,
        expectedKnowledgeRevision: 4,
      };
      const digest = createHash("sha256")
        .update(JSON.stringify({ expectedVersion: 7, brandReference }))
        .digest("hex");
      const saved = {
        campaign: { id: campaignId, state: "review", version: 8 },
        briefId: "50000000-0000-4000-8000-000000000001",
      };
      await db.query(
        `INSERT INTO planning_idempotency(workspace_id,actor_id,operation,key,input_hash,result,expires_at)
         VALUES($1,$2,$3,$4,$5,$6::text::jsonb,now()+interval '1 hour')`,
        [
          workspaceId,
          actorId,
          `campaign.${campaignId}.review`,
          key,
          digest,
          JSON.stringify(saved),
        ],
      );
      const repo = new PlanningPostgresRepository({
        async query<T>(statement: string, parameters: readonly unknown[] = []) {
          const result = await db.query(statement, [...parameters]);
          return { rows: result.rows as T[], rowCount: result.affectedRows };
        },
      });
      await expect(
        repo.replayCampaignReview({
          workspaceId,
          campaignId,
          actorId,
          expectedVersion: 7,
          idempotencyKey: key,
          brandReference,
        }),
      ).resolves.toEqual(saved);
      await expect(
        repo.replayCampaignReview({
          workspaceId,
          campaignId,
          actorId,
          expectedVersion: 7,
          idempotencyKey: key,
          brandReference: {
            kind: "current",
            expectedKnowledgeRevision: 5,
          },
        }),
      ).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    } finally {
      await db.close();
    }
  });

  it("commits a campaign brief and replays the frozen snapshot after a lost response", async () => {
    const db = new PGlite();
    try {
      await applyPlanningSchema(db);
      const workspaceId = "10000000-0000-4000-8000-000000000001";
      const actorId = "20000000-0000-4000-8000-000000000001";
      const repo = new PlanningPostgresRepository({
        async query<T>(statement: string, parameters: readonly unknown[] = []) {
          const result = await db.query(statement, [...parameters]);
          return { rows: result.rows as T[], rowCount: result.affectedRows };
        },
      });
      const campaign = await repo.createCampaign({
        workspaceId,
        actorId,
        idempotencyKey: "30000000-0000-4000-8000-000000000001",
      });
      const audienceId = "40000000-0000-4000-8000-000000000001";
      await db.query(
        `UPDATE planning_campaigns SET audience_id=$3,objective_text=$4,objective_version=1,
            channel='organic',format='video',pace='daily',spoken_captions=false
          WHERE workspace_id=$1 AND id=$2`,
        [workspaceId, campaign.id, audienceId, "Grow local awareness"],
      );
      const angleIds = Array.from(
        { length: 5 },
        (_, index) => `50000000-0000-4000-8000-00000000000${index + 1}`,
      );
      for (const [position, angleId] of angleIds.entries()) {
        await db.query(
          `INSERT INTO planning_angles(id,workspace_id,audience_id,name,description,normalized_name,provenance,created_by)
           VALUES($1,$2,$3,$4,$5,$6,'manual',$7)`,
          [
            angleId,
            workspaceId,
            audienceId,
            `Angle ${position + 1}`,
            `Description ${position + 1}`,
            `angle ${position + 1}`,
            actorId,
          ],
        );
        await db.query(
          `INSERT INTO planning_campaign_angles(workspace_id,campaign_id,angle_id,position)
           VALUES($1,$2,$3,$4)`,
          [workspaceId, campaign.id, angleId, position],
        );
      }
      const briefSnapshot: BriefSnapshot = {
        schemaVersion: 1,
        objective: { text: "Grow local awareness", version: 1 },
        audience: { id: audienceId, label: "Local founders", version: 4 },
        angles: angleIds.map((id, index) => ({
          id,
          name: `Angle ${index + 1}`,
          description: `Description ${index + 1}`,
          provenance: "manual",
        })),
        accounts: [
          {
            kind: "organic",
            id: "60000000-0000-4000-8000-000000000001",
            sourceVersion: "provider-version-7",
          },
        ],
        channel: "organic",
        format: "video",
        pace: "daily",
        spokenCaptions: false,
      };
      const captured = {
        schemaVersion: 2,
        workspaceId,
        knowledgeRevision: 0,
        capturedAt: "2026-10-26T12:00:00.000Z",
        timezone: "UTC",
        timezoneSource: "utc-fallback",
        facts: { website: null, fields: {} },
        rules: [],
        promotion: null,
        sellingMode: "service",
        selectedMode: { mode: "service", description: null },
        pronunciation: { text: null, confirmed: false, audio: null },
        media: { completeness: "complete", assets: [] },
        contentHash: "d".repeat(64),
      } as BrandConsumerSnapshotV2;
      const captureBrandSnapshot = vi.fn(async () => captured);
      const service = createCampaignReviewService({
        createVerifiedSnapshot: vi.fn(async () => briefSnapshot),
        verifyApproval: vi.fn(async () => "allowed" as const),
        captureBrandSnapshot,
      });
      const command = {
        tx: {},
        repository: repo,
        scope: { workspaceId, actorId },
        campaignId: campaign.id,
        expectedVersion: 1,
        idempotencyKey: "70000000-0000-4000-8000-000000000001",
        brandRef: { kind: "current" as const, expectedKnowledgeRevision: 0 },
        authorizedWorkspace: {} as never,
      };
      const first = await service.submitReview(command);
      const replay = await service.submitReview({
        ...command,
        authorizedWorkspace: {} as never,
      });
      expect(replay).toEqual(first);
      expect(captureBrandSnapshot).toHaveBeenCalledOnce();
      const stored = await db.query<{
        captured_at: string;
        brand_knowledge_revision: number;
      }>(
        `SELECT brand_snapshot->>'capturedAt' AS captured_at,brand_knowledge_revision
           FROM planning_briefs WHERE workspace_id=$1 AND campaign_id=$2`,
        [workspaceId, campaign.id],
      );
      expect(stored.rows).toEqual([
        {
          captured_at: "2026-10-26T12:00:00.000Z",
          brand_knowledge_revision: 0,
        },
      ]);
    } finally {
      await db.close();
    }
  });

  it("persists initial writes, exact replays original results, rejects key reuse and rolls back", async () => {
    const db = new PGlite();
    try {
      await applyPlanningSchema(db);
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
      await expect(
        db.query(
          `INSERT INTO planning_briefs(workspace_id,campaign_id,revision,source_campaign_version,snapshot,created_by,brand_snapshot)
           VALUES($1,$2,1,1,'{}'::jsonb,$3,'{}'::jsonb)`,
          [workspaceId, campaign.id, actorId],
        ),
      ).rejects.toThrow();
      await expect(
        db.query(
          `INSERT INTO planning_requests(workspace_id,actor_id,kind,state,input,input_hash,created_by,brand_snapshot)
           VALUES($1,$2,'chat','pending','{}'::jsonb,$3,$2,'{}'::jsonb)`,
          [workspaceId, actorId, "a".repeat(64)],
        ),
      ).rejects.toThrow();
      const partialSnapshotRequest = await db.query<{ id: string }>(
        `INSERT INTO planning_requests(workspace_id,actor_id,kind,state,input,input_hash,created_by)
         VALUES($1,$2,'chat','pending','{}'::jsonb,$3,$2) RETURNING id`,
        [workspaceId, actorId, "b".repeat(64)],
      );
      await db.query(
        `UPDATE planning_requests SET brand_snapshot='{}'::jsonb,
            brand_snapshot_hash=$2,brand_knowledge_revision=0 WHERE id=$1`,
        [partialSnapshotRequest.rows[0]?.id, "c".repeat(64)],
      );
      await expect(
        db.query(
          "UPDATE planning_requests SET brand_snapshot_hash=NULL WHERE id=$1",
          [partialSnapshotRequest.rows[0]?.id],
        ),
      ).rejects.toThrow();
      await expect(
        db.query(
          `INSERT INTO planning_request_attempts(workspace_id,request_id,ordinal,lease_token,phase,brand_snapshot)
           VALUES($1,$2,1,$3,'prepared','{}'::jsonb)`,
          [
            workspaceId,
            partialSnapshotRequest.rows[0]?.id,
            "50000000-0000-4000-8000-000000000001",
          ],
        ),
      ).rejects.toThrow();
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
      const brandSnapshot = {
        schemaVersion: 2,
        workspaceId,
        knowledgeRevision: 4,
        capturedAt: "2026-10-26T12:00:00.000Z",
        timezone: "UTC",
        timezoneSource: "utc-fallback",
        facts: { website: null, fields: {} },
        rules: [],
        promotion: null,
        sellingMode: "service",
        selectedMode: { mode: "service", description: null },
        pronunciation: { text: null, confirmed: false, audio: null },
        media: { completeness: "complete", assets: [] },
        contentHash: "b".repeat(64),
      } as BrandConsumerSnapshotV2;
      const brandReference = {
        kind: "current" as const,
        expectedKnowledgeRevision: 4,
      };
      const captureBrandSnapshot = vi.fn(async () => brandSnapshot);
      const sent = await repo.appendMessage({
        workspaceId,
        actorId,
        threadId: thread.id,
        text: "Find a campaign angle",
        intent: "campaign",
        idempotencyKey: sendKey,
        executionAvailable: false,
        brandReference,
        captureBrandSnapshot,
      });
      const sentReplay = await repo.appendMessage({
        workspaceId,
        actorId,
        threadId: thread.id,
        text: "Find a campaign angle",
        intent: "campaign",
        idempotencyKey: sendKey,
        executionAvailable: false,
        brandReference,
        captureBrandSnapshot: vi.fn(),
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
      expect(captureBrandSnapshot).toHaveBeenCalledOnce();
      const requestId = String(sent.request.id);
      const status = await repo.getRequestStatus(workspaceId, requestId);
      expect(status).toMatchObject({
        id: requestId,
        state: "unavailable",
        canRetry: true,
        canCancel: false,
        brandSnapshot,
        brandSnapshotHash: brandSnapshot.contentHash,
        brandKnowledgeRevision: brandSnapshot.knowledgeRevision,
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
      await applyPlanningSchema(db);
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
});

describe("Planning brief reads", () => {
  it("returns only workspace-owned current briefs in the review queue", async () => {
    const db = new PGlite();
    try {
      await applyPlanningSchema(db);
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
