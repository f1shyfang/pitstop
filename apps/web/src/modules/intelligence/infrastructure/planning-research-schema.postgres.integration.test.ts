import { randomUUID } from "node:crypto";
import type { TransactionSql } from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { createPlanningCampaignAuditRecorder } from "@/modules/planning/infrastructure/audit-actions";
import { createPlanningSqlConnection } from "@/modules/planning/infrastructure/planning-sql-connection";
import { PlanningPostgresRepository } from "@/modules/planning/infrastructure/postgres-repository";
import type { AppTxExecutor } from "./drizzle-repository";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";

const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw new Error("explicit research database URL required");
const native = url ? describe : describe.skip;
type Tx = TransactionSql;
async function producers(h: ResearchFixture, preResearchMigration = false) {
  const f = await h.ownerFixture({ includePlanning: true });
  const audience = randomUUID();
  const refs = await h.db.transaction(async (tx) => {
    const e = await h.repo.createManualEvidence(
      tx as unknown as AppTxExecutor,
      f.workspaceId,
      { excerpt: "Canonical manual observation" },
    );
    const i = await h.repo.createManualInsight(
      tx as unknown as AppTxExecutor,
      f.workspaceId,
      {
        kind: "customer",
        title: "Owner interpretation",
        body: "Controlled manual citation",
        sources: [{ evidenceId: e.id, revision: 1 }],
      },
    );
    if (typeof i.id !== "string") throw new Error("missing insight id");
    await h.repo.acceptInsight(
      tx as unknown as AppTxExecutor,
      f.workspaceId,
      i.id,
      1,
    );
    return { evidence: e.id, insight: i.id };
  });
  await h.client`INSERT INTO intelligence_audiences(workspace_id,id,name,normalized_name,description,position) VALUES(${f.workspaceId},${audience},'Canonical audience',${audience},'',0)`;
  const campaign = await h.db.transaction(async (tx: AppTx) => {
    const context = await requireWorkspaceInTransaction(
      tx,
      f.owner.actor,
      f.workspaceId,
      "owner",
    );
    const connection = createPlanningSqlConnection((query) =>
      tx.execute(query),
    );
    connection.appTx = tx;
    const repository = new PlanningPostgresRepository(
      connection,
      createPlanningCampaignAuditRecorder(tx, context),
    );
    const created = await repository.createCampaign({
      workspaceId: f.workspaceId,
      actorId: f.actor.userId,
      idempotencyKey: randomUUID(),
    });
    if (preResearchMigration) {
      // Canonical30 has no research-use table for the candidate patch adapter.
      // Seed only historical audience metadata after genuine capacity admission.
      const result = await connection.query<{ id: string; version: number }>(
        `UPDATE planning_campaigns SET audience_id=$3,audience_snapshot=$4::text::jsonb,
         version=version+1 WHERE workspace_id=$1 AND id=$2 RETURNING id,version`,
        [
          f.workspaceId,
          created.id,
          audience,
          JSON.stringify({ label: "Canonical audience", version: 1 }),
        ],
      );
      if (!result.rows[0]) throw new Error("Historical campaign missing");
      return result.rows[0];
    }
    return repository.patchCampaign({
      workspaceId: f.workspaceId,
      actorId: f.actor.userId,
      campaignId: created.id,
      expectedVersion: created.version,
      idempotencyKey: randomUUID(),
      resolveAudience: async (id) =>
        (
          await h.repo.getAudience(
            tx as unknown as AppTxExecutor,
            f.workspaceId,
            id,
          )
        ).item,
      patch: { audienceId: audience },
    });
  });
  return {
    ...f,
    ...refs,
    audience,
    campaign: campaign.id,
    campaignVersion: campaign.version,
  };
}
type Producer = Awaited<ReturnType<typeof producers>>;
async function opportunity(tx: Tx, f: Producer) {
  const id = randomUUID();
  await tx`SELECT planning_research_lock_prefix(${f.workspaceId}::uuid)`;
  await tx`INSERT INTO intelligence_audience_opportunities(workspace_id,id,audience_id,audience_version,insight_id,insight_version,created_by,updated_by) VALUES(${f.workspaceId},${id},${f.audience},1,${f.insight},2,${f.actor.userId},${f.actor.userId})`;
  return id;
}
async function useAndReview(tx: Tx, f: Producer) {
  const id = await opportunity(tx, f),
    brief = randomUUID();
  await tx`UPDATE planning_campaigns SET research_epoch=research_epoch+1,version=version+1 WHERE workspace_id=${f.workspaceId} AND id=${f.campaign}`;
  await tx`INSERT INTO planning_campaign_research_uses(workspace_id,campaign_id,version,opportunity_id,opportunity_version,insight_id,insight_version,audience_id,audience_version,source_generation,linked_by) VALUES(${f.workspaceId},${f.campaign},1,${id},1,${f.insight},2,${f.audience},1,1,${f.actor.userId})`;
  await tx`INSERT INTO planning_campaign_research_use_sources(workspace_id,campaign_id,use_version,evidence_id,revision) VALUES(${f.workspaceId},${f.campaign},1,${f.evidence},1)`;
  await tx`INSERT INTO planning_briefs(workspace_id,id,campaign_id,revision,source_campaign_version,snapshot,created_by) VALUES(${f.workspaceId},${brief},${f.campaign},1,${f.campaignVersion + 1},'{}',${f.actor.userId})`;
  await tx`INSERT INTO planning_campaign_research_review_bindings(workspace_id,brief_id,campaign_id,selected_use_version,research_epoch) VALUES(${f.workspaceId},${brief},${f.campaign},1,1)`;
  return { opportunity: id, brief };
}

native("Planning canonical30 to31 upgrade", () => {
  it("migrates actual populated30 history and reruns with explicit legacy markers", async () => {
    if (!url) throw new Error("explicit database URL required");
    const h = await openResearchFixture(url, 30);
    try {
      const f = await producers(h, true),
        brief = randomUUID();
      await h.client`INSERT INTO planning_briefs(workspace_id,id,campaign_id,revision,source_campaign_version,snapshot,created_by) VALUES(${f.workspaceId},${brief},${f.campaign},1,${f.campaignVersion},'{}',${f.actor.userId})`;
      for (const kind of [
        "evidence",
        "insight",
        "both",
        "none",
        "ack",
      ] as const) {
        await h.client`INSERT INTO intelligence_invalidation_outbox(workspace_id,generation,event_type,evidence_id,insight_id,destination,acknowledged_at,consumer_receipt_id,consumer_generation) VALUES(${f.workspaceId},1,'corrected',${["evidence", "both", "ack"].includes(kind) ? f.evidence : null},${["insight", "both"].includes(kind) ? f.insight : null},'planning',${kind === "ack" ? new Date().toISOString() : null},${kind === "ack" ? "historical-non-UUID-receipt" : null},${kind === "ack" ? 1 : null})`;
      }
      const before =
        await h.client`SELECT to_jsonb(o) AS row FROM intelligence_invalidation_outbox o WHERE workspace_id=${f.workspaceId} ORDER BY id`;
      await h.upgrade(31);
      const after =
        await h.client`SELECT to_jsonb(o)-ARRAY['event_protocol','audience_id','opportunity_id'] AS row FROM intelligence_invalidation_outbox o WHERE workspace_id=${f.workspaceId} ORDER BY id`;
      expect([...after]).toEqual([...before]);
      const protocols =
        await h.client`SELECT DISTINCT event_protocol FROM intelligence_invalidation_outbox WHERE workspace_id=${f.workspaceId}`;
      expect([...protocols]).toEqual([{ event_protocol: "legacy" }]);
      const [binding] =
        await h.client`SELECT selected_use_version,research_epoch FROM planning_campaign_research_review_bindings WHERE workspace_id=${f.workspaceId} AND brief_id=${brief}`;
      expect(binding).toEqual({
        selected_use_version: null,
        research_epoch: 0,
      });
      await h.client`UPDATE intelligence_invalidation_outbox SET attempts=attempts+1 WHERE workspace_id=${f.workspaceId} AND consumer_receipt_id='historical-non-UUID-receipt'`;
      const [migrations] = await h.client.unsafe(
        `SELECT count(*)::int AS n FROM "${h.namespace}".__drizzle_migrations`,
      );
      expect(migrations.n).toBe(31);
      const beforeTail =
        await h.client`SELECT to_jsonb(o) AS row FROM intelligence_invalidation_outbox o WHERE workspace_id=${f.workspaceId} ORDER BY id`;
      await h.upgrade();
      expect(
        await h.client`SELECT to_jsonb(o) AS row FROM intelligence_invalidation_outbox o WHERE workspace_id=${f.workspaceId} ORDER BY id`,
      ).toEqual(beforeTail);
      const [completeHistory] = await h.client.unsafe(
        `SELECT count(*)::int AS n FROM "${h.namespace}".__drizzle_migrations`,
      );
      expect(completeHistory.n).toBe(h.registeredMigrationEntryCount);
    } finally {
      await h.close();
    }
  }, 120000);
});
native("Planning fresh proof mutation guards", () => {
  let h: ResearchFixture;
  beforeAll(async () => {
    if (!url) throw new Error("explicit database URL required");
    h = await openResearchFixture(url);
  }, 120000);
  afterAll(async () => {
    if (h) await h.close();
  });
  it("accepts real canonical current source opportunity/use/review then permits historical erasure", async () => {
    const f = await producers(h);
    await h.client.begin(async (tx) => {
      await useAndReview(tx as Tx, f);
    });
    await h.client`UPDATE intelligence_evidence_revisions SET excerpt=NULL WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidence}`;
    const [row] =
      await h.client`SELECT excerpt FROM intelligence_evidence_revisions WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidence}`;
    expect(row.excerpt).toBeNull();
  });
  for (const excerpt of [null, "", "\u00a0", "\ufeff"] as const) {
    it(`rejects fresh proof after earlyflush content erase ${JSON.stringify(excerpt)}`, async () => {
      const f = await producers(h);
      await expect(
        h.client.begin(async (tx) => {
          await useAndReview(tx as Tx, f);
          await tx`SET CONSTRAINTS ALL IMMEDIATE`;
          await tx`UPDATE intelligence_evidence_revisions SET excerpt=${excerpt} WHERE workspace_id=${f.workspaceId} AND evidence_id=${f.evidence}`;
        }),
      ).rejects.toMatchObject({ code: "23514" });
    });
  }
  it("rejects fresh proof after earlyflush head provenance mismatch", async () => {
    const f = await producers(h);
    await expect(
      h.client.begin(async (tx) => {
        await useAndReview(tx as Tx, f);
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        await tx`UPDATE intelligence_evidence SET origin='provider' WHERE workspace_id=${f.workspaceId} AND id=${f.evidence}`;
      }),
    ).rejects.toMatchObject({ code: "23514" });
  });
  it("rejects earlyflush citation TRUNCATE", async () => {
    const f = await producers(h);
    await expect(
      h.client.begin(async (tx) => {
        await useAndReview(tx as Tx, f);
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        await tx`TRUNCATE intelligence_insight_sources`;
      }),
    ).rejects.toMatchObject({ code: "55000" });
  });
  it("rejects earlyflush workspace-state TRUNCATE", async () => {
    const f = await producers(h);
    await expect(
      h.client.begin(async (tx) => {
        await useAndReview(tx as Tx, f);
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        await tx`TRUNCATE intelligence_workspace_state`;
      }),
    ).rejects.toMatchObject({ code: "55000" });
  });
  it("rejects earlyflush crossworkspace citation relocation", async () => {
    const f = await producers(h),
      other = await producers(h);
    await h.client`DELETE FROM intelligence_insight_sources WHERE workspace_id=${other.workspaceId} AND insight_id=${other.insight}`;
    await expect(
      h.client.begin(async (tx) => {
        await useAndReview(tx as Tx, f);
        await tx`SET CONSTRAINTS ALL IMMEDIATE`;
        await tx`UPDATE intelligence_insight_sources SET workspace_id=${other.workspaceId},insight_id=${other.insight},evidence_id=${other.evidence} WHERE workspace_id=${f.workspaceId} AND insight_id=${f.insight}`;
      }),
    ).rejects.toMatchObject({ code: "55000" });
  });
});
