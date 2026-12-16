import "server-only";
import { createHash } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { DraftEditResult } from "../contracts";
import { PublishingError } from "../domain/errors";
import {
  appendPublishingAudit,
  ensurePublishingAuditActionsRegistered,
} from "../infrastructure/audit";
import {
  publishingCommands,
  publishingPlacements,
} from "../infrastructure/schema";

export type DraftEditIntent = Readonly<{
  requestKey: string;
  draftId: string;
  expectedRevision: number;
  caption: string;
}>;

const conflict = () =>
  new PublishingError(
    "CONFLICT",
    "This draft cannot be edited in its current state.",
  );

function digest(context: WorkspaceContext, intent: DraftEditIntent): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "publishing.draft-edit.v1",
        context.workspaceId.toLowerCase(),
        context.actor.userId,
        intent.draftId,
        intent.expectedRevision,
        intent.caption,
        null,
        null,
      ]),
    )
    .digest("hex");
}

function replayResult(
  value: unknown,
  intent: DraftEditIntent,
): DraftEditResult {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(",") !== "id,revision,state" ||
    (value as Record<string, unknown>).id !== intent.draftId ||
    (value as Record<string, unknown>).state !== "draft" ||
    (value as Record<string, unknown>).revision !== intent.expectedRevision + 1
  )
    throw conflict();
  return value as DraftEditResult;
}

export function isSavedOnlyPayload(value: unknown): value is {
  caption: string;
  creativeVersionId: null;
  mediaId: null;
} {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    Object.keys(record).sort().join(",") ===
      "caption,creativeVersionId,mediaId" &&
    typeof record.caption === "string" &&
    record.caption.length <= 5000 &&
    record.creativeVersionId === null &&
    record.mediaId === null
  );
}

export async function hasImmutableHistory(
  tx: AppTx,
  workspaceId: string,
  draftId: string,
): Promise<boolean> {
  const result = await tx.execute(sql`
    SELECT
      EXISTS (SELECT 1 FROM publishing_placement_snapshots WHERE workspace_id = ${workspaceId} AND placement_id = ${draftId}) OR
      EXISTS (SELECT 1 FROM publishing_reviews WHERE workspace_id = ${workspaceId} AND placement_id = ${draftId}) OR
      EXISTS (SELECT 1 FROM publishing_jobs WHERE workspace_id = ${workspaceId} AND placement_id = ${draftId}) OR
      EXISTS (SELECT 1 FROM publishing_review_retentions WHERE workspace_id = ${workspaceId} AND placement_id = ${draftId}) OR
      EXISTS (SELECT 1 FROM publishing_attempts WHERE workspace_id = ${workspaceId} AND placement_id = ${draftId}) OR
      EXISTS (SELECT 1 FROM publishing_operation_headers WHERE workspace_id = ${workspaceId} AND placement_id = ${draftId}) OR
      EXISTS (SELECT 1 FROM publishing_allowance_reservations WHERE workspace_id = ${workspaceId} AND placement_id = ${draftId}) OR
      EXISTS (SELECT 1 FROM publishing_settlements WHERE workspace_id = ${workspaceId} AND placement_id = ${draftId}) OR
      EXISTS (SELECT 1 FROM publishing_feed_events WHERE workspace_id = ${workspaceId} AND placement_id = ${draftId}) AS found
  `);
  const row = Array.isArray(result)
    ? result[0]
    : (result as { rows: Record<string, unknown>[] }).rows[0];
  return row?.found === true;
}

export async function editUnscheduledDraft(
  tx: AppTx,
  context: WorkspaceContext,
  rawIntent: DraftEditIntent,
): Promise<DraftEditResult> {
  if (
    typeof rawIntent.caption !== "string" ||
    rawIntent.caption.length > 5000 ||
    !Number.isInteger(rawIntent.expectedRevision) ||
    rawIntent.expectedRevision < 1 ||
    rawIntent.expectedRevision > 2_147_483_646
  )
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Draft edit revision or caption is invalid.",
    );
  const intent: DraftEditIntent = {
    ...rawIntent,
    requestKey: rawIntent.requestKey.toLowerCase(),
    draftId: rawIntent.draftId.toLowerCase(),
  };
  const commandDigest = digest(context, intent);
  const [receipt] = await tx
    .select()
    .from(publishingCommands)
    .where(
      and(
        eq(publishingCommands.workspaceId, context.workspaceId),
        eq(publishingCommands.commandKey, intent.requestKey),
      ),
    )
    .limit(1);
  if (receipt) {
    if (receipt.commandDigest !== commandDigest) throw conflict();
    return replayResult(receipt.response, intent);
  }

  const [placement] = await tx
    .select()
    .from(publishingPlacements)
    .where(
      and(
        eq(publishingPlacements.workspaceId, context.workspaceId),
        eq(publishingPlacements.id, intent.draftId),
      ),
    )
    .for("update")
    .limit(1);
  if (!placement)
    throw new PublishingError("NOT_FOUND", "Draft was not found.");

  if (
    placement.state !== "draft" ||
    placement.approvedDigest !== null ||
    placement.automationRequested ||
    placement.reason !== null ||
    !Number.isInteger(placement.currentRevision) ||
    placement.currentRevision < 1 ||
    placement.currentRevision > 2_147_483_646 ||
    placement.currentRevision !== intent.expectedRevision ||
    !isSavedOnlyPayload(placement.draftPayload) ||
    (await hasImmutableHistory(tx, context.workspaceId, intent.draftId))
  )
    throw conflict();

  const revision = intent.expectedRevision + 1;
  const [updated] = await tx
    .update(publishingPlacements)
    .set({
      draftPayload: {
        caption: intent.caption,
        creativeVersionId: null,
        mediaId: null,
      },
      currentRevision: revision,
      updatedAt: sql`now()`,
    })
    .where(
      and(
        eq(publishingPlacements.workspaceId, context.workspaceId),
        eq(publishingPlacements.id, intent.draftId),
        eq(publishingPlacements.currentRevision, intent.expectedRevision),
        eq(publishingPlacements.state, "draft"),
        sql`${publishingPlacements.approvedDigest} IS NULL`,
        eq(publishingPlacements.automationRequested, false),
        sql`${publishingPlacements.reason} IS NULL`,
      ),
    )
    .returning({ id: publishingPlacements.id });
  if (!updated) throw conflict();

  const result: DraftEditResult = {
    id: intent.draftId,
    state: "draft",
    revision,
  };
  ensurePublishingAuditActionsRegistered();
  await appendPublishingAudit(tx, {
    workspaceId: context.workspaceId,
    actorUserId: context.actor.userId,
    actorKind: "user",
    action: "publishing.placement.changed",
    targetType: "placement",
    targetId: intent.draftId,
    metadata: { state: "draft" },
  });
  await tx.insert(publishingCommands).values({
    workspaceId: context.workspaceId,
    commandKey: intent.requestKey,
    commandDigest,
    response: result,
  });
  return result;
}
