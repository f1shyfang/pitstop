import "server-only";
import { createHash } from "node:crypto";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { AppTxExecutor } from "@/modules/intelligence/infrastructure/drizzle-repository";
import { IntelligenceRepository } from "@/modules/intelligence/infrastructure/drizzle-repository";
import {
  PlanningError,
  requireUuid,
  validateObjective,
} from "../domain/contracts";
import { createPlanningCampaignAuditRecorder } from "../infrastructure/audit-actions";
import { createPlanningSqlConnection } from "../infrastructure/planning-sql-connection";
import { PlanningPostgresRepository } from "../infrastructure/postgres-repository";

/** The actor and shared transaction come from Performance's guarded Identity callback. */
export type PlanningRecommendationPayload = {
  recommendationId: string;
  sourceVersion: string;
  draft: {
    objectiveText?: string;
    audienceId?: string;
    angleIds?: string[];
  };
};

export type PlanningRecommendationCommand = {
  requestKey: string;
  payload: PlanningRecommendationPayload;
  evidenceHash: string;
  authorizationVersion: number;
};

type NormalizedRecommendationPayload = {
  recommendationId: string;
  sourceVersion: string;
  draft: {
    objectiveText?: string;
    audienceId?: string;
    angleIds: string[];
  };
};

export type PlanningRecommendationHandoff = {
  transaction: AppTx;
  context: WorkspaceContext;
  workspaceId: string;
  requestKey: string;
  actorId: string;
  payload: PlanningRecommendationPayload;
  evidenceHash: string;
  authorizationVersion: number;
};

export type PlanningRecommendationAcknowledgment = {
  acknowledgmentId: string;
  replayed: boolean;
};

function prepareRecommendation(
  actorId: string,
  command: PlanningRecommendationCommand,
) {
  const normalized = normalizePayload(command.payload);
  const requestKey = requireUuid(command.requestKey, "requestKey");
  if (!/^[a-f0-9]{64}$/iu.test(command.evidenceHash))
    throw new PlanningError(
      "INVALID_INPUT",
      "Recommendation evidence is invalid.",
      422,
    );
  if (
    !Number.isSafeInteger(command.authorizationVersion) ||
    command.authorizationVersion < 1
  )
    throw new PlanningError(
      "INVALID_INPUT",
      "Recommendation authorization version is invalid.",
      422,
    );

  const inputHash = createHash("sha256")
    .update(
      JSON.stringify({
        requestKey,
        actorId: actorId,
        payload: normalized,
        evidenceHash: command.evidenceHash,
        authorizationVersion: command.authorizationVersion,
      }),
    )
    .digest("hex");
  return { normalized, requestKey, inputHash };
}

// Read-only recovery must use the same normalized identity as acceptance.
export function matchesRecommendationReceipt(
  actorId: string,
  command: PlanningRecommendationCommand,
  receipt: Record<string, unknown>,
): boolean {
  try {
    const { normalized, requestKey, inputHash } = prepareRecommendation(
      actorId,
      command,
    );
    return (
      receipt.request_key === requestKey &&
      receipt.recommendation_id === normalized.recommendationId &&
      receipt.source_version === normalized.sourceVersion &&
      receipt.input_hash === inputHash
    );
  } catch (error) {
    if (error instanceof PlanningError) return false;
    throw error;
  }
}

/**
 * Performance calls this after its own authorization decision. Planning checks
 * that genuine actor again under the same workspace fence, then writes the draft,
 * receipt, and audit event through the exact supplied AppTx.
 */
export async function acceptRecommendation(
  tx: AppTx,
  context: WorkspaceContext,
  command: PlanningRecommendationCommand,
): Promise<PlanningRecommendationAcknowledgment> {
  const workspaceId = context.workspaceId;
  const actorId = context.actor.userId;
  const verifiedContext = await requireWorkspaceInTransaction(
    tx,
    context.actor,
    workspaceId,
    "member",
  );
  const { normalized, requestKey, inputHash } = prepareRecommendation(
    actorId,
    command,
  );
  const connection = createPlanningSqlConnection((statement) =>
    tx.execute(statement),
  );
  await connection.query(
    "SELECT pg_advisory_xact_lock(hashtext($1::text),hashtext($2::text))",
    [workspaceId, requestKey],
  );
  const receipts = await connection.query<{
    id: string;
    input_hash: string;
    campaign_id: string;
  }>(
    `SELECT id,input_hash,campaign_id FROM planning_recommendation_receipts
      WHERE workspace_id=$1 AND request_key=$2 FOR UPDATE`,
    [workspaceId, requestKey],
  );
  const existing = receipts.rows[0];
  if (existing) {
    if (existing.input_hash !== inputHash)
      throw new PlanningError(
        "IDEMPOTENCY_CONFLICT",
        "This recommendation request key was already used for different evidence.",
        409,
      );
    return { acknowledgmentId: existing.id, replayed: true };
  }

  const intelligence = new IntelligenceRepository(async () => {
    throw new Error("The caller owns the shared transaction.");
  });
  let audience: { id: string; name: string; version: number } | undefined;
  if (normalized.draft.audienceId || normalized.draft.angleIds.length) {
    const audiencePage = await intelligence.listAudiences(
      tx as unknown as AppTxExecutor,
      workspaceId,
    );
    audience = normalized.draft.audienceId
      ? audiencePage.items.find(
          (item) => item.id === normalized.draft.audienceId,
        )
      : undefined;
  }
  if (normalized.draft.audienceId && !audience)
    throw new PlanningError(
      "INVALID_INPUT",
      "The recommendation references an unavailable workspace audience.",
      422,
      { audienceId: ["Choose an active audience in this workspace."] },
    );
  if (normalized.draft.angleIds.length && !audience)
    throw new PlanningError(
      "INVALID_INPUT",
      "Choose a workspace audience before attaching angles.",
      422,
      { angleIds: ["Angles require an active audience."] },
    );
  if (audience && normalized.draft.angleIds.length) {
    for (const angleId of normalized.draft.angleIds) {
      const angleRows = await connection.query<{ id: string }>(
        `SELECT id FROM planning_angles
          WHERE workspace_id=$1 AND audience_id=$2 AND archived_at IS NULL AND id=$3`,
        [workspaceId, audience.id, angleId],
      );
      if (!angleRows.rows.length)
        throw new PlanningError(
          "INVALID_INPUT",
          "The recommendation references an unavailable workspace angle.",
          422,
          { angleIds: ["Choose active angles in this workspace audience."] },
        );
    }
  }

  const repository = new PlanningPostgresRepository(
    connection,
    createPlanningCampaignAuditRecorder(tx, verifiedContext),
  );
  const objective = await repository.getObjective(workspaceId);
  const objectiveText =
    normalized.draft.objectiveText ?? objective?.text ?? null;
  const campaign = await repository.createRecommendationDraft({
    workspaceId: workspaceId,
    actorId: actorId,
    objectiveText,
    objectiveVersion: objective?.version ?? null,
    audienceId: audience?.id ?? null,
    audienceSnapshot: audience
      ? { label: audience.name, version: audience.version }
      : null,
    angleIds: normalized.draft.angleIds,
    capacityCommand: {
      source: "performance",
      key: requestKey,
      digest: inputHash,
    },
  });
  const receipt = await connection.query<{ id: string }>(
    `INSERT INTO planning_recommendation_receipts
       (workspace_id,request_key,input_hash,recommendation_id,source_version,campaign_id)
     VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,
    [
      workspaceId,
      requestKey,
      inputHash,
      normalized.recommendationId,
      normalized.sourceVersion,
      campaign.id,
    ],
  );
  const acknowledgmentId = receipt.rows[0]?.id;
  if (!acknowledgmentId)
    throw new Error("PLANNING_RECOMMENDATION_RECEIPT_INSERT_FAILED");
  return { acknowledgmentId, replayed: false };
}

export async function acceptPerformanceRecommendation(
  input: PlanningRecommendationHandoff,
): Promise<PlanningRecommendationAcknowledgment> {
  if (
    input.context.workspaceId !== input.workspaceId ||
    input.context.actor.userId !== input.actorId
  )
    throw new PlanningError(
      "FORBIDDEN",
      "Recommendation scope is invalid.",
      403,
    );
  return acceptRecommendation(input.transaction, input.context, {
    requestKey: input.requestKey,
    payload: input.payload,
    evidenceHash: input.evidenceHash,
    authorizationVersion: input.authorizationVersion,
  });
}

export function createPlanningHandoffPort(): {
  acceptRecommendation: typeof acceptPerformanceRecommendation;
} {
  return { acceptRecommendation: acceptPerformanceRecommendation };
}

function normalizePayload(value: unknown): NormalizedRecommendationPayload {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new PlanningError(
      "INVALID_INPUT",
      "Recommendation payload is invalid.",
      422,
    );
  const input = value as Record<string, unknown>;
  if (
    Object.keys(input).some(
      (key) => !["recommendationId", "sourceVersion", "draft"].includes(key),
    )
  )
    throw new PlanningError(
      "INVALID_INPUT",
      "Recommendation payload has unknown fields.",
      422,
    );
  const recommendationId = requireUuid(
    input.recommendationId,
    "recommendationId",
  );
  if (
    typeof input.sourceVersion !== "string" ||
    !input.sourceVersion.trim() ||
    [...input.sourceVersion].length > 120
  )
    throw new PlanningError(
      "INVALID_INPUT",
      "Recommendation source version is invalid.",
      422,
    );
  if (
    !input.draft ||
    typeof input.draft !== "object" ||
    Array.isArray(input.draft)
  )
    throw new PlanningError(
      "INVALID_INPUT",
      "Recommendation draft is invalid.",
      422,
    );
  const draftInput = input.draft as Record<string, unknown>;
  if (
    Object.keys(draftInput).some(
      (key) => !["objectiveText", "audienceId", "angleIds"].includes(key),
    )
  )
    throw new PlanningError(
      "INVALID_INPUT",
      "Recommendation draft has unknown fields.",
      422,
    );
  const objectiveText =
    draftInput.objectiveText === undefined
      ? undefined
      : validateObjective(draftInput.objectiveText);
  const audienceId =
    draftInput.audienceId === undefined || draftInput.audienceId === null
      ? undefined
      : requireUuid(draftInput.audienceId, "audienceId");
  const rawAngleIds = draftInput.angleIds ?? [];
  if (
    !Array.isArray(rawAngleIds) ||
    rawAngleIds.length > 50 ||
    rawAngleIds.some((id) => !isUuid(id)) ||
    new Set(rawAngleIds).size !== rawAngleIds.length
  )
    throw new PlanningError(
      "INVALID_INPUT",
      "Recommendation angle IDs are invalid.",
      422,
    );
  const angleIds = rawAngleIds as string[];
  return {
    recommendationId,
    sourceVersion: input.sourceVersion.trim(),
    draft: {
      ...(objectiveText === undefined ? {} : { objectiveText }),
      ...(audienceId === undefined ? {} : { audienceId }),
      angleIds,
    },
  };
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
      value,
    )
  );
}
