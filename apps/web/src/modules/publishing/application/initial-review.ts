import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type { PlacementSnapshot } from "../contracts";
import { snapshotDigest } from "../domain/approval";
import {
  publishingCommands,
  type publishingPlacementSnapshots,
  type publishingPlacements,
  publishingReviewRetentions,
} from "../infrastructure/schema";
import { isLinkedDraftPayload } from "./linked-drafts";

function rows<T>(value: unknown): T[] {
  return Array.isArray(value) ? value : (value as { rows: T[] }).rows;
}
function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

/** Local abandonment authority, independent of current media/provider readiness.
 * Callers hold the placement lock and validate its current canonical snapshot. */
export async function isInitialUnconfirmedReview(
  tx: AppTx,
  placement: typeof publishingPlacements.$inferSelect,
  stored: typeof publishingPlacementSnapshots.$inferSelect,
  snapshot: PlacementSnapshot,
): Promise<boolean> {
  if (
    placement.state !== "draft" ||
    placement.automationRequested ||
    placement.approvedDigest !== null ||
    placement.reason !== null ||
    stored.workspaceId !== placement.workspaceId ||
    stored.placementId !== placement.id ||
    stored.revision !== placement.currentRevision ||
    !stored.reviewAuthorUserId ||
    !stored.reviewExpiresAt ||
    !Number.isFinite(stored.reviewExpiresAt.getTime()) ||
    snapshotDigest(snapshot) !== stored.snapshotDigest
  )
    return false;
  const payload = placement.draftPayload;
  const linked = isLinkedDraftPayload(payload);
  if (linked) {
    if (
      placement.currentRevision < 2 ||
      payload.creativeVersionId !== snapshot.creativeVersionId ||
      payload.mediaId !== snapshot.mediaId ||
      payload.assetVersion !== snapshot.assetVersion ||
      payload.caption !== snapshot.caption ||
      payload.distributionRevisionId !== snapshot.distributionRevisionId ||
      payload.distributionContentDigest !== snapshot.distributionContentDigest
    )
      return false;
  } else if (
    placement.currentRevision !== 1 ||
    placement.createdBy !== stored.reviewAuthorUserId ||
    !record(payload) ||
    Object.keys(payload).sort().join(",") !==
      "caption,creativeVersionId,mediaId" ||
    payload.creativeVersionId !== snapshot.creativeVersionId ||
    payload.mediaId !== snapshot.mediaId ||
    payload.caption !== snapshot.caption
  )
    return false;

  const [hold] = await tx
    .select()
    .from(publishingReviewRetentions)
    .where(
      and(
        eq(publishingReviewRetentions.workspaceId, placement.workspaceId),
        eq(publishingReviewRetentions.placementId, placement.id),
        eq(publishingReviewRetentions.revision, placement.currentRevision),
        eq(publishingReviewRetentions.expiresAt, stored.reviewExpiresAt),
      ),
    )
    .for("update");
  if (
    !hold ||
    hold.creativeVersionId !== snapshot.creativeVersionId ||
    hold.mediaId !== snapshot.mediaId ||
    hold.assetVersion !== snapshot.assetVersion
  )
    return false;

  const [history] = rows<{ unsafe: boolean }>(
    await tx.execute(sql`SELECT
    EXISTS (SELECT 1 FROM publishing_placement_snapshots WHERE workspace_id=${placement.workspaceId}::uuid AND placement_id=${placement.id}::uuid
      AND (revision<>${placement.currentRevision} OR review_expires_at IS DISTINCT FROM ${stored.reviewExpiresAt.toISOString()}::timestamptz)) OR
    EXISTS (SELECT 1 FROM publishing_review_retentions WHERE workspace_id=${placement.workspaceId}::uuid AND placement_id=${placement.id}::uuid AND revision<>${placement.currentRevision}) OR
    EXISTS (SELECT 1 FROM publishing_reviews WHERE workspace_id=${placement.workspaceId}::uuid AND placement_id=${placement.id}::uuid) OR
    EXISTS (SELECT 1 FROM publishing_jobs WHERE workspace_id=${placement.workspaceId}::uuid AND placement_id=${placement.id}::uuid) OR
    EXISTS (SELECT 1 FROM publishing_attempts WHERE workspace_id=${placement.workspaceId}::uuid AND placement_id=${placement.id}::uuid) OR
    EXISTS (SELECT 1 FROM publishing_operation_headers WHERE workspace_id=${placement.workspaceId}::uuid AND placement_id=${placement.id}::uuid) OR
    EXISTS (SELECT 1 FROM publishing_pilot_post_operations WHERE workspace_id=${placement.workspaceId}::uuid AND placement_id=${placement.id}::uuid) OR
    EXISTS (SELECT 1 FROM publishing_allowance_reservations WHERE workspace_id=${placement.workspaceId}::uuid AND placement_id=${placement.id}::uuid) OR
    EXISTS (SELECT 1 FROM publishing_settlements WHERE workspace_id=${placement.workspaceId}::uuid AND placement_id=${placement.id}::uuid) OR
    EXISTS (SELECT 1 FROM publishing_feed_events WHERE workspace_id=${placement.workspaceId}::uuid AND placement_id=${placement.id}::uuid) OR
    EXISTS (SELECT 1 FROM creative_distribution_retentions WHERE workspace_id=${placement.workspaceId}::uuid AND placement_id=${placement.id}::uuid)
    AS unsafe`),
  );
  if (history?.unsafe !== false) return false;

  const [origin] = await tx
    .select()
    .from(publishingCommands)
    .where(
      and(
        eq(publishingCommands.workspaceId, placement.workspaceId),
        eq(publishingCommands.commandKey, placement.requestKey),
      ),
    )
    .limit(1);
  if (
    !origin ||
    !/^[a-f0-9]{64}$/.test(origin.commandDigest) ||
    origin.commandDigest !== placement.requestDigest
  )
    return false;
  // There must be one review and no other scheduling command at any revision.
  const receipts = rows<{
    command_key: string;
    command_digest: string;
    response: unknown;
  }>(
    await tx.execute(sql`
      SELECT command_key,command_digest,response FROM publishing_commands
      WHERE workspace_id=${placement.workspaceId}::uuid
        AND response->>'placementId'=${placement.id}
      LIMIT 2`),
  );
  if (receipts.length !== 1) return false;
  const receipt = receipts[0];
  if (
    !/^[a-f0-9]{64}$/.test(receipt.command_digest) ||
    (linked
      ? receipt.command_key === origin.commandKey
      : receipt.command_key !== origin.commandKey)
  )
    return false;
  const result = receipt.response;
  if (
    !record(result) ||
    Object.keys(result).some(
      (key) =>
        ![
          "placementId",
          "revision",
          "digest",
          "snapshot",
          "expiresAt",
          "accountLabel",
          "duplicateRiskWarning",
        ].includes(key),
    ) ||
    result.placementId !== placement.id ||
    result.revision !== placement.currentRevision ||
    result.digest !== stored.snapshotDigest ||
    typeof result.accountLabel !== "string" ||
    typeof result.expiresAt !== "string" ||
    result.expiresAt !== stored.reviewExpiresAt.toISOString() ||
    !record(result.snapshot)
  )
    return false;
  try {
    if (
      snapshotDigest(result.snapshot as unknown as PlacementSnapshot) !==
      stored.snapshotDigest
    )
      return false;
  } catch {
    return false;
  }
  const originalDraft = origin.response;
  if (
    linked &&
    (!record(originalDraft) ||
      Object.keys(originalDraft).sort().join(",") !== "id,revision,state" ||
      originalDraft.id !== placement.id ||
      originalDraft.state !== "draft" ||
      originalDraft.revision !== 1)
  )
    return false;
  // Every earlier CAS revision must be an unreviewed saved-draft receipt.
  const [drafts] = rows<{ complete: boolean }>(
    await tx.execute(sql`
    SELECT count(*)=${placement.currentRevision - 1}
      AND count(DISTINCT response->'revision')=${placement.currentRevision - 1}
      AND count(*) FILTER (WHERE
          command_digest ~ '^[a-f0-9]{64}$'
          AND jsonb_typeof(response->'revision')='number'
          AND response->'revision'=to_jsonb(CASE WHEN response->>'revision' ~ '^[1-9][0-9]{0,9}$' THEN (response->>'revision')::bigint END)
          AND response->'revision' >= '1'::jsonb AND response->'revision' < to_jsonb(${placement.currentRevision}::int)
          AND response=jsonb_build_object('id',${placement.id}::text,'revision',response->'revision','state','draft')
        )=${placement.currentRevision - 1}
      AS complete
    FROM publishing_commands WHERE workspace_id=${placement.workspaceId}::uuid
      AND response->>'id'=${placement.id}`),
  );
  return drafts?.complete === true;
}
