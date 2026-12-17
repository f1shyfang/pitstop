import "server-only";
import { Temporal } from "@js-temporal/polyfill";
import { and, eq, sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { BillingError } from "@/modules/billing/domain/contracts";
import { DistributionMediaUnavailableError } from "@/modules/creative/infrastructure/distribution-media";
import { loadTikTokDistributionDurationInTransaction } from "@/modules/creative/infrastructure/tiktok-distribution-media";
import { isInitialUnconfirmedReview } from "../application/initial-review";
import { assertLinkedDraftSource } from "../application/linked-drafts";
import {
  type PlacementEditorContext,
  placementEditorContextSchema,
} from "../application/placement-editor-contract";
import { inspectPlacementJobs, toSnapshot } from "../application/scheduling";
import { snapshotDigest } from "../domain/approval";
import { PublishingError } from "../domain/errors";
import { assertScheduleWindow } from "../domain/time";
import { readPlacementEditorDependencies } from "../scheduling-composition";
import { inspectUnusedTikTokPostJob } from "./pilot-publication-cancellation";
import {
  assertDuplicateRiskStillApproved,
  duplicateRiskWarningFromSnapshot,
} from "./pilot-publication-duplicate-risk";
import { assertYouTubeSnapshot } from "./providers/youtube-publication";
import {
  publishingAccounts,
  publishingPlacementSnapshots,
  publishingPlacements,
  publishingReviewRetentions,
} from "./schema";
import { approvedTikTokContext } from "./tiktok-publication-context";

/** Display-only projection. The existing commands independently repeat all
 * membership, snapshot, current dependency, lease and compare-and-swap checks. */
export async function placementEditorContext(
  workspaceId: string,
  placementId: string,
) {
  return withWorkspaceMutation(
    await requireActor(),
    workspaceId,
    "member",
    async (tx, current) => {
      const [placement] = await tx
        .select()
        .from(publishingPlacements)
        .where(
          and(
            eq(publishingPlacements.workspaceId, workspaceId),
            eq(publishingPlacements.id, placementId),
          ),
        )
        .for("update");
      if (!placement)
        throw new IdentityError("NOT_FOUND", "Placement not found.");
      const [stored] = await tx
        .select()
        .from(publishingPlacementSnapshots)
        .where(
          and(
            eq(publishingPlacementSnapshots.workspaceId, workspaceId),
            eq(publishingPlacementSnapshots.placementId, placementId),
            eq(
              publishingPlacementSnapshots.revision,
              placement.currentRevision,
            ),
          ),
        )
        .for("share");
      if (!stored)
        throw new IdentityError(
          "CONFLICT",
          "This placement needs a fresh review.",
        );
      const [account] = await tx
        .select({
          id: publishingAccounts.id,
          label: publishingAccounts.displayName,
          revision: publishingAccounts.revision,
          status: publishingAccounts.status,
        })
        .from(publishingAccounts)
        .where(
          and(
            eq(publishingAccounts.workspaceId, workspaceId),
            eq(publishingAccounts.id, stored.accountId),
          ),
        );
      let initialReview = false;
      let canCancel = false,
        reason: string | null = null;
      let snapshot: ReturnType<typeof toSnapshot> | null = null;
      try {
        snapshot = toSnapshot(stored);
        if (snapshotDigest(snapshot) !== stored.snapshotDigest)
          throw new PublishingError(
            "CONFLICT",
            "The reviewed placement changed.",
          );
        initialReview = await isInitialUnconfirmedReview(
          tx,
          placement,
          stored,
          snapshot,
        );
        const scheduled =
          placement.state === "scheduled" &&
          placement.approvedDigest === stored.snapshotDigest;
        const draft =
          placement.state === "draft" &&
          placement.currentRevision > 1 &&
          !placement.automationRequested &&
          placement.approvedDigest === null &&
          placement.reason === "reschedule_requires_approval" &&
          stored.reviewAuthorUserId !== null;
        if (!scheduled && !draft && !initialReview)
          throw new PublishingError(
            "CONFLICT",
            "Content may have started or this placement is no longer editable.",
          );
        const history = initialReview
          ? { historical: [] }
          : await inspectPlacementJobs(
              tx,
              placement,
              stored,
              inspectUnusedTikTokPostJob,
            );
        if (!initialReview && draft && history.historical.length === 0)
          throw new PublishingError(
            "CONFLICT",
            "The pending review has no proven reschedule history.",
          );
        if (draft) {
          const [retention] = await tx
            .select({ placementId: publishingReviewRetentions.placementId })
            .from(publishingReviewRetentions)
            .where(
              and(
                eq(publishingReviewRetentions.workspaceId, workspaceId),
                eq(publishingReviewRetentions.placementId, placementId),
                eq(
                  publishingReviewRetentions.revision,
                  placement.currentRevision,
                ),
              ),
            );
          if (!retention)
            throw new PublishingError(
              "CONFLICT",
              "The pending review media hold is unavailable.",
            );
        }
        canCancel = true;
      } catch (error) {
        if (!(error instanceof PublishingError)) throw error;
        reason = error.message;
      }
      let durationMs: number | null = null,
        previewPath: string | null = null,
        mediaReady = false;
      if (snapshot) {
        try {
          const { media: ready } = await readPlacementEditorDependencies(
            tx,
            current,
            snapshot,
          );
          if (
            initialReview &&
            placement.currentRevision > 1 &&
            snapshot.mode === "youtube_shorts"
          ) {
            assertLinkedDraftSource(current, snapshot, ready);
          }
          mediaReady = true;
          previewPath = `/api/workspaces/${encodeURIComponent(workspaceId)}/creative/media/${encodeURIComponent(snapshot.mediaId)}/preview?version=${encodeURIComponent(snapshot.assetVersion)}`;
          if (snapshot.mode === "tiktok_direct")
            durationMs = await loadTikTokDistributionDurationInTransaction(
              tx,
              { kind: "user", actor: current.actor, workspace: current },
              {
                creativeVersionId: snapshot.creativeVersionId,
                assetId: ready.mediaId,
                assetVersion: ready.assetVersion,
              },
            );
        } catch (error) {
          const expectedFailure =
            error instanceof DistributionMediaUnavailableError ||
            error instanceof PublishingError ||
            error instanceof IdentityError ||
            error instanceof BillingError;
          if (!initialReview && !expectedFailure) throw error;
          mediaReady = false;
          previewPath = null;
          reason ??= expectedFailure
            ? error.message
            : "Preview is unavailable. Cancellation remains available.";
        }
      }
      let tiktokChoices = null;
      if (snapshot?.mode === "tiktok_direct")
        try {
          const { consent } = approvedTikTokContext(snapshot);
          tiktokChoices = {
            allowComment: consent.allowComment,
            allowDuet: consent.allowDuet,
            allowStitch: consent.allowStitch,
            commercialContent: consent.commercialContent,
            brandOrganic: consent.brandOrganic,
            brandContent: consent.brandContent,
          };
        } catch {
          reason ??= "The original TikTok review is unavailable.";
        }
      let instagramReview:
        | { derivedApprovalId: string; selectedHashtag: string }
        | undefined;
      if (snapshot?.mode === "instagram_reels" && stored.instagramReviewId) {
        const [original] = await tx.execute(
          sql`SELECT derived_approval_id,approved_hashtag FROM publishing_instagram_review_receipts r WHERE workspace_id=${workspaceId}::uuid AND id=${stored.instagramReviewId}::uuid AND result_hash=publishing_instagram_review_receipt_hash(r)`,
        );
        if (original)
          instagramReview = {
            derivedApprovalId: String(original.derived_approval_id),
            selectedHashtag: String(original.approved_hashtag),
          };
      }
      const enabled = process.env.PUBLISHING_RESCHEDULE_ENABLED === "true";
      const canReschedule =
        !initialReview &&
        snapshot?.mode !== "tiktok_inbox" &&
        canCancel &&
        (snapshot?.mode !== "instagram_reels" || Boolean(instagramReview)) &&
        !placement.automationRequested &&
        enabled &&
        mediaReady &&
        account?.status === "connected" &&
        (snapshot?.mode !== "tiktok_direct" ||
          Boolean(durationMs && tiktokChoices));
      if (snapshot?.mode === "tiktok_inbox")
        reason =
          "TikTok Inbox is unavailable while its accounting rule is pending.";
      let initialApproval: PlacementEditorContext["initialApproval"];
      if (
        initialReview &&
        canCancel &&
        mediaReady &&
        previewPath &&
        stored.reviewAuthorUserId === current.actor.userId &&
        stored.reviewExpiresAt &&
        snapshot?.mode === "youtube_shorts" &&
        account?.status === "connected" &&
        typeof snapshot.providerOptions.madeForKids === "boolean" &&
        typeof snapshot.providerOptions.notifySubscribers === "boolean"
      ) {
        try {
          try {
            assertYouTubeSnapshot(snapshot);
          } catch {
            throw new PublishingError(
              "CONFLICT",
              "The original YouTube review is unavailable.",
            );
          }
          await assertDuplicateRiskStillApproved(
            tx,
            current,
            snapshot,
            placement.id,
          );
          const warning = duplicateRiskWarningFromSnapshot(snapshot);
          // The initial-review classifier holds this exact retention row, including
          // for expired reviews that are still eligible for local cancellation.
          const [active] = await tx.execute(sql`
            SELECT floor(extract(epoch FROM clock_timestamp())*1000)::bigint AS now_ms
            FROM publishing_review_retentions r
            WHERE r.workspace_id=${workspaceId}::uuid AND r.placement_id=${placement.id}::uuid
              AND r.revision=${placement.currentRevision} AND r.released_at IS NULL`);
          const nowMs = Number(active?.now_ms);
          if (
            Number.isSafeInteger(nowMs) &&
            stored.reviewExpiresAt.getTime() > nowMs
          ) {
            assertScheduleWindow(
              snapshot.scheduledAt,
              Temporal.Instant.fromEpochMilliseconds(nowMs),
            );
            initialApproval = {
              digest: stored.snapshotDigest,
              expiresAt: stored.reviewExpiresAt.toISOString(),
              creativeVersionId: snapshot.creativeVersionId,
              mediaBytes: snapshot.mediaBytes,
              mediaContentType: snapshot.mediaContentType,
              madeForKids: snapshot.providerOptions.madeForKids,
              notifySubscribers: snapshot.providerOptions.notifySubscribers,
              duplicateRiskCount: warning?.count ?? 0,
              campaignId: snapshot.campaignId ?? null,
              campaignVersion: snapshot.campaignVersion ?? null,
            };
          }
        } catch (error) {
          if (!(error instanceof PublishingError)) throw error;
          reason ??=
            "This approval needs a fresh review. Cancellation remains available.";
        }
      }
      if (initialReview && !initialApproval)
        reason ??=
          "This draft cannot be approved here. You can cancel this review and start a new one.";
      if (canCancel && !canReschedule && !initialReview)
        reason ??= !enabled
          ? "Rescheduling is not enabled."
          : !mediaReady
            ? "Approved media is unavailable. Cancellation remains available."
            : "Reconnect the destination or refresh its approved details before rescheduling.";
      return placementEditorContextSchema.parse({
        workspaceId,
        placementId,
        revision: placement.currentRevision,
        state: placement.state,
        caption: stored.caption,
        mode: stored.mode,
        audience: stored.audience,
        disclosures: stored.disclosures,
        scheduledAt: stored.scheduledAt.toISOString(),
        timeZone: stored.timeZone,
        chosenOffset: stored.chosenOffset,
        account: {
          id: stored.accountId,
          label: account?.label ?? "Original destination",
          revision: account ? String(account.revision) : null,
        },
        media: {
          id: stored.mediaId,
          assetVersion: stored.assetVersion,
          durationMs,
          previewPath,
        },
        canCancel,
        canReschedule,
        ...(initialApproval ? { initialApproval } : {}),
        reason,
        tiktokChoices,
        ...(instagramReview ? { instagramReview } : {}),
      });
    },
  );
}
