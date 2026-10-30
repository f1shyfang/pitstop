import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { getDb } from "@/lib/db";
import { createCreativeAssetPort } from "@/modules/creative/infrastructure/creative-asset";
import { workspaceId as brandWorkspaceId } from "@/modules/identity/domain/ids";
import {
  advertisingHttpError,
  pathId,
  workspaceIdFrom,
} from "../application/http";
import {
  AdvertisingValidationError,
  type CampaignSnapshot,
  projectCampaignBudgetLimits,
} from "../domain/advertising";
import { createMetaProvider } from "../infrastructure/meta-provider";
import {
  createAdvertisingReview,
  enqueueAdvertisingOperation,
  getAdvertisingOperationStatus,
} from "../infrastructure/operations-repository";
import { getCampaign } from "../infrastructure/repository";
import {
  advertisingAccounts,
  advertisingConnections,
} from "../infrastructure/schema";

function configuredMetaProvider() {
  return createMetaProvider({
    appId: process.env.META_ADS_APP_ID,
    appSecret: process.env.META_ADS_APP_SECRET,
    apiVersion: process.env.META_ADS_API_VERSION,
  });
}

function toSnapshot(
  detail: Awaited<ReturnType<typeof getCampaign>>,
): CampaignSnapshot {
  if (!detail.account || detail.account.state !== "connected")
    throw conflict(
      "Attach a connected Meta ad account before reviewing this draft.",
    );
  return {
    schemaVersion: 1,
    campaign: {
      id: detail.id,
      workspaceId: detail.workspaceId,
      accountId: detail.accountId,
      name: detail.name,
      objective: detail.objective,
      lifecycle: detail.lifecycle as CampaignSnapshot["campaign"]["lifecycle"],
      revision: detail.revision,
      budgetMode:
        detail.budgetMode as CampaignSnapshot["campaign"]["budgetMode"],
      amountMinor: detail.amountMinor?.toString() ?? null,
      currency: detail.currency,
      startsAt: detail.startsAt?.toISOString() ?? null,
      endsAt: detail.endsAt?.toISOString() ?? null,
      timezone: detail.displayTimezone,
    },
    account: {
      id: detail.account.id,
      provider: "meta",
      externalAccountId: detail.account.externalAccountId,
      name: detail.account.name,
      currency: detail.account.currency,
      timezone: detail.account.providerTimezone,
      revision: detail.account.revision,
      ...projectCampaignBudgetLimits(detail.account.capabilities),
      trafficOptimizationGoal:
        typeof detail.account.capabilities.trafficOptimizationGoal === "string"
          ? detail.account.capabilities.trafficOptimizationGoal
          : undefined,
      trafficBillingEvent:
        typeof detail.account.capabilities.trafficBillingEvent === "string"
          ? detail.account.capabilities.trafficBillingEvent
          : undefined,
      trafficPromotedObject: isRecord(
        detail.account.capabilities.trafficPromotedObject,
      )
        ? detail.account.capabilities.trafficPromotedObject
        : null,
    },
    adSets: detail.adSets
      .filter((set) => !set.archivedAt)
      .map((set) => ({
        id: set.id,
        name: set.name,
        targeting: set.targeting,
        placements: set.placements,
        startsAt: set.startsAt?.toISOString() ?? null,
        endsAt: set.endsAt?.toISOString() ?? null,
        ads: set.ads
          .filter((ad) => !ad.archivedAt)
          .map((ad) => ({
            id: ad.id,
            name: ad.name,
            creativeReference: ad.creativeReference,
            creativeVersion: ad.creativeVersion,
            providerImageHash: null,
            pageId: ad.pageId,
            message: ad.message,
            destinationUrl: ad.destinationUrl,
          })),
      })),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function operationPathIds(request: Request): {
  workspaceId: string;
  operationId: string;
} {
  const parts = new URL(request.url).pathname.split("/").filter(Boolean);
  const advertisingIndex = parts.indexOf("advertising");
  const index = parts.indexOf("operations");
  const workspaceId = parts[advertisingIndex + 1];
  const id = parts[index + 1];
  const canonicalUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (
    advertisingIndex < 0 ||
    index !== advertisingIndex + 2 ||
    !workspaceId ||
    !canonicalUuid.test(workspaceId)
  )
    throw new IdentityError(
      "VALIDATION_ERROR",
      "A valid workspace ID is required.",
    );
  if (!id || !canonicalUuid.test(id))
    throw new IdentityError(
      "VALIDATION_ERROR",
      "A valid operation ID is required.",
    );
  return { workspaceId, operationId: id };
}

const reviewRequest = z.object({}).strict();
const confirmRequest = z
  .object({
    reviewId: z.string().uuid(),
    snapshotHash: z.string().regex(/^[a-f0-9]{64}$/),
    requestKey: z.string().regex(/^[\x21-\x7e]{16,128}$/),
  })
  .strict();

/** Review does read-only provider preflight before writing the immutable 10m review. */
export const postAdvertisingReview = identityRoute(async (request) => {
  guardMutation(request);
  await readJson(request, reviewRequest);
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  const campaignId = pathId(request, "campaigns");
  const loaded = await withWorkspaceMutation(
    actor,
    workspaceId,
    "owner",
    async (tx) => {
      const detail = await getCampaign(tx, workspaceId, campaignId);
      const snapshot = toSnapshot(detail);
      const [account] = await tx
        .select()
        .from(advertisingAccounts)
        .where(
          and(
            eq(advertisingAccounts.workspaceId, workspaceId),
            eq(advertisingAccounts.id, snapshot.account.id),
          ),
        )
        .limit(1);
      const [connection] = account
        ? await tx
            .select()
            .from(advertisingConnections)
            .where(
              and(
                eq(advertisingConnections.workspaceId, workspaceId),
                eq(advertisingConnections.id, account.connectionId),
              ),
            )
            .limit(1)
        : [];
      if (
        !account ||
        !connection ||
        connection.state !== "connected" ||
        !connection.secretRef
      )
        throw new AdvertisingValidationError([
          {
            path: "accountId",
            code: "connection_unavailable",
            message:
              "Reconnect the Meta account before reviewing a paid operation.",
          },
        ]);
      const ads = snapshot.adSets.flatMap((set) => set.ads);
      if (
        !ads.length ||
        ads.some((ad) => !ad.creativeReference || !ad.creativeVersion)
      )
        throw new AdvertisingValidationError([
          {
            path: "ads",
            code: "creative_required",
            message:
              "Every active ad needs a ready same-workspace image version before review.",
          },
        ]);
      const requests = ads.map((ad) => ({
        workspaceId: brandWorkspaceId(workspaceId),
        assetId: ad.creativeReference as string,
        usage: "advertising" as const,
        expectedVersion: ad.creativeVersion as string,
        constraints: {
          allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
          maxBytes: 10_485_760,
          maxWidth: 4096,
          maxHeight: 4096,
          maxPixels: 40_000_000,
        },
      }));
      const hydrated: CampaignSnapshot =
        await createCreativeAssetPort().withReadyAssets(
          tx,
          requests,
          async (ready): Promise<CampaignSnapshot> => {
            const byId = new Map(ready.map((asset) => [asset.assetId, asset]));
            return {
              ...snapshot,
              adSets: snapshot.adSets.map((set) => ({
                ...set,
                ads: set.ads.map((ad) => {
                  const asset = byId.get(ad.creativeReference ?? "");
                  if (!asset)
                    throw new AdvertisingValidationError([
                      {
                        path: `ads.${ad.id}.creativeReference`,
                        code: "creative_unavailable",
                        message:
                          "The selected image version is no longer ready.",
                      },
                    ]);
                  return {
                    ...ad,
                    creativeAsset: {
                      checksumSha256: asset.checksumSha256,
                      mimeType: asset.mimeType as
                        | "image/jpeg"
                        | "image/png"
                        | "image/webp",
                      measuredBytes: asset.measuredBytes,
                      width: asset.width ?? 0,
                      height: asset.height ?? 0,
                    },
                  };
                }),
              })),
            };
          },
        );
      return {
        snapshot: hydrated,
        accountRevision: account.revision,
        connectionRevision: connection.revision,
        planningReference: detail.planningReference,
        planningVersion: detail.planningVersion,
      };
    },
  );
  const provider = configuredMetaProvider();
  const issues = await provider.preflight(loaded.snapshot);
  if (loaded.planningReference && !loaded.planningVersion)
    issues.push({
      path: "planningReference",
      code: "planning_version_missing",
      message: "The planning reference has no immutable version.",
    });
  // Billing has not published an advertising launch entitlement. Never create a review without it.
  issues.push({
    path: "billing",
    code: "entitlement_unavailable",
    message:
      "Paid campaign eligibility is unavailable until Billing publishes an advertising launch capability.",
  });
  if (issues.length)
    throw advertisingHttpError(new AdvertisingValidationError(issues));

  return withWorkspaceMutation(actor, workspaceId, "owner", async (tx) => {
    try {
      const review = await createAdvertisingReview(tx, {
        actor,
        workspaceId,
        campaignId,
        id: randomUUID(),
        snapshot: loaded.snapshot,
        buildProviderSteps: (snapshot) => provider.buildPausedSteps(snapshot),
        dependencyVersions: loaded.planningReference
          ? {
              planning: {
                reference: loaded.planningReference,
                version: loaded.planningVersion,
              },
            }
          : {},
        connectionRevision: loaded.connectionRevision,
      });
      return {
        id: review.id,
        kind: review.kind,
        snapshot: review.canonicalSnapshot,
        snapshotHash: review.snapshotHash,
        expiresAt: review.expiresAt,
      };
    } catch (error) {
      return advertisingHttpError(error);
    }
  });
});

export const postAdvertisingConfirm = identityRoute(async (request) => {
  guardMutation(request);
  const body = await readJson(request, confirmRequest);
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  const campaignId = pathId(request, "campaigns");
  const operation = await withWorkspaceMutation(
    actor,
    workspaceId,
    "owner",
    async (tx) => {
      try {
        return await enqueueAdvertisingOperation(tx, {
          actor,
          workspaceId,
          campaignId,
          reviewId: body.reviewId,
          snapshotHash: body.snapshotHash,
          requestKey: body.requestKey,
          operationId: randomUUID(),
        });
      } catch (error) {
        return advertisingHttpError(error);
      }
    },
  );
  return {
    id: operation.id,
    campaignId: operation.campaignId,
    kind: operation.kind,
    state: operation.state,
    createdAt: operation.createdAt,
  };
});

export const getAdvertisingOperation = identityRoute(async (request) => {
  const { workspaceId, operationId } = operationPathIds(request);
  const actor = await requireActor();
  return withWorkspaceMutation(actor, workspaceId, "owner", async (tx) => {
    try {
      return await getAdvertisingOperationStatus(tx, {
        workspaceId,
        operationId,
      });
    } catch (error) {
      return advertisingHttpError(error);
    }
  });
});
