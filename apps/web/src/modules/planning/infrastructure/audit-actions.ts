import "server-only";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";

export type PlanningCampaignAuditRecorder = (
  transition: "created" | "archived" | "revised",
  campaignId: string,
) => Promise<void>;

export function createPlanningCampaignAuditRecorder(
  tx: AppTx,
  context: WorkspaceContext,
): PlanningCampaignAuditRecorder {
  ensurePlanningAuditActionsRegistered();
  return (transition, campaignId) =>
    appendAudit(tx, {
      workspaceId: context.workspaceId,
      actorUserId: context.actor.userId,
      actorKind: "user",
      action: `planning.campaign.${transition}`,
      targetType: "campaign",
      targetId: campaignId,
      metadata: {},
    });
}

let registered = false;

export function ensurePlanningAuditActionsRegistered(): void {
  if (registered) return;
  registerAuditActions("planning", {
    "objective.updated": {
      targetType: "objective",
      metadata: { fields: { kind: "fields", values: ["text"] } },
    },
    "campaign.created": { targetType: "campaign", metadata: {} },
    "audience.created": { targetType: "audience", metadata: {} },
    "audience.archived": { targetType: "audience", metadata: {} },
    "angle.created": { targetType: "angle", metadata: {} },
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
