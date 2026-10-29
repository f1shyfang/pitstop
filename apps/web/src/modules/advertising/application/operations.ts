import { createHash } from "node:crypto";
import type { CampaignSnapshot } from "../domain/advertising";
import type { ProviderDispatchStep } from "../domain/provider";

export const REVIEW_TTL_MS = 10 * 60 * 1000;
export const OPERATION_LEASE_MS = 60 * 1000;
export const MAX_RUN_OPERATIONS = 25;
export const MAX_RUN_MS = 30 * 1000;

export type OperationKind = "create_paused" | "activate";
export type ReviewState = {
  id: string;
  workspaceId: string;
  campaignId: string;
  actorId: string;
  kind: OperationKind;
  campaignRevision: number;
  snapshot: CampaignSnapshot | Record<string, unknown>;
  snapshotHash: string;
  dependencyVersions: Record<string, unknown>;
  creationOperationId?: string | null;
  providerInventory?: { adSetIds: string[]; adIds: string[] } | null;
  providerFingerprint?: string | null;
  providerObservedAt?: string | null;
  accountRevision: number;
  connectionRevision: number;
  createdAt: string;
  expiresAt: string;
};

export type ConfirmOperationInput = {
  review: ReviewState;
  workspaceId: string;
  actorId: string;
  requestKey: string;
  snapshotHash: string;
  now: Date;
  operationId: string;
};

export type ConfirmOperation = {
  workspaceId: string;
  campaignId: string;
  reviewId: string;
  kind: OperationKind;
  actorId: string;
  requestKey: string;
  requestHash: string;
  snapshot: CampaignSnapshot | Record<string, unknown>;
  snapshotHash: string;
  accountRevision: number;
  connectionRevision: number;
  creationOperationId?: string | null;
  operationId: string;
  createdAt: string;
};

export function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
    .join(",")}}`;
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function canonicalSnapshot(
  snapshot: CampaignSnapshot,
): CampaignSnapshot {
  return {
    ...snapshot,
    adSets: [...snapshot.adSets]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((set) => ({
        ...set,
        ads: [...set.ads].sort((a, b) => a.id.localeCompare(b.id)),
      })),
  };
}

export function snapshotHash(
  snapshot: CampaignSnapshot | Record<string, unknown>,
): string {
  return sha256(stableJson(snapshot));
}

export function reviewSnapshotHash(input: {
  kind: OperationKind;
  snapshot: CampaignSnapshot | Record<string, unknown>;
  dependencyVersions: Record<string, unknown>;
  accountRevision: number;
  connectionRevision: number;
  creationOperationId?: string | null;
  providerInventory?: { adSetIds: string[]; adIds: string[] } | null;
  providerFingerprint?: string | null;
  providerObservedAt?: string | null;
}): string {
  return sha256(
    stableJson({
      version: 1,
      kind: input.kind,
      snapshot: input.snapshot,
      dependencyVersions: input.dependencyVersions,
      accountRevision: input.accountRevision,
      connectionRevision: input.connectionRevision,
      creationOperationId: input.creationOperationId ?? null,
      providerInventory: input.providerInventory ?? null,
      providerFingerprint: input.providerFingerprint ?? null,
      providerObservedAt: input.providerObservedAt ?? null,
    }),
  );
}

export function createReviewState(input: {
  id: string;
  workspaceId: string;
  actorId: string;
  snapshot: CampaignSnapshot;
  dependencyVersions: Record<string, unknown>;
  connectionRevision: number;
  now: Date;
}): ReviewState {
  const snapshot = canonicalSnapshot(input.snapshot);
  const expiresAt = new Date(input.now.getTime() + REVIEW_TTL_MS);
  return {
    id: input.id,
    workspaceId: input.workspaceId,
    campaignId: snapshot.campaign.id,
    actorId: input.actorId,
    kind: "create_paused",
    campaignRevision: snapshot.campaign.revision,
    snapshot,
    dependencyVersions: input.dependencyVersions,
    accountRevision: snapshot.account.revision,
    connectionRevision: input.connectionRevision,
    snapshotHash: reviewSnapshotHash({
      kind: "create_paused",
      snapshot,
      dependencyVersions: input.dependencyVersions,
      accountRevision: snapshot.account.revision,
      connectionRevision: input.connectionRevision,
    }),
    createdAt: input.now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}

export function confirmOperation(
  input: ConfirmOperationInput,
): ConfirmOperation {
  const { review } = input;
  if (
    review.workspaceId !== input.workspaceId ||
    review.actorId !== input.actorId
  )
    throw new Error("Review is not bound to this actor and workspace.");
  if (
    review.snapshotHash !== input.snapshotHash ||
    reviewSnapshotHash(review) !== review.snapshotHash
  )
    throw new Error("Review snapshot hash is invalid or stale.");
  if (Date.parse(review.expiresAt) <= input.now.getTime())
    throw new Error("Review expired; review the campaign again.");
  if (
    review.kind === "activate" &&
    (!review.creationOperationId ||
      !review.providerInventory ||
      !review.providerFingerprint ||
      !review.providerObservedAt)
  )
    throw new Error(
      "Activation review lacks its accepted paused hierarchy evidence.",
    );
  if (!/^[\x21-\x7e]{16,128}$/.test(input.requestKey))
    throw new Error(
      "Use a stable request key from 16 to 128 printable characters.",
    );
  const requestHash = operationRequestHash(review);
  return {
    workspaceId: review.workspaceId,
    campaignId: review.campaignId,
    reviewId: review.id,
    kind: review.kind,
    actorId: review.actorId,
    requestKey: input.requestKey,
    requestHash,
    snapshot: review.snapshot,
    snapshotHash: review.snapshotHash,
    accountRevision: review.accountRevision,
    connectionRevision: review.connectionRevision,
    creationOperationId: review.creationOperationId ?? null,
    operationId: input.operationId,
    createdAt: input.now.toISOString(),
  };
}

export function operationRequestHash(review: ReviewState): string {
  return sha256(
    stableJson({
      kind: review.kind,
      reviewId: review.id,
      snapshotHash: review.snapshotHash,
      creationOperationId: review.creationOperationId ?? null,
      providerFingerprint: review.providerFingerprint ?? null,
      providerInventory: review.providerInventory ?? null,
    }),
  );
}

export function validatePreparedSteps(
  steps: ProviderDispatchStep[],
  kind: OperationKind = "create_paused",
): ProviderDispatchStep[] {
  if (steps.length < 1 || steps.length > 1_601)
    throw new Error("Provider returned an unsupported operation step count.");
  const ordered = [...steps].sort((a, b) => a.ordinal - b.ordinal);
  const keys = new Set<string>();
  for (let index = 0; index < ordered.length; index += 1) {
    const step = ordered[index];
    if (step.ordinal !== index)
      throw new Error("Provider step order must be contiguous from zero.");
    if (!step.providerKey || keys.has(step.providerKey))
      throw new Error("Provider step keys must be unique.");
    if (kind === "create_paused" && step.kind.startsWith("activate_"))
      throw new Error("Paused creation cannot contain activation steps.");
    if (kind === "activate" && !step.kind.startsWith("activate_"))
      throw new Error("Activation can contain only status activation steps.");
    keys.add(step.providerKey);
  }
  if (kind === "activate") {
    const last = ordered.at(-1);
    if (last?.kind !== "activate_campaign")
      throw new Error("Campaign activation must be the final provider step.");
    if (
      !ordered.some((step) => step.kind === "activate_ad") ||
      !ordered.some((step) => step.kind === "activate_ad_set")
    )
      throw new Error(
        "Activation requires every ad and ad set before the campaign step.",
      );
    let phase = 0;
    let campaignCount = 0;
    let previousAd = "";
    let previousAdSet = "";
    for (const step of ordered) {
      const next =
        step.kind === "activate_ad"
          ? 1
          : step.kind === "activate_ad_set"
            ? 2
            : step.kind === "activate_campaign"
              ? 3
              : 0;
      if (next < phase || next === 0)
        throw new Error(
          "Activation steps must order ads, ad sets, then campaign.",
        );
      if (step.kind === "activate_ad") {
        if (previousAd && step.localId.localeCompare(previousAd) <= 0)
          throw new Error(
            "Activation ads must be sorted by local remote-object binding.",
          );
        previousAd = step.localId;
      }
      if (step.kind === "activate_ad_set") {
        if (previousAdSet && step.localId.localeCompare(previousAdSet) <= 0)
          throw new Error(
            "Activation ad sets must be sorted by local remote-object binding.",
          );
        previousAdSet = step.localId;
      }
      if (step.kind === "activate_campaign") campaignCount += 1;
      phase = next;
    }
    if (campaignCount !== 1)
      throw new Error("Activation requires one final campaign step.");
  }
  return ordered;
}

export function validatePausedProviderPlan(
  snapshot: CampaignSnapshot,
  steps: ProviderDispatchStep[],
): ProviderDispatchStep[] {
  const ordered = validatePreparedSteps(steps, "create_paused");
  const accountId = snapshot.account.externalAccountId.startsWith("act_")
    ? snapshot.account.externalAccountId
    : `act_${snapshot.account.externalAccountId}`;
  const campaign = snapshot.campaign;
  const budgetField =
    campaign.budgetMode === "daily" ? "daily_budget" : "lifetime_budget";
  const expected: ProviderDispatchStep[] = [
    {
      ordinal: 0,
      kind: "campaign",
      method: "POST",
      path: `${accountId}/campaigns`,
      body: {
        name: campaign.name,
        objective: campaign.objective ?? "",
        special_ad_categories: "[]",
        status: "PAUSED",
        buying_type: "AUCTION",
        [budgetField]: campaign.amountMinor ?? "",
      },
      providerKey: `campaign:${campaign.id}`,
      localId: campaign.id,
    },
  ];
  const accountLimits = snapshot.account as CampaignSnapshot["account"] & {
    trafficOptimizationGoal?: string;
    trafficBillingEvent?: string;
  };
  let ordinal = 1;
  for (const set of snapshot.adSets) {
    const adSetKey = `ad_set:${set.id}`;
    const targeting = { ...set.targeting };
    for (const key of [
      "publisher_platforms",
      "facebook_positions",
      "instagram_positions",
      "messenger_positions",
      "audience_network_positions",
    ])
      if (set.placements[key] !== undefined)
        targeting[key] = set.placements[key];
    expected.push({
      ordinal: ordinal++,
      kind: "ad_set",
      method: "POST",
      path: `${accountId}/adsets`,
      body: {
        name: set.name,
        optimization_goal: accountLimits.trafficOptimizationGoal ?? "",
        billing_event: accountLimits.trafficBillingEvent ?? "",
        targeting: { kind: "json", value: targeting },
        campaign_id: {
          kind: "reference",
          providerKey: `campaign:${campaign.id}`,
        },
        status: "PAUSED",
        ...((set.startsAt ?? campaign.startsAt)
          ? { start_time: set.startsAt ?? campaign.startsAt ?? "" }
          : {}),
        ...((set.endsAt ?? campaign.endsAt)
          ? { end_time: set.endsAt ?? campaign.endsAt ?? "" }
          : {}),
      },
      providerKey: adSetKey,
      localId: set.id,
      parentLocalId: campaign.id,
    });
    for (const ad of set.ads) {
      const imageKey = `image:${ad.id}`;
      if (ad.creativeAsset) {
        if (
          !ad.creativeReference ||
          !ad.creativeVersion ||
          !/^[a-f0-9]{64}$/i.test(ad.creativeAsset.checksumSha256) ||
          !Number.isSafeInteger(ad.creativeAsset.measuredBytes) ||
          ad.creativeAsset.measuredBytes <= 0
        )
          throw new Error(
            "Paused image upload must bind an approved immutable Creative asset manifest.",
          );
        expected.push({
          ordinal: ordinal++,
          kind: "image_upload",
          method: "POST",
          path: `${accountId}/adimages`,
          body: {
            workspaceId: campaign.workspaceId,
            assetId: ad.creativeReference,
            assetVersion: ad.creativeVersion,
            assetChecksum: ad.creativeAsset.checksumSha256,
            contentType: ad.creativeAsset.mimeType,
            byteSize: String(ad.creativeAsset.measuredBytes),
          },
          providerKey: imageKey,
          localId: ad.id,
        });
      }
      const creativeKey = `creative:${ad.id}`;
      expected.push({
        ordinal: ordinal++,
        kind: "ad_creative",
        method: "POST",
        path: `${accountId}/adcreatives`,
        body: {
          name: ad.name,
          object_story_spec: {
            kind: "json",
            value: {
              page_id: ad.pageId,
              link_data: {
                image_hash: ad.creativeAsset ? "" : ad.providerImageHash,
                message: ad.message,
                link: ad.destinationUrl,
              },
            },
            ...(ad.creativeAsset
              ? {
                  references: [
                    {
                      path: ["link_data", "image_hash"],
                      providerKey: imageKey,
                    },
                  ],
                }
              : {}),
          },
        },
        providerKey: creativeKey,
        localId: ad.id,
      });
      expected.push({
        ordinal: ordinal++,
        kind: "ad",
        method: "POST",
        path: `${accountId}/ads`,
        body: {
          name: ad.name,
          adset_id: { kind: "reference", providerKey: adSetKey },
          creative: {
            kind: "json",
            value: { creative_id: "" },
            references: [{ path: ["creative_id"], providerKey: creativeKey }],
          },
          status: "PAUSED",
        },
        providerKey: `ad:${ad.id}`,
        localId: ad.id,
        parentLocalId: set.id,
      });
    }
  }
  if (stableJson(ordered) !== stableJson(expected))
    throw new Error(
      "Paused plan effects do not exactly match the immutable campaign snapshot.",
    );
  return ordered;
}

export function validateActivationProviderPlan(
  inventory: { adSetIds: string[]; adIds: string[] },
  campaignId: string,
  steps: ProviderDispatchStep[],
): ProviderDispatchStep[] {
  const ordered = validatePreparedSteps(steps, "activate");
  const expectedSets = [...inventory.adSetIds].sort();
  const expectedAds = [...inventory.adIds].sort();
  const expected: ProviderDispatchStep[] = [];
  let ordinal = 0;
  for (const adId of expectedAds) {
    const parentLocalId = ordered.find(
      (step) => step.kind === "activate_ad" && step.localId === adId,
    )?.parentLocalId;
    if (!parentLocalId || !expectedSets.includes(parentLocalId))
      throw new Error("Activation ad does not belong to a reviewed ad set.");
    expected.push({
      ordinal: ordinal++,
      kind: "activate_ad",
      method: "POST",
      path: adId,
      body: { status: "ACTIVE" },
      providerKey: `activate:ad:${adId}`,
      localId: adId,
      parentLocalId,
    });
  }
  for (const adSetId of expectedSets)
    expected.push({
      ordinal: ordinal++,
      kind: "activate_ad_set",
      method: "POST",
      path: adSetId,
      body: { status: "ACTIVE" },
      providerKey: `activate:ad_set:${adSetId}`,
      localId: adSetId,
      parentLocalId: campaignId,
    });
  expected.push({
    ordinal,
    kind: "activate_campaign",
    method: "POST",
    path: campaignId,
    body: { status: "ACTIVE" },
    providerKey: `activate:campaign:${campaignId}`,
    localId: campaignId,
  });
  const actualAds = ordered
    .filter((step) => step.kind === "activate_ad")
    .map((step) => step.localId)
    .sort();
  if (
    stableJson(actualAds) !== stableJson(expectedAds) ||
    stableJson(ordered) !== stableJson(expected)
  )
    throw new Error(
      "Activation plan must contain status-only requests matching the exact reviewed hierarchy.",
    );
  return ordered;
}

/** Extract the provider campaign ID from immutable accepted-hierarchy evidence. */
export function remoteCampaignIdFromExpected(expected: unknown): string {
  if (!expected || typeof expected !== "object" || Array.isArray(expected))
    throw new Error(
      "Activation review is missing the accepted remote hierarchy.",
    );
  const campaignId = (expected as Record<string, unknown>).campaignId;
  if (typeof campaignId !== "string" || !/^[1-9][0-9]{0,63}$/.test(campaignId))
    throw new Error(
      "Activation review is missing a valid accepted remote campaign ID.",
    );
  return campaignId;
}
