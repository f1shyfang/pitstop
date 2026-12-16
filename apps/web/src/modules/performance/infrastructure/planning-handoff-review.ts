import "server-only";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { matchesRecommendationReceipt } from "@/modules/planning/application/accept-recommendation";
import type { PerformanceActorContext } from "../domain/contracts";
import type { PerformanceQuery } from "./database";

export function planningDraftCommand(
  recommendationId: string,
  sourceVersion: string,
  query: { platform?: string; dimension?: string; winner?: string | null },
  authorizationVersion: number,
) {
  const platform = query.platform ?? "the selected platform";
  const dimension = query.dimension ?? "the selected dimension";
  const winner = query.winner ?? "the leading segment";
  return {
    requestKey: recommendationId,
    payload: {
      recommendationId,
      sourceVersion,
      draft: {
        objectiveText: `Review whether ${winner} merits a test on ${platform}, based on observed ${dimension} performance. This is directional evidence, not causal proof.`,
      },
    },
    evidenceHash: sourceVersion,
    authorizationVersion,
  };
}

type Command = ReturnType<typeof planningDraftCommand>;

// A legacy request may use a different key for the same recommendation.
// Check both UUIDs in one workspace-scoped batch, including before a retry.
export async function pendingReceipts(
  sql: PerformanceQuery,
  workspaceId: string,
  ids: string[],
) {
  const matches = new Map<string, Record<string, unknown>[]>();
  if (ids.length === 0) return matches;
  const keys = sql.array(ids);
  const rows =
    await sql`SELECT id,request_key,recommendation_id,source_version,input_hash
    FROM planning_recommendation_receipts
    WHERE workspace_id=${workspaceId} AND (request_key=ANY(${keys}::uuid[]) OR recommendation_id=ANY(${keys}::uuid[]))`;
  for (const receipt of rows)
    for (const id of new Set([
      String(receipt.request_key),
      String(receipt.recommendation_id),
    ])) {
      const bucket = matches.get(id) ?? [];
      bucket.push(receipt);
      matches.set(id, bucket);
    }
  return matches;
}

// A queued row is not an authorization to act for its proposer. Only a fresh
// owner confirmation in the current workspace transaction can resume it.
export function pendingDraftReview(
  context: PerformanceActorContext,
  decisionVersion: number,
  proposer: unknown,
  command: Command,
  pending: Record<string, unknown>,
  receipts: Record<string, unknown>[] = [],
) {
  const workspace = context.workspaceContext;
  if (
    !workspace ||
    workspace.role !== "owner" ||
    workspace.workspaceId !== context.workspaceId ||
    workspace.actor.userId !== context.actorId ||
    proposer !== context.actorId ||
    !context.analyticsEntitled ||
    !Number.isSafeInteger(decisionVersion) ||
    typeof pending.outbox_id !== "string" ||
    pending.acknowledgment_id !== null ||
    !Number.isSafeInteger(pending.attempts) ||
    Number(pending.attempts) < 0 ||
    !(
      (pending.handoff_status === "queued" &&
        pending.lease_boundary === null) ||
      (pending.handoff_status === "running" &&
        Number(pending.attempts) > 0 &&
        typeof pending.lease_boundary === "string" &&
        pending.lease_expired === true)
    ) ||
    !/^[a-f0-9]{64}$/u.test(command.evidenceHash) ||
    pending.request_key !== command.requestKey ||
    pending.outbox_hash !== command.evidenceHash ||
    String(pending.authorization_version) !==
      String(command.authorizationVersion) ||
    !isDeepStrictEqual(pending.payload, command.payload) ||
    receipts.length > 1 ||
    (receipts.length === 1 &&
      !matchesRecommendationReceipt(context.actorId, command, receipts[0]))
  )
    return null;
  const review = createHash("sha256")
    .update(
      JSON.stringify([
        "performance.pending-draft.v1",
        context.workspaceId,
        context.actorId,
        decisionVersion,
        pending.outbox_id,
        pending.handoff_status,
        pending.attempts,
        pending.lease_boundary,
        receipts[0]?.id ?? null,
        command,
      ]),
    )
    .digest("hex");
  return { review, objectiveText: command.payload.draft.objectiveText };
}
