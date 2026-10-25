import { createHash } from "node:crypto";
import type { CampaignDraft } from "../domain/advertising";
import {
  AdvertisingDependencyUnavailableError,
  AdvertisingValidationError,
} from "../domain/advertising";
import type {
  ExpectedRemoteHierarchy,
  RemoteHierarchyInspection,
} from "../domain/provider";

export type ActivationEligibility = {
  campaign: CampaignDraft;
  workspaceId: string;
  actorId: string;
  creationOperationId: string | null;
  creationOperationState: "accepted" | "pending" | "unknown" | "rejected";
  activationState:
    | "not_requested"
    | "submitting"
    | "reconciliation_required"
    | "accepted"
    | "failed_no_effect";
  accountRevision: number;
  connectionRevision: number;
  connectionReady: boolean;
  dependenciesReady: boolean;
  dependencyVersions: Record<string, string>;
  now: Date;
};

export type ActivationReview = {
  id: string;
  workspaceId: string;
  campaignId: string;
  actorId: string;
  campaignRevision: number;
  creationOperationId: string;
  accountRevision: number;
  connectionRevision: number;
  snapshotHash: string;
  fingerprint: string;
  providerObservedAt: string;
  inventory: { adSetIds: string[]; adIds: string[] };
  expected: ExpectedRemoteHierarchy;
  createdAt: string;
  expiresAt: string;
};

export type ActivationReviewInput = {
  eligibility: ActivationEligibility;
  expected: ExpectedRemoteHierarchy;
  inspection: RemoteHierarchyInspection;
  reviewId: string;
};

export type ActivationOperation = {
  kind: "activate";
  id: string;
  workspaceId: string;
  campaignId: string;
  actorId: string;
  creationOperationId: string;
  reviewId: string;
  requestKey: string;
  requestHash: string;
  snapshotHash: string;
  fingerprint: string;
  inventory: ActivationReview["inventory"];
  expected: ExpectedRemoteHierarchy;
  state: "queued";
  createdAt: string;
};

export function createActivationReview(
  input: ActivationReviewInput,
): ActivationReview {
  const { eligibility, expected, inspection } = input;
  assertActivationEligibility(eligibility, expected, inspection);
  const now = eligibility.now;
  const payload = {
    version: 1,
    kind: "activate" as const,
    workspaceId: eligibility.workspaceId,
    actorId: eligibility.actorId,
    campaignId: eligibility.campaign.id,
    campaignRevision: eligibility.campaign.revision,
    creationOperationId: eligibility.creationOperationId,
    accountRevision: eligibility.accountRevision,
    connectionRevision: eligibility.connectionRevision,
    providerFingerprint: inspection.fingerprint,
    providerObservedAt: inspection.observedAt,
    inventory: inspection.membership,
    expected,
    budget: {
      mode: eligibility.campaign.budgetMode,
      amountMinor: eligibility.campaign.amountMinor,
      currency: eligibility.campaign.currency,
      startsAt: eligibility.campaign.startsAt,
      endsAt: eligibility.campaign.endsAt,
      timezone: eligibility.campaign.timezone,
    },
  };
  const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);
  return {
    id: input.reviewId,
    workspaceId: eligibility.workspaceId,
    campaignId: eligibility.campaign.id,
    actorId: eligibility.actorId,
    campaignRevision: eligibility.campaign.revision,
    creationOperationId: eligibility.creationOperationId as string,
    accountRevision: eligibility.accountRevision,
    connectionRevision: eligibility.connectionRevision,
    snapshotHash: sha256(stableJson(payload)),
    fingerprint: inspection.fingerprint as string,
    providerObservedAt: inspection.observedAt,
    inventory: inspection.membership as ActivationReview["inventory"],
    expected,
    createdAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}

export function confirmActivation(input: {
  review: ActivationReview;
  eligibility: ActivationEligibility;
  freshInspection: RemoteHierarchyInspection;
  expected: ExpectedRemoteHierarchy;
  requestKey: string;
  operationId: string;
}): ActivationOperation {
  const { review, eligibility, freshInspection, expected } = input;
  assertActivationEligibility(eligibility, expected, freshInspection);
  if (
    review.actorId !== eligibility.actorId ||
    review.workspaceId !== eligibility.workspaceId ||
    review.campaignId !== eligibility.campaign.id
  )
    throw conflict(
      "review_binding_mismatch",
      "Activation review does not belong to the current actor and campaign.",
    );
  if (review.creationOperationId !== eligibility.creationOperationId)
    throw conflict(
      "creation_operation_changed",
      "The paused creation operation changed after review.",
    );
  if (
    review.campaignRevision !== eligibility.campaign.revision ||
    review.accountRevision !== eligibility.accountRevision ||
    review.connectionRevision !== eligibility.connectionRevision
  )
    throw conflict(
      "stale_review",
      "Campaign or account changed after activation review.",
    );
  if (Date.parse(review.expiresAt) <= eligibility.now.getTime())
    throw conflict(
      "review_expired",
      "Activation review expired; review the campaign again.",
    );
  if (
    review.fingerprint !== freshInspection.fingerprint ||
    !sameInventory(review.inventory, freshInspection.membership)
  )
    throw conflict(
      "provider_hierarchy_changed",
      "The provider hierarchy changed after activation review.",
    );
  if (stableJson(review.expected) !== stableJson(expected))
    throw conflict(
      "review_snapshot_invalid",
      "Activation hierarchy bindings changed after review.",
    );
  if (
    review.snapshotHash !==
    createActivationReview({
      eligibility,
      expected: review.expected,
      inspection: {
        complete: true,
        observedAt: review.providerObservedAt,
        fingerprint: review.fingerprint,
        campaignStatus: "PAUSED",
        blockers: [],
        membership: review.inventory,
      },
      reviewId: review.id,
    }).snapshotHash
  )
    throw conflict(
      "review_snapshot_invalid",
      "Activation review snapshot is invalid.",
    );
  if (!/^[\x21-\x7e]{16,128}$/.test(input.requestKey))
    throw new AdvertisingValidationError([
      {
        path: "requestKey",
        code: "invalid_request_key",
        message:
          "Use a stable request key from 16 to 128 printable characters.",
      },
    ]);
  const requestHash = sha256(
    stableJson({
      kind: "activate",
      reviewId: review.id,
      snapshotHash: review.snapshotHash,
    }),
  );
  return {
    kind: "activate",
    id: input.operationId,
    workspaceId: review.workspaceId,
    campaignId: review.campaignId,
    actorId: review.actorId,
    creationOperationId: review.creationOperationId,
    reviewId: review.id,
    requestKey: input.requestKey,
    requestHash,
    snapshotHash: review.snapshotHash,
    fingerprint: review.fingerprint,
    inventory: review.inventory,
    expected: review.expected,
    state: "queued",
    createdAt: eligibility.now.toISOString(),
  };
}

export function assertActivationEligibility(
  input: ActivationEligibility,
  expected: ExpectedRemoteHierarchy,
  inspection: RemoteHierarchyInspection,
): void {
  if (
    input.creationOperationState !== "accepted" ||
    !input.creationOperationId ||
    input.campaign.lifecycle !== "accepted"
  )
    throw conflict(
      "paused_creation_required",
      "Only a provider-accepted paused campaign can be activated.",
    );
  if (
    input.activationState === "submitting" ||
    input.activationState === "reconciliation_required"
  )
    throw conflict(
      "activation_unresolved",
      "An activation operation is already unresolved.",
    );
  if (input.activationState === "accepted")
    throw conflict(
      "already_activated",
      "This campaign already has an accepted activation operation.",
    );
  if (!input.connectionReady)
    throw new AdvertisingDependencyUnavailableError("Meta account connection");
  if (!input.dependenciesReady)
    throw new AdvertisingDependencyUnavailableError(
      "Planning, Creative or Billing launch policy",
    );
  if (
    input.campaign.accountId === null ||
    input.campaign.accountId !== expected.accountLocalId
  )
    throw conflict(
      "account_mismatch",
      "The campaign account does not match the verified provider hierarchy.",
    );
  if (
    !input.campaign.startsAt ||
    !input.campaign.endsAt ||
    !input.campaign.timezone
  )
    throw conflict(
      "schedule_required",
      "A complete campaign schedule is required before activation.",
    );
  const start = Date.parse(input.campaign.startsAt);
  const end = Date.parse(input.campaign.endsAt);
  if (
    !hasExplicitOffset(input.campaign.startsAt) ||
    !hasExplicitOffset(input.campaign.endsAt) ||
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start <= input.now.getTime() ||
    end <= start
  )
    throw conflict(
      "schedule_expired",
      "The reviewed campaign schedule is no longer valid. Review a future schedule before activation.",
    );
  if (
    expected.amountMinor !== input.campaign.amountMinor ||
    expected.budgetMode !== input.campaign.budgetMode ||
    expected.currency !== input.campaign.currency
  )
    throw conflict(
      "budget_snapshot_mismatch",
      "Campaign budget no longer matches the provider-accepted paused campaign.",
    );
  if (
    expected.campaignObjective !== input.campaign.objective ||
    expected.timezone !== input.campaign.timezone ||
    !input.campaign.startsAt ||
    !input.campaign.endsAt ||
    Date.parse(expected.startsAt) !== Date.parse(input.campaign.startsAt) ||
    Date.parse(expected.endsAt) !== Date.parse(input.campaign.endsAt)
  )
    throw conflict(
      "schedule_snapshot_mismatch",
      "Campaign objective and effective schedule must match the provider-accepted creation snapshot.",
    );
  if (
    stableJson(expected.dependencyVersions) !==
    stableJson(input.dependencyVersions)
  )
    throw conflict(
      "dependency_version_mismatch",
      "Creative or policy dependency versions changed after the paused campaign was accepted.",
    );
  if (
    !inspection.complete ||
    inspection.blockers.length ||
    !inspection.fingerprint ||
    !inspection.membership
  )
    throw conflict(
      "provider_verification_incomplete",
      inspection.blockers[0]?.message ??
        "The provider hierarchy could not be fully verified.",
    );
  if (inspection.campaignStatus !== "PAUSED")
    throw conflict(
      "campaign_not_paused",
      "The provider campaign must still be paused before activation.",
    );
  if (!sameInventory(inspection.membership, expectedInventory(expected)))
    throw conflict(
      "hierarchy_drift",
      "Provider child membership differs from the reviewed local campaign.",
    );
}

function expectedInventory(
  expected: ExpectedRemoteHierarchy,
): ActivationReview["inventory"] {
  return {
    adSetIds: expected.adSets.map((set) => set.id).sort(),
    adIds: expected.adSets.flatMap((set) => set.ads.map((ad) => ad.id)).sort(),
  };
}
function sameInventory(
  left: ActivationReview["inventory"],
  right: ActivationReview["inventory"] | null,
): boolean {
  return Boolean(
    right &&
      sameIds(left.adSetIds, right.adSetIds) &&
      sameIds(left.adIds, right.adIds),
  );
}
function sameIds(left: string[], right: string[]): boolean {
  const a = [...left].sort();
  const b = [...right].sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
function hasExplicitOffset(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
    value,
  );
}
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableJson).join(",") + "]";
  if (value && typeof value === "object") {
    const object = value as Record<string, unknown>;
    return (
      "{" +
      Object.keys(object)
        .sort()
        .map((key) => JSON.stringify(key) + ":" + stableJson(object[key]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}
function conflict(code: string, message: string): AdvertisingValidationError {
  return new AdvertisingValidationError([
    { path: "activation", code, message },
  ]);
}
