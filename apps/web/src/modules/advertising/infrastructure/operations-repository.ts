import "server-only";
import { and, asc, eq, isNull, lt, lte, sql } from "drizzle-orm";
import { conflict, notFound } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import { identityMemberships, identityWorkspaces } from "@/lib/db/schema";
import { createCreativeAssetPort } from "@/modules/creative/infrastructure/creative-asset";
import { workspaceId } from "@/modules/identity/domain/ids";
import { recordAdvertisingAudit } from "../application/audit";
import {
  canonicalSnapshot,
  confirmOperation,
  createReviewState,
  type OperationKind,
  operationRequestHash,
  remoteCampaignIdFromExpected,
  reviewSnapshotHash,
  sha256,
  snapshotHash,
  stableJson,
  validateActivationProviderPlan,
  validatePausedProviderPlan,
} from "../application/operations";
import {
  type CampaignSnapshot,
  projectCampaignBudgetLimits,
  validateCampaignBudget,
} from "../domain/advertising";
import type {
  ProviderDispatchStep,
  RemoteHierarchyInspection,
} from "../domain/provider";
import {
  advertisingAccounts,
  advertisingAdSets,
  advertisingAds,
  advertisingAuditEvents,
  advertisingCampaigns,
  advertisingConnections,
  advertisingOperationSteps,
  advertisingOperations,
  advertisingReviews,
} from "./schema";

/** Authority is evaluated after locks, using the database wall clock rather
 * than a caller timestamp captured before an arbitrarily long lock wait. */
async function databaseNow(tx: AppTx): Promise<Date> {
  const [row] = await tx
    .select({ observedAt: sql<string>`observed_at` })
    .from(
      sql`(select clock_timestamp()::text as observed_at) as authority_clock`,
    );
  const observed = new Date(String(row?.observedAt));
  if (!Number.isFinite(observed.getTime()))
    throw conflict("Database clock is unavailable.");
  return observed;
}

function safeProviderEvidence(value: string | undefined) {
  if (!value) return null;
  return value
    .replace(
      /(access_token|appsecret_proof|code|state)=([^&\s]+)/gi,
      "$1=[redacted]",
    )
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, 300);
}

async function lockOperationParents(
  tx: AppTx,
  workspace: string,
  operationId: string,
) {
  await tx.execute(
    sql`select id from identity_workspaces where id = ${workspace} for update`,
  );
  const [ref] = await tx
    .select({
      campaignId: advertisingOperations.campaignId,
      accountId: advertisingCampaigns.accountId,
      connectionId: advertisingAccounts.connectionId,
      reviewId: advertisingOperations.reviewId,
      actorId: advertisingOperations.actorId,
    })
    .from(advertisingOperations)
    .innerJoin(
      advertisingCampaigns,
      and(
        eq(advertisingCampaigns.workspaceId, advertisingOperations.workspaceId),
        eq(advertisingCampaigns.id, advertisingOperations.campaignId),
      ),
    )
    .innerJoin(
      advertisingAccounts,
      and(
        eq(advertisingAccounts.workspaceId, advertisingCampaigns.workspaceId),
        eq(advertisingAccounts.id, advertisingCampaigns.accountId),
      ),
    )
    .where(
      and(
        eq(advertisingOperations.workspaceId, workspace),
        eq(advertisingOperations.id, operationId),
      ),
    )
    .limit(1);
  if (!ref) throw notFound();
  await tx.execute(
    sql`select id from advertising_connections where workspace_id = ${workspace} and id = ${ref.connectionId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_accounts where workspace_id = ${workspace} and id = ${ref.accountId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_campaigns where workspace_id = ${workspace} and id = ${ref.campaignId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_reviews where workspace_id = ${workspace} and id = ${ref.reviewId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_operations where workspace_id = ${workspace} and id = ${operationId} for update`,
  );
  const [intent] = await tx
    .select({
      intentGeneration: advertisingCampaigns.intentGeneration,
      cancellationState: advertisingCampaigns.cancellationState,
    })
    .from(advertisingCampaigns)
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, workspace),
        eq(advertisingCampaigns.id, ref.campaignId),
      ),
    )
    .limit(1);
  if (!intent) throw notFound();
  return { ...ref, ...intent };
}

/**
 * Create a 10 minute immutable review after external preflight has completed.
 * The caller must be inside withWorkspaceMutation (which locks the workspace
 * row before this function). This function re-locks and re-reads every local
 * prerequisite so the preflight snapshot cannot race a local edit.
 */
export async function createAdvertisingReview(
  tx: AppTx,
  input: {
    actor: Actor;
    workspaceId: string;
    campaignId: string;
    id: string;
    snapshot: CampaignSnapshot;
    buildProviderSteps: (snapshot: CampaignSnapshot) => ProviderDispatchStep[];
    dependencyVersions: Record<string, unknown>;
    connectionRevision: number;
    now?: Date;
  },
) {
  const [discovered] = await tx
    .select({ accountId: advertisingCampaigns.accountId })
    .from(advertisingCampaigns)
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, input.workspaceId),
        eq(advertisingCampaigns.id, input.campaignId),
      ),
    )
    .limit(1);
  if (!discovered) throw notFound();
  const account = discovered.accountId
    ? (
        await tx
          .select({ connectionId: advertisingAccounts.connectionId })
          .from(advertisingAccounts)
          .where(
            and(
              eq(advertisingAccounts.workspaceId, input.workspaceId),
              eq(advertisingAccounts.id, discovered.accountId),
            ),
          )
          .limit(1)
      )[0]
    : undefined;
  if (!discovered.accountId || !account)
    throw conflict("A verified ad account is required for review.");
  await tx.execute(
    sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${account.connectionId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_accounts where workspace_id = ${input.workspaceId} and id = ${discovered.accountId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_campaigns where workspace_id = ${input.workspaceId} and id = ${input.campaignId} for update`,
  );
  const [campaign] = await tx
    .select()
    .from(advertisingCampaigns)
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, input.workspaceId),
        eq(advertisingCampaigns.id, input.campaignId),
      ),
    )
    .limit(1);
  const [lockedAccount] = await tx
    .select()
    .from(advertisingAccounts)
    .where(
      and(
        eq(advertisingAccounts.workspaceId, input.workspaceId),
        eq(advertisingAccounts.id, discovered.accountId),
      ),
    )
    .limit(1);
  const [connection] = await tx
    .select()
    .from(advertisingConnections)
    .where(
      and(
        eq(advertisingConnections.workspaceId, input.workspaceId),
        eq(advertisingConnections.id, account.connectionId),
      ),
    )
    .limit(1);
  if (!campaign || !lockedAccount || !connection) throw notFound();
  if (
    campaign.cancellationState !== "none" ||
    campaign.lifecycle !== "draft" ||
    campaign.revision !== input.snapshot.campaign.revision ||
    campaign.accountId !== input.snapshot.account.id ||
    campaign.accountId !== lockedAccount.id ||
    lockedAccount.state !== "connected" ||
    connection.state !== "connected" ||
    connection.revision !== input.connectionRevision ||
    lockedAccount.revision !== input.snapshot.account.revision
  )
    throw conflict(
      "Campaign, account or connection changed; review the campaign again.",
    );
  const [existingReviews, adSets, ads] = await Promise.all([
    tx
      .select()
      .from(advertisingReviews)
      .where(
        and(
          eq(advertisingReviews.workspaceId, input.workspaceId),
          eq(advertisingReviews.campaignId, input.campaignId),
          isNull(advertisingReviews.consumedAt),
          isNull(advertisingReviews.invalidatedAt),
        ),
      ),
    tx
      .select()
      .from(advertisingAdSets)
      .where(
        and(
          eq(advertisingAdSets.workspaceId, input.workspaceId),
          eq(advertisingAdSets.campaignId, input.campaignId),
          isNull(advertisingAdSets.archivedAt),
        ),
      )
      .orderBy(asc(advertisingAdSets.id)),
    tx
      .select()
      .from(advertisingAds)
      .where(
        and(
          eq(advertisingAds.workspaceId, input.workspaceId),
          eq(advertisingAds.campaignId, input.campaignId),
          isNull(advertisingAds.archivedAt),
        ),
      )
      .orderBy(asc(advertisingAds.id)),
  ]);
  const activeAdSetIds = new Set(adSets.map((set) => set.id));
  const activeAds = ads.filter((ad) => activeAdSetIds.has(ad.adSetId));
  if (
    adSets.length === 0 ||
    adSets.some((set) => activeAds.every((ad) => ad.adSetId !== set.id))
  )
    throw conflict(
      "At least one active ad set and one active ad per ad set are required for provider review.",
    );
  const currentSnapshot: CampaignSnapshot = {
    schemaVersion: 1,
    campaign: {
      id: campaign.id,
      workspaceId: campaign.workspaceId,
      accountId: campaign.accountId,
      name: campaign.name,
      objective: campaign.objective,
      lifecycle: campaign.lifecycle,
      revision: campaign.revision,
      budgetMode:
        campaign.budgetMode as CampaignSnapshot["campaign"]["budgetMode"],
      amountMinor: campaign.amountMinor?.toString() ?? null,
      currency: campaign.currency,
      startsAt: campaign.startsAt?.toISOString() ?? null,
      endsAt: campaign.endsAt?.toISOString() ?? null,
      timezone: campaign.displayTimezone,
    },
    account: {
      id: lockedAccount.id,
      provider: "meta",
      externalAccountId: lockedAccount.externalAccountId,
      name: lockedAccount.name,
      currency: lockedAccount.currency,
      timezone: lockedAccount.providerTimezone,
      revision: lockedAccount.revision,
      ...projectCampaignBudgetLimits(lockedAccount.capabilities),
      trafficOptimizationGoal:
        typeof lockedAccount.capabilities.trafficOptimizationGoal === "string"
          ? lockedAccount.capabilities.trafficOptimizationGoal
          : undefined,
      trafficBillingEvent:
        typeof lockedAccount.capabilities.trafficBillingEvent === "string"
          ? lockedAccount.capabilities.trafficBillingEvent
          : undefined,
      trafficPromotedObject:
        lockedAccount.capabilities.trafficPromotedObject &&
        typeof lockedAccount.capabilities.trafficPromotedObject === "object" &&
        !Array.isArray(lockedAccount.capabilities.trafficPromotedObject)
          ? (lockedAccount.capabilities.trafficPromotedObject as Record<
              string,
              unknown
            >)
          : null,
    },
    adSets: adSets.map((set) => ({
      id: set.id,
      name: set.name,
      targeting: set.targeting,
      placements: set.placements,
      startsAt: set.startsAt?.toISOString() ?? null,
      endsAt: set.endsAt?.toISOString() ?? null,
      ads: activeAds
        .filter((ad) => ad.adSetId === set.id)
        .map((ad) => ({
          id: ad.id,
          name: ad.name,
          creativeReference: ad.creativeReference,
          creativeVersion: ad.creativeVersion,
          providerImageHash: ad.providerImageHash,
          pageId: ad.pageId,
          message: ad.message,
          destinationUrl: ad.destinationUrl,
        })),
    })),
  };
  if (
    (currentSnapshot.campaign.budgetMode !== "daily" &&
      currentSnapshot.campaign.budgetMode !== "lifetime") ||
    (input.snapshot.campaign.budgetMode !== "daily" &&
      input.snapshot.campaign.budgetMode !== "lifetime") ||
    validateCampaignBudget({
      budgetMode: currentSnapshot.campaign.budgetMode,
      amountMinor: currentSnapshot.campaign.amountMinor,
      limits: currentSnapshot.account,
    }).length ||
    validateCampaignBudget({
      budgetMode: input.snapshot.campaign.budgetMode,
      amountMinor: input.snapshot.campaign.amountMinor,
      limits: input.snapshot.account,
    }).length
  )
    throw conflict(
      "The selected campaign budget is outside verified account limits; review the campaign again.",
    );
  const assetRequests = ads.map((ad) => {
    if (!ad.creativeReference || !ad.creativeVersion)
      throw conflict(
        "Every reviewed ad needs an approved immutable Creative asset version.",
      );
    return {
      workspaceId: workspaceId(input.workspaceId),
      assetId: ad.creativeReference,
      usage: "advertising",
      expectedVersion: ad.creativeVersion,
      constraints: {
        allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
        maxBytes: 10_485_760,
        maxWidth: 4096,
        maxHeight: 4096,
        maxPixels: 40_000_000,
      },
    } as const;
  });
  const creativeAssets = createCreativeAssetPort();
  const hydratedSnapshot = await creativeAssets.withReadyAssets(
    tx,
    assetRequests,
    async (readyAssets) => {
      const readyById = new Map(
        readyAssets.map((asset) => [asset.assetId, asset]),
      );
      return {
        ...currentSnapshot,
        adSets: currentSnapshot.adSets.map((set) => ({
          ...set,
          ads: set.ads.map((ad) => {
            const asset = readyById.get(ad.creativeReference ?? "");
            if (!asset || asset.version !== ad.creativeVersion)
              throw conflict(
                "Creative asset changed during review; review the campaign again.",
              );
            return {
              ...ad,
              creativeAsset: {
                checksumSha256: asset.checksumSha256,
                mimeType: asset.mimeType,
                measuredBytes: asset.measuredBytes,
                width: asset.width,
                height: asset.height,
              },
            };
          }),
        })),
      } as CampaignSnapshot;
    },
  );
  const stripAssetManifest = (snapshot: CampaignSnapshot) => ({
    ...snapshot,
    adSets: snapshot.adSets.map((set) => ({
      ...set,
      ads: set.ads.map(({ creativeAsset: _manifest, ...ad }) => ad),
    })),
  });
  if (
    snapshotHash(canonicalSnapshot(stripAssetManifest(input.snapshot))) !==
    snapshotHash(canonicalSnapshot(stripAssetManifest(hydratedSnapshot)))
  )
    throw conflict(
      "Campaign content changed during preflight; review it again.",
    );
  const now = await databaseNow(tx);
  if (existingReviews.length)
    await tx
      .update(advertisingReviews)
      .set({ invalidatedAt: now })
      .where(
        and(
          eq(advertisingReviews.workspaceId, input.workspaceId),
          eq(advertisingReviews.campaignId, input.campaignId),
          isNull(advertisingReviews.consumedAt),
          isNull(advertisingReviews.invalidatedAt),
        ),
      );
  const providerSteps = validatePausedProviderPlan(
    hydratedSnapshot,
    input.buildProviderSteps(hydratedSnapshot),
  );
  const providerPlanHash = sha256(stableJson(providerSteps));
  const boundDependencies = {
    ...input.dependencyVersions,
    advertisingExecution: {
      accountRevision: lockedAccount.revision,
      connectionRevision: connection.revision,
      providerSteps,
      providerPlanHash,
    },
  };
  const review = createReviewState({
    id: input.id,
    workspaceId: input.workspaceId,
    actorId: input.actor.userId,
    snapshot: hydratedSnapshot,
    dependencyVersions: boundDependencies,
    connectionRevision: connection.revision,
    now,
  });
  const [created] = await tx
    .insert(advertisingReviews)
    .values({
      id: review.id,
      workspaceId: review.workspaceId,
      campaignId: review.campaignId,
      kind: "create_paused",
      actorId: input.actor.userId,
      campaignRevision: review.campaignRevision,
      intentGeneration: campaign.intentGeneration,
      canonicalSnapshot: review.snapshot as unknown as Record<string, unknown>,
      snapshotHash: review.snapshotHash,
      dependencyVersions: review.dependencyVersions,
      expiresAt: new Date(review.expiresAt),
      createdAt: now,
    })
    .returning();
  await recordAdvertisingAudit(tx, {
    actor: input.actor,
    workspaceId: workspaceId(input.workspaceId),
    action: "review.created",
    targetType: "review",
    targetId: created.id,
    metadata: {},
  });
  return created;
}

/** Separate activation review bound to a locally accepted paused-create operation. */
export async function createAdvertisingActivationReview(
  tx: AppTx,
  input: {
    actor: Actor;
    workspaceId: string;
    campaignId: string;
    id: string;
    creationOperationId: string;
    snapshot: Record<string, unknown>;
    dependencyVersions: Record<string, unknown>;
    providerInventory: { adSetIds: string[]; adIds: string[] };
    providerStatuses: {
      campaign: string;
      adSets: Record<string, string>;
      ads: Record<string, string>;
    };
    providerFingerprint: string;
    providerObservedAt: Date;
    inspection: RemoteHierarchyInspection;
    connectionRevision: number;
    providerSteps: ProviderDispatchStep[];
    now?: Date;
  },
) {
  const [campaignRef] = await tx
    .select({ accountId: advertisingCampaigns.accountId })
    .from(advertisingCampaigns)
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, input.workspaceId),
        eq(advertisingCampaigns.id, input.campaignId),
      ),
    )
    .limit(1);
  if (!campaignRef?.accountId) throw notFound();
  const [accountRef] = await tx
    .select({ connectionId: advertisingAccounts.connectionId })
    .from(advertisingAccounts)
    .where(
      and(
        eq(advertisingAccounts.workspaceId, input.workspaceId),
        eq(advertisingAccounts.id, campaignRef.accountId),
      ),
    )
    .limit(1);
  if (!accountRef) throw notFound();
  await tx.execute(
    sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${accountRef.connectionId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_accounts where workspace_id = ${input.workspaceId} and id = ${campaignRef.accountId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_campaigns where workspace_id = ${input.workspaceId} and id = ${input.campaignId} for update`,
  );
  const [campaign] = await tx
    .select()
    .from(advertisingCampaigns)
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, input.workspaceId),
        eq(advertisingCampaigns.id, input.campaignId),
      ),
    )
    .limit(1);
  const [account] = await tx
    .select()
    .from(advertisingAccounts)
    .where(
      and(
        eq(advertisingAccounts.workspaceId, input.workspaceId),
        eq(advertisingAccounts.id, campaignRef.accountId),
      ),
    )
    .limit(1);
  const [connection] = await tx
    .select()
    .from(advertisingConnections)
    .where(
      and(
        eq(advertisingConnections.workspaceId, input.workspaceId),
        eq(advertisingConnections.id, accountRef.connectionId),
      ),
    )
    .limit(1);
  if (!campaign || !account || !connection) throw notFound();
  if (
    campaign.cancellationState !== "none" ||
    campaign.lifecycle !== "accepted" ||
    campaign.acceptedOperationId !== input.creationOperationId ||
    account.state !== "connected" ||
    connection.state !== "connected" ||
    connection.revision !== input.connectionRevision
  )
    throw conflict(
      "Only the current provider-accepted paused campaign can be reviewed for activation.",
    );
  if (
    !["not_requested", "failed_no_effect"].includes(campaign.activationState) ||
    campaign.acceptedActivationOperationId !== null
  )
    throw conflict(
      "An activation operation is already accepted or unresolved.",
    );
  const [creationOperationRef] = await tx
    .select()
    .from(advertisingOperations)
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, input.creationOperationId),
      ),
    )
    .limit(1);
  if (
    !creationOperationRef ||
    creationOperationRef.kind !== "create_paused" ||
    creationOperationRef.state !== "accepted" ||
    creationOperationRef.campaignId !== campaign.id
  )
    throw conflict(
      "Activation requires the locally accepted paused-creation operation.",
    );
  const priorActivations = await tx
    .select({
      id: advertisingOperations.id,
      state: advertisingOperations.state,
    })
    .from(advertisingOperations)
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.campaignId, campaign.id),
        eq(advertisingOperations.kind, "activate"),
      ),
    )
    .orderBy(asc(advertisingOperations.id));
  for (const operationId of [
    ...new Set([
      input.creationOperationId,
      ...priorActivations.map((item) => item.id),
    ]),
  ].sort())
    await tx.execute(
      sql`select id from advertising_operations where workspace_id = ${input.workspaceId} and id = ${operationId} for update`,
    );
  await tx.execute(
    sql`select id from advertising_operation_steps where workspace_id = ${input.workspaceId} and operation_id = ${input.creationOperationId} order by ordinal for update`,
  );
  const lockedActivations = await tx
    .select({
      id: advertisingOperations.id,
      state: advertisingOperations.state,
    })
    .from(advertisingOperations)
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.campaignId, campaign.id),
        eq(advertisingOperations.kind, "activate"),
      ),
    )
    .orderBy(asc(advertisingOperations.id));
  const [creationOperation] = await tx
    .select()
    .from(advertisingOperations)
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, input.creationOperationId),
      ),
    )
    .limit(1);
  if (
    !creationOperation ||
    creationOperation.kind !== "create_paused" ||
    creationOperation.state !== "accepted" ||
    creationOperation.campaignId !== campaign.id
  )
    throw conflict(
      "Paused-creation operation changed during activation review.",
    );
  const creationSteps = await tx
    .select()
    .from(advertisingOperationSteps)
    .where(
      and(
        eq(advertisingOperationSteps.workspaceId, input.workspaceId),
        eq(advertisingOperationSteps.operationId, input.creationOperationId),
      ),
    )
    .orderBy(asc(advertisingOperationSteps.ordinal));
  if (
    creationSteps.some((step) => step.state !== "confirmed" || !step.providerId)
  )
    throw conflict(
      "Paused creation is missing provider-confirmed object identifiers.",
    );
  const remoteCampaignId = creationSteps.find(
    (step) => step.kind === "campaign",
  )?.providerId;
  const localIdOf = (step: (typeof creationSteps)[number]) =>
    (step.request as unknown as ProviderDispatchStep).localId;
  const remoteAdSetIds = creationSteps
    .filter((step) => step.kind === "ad_set")
    .map((step) => step.providerId as string)
    .sort();
  const remoteAdIds = creationSteps
    .filter((step) => step.kind === "ad")
    .map((step) => step.providerId as string)
    .sort();
  const remoteCreativeIds = new Map(
    creationSteps
      .filter((step) => step.kind === "ad_creative")
      .map((step) => [localIdOf(step), step.providerId as string]),
  );
  if (
    lockedActivations.some((item) =>
      [
        "queued",
        "running",
        "reconciliation_required",
        "manual_resolution_required",
        "accepted",
      ].includes(item.state),
    )
  )
    throw conflict("An activation attempt is already accepted or unresolved.");
  const inventory = {
    adSetIds: [...new Set(input.providerInventory.adSetIds)].sort(),
    adIds: [...new Set(input.providerInventory.adIds)].sort(),
  };
  const inspectedInventory = input.inspection.membership
    ? {
        adSetIds: [...input.inspection.membership.adSetIds].sort(),
        adIds: [...input.inspection.membership.adIds].sort(),
      }
    : null;
  if (
    !input.inspection.complete ||
    input.inspection.blockers.length ||
    input.inspection.campaignStatus !== "PAUSED" ||
    !input.inspection.fingerprint ||
    !inspectedInventory ||
    input.inspection.fingerprint !== input.providerFingerprint ||
    input.inspection.observedAt !== input.providerObservedAt.toISOString() ||
    stableJson(inspectedInventory) !== stableJson(inventory)
  )
    throw conflict(
      "Activation review requires a fresh complete readback of the exact paused hierarchy.",
    );
  if (
    inventory.adSetIds.length !== input.providerInventory.adSetIds.length ||
    inventory.adIds.length !== input.providerInventory.adIds.length ||
    inventory.adSetIds.length > 100 ||
    inventory.adIds.length > 500 ||
    !inventory.adSetIds.length ||
    !inventory.adIds.length
  )
    throw conflict(
      "Activation inventory is incomplete or exceeds supported bounds.",
    );
  if (
    input.providerStatuses.campaign !== "PAUSED" ||
    inventory.adSetIds.some(
      (id) => input.providerStatuses.adSets[id] !== "PAUSED",
    ) ||
    inventory.adIds.some((id) => input.providerStatuses.ads[id] !== "PAUSED") ||
    Object.keys(input.providerStatuses.adSets).length !==
      inventory.adSetIds.length ||
    Object.keys(input.providerStatuses.ads).length !== inventory.adIds.length
  )
    throw conflict(
      "Activation review requires an exact, fully paused remote hierarchy.",
    );
  const expected = input.snapshot as {
    adSets?: Array<{ id?: string; ads?: Array<{ id?: string }> }>;
  };
  if (expected.adSets) {
    const expectedSetIds = expected.adSets
      .map((set) => set.id)
      .filter((id): id is string => typeof id === "string")
      .sort();
    const expectedAdIds = expected.adSets
      .flatMap((set) => set.ads ?? [])
      .map((ad) => ad.id)
      .filter((id): id is string => typeof id === "string")
      .sort();
    if (
      stableJson(expectedSetIds) !== stableJson(inventory.adSetIds) ||
      stableJson(expectedAdIds) !== stableJson(inventory.adIds)
    )
      throw conflict(
        "Activation inventory does not exactly match the reviewed local hierarchy.",
      );
  } else {
    throw conflict(
      "Activation snapshot is missing the expected full hierarchy.",
    );
  }
  const expectedRemote = input.snapshot as {
    accountId?: string;
    campaignId?: string;
    adSets?: Array<{
      id?: string;
      ads?: Array<{ id?: string; creativeId?: string }>;
    }>;
  };
  const expectedCreativeBindings = expectedRemote.adSets
    ?.flatMap((set) => set.ads ?? [])
    .every(
      (ad) =>
        ad.id &&
        ad.creativeId ===
          remoteCreativeIds.get(
            localIdOf(
              creationSteps.find(
                (step) => step.kind === "ad" && step.providerId === ad.id,
              )!,
            ),
          ),
    );
  if (
    expectedRemote.accountId !== account.externalAccountId ||
    expectedRemote.campaignId !== remoteCampaignId ||
    stableJson(inventory.adSetIds) !== stableJson(remoteAdSetIds) ||
    stableJson(inventory.adIds) !== stableJson(remoteAdIds) ||
    !expectedCreativeBindings
  )
    throw conflict(
      "Activation review hierarchy does not match the exact accepted creation-operation identifiers.",
    );
  const evidence = {
    schemaVersion: 1,
    campaignId: campaign.id,
    campaignRevision: campaign.revision,
    accountId: account.id,
    accountRevision: account.revision,
    connectionRevision: connection.revision,
    creationOperationId: input.creationOperationId,
    providerFingerprint: input.providerFingerprint,
    providerObservedAt: input.providerObservedAt.toISOString(),
    providerInventory: inventory,
    providerStatuses: input.providerStatuses,
    dependencies: input.dependencyVersions,
    expected: input.snapshot,
    inspection: input.inspection,
  };
  const canonical = JSON.parse(stableJson(evidence)) as Record<string, unknown>;
  let acceptedRemoteCampaignId: string;
  try {
    acceptedRemoteCampaignId = remoteCampaignIdFromExpected(expectedRemote);
  } catch {
    throw conflict(
      "Activation plan requires the accepted remote campaign identifier.",
    );
  }
  if (acceptedRemoteCampaignId !== remoteCampaignId)
    throw conflict(
      "Activation plan requires the accepted remote campaign identifier.",
    );
  const providerSteps = validateActivationProviderPlan(
    inventory,
    acceptedRemoteCampaignId,
    input.providerSteps,
  );
  const providerPlanHash = sha256(stableJson(providerSteps));
  const boundDependencies = {
    ...input.dependencyVersions,
    advertisingExecution: {
      accountRevision: account.revision,
      connectionRevision: connection.revision,
      providerSteps,
      providerPlanHash,
    },
  };
  const boundHash = reviewSnapshotHash({
    kind: "activate",
    snapshot: canonical,
    dependencyVersions: boundDependencies,
    accountRevision: account.revision,
    connectionRevision: connection.revision,
    creationOperationId: input.creationOperationId,
    providerInventory: inventory,
    providerFingerprint: input.providerFingerprint,
    providerObservedAt: input.providerObservedAt.toISOString(),
  });
  const now = await databaseNow(tx);
  const [created] = await tx
    .insert(advertisingReviews)
    .values({
      id: input.id,
      workspaceId: input.workspaceId,
      campaignId: campaign.id,
      kind: "activate",
      creationOperationId: input.creationOperationId,
      actorId: input.actor.userId,
      campaignRevision: campaign.revision,
      intentGeneration: campaign.intentGeneration,
      canonicalSnapshot: canonical,
      snapshotHash: boundHash,
      dependencyVersions: boundDependencies,
      providerInventory: inventory,
      providerFingerprint: input.providerFingerprint,
      providerObservedAt: input.providerObservedAt,
      expiresAt: new Date(now.getTime() + 10 * 60_000),
      createdAt: now,
    })
    .returning();
  await recordAdvertisingAudit(tx, {
    actor: input.actor,
    workspaceId: workspaceId(input.workspaceId),
    action: "activation.reviewed",
    targetType: "campaign",
    targetId: campaign.id,
    metadata: {},
  });
  return created;
}

/** Consume review and atomically persist operation identity plus immutable steps. */
export async function enqueueAdvertisingOperation(
  tx: AppTx,
  input: {
    actor: Actor;
    workspaceId: string;
    campaignId: string;
    reviewId: string;
    snapshotHash: string;
    requestKey: string;
    operationId: string;
    now?: Date;
  },
) {
  const [reviewRef] = await tx
    .select()
    .from(advertisingReviews)
    .where(
      and(
        eq(advertisingReviews.workspaceId, input.workspaceId),
        eq(advertisingReviews.campaignId, input.campaignId),
        eq(advertisingReviews.id, input.reviewId),
      ),
    )
    .limit(1);
  if (!reviewRef) throw notFound();
  const [campaignRef] = await tx
    .select({ accountId: advertisingCampaigns.accountId })
    .from(advertisingCampaigns)
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, input.workspaceId),
        eq(advertisingCampaigns.id, reviewRef.campaignId),
      ),
    )
    .limit(1);
  if (!campaignRef?.accountId)
    throw conflict("Campaign no longer has a connected ad account.");
  const [accountRef] = await tx
    .select({ connectionId: advertisingAccounts.connectionId })
    .from(advertisingAccounts)
    .where(
      and(
        eq(advertisingAccounts.workspaceId, input.workspaceId),
        eq(advertisingAccounts.id, campaignRef.accountId),
      ),
    )
    .limit(1);
  if (!accountRef) throw notFound();
  await tx.execute(
    sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${accountRef.connectionId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_accounts where workspace_id = ${input.workspaceId} and id = ${campaignRef.accountId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_campaigns where workspace_id = ${input.workspaceId} and id = ${reviewRef.campaignId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_reviews where workspace_id = ${input.workspaceId} and id = ${input.reviewId} for update`,
  );
  const [review] = await tx
    .select()
    .from(advertisingReviews)
    .where(
      and(
        eq(advertisingReviews.workspaceId, input.workspaceId),
        eq(advertisingReviews.id, input.reviewId),
      ),
    )
    .limit(1);
  const [campaign] = await tx
    .select()
    .from(advertisingCampaigns)
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, input.workspaceId),
        eq(advertisingCampaigns.id, reviewRef.campaignId),
      ),
    )
    .limit(1);
  const [account] = await tx
    .select()
    .from(advertisingAccounts)
    .where(
      and(
        eq(advertisingAccounts.workspaceId, input.workspaceId),
        eq(advertisingAccounts.id, campaignRef.accountId),
      ),
    )
    .limit(1);
  const [connection] = await tx
    .select()
    .from(advertisingConnections)
    .where(
      and(
        eq(advertisingConnections.workspaceId, input.workspaceId),
        eq(advertisingConnections.id, accountRef.connectionId),
      ),
    )
    .limit(1);
  if (!review || !campaign || !account || !connection) throw notFound();
  if (
    review.campaignId !== input.campaignId ||
    campaign.id !== input.campaignId
  )
    throw notFound();
  const [prior] = await tx
    .select()
    .from(advertisingOperations)
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.actorId, input.actor.userId),
        eq(advertisingOperations.requestKey, input.requestKey),
      ),
    )
    .limit(1);
  const reviewSnapshot = review.canonicalSnapshot as CampaignSnapshot;
  const dependencyVersions = review.dependencyVersions as Record<
    string,
    unknown
  >;
  const executionVersion = dependencyVersions.advertisingExecution as
    | { accountRevision?: number; connectionRevision?: number }
    | undefined;
  const evidenceVersions = review.canonicalSnapshot as {
    accountRevision?: number;
    connectionRevision?: number;
  };
  const reviewedAccountRevision =
    executionVersion?.accountRevision ??
    (review.kind === "activate"
      ? evidenceVersions.accountRevision
      : (reviewSnapshot as CampaignSnapshot).account.revision);
  const reviewedConnectionRevision =
    executionVersion?.connectionRevision ?? evidenceVersions.connectionRevision;
  if (
    !Number.isInteger(reviewedAccountRevision) ||
    !Number.isInteger(reviewedConnectionRevision)
  )
    throw conflict(
      "Review is missing immutable account and connection revisions.",
    );
  const reviewState = {
    id: review.id,
    workspaceId: review.workspaceId,
    campaignId: review.campaignId,
    actorId: review.actorId,
    kind: review.kind as OperationKind,
    campaignRevision: review.campaignRevision,
    snapshot: review.canonicalSnapshot as Record<string, unknown>,
    snapshotHash: review.snapshotHash,
    dependencyVersions,
    accountRevision: reviewedAccountRevision as number,
    connectionRevision: reviewedConnectionRevision as number,
    creationOperationId: review.creationOperationId,
    providerInventory: review.providerInventory as {
      adSetIds: string[];
      adIds: string[];
    } | null,
    providerFingerprint: review.providerFingerprint,
    providerObservedAt: review.providerObservedAt?.toISOString() ?? null,
    createdAt: review.createdAt.toISOString(),
    expiresAt: review.expiresAt.toISOString(),
  };
  if (
    reviewState.workspaceId !== input.workspaceId ||
    reviewState.actorId !== input.actor.userId ||
    reviewState.snapshotHash !== input.snapshotHash ||
    reviewSnapshotHash(reviewState) !== reviewState.snapshotHash ||
    !/^[\x21-\x7e]{16,128}$/.test(input.requestKey)
  )
    throw conflict(
      "Review is not valid for this actor, workspace or confirmation request.",
    );
  const replayHash = operationRequestHash(reviewState);
  if (prior) {
    if (prior.requestHash !== replayHash)
      throw conflict(
        "This idempotency key was already used for a different request.",
      );
    return prior;
  }
  if (
    campaign.cancellationState !== "none" ||
    review.intentGeneration !== campaign.intentGeneration
  )
    throw conflict(
      "This campaign execution was locally cancelled or superseded.",
    );
  let now = await databaseNow(tx);
  const confirmed = confirmOperation({
    review: reviewState,
    workspaceId: input.workspaceId,
    actorId: input.actor.userId,
    requestKey: input.requestKey,
    snapshotHash: input.snapshotHash,
    now,
    operationId: input.operationId,
  });
  if (review.consumedAt || review.invalidatedAt)
    throw conflict("Review has already been consumed or invalidated.");
  if (
    (review.kind === "create_paused" && campaign.lifecycle !== "draft") ||
    (review.kind === "activate" &&
      (campaign.lifecycle !== "accepted" ||
        campaign.acceptedOperationId !== review.creationOperationId ||
        !["not_requested", "failed_no_effect"].includes(
          campaign.activationState,
        ) ||
        campaign.acceptedActivationOperationId !== null)) ||
    campaign.revision !== review.campaignRevision ||
    campaign.accountId !== account.id ||
    account.revision !== confirmed.accountRevision ||
    connection.revision !== confirmed.connectionRevision ||
    account.state !== "connected" ||
    connection.state !== "connected"
  )
    throw conflict("Campaign or account changed; review the campaign again.");
  if (review.kind === "activate") {
    const pendingActivations = await tx
      .select({
        id: advertisingOperations.id,
        state: advertisingOperations.state,
      })
      .from(advertisingOperations)
      .where(
        and(
          eq(advertisingOperations.workspaceId, input.workspaceId),
          eq(advertisingOperations.campaignId, campaign.id),
          eq(advertisingOperations.kind, "activate"),
        ),
      )
      .orderBy(asc(advertisingOperations.id));
    for (const operationId of [
      ...new Set([
        ...(review.creationOperationId ? [review.creationOperationId] : []),
        ...pendingActivations.map((item) => item.id),
      ]),
    ].sort())
      await tx.execute(
        sql`select id from advertising_operations where workspace_id = ${input.workspaceId} and id = ${operationId} for update`,
      );
    const lockedActivations = await tx
      .select({
        id: advertisingOperations.id,
        state: advertisingOperations.state,
      })
      .from(advertisingOperations)
      .where(
        and(
          eq(advertisingOperations.workspaceId, input.workspaceId),
          eq(advertisingOperations.campaignId, campaign.id),
          eq(advertisingOperations.kind, "activate"),
        ),
      )
      .orderBy(asc(advertisingOperations.id));
    if (
      lockedActivations.some((item) =>
        [
          "queued",
          "running",
          "reconciliation_required",
          "manual_resolution_required",
          "accepted",
        ].includes(item.state),
      )
    )
      throw conflict(
        "An activation attempt is already accepted or unresolved.",
      );
  }
  const execution = dependencyVersions.advertisingExecution as
    | { providerSteps?: ProviderDispatchStep[]; providerPlanHash?: string }
    | undefined;
  if (
    !execution?.providerSteps ||
    !execution.providerPlanHash ||
    sha256(stableJson(execution.providerSteps)) !== execution.providerPlanHash
  )
    throw conflict("Review is missing its immutable provider plan.");
  let steps: ProviderDispatchStep[];
  if (review.kind === "create_paused") {
    steps = validatePausedProviderPlan(
      review.canonicalSnapshot as CampaignSnapshot,
      execution.providerSteps,
    );
  } else {
    const activationEvidence = review.canonicalSnapshot as {
      expected?: unknown;
    };
    let remoteCampaignId: string;
    try {
      remoteCampaignId = remoteCampaignIdFromExpected(
        activationEvidence.expected,
      );
    } catch {
      throw conflict(
        "Activation review is missing the accepted remote campaign identifier.",
      );
    }
    steps = validateActivationProviderPlan(
      review.providerInventory as { adSetIds: string[]; adIds: string[] },
      remoteCampaignId,
      execution.providerSteps,
    );
  }
  // Activation may acquire further original-operation locks above. Recheck
  // expiry at the actual consumption boundary after those waits as well.
  now = await databaseNow(tx);
  if (review.expiresAt <= now)
    throw conflict("Review expired; review the campaign again.");
  await tx
    .update(advertisingReviews)
    .set({ consumedAt: now })
    .where(
      and(
        eq(advertisingReviews.workspaceId, input.workspaceId),
        eq(advertisingReviews.id, review.id),
        isNull(advertisingReviews.consumedAt),
        isNull(advertisingReviews.invalidatedAt),
      ),
    );
  const [operation] = await tx
    .insert(advertisingOperations)
    .values({
      id: confirmed.operationId,
      workspaceId: confirmed.workspaceId,
      campaignId: confirmed.campaignId,
      reviewId: confirmed.reviewId,
      kind: confirmed.kind,
      intentGeneration: campaign.intentGeneration,
      actorId: confirmed.actorId,
      creationOperationId: confirmed.creationOperationId,
      requestKey: confirmed.requestKey,
      requestHash: confirmed.requestHash,
      snapshot: confirmed.snapshot as unknown as Record<string, unknown>,
      snapshotHash: confirmed.snapshotHash,
      accountRevision: confirmed.accountRevision,
      connectionRevision: confirmed.connectionRevision,
      state: "queued",
      fence: 0,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  await tx.insert(advertisingOperationSteps).values(
    steps.map((step) => ({
      workspaceId: input.workspaceId,
      operationId: operation.id,
      ordinal: step.ordinal,
      kind: step.kind,
      stableProviderKey: step.providerKey,
      requestHash: sha256(stableJson(step)),
      request: step as unknown as Record<string, unknown>,
      state: "prepared",
      fence: 1,
    })),
  );
  if (confirmed.kind === "activate")
    await tx
      .update(advertisingCampaigns)
      .set({
        activationState: "submitting",
        acceptedActivationOperationId: operation.id,
        updatedAt: now,
      })
      .where(
        and(
          eq(advertisingCampaigns.workspaceId, input.workspaceId),
          eq(advertisingCampaigns.id, campaign.id),
          eq(advertisingCampaigns.lifecycle, "accepted"),
        ),
      );
  else
    await tx
      .update(advertisingCampaigns)
      .set({ lifecycle: "submitting", updatedAt: now })
      .where(
        and(
          eq(advertisingCampaigns.workspaceId, input.workspaceId),
          eq(advertisingCampaigns.id, campaign.id),
          eq(advertisingCampaigns.lifecycle, "draft"),
        ),
      );
  await recordAdvertisingAudit(tx, {
    actor: input.actor,
    workspaceId: workspaceId(input.workspaceId),
    action: "operation.enqueued",
    targetType: "operation",
    targetId: operation.id,
    metadata: { kind: operation.kind },
  });
  return operation;
}

/** Workspace-scoped status surface; provider requests and credentials stay server-only. */
export async function getAdvertisingOperationStatus(
  tx: AppTx,
  input: { workspaceId: string; operationId: string },
) {
  const progressUnavailable = () =>
    conflict("Stored operation progress is unavailable.");
  const isOperationKind = (
    value: string,
  ): value is "create_paused" | "activate" =>
    value === "create_paused" || value === "activate";
  const isOperationState = (
    value: string,
  ): value is
    | "queued"
    | "running"
    | "reconciliation_required"
    | "accepted"
    | "rejected"
    | "manual_resolution_required" =>
    value === "queued" ||
    value === "running" ||
    value === "reconciliation_required" ||
    value === "accepted" ||
    value === "rejected" ||
    value === "manual_resolution_required";
  const isStepKind = (value: string): value is ProviderDispatchStep["kind"] =>
    value === "campaign" ||
    value === "ad_set" ||
    value === "image_upload" ||
    value === "ad_creative" ||
    value === "ad" ||
    value === "activate_ad" ||
    value === "activate_ad_set" ||
    value === "activate_campaign";
  const isStepState = (
    value: string,
  ): value is
    | "prepared"
    | "dispatching"
    | "confirmed"
    | "rejected"
    | "unknown" =>
    value === "prepared" ||
    value === "dispatching" ||
    value === "confirmed" ||
    value === "rejected" ||
    value === "unknown";
  const [operation] = await tx
    .select({
      id: advertisingOperations.id,
      campaignId: advertisingOperations.campaignId,
      intentGeneration: advertisingOperations.intentGeneration,
      campaignIntentGeneration: advertisingCampaigns.intentGeneration,
      cancellationState: advertisingCampaigns.cancellationState,
      cancelledAt: advertisingCampaigns.cancelledAt,
      remoteStopRequired: advertisingCampaigns.remoteStopRequired,
      kind: advertisingOperations.kind,
      state: advertisingOperations.state,
      createdAt: advertisingOperations.createdAt,
      updatedAt: advertisingOperations.updatedAt,
      acceptedAt: advertisingOperations.acceptedAt,
    })
    .from(advertisingOperations)
    .innerJoin(
      advertisingCampaigns,
      and(
        eq(advertisingCampaigns.workspaceId, advertisingOperations.workspaceId),
        eq(advertisingCampaigns.id, advertisingOperations.campaignId),
      ),
    )
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, input.operationId),
      ),
    )
    .limit(1);
  if (!operation) throw notFound();
  if (
    !isOperationKind(operation.kind) ||
    !isOperationState(operation.state) ||
    !["none", "local_cancelled"].includes(operation.cancellationState)
  )
    throw progressUnavailable();

  const steps = await tx
    .select({
      ordinal: advertisingOperationSteps.ordinal,
      kind: advertisingOperationSteps.kind,
      state: advertisingOperationSteps.state,
    })
    .from(advertisingOperationSteps)
    .where(
      and(
        eq(advertisingOperationSteps.workspaceId, input.workspaceId),
        eq(advertisingOperationSteps.operationId, input.operationId),
      ),
    )
    .orderBy(asc(advertisingOperationSteps.ordinal))
    .limit(1_602);
  if (steps.length < 1 || steps.length > 1_601) {
    throw progressUnavailable();
  }
  const publicSteps = steps.map((step, index) => {
    if (
      !Number.isInteger(step.ordinal) ||
      step.ordinal !== index ||
      !isStepKind(step.kind) ||
      !isStepState(step.state)
    )
      throw progressUnavailable();
    return {
      ordinal: step.ordinal,
      kind: step.kind,
      state: step.state,
    };
  });
  return {
    id: operation.id,
    campaignId: operation.campaignId,
    intentGeneration: operation.intentGeneration,
    campaignIntentGeneration: operation.campaignIntentGeneration,
    cancellation: {
      state: operation.cancellationState,
      cancelledAt: operation.cancelledAt,
      remoteStopRequired: operation.remoteStopRequired,
      remotePauseConfirmed: false,
    },
    kind: operation.kind,
    state: operation.state,
    createdAt: operation.createdAt,
    updatedAt: operation.updatedAt,
    acceptedAt: operation.acceptedAt,
    steps: publicSteps,
  };
}

export type ClaimedOperation = {
  operation: typeof advertisingOperations.$inferSelect;
  review: typeof advertisingReviews.$inferSelect;
  steps: Array<typeof advertisingOperationSteps.$inferSelect>;
};

/** Bounded claim with workspace first, then connection/account/campaign/op/steps locks. */
export async function claimAdvertisingOperation(
  tx: AppTx,
  input: {
    workspaceId: string;
    workerId: string;
    now: Date;
    leaseMs: number;
    operationId?: string;
  },
): Promise<ClaimedOperation | null> {
  await tx.execute(
    sql`select id from identity_workspaces where id=${input.workspaceId} for update`,
  );
  const [row] = await tx
    .select({
      id: advertisingOperations.id,
      campaignId: advertisingOperations.campaignId,
      reviewId: advertisingOperations.reviewId,
      accountId: advertisingCampaigns.accountId,
      connectionId: advertisingAccounts.connectionId,
    })
    .from(advertisingOperations)
    .innerJoin(
      advertisingCampaigns,
      and(
        eq(advertisingCampaigns.workspaceId, advertisingOperations.workspaceId),
        eq(advertisingCampaigns.id, advertisingOperations.campaignId),
      ),
    )
    .innerJoin(
      advertisingAccounts,
      and(
        eq(advertisingAccounts.workspaceId, advertisingCampaigns.workspaceId),
        eq(advertisingAccounts.id, advertisingCampaigns.accountId),
      ),
    )
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.state, "queued"),
        eq(advertisingCampaigns.cancellationState, "none"),
        eq(
          advertisingOperations.intentGeneration,
          advertisingCampaigns.intentGeneration,
        ),
        ...(input.operationId
          ? [eq(advertisingOperations.id, input.operationId)]
          : []),
      ),
    )
    .orderBy(
      asc(advertisingOperations.createdAt),
      asc(advertisingOperations.id),
    )
    .limit(1);
  if (!row) return null;
  await tx.execute(
    sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${row.connectionId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_accounts where workspace_id = ${input.workspaceId} and id = ${row.accountId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_campaigns where workspace_id = ${input.workspaceId} and id = ${row.campaignId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_reviews where workspace_id = ${input.workspaceId} and id = ${row.reviewId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_operations where workspace_id = ${input.workspaceId} and id = ${row.id} for update`,
  );
  await tx.execute(
    sql`select id from advertising_operation_steps where workspace_id = ${input.workspaceId} and operation_id = ${row.id} order by ordinal for update`,
  );
  const [operation] = await tx
    .select()
    .from(advertisingOperations)
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, row.id),
        eq(advertisingOperations.state, "queued"),
      ),
    )
    .limit(1);
  const [review] = await tx
    .select()
    .from(advertisingReviews)
    .where(
      and(
        eq(advertisingReviews.workspaceId, input.workspaceId),
        eq(advertisingReviews.id, row.reviewId),
      ),
    )
    .limit(1);
  if (!operation || !review) return null;
  const [intent] = await tx
    .select({
      generation: advertisingCampaigns.intentGeneration,
      state: advertisingCampaigns.cancellationState,
    })
    .from(advertisingCampaigns)
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, input.workspaceId),
        eq(advertisingCampaigns.id, row.campaignId),
      ),
    )
    .limit(1);
  if (
    !intent ||
    intent.state !== "none" ||
    intent.generation !== operation.intentGeneration ||
    review.intentGeneration !== operation.intentGeneration
  )
    return null;
  const now = await databaseNow(tx);
  const [claimed] = await tx
    .update(advertisingOperations)
    .set({
      state: "running",
      fence: operation.fence + 1,
      leaseOwner: input.workerId,
      leaseExpiresAt: new Date(now.getTime() + input.leaseMs),
      updatedAt: now,
    })
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, operation.id),
        eq(advertisingOperations.state, "queued"),
        eq(advertisingOperations.fence, operation.fence),
      ),
    )
    .returning();
  if (!claimed) return null;
  const steps = await tx
    .select()
    .from(advertisingOperationSteps)
    .where(
      and(
        eq(advertisingOperationSteps.workspaceId, input.workspaceId),
        eq(advertisingOperationSteps.operationId, operation.id),
      ),
    )
    .orderBy(asc(advertisingOperationSteps.ordinal));
  await tx
    .update(advertisingOperationSteps)
    .set({ fence: claimed.fence, updatedAt: now })
    .where(
      and(
        eq(advertisingOperationSteps.workspaceId, input.workspaceId),
        eq(advertisingOperationSteps.operationId, operation.id),
      ),
    );
  return {
    operation: claimed,
    review,
    steps: steps.map((step) => ({ ...step, fence: claimed.fence })),
  };
}

/** Claim due rows for lookup-only reconciliation; the caller must never dispatch these steps. */
export async function claimAdvertisingReconciliationOperation(
  tx: AppTx,
  input: {
    workspaceId: string;
    workerId: string;
    now: Date;
    leaseMs: number;
    operationId?: string;
  },
): Promise<(ClaimedOperation & { reconciliationOnly: true }) | null> {
  await tx.execute(
    sql`select id from identity_workspaces where id=${input.workspaceId} for update`,
  );
  let now = await databaseNow(tx);
  const [row] = await tx
    .select({
      id: advertisingOperations.id,
      campaignId: advertisingOperations.campaignId,
      reviewId: advertisingOperations.reviewId,
      accountId: advertisingCampaigns.accountId,
      connectionId: advertisingAccounts.connectionId,
    })
    .from(advertisingOperations)
    .innerJoin(
      advertisingCampaigns,
      and(
        eq(advertisingCampaigns.workspaceId, advertisingOperations.workspaceId),
        eq(advertisingCampaigns.id, advertisingOperations.campaignId),
      ),
    )
    .innerJoin(
      advertisingAccounts,
      and(
        eq(advertisingAccounts.workspaceId, advertisingCampaigns.workspaceId),
        eq(advertisingAccounts.id, advertisingCampaigns.accountId),
      ),
    )
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.state, "reconciliation_required"),
        eq(advertisingCampaigns.cancellationState, "none"),
        eq(
          advertisingOperations.intentGeneration,
          advertisingCampaigns.intentGeneration,
        ),
        lte(advertisingOperations.nextReconcileAt, now),
        ...(input.operationId
          ? [eq(advertisingOperations.id, input.operationId)]
          : []),
      ),
    )
    .orderBy(
      asc(advertisingOperations.nextReconcileAt),
      asc(advertisingOperations.id),
    )
    .limit(1);
  if (!row) return null;
  await tx.execute(
    sql`select id from advertising_connections where workspace_id = ${input.workspaceId} and id = ${row.connectionId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_accounts where workspace_id = ${input.workspaceId} and id = ${row.accountId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_campaigns where workspace_id = ${input.workspaceId} and id = ${row.campaignId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_reviews where workspace_id = ${input.workspaceId} and id = ${row.reviewId} for update`,
  );
  await tx.execute(
    sql`select id from advertising_operations where workspace_id = ${input.workspaceId} and id = ${row.id} for update`,
  );
  await tx.execute(
    sql`select id from advertising_operation_steps where workspace_id = ${input.workspaceId} and operation_id = ${row.id} order by ordinal for update`,
  );
  const [operation] = await tx
    .select()
    .from(advertisingOperations)
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, row.id),
        eq(advertisingOperations.state, "reconciliation_required"),
        lte(advertisingOperations.nextReconcileAt, now),
      ),
    )
    .limit(1);
  const [review] = await tx
    .select()
    .from(advertisingReviews)
    .where(
      and(
        eq(advertisingReviews.workspaceId, input.workspaceId),
        eq(advertisingReviews.id, row.reviewId),
      ),
    )
    .limit(1);
  if (!operation || !review) return null;
  const [intent] = await tx
    .select({
      generation: advertisingCampaigns.intentGeneration,
      state: advertisingCampaigns.cancellationState,
    })
    .from(advertisingCampaigns)
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, input.workspaceId),
        eq(advertisingCampaigns.id, row.campaignId),
      ),
    )
    .limit(1);
  if (
    !intent ||
    intent.state !== "none" ||
    intent.generation !== operation.intentGeneration ||
    review.intentGeneration !== operation.intentGeneration
  )
    return null;
  now = await databaseNow(tx);
  const [claimed] = await tx
    .update(advertisingOperations)
    .set({
      state: "running",
      fence: operation.fence + 1,
      leaseOwner: input.workerId,
      leaseExpiresAt: new Date(now.getTime() + input.leaseMs),
      updatedAt: now,
    })
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, operation.id),
        eq(advertisingOperations.state, "reconciliation_required"),
        eq(advertisingOperations.fence, operation.fence),
      ),
    )
    .returning();
  if (!claimed) return null;
  const steps = await tx
    .select()
    .from(advertisingOperationSteps)
    .where(
      and(
        eq(advertisingOperationSteps.workspaceId, input.workspaceId),
        eq(advertisingOperationSteps.operationId, operation.id),
      ),
    )
    .orderBy(asc(advertisingOperationSteps.ordinal));
  await tx
    .update(advertisingOperationSteps)
    .set({ fence: claimed.fence, updatedAt: now })
    .where(
      and(
        eq(advertisingOperationSteps.workspaceId, input.workspaceId),
        eq(advertisingOperationSteps.operationId, operation.id),
      ),
    );
  return {
    operation: claimed,
    review,
    steps: steps.map((step) => ({ ...step, fence: claimed.fence })),
    reconciliationOnly: true,
  };
}

/** Persist a step's dispatch reservation before external I/O. */
export async function reserveAdvertisingStep(
  tx: AppTx,
  input: {
    workspaceId: string;
    operationId: string;
    actorId: string;
    ordinal: number;
    workerId: string;
    fence: number;
    now: Date;
  },
) {
  const parentRef = await lockOperationParents(
    tx,
    input.workspaceId,
    input.operationId,
  );
  const [workspace] = await tx
    .select({ ownerUserId: identityWorkspaces.ownerUserId })
    .from(identityWorkspaces)
    .where(
      and(
        eq(identityWorkspaces.id, input.workspaceId),
        eq(identityWorkspaces.ownerUserId, input.actorId),
      ),
    )
    .limit(1);
  const [membership] = await tx
    .select({ userId: identityMemberships.userId })
    .from(identityMemberships)
    .where(
      and(
        eq(identityMemberships.workspaceId, input.workspaceId),
        eq(identityMemberships.userId, input.actorId),
      ),
    )
    .limit(1);
  if (!workspace || !membership || parentRef.actorId !== input.actorId)
    throw conflict(
      "Initiating workspace owner authorization is no longer valid.",
    );
  await tx.execute(
    sql`select id from advertising_operation_steps where workspace_id = ${input.workspaceId} and operation_id = ${input.operationId} and ordinal = ${input.ordinal} for update`,
  );
  const [operation] = await tx
    .select()
    .from(advertisingOperations)
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, input.operationId),
      ),
    )
    .limit(1);
  const [step] = await tx
    .select()
    .from(advertisingOperationSteps)
    .where(
      and(
        eq(advertisingOperationSteps.workspaceId, input.workspaceId),
        eq(advertisingOperationSteps.operationId, input.operationId),
        eq(advertisingOperationSteps.ordinal, input.ordinal),
      ),
    )
    .limit(1);
  const [review] = await tx
    .select()
    .from(advertisingReviews)
    .where(
      and(
        eq(advertisingReviews.workspaceId, input.workspaceId),
        eq(advertisingReviews.id, operation?.reviewId ?? ""),
      ),
    )
    .limit(1);
  const [campaign] = await tx
    .select()
    .from(advertisingCampaigns)
    .where(
      and(
        eq(advertisingCampaigns.workspaceId, input.workspaceId),
        eq(advertisingCampaigns.id, operation?.campaignId ?? ""),
      ),
    )
    .limit(1);
  const [account] = await tx
    .select()
    .from(advertisingAccounts)
    .where(
      and(
        eq(advertisingAccounts.workspaceId, input.workspaceId),
        eq(advertisingAccounts.id, parentRef.accountId ?? ""),
      ),
    )
    .limit(1);
  const [connection] = account
    ? await tx
        .select()
        .from(advertisingConnections)
        .where(
          and(
            eq(advertisingConnections.workspaceId, input.workspaceId),
            eq(advertisingConnections.id, account.connectionId),
          ),
        )
        .limit(1)
    : [];
  const now = await databaseNow(tx);
  if (!operation || !step || !review || !campaign || !account || !connection)
    throw notFound();
  if (
    operation.state !== "running" ||
    operation.leaseOwner !== input.workerId ||
    operation.fence !== input.fence ||
    !operation.leaseExpiresAt ||
    operation.leaseExpiresAt <= now ||
    step.state !== "prepared" ||
    step.fence !== input.fence
  )
    throw conflict("Operation lease is stale; no provider request was sent.");
  const versions = review.dependencyVersions as {
    advertisingExecution?: {
      accountRevision?: number;
      connectionRevision?: number;
    };
  };
  const validLifecycle =
    operation.kind === "activate"
      ? campaign.lifecycle === "accepted" &&
        campaign.activationState === "submitting" &&
        campaign.acceptedActivationOperationId === operation.id
      : campaign.lifecycle === "submitting";
  if (
    parentRef.cancellationState !== "none" ||
    operation.intentGeneration !== parentRef.intentGeneration ||
    review.intentGeneration !== parentRef.intentGeneration ||
    review.invalidatedAt ||
    review.expiresAt <= now ||
    review.campaignRevision !== campaign.revision ||
    review.snapshotHash !== operation.snapshotHash ||
    account.revision !== operation.accountRevision ||
    connection.revision !== operation.connectionRevision ||
    versions.advertisingExecution?.accountRevision !== account.revision ||
    versions.advertisingExecution?.connectionRevision !== connection.revision ||
    account.state !== "connected" ||
    connection.state !== "connected" ||
    !validLifecycle
  )
    throw conflict(
      "A reviewed campaign, account, connection or dependency version changed before dispatch.",
    );
  const [reserved] = await tx
    .update(advertisingOperationSteps)
    .set({
      state: "dispatching",
      dispatchedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(advertisingOperationSteps.workspaceId, input.workspaceId),
        eq(advertisingOperationSteps.operationId, input.operationId),
        eq(advertisingOperationSteps.ordinal, input.ordinal),
        eq(advertisingOperationSteps.state, "prepared"),
        eq(advertisingOperationSteps.fence, input.fence),
      ),
    )
    .returning();
  if (!reserved) throw conflict("Step was already reserved.");
  await tx
    .update(advertisingOperations)
    .set({
      dispatchStartedAt: operation.dispatchStartedAt ?? now,
      updatedAt: now,
    })
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, input.operationId),
        eq(advertisingOperations.fence, input.fence),
      ),
    );
  return { operation, step: reserved };
}

export async function renewAdvertisingLease(
  tx: AppTx,
  input: {
    workspaceId: string;
    operationId: string;
    workerId: string;
    fence: number;
    now: Date;
    leaseMs?: number;
  },
) {
  const parentRef = await lockOperationParents(
    tx,
    input.workspaceId,
    input.operationId,
  );
  const [operation] = await tx
    .select()
    .from(advertisingOperations)
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, input.operationId),
      ),
    )
    .limit(1);
  const now = await databaseNow(tx);
  if (
    !operation ||
    parentRef.cancellationState !== "none" ||
    operation.intentGeneration !== parentRef.intentGeneration ||
    operation.state !== "running" ||
    operation.leaseOwner !== input.workerId ||
    operation.fence !== input.fence ||
    !operation.leaseExpiresAt ||
    operation.leaseExpiresAt <= now
  )
    return false;
  const [renewed] = await tx
    .update(advertisingOperations)
    .set({
      leaseExpiresAt: new Date(now.getTime() + (input.leaseMs ?? 60_000)),
      updatedAt: now,
    })
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, input.operationId),
        eq(advertisingOperations.state, "running"),
        eq(advertisingOperations.leaseOwner, input.workerId),
        eq(advertisingOperations.fence, input.fence),
      ),
    )
    .returning({ id: advertisingOperations.id });
  return Boolean(renewed);
}

export async function recordAdvertisingStepResult(
  tx: AppTx,
  input: {
    workspaceId: string;
    operationId: string;
    ordinal: number;
    workerId: string;
    fence: number;
    result: {
      state: "confirmed" | "rejected" | "unknown";
      providerId?: string;
      parentProviderId?: string;
      safeError?: string;
      providerStatus?: string;
    };
    now: Date;
  },
) {
  const parentRef = await lockOperationParents(
    tx,
    input.workspaceId,
    input.operationId,
  );
  await tx.execute(
    sql`select id from advertising_operation_steps where workspace_id = ${input.workspaceId} and operation_id = ${input.operationId} and ordinal = ${input.ordinal} for update`,
  );
  const [operation] = await tx
    .select()
    .from(advertisingOperations)
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, input.operationId),
      ),
    )
    .limit(1);
  const [step] = await tx
    .select()
    .from(advertisingOperationSteps)
    .where(
      and(
        eq(advertisingOperationSteps.workspaceId, input.workspaceId),
        eq(advertisingOperationSteps.operationId, input.operationId),
        eq(advertisingOperationSteps.ordinal, input.ordinal),
      ),
    )
    .limit(1);
  const now = await databaseNow(tx);
  if (!operation || !step) throw notFound();
  if (
    parentRef.cancellationState !== "none" ||
    operation.intentGeneration !== parentRef.intentGeneration ||
    operation.state !== "running" ||
    operation.leaseOwner !== input.workerId ||
    operation.fence !== input.fence ||
    step.fence !== input.fence ||
    !operation.leaseExpiresAt ||
    operation.leaseExpiresAt <= now
  ) {
    await tx.insert(advertisingAuditEvents).values({
      workspaceId: input.workspaceId,
      operationId: operation.id,
      campaignId: operation.campaignId,
      eventType: "worker.stale_result",
      fence: input.fence,
      metadata: {
        ordinal: input.ordinal,
        operationGeneration: operation.intentGeneration,
        campaignGeneration: parentRef.intentGeneration,
        locallyCancelled: parentRef.cancellationState !== "none",
        state: input.result.state,
        receivedAt: now.toISOString(),
        providerId: input.result.providerId ?? null,
        parentProviderId: input.result.parentProviderId ?? null,
        providerStatus: input.result.providerStatus?.slice(0, 40) ?? null,
        safeError: safeProviderEvidence(input.result.safeError),
      },
      createdAt: now,
    });
    return { acceptedByFence: false, operation };
  }
  const nextState =
    input.result.state === "confirmed" ? "confirmed" : input.result.state;
  await tx
    .update(advertisingOperationSteps)
    .set({
      state: nextState,
      providerId: input.result.providerId ?? null,
      parentProviderId: input.result.parentProviderId ?? null,
      safeEvidence: {
        status: input.result.providerStatus ?? null,
        error: input.result.safeError ?? null,
      },
      updatedAt: now,
    })
    .where(
      and(
        eq(advertisingOperationSteps.workspaceId, input.workspaceId),
        eq(advertisingOperationSteps.operationId, input.operationId),
        eq(advertisingOperationSteps.ordinal, input.ordinal),
        eq(advertisingOperationSteps.fence, input.fence),
      ),
    );
  return { acceptedByFence: true, operation };
}

export async function finishAdvertisingOperation(
  tx: AppTx,
  input: {
    workspaceId: string;
    operationId: string;
    workerId: string;
    fence: number;
    state:
      | "accepted"
      | "reconciliation_required"
      | "rejected"
      | "manual_resolution_required";
    outcome: Record<string, unknown>;
    safeError?: string;
    reconcileDelayMs?: number;
    now: Date;
  },
) {
  const parentRef = await lockOperationParents(
    tx,
    input.workspaceId,
    input.operationId,
  );
  const [operation] = await tx
    .select()
    .from(advertisingOperations)
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, input.operationId),
      ),
    )
    .limit(1);
  const now = await databaseNow(tx);
  if (!operation) throw notFound();
  if (
    parentRef.cancellationState !== "none" ||
    operation.intentGeneration !== parentRef.intentGeneration ||
    operation.state !== "running" ||
    operation.leaseOwner !== input.workerId ||
    operation.fence !== input.fence ||
    !operation.leaseExpiresAt ||
    operation.leaseExpiresAt <= now
  )
    return false;
  await tx
    .update(advertisingOperations)
    .set({
      state: input.state,
      outcome: input.outcome,
      safeError: input.safeError?.slice(0, 300) ?? null,
      acceptedAt: input.state === "accepted" ? now : null,
      leaseOwner: null,
      leaseExpiresAt: null,
      nextReconcileAt:
        input.state === "reconciliation_required"
          ? new Date(now.getTime() + (input.reconcileDelayMs ?? 30_000))
          : null,
      updatedAt: now,
    })
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.id, input.operationId),
        eq(advertisingOperations.fence, input.fence),
      ),
    );
  const lifecycle =
    input.state === "accepted"
      ? "accepted"
      : input.state === "rejected"
        ? "rejected"
        : "reconciliation_required";
  if (operation.kind === "activate") {
    const activationState =
      input.state === "accepted"
        ? "accepted"
        : input.state === "rejected"
          ? "failed_no_effect"
          : input.state === "manual_resolution_required"
            ? "reconciliation_required"
            : "reconciliation_required";
    await tx
      .update(advertisingCampaigns)
      .set({
        activationState,
        acceptedActivationOperationId:
          input.state === "rejected" ? null : operation.id,
        updatedAt: now,
      })
      .where(
        and(
          eq(advertisingCampaigns.workspaceId, input.workspaceId),
          eq(advertisingCampaigns.id, parentRef.campaignId),
        ),
      );
  } else {
    await tx
      .update(advertisingCampaigns)
      .set({
        lifecycle,
        acceptedOperationId: input.state === "accepted" ? operation.id : null,
        updatedAt: now,
      })
      .where(
        and(
          eq(advertisingCampaigns.workspaceId, input.workspaceId),
          eq(advertisingCampaigns.id, parentRef.campaignId),
        ),
      );
  }
  return true;
}

/** Expired running leases never become fresh-write candidates. */
export async function quarantineExpiredAdvertisingOperations(
  tx: AppTx,
  input: { workspaceId: string; now: Date; limit?: number },
) {
  let now = await databaseNow(tx);
  const ids = await tx
    .select({
      id: advertisingOperations.id,
      campaignId: advertisingOperations.campaignId,
    })
    .from(advertisingOperations)
    .where(
      and(
        eq(advertisingOperations.workspaceId, input.workspaceId),
        eq(advertisingOperations.state, "running"),
        lt(advertisingOperations.leaseExpiresAt, now),
      ),
    )
    .orderBy(asc(advertisingOperations.id))
    .limit(Math.min(input.limit ?? 25, 25));
  for (const row of ids) {
    const parentRef = await lockOperationParents(tx, input.workspaceId, row.id);
    await tx.execute(
      sql`select id from advertising_operation_steps where workspace_id = ${input.workspaceId} and operation_id = ${row.id} order by ordinal for update`,
    );
    const [op] = await tx
      .select()
      .from(advertisingOperations)
      .where(
        and(
          eq(advertisingOperations.workspaceId, input.workspaceId),
          eq(advertisingOperations.id, row.id),
        ),
      )
      .limit(1);
    now = await databaseNow(tx);
    if (
      !op ||
      op.state !== "running" ||
      !op.leaseExpiresAt ||
      op.leaseExpiresAt > now
    )
      continue;
    await tx
      .update(advertisingOperations)
      .set({
        state: "reconciliation_required",
        leaseOwner: null,
        leaseExpiresAt: null,
        nextReconcileAt: new Date(now.getTime() + 30_000),
        safeError:
          "Worker lease expired after dispatch ownership was established; outcome requires reconciliation.",
        updatedAt: now,
      })
      .where(
        and(
          eq(advertisingOperations.workspaceId, input.workspaceId),
          eq(advertisingOperations.id, row.id),
          eq(advertisingOperations.fence, op.fence),
        ),
      );
    if (
      parentRef.cancellationState !== "none" ||
      op.intentGeneration !== parentRef.intentGeneration
    )
      continue;
    if (op.kind === "activate")
      await tx
        .update(advertisingCampaigns)
        .set({
          activationState: "reconciliation_required",
          updatedAt: now,
        })
        .where(
          and(
            eq(advertisingCampaigns.workspaceId, input.workspaceId),
            eq(advertisingCampaigns.id, parentRef.campaignId),
          ),
        );
    else
      await tx
        .update(advertisingCampaigns)
        .set({ lifecycle: "reconciliation_required", updatedAt: now })
        .where(
          and(
            eq(advertisingCampaigns.workspaceId, input.workspaceId),
            eq(advertisingCampaigns.id, parentRef.campaignId),
          ),
        );
  }
  return ids.length;
}
