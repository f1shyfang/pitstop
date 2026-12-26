import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  publishingPlacements as placement,
  publishingReviews as review,
  publishingPlacementSnapshots as snapshot,
} from "./schema";

/** The caller verifies the active Metrics binding in this same transaction. */
export async function hasPublishedYouTubePlacements(
  transaction: AppTx,
  workspaceId: string,
  accountId: string,
  clicks: readonly { placementId: string; clickedAt: Date }[],
) {
  const ids = [
    ...new Set(clicks.map(({ placementId }) => placementId.toLowerCase())),
  ];
  if (!ids.length) return true;
  const rows = await transaction
    .select({
      id: placement.id,
      // The worker stamps updated_at with clock_timestamp() when it observes
      // the public outcome. A subsequent update can only move this bound later.
      // Round up in PostgreSQL so a sub-millisecond delay cannot credit a click.
      earliestMs: sql<number>`ceil(extract(epoch from greatest(
        ${snapshot.scheduledAt}, ${review.createdAt}, ${placement.updatedAt}
      )) * 1000)`.mapWith(Number),
    })
    .from(placement)
    .innerJoin(
      snapshot,
      and(
        eq(snapshot.workspaceId, placement.workspaceId),
        eq(snapshot.placementId, placement.id),
        eq(snapshot.revision, placement.currentRevision),
        eq(snapshot.snapshotDigest, placement.approvedDigest),
      ),
    )
    .innerJoin(
      review,
      and(
        eq(review.workspaceId, snapshot.workspaceId),
        eq(review.placementId, snapshot.placementId),
        eq(review.revision, snapshot.revision),
        eq(review.approvedDigest, snapshot.snapshotDigest),
      ),
    )
    .where(
      and(
        eq(placement.workspaceId, workspaceId),
        inArray(placement.id, ids),
        eq(placement.state, "published"),
        eq(snapshot.accountId, accountId),
        eq(snapshot.mode, "youtube_shorts"),
      ),
    )
    .orderBy(placement.id)
    .for("share");
  const earliest = new Map(rows.map((row) => [row.id, row.earliestMs]));
  return clicks.every(({ placementId, clickedAt }) => {
    const start = earliest.get(placementId.toLowerCase());
    return start !== undefined && clickedAt.getTime() >= start;
  });
}
