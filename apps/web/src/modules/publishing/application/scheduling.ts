import type {
  DuplicateRiskAcknowledgement,
  DuplicateRiskWarning,
} from "../application/pilot-publication-risk-contract";
import { isInitialUnconfirmedReview } from "./initial-review";
import type { InstagramReviewReceiptHandle } from "./instagram-review-contract";
import {
  assertLinkedDraftSource,
  isFirstLinkedDraftReview,
  lockUnreviewedLinkedDraft,
} from "./linked-drafts";
import type { TikTokDirectConsent } from "./tiktok-publication-contract";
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
  supportsDistributionRevisionMode,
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
  PlacementBatchConfirmRequest,
  PlacementBatchConfirmResult,
  PlacementCancelRequest,
  PlacementCancelResult,
  PlacementConfirmRequest,
  PlacementConfirmResult,
  PlacementRescheduleReviewRequest,
  PlacementRescheduleReviewResult,
  PlacementReviewRequest,
  PlacementReviewResult,
  ReviewedDestination,
} from "../scheduling-contracts";
import { matchesPlacementCancellation } from "../scheduling-contracts";
import type {
  CreativePort,
  CreativeReadyMedia,
  PublishingOwnerContext,
} from "./ports";

export type SchedulingAccount = Omit<AccountSummary, "revision"> & {
  sourceVersion: string;
  revision?: string;
};
export type SchedulingCampaign = {
  id: string;
  version: number;
  briefId: string;
  label: string;
  accountIds: string[];
};
export type SchedulingDependencies = {
  creative: CreativePort;
  creativeForMode?(
    mode: PlacementSnapshot["mode"],
    approvalId?: string,
  ): CreativePort;
  accounts(tx: AppTx, context: WorkspaceContext): Promise<SchedulingAccount[]>;
  campaign(
    tx: AppTx,
    context: WorkspaceContext,
    id: string,
  ): Promise<SchedulingCampaign>;
  requireEntitlement(tx: AppTx, context: WorkspaceContext): Promise<unknown>;
  prepareReviewOptions?(
    tx: AppTx,
    current: WorkspaceContext,
    snapshot: PlacementSnapshot,
    ack?: DuplicateRiskAcknowledgement,
    excludePlacementId?: string,
    tiktokConsent?: TikTokDirectConsent,
    instagramReceipt?: InstagramReviewReceiptHandle,
  ): Promise<PlacementSnapshot["providerOptions"]>;
  assertReviewStillApproved?(
    tx: AppTx,
    current: WorkspaceContext,
    snapshot: PlacementSnapshot,
    placementId: string,
  ): Promise<number | undefined>;
  reviewReceiptId?(snapshot: PlacementSnapshot): string | null;
  reviewExpiry?(snapshot: PlacementSnapshot, defaultExpiry: Date): Date;
  duplicateRiskWarning?(
    snapshot: PlacementSnapshot,
  ): DuplicateRiskWarning | undefined;
  reserveConfirmedPost?(
    tx: AppTx,
    current: WorkspaceContext,
    input: {
      jobId: string;
      placementId: string;
      revision: number;
      snapshotDigest: string;
      snapshot: PlacementSnapshot;
    },
  ): Promise<void>;
  inspectUnusedPostJob?(
    tx: AppTx,
    workspaceId: string,
    job: typeof publishingJobs.$inferSelect,
    historical: boolean,
  ): Promise<boolean>;
  releaseUnusedPost?(
    tx: AppTx,
    current: WorkspaceContext,
    placementId: string,
    revision: number,
  ): Promise<void>;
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
export function intentDigest(kind: string, actorId: string, input: unknown) {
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
    snapshot.provenanceApprovalDigest !== media.provenance.approvalDigest ||
    (media.distributionRevision !== undefined &&
      snapshot.caption !== media.distributionRevision.caption) ||
    snapshot.distributionRevisionId !== media.distributionRevision?.id ||
    snapshot.distributionContentDigest !==
      media.distributionRevision?.contentDigest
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
    account?.status !== "connected" ||
    !account.capabilities.some((cap) => cap.mode === mode && cap.available)
  )
    throw new PublishingError(
      "CONFLICT",
      "Choose a currently connected account that supports this mode.",
    );
  return account;
}
type SnapshotRow = typeof publishingPlacementSnapshots.$inferSelect;
export function toSnapshot(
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
    ...(row.distributionRevisionId
      ? {
          distributionRevisionId: row.distributionRevisionId,
          distributionContentDigest: row.distributionContentDigest!,
        }
      : {}),
  };
}

type PlacementJob = typeof publishingJobs.$inferSelect;
type PlacementRow = typeof publishingPlacements.$inferSelect;
type PlacementSnapshotRow = typeof publishingPlacementSnapshots.$inferSelect;

async function assertNoExecutionEvidence(
  tx: AppTx,
  workspaceId: string,
  placementId: string,
) {
  const [evidence] = rows<{ present: boolean }>(
    await tx.execute(sql`
    SELECT
      EXISTS (SELECT 1 FROM publishing_operation_headers WHERE workspace_id=${workspaceId}::uuid AND placement_id=${placementId}::uuid)
      OR EXISTS (SELECT 1 FROM publishing_attempts WHERE workspace_id=${workspaceId}::uuid AND placement_id=${placementId}::uuid)
      OR EXISTS (SELECT 1 FROM publishing_allowance_reservations WHERE workspace_id=${workspaceId}::uuid AND placement_id=${placementId}::uuid)
      OR EXISTS (SELECT 1 FROM publishing_settlements WHERE workspace_id=${workspaceId}::uuid AND placement_id=${placementId}::uuid)
      OR EXISTS (
        SELECT 1 FROM publishing_evidence_inbox evidence
        JOIN publishing_jobs job ON job.workspace_id=evidence.workspace_id AND job.id=evidence.job_id
        WHERE job.workspace_id=${workspaceId}::uuid AND job.placement_id=${placementId}::uuid
      ) AS present
  `),
  );
  if (evidence?.present)
    throw new PublishingError(
      "CONFLICT",
      "Publishing has execution evidence and its delivery state is ambiguous.",
    );
}

export async function inspectPlacementJobs(
  tx: AppTx,
  placement: PlacementRow,
  currentSnapshot: PlacementSnapshotRow,
  inspectUnusedPostJob?: SchedulingDependencies["inspectUnusedPostJob"],
): Promise<{
  current: PlacementJob | null;
  historical: PlacementJob[];
  currentReadOnly: boolean;
}> {
  const workspaceId = placement.workspaceId;
  await assertNoExecutionEvidence(tx, workspaceId, placement.id);
  const jobs = await tx
    .select()
    .from(publishingJobs)
    .where(
      and(
        eq(publishingJobs.workspaceId, workspaceId),
        eq(publishingJobs.placementId, placement.id),
      ),
    )
    .for("update")
    .orderBy(publishingJobs.id);
  const snapshots = await tx
    .select()
    .from(publishingPlacementSnapshots)
    .where(
      and(
        eq(publishingPlacementSnapshots.workspaceId, workspaceId),
        eq(publishingPlacementSnapshots.placementId, placement.id),
      ),
    );
  const approvals = await tx
    .select()
    .from(publishingReviews)
    .where(
      and(
        eq(publishingReviews.workspaceId, workspaceId),
        eq(publishingReviews.placementId, placement.id),
      ),
    );
  const snapshotByRevision = new Map(
    snapshots.map((snapshot) => [snapshot.revision, snapshot]),
  );
  const approvalByRevision = new Map(
    approvals.map((approval) => [approval.revision, approval]),
  );
  let current: PlacementJob | null = null;
  let currentReadOnly = false;
  const historical: PlacementJob[] = [];
  for (const job of jobs) {
    const revision = job.placementRevision;
    const readOnly =
      (await inspectUnusedPostJob?.(
        tx,
        workspaceId,
        job,
        revision !== placement.currentRevision,
      )) ?? false;
    if (
      revision === placement.currentRevision &&
      placement.state === "scheduled"
    ) {
      if (
        current ||
        job.jobKind !== "publish" ||
        (!readOnly &&
          (job.status !== "ready" ||
            job.attempts !== 0 ||
            job.fence !== 0 ||
            job.leaseUntil !== null ||
            job.effectStartedAt !== null)) ||
        !placement.approvedDigest ||
        job.snapshotDigest !== placement.approvedDigest ||
        currentSnapshot.snapshotDigest !== placement.approvedDigest ||
        snapshotDigest(toSnapshot(currentSnapshot)) !==
          placement.approvedDigest ||
        approvalByRevision.get(revision)?.approvedDigest !==
          placement.approvedDigest
      )
        throw new PublishingError(
          "CONFLICT",
          "Publishing has started or its delivery state is ambiguous.",
        );
      current = job;
      currentReadOnly = readOnly;
      continue;
    }
    if (
      revision === null ||
      revision >= placement.currentRevision ||
      job.jobKind !== "publish" ||
      (!readOnly &&
        (job.status !== "complete" ||
          job.reason !== "rescheduled_before_claim" ||
          job.attempts !== 0 ||
          job.fence !== 0 ||
          job.leaseUntil !== null ||
          job.effectStartedAt !== null))
    )
      throw new PublishingError(
        "CONFLICT",
        "Publishing has started or its delivery state is ambiguous.",
      );
    const historicalSnapshot = snapshotByRevision.get(revision);
    const historicalApproval = approvalByRevision.get(revision);
    if (
      !historicalSnapshot ||
      historicalSnapshot.snapshotDigest !== job.snapshotDigest ||
      snapshotDigest(toSnapshot(historicalSnapshot)) !== job.snapshotDigest ||
      historicalApproval?.approvedDigest !== job.snapshotDigest
    )
      throw new PublishingError(
        "CONFLICT",
        "Publishing history cannot be proven safe to change.",
      );
    historical.push(job);
  }
  if (
    placement.state === "scheduled" &&
    (!current || jobs.length !== historical.length + 1)
  )
    throw new PublishingError(
      "CONFLICT",
      "The approved placement has no single pristine current delivery job.",
    );
  if (
    placement.state === "draft" &&
    (current || jobs.length !== historical.length)
  )
    throw new PublishingError(
      "CONFLICT",
      "The pending review has ambiguous delivery history.",
    );
  return { current, historical, currentReadOnly };
}

export async function validateCurrentDependencies(
  tx: AppTx,
  context: WorkspaceContext,
  dependencies: SchedulingDependencies,
  snapshot: PlacementSnapshot & { assetVersion: string },
) {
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
      campaign.briefId !== snapshot.campaignBriefId ||
      !campaign.accountIds.includes(snapshot.accountId)
    )
      throw new PublishingError(
        "CONFLICT",
        "The approved campaign changed. Review the placement again.",
      );
  }
  await dependencies.requireEntitlement(tx, context);
  const media = await (
    dependencies.creativeForMode?.(
      snapshot.mode,
      snapshot.executionApprovalId,
    ) ?? dependencies.creative
  ).loadReadyVersion(tx, ownerContext(context), {
    creativeVersionId: snapshot.creativeVersionId,
    ...(snapshot.distributionRevisionId
      ? { distributionRevisionId: snapshot.distributionRevisionId }
      : {}),
    assetId: snapshot.mediaId,
    assetVersion: snapshot.assetVersion,
    requiredUsage: "publishing_video",
  });
  if (media.workspaceId !== context.workspaceId)
    throw new PublishingError("NOT_FOUND", "Media not found.");
  assertSameMedia(snapshot, media);
  return { account, media };
}

export function createSchedulingService(dependencies: SchedulingDependencies) {
  async function inspectNewReviewMaterial(
    tx: AppTx,
    context: WorkspaceContext,
    input: PlacementReviewRequest,
  ) {
    if (
      input.distributionRevisionId &&
      !supportsDistributionRevisionMode(input.mode)
    )
      throw new PublishingError(
        "PROVIDER_UNAVAILABLE",
        "Distribution content revisions are available only for YouTube Shorts and TikTok Direct.",
      );
    const now = await databaseNow(tx);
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
    const media = await (
      dependencies.creativeForMode?.(
        input.mode,
        input.instagramReview?.derivedApprovalId,
      ) ?? dependencies.creative
    ).loadReadyVersion(tx, ownerContext(context), {
      creativeVersionId: input.creativeVersionId,
      ...(input.distributionRevisionId
        ? { distributionRevisionId: input.distributionRevisionId }
        : {}),
      assetId: input.mediaId,
      assetVersion: input.assetVersion,
      requiredUsage: "publishing_video",
    });
    if (media.workspaceId !== context.workspaceId)
      throw new PublishingError("NOT_FOUND", "Media not found.");
    if (
      input.distributionRevisionId !== media.distributionRevision?.id ||
      (media.distributionRevision &&
        input.caption !== media.distributionRevision.caption)
    )
      throw new PublishingError(
        "CONFLICT",
        "The selected distribution content changed.",
      );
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
    const proposedSnapshot: PlacementSnapshot = {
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
      ...(media.distributionRevision
        ? {
            distributionRevisionId: media.distributionRevision.id,
            distributionContentDigest: media.distributionRevision.contentDigest,
          }
        : {}),
    };
    return { account, media, campaign, proposedSnapshot };
  }
  async function inspectRescheduleReviewMaterial(
    tx: AppTx,
    context: WorkspaceContext,
    input: PlacementRescheduleReviewRequest,
  ) {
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
    if (
      placement.currentRevision !== input.expectedRevision ||
      !["scheduled", "draft"].includes(placement.state)
    )
      throw new PublishingError(
        "CONFLICT",
        "Placement changed. Review its current revision again.",
      );
    if (placement.automationRequested)
      throw new PublishingError(
        "CONFLICT",
        "Automated placements cannot use manual reschedule review.",
      );
    const [stored] = await tx
      .select()
      .from(publishingPlacementSnapshots)
      .where(
        and(
          eq(publishingPlacementSnapshots.workspaceId, context.workspaceId),
          eq(publishingPlacementSnapshots.placementId, placement.id),
          eq(publishingPlacementSnapshots.revision, placement.currentRevision),
        ),
      )
      .for("share");
    if (!stored)
      throw new PublishingError(
        "CONFLICT",
        "The current placement snapshot is missing.",
      );
    const oldSnapshot = toSnapshot(stored);
    if (snapshotDigest(oldSnapshot) !== stored.snapshotDigest)
      throw new PublishingError(
        "CONFLICT",
        "The current placement snapshot changed after review.",
      );
    const history = await inspectPlacementJobs(
      tx,
      placement,
      stored,
      dependencies.inspectUnusedPostJob,
    );
    const approvedDigest = placement.approvedDigest;
    if (placement.state === "draft" && history.historical.length === 0)
      throw new PublishingError(
        "CONFLICT",
        "Only a pending reschedule review can be refreshed.",
      );
    if (
      placement.state === "draft" &&
      (placement.currentRevision <= 1 ||
        placement.approvedDigest !== null ||
        placement.reason !== "reschedule_requires_approval" ||
        stored.reviewAuthorUserId === null)
    )
      throw new PublishingError(
        "CONFLICT",
        "The pending review is not a reschedule-created draft.",
      );
    if (
      placement.state === "scheduled" &&
      (!approvedDigest || stored.snapshotDigest !== approvedDigest)
    )
      throw new PublishingError(
        "CONFLICT",
        "The approved placement snapshot changed.",
      );
    const now = await databaseNow(tx);
    const chosen = chooseLocalInstant(
      input.localDateTime,
      input.timeZone,
      input.chosenOffset,
    );
    const nextCandidate: PlacementSnapshot & { assetVersion: string } = {
      ...oldSnapshot,
      scheduledAt: new Date(chosen.instant).toISOString(),
      timeZone: input.timeZone,
      chosenOffset: chosen.offset,
    };
    assertScheduleWindow(
      nextCandidate.scheduledAt,
      Temporal.Instant.from(now.toISOString()),
    );
    if (Date.parse(nextCandidate.scheduledAt) <= now.getTime())
      throw new PublishingError(
        "VALIDATION_ERROR",
        "Choose a future publishing time.",
      );
    assertPlacementCanBeApproved(nextCandidate);
    const [oldHold] = await tx
      .select()
      .from(publishingReviewRetentions)
      .where(
        and(
          eq(publishingReviewRetentions.workspaceId, context.workspaceId),
          eq(publishingReviewRetentions.placementId, placement.id),
          eq(publishingReviewRetentions.revision, placement.currentRevision),
        ),
      )
      .for("update");
    if (placement.state === "draft" && !oldHold)
      throw new PublishingError(
        "CONFLICT",
        "The pending review media hold is missing.",
      );
    const { account, media } = await validateCurrentDependencies(
      tx,
      context,
      dependencies,
      nextCandidate,
    );
    return {
      placement,
      stored,
      oldSnapshot,
      history,
      approvedDigest,
      now,
      nextCandidate,
      oldHold,
      account,
      media,
    };
  }
  const reviewCommands = {
    async inspectReviewMaterial(
      tx: AppTx,
      context: WorkspaceContext,
      input: PlacementReviewRequest,
    ) {
      const material = await inspectNewReviewMaterial(tx, context, input);
      return material.proposedSnapshot;
    },
    async inspectRescheduleMaterial(
      tx: AppTx,
      context: WorkspaceContext,
      input: PlacementRescheduleReviewRequest,
    ) {
      const material = await inspectRescheduleReviewMaterial(
        tx,
        context,
        input,
      );
      return material.nextCandidate;
    },
    async review(
      tx: AppTx,
      context: WorkspaceContext,
      input: PlacementReviewRequest,
      instagramReceipt?: InstagramReviewReceiptHandle,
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
      const saved = input.draft
        ? await lockUnreviewedLinkedDraft(
            tx,
            context,
            input.draft.id,
            input.draft.expectedRevision,
          )
        : null;
      if (
        saved &&
        (saved.payload.creativeVersionId !== input.creativeVersionId ||
          saved.payload.mediaId !== input.mediaId ||
          saved.payload.assetVersion !== input.assetVersion ||
          saved.payload.caption !== input.caption ||
          saved.payload.distributionRevisionId !== input.distributionRevisionId)
      )
        throw new PublishingError(
          "CONFLICT",
          "Review the exact source and caption saved in this draft.",
        );
      await expirePlacementReviews(tx, context.workspaceId);
      const { account, media, campaign, proposedSnapshot } =
        await inspectNewReviewMaterial(tx, context, input);
      if (saved) assertLinkedDraftSource(context, saved.payload, media);
      const snapshot: PlacementSnapshot = {
        ...proposedSnapshot,
        providerOptions:
          (await dependencies.prepareReviewOptions?.(
            tx,
            context,
            proposedSnapshot,
            input.duplicateRiskAcknowledgement,
            undefined,
            input.tiktokDirectConsent,
            instagramReceipt,
          )) ?? proposedSnapshot.providerOptions,
      };
      if (campaign && !campaign.accountIds.includes(account.id))
        throw new PublishingError(
          "CONFLICT",
          "The selected account is not part of the approved campaign.",
        );
      assertPlacementCanBeApproved(snapshot);
      const now = await databaseNow(tx);
      assertScheduleWindow(
        snapshot.scheduledAt,
        Temporal.Instant.from(now.toISOString()),
      );
      const placementId = saved?.placement.id ?? randomUUID(),
        revision = saved ? saved.placement.currentRevision + 1 : 1,
        reviewDigest = snapshotDigest(snapshot),
        expiresAt =
          dependencies.reviewExpiry?.(
            snapshot,
            new Date(now.getTime() + 15 * 60 * 1000),
          ) ?? new Date(now.getTime() + 15 * 60 * 1000);
      if (saved) {
        const [updated] = await tx
          .update(publishingPlacements)
          .set({ currentRevision: revision, updatedAt: sql`now()` })
          .where(
            and(
              eq(publishingPlacements.workspaceId, context.workspaceId),
              eq(publishingPlacements.id, placementId),
              eq(
                publishingPlacements.currentRevision,
                saved.placement.currentRevision,
              ),
              eq(publishingPlacements.state, "draft"),
            ),
          )
          .returning({ id: publishingPlacements.id });
        if (!updated)
          throw new PublishingError(
            "CONFLICT",
            "This draft changed before review.",
          );
      } else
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
        instagramReviewId: dependencies.reviewReceiptId?.(snapshot) ?? null,
        workspaceId: context.workspaceId,
        placementId,
        revision,
        scheduledAt: new Date(snapshot.scheduledAt),
        snapshotDigest: reviewDigest,
        reviewExpiresAt: expiresAt,
        reviewAuthorUserId: context.actor.userId,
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
        duplicateRiskWarning: dependencies.duplicateRiskWarning?.(snapshot),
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
    async reviewReschedule(
      tx: AppTx,
      context: WorkspaceContext,
      input: PlacementRescheduleReviewRequest,
      instagramReceipt?: InstagramReviewReceiptHandle,
    ): Promise<PlacementRescheduleReviewResult> {
      ensurePublishingAuditActionsRegistered();
      const digest = intentDigest(
        "reschedule-review",
        context.actor.userId,
        input,
      );
      const prior = await replay<PlacementRescheduleReviewResult>(
        tx,
        context,
        input.requestKey,
        digest,
      );
      if (prior) return prior;
      await expirePlacementReviews(tx, context.workspaceId);
      const {
        placement,
        stored,
        oldSnapshot,
        history,
        approvedDigest,
        now,
        nextCandidate,
        oldHold,
        account,
        media,
      } = await inspectRescheduleReviewMaterial(tx, context, input);
      const nextSnapshot = {
        ...nextCandidate,
        providerOptions:
          (await dependencies.prepareReviewOptions?.(
            tx,
            context,
            nextCandidate,
            input.duplicateRiskAcknowledgement,
            placement.id,
            input.tiktokDirectConsent,
            instagramReceipt,
          )) ?? nextCandidate.providerOptions,
      };
      const revision = placement.currentRevision + 1;
      const reviewDigest = snapshotDigest(nextSnapshot);
      if (placement.state === "scheduled") {
        if (!approvedDigest)
          throw new PublishingError(
            "CONFLICT",
            "The approved placement digest is missing.",
          );
        const job = history.current;
        if (!job)
          throw new PublishingError(
            "CONFLICT",
            "The approved placement has no current delivery job.",
          );
        const [retired] = await tx
          .update(publishingJobs)
          .set({
            status: "complete",
            reason: history.currentReadOnly
              ? "rescheduled_before_content"
              : "rescheduled_before_claim",
          })
          .where(
            and(
              eq(publishingJobs.workspaceId, context.workspaceId),
              eq(publishingJobs.id, job.id),
              eq(publishingJobs.placementId, placement.id),
              eq(publishingJobs.placementRevision, placement.currentRevision),
              eq(publishingJobs.snapshotDigest, approvedDigest),
              eq(publishingJobs.status, job.status),
              eq(publishingJobs.attempts, job.attempts),
              eq(publishingJobs.fence, job.fence),
              sql`${publishingJobs.leaseUntil} IS NULL`,
              job.effectStartedAt === null
                ? sql`${publishingJobs.effectStartedAt} IS NULL`
                : sql`${publishingJobs.effectStartedAt} IS NOT NULL`,
            ),
          )
          .returning({ id: publishingJobs.id });
        if (!retired)
          throw new PublishingError(
            "CONFLICT",
            "Publishing changed before the new review could be saved.",
          );
        await dependencies.releaseUnusedPost?.(
          tx,
          context,
          placement.id,
          placement.currentRevision,
        );
        await (
          dependencies.creativeForMode?.(
            oldSnapshot.mode,
            oldSnapshot.executionApprovalId,
          ) ?? dependencies.creative
        ).release(tx, ownerContext(context), {
          placementId: placement.id,
          revision: placement.currentRevision,
          assetId: media.mediaId,
          assetVersion: media.assetVersion,
        });
      }
      const commitNow = await databaseNow(tx);
      assertScheduleWindow(
        nextSnapshot.scheduledAt,
        Temporal.Instant.from(commitNow.toISOString()),
      );
      if (Date.parse(nextSnapshot.scheduledAt) <= commitNow.getTime())
        throw new PublishingError(
          "VALIDATION_ERROR",
          "Choose a future publishing time.",
        );
      const expiresAt =
        dependencies.reviewExpiry?.(
          nextSnapshot,
          new Date(commitNow.getTime() + 15 * 60 * 1000),
        ) ?? new Date(commitNow.getTime() + 15 * 60 * 1000);
      if (oldHold && !oldHold.releasedAt)
        await tx
          .update(publishingReviewRetentions)
          .set({ releasedAt: commitNow })
          .where(
            and(
              eq(publishingReviewRetentions.workspaceId, context.workspaceId),
              eq(publishingReviewRetentions.placementId, placement.id),
              eq(
                publishingReviewRetentions.revision,
                placement.currentRevision,
              ),
              sql`${publishingReviewRetentions.releasedAt} IS NULL`,
            ),
          );
      const [updatedPlacement] = await tx
        .update(publishingPlacements)
        .set({
          state: "draft",
          currentRevision: revision,
          approvedDigest: null,
          reason: "reschedule_requires_approval",
          updatedAt: commitNow,
        })
        .where(
          and(
            eq(publishingPlacements.workspaceId, context.workspaceId),
            eq(publishingPlacements.id, placement.id),
            eq(publishingPlacements.currentRevision, input.expectedRevision),
            eq(publishingPlacements.state, placement.state),
          ),
        )
        .returning({ id: publishingPlacements.id });
      if (!updatedPlacement)
        throw new PublishingError(
          "CONFLICT",
          "Placement changed before the new review could be saved.",
        );
      await tx.insert(publishingPlacementSnapshots).values({
        ...nextSnapshot,
        instagramReviewId: dependencies.reviewReceiptId?.(nextSnapshot) ?? null,
        workspaceId: context.workspaceId,
        placementId: placement.id,
        revision,
        scheduledAt: new Date(nextSnapshot.scheduledAt),
        snapshotDigest: reviewDigest,
        reviewExpiresAt: expiresAt,
        reviewAuthorUserId: context.actor.userId,
      });
      await tx.insert(publishingReviewRetentions).values({
        workspaceId: context.workspaceId,
        placementId: placement.id,
        revision,
        mediaId: media.mediaId,
        creativeVersionId: media.creativeVersionId,
        assetVersion: media.assetVersion,
        expiresAt,
      });
      const result: PlacementRescheduleReviewResult = {
        placementId: placement.id,
        revision,
        digest: reviewDigest,
        expiresAt: expiresAt.toISOString(),
        snapshot: nextSnapshot,
        duplicateRiskWarning: dependencies.duplicateRiskWarning?.(nextSnapshot),
        accountLabel: account.displayName,
        state: "draft",
      };
      await remember(tx, context, input.requestKey, digest, result);
      await appendPublishingAudit(tx, {
        workspaceId: context.workspaceId,
        actorUserId: context.actor.userId,
        actorKind: "user",
        action: "publishing.placement.changed",
        targetType: "placement",
        targetId: placement.id,
        metadata: { state: "draft" },
      });
      return result;
    },
  };

  async function confirmDestination(
    tx: AppTx,
    context: WorkspaceContext,
    input: ReviewedDestination,
    command:
      | { key: string; digest: string }
      | { siblings: readonly { snapshot: PlacementSnapshot }[] },
  ) {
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
    const reviewAuthor =
      stored?.reviewAuthorUserId ??
      (stored?.revision === 1 ? placement.createdBy : null);
    if (reviewAuthor !== context.actor.userId)
      throw new PublishingError(
        "FORBIDDEN",
        "Only the author of this review can confirm its intent.",
      );
    const now = await databaseNow(tx);
    if (
      !stored?.reviewExpiresAt ||
      stored.reviewExpiresAt.getTime() <= now.getTime()
    )
      throw new PublishingError(
        "CONFLICT",
        "This placement review expired. Review it again before scheduling.",
      );
    const snapshot = toSnapshot(stored);
    if ("siblings" in command) {
      if (placement.automationRequested)
        throw new PublishingError(
          "CONFLICT",
          "Only manual placements can be confirmed together.",
        );
      for (const previous of command.siblings) {
        if (previous.snapshot.creativeVersionId !== snapshot.creativeVersionId)
          throw new PublishingError(
            "CONFLICT",
            "Choose destinations for the same creative version.",
          );
        if (
          previous.snapshot.accountId === snapshot.accountId &&
          previous.snapshot.mode === snapshot.mode
        )
          throw new PublishingError(
            "CONFLICT",
            "Choose each account and publishing mode only once.",
          );
      }
    }
    const firstLinkedReview =
      stored.revision > 1 &&
      stored.reviewAuthorUserId === context.actor.userId &&
      (await isFirstLinkedDraftReview(tx, context, placement, snapshot));
    if (stored.revision > 1 && !firstLinkedReview) {
      if (
        placement.automationRequested ||
        placement.approvedDigest !== null ||
        placement.reason !== "reschedule_requires_approval"
      )
        throw new PublishingError(
          "CONFLICT",
          "Automated placements cannot use manual reschedule review.",
        );
      const history = await inspectPlacementJobs(
        tx,
        placement,
        stored,
        dependencies.inspectUnusedPostJob,
      );
      if (history.historical.length === 0)
        throw new PublishingError(
          "CONFLICT",
          "The pending review has no proven reschedule history.",
        );
    }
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
    if (
      firstLinkedReview &&
      (hold.creativeVersionId !== snapshot.creativeVersionId ||
        hold.mediaId !== snapshot.mediaId ||
        hold.assetVersion !== snapshot.assetVersion)
    )
      throw new PublishingError(
        "CONFLICT",
        "The linked draft review retention changed.",
      );
    const { media } = await validateCurrentDependencies(
      tx,
      context,
      dependencies,
      snapshot,
    );
    if (firstLinkedReview)
      assertLinkedDraftSource(
        context,
        {
          creativeVersionId: snapshot.creativeVersionId,
          mediaId: snapshot.mediaId,
          assetVersion: snapshot.assetVersion,
          caption: snapshot.caption,
          ...(snapshot.distributionRevisionId
            ? { distributionRevisionId: snapshot.distributionRevisionId }
            : {}),
        },
        media,
      );
    const providerValidUntil = await dependencies.assertReviewStillApproved?.(
      tx,
      context,
      snapshot,
      placement.id,
    );
    let expiresAt = Math.min(
      stored.reviewExpiresAt.getTime(),
      hold.expiresAt.getTime(),
    );
    if (
      dependencies.assertReviewStillApproved &&
      (snapshot.mode === "instagram_reels" || snapshot.mode === "tiktok_direct")
    ) {
      if (
        typeof providerValidUntil !== "number" ||
        !Number.isSafeInteger(providerValidUntil)
      )
        throw new PublishingError(
          "CONFLICT",
          "The provider review deadline is unavailable. Request a fresh review.",
        );
      expiresAt = Math.min(expiresAt, providerValidUntil);
    }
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
    await (
      dependencies.creativeForMode?.(
        snapshot.mode,
        snapshot.executionApprovalId,
      ) ?? dependencies.creative
    ).retain(tx, ownerContext(context), {
      placementId: placement.id,
      revision: stored.revision,
      assetId: media.mediaId,
      assetVersion: media.assetVersion,
    });
    const commitNow = await databaseNow(tx);
    if (expiresAt <= commitNow.getTime())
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
    if ("key" in command)
      await remember(tx, context, command.key, command.digest, result);
    await appendPublishingAudit(tx, {
      workspaceId: context.workspaceId,
      actorUserId: context.actor.userId,
      actorKind: "user",
      action: "publishing.placement.changed",
      targetType: "placement",
      targetId: placement.id,
      metadata: { state: "scheduled" },
    });
    await dependencies.reserveConfirmedPost?.(tx, context, {
      jobId,
      placementId: placement.id,
      revision: stored.revision,
      snapshotDigest: stored.snapshotDigest,
      snapshot,
    });
    return {
      result,
      snapshot,
      expiresAt,
    };
  }

  return {
    ...reviewCommands,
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
      const approval = await confirmDestination(tx, context, input, {
        key: input.requestKey,
        digest,
      });
      // Reservation and the final writes can wait past any captured approval.
      // Reuse the original bounds rather than matching this newly scheduled
      // placement against its own duplicate-risk evidence.
      const now = await databaseNow(tx);
      if (approval.expiresAt <= now.getTime())
        throw new PublishingError(
          "CONFLICT",
          "This placement review expired before confirmation completed. Review it again.",
        );
      assertScheduleWindow(
        approval.snapshot.scheduledAt,
        Temporal.Instant.from(now.toISOString()),
      );
      return approval.result;
    },
    async confirmBatch(
      tx: AppTx,
      context: WorkspaceContext,
      input: PlacementBatchConfirmRequest,
    ): Promise<PlacementBatchConfirmResult> {
      ensurePublishingAuditActionsRegistered();
      const { requestKey, destinations } = input;
      if (
        input.consent !== true ||
        destinations.length < 2 ||
        destinations.length > 20 ||
        new Set(destinations.map((row) => row.placementId.toLowerCase()))
          .size !== destinations.length
      )
        throw new PublishingError(
          "VALIDATION_ERROR",
          "Confirm two to twenty different reviewed placements.",
        );
      const digest = intentDigest("confirm-batch", context.actor.userId, input);
      const prior = await replay<PlacementBatchConfirmResult>(
        tx,
        context,
        requestKey,
        digest,
      );
      if (prior) return prior;
      await expirePlacementReviews(tx, context.workspaceId);
      // All approvals, active holds, jobs, audits and Pilot reservations use
      // this one locked workspace transaction. A group has one command receipt.
      const approvals: Awaited<ReturnType<typeof confirmDestination>>[] = [];
      for (const destination of destinations) {
        const approval = await confirmDestination(tx, context, destination, {
          siblings: approvals,
        });
        approvals.push(approval);
      }
      for (const approval of approvals) {
        const { result, snapshot } = approval;
        const validUntilMs = await dependencies.assertReviewStillApproved?.(
          tx,
          context,
          snapshot,
          result.placementId,
        );
        // Provider receipts and credential headroom can end before the
        // placement hold. Carry the earliest bound through the final write.
        if (
          snapshot.mode === "instagram_reels" ||
          snapshot.mode === "tiktok_direct"
        ) {
          if (
            typeof validUntilMs !== "number" ||
            !Number.isSafeInteger(validUntilMs)
          )
            throw new PublishingError(
              "CONFLICT",
              "The provider review deadline is unavailable. Request a fresh review.",
            );
          approval.expiresAt = Math.min(approval.expiresAt, validUntilMs);
        }
      }

      const result = { placements: approvals.map((row) => row.result) };
      await remember(tx, context, requestKey, digest, result);
      // An early review can expire while a later reservation is waiting.
      const now = await databaseNow(tx);
      const instant = Temporal.Instant.from(now.toISOString());
      for (const approval of approvals) {
        if (approval.expiresAt <= now.getTime())
          throw new PublishingError(
            "CONFLICT",
            "A destination review expired. Review the affected placement again.",
          );
        assertScheduleWindow(approval.snapshot.scheduledAt, instant);
      }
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
        dependencies.releaseUnusedPost,
        dependencies.inspectUnusedPostJob,
      ),
  };
}

export async function cancelSchedulingPlacement(
  tx: AppTx,
  context: WorkspaceContext,
  input: PlacementCancelRequest,
  release: CreativePort["release"],
  releaseUnusedPost?: SchedulingDependencies["releaseUnusedPost"],
  inspectUnusedPostJob?: SchedulingDependencies["inspectUnusedPostJob"],
): Promise<PlacementCancelResult> {
  ensurePublishingAuditActionsRegistered();
  const digest = intentDigest("cancel", context.actor.userId, input);
  const prior = await replay<unknown>(tx, context, input.requestKey, digest);
  if (prior !== null) {
    if (
      !matchesPlacementCancellation(
        prior,
        input.placementId,
        input.expectedRevision,
      )
    )
      throw new PublishingError(
        "CONFLICT",
        "The saved cancellation no longer matches this placement.",
      );
    return prior;
  }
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
    placement.currentRevision !== input.expectedRevision ||
    (input.expectedState !== undefined &&
      placement.state !== input.expectedState)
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
  const currentSnapshot = stored ? toSnapshot(stored) : null;
  if (
    !stored ||
    !currentSnapshot ||
    snapshotDigest(currentSnapshot) !== stored.snapshotDigest
  )
    throw new PublishingError(
      "CONFLICT",
      "The placement snapshot changed after review.",
    );
  const initialReview = await isInitialUnconfirmedReview(
    tx,
    placement,
    stored,
    currentSnapshot,
  );
  if (initialReview && input.expectedState !== "draft")
    throw new PublishingError(
      "CONFLICT",
      "Review the unconfirmed placement before cancelling it.",
    );
  const scheduled = placement.state === "scheduled";
  const approvedDigest = placement.approvedDigest;
  const revisedDraft =
    !initialReview && placement.state === "draft" && input.expectedRevision > 1;
  if (!scheduled && !revisedDraft && !initialReview)
    throw new PublishingError(
      "CONFLICT",
      "Placement is no longer safely cancellable.",
    );
  if (
    scheduled &&
    (!approvedDigest || approvedDigest !== stored.snapshotDigest)
  )
    throw new PublishingError(
      "CONFLICT",
      "The approved placement snapshot changed.",
    );
  if (
    revisedDraft &&
    (placement.automationRequested ||
      placement.approvedDigest !== null ||
      placement.reason !== "reschedule_requires_approval" ||
      stored.reviewAuthorUserId === null)
  )
    throw new PublishingError(
      "CONFLICT",
      "The pending review is not a cancellable manual reschedule.",
    );
  const history = initialReview
    ? { current: null, historical: [] }
    : await inspectPlacementJobs(tx, placement, stored, inspectUnusedPostJob);
  if (revisedDraft && history.historical.length === 0)
    throw new PublishingError(
      "CONFLICT",
      "The pending review has no proven reschedule history.",
    );
  const [hold] = await tx
    .select()
    .from(publishingReviewRetentions)
    .where(
      and(
        eq(publishingReviewRetentions.workspaceId, context.workspaceId),
        eq(publishingReviewRetentions.placementId, placement.id),
        eq(publishingReviewRetentions.revision, input.expectedRevision),
      ),
    )
    .for("update");
  if ((revisedDraft || initialReview) && !hold)
    throw new PublishingError(
      "CONFLICT",
      "The pending review media hold is missing.",
    );
  if (scheduled) {
    if (!approvedDigest)
      throw new PublishingError(
        "CONFLICT",
        "The approved placement digest is missing.",
      );
    const job = history.current;
    if (!job)
      throw new PublishingError(
        "CONFLICT",
        "The approved placement has no current delivery job.",
      );
    if (currentSnapshot.mode !== "instagram_reels") {
      await release(tx, ownerContext(context), {
        placementId: placement.id,
        revision: input.expectedRevision,
        assetId: stored.mediaId,
        assetVersion: currentSnapshot.assetVersion,
      });
    }
    const [completedJob] = await tx
      .update(publishingJobs)
      .set({ status: "complete", reason: "cancelled_by_member" })
      .where(
        and(
          eq(publishingJobs.workspaceId, context.workspaceId),
          eq(publishingJobs.id, job.id),
          eq(publishingJobs.placementId, placement.id),
          eq(publishingJobs.placementRevision, input.expectedRevision),
          eq(publishingJobs.snapshotDigest, approvedDigest),
          eq(publishingJobs.status, job.status),
          eq(publishingJobs.attempts, job.attempts),
          eq(publishingJobs.fence, job.fence),
          sql`${publishingJobs.leaseUntil} IS NULL`,
          job.effectStartedAt === null
            ? sql`${publishingJobs.effectStartedAt} IS NULL`
            : sql`${publishingJobs.effectStartedAt} IS NOT NULL`,
        ),
      )
      .returning({ id: publishingJobs.id });
    if (!completedJob)
      throw new PublishingError(
        "CONFLICT",
        "Publishing changed before cancellation completed.",
      );
  }
  if (scheduled)
    await releaseUnusedPost?.(
      tx,
      context,
      placement.id,
      input.expectedRevision,
    );
  if (scheduled && currentSnapshot.mode === "instagram_reels")
    await release(tx, ownerContext(context), {
      placementId: placement.id,
      revision: input.expectedRevision,
      assetId: stored.mediaId,
      assetVersion: currentSnapshot.assetVersion,
    });
  const now = await databaseNow(tx);
  const releasedHolds = await tx
    .update(publishingReviewRetentions)
    .set({ releasedAt: now })
    .where(
      and(
        eq(publishingReviewRetentions.workspaceId, context.workspaceId),
        eq(publishingReviewRetentions.placementId, placement.id),
        eq(publishingReviewRetentions.revision, input.expectedRevision),
        ...(initialReview && hold
          ? [
              eq(publishingReviewRetentions.mediaId, hold.mediaId),
              eq(
                publishingReviewRetentions.creativeVersionId,
                hold.creativeVersionId,
              ),
              eq(publishingReviewRetentions.assetVersion, hold.assetVersion),
              eq(publishingReviewRetentions.expiresAt, hold.expiresAt),
            ]
          : []),
        sql`${publishingReviewRetentions.releasedAt} IS NULL`,
      ),
    )
    .returning({ placementId: publishingReviewRetentions.placementId });
  if (initialReview && hold?.releasedAt === null && releasedHolds.length !== 1)
    throw new PublishingError(
      "CONFLICT",
      "The original review media hold changed.",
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
        eq(publishingPlacements.state, placement.state),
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
