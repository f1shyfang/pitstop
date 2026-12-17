import "server-only";
import { sql } from "drizzle-orm";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { PlanningError } from "../domain/contracts";

export type PlanningCampaignCapacityCommand = Readonly<{
  source: "http" | "performance";
  key: string;
  digest: string;
}>;

export type PlanningCampaignAuditRecorder = (
  ...event:
    | [
        transition: "created" | "archived",
        campaignId: string,
        command: PlanningCampaignCapacityCommand,
      ]
    | [transition: "revised", campaignId: string]
) => Promise<void>;

export function createPlanningCampaignAuditRecorder(
  tx: AppTx,
  context: WorkspaceContext,
): PlanningCampaignAuditRecorder {
  ensurePlanningAuditActionsRegistered();
  return async (...[transition, campaignId, command]) => {
    const auditId = await appendAuditReturningId(tx, {
      workspaceId: context.workspaceId,
      actorUserId: context.actor.userId,
      actorKind: "user",
      action: `planning.campaign.${transition}`,
      targetType: "campaign",
      targetId: campaignId,
      metadata: {},
    });
    if (transition === "revised") return;
    try {
      await tx.execute(sql`
        SELECT planning_pilot_settle_campaign(
          ${context.workspaceId}::uuid,${context.actor.userId}::uuid,${campaignId}::uuid,
          ${transition === "created" ? "create" : "archive"}::text,${command.source}::text,
          ${command.key}::uuid,${command.digest}::text,${auditId}::uuid
        )
      `);
    } catch (error) {
      const cause = error instanceof Error && error.cause ? error.cause : error;
      const code =
        cause && typeof cause === "object" && "code" in cause
          ? cause.code
          : undefined;
      if (code === "PL429")
        throw new PlanningError(
          "RATE_LIMITED",
          "This workspace has reached its ten-campaign limit.",
          429,
        );
      if (code === "PL503")
        throw new PlanningError(
          "DEPENDENCY_UNAVAILABLE",
          "The workspace Planning campaign allowance is unavailable.",
          503,
        );
      throw error;
    }
  };
}

let registered = false;

export function ensurePlanningAuditActionsRegistered(): void {
  if (registered) return;
  registerAuditActions("planning", {
    "objective.updated": {
      targetType: "objective",
      metadata: { fields: { kind: "fields", values: ["text"] } },
    },
    "campaign.research_changed": { targetType: "campaign", metadata: {} },
    "campaign.created": { targetType: "campaign", metadata: {} },
    "audience.created": { targetType: "audience", metadata: {} },
    "audience.archived": { targetType: "audience", metadata: {} },
    "angle.created": { targetType: "angle", metadata: {} },
    "proposal.accepted": { targetType: "proposal", metadata: {} },
    "proposal.rejected": { targetType: "proposal", metadata: {} },
    "angle_suggestion.requested": { targetType: "request", metadata: {} },
    "angle_suggestion.accepted": {
      targetType: "suggestion_result",
      metadata: {},
    },
    "angle.updated": {
      targetType: "angle",
      metadata: { fields: { kind: "fields", values: ["name", "description"] } },
    },
    "angle.archived": { targetType: "angle", metadata: {} },
    "campaign.updated": {
      targetType: "campaign",
      metadata: {
        fields: {
          kind: "fields",
          values: [
            "audience",
            "objective",
            "angles",
            "accounts",
            "channel",
            "format",
            "pace",
            "spoken_captions",
            "step",
          ],
        },
      },
    },
    "campaign.revised": { targetType: "campaign", metadata: {} },
    "campaign.review_submitted": { targetType: "campaign", metadata: {} },
    "campaign.approved": { targetType: "campaign", metadata: {} },
    "campaign.archived": { targetType: "campaign", metadata: {} },
    "thread.created": { targetType: "thread", metadata: {} },
    "thread.renamed": {
      targetType: "thread",
      metadata: { fields: { kind: "fields", values: ["title"] } },
    },
    "message.created": {
      targetType: "message",
      metadata: {
        intent: {
          kind: "enum",
          values: ["general", "campaign", "image", "video", "script"],
        },
      },
    },
    "request.cancellation_requested": {
      targetType: "request",
      metadata: { operation_id: { kind: "uuid" } },
    },
    "request.cancelled": {
      targetType: "request",
      metadata: { state: { kind: "enum", values: ["cancelled"] } },
    },
    "request.retry_queued": {
      targetType: "request",
      metadata: { state: { kind: "enum", values: ["pending"] } },
    },
    relay_job_changed: {
      targetType: "request",
      metadata: {
        state: {
          kind: "enum",
          values: [
            "pending",
            "running",
            "succeeded",
            "failed",
            "unavailable",
            "denied",
            "cancelled",
          ],
        },
        phase: {
          kind: "enum",
          values: [
            "prepared",
            "dispatch_possible",
            "completed",
            "confirmed_no_execution",
            "unknown",
            "settlement_pending",
            "settlement_captured",
            "settlement_released",
          ],
        },
      },
    },
    "preferences.updated": {
      targetType: "preferences",
      metadata: {
        fields: {
          kind: "fields",
          values: [
            "people",
            "business_name",
            "influencers",
            "caption_style",
            "text_styles",
            "tiktok_ai_label",
            "warmed_ad_label",
          ],
        },
      },
    },
    "relay_policy.updated": {
      targetType: "relay_policy",
      metadata: {
        fields: { kind: "fields", values: ["enabled", "daily_limit"] },
      },
    },
  });
  registered = true;
}
