import "server-only";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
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
import type {
  CampaignReviewReferencePort,
  CampaignReviewScope,
} from "../application/campaign-review";
import { canonicalJson, PlanningError } from "../domain/contracts";
import {
  type BriefReadyContext,
  type BriefSnapshot,
  type CampaignDraft,
  CampaignValidationError,
  createBriefSnapshot,
} from "../domain/model";
import { capturePlanningCampaignBrandSnapshot } from "./brand-snapshot-runtime";
import {
  createCampaignResearchService,
  lockPlanningResearchPrefix,
  type PlanningResearchResolver,
  type ResearchReviewDraft,
} from "./campaign-research";
import {
  createPlanningSqlConnection,
  rowsFromExecution,
} from "./planning-sql-connection";
import { PlanningPostgresRepository } from "./postgres-repository";

function repository(tx: AppTx) {
  const connection = createPlanningSqlConnection((statement) =>
    tx.execute(statement),
  );
  connection.appTx = tx;
  return new PlanningPostgresRepository(connection);
}

export function createPlanningReviewReferences(
  actor: Actor,
  requiredState: "review" | "approved" = "review",
  researchResolver?: PlanningResearchResolver,
): CampaignReviewReferencePort<AppTx> {
  const research = createCampaignResearchService(researchResolver);
  const contexts = new WeakMap<AppTx, WorkspaceContext>();
  async function authorized(tx: AppTx, scope: CampaignReviewScope) {
    if (actor.userId !== scope.actorId)
      throw new PlanningError(
        "FORBIDDEN",
        "Campaign actor does not match.",
        403,
      );
    let context = contexts.get(tx);
    if (!context || context.workspaceId !== scope.workspaceId) {
      context = await requireWorkspaceInTransaction(
        tx,
        actor,
        scope.workspaceId,
        "member",
      );
      contexts.set(tx, context);
    }
    await lockPlanningResearchPrefix(tx, scope.workspaceId);
    return context;
  }
  async function currentContext(
    tx: AppTx,
    scope: CampaignReviewScope,
    campaign: CampaignDraft,
  ): Promise<BriefReadyContext> {
    if (actor.userId !== scope.actorId)
      throw new PlanningError(
        "FORBIDDEN",
        "Campaign actor does not match this request.",
        403,
      );
    if (
      campaign.channel === "paid" ||
      campaign.channel === "both" ||
      campaign.accountRefs.some((ref) => ref.kind === "paid")
    )
      throw new PlanningError(
        "DEPENDENCY_UNAVAILABLE",
        "Paid account validation is not bound to Planning.",
        503,
      );
    const intelligence = new IntelligenceRepository(async () => {
      throw new Error("The caller owns the shared transaction.");
    });
    const executor = tx as unknown as AppTxExecutor;
    await intelligence.lockWorkspace(scope.workspaceId, executor);
    let audience: BriefReadyContext["audience"] = null;
    if (campaign.audienceId) {
      try {
        const result = await intelligence.getAudience(
          executor,
          scope.workspaceId,
          campaign.audienceId,
        );
        audience = {
          id: result.item.id,
          label: result.item.name,
          version: result.item.version,
          active: true,
        };
      } catch (error) {
        if (!(error instanceof IntelligenceError) || error.code !== "not_found")
          throw error;
      }
    }
    const angles = rowsFromExecution<{
      id: string;
      name: string;
      description: string;
      provenance: "manual" | "provider";
      active: boolean;
    }>(
      await tx.execute(sql`
      SELECT id,name,description,provenance,(archived_at IS NULL) AS active FROM planning_angles
       WHERE workspace_id=${scope.workspaceId}::uuid AND audience_id=${campaign.audienceId}::uuid
         AND id IN (SELECT angle_id FROM planning_campaign_angles WHERE workspace_id=${scope.workspaceId}::uuid AND campaign_id=${campaign.id}::uuid)
       FOR SHARE
    `),
    );
    const { listPlanningOrganicAccountsInTransaction } = await import(
      "@/modules/publishing/composition"
    );
    const organic = await listPlanningOrganicAccountsInTransaction(
      tx,
      actor,
      scope.workspaceId,
    );
    const accountStatus: BriefReadyContext["accountStatus"] = new Map(
      organic.items.map((account) => [
        `organic:${account.id}`,
        {
          connected: account.connected,
          usable: account.usable,
          sourceVersion: account.version,
        },
      ]),
    );
    for (const ref of campaign.accountRefs) {
      const latest = accountStatus.get(`${ref.kind}:${ref.id}`);
      if (latest && latest.sourceVersion !== ref.sourceVersion)
        throw new PlanningError(
          "VERSION_CONFLICT",
          "A selected account changed. Reload and review the current account before continuing.",
          409,
        );
    }
    return {
      objective: campaign.objectiveText
        ? {
            text: campaign.objectiveText,
            version: campaign.objectiveVersion ?? 1,
          }
        : null,
      audience,
      angles,
      accountStatus,
    };
  }

  async function campaignIn(
    tx: AppTx,
    scope: CampaignReviewScope,
    campaignId: string,
  ): Promise<CampaignDraft> {
    const row = await repository(tx).getCampaignDetails(
      scope.workspaceId,
      campaignId,
    );
    if (!row) throw new PlanningError("NOT_FOUND", "Campaign not found.", 404);
    return { ...row, workspaceId: scope.workspaceId } as CampaignDraft;
  }

  return {
    async lockResearchPrefix(tx, scope) {
      await authorized(tx, scope);
    },
    async prepareResearchReview(tx, scope, campaignId) {
      return research.prepareReview(
        tx,
        await authorized(tx, scope),
        campaignId,
      );
    },
    async persistResearchReview(tx, scope, campaignId, briefId, draft) {
      await research.persistReview(
        tx,
        await authorized(tx, scope),
        campaignId,
        briefId,
        draft as ResearchReviewDraft,
      );
    },
    async verifyResearchReview(tx, scope, campaignId, briefId) {
      return research.verifyReview(
        tx,
        await authorized(tx, scope),
        campaignId,
        briefId,
      );
    },
    async createVerifiedSnapshot(tx, scope, campaignId) {
      const campaign = await campaignIn(tx, scope, campaignId);
      try {
        const context = await currentContext(tx, scope, campaign);
        return createBriefSnapshot(campaign, context);
      } catch (error) {
        // The repeatable-read review can lose a race to a selected angle
        // edit or archive. Roll back so the caller can check the new content
        // before submitting the draft again.
        let cause: unknown = error;
        for (let depth = 0; depth < 8 && cause instanceof Error; depth++) {
          if ("code" in cause && cause.code === "40001")
            throw new PlanningError(
              "VERSION_CONFLICT",
              "Campaign inputs changed during review. Reload and check them before submitting again.",
              409,
            );
          cause = cause.cause;
        }
        if (error instanceof CampaignValidationError)
          throw new PlanningError("INVALID_INPUT", error.message, 422);
        throw error;
      }
    },
    async verifyApproval(tx, scope, campaignId, briefId) {
      if (
        !(await research.verifyReview(
          tx,
          await authorized(tx, scope),
          campaignId,
          briefId,
        ))
      )
        return "denied";
      const campaign = await campaignIn(tx, scope, campaignId);
      if (
        campaign.reviewBriefId !== briefId ||
        campaign.state !== requiredState
      )
        return "denied";
      const brief = await repository(tx).getBrief(scope.workspaceId, briefId);
      if (
        !brief ||
        brief.campaignId !== campaignId ||
        brief.schemaVersion !== 1
      )
        return "denied";
      const snapshot = brief.snapshot as BriefSnapshot;
      const context = await currentContext(tx, scope, campaign);
      try {
        if (
          canonicalJson(createBriefSnapshot(campaign, context)) !==
          canonicalJson(snapshot)
        )
          return "denied";
      } catch (error) {
        if (error instanceof CampaignValidationError) return "denied";
        throw error;
      }
      return "allowed";
    },
    captureBrandSnapshot: capturePlanningCampaignBrandSnapshot,
  };
}
