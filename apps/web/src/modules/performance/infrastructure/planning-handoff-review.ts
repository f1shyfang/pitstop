import "server-only";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PerformanceActorContext } from "../domain/contracts";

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

// A queued row is not an authorization to act for its proposer. Only a fresh
// owner confirmation in the current workspace transaction can resume it.
export function pendingDraftReview(
  context: PerformanceActorContext,
  decisionVersion: number,
  proposer: unknown,
  command: Command,
  pending: Record<string, unknown>,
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
    !isDeepStrictEqual(pending.payload, command.payload)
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
        command,
      ]),
    )
    .digest("hex");
  return { review, objectiveText: command.payload.draft.objectiveText };
}
