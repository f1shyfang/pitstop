import "server-only";
import { createHash } from "node:crypto";
import { appendAudit } from "@/lib/audit";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { IntelligenceError } from "@/modules/intelligence/domain/errors";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "@/modules/intelligence/infrastructure/drizzle-repository";
import { canonicalJson, PlanningError } from "../domain/contracts";
import { ensurePlanningAuditActionsRegistered } from "./audit-actions";
import { createPlanningSqlConnection } from "./planning-sql-connection";

export type ResolvedResearchOpportunity = Readonly<{
  opportunityId: string;
  opportunityVersion: number;
  insightId: string;
  insightVersion: number;
  audienceId: string;
  audienceVersion: number;
  generation: number;
  sources: ReadonlyArray<Readonly<{ evidenceId: string; revision: number }>>;
}>;
export interface PlanningResearchResolver {
  resolveAudienceOpportunity(
    tx: AppTxExecutor,
    current: WorkspaceContext,
    input: {
      id: string;
      version: number;
      destination: "planning";
    },
  ): Promise<ResolvedResearchOpportunity>;
}
export type CampaignResearchReference = {
  campaignId: string;
  campaignVersion: number;
  researchEpoch: number;
  use: null | {
    version: number;
    opportunityId: string;
    opportunityVersion: number;
    insightId: string;
    insightVersion: number;
    audienceId: string;
    audienceVersion: number;
    state: "current" | "stale" | "revoked";
    available: boolean;
  };
};
type Selection = {
  id: string;
  version: number;
  research_epoch: number;
  audience_id: string | null;
  audience_snapshot: { version: number } | null;
  archived_at: Date | null;
  use_version: number | null;
  opportunity_id: string | null;
  opportunity_version: number | null;
  insight_id: string | null;
  insight_version: number | null;
  use_audience_id: string | null;
  audience_version: number | null;
  state: "current" | "stale" | "revoked" | null;
};
const unavailable = () =>
  new PlanningError(
    "DEPENDENCY_UNAVAILABLE",
    "Current research use is unavailable.",
    503,
  );
const connection = (tx: AppTx) =>
  createPlanningSqlConnection((statement) => tx.execute(statement));
export async function lockPlanningResearchPrefix(
  tx: AppTx,
  workspaceId: string,
) {
  const repository = new IntelligenceRepository(async () => {
    throw new Error("caller_owned_transaction_required");
  });
  await repository.lockWorkspace(workspaceId, tx as unknown as AppTxExecutor);
}
async function selection(
  tx: AppTx,
  workspaceId: string,
  campaignId: string,
  lock = false,
): Promise<Selection> {
  const result = await connection(tx).query<Selection>(
    `SELECT c.id,c.version,c.research_epoch,c.audience_id,c.audience_snapshot,c.archived_at,
    u.version AS use_version,u.opportunity_id,u.opportunity_version,u.insight_id,u.insight_version,
    u.audience_id AS use_audience_id,u.audience_version,u.state
    FROM planning_campaigns c LEFT JOIN planning_campaign_research_uses u
      ON u.workspace_id=c.workspace_id AND u.campaign_id=c.id AND u.is_current
    WHERE c.workspace_id=$1 AND c.id=$2 ${lock ? "FOR UPDATE OF c" : ""}`,
    [workspaceId, campaignId],
  );
  if (!result.rows[0])
    throw new PlanningError("NOT_FOUND", "Campaign not found.", 404);
  return result.rows[0];
}
function reference(
  row: Selection,
  available: boolean,
): CampaignResearchReference {
  return {
    campaignId: row.id,
    campaignVersion: Number(row.version),
    researchEpoch: Number(row.research_epoch),
    use:
      row.use_version === null
        ? null
        : {
            version: Number(row.use_version),
            opportunityId: row.opportunity_id!,
            opportunityVersion: Number(row.opportunity_version),
            insightId: row.insight_id!,
            insightVersion: Number(row.insight_version),
            audienceId: row.use_audience_id!,
            audienceVersion: Number(row.audience_version),
            state: row.state!,
            available,
          },
  };
}
export type ResearchReviewDraft = Readonly<{
  researchEpoch: number;
  selectedUseVersion: number | null;
}>;
export function createCampaignResearchService(
  resolver?: PlanningResearchResolver,
) {
  const drafts = new WeakMap<
    object,
    { tx: AppTx; workspaceId: string; campaignId: string }
  >();
  async function current(
    tx: AppTx,
    context: WorkspaceContext,
    campaignId: string,
    strict: boolean,
  ) {
    context = await requireWorkspaceInTransaction(
      tx,
      context.actor,
      context.workspaceId,
      "member",
    );
    await lockPlanningResearchPrefix(tx, context.workspaceId);
    const row = await selection(tx, context.workspaceId, campaignId);
    let available = row.use_version === null;
    if (
      row.use_version !== null &&
      row.state === "current" &&
      !row.archived_at
    ) {
      if (resolver) {
        try {
          const value = await resolver.resolveAudienceOpportunity(
            tx as unknown as AppTxExecutor,
            context,
            {
              id: row.opportunity_id!,
              version: Number(row.opportunity_version),
              destination: "planning",
            },
          );
          const sources = await connection(tx).query<{
            evidence_id: string;
            revision: number;
          }>(
            `SELECT evidence_id,revision FROM planning_campaign_research_use_sources WHERE workspace_id=$1 AND campaign_id=$2 AND use_version=$3 ORDER BY evidence_id,revision`,
            [context.workspaceId, campaignId, row.use_version],
          );
          available =
            value.insightId === row.insight_id &&
            value.insightVersion === Number(row.insight_version) &&
            value.audienceId === row.use_audience_id &&
            value.audienceVersion === Number(row.audience_version) &&
            row.audience_id === value.audienceId &&
            row.audience_snapshot?.version === value.audienceVersion &&
            canonicalJson(value.sources) ===
              canonicalJson(
                sources.rows.map((s) => ({
                  evidenceId: s.evidence_id,
                  revision: Number(s.revision),
                })),
              );
        } catch (error) {
          if (!(error instanceof IntelligenceError)) throw error;
          available = false;
        }
      }
    }
    if (strict && !available) throw unavailable();
    // Producer locks precede this Planning row lock. Identity+Intelligence fence prevents selection changes meanwhile.
    const locked = await selection(tx, context.workspaceId, campaignId, true);
    if (
      canonicalJson(reference(locked, available)) !==
      canonicalJson(reference(row, available))
    )
      throw unavailable();
    return { row: locked, available };
  }
  return {
    async read(tx: AppTx, context: WorkspaceContext, campaignId: string) {
      const authorized = await requireWorkspaceInTransaction(
        tx,
        context.actor,
        context.workspaceId,
        "member",
      );
      const result = await current(tx, authorized, campaignId, false);
      return reference(result.row, result.available);
    },
    async prepareReview(
      tx: AppTx,
      context: WorkspaceContext,
      campaignId: string,
    ): Promise<ResearchReviewDraft> {
      const { row } = await current(tx, context, campaignId, true);
      const draft = Object.freeze({
        researchEpoch: Number(row.research_epoch),
        selectedUseVersion:
          row.use_version === null ? null : Number(row.use_version),
      });
      drafts.set(draft, { tx, workspaceId: context.workspaceId, campaignId });
      return draft;
    },
    async persistReview(
      tx: AppTx,
      context: WorkspaceContext,
      campaignId: string,
      briefId: string,
      draft: ResearchReviewDraft,
    ) {
      const bound = drafts.get(draft);
      if (
        !bound ||
        bound.tx !== tx ||
        bound.workspaceId !== context.workspaceId ||
        bound.campaignId !== campaignId
      )
        throw unavailable();
      await connection(tx).query(
        `INSERT INTO planning_campaign_research_review_bindings(workspace_id,brief_id,campaign_id,selected_use_version,research_epoch) VALUES($1,$2,$3,$4,$5)`,
        [
          context.workspaceId,
          briefId,
          campaignId,
          draft.selectedUseVersion,
          draft.researchEpoch,
        ],
      );
      drafts.delete(draft);
    },
    async verifyReview(
      tx: AppTx,
      context: WorkspaceContext,
      campaignId: string,
      briefId: string,
    ) {
      const { row } = await current(tx, context, campaignId, true);
      const result = await connection(tx).query<{
        research_epoch: number;
        selected_use_version: number | null;
      }>(
        `SELECT research_epoch,selected_use_version FROM planning_campaign_research_review_bindings WHERE workspace_id=$1 AND campaign_id=$2 AND brief_id=$3`,
        [context.workspaceId, campaignId, briefId],
      );
      const binding = result.rows[0];
      return (
        !!binding &&
        Number(binding.research_epoch) === Number(row.research_epoch) &&
        (binding.selected_use_version === null
          ? row.use_version === null
          : Number(binding.selected_use_version) === Number(row.use_version))
      );
    },
    async change(
      tx: AppTx,
      context: WorkspaceContext,
      input: {
        campaignId: string;
        expectedCampaignVersion: number;
        idempotencyKey: string;
        opportunityId?: string;
        expectedOpportunityVersion?: number;
      },
    ) {
      ensurePlanningAuditActionsRegistered();
      const authorized = await requireWorkspaceInTransaction(
        tx,
        context.actor,
        context.workspaceId,
        "owner",
      );
      await lockPlanningResearchPrefix(tx, authorized.workspaceId);
      const db = connection(tx),
        operation = "campaign.research.change";
      const inputHash = createHash("sha256")
        .update(canonicalJson(input))
        .digest("hex");
      // Read-only replay precedes producer resolution but never returns a cached currentness assertion.
      const prior = await db.query<{ input_hash: string; result: unknown }>(
        `SELECT input_hash,result FROM planning_idempotency WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND key=$4 AND expires_at>now()`,
        [
          authorized.workspaceId,
          authorized.actor.userId,
          operation,
          input.idempotencyKey,
        ],
      );
      if (prior.rows[0]) {
        if (prior.rows[0].input_hash !== inputHash)
          throw new PlanningError(
            "IDEMPOTENCY_CONFLICT",
            "This key was used for a different research change.",
            409,
          );
        if (!prior.rows[0].result) throw unavailable();
        const result = await current(tx, authorized, input.campaignId, false);
        return reference(result.row, result.available);
      }
      let resolved: ResolvedResearchOpportunity | null = null;
      if (input.opportunityId) {
        if (!resolver || !input.expectedOpportunityVersion) throw unavailable();
        resolved = await resolver.resolveAudienceOpportunity(
          tx as unknown as AppTxExecutor,
          authorized,
          {
            id: input.opportunityId,
            version: input.expectedOpportunityVersion,
            destination: "planning",
          },
        );
      }
      const row = await selection(
        tx,
        authorized.workspaceId,
        input.campaignId,
        true,
      );
      if (
        row.archived_at ||
        Number(row.version) !== input.expectedCampaignVersion
      )
        throw new PlanningError(
          "VERSION_CONFLICT",
          "Campaign changed. Reload before linking research.",
          409,
        );
      if (
        resolved &&
        (row.audience_id !== resolved.audienceId ||
          row.audience_snapshot?.version !== resolved.audienceVersion)
      )
        throw new PlanningError(
          "VERSION_CONFLICT",
          "Campaign audience does not match current research.",
          409,
        );
      await db.query(
        `INSERT INTO planning_idempotency(workspace_id,actor_id,operation,key,input_hash,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '24 hours') ON CONFLICT(workspace_id,actor_id,operation,key) DO UPDATE SET input_hash=EXCLUDED.input_hash,result=NULL,created_at=now(),expires_at=EXCLUDED.expires_at WHERE planning_idempotency.expires_at<=now()`,
        [
          authorized.workspaceId,
          authorized.actor.userId,
          operation,
          input.idempotencyKey,
          inputHash,
        ],
      );
      const epoch = Number(row.research_epoch) + 1;
      await db.query(
        `UPDATE planning_campaigns SET research_epoch=research_epoch+1,version=version+1,updated_at=now() WHERE workspace_id=$1 AND id=$2 AND version=$3`,
        [
          authorized.workspaceId,
          input.campaignId,
          input.expectedCampaignVersion,
        ],
      );
      await db.query(
        `UPDATE planning_campaign_research_uses SET is_current=false WHERE workspace_id=$1 AND campaign_id=$2 AND is_current`,
        [authorized.workspaceId, input.campaignId],
      );
      if (resolved) {
        await db.query(
          `INSERT INTO planning_campaign_research_uses(workspace_id,campaign_id,version,is_current,opportunity_id,opportunity_version,insight_id,insight_version,audience_id,audience_version,source_generation,state,linked_by) VALUES($1,$2,$3,true,$4,$5,$6,$7,$8,$9,$10,'current',$11)`,
          [
            authorized.workspaceId,
            input.campaignId,
            epoch,
            resolved.opportunityId,
            resolved.opportunityVersion,
            resolved.insightId,
            resolved.insightVersion,
            resolved.audienceId,
            resolved.audienceVersion,
            resolved.generation,
            authorized.actor.userId,
          ],
        );
        for (const source of resolved.sources)
          await db.query(
            `INSERT INTO planning_campaign_research_use_sources(workspace_id,campaign_id,use_version,evidence_id,revision) VALUES($1,$2,$3,$4,$5)`,
            [
              authorized.workspaceId,
              input.campaignId,
              epoch,
              source.evidenceId,
              source.revision,
            ],
          );
      }
      const result = reference(
        await selection(tx, authorized.workspaceId, input.campaignId),
        true,
      );
      await db.query(
        `UPDATE planning_idempotency SET result=$6::text::jsonb WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND key=$4 AND input_hash=$5`,
        [
          authorized.workspaceId,
          authorized.actor.userId,
          operation,
          input.idempotencyKey,
          inputHash,
          JSON.stringify(result),
        ],
      );
      await appendAudit(tx, {
        workspaceId: authorized.workspaceId,
        actorUserId: authorized.actor.userId,
        actorKind: "user",
        action: "planning.campaign.research_changed",
        targetType: "campaign",
        targetId: input.campaignId,
        metadata: {},
      });
      return result;
    },
  };
}
