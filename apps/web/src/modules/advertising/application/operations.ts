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

export function canonicalSnapshot(snapshot: CampaignSnapshot): CampaignSnapshot {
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

export function snapshotHash(snapshot: CampaignSnapshot | Record<string, unknown>): string {
  return sha256(stableJson(snapshot));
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
    snapshotHash: snapshotHash(snapshot),
    dependencyVersions: input.dependencyVersions,
    accountRevision: snapshot.account.revision,
    connectionRevision: input.connectionRevision,
    createdAt: input.now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}

export function confirmOperation(input: ConfirmOperationInput): ConfirmOperation {
  const { review } = input;
  if (review.workspaceId !== input.workspaceId || review.actorId !== input.actorId)
    throw new Error("Review is not bound to this actor and workspace.");
  if (review.snapshotHash !== input.snapshotHash || snapshotHash(review.snapshot) !== review.snapshotHash)
    throw new Error("Review snapshot hash is invalid or stale.");
  if (Date.parse(review.expiresAt) <= input.now.getTime())
    throw new Error("Review expired; review the campaign again.");
  if (review.kind === "activate" && (!review.creationOperationId || !review.providerInventory || !review.providerFingerprint || !review.providerObservedAt))
    throw new Error("Activation review lacks its accepted paused hierarchy evidence.");
  if (!/^[\x21-\x7e]{16,128}$/.test(input.requestKey))
    throw new Error("Use a stable request key from 16 to 128 printable characters.");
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
  return sha256(stableJson({
    kind: review.kind,
    reviewId: review.id,
    snapshotHash: review.snapshotHash,
    creationOperationId: review.creationOperationId ?? null,
    providerFingerprint: review.providerFingerprint ?? null,
    providerInventory: review.providerInventory ?? null,
  }));
}

export function validatePreparedSteps(steps: ProviderDispatchStep[], kind: OperationKind = "create_paused"): ProviderDispatchStep[] {
  if (steps.length < 1 || steps.length > 1_000)
    throw new Error("Provider returned an unsupported operation step count.");
  const ordered = [...steps].sort((a, b) => a.ordinal - b.ordinal);
  const keys = new Set<string>();
  for (let index = 0; index < ordered.length; index += 1) {
    const step = ordered[index];
    if (step.ordinal !== index) throw new Error("Provider step order must be contiguous from zero.");
    if (!step.providerKey || keys.has(step.providerKey)) throw new Error("Provider step keys must be unique.");
    if (kind === "create_paused" && step.kind.startsWith("activate_")) throw new Error("Paused creation cannot contain activation steps.");
    if (kind === "activate" && !step.kind.startsWith("activate_")) throw new Error("Activation can contain only status activation steps.");
    keys.add(step.providerKey);
  }
  if (kind === "activate") {
    const last = ordered.at(-1);
    if (last?.kind !== "activate_campaign") throw new Error("Campaign activation must be the final provider step.");
    if (!ordered.some((step) => step.kind === "activate_ad") || !ordered.some((step) => step.kind === "activate_ad_set"))
      throw new Error("Activation requires every ad and ad set before the campaign step.");
    let phase = 0;
    let campaignCount = 0;
    let previousAd = "";
    let previousAdSet = "";
    for (const step of ordered) {
      const next = step.kind === "activate_ad" ? 1 : step.kind === "activate_ad_set" ? 2 : step.kind === "activate_campaign" ? 3 : 0;
      if (next < phase || next === 0) throw new Error("Activation steps must order ads, ad sets, then campaign.");
      if (step.kind === "activate_ad") {
        if (previousAd && step.localId.localeCompare(previousAd) <= 0) throw new Error("Activation ads must be sorted by local remote-object binding.");
        previousAd = step.localId;
      }
      if (step.kind === "activate_ad_set") {
        if (previousAdSet && step.localId.localeCompare(previousAdSet) <= 0) throw new Error("Activation ad sets must be sorted by local remote-object binding.");
        previousAdSet = step.localId;
      }
      if (step.kind === "activate_campaign") campaignCount += 1;
      phase = next;
    }
    if (campaignCount !== 1) throw new Error("Activation requires one final campaign step.");
  }
  return ordered;
}
