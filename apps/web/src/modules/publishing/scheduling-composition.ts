import type {
  InstagramReviewReceiptHandle,
  InstagramReviewSelection,
} from "./application/instagram-review-contract";
import { instagramReviewedUseConfiguration } from "./infrastructure/instagram-publication-configuration";
import {
  assertInstagramReviewStillApproved,
  attachInstagramReviewToSnapshot,
  instagramReviewExpiry,
  instagramReviewReceiptIdForSnapshot,
} from "./infrastructure/instagram-review-factory";
import { prepareInstagramMaterialInTransaction } from "./infrastructure/instagram-review-material";
import {
  assertDuplicateRiskStillApproved,
  duplicateRiskWarningFromSnapshot,
  prepareDuplicateRiskReview,
} from "./infrastructure/pilot-publication-duplicate-risk";
import { assertYouTubeSnapshot } from "./infrastructure/providers/youtube-publication";
import { tiktokDirectReviewConfiguration } from "./infrastructure/tiktok-publication-configuration";
import {
  assertTikTokReviewStillApproved,
  prepareTikTokDirectReview,
} from "./infrastructure/tiktok-publication-context";
import "server-only";
import { sql } from "drizzle-orm";
import { requireActor } from "@/lib/auth/actor";
import {
  type WorkspaceContext,
  withWorkspaceMutation,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { BillingError } from "@/modules/billing/domain/contracts";
import { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import { createPilotPublishingPostFactory } from "@/modules/billing/infrastructure/pilot-publishing-post-runtime";
import { releasePublishingDistributionRetention } from "@/modules/creative/infrastructure/distribution-media";
import {
  createPublishingMediaPort,
  distributionDisclosurePolicy,
} from "@/modules/creative/infrastructure/publishing-media";
import {
  lockPlanningResearchPrefix,
  type PlanningResearchResolver,
} from "@/modules/planning/infrastructure/campaign-research";
import { createPlanningReviewReferences } from "@/modules/planning/infrastructure/campaign-review-references";
import { rowsFromExecution } from "@/modules/planning/infrastructure/planning-sql-connection";
import type { CreativePort } from "./application/ports";
import {
  cancelSchedulingPlacement,
  createSchedulingService,
  expirePlacementReviews,
  type SchedulingAccount,
  type SchedulingCampaign,
  validateCurrentDependencies,
} from "./application/scheduling";
import { listPlanningOrganicAccountsInTransaction } from "./composition";
import { PublishingError } from "./domain/errors";
import {
  admitConfirmedPilotPost,
  hasPilotPostGrant,
} from "./infrastructure/pilot-publication-admission";
import {
  inspectUnusedTikTokPostJob,
  releaseUnusedPilotPost,
} from "./infrastructure/pilot-publication-cancellation";
import { PublishingRepository } from "./infrastructure/repository";
import type {
  PlacementBatchConfirmRequest,
  PlacementCancelRequest,
  PlacementConfirmRequest,
  PlacementRescheduleReviewRequest,
  PlacementReviewRequest,
  SchedulingOptions,
} from "./scheduling-contracts";

async function accountsWithCapabilities(
  tx: AppTx,
  context: WorkspaceContext,
): Promise<SchedulingAccount[]> {
  const { projectAccountCapabilities } = await import("./composition");
  const rows = await new PublishingRepository(
    tx,
    context.workspaceId,
  ).listAccounts();
  const options = await listPlanningOrganicAccountsInTransaction(
    tx,
    context.actor,
    context.workspaceId,
  );
  return rows.map((row) => ({
    id: row.id,
    revision: String(row.revision),
    provider: row.provider as SchedulingAccount["provider"],
    displayName: row.displayName,
    handle: row.handle,
    status: row.status as SchedulingAccount["status"],
    grantedScopes: row.grantedScopes,
    sourceVersion:
      options.items.find((item) => item.id === row.id)?.version ?? "",
    capabilities: projectAccountCapabilities(row).map((capability) =>
      capability.mode === "youtube_shorts"
        ? capability
        : capability.mode === "tiktok_direct"
          ? tiktokDirectReviewConfiguration()
            ? capability
            : {
                ...capability,
                available: false,
                reason: "provider_unconfigured" as const,
              }
          : capability.mode === "instagram_reels"
            ? instagramReviewedUseConfiguration()
              ? capability
              : {
                  ...capability,
                  available: false,
                  reason: "provider_unconfigured" as const,
                }
            : {
                ...capability,
                available: false,
                reason: "unsupported" as const,
              },
    ),
  }));
}
async function campaign(
  tx: AppTx,
  context: WorkspaceContext,
  id: string,
  researchResolver?: PlanningResearchResolver,
): Promise<SchedulingCampaign> {
  await lockPlanningResearchPrefix(tx, context.workspaceId);
  const refs = createPlanningReviewReferences(
    context.actor,
    "approved",
    researchResolver,
  );
  await refs.prepareResearchReview(
    tx,
    { workspaceId: context.workspaceId, actorId: context.actor.userId },
    id,
  );
  const [row] = rowsFromExecution<{
    id: string;
    version: number;
    review_brief_id: string;
    label: string;
    state: string;
    accounts: Array<{ id: string }>;
  }>(
    await tx.execute(sql`
    SELECT c.id,c.version,c.state,c.review_brief_id,b.snapshot->'objective'->>'text' AS label,b.snapshot->'accounts' AS accounts
      FROM planning_campaigns c JOIN planning_briefs b ON b.workspace_id=c.workspace_id AND b.campaign_id=c.id AND b.id=c.review_brief_id
     WHERE c.workspace_id=${context.workspaceId}::uuid AND c.id=${id}::uuid AND c.state='approved' AND c.archived_at IS NULL
     FOR SHARE OF c,b
  `),
  );
  if (!row)
    throw new PublishingError(
      "CONFLICT",
      "Choose a currently approved campaign from this workspace.",
    );
  if (
    (await refs.verifyApproval(
      tx,
      { workspaceId: context.workspaceId, actorId: context.actor.userId },
      id,
      row.review_brief_id,
    )) !== "allowed"
  )
    throw new PublishingError(
      "CONFLICT",
      "The approved campaign references changed. Review and approve the campaign again.",
    );
  return {
    id: row.id,
    version: Number(row.version),
    briefId: row.review_brief_id,
    label: row.label,
    accountIds: row.accounts.map((account) => account.id),
  };
}
/** Same actual scheduling verifier, explicitly composed; default linked research stays unavailable. */
export function createPlanningSchedulingCampaignResolver(
  researchResolver?: PlanningResearchResolver,
) {
  return (tx: AppTx, context: WorkspaceContext, id: string) =>
    campaign(tx, context, id, researchResolver);
}
async function requireEntitlement(tx: AppTx, context: WorkspaceContext) {
  if (await hasPilotPostGrant(tx, context.workspaceId))
    return createPilotPublishingPostFactory().requireAvailableInTransaction(
      tx,
      context,
    );
  try {
    return await createBillingConsumerRuntime({}).publishing.requireEntitlement(
      tx,
      {
        kind: "identity",
        actor: context.actor,
        workspaceId: context.workspaceId,
      },
    );
  } catch (error) {
    if (error instanceof BillingError)
      throw new PublishingError(
        error.retryable ? "PROVIDER_UNAVAILABLE" : "FORBIDDEN",
        error.message,
      );
    throw error;
  }
}
function configuredCreative() {
  const value = createPublishingMediaPort();
  if (!value)
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "Private Creative media storage is not configured for scheduling.",
    );
  return value;
}
// Resolve optional media configuration only when a new command actually reads
// media. Permanent review/confirm replay precedes this dependency.
const creative: CreativePort = {
  loadReadyVersion: (...args) => configuredCreative().loadReadyVersion(...args),
  retain: (...args) => configuredCreative().retain(...args),
  release: releaseSchedulingMedia,
  openMediaRange: (...args) => configuredCreative().openMediaRange(...args),
};
function creativeForMode(
  mode: PlacementReviewRequest["mode"],
  approvalId?: string,
): CreativePort {
  if (mode !== "instagram_reels") return creative;
  const port = async () => {
    const { createInstagramPublishingMediaPort } = await import(
      "@/modules/creative/infrastructure/instagram-distribution-media"
    );
    return createInstagramPublishingMediaPort({ approvalId });
  };
  return {
    loadReadyVersion: async (...args) =>
      (await port()).loadReadyVersion(...args),
    retain: async (...args) => (await port()).retain(...args),
    release: async (...args) => (await port()).release(...args),
    openMediaRange: async (...args) => (await port()).openMediaRange(...args),
  };
}
async function releaseSchedulingMedia(
  tx: AppTx,
  context: Parameters<CreativePort["release"]>[1],
  input: Parameters<CreativePort["release"]>[2],
) {
  const [snapshot] = rowsFromExecution<{
    mode: string;
    execution_approval_id: string | null;
  }>(
    await tx.execute(
      sql`SELECT mode,execution_approval_id FROM publishing_placement_snapshots WHERE workspace_id=${context.workspace.workspaceId}::uuid AND placement_id=${input.placementId}::uuid AND revision=${input.revision}`,
    ),
  );
  if (snapshot?.mode === "instagram_reels")
    return creativeForMode(
      "instagram_reels",
      String(snapshot.execution_approval_id),
    ).release(tx, context, input);
  return releasePublishingDistributionRetention(tx, context, input);
}
function service() {
  return {
    creative,
    commands: createSchedulingService({
      creative,
      creativeForMode,
      accounts: accountsWithCapabilities,
      campaign: createPlanningSchedulingCampaignResolver(),
      requireEntitlement,
      reserveConfirmedPost: admitConfirmedPilotPost,
      releaseUnusedPost: releaseUnusedPilotPost,
      inspectUnusedPostJob: inspectUnusedTikTokPostJob,
      prepareReviewOptions: async (
        tx,
        current,
        snapshot,
        ack,
        exclude,
        tiktokConsent,
        instagramReceipt,
      ) => {
        if (snapshot.mode === "instagram_reels")
          return (
            await attachInstagramReviewToSnapshot(
              tx,
              current,
              snapshot,
              instagramReceipt,
              ack,
              exclude,
            )
          ).providerOptions;
        if (snapshot.mode === "tiktok_direct") {
          const approved = await prepareTikTokDirectReview(
            tx,
            current,
            snapshot,
            tiktokConsent,
          );
          return (
            await prepareDuplicateRiskReview(
              tx,
              current,
              approved,
              ack,
              exclude,
            )
          ).providerOptions;
        }
        try {
          assertYouTubeSnapshot(snapshot);
        } catch {
          throw new PublishingError(
            "VALIDATION_ERROR",
            "YouTube requires a nonempty first caption line of at most 100 characters, a description of at most 5,000 UTF-8 bytes, supported disclosures, and explicit audience/notification options.",
          );
        }
        return (
          await prepareDuplicateRiskReview(tx, current, snapshot, ack, exclude)
        ).providerOptions;
      },
      assertReviewStillApproved: async (tx, current, snapshot, placementId) => {
        if (
          snapshot.mode === "instagram_reels" ||
          snapshot.mode === "tiktok_direct"
        ) {
          const validUntilMs =
            snapshot.mode === "instagram_reels"
              ? await assertInstagramReviewStillApproved(tx, current, snapshot)
              : await assertTikTokReviewStillApproved(tx, current, snapshot);
          await assertDuplicateRiskStillApproved(
            tx,
            current,
            snapshot,
            placementId,
          );
          return validUntilMs;
        }
        try {
          assertYouTubeSnapshot(snapshot);
        } catch {
          throw new PublishingError(
            "CONFLICT",
            "The approved YouTube payload is no longer supported. Request a fresh review.",
          );
        }
        await assertDuplicateRiskStillApproved(
          tx,
          current,
          snapshot,
          placementId,
        );
      },
      reviewExpiry: instagramReviewExpiry,
      reviewReceiptId: instagramReviewReceiptIdForSnapshot,
      duplicateRiskWarning: duplicateRiskWarningFromSnapshot,
    }),
  };
}
export async function placementSchedulingOptions(
  workspaceId: string,
  creativeVersionId: string,
): Promise<SchedulingOptions> {
  const actor = await requireActor();
  return withWorkspaceMutation(
    actor,
    workspaceId,
    "member",
    async (tx, context) => {
      await expirePlacementReviews(tx, workspaceId);
      const { creative } = service();
      const [variant] = rowsFromExecution<{ id: string }>(
        await tx.execute(
          sql`SELECT v.id FROM creative_variants v JOIN creative_creatives c ON c.workspace_id=v.workspace_id AND c.id=v.creative_id WHERE v.workspace_id=${workspaceId}::uuid AND v.id=${creativeVersionId}::uuid AND c.archived_at IS NULL`,
        ),
      );
      if (!variant)
        throw new PublishingError("NOT_FOUND", "Creative variant not found.");
      const candidates = rowsFromExecution<{
        id: string;
        version: number;
        mime: string;
        byte_size: number;
        duration_ms: number | null;
      }>(
        await tx.execute(sql`
      SELECT m.id,m.version,m.mime,m.byte_size,m.duration_ms FROM creative_media m JOIN creative_jobs j ON j.workspace_id=m.workspace_id AND j.id=m.source_job_id
       WHERE m.workspace_id=${workspaceId}::uuid AND j.input_snapshot->>'variantId'=${creativeVersionId} AND m.status='ready' AND m.upload_state='complete' AND m.quota_state='committed' AND m.mime='video/mp4'
       ORDER BY m.created_at,m.id LIMIT 20
    `),
      );
      const media: SchedulingOptions["media"] = [];
      for (const row of candidates) {
        try {
          await creative.loadReadyVersion(
            tx,
            { kind: "user", actor, workspace: context },
            {
              creativeVersionId,
              assetId: row.id,
              assetVersion: String(row.version),
              requiredUsage: "publishing_video",
            },
          );
          media.push({
            id: row.id,
            assetVersion: String(row.version),
            mime: row.mime,
            byteSize: Number(row.byte_size),
            durationMs: row.duration_ms,
          });
        } catch (error) {
          if (
            error instanceof Error &&
            "code" in error &&
            error.code === "DISTRIBUTION_MEDIA_UNAVAILABLE"
          )
            continue;
          throw error;
        }
      }
      const { listInstagramPublishingMediaOptionsInTransaction } = await import(
        "@/modules/creative/infrastructure/instagram-distribution-media"
      );
      const instagramMedia =
        await listInstagramPublishingMediaOptionsInTransaction(
          tx,
          { kind: "user", actor, workspace: context },
          { creativeVersionId },
        );
      media.push(...instagramMedia);
      const campaigns = rowsFromExecution<{
        id: string;
        version: number;
        briefId: string;
        label: string;
      }>(
        await tx.execute(sql`
      SELECT c.id,c.version,c.review_brief_id AS "briefId",b.snapshot->'objective'->>'text' AS label FROM planning_campaigns c JOIN planning_briefs b ON b.workspace_id=c.workspace_id AND b.id=c.review_brief_id AND b.campaign_id=c.id WHERE c.workspace_id=${workspaceId}::uuid AND c.state='approved' AND c.archived_at IS NULL ORDER BY c.updated_at DESC,c.id LIMIT 100
    `),
      );
      return {
        workspaceId,
        creativeVersionId,
        accounts: await accountsWithCapabilities(tx, context),
        campaigns,
        media,
        mandatoryDisclosures: [...distributionDisclosurePolicy.mandatory],
      };
    },
  );
}
export async function reviewPlacement(
  workspaceId: string,
  input: PlacementReviewRequest,
  options: { signal?: AbortSignal } = {},
) {
  if (input.mode === "instagram_reels" && !input.distributionRevisionId) {
    const { requestInstagramPlacementReview } = await import(
      "./infrastructure/instagram-review-factory"
    );
    return requestInstagramPlacementReview(
      workspaceId,
      "create",
      input,
      options,
    );
  }
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) =>
    service().commands.review(tx, context, input),
  );
}
export async function confirmPlacement(
  workspaceId: string,
  input: PlacementConfirmRequest,
) {
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) =>
    service().commands.confirm(tx, context, input),
  );
}
export async function confirmPlacementBatch(
  workspaceId: string,
  input: PlacementBatchConfirmRequest,
) {
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) =>
    service().commands.confirmBatch(tx, context, input),
  );
}
export async function reviewPlacementReschedule(
  workspaceId: string,
  input: PlacementRescheduleReviewRequest,
  options: { signal?: AbortSignal } = {},
) {
  if (input.instagramReview) {
    const { requestInstagramPlacementReview } = await import(
      "./infrastructure/instagram-review-factory"
    );
    return requestInstagramPlacementReview(
      workspaceId,
      "reschedule",
      input,
      options,
    );
  }
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) => {
    if (process.env.PUBLISHING_RESCHEDULE_ENABLED !== "true")
      throw new PublishingError(
        "FORBIDDEN",
        "Placement rescheduling is not enabled for this workspace yet.",
      );
    return service().commands.reviewReschedule(tx, context, input);
  });
}
export async function cancelPlacement(
  workspaceId: string,
  input: PlacementCancelRequest,
) {
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "member", (tx, context) =>
    cancelSchedulingPlacement(
      tx,
      context,
      input,
      releaseSchedulingMedia,
      releaseUnusedPilotPost,
      inspectUnusedTikTokPostJob,
    ),
  );
}

/** Read-only editor preflight with the actual Scheduling dependency bindings.
 * Availability checks do not reserve or create any grant, unit or inventory. */
export async function readPlacementEditorDependencies(
  tx: AppTx,
  context: WorkspaceContext,
  snapshot: Parameters<typeof validateCurrentDependencies>[3],
) {
  return validateCurrentDependencies(
    tx,
    context,
    {
      creative,
      creativeForMode,
      accounts: accountsWithCapabilities,
      campaign,
      requireEntitlement,
    },
    snapshot,
  );
}

/** Actual existing policy/dependency bindings; provider preparation happens only
 * in the separate orchestrator after this transaction commits. */
export async function inspectInstagramSchedulingMaterial(
  tx: AppTx,
  current: WorkspaceContext,
  kind: "create" | "reschedule",
  input: PlacementReviewRequest | PlacementRescheduleReviewRequest,
  selection: InstagramReviewSelection,
) {
  if (!(await hasPilotPostGrant(tx, current.workspaceId)))
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "This Instagram publication path requires the original pilot post grant.",
    );
  const commands = service().commands;
  let snapshot: Awaited<
    | ReturnType<typeof commands.inspectReviewMaterial>
    | ReturnType<typeof commands.inspectRescheduleMaterial>
  >;
  if (kind === "create" && "mode" in input)
    snapshot = await commands.inspectReviewMaterial(tx, current, input);
  else if (kind === "reschedule" && "placementId" in input) {
    if (process.env.PUBLISHING_RESCHEDULE_ENABLED !== "true")
      throw new PublishingError(
        "FORBIDDEN",
        "Placement rescheduling is not enabled for this workspace yet.",
      );
    snapshot = await commands.inspectRescheduleMaterial(tx, current, input);
  } else
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Choose a valid Instagram review command.",
    );
  if (snapshot.campaignId) {
    const actual = await campaign(tx, current, snapshot.campaignId);
    if (!actual.accountIds.includes(snapshot.accountId))
      throw new PublishingError(
        "CONFLICT",
        "The selected account is not part of the approved campaign.",
      );
  }
  return prepareInstagramMaterialInTransaction(
    tx,
    current,
    snapshot,
    selection,
    input.duplicateRiskAcknowledgement,
    "placementId" in input ? input.placementId : undefined,
  );
}
export async function writeInstagramSchedulingReview(
  tx: AppTx,
  current: WorkspaceContext,
  kind: "create" | "reschedule",
  input: PlacementReviewRequest | PlacementRescheduleReviewRequest,
  receipt: InstagramReviewReceiptHandle,
) {
  if (kind === "create" && "mode" in input)
    return service().commands.review(tx, current, input, receipt);
  if (kind === "reschedule" && "placementId" in input)
    return service().commands.reviewReschedule(tx, current, input, receipt);
  throw new PublishingError(
    "VALIDATION_ERROR",
    "Choose a valid Instagram review command.",
  );
}
