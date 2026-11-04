import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { Temporal } from "@js-temporal/polyfill";
import { and, eq, sql } from "drizzle-orm";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { AccountSummary, PlacementSnapshot } from "../contracts";
import {
  assertPlacementCanBeApproved,
  snapshotDigest,
} from "../domain/approval";
import { PublishingError } from "../domain/errors";
import {
  assertScheduleWindow,
  chooseLocalInstant,
  executionDeadline,
} from "../domain/time";
import {
  appendPublishingAudit,
  ensurePublishingAuditActionsRegistered,
} from "../infrastructure/audit";
import {
  publishingCommands,
  publishingJobs,
  publishingPlacementSnapshots,
  publishingPlacements,
  publishingReviewRetentions,
  publishingReviews,
} from "../infrastructure/schema";
import type {
  PlacementCancelRequest,
  PlacementCancelResult,
  PlacementConfirmRequest,
  PlacementConfirmResult,
  PlacementReviewRequest,
  PlacementReviewResult,
} from "../scheduling-contracts";
import type {
  CreativePort,
  CreativeReadyMedia,
  PublishingOwnerContext,
} from "./ports";

export type SchedulingAccount = AccountSummary & { sourceVersion: string };
export type SchedulingCampaign = {
  id: string;
  version: number;
  briefId: string;
  label: string;
  accountIds: string[];
};
export type SchedulingDependencies = {
  creative: CreativePort;
  accounts(tx: AppTx, context: WorkspaceContext): Promise<SchedulingAccount[]>;
  campaign(
    tx: AppTx,
    context: WorkspaceContext,
    id: string,
  ): Promise<SchedulingCampaign>;
  requireEntitlement(tx: AppTx, context: WorkspaceContext): Promise<unknown>;
};
function rows<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : (value as { rows: T[] }).rows;
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, v]) => [key, canonical(v)]),
  );
}
function intentDigest(kind: string, actorId: string, input: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(canonical({ kind, actorId, input })))
    .digest("hex");
}
async function replay<T>(
  tx: AppTx,
  context: WorkspaceContext,
  key: string,
  digest: string,
): Promise<T | null> {
  const [record] = await tx
    .select()
    .from(publishingCommands)
    .where(
      and(
        eq(publishingCommands.workspaceId, context.workspaceId),
        eq(publishingCommands.commandKey, key),
      ),
    )
    .limit(1);
  if (!record) return null;
  if (record.commandDigest !== digest)
    throw new PublishingError(
      "CONFLICT",
      "This command key was already used for a different intent.",
    );
  return record.response as T;
}
async function remember(
  tx: AppTx,
  context: WorkspaceContext,
  key: string,
  digest: string,
  response: unknown,
) {
  await tx.insert(publishingCommands).values({
    workspaceId: context.workspaceId,
    commandKey: key,
    commandDigest: digest,
    response,
  });
}
async function databaseNow(tx: AppTx): Promise<Date> {
  const [row] = rows<{ now: Date | string }>(
    await tx.execute(sql`select clock_timestamp() as now`),
  );
  return new Date(row.now);
}
export async function expirePlacementReviews(tx: AppTx, workspaceId: string) {
  await tx.execute(sql`UPDATE publishing_review_retentions SET released_at=clock_timestamp()
    WHERE workspace_id=${workspaceId}::uuid AND released_at IS NULL AND expires_at<=clock_timestamp()`);
}
function ownerContext(context: WorkspaceContext): PublishingOwnerContext {
  return { kind: "user", actor: context.actor, workspace: context };
}
function assertSameMedia(
  snapshot: PlacementSnapshot,
  media: CreativeReadyMedia,
) {
  if (
    snapshot.creativeVersionId !== media.creativeVersionId ||
    snapshot.mediaId !== media.mediaId ||
    snapshot.assetVersion !== media.assetVersion ||
    snapshot.immutableObjectVersion !== media.immutableObjectVersion ||
    snapshot.mediaSha256 !== media.sha256 ||
    snapshot.mediaBytes !== media.byteLength ||
    snapshot.mediaContentType !== media.contentType ||
    snapshot.sourceRevision !== media.sourceRevision ||
    snapshot.disclosurePolicyRevision !== media.disclosurePolicyRevision ||
    snapshot.executionApprovalId !== media.executionApprovalId ||
    snapshot.provenanceSourceId !== media.provenance.sourceId ||
    snapshot.provenanceApprovalDigest !== media.provenance.approvalDigest
  )
    throw new PublishingError(
      "CONFLICT",
      "Media or its approval provenance changed. Review the placement again.",
    );
  if (
    media.mandatoryDisclosures.some(
      (required) => !snapshot.disclosures.includes(required),
    )
  )
    throw new PublishingError(
      "CONFLICT",
      "Required media disclosures changed. Review the placement again.",
    );
}
function validateProviderOptions(input: PlacementReviewRequest) {
  const allowed: Record<string, readonly string[]> = {
    tiktok_direct: ["disableDuet", "disableStitch", "disableComments"],
    tiktok_inbox: [],
    instagram_reels: ["shareToFeed"],
    youtube_shorts: ["madeForKids", "notifySubscribers"],
    linkedin_video: [],
  };
  if (
    Object.keys(input.providerOptions).some(
      (key) => !allowed[input.mode].includes(key),
    ) ||
    Object.values(input.providerOptions).some(
      (value) => typeof value !== "boolean",
    )
  )
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Unsupported publishing options for this mode.",
    );
}
function currentAccount(
  accounts: SchedulingAccount[],
  id: string,
  mode: PlacementReviewRequest["mode"],
) {
  const account = accounts.find((candidate) => candidate.id === id);
  if (
    !account ||
    account.status !== "connected" ||
    !account.capabilities.some((cap) => cap.mode === mode && cap.available)
  )
    throw new PublishingError(
      "CONFLICT",
      "Choose a currently connected account that supports this mode.",
    );
  return account;
}
type SnapshotRow = typeof publishingPlacementSnapshots.$inferSelect;
function toSnapshot(
  row: SnapshotRow,
): PlacementSnapshot & { assetVersion: string } {
  if (
    !row.assetVersion ||
    !row.immutableObjectVersion ||
    !row.executionApprovalId ||
    !row.provenanceSourceId ||
    !row.provenanceApprovalDigest ||
    !row.accountSourceVersion
  )
    throw new PublishingError(
      "CONFLICT",
      "This legacy placement needs a fresh review before scheduling.",
    );
  return {
    creativeVersionId: row.creativeVersionId,
    mediaId: row.mediaId,
    mediaSha256: row.mediaSha256,
    mediaBytes: Number(row.mediaBytes),
    mediaContentType: row.mediaContentType,
    accountId: row.accountId,
    mode: row.mode as PlacementSnapshot["mode"],
    caption: row.caption,
    audience: row.audience as PlacementSnapshot["audience"],
    disclosures: row.disclosures as string[],
    disclosurePolicyRevision: row.disclosurePolicyRevision,
    sourceRevision: row.sourceRevision,
    providerOptions:
      row.providerOptions as PlacementSnapshot["providerOptions"],
    scheduledAt: row.scheduledAt.toISOString(),
    timeZone: row.timeZone,
    chosenOffset: row.chosenOffset,
    assetVersion: row.assetVersion,
    immutableObjectVersion: row.immutableObjectVersion,
    executionApprovalId: row.executionApprovalId,
    provenanceSourceId: row.provenanceSourceId,
    provenanceApprovalDigest: row.provenanceApprovalDigest,
    accountSourceVersion: row.accountSourceVersion,
    campaignId: row.campaignId,
    campaignVersion: row.campaignVersion,
    campaignBriefId: row.campaignBriefId,
  };
}

export function createSchedulingService(dependencies: SchedulingDependencies) {
  return {
    async review(
      tx: AppTx,
      context: WorkspaceContext,
      input: PlacementReviewRequest,
    ): Promise<PlacementReviewResult> {
      ensurePublishingAuditActionsRegistered();
      const digest = intentDigest("review", context.actor.userId, input);
      const prior = await replay<PlacementReviewResult>(
        tx,
        context,
        input.requestKey,
        digest,
      );
      if (prior) return prior;
      await expirePlacementReviews(tx, context.workspaceId);
      let now = await databaseNow(tx);
      const chosen = chooseLocalInstant(
        input.localDateTime,
        input.timeZone,
        input.chosenOffset,
      );
      assertScheduleWindow(
        chosen.instant,
        Temporal.Instant.from(now.toISOString()),
      );
      if (Date.parse(chosen.instant) <= now.getTime())
        throw new PublishingError(
          "VALIDATION_ERROR",
          "Choose a future publishing time.",
        );
      validateProviderOptions(input);
      const account = currentAccount(
        await dependencies.accounts(tx, context),
        input.accountId,
        input.mode,
      );
      await dependencies.requireEntitlement(tx, context);
      const media = await dependencies.creative.loadReadyVersion(
        tx,
        ownerContext(context),
        {
          creativeVersionId: input.creativeVersionId,
          assetId: input.mediaId,
          assetVersion: input.assetVersion,
          requiredUsage: "publishing_video",
        },
      );
      if (media.workspaceId !== context.workspaceId)
        throw new PublishingError("NOT_FOUND", "Media not found.");
      const campaign = input.campaignId
        ? await dependencies.campaign(tx, context, input.campaignId)
        : null;
      if (
        media.mandatoryDisclosures.some(
          (required) => !input.disclosures.includes(required),
        )
      )
        throw new PublishingError(
          "VALIDATION_ERROR",
          "Acknowledge all required media disclosures before review.",
        );
      const snapshot: PlacementSnapshot = {
        creativeVersionId: media.creativeVersionId,
        mediaId: media.mediaId,
        mediaSha256: media.sha256,
        mediaBytes: media.byteLength,
        mediaContentType: media.contentType,
        accountId: account.id,
        mode: input.mode,
        caption: input.caption,
        audience: input.audience,
        disclosures: [...new Set(input.disclosures)].sort(),
        disclosurePolicyRevision: media.disclosurePolicyRevision,
        sourceRevision: media.sourceRevision,
        providerOptions: input.providerOptions,
        scheduledAt: new Date(chosen.instant).toISOString(),
        timeZone: input.timeZone,
        chosenOffset: chosen.offset,
        assetVersion: media.assetVersion,
        immutableObjectVersion: media.immutableObjectVersion,
        executionApprovalId: media.executionApprovalId,
        provenanceSourceId: media.provenance.sourceId,
        provenanceApprovalDigest: media.provenance.approvalDigest,
        accountSourceVersion: account.sourceVersion,
        campaignId: campaign?.id ?? null,
        campaignVersion: campaign?.version ?? null,
        campaignBriefId: campaign?.briefId ?? null,
      };
      if (campaign && !campaign.accountIds.includes(account.id))
        throw new PublishingError(
          "CONFLICT",
          "The selected account is not part of the approved campaign.",
        );
      assertPlacementCanBeApproved(snapshot);
      now = await databaseNow(tx);
      assertScheduleWindow(
        snapshot.scheduledAt,
        Temporal.Instant.from(now.toISOString()),
      );
      const placementId = randomUUID(),
        revision = 1,
        reviewDigest = snapshotDigest(snapshot),
        expiresAt = new Date(now.getTime() + 15 * 60 * 1000);
      await tx.insert(publishingPlacements).values({
        id: placementId,
        workspaceId: context.workspaceId,
        requestKey: input.requestKey,
        requestDigest: digest,
        draftPayload: {
          creativeVersionId: media.creativeVersionId,
          mediaId: media.mediaId,
          caption: input.caption,
        },
        state: "draft",
        currentRevision: revision,
        createdBy: context.actor.userId,
      });
      await tx.insert(publishingPlacementSnapshots).values({
        ...snapshot,
        workspaceId: context.workspaceId,
        placementId,
        revision,
        scheduledAt: new Date(snapshot.scheduledAt),
        snapshotDigest: reviewDigest,
        reviewExpiresAt: expiresAt,
      });
      await tx.insert(publishingReviewRetentions).values({
        workspaceId: context.workspaceId,
        placementId,
        revision,
        mediaId: media.mediaId,
        creativeVersionId: media.creativeVersionId,
        assetVersion: media.assetVersion,
        expiresAt,
      });
      const result = {
        placementId,
        revision,
        digest: reviewDigest,
        expiresAt: expiresAt.toISOString(),
        snapshot,
        accountLabel: account.displayName,
      };
      await remember(tx, context, input.requestKey, digest, result);
      await appendPublishingAudit(tx, {
        workspaceId: context.workspaceId,
        actorUserId: context.actor.userId,
        actorKind: "user",
        action: "publishing.placement.changed",
        targetType: "placement",
        targetId: placementId,
        metadata: { state: "draft" },
      });
      return result;
    },
    async confirm(
      tx: AppTx,
      context: WorkspaceContext,
      input: PlacementConfirmRequest,
    ): Promise<PlacementConfirmResult> {
      ensurePublishingAuditActionsRegistered();
      const digest = intentDigest("confirm", context.actor.userId, input);
      const prior = await replay<PlacementConfirmResult>(
        tx,
        context,
        input.requestKey,
        digest,
      );
      if (prior) return prior;
      await expirePlacementReviews(tx, context.workspaceId);
      const [placement] = await tx
        .select()
        .from(publishingPlacements)
        .where(
          and(
            eq(publishingPlacements.workspaceId, context.workspaceId),
            eq(publishingPlacements.id, input.placementId),
          ),
        )
        .for("update");
      if (!placement)
        throw new PublishingError("NOT_FOUND", "Placement not found.");
      if (placement.createdBy !== context.actor.userId)
        throw new PublishingError(
          "FORBIDDEN",
          "Only the author of this review can confirm its intent.",
        );
      if (
        placement.state !== "draft" ||
        placement.currentRevision !== input.expectedRevision
      )
        throw new PublishingError(
          "CONFLICT",
          "Placement changed or was already scheduled. Review it again.",
        );
      const [stored] = await tx
        .select()
        .from(publishingPlacementSnapshots)
        .where(
          and(
            eq(publishingPlacementSnapshots.workspaceId, context.workspaceId),
            eq(publishingPlacementSnapshots.placementId, input.placementId),
            eq(publishingPlacementSnapshots.revision, input.expectedRevision),
          ),
        )
        .for("share");
      const now = await databaseNow(tx);
      if (
        !stored ||
        !stored.reviewExpiresAt ||
        stored.reviewExpiresAt.getTime() <= now.getTime()
      )
        throw new PublishingError(
          "CONFLICT",
          "This placement review expired. Review it again before scheduling.",
        );
      const snapshot = toSnapshot(stored);
      if (
        snapshotDigest(snapshot) !== input.reviewDigest ||
        stored.snapshotDigest !== input.reviewDigest
      )
        throw new PublishingError(
          "CONFLICT",
          "The placement changed after review.",
        );
      assertPlacementCanBeApproved(snapshot);
      assertScheduleWindow(
        snapshot.scheduledAt,
        Temporal.Instant.from(now.toISOString()),
      );
      const [hold] = await tx
        .select()
        .from(publishingReviewRetentions)
        .where(
          and(
            eq(publishingReviewRetentions.workspaceId, context.workspaceId),
            eq(publishingReviewRetentions.placementId, input.placementId),
            eq(publishingReviewRetentions.revision, input.expectedRevision),
          ),
        )
        .for("update");
      if (!hold || hold.releasedAt || hold.expiresAt.getTime() <= now.getTime())
        throw new PublishingError(
          "CONFLICT",
          "Media review retention expired. Review the placement again.",
        );
      const account = currentAccount(
        await dependencies.accounts(tx, context),
        snapshot.accountId,
        snapshot.mode,
      );
      if (account.sourceVersion !== snapshot.accountSourceVersion)
        throw new PublishingError(
          "CONFLICT",
          "The selected account changed. Review the placement again.",
        );
      if (snapshot.campaignId) {
        const campaign = await dependencies.campaign(
          tx,
          context,
          snapshot.campaignId,
        );
        if (
          campaign.version !== snapshot.campaignVersion ||
          campaign.briefId !== snapshot.campaignBriefId
        )
          throw new PublishingError(
            "CONFLICT",
            "The approved campaign changed. Review the placement again.",
          );
      }
      await dependencies.requireEntitlement(tx, context);
      const media = await dependencies.creative.loadReadyVersion(
        tx,
        ownerContext(context),
        {
          creativeVersionId: snapshot.creativeVersionId,
          assetId: snapshot.mediaId,
          assetVersion: snapshot.assetVersion,
          requiredUsage: "publishing_video",
        },
      );
      assertSameMedia(snapshot, media);
      await tx.insert(publishingReviews).values({
        workspaceId: context.workspaceId,
        placementId: placement.id,
        revision: stored.revision,
        reviewerId: context.actor.userId,
        approvedDigest: stored.snapshotDigest,
      });
      await tx
        .update(publishingPlacements)
        .set({ approvedDigest: stored.snapshotDigest, updatedAt: now })
        .where(
          and(
            eq(publishingPlacements.workspaceId, context.workspaceId),
            eq(publishingPlacements.id, placement.id),
          ),
        );
      await dependencies.creative.retain(tx, ownerContext(context), {
        placementId: placement.id,
        revision: stored.revision,
        assetId: media.mediaId,
        assetVersion: media.assetVersion,
      });
      const commitNow = await databaseNow(tx);
      if (
        stored.reviewExpiresAt.getTime() <= commitNow.getTime() ||
        hold.expiresAt.getTime() <= commitNow.getTime()
      )
        throw new PublishingError(
          "CONFLICT",
          "This placement review expired before confirmation completed. Review it again.",
        );
      assertScheduleWindow(
        snapshot.scheduledAt,
        Temporal.Instant.from(commitNow.toISOString()),
      );
      const jobId = randomUUID();
      await tx.insert(publishingJobs).values({
        id: jobId,
        workspaceId: context.workspaceId,
        placementId: placement.id,
        initiatorUserId: context.actor.userId,
        jobKind: "publish",
        status: "ready",
        notBefore: new Date(snapshot.scheduledAt),
        placementRevision: stored.revision,
        snapshotDigest: stored.snapshotDigest,
        executionDeadline: new Date(executionDeadline(snapshot.scheduledAt)),
        requiredRole: "member",
      });
      await tx
        .update(publishingPlacements)
        .set({ state: "scheduled", reason: null, updatedAt: now })
        .where(
          and(
            eq(publishingPlacements.workspaceId, context.workspaceId),
            eq(publishingPlacements.id, placement.id),
          ),
        );
      await tx
        .update(publishingReviewRetentions)
        .set({ releasedAt: now })
        .where(
          and(
            eq(publishingReviewRetentions.workspaceId, context.workspaceId),
            eq(publishingReviewRetentions.placementId, placement.id),
            eq(publishingReviewRetentions.revision, stored.revision),
          ),
        );
      const result: PlacementConfirmResult = {
        placementId: placement.id,
        revision: stored.revision,
        state: "scheduled",
        scheduledAt: snapshot.scheduledAt,
        jobId,
      };
      await remember(tx, context, input.requestKey, digest, result);
      await appendPublishingAudit(tx, {
        workspaceId: context.workspaceId,
        actorUserId: context.actor.userId,
        actorKind: "user",
        action: "publishing.placement.changed",
        targetType: "placement",
        targetId: placement.id,
        metadata: { state: "scheduled" },
      });
      return result;
    },
    cancel: (
      tx: AppTx,
      context: WorkspaceContext,
      input: PlacementCancelRequest,
    ) =>
      cancelSchedulingPlacement(
        tx,
        context,
        input,
        dependencies.creative.release,
      ),
  };
}

export async function cancelSchedulingPlacement(
  tx: AppTx,
  context: WorkspaceContext,
  input: PlacementCancelRequest,
  release: CreativePort["release"],
): Promise<PlacementCancelResult> {
  ensurePublishingAuditActionsRegistered();
  const digest = intentDigest("cancel", context.actor.userId, input);
  const prior = await replay<PlacementCancelResult>(
    tx,
    context,
    input.requestKey,
    digest,
  );
  if (prior) return prior;
  const [placement] = await tx
    .select()
    .from(publishingPlacements)
    .where(
      and(
        eq(publishingPlacements.workspaceId, context.workspaceId),
        eq(publishingPlacements.id, input.placementId),
      ),
    )
    .for("update")
    .limit(1);
  if (!placement)
    throw new PublishingError("NOT_FOUND", "Placement not found.");
  if (
    placement.state !== "scheduled" ||
    placement.currentRevision !== input.expectedRevision ||
    !placement.approvedDigest
  )
    throw new PublishingError(
      "CONFLICT",
      "Placement changed or is no longer safely cancellable.",
    );
  const [stored] = await tx
    .select()
    .from(publishingPlacementSnapshots)
    .where(
      and(
        eq(publishingPlacementSnapshots.workspaceId, context.workspaceId),
        eq(publishingPlacementSnapshots.placementId, input.placementId),
        eq(publishingPlacementSnapshots.revision, input.expectedRevision),
      ),
    )
    .limit(1);
  const approvedSnapshot = stored ? toSnapshot(stored) : null;
  if (
    !stored ||
    stored.snapshotDigest !== placement.approvedDigest ||
    !approvedSnapshot ||
    snapshotDigest(approvedSnapshot) !== placement.approvedDigest
  )
    throw new PublishingError(
      "CONFLICT",
      "The approved placement snapshot changed.",
    );
  const jobs = await tx
    .select()
    .from(publishingJobs)
    .where(
      and(
        eq(publishingJobs.workspaceId, context.workspaceId),
        eq(publishingJobs.placementId, placement.id),
      ),
    )
    .for("update")
    .orderBy(publishingJobs.id);
  const [job] = jobs;
  if (
    jobs.length !== 1 ||
    !job ||
    job.jobKind !== "publish" ||
    job.placementRevision !== input.expectedRevision ||
    job.status !== "ready" ||
    job.attempts !== 0 ||
    job.fence !== 0 ||
    job.leaseUntil !== null ||
    job.effectStartedAt !== null ||
    job.snapshotDigest !== placement.approvedDigest
  )
    throw new PublishingError(
      "CONFLICT",
      "Publishing has started or its delivery state is ambiguous.",
    );
  const now = await databaseNow(tx);
  await release(tx, ownerContext(context), {
    placementId: placement.id,
    revision: input.expectedRevision,
    assetId: stored.mediaId,
    assetVersion: approvedSnapshot.assetVersion,
  });
  await tx
    .update(publishingReviewRetentions)
    .set({ releasedAt: now })
    .where(
      and(
        eq(publishingReviewRetentions.workspaceId, context.workspaceId),
        eq(publishingReviewRetentions.placementId, placement.id),
        eq(publishingReviewRetentions.revision, input.expectedRevision),
        sql`${publishingReviewRetentions.releasedAt} IS NULL`,
      ),
    );
  const [completedJob] = await tx
    .update(publishingJobs)
    .set({ status: "complete", reason: "cancelled_by_member" })
    .where(
      and(
        eq(publishingJobs.workspaceId, context.workspaceId),
        eq(publishingJobs.id, job.id),
        eq(publishingJobs.status, "ready"),
        eq(publishingJobs.attempts, 0),
        eq(publishingJobs.fence, 0),
        sql`${publishingJobs.leaseUntil} IS NULL`,
        sql`${publishingJobs.effectStartedAt} IS NULL`,
      ),
    )
    .returning({ id: publishingJobs.id });
  if (!completedJob)
    throw new PublishingError(
      "CONFLICT",
      "Publishing changed before cancellation completed.",
    );
  const [cancelledPlacement] = await tx
    .update(publishingPlacements)
    .set({
      state: "cancelled",
      reason: "cancelled_by_member",
      updatedAt: now,
    })
    .where(
      and(
        eq(publishingPlacements.workspaceId, context.workspaceId),
        eq(publishingPlacements.id, placement.id),
        eq(publishingPlacements.state, "scheduled"),
        eq(publishingPlacements.currentRevision, input.expectedRevision),
      ),
    )
    .returning({ id: publishingPlacements.id });
  if (!cancelledPlacement)
    throw new PublishingError(
      "CONFLICT",
      "Placement changed before cancellation completed.",
    );
  const result: PlacementCancelResult = {
    placementId: placement.id,
    revision: input.expectedRevision,
    state: "cancelled",
  };
  await remember(tx, context, input.requestKey, digest, result);
  await appendPublishingAudit(tx, {
    workspaceId: context.workspaceId,
    actorUserId: context.actor.userId,
    actorKind: "user",
    action: "publishing.placement.changed",
    targetType: "placement",
    targetId: placement.id,
    metadata: { state: "cancelled" },
  });
  return result;
}
