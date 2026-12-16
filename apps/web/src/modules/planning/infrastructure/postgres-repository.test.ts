import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import type { BrandConsumerSnapshotV2 } from "@/modules/brand/domain/consumer-snapshot";
import { setupPgliteTestPool } from "@/test/pglite-pool";
import { createCampaignReviewService } from "../application/campaign-review";
import { PlanningError } from "../domain/contracts";
import type { BriefSnapshot } from "../domain/model";
import { createPlanningSqlConnection } from "./planning-sql-connection";
import { PlanningPostgresRepository } from "./postgres-repository";

const databases = setupPgliteTestPool();

// Empty sidecar shape for legacy Planning-only fixtures; canonical0024 guards
// and populated consumer behavior are verified separately in the native suite.
async function applyResearchUseFixture(db: PGlite) {
  await db.exec(`CREATE TABLE IF NOT EXISTS intelligence_workspace_state(workspace_id uuid PRIMARY KEY,generation integer NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS planning_campaign_research_uses(workspace_id uuid,campaign_id uuid,version integer,is_current boolean,state text,source_generation integer,invalidated_generation integer);`);
}

async function applyPlanningSchema(db: PGlite) {
  await db.exec("SET TIME ZONE 'UTC'");
  await db.exec(
    await readFile(`${process.cwd()}/drizzle/0005_planning.sql`, "utf8"),
  );
  await applyResearchUseFixture(db);
  await db.exec(`
    ALTER TABLE planning_briefs
      ADD COLUMN brand_snapshot jsonb,
      ADD COLUMN brand_snapshot_hash varchar(64),
      ADD COLUMN brand_knowledge_revision integer;
    ALTER TABLE planning_requests
      ADD COLUMN pilot_protocol text,
      ADD COLUMN pilot_operation_id uuid,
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
    const db = await databases.acquire();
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
      databases.release(db);
    }
  });

  it("commits a campaign brief and replays the frozen snapshot after a lost response", async () => {
    const db = await databases.acquire();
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
        lockResearchPrefix: vi.fn(async () => {}),
        prepareResearchReview: vi.fn(async () => ({
          researchEpoch: 0,
          selectedUseVersion: null,
        })),
        persistResearchReview: vi.fn(async () => {}),
        verifyResearchReview: vi.fn(async () => true),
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
      databases.release(db);
    }
  });

  it("persists initial writes, exact replays original results, rejects key reuse and rolls back", async () => {
    const db = await databases.acquire();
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
      databases.release(db);
    }
  });

  it("records a Guido cancellation without ending an unresolved request", async () => {
    const embedded = await databases.acquire();
    try {
      await applyPlanningSchema(embedded);
      const workspaceId = randomUUID();
      const actorId = randomUUID();
      const requestId = randomUUID();
      const operationId = randomUUID();
      const idempotencyKey = randomUUID();
      await embedded.query(
        `INSERT INTO planning_requests
           (id,workspace_id,actor_id,created_by,kind,state,input,input_hash,error_code,pilot_protocol,pilot_operation_id)
         VALUES ($1,$2,$3,$3,'chat','failed','{}'::jsonb,$4,'OUTCOME_UNKNOWN','pilot_planning_relay_v1',$5)`,
        [requestId, workspaceId, actorId, "a".repeat(64), operationId],
      );
      const db = drizzle(embedded);
      const recordPilotCancellation = vi.fn(async (_operationId: string) => {});
      const execute = () =>
        db.transaction(async (tx) => {
          const repo = new PlanningPostgresRepository(
            createPlanningSqlConnection((statement) => tx.execute(statement)),
          );
          return repo.cancelRequest({
            workspaceId,
            actorId,
            requestId,
            idempotencyKey,
            recordPilotCancellation,
          });
        });
      const first = await execute();
      expect(first).toMatchObject({
        changed: true,
        request: {
          state: "failed",
          errorCode: "OUTCOME_UNKNOWN",
          cancellationPending: true,
          canCancel: false,
          canRetry: false,
        },
      });
      const replay = await execute();
      expect(replay.changed).toBe(false);
      expect(replay.request).toEqual(JSON.parse(JSON.stringify(first.request)));
      expect(recordPilotCancellation).toHaveBeenCalledExactlyOnceWith(
        operationId,
      );
      const receipt = await embedded.query(
        "SELECT expires_at='infinity'::timestamptz AS permanent FROM planning_idempotency WHERE key=$1",
        [idempotencyKey],
      );
      expect(receipt.rows).toEqual([{ permanent: true }]);
    } finally {
      databases.release(embedded);
    }
  });

  it("preserves JSON receipt objects through the production Drizzle SQL adapter", async () => {
    const db = await databases.acquire();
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
      databases.release(db);
    }
  });

  it("persists manual angles, paginates at exact timestamp precision, and gates campaign progression", async () => {
    const db = await databases.acquire();
    try {
      await db.exec("SET TIME ZONE 'UTC'");
      await db.exec(
        await readFile(`${process.cwd()}/drizzle/0005_planning.sql`, "utf8"),
      );
      await applyResearchUseFixture(db);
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
        [
          savedAngles[0]!.id,
          savedAngles[1]!.id,
          savedAngles.map((angle) => angle!.id),
        ],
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
      expect(
        await repo.getCampaignDetails(workspaceId, campaign.id),
      ).toMatchObject({
        angleIds: fiveAngles,
      });
      await db.exec("BEGIN");
      try {
        await db.exec("SET TIME ZONE 'UTC'");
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
      expect(
        await repo.getCampaignDetails(workspaceId, campaign.id),
      ).toMatchObject({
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
      expect(
        await repo.getCampaignDetails(workspaceId, campaign.id),
      ).toMatchObject({
        angleIds: [],
      });
    } finally {
      databases.release(db);
    }
  });
});

describe("Planning campaign organic account references", () => {
  it("validates changed sets, preserves retained versions, and bypasses owner reads on replay or partial saves", async () => {
    const db = await databases.acquire();
    try {
      await db.exec("SET TIME ZONE 'UTC'");
      await db.exec(
        await readFile(`${process.cwd()}/drizzle/0005_planning.sql`, "utf8"),
      );
      await applyResearchUseFixture(db);
      const workspaceId = "10000000-0000-4000-8000-000000000021";
      const actorId = "20000000-0000-4000-8000-000000000021";
      const repo = new PlanningPostgresRepository({
        async query<T>(statement: string, parameters: readonly unknown[] = []) {
          const result = await db.query(statement, [...parameters]);
          return { rows: result.rows as T[], rowCount: result.affectedRows };
        },
      });
      const campaign = await repo.createCampaign({
        workspaceId,
        actorId,
        idempotencyKey: "30000000-0000-4000-8000-000000000021",
      });
      const accountA = "40000000-0000-4000-8000-000000000021";
      const accountB = "40000000-0000-4000-8000-000000000022";
      const selected = [
        { kind: "organic" as const, id: accountA, sourceVersion: "v-a1" },
        { kind: "organic" as const, id: accountB, sourceVersion: "v-b1" },
      ];
      const ownerAccounts = new Map([
        [accountA, { version: "v-a1", connected: true, usable: true }],
        [accountB, { version: "v-b1", connected: true, usable: true }],
      ]);
      let resolverCalls = 0;
      let appliedCalls = 0;
      const resolveOrganicAccounts = async (
        references: Array<{
          kind: "organic" | "paid";
          id: string;
          sourceVersion: string;
        }>,
      ) => {
        resolverCalls += 1;
        for (const reference of references) {
          const owner = ownerAccounts.get(reference.id);
          if (!owner)
            throw new PlanningError("INVALID_INPUT", "Missing account.", 422);
          if (owner.version !== reference.sourceVersion)
            throw new PlanningError("VERSION_CONFLICT", "Stale account.", 409);
          if (!owner.connected || !owner.usable)
            throw new PlanningError("INVALID_INPUT", "Unready account.", 422);
        }
      };
      const requestDigest = (
        expectedVersion: number,
        refs: typeof selected,
      ) => ({
        expectedVersion,
        patch: { accountRefs: refs },
      });
      const first = await repo.patchCampaign({
        workspaceId,
        campaignId: campaign.id,
        actorId,
        expectedVersion: 1,
        idempotencyKey: "50000000-0000-4000-8000-000000000021",
        requestDigest: requestDigest(1, selected),
        resolveOrganicAccounts,
        onApplied: async () => {
          appliedCalls += 1;
        },
        patch: { accountRefs: selected },
      });
      expect(first.version).toBe(2);
      expect(resolverCalls).toBe(1);
      expect(appliedCalls).toBe(1);

      ownerAccounts.set(accountA, {
        version: "v-a2",
        connected: false,
        usable: false,
      });
      const replay = await repo.patchCampaign({
        workspaceId,
        campaignId: campaign.id,
        actorId,
        expectedVersion: 1,
        idempotencyKey: "50000000-0000-4000-8000-000000000021",
        requestDigest: requestDigest(1, selected),
        resolveOrganicAccounts: async () => {
          resolverCalls += 1;
          throw new Error("Replay must not consult changed owner state.");
        },
        onApplied: async () => {
          appliedCalls += 1;
        },
        patch: { accountRefs: selected },
      });
      expect(replay).toEqual(first);
      expect(resolverCalls).toBe(1);
      expect(appliedCalls).toBe(1);

      const reordered = [...selected].reverse();
      const retained = await repo.patchCampaign({
        workspaceId,
        campaignId: campaign.id,
        actorId,
        expectedVersion: 2,
        idempotencyKey: "50000000-0000-4000-8000-000000000022",
        requestDigest: requestDigest(2, reordered),
        resolveOrganicAccounts: async () => {
          resolverCalls += 1;
          throw new Error("An unchanged account set must not be refreshed.");
        },
        onApplied: async () => {
          appliedCalls += 1;
        },
        patch: { accountRefs: reordered },
      });
      expect(retained.version).toBe(3);
      expect(resolverCalls).toBe(1);
      expect(
        await repo.getCampaignDetails(workspaceId, campaign.id),
      ).toMatchObject({
        accountRefs: selected.map((reference) => ({
          kind: reference.kind,
          id: reference.id,
          sourceVersion: reference.sourceVersion,
        })),
      });

      const partial = await repo.patchCampaign({
        workspaceId,
        campaignId: campaign.id,
        actorId,
        expectedVersion: 3,
        idempotencyKey: "50000000-0000-4000-8000-000000000023",
        resolveOrganicAccounts: async () => {
          resolverCalls += 1;
          throw new Error(
            "An omitted accountRefs field must remain untouched.",
          );
        },
        onApplied: async () => {
          appliedCalls += 1;
        },
        patch: { channel: "organic" },
      });
      expect(partial.version).toBe(4);
      expect(resolverCalls).toBe(1);
      expect(appliedCalls).toBe(3);
      expect(
        await repo.getCampaignDetails(workspaceId, campaign.id),
      ).toMatchObject({
        accountRefs: selected.map((reference) => ({
          kind: reference.kind,
          id: reference.id,
          sourceVersion: reference.sourceVersion,
        })),
      });
    } finally {
      databases.release(db);
    }
  });

  it("rejects duplicate, stale, missing, unready, and paid references before applying", async () => {
    const db = await databases.acquire();
    try {
      await db.exec("SET TIME ZONE 'UTC'");
      await db.exec(
        await readFile(`${process.cwd()}/drizzle/0005_planning.sql`, "utf8"),
      );
      await applyResearchUseFixture(db);
      const workspaceId = "10000000-0000-4000-8000-000000000022";
      const actorId = "20000000-0000-4000-8000-000000000022";
      const repo = new PlanningPostgresRepository({
        async query<T>(statement: string, parameters: readonly unknown[] = []) {
          const result = await db.query(statement, [...parameters]);
          return { rows: result.rows as T[], rowCount: result.affectedRows };
        },
      });
      const campaign = await repo.createCampaign({
        workspaceId,
        actorId,
        idempotencyKey: "30000000-0000-4000-8000-000000000022",
      });
      const accountA = "4a000000-0000-4000-8000-000000000031";
      const accountB = "40000000-0000-4000-8000-000000000032";
      const accountC = "40000000-0000-4000-8000-000000000033";
      let resolverCalls = 0;
      const resolveOrganicAccounts = async (
        references: Array<{
          kind: "organic" | "paid";
          id: string;
          sourceVersion: string;
        }>,
      ) => {
        resolverCalls += 1;
        for (const reference of references) {
          if (reference.id === accountA)
            throw new PlanningError("VERSION_CONFLICT", "Stale account.", 409);
          if (reference.id === accountB)
            throw new PlanningError("INVALID_INPUT", "Missing account.", 422);
          if (reference.id === accountC)
            throw new PlanningError("INVALID_INPUT", "Unready account.", 422);
        }
      };
      const saveRejected = async (
        refs: Array<{
          kind: "organic" | "paid";
          id: string;
          sourceVersion: string;
        }>,
        key: string,
        expected: { code: string; status: number },
      ) => {
        await db.exec("BEGIN");
        try {
          await db.exec("SET TIME ZONE 'UTC'");
          await expect(
            repo.patchCampaign({
              workspaceId,
              campaignId: campaign.id,
              actorId,
              expectedVersion: 1,
              idempotencyKey: key,
              requestDigest: {
                expectedVersion: 1,
                patch: { accountRefs: refs },
              },
              resolveOrganicAccounts,
              patch: { accountRefs: refs },
            }),
          ).rejects.toMatchObject(expected);
        } finally {
          await db.exec("ROLLBACK");
        }
      };

      await saveRejected(
        [{ kind: "organic", id: accountA, sourceVersion: "stale" }],
        "50000000-0000-4000-8000-000000000031",
        { code: "VERSION_CONFLICT", status: 409 },
      );
      await saveRejected(
        [{ kind: "organic", id: accountB, sourceVersion: "missing" }],
        "50000000-0000-4000-8000-000000000032",
        { code: "INVALID_INPUT", status: 422 },
      );
      await saveRejected(
        [{ kind: "organic", id: accountC, sourceVersion: "unready" }],
        "50000000-0000-4000-8000-000000000033",
        { code: "INVALID_INPUT", status: 422 },
      );
      await saveRejected(
        [
          { kind: "organic", id: accountA, sourceVersion: "a" },
          {
            kind: "organic",
            id: accountA.toUpperCase(),
            sourceVersion: "a",
          },
        ],
        "50000000-0000-4000-8000-000000000034",
        { code: "INVALID_INPUT", status: 422 },
      );
      expect(accountA).not.toBe(accountA.toUpperCase());
      await saveRejected(
        [{ kind: "paid", id: accountB, sourceVersion: "paid" }],
        "50000000-0000-4000-8000-000000000035",
        { code: "DEPENDENCY_UNAVAILABLE", status: 503 },
      );
      expect(resolverCalls).toBe(3);
      expect(
        await repo.getCampaignDetails(workspaceId, campaign.id),
      ).toMatchObject({ version: 1, accountRefs: [] });
    } finally {
      databases.release(db);
    }
  });

  it("keeps omitted and empty-reference legacy request hashes unchanged", async () => {
    const db = await databases.acquire();
    try {
      await db.exec("SET TIME ZONE 'UTC'");
      await db.exec(
        await readFile(`${process.cwd()}/drizzle/0005_planning.sql`, "utf8"),
      );
      await applyResearchUseFixture(db);
      const workspaceId = "10000000-0000-4000-8000-000000000023";
      const actorId = "20000000-0000-4000-8000-000000000023";
      const repo = new PlanningPostgresRepository({
        async query<T>(statement: string, parameters: readonly unknown[] = []) {
          const result = await db.query(statement, [...parameters]);
          return { rows: result.rows as T[], rowCount: result.affectedRows };
        },
      });
      const campaign = await repo.createCampaign({
        workspaceId,
        actorId,
        idempotencyKey: "30000000-0000-4000-8000-000000000023",
      });
      let appliedCalls = 0;
      const patches = [
        { channel: "organic" as const },
        {
          accountRefs: [] as Array<{
            kind: "organic";
            id: string;
            sourceVersion: string;
          }>,
          channel: "paid" as const,
        },
      ];
      for (const [index, patch] of patches.entries()) {
        const expectedVersion = index + 1;
        const key = `60000000-0000-4000-8000-00000000002${index + 1}`;
        const expectedHash = createHash("sha256")
          .update(JSON.stringify({ expectedVersion, patch }))
          .digest("hex");
        const input = {
          workspaceId,
          campaignId: campaign.id,
          actorId,
          expectedVersion,
          idempotencyKey: key,
          onApplied: async () => {
            appliedCalls += 1;
          },
          patch,
        };
        const saved = await repo.patchCampaign(input);
        const receipt = await db.query<{ input_hash: string }>(
          "SELECT input_hash FROM planning_idempotency WHERE workspace_id=$1 AND actor_id=$2 AND key=$3",
          [workspaceId, actorId, key],
        );
        expect(receipt.rows[0]?.input_hash).toBe(expectedHash);
        expect(await repo.patchCampaign(input)).toEqual(saved);
      }
      expect(appliedCalls).toBe(2);
    } finally {
      databases.release(db);
    }
  });

  it("rolls back campaign, account joins, receipt, and audit together", async () => {
    const db = await databases.acquire();
    try {
      await db.exec("SET TIME ZONE 'UTC'");
      await db.exec(
        await readFile(`${process.cwd()}/drizzle/0005_planning.sql`, "utf8"),
      );
      await applyResearchUseFixture(db);
      await db.exec(
        "CREATE TABLE test_campaign_audit (campaign_id uuid NOT NULL)",
      );
      const workspaceId = "10000000-0000-4000-8000-000000000024";
      const actorId = "20000000-0000-4000-8000-000000000024";
      const repo = new PlanningPostgresRepository({
        async query<T>(statement: string, parameters: readonly unknown[] = []) {
          const result = await db.query(statement, [...parameters]);
          return { rows: result.rows as T[], rowCount: result.affectedRows };
        },
      });
      const campaign = await repo.createCampaign({
        workspaceId,
        actorId,
        idempotencyKey: "30000000-0000-4000-8000-000000000024",
      });
      const accountRefs = [
        {
          kind: "organic" as const,
          id: "40000000-0000-4000-8000-000000000041",
          sourceVersion: "ready-v1",
        },
      ];
      await db.exec("BEGIN");
      try {
        await db.exec("SET TIME ZONE 'UTC'");
        await expect(
          repo.patchCampaign({
            workspaceId,
            campaignId: campaign.id,
            actorId,
            expectedVersion: 1,
            idempotencyKey: "50000000-0000-4000-8000-000000000041",
            requestDigest: { expectedVersion: 1, patch: { accountRefs } },
            resolveOrganicAccounts: async () => {},
            onApplied: async (applied) => {
              await db.query(
                "INSERT INTO test_campaign_audit(campaign_id) VALUES($1)",
                [applied.id],
              );
              throw new Error("audit append failed");
            },
            patch: { accountRefs },
          }),
        ).rejects.toThrow("audit append failed");
      } finally {
        await db.exec("ROLLBACK");
      }
      expect(await repo.getCampaign(workspaceId, campaign.id)).toMatchObject({
        version: 1,
      });
      expect(
        await repo.getCampaignDetails(workspaceId, campaign.id),
      ).toMatchObject({ accountRefs: [] });
      expect(
        (
          await db.query("SELECT key FROM planning_idempotency WHERE key=$1", [
            "50000000-0000-4000-8000-000000000041",
          ])
        ).rows,
      ).toHaveLength(0);
      expect(
        (await db.query("SELECT campaign_id FROM test_campaign_audit")).rows,
      ).toHaveLength(0);
    } finally {
      databases.release(db);
    }
  });
});

describe("Planning brief reads", () => {
  it("returns only workspace-owned current briefs in the review queue", async () => {
    const db = await databases.acquire();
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
      databases.release(db);
    }
  });
});
