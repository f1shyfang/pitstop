import "server-only";
import { createHash } from "node:crypto";
import {
  type PlanningScope,
  requireCapability,
  requireUuid,
  validateObjective,
} from "../domain/contracts";

export type RecommendationDraftCommand = {
  requestKey: string;
  recommendationId: string;
  sourceVersion: string;
  draft: {
    objectiveText?: string;
    audienceId?: string;
    angleIds?: string[];
  };
};

export type RecommendationReceipt = {
  requestKey: string;
  campaignId: string;
  state: "draft";
};

/** Methods execute on the transaction owned by Performance/root. Implementations must not commit. */
export interface RecommendationTransaction {
  recheckPlanningEdit(scope: PlanningScope): Promise<boolean>;
  /** Must serialize this workspace/key inside the caller-owned transaction. */
  lockReceiptKey(workspaceId: string, requestKey: string): Promise<void>;
  findReceipt(
    workspaceId: string,
    requestKey: string,
  ): Promise<{
    inputHash: string;
    campaignId: string;
  } | null>;
  validateAudience(workspaceId: string, audienceId: string): Promise<boolean>;
  validateAngles(
    workspaceId: string,
    audienceId: string,
    angleIds: string[],
  ): Promise<boolean>;
  createDraft(input: {
    workspaceId: string;
    actorId: string;
    objectiveText: string | null;
    audienceId: string | null;
    angleIds: string[];
  }): Promise<{ campaignId: string }>;
  createReceipt(input: {
    workspaceId: string;
    requestKey: string;
    inputHash: string;
    recommendationId: string;
    sourceVersion: string;
    campaignId: string;
  }): Promise<void>;
}

export async function acceptRecommendation(
  tx: RecommendationTransaction,
  context: PlanningScope,
  command: RecommendationDraftCommand,
): Promise<RecommendationReceipt> {
  requireCapability(context, "planning.edit");
  if (!(await tx.recheckPlanningEdit(context))) throw new Error("FORBIDDEN");
  const requestKey = requireUuid(command.requestKey, "requestKey");
  const recommendationId = requireUuid(
    command.recommendationId,
    "recommendationId",
  );
  if (!command.sourceVersion || [...command.sourceVersion].length > 120)
    throw new Error("INVALID_SOURCE_VERSION");
  const keys = Object.keys(command as Record<string, unknown>);
  if (
    keys.some(
      (key) =>
        !["requestKey", "recommendationId", "sourceVersion", "draft"].includes(
          key,
        ),
    )
  ) {
    throw new Error("UNKNOWN_COMMAND_FIELD");
  }
  if (
    !command.draft ||
    typeof command.draft !== "object" ||
    Array.isArray(command.draft)
  )
    throw new Error("INVALID_DRAFT");
  if (
    Object.keys(command.draft).some(
      (key) => !["objectiveText", "audienceId", "angleIds"].includes(key),
    )
  )
    throw new Error("UNKNOWN_DRAFT_FIELD");
  const audienceId = command.draft.audienceId
    ? requireUuid(command.draft.audienceId, "audienceId")
    : null;
  const angleIds = command.draft.angleIds ?? [];
  if (
    !Array.isArray(angleIds) ||
    angleIds.length > 50 ||
    angleIds.some((id) => !isUuidValue(id)) ||
    new Set(angleIds).size !== angleIds.length
  ) {
    throw new Error("INVALID_ANGLE_IDS");
  }
  const objectiveText =
    command.draft.objectiveText === undefined
      ? null
      : validateObjective(command.draft.objectiveText);
  const normalizedCommand = {
    requestKey,
    recommendationId,
    sourceVersion: command.sourceVersion,
    draft: { objectiveText, audienceId, angleIds },
  };
  const inputHash = createHash("sha256")
    .update(JSON.stringify(normalizedCommand))
    .digest("hex");
  await tx.lockReceiptKey(context.workspaceId, requestKey);
  const existing = await tx.findReceipt(context.workspaceId, requestKey);
  if (existing) {
    if (existing.inputHash !== inputHash)
      throw new Error("IDEMPOTENCY_CONFLICT");
    return { requestKey, campaignId: existing.campaignId, state: "draft" };
  }
  if (
    audienceId &&
    !(await tx.validateAudience(context.workspaceId, audienceId))
  )
    throw new Error("FOREIGN_OR_ARCHIVED_AUDIENCE");
  if (
    angleIds.length &&
    (!audienceId ||
      !(await tx.validateAngles(context.workspaceId, audienceId, angleIds)))
  )
    throw new Error("FOREIGN_OR_ARCHIVED_ANGLE");
  const campaign = await tx.createDraft({
    workspaceId: context.workspaceId,
    actorId: context.actorId,
    objectiveText,
    audienceId,
    angleIds,
  });
  await tx.createReceipt({
    workspaceId: context.workspaceId,
    requestKey,
    inputHash,
    recommendationId,
    sourceVersion: command.sourceVersion,
    campaignId: campaign.campaignId,
  });
  return { requestKey, campaignId: campaign.campaignId, state: "draft" };
}

function isUuidValue(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
      value,
    )
  );
}
