import { createHash } from "node:crypto";
import { z } from "zod";

const revision = z.number().int().min(1).max(9_000_000_000_000_000);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const requestKey = z.string().regex(/^[!-~]{16,128}$/u);

/** Remote authority is a separate, explicit command from local cancellation. */
export const remoteAdvertisingPauseReviewSchema = z.strictObject({
  expectedRevision: revision,
  expectedIntentGeneration: revision,
});
export const remoteAdvertisingPauseConfirmationSchema = z.strictObject({
  reviewId: z.uuid(),
  reviewHash: digest,
  requestKey,
  confirmRemotePause: z.literal(true),
});
export const remoteAdvertisingStopReconciliationSchema = z.strictObject({
  stopId: z.uuid(),
});

export type RemoteAdvertisingStopReviewBinding = Readonly<{
  protocol: "advertising-remote-pause-v1";
  workspaceId: string;
  actorId: string;
  campaignId: string;
  campaignRevision: number;
  intentGeneration: number;
  connectionId: string;
  connectionRevision: number;
  accountId: string;
  accountRevision: number;
  provider: "meta";
  remoteAccountId: string;
  remoteCampaignId: string;
  targetStatus: "PAUSED";
  configuredStatus: "PAUSED" | "ACTIVE";
  dispatchSnapshotHash: string;
  originalsQuiescentAtReview: boolean;
  readBoundaryAt: string;
  observedAt: string;
  expiresAt: string;
}>;

/** The server constructs this closed binding from actual tenant/producer facts.
 * Browser input never supplies account, provider, target or observation fields. */
export function remoteAdvertisingStopReviewHash(
  binding: RemoteAdvertisingStopReviewBinding,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        protocol: binding.protocol,
        workspaceId: binding.workspaceId,
        actorId: binding.actorId,
        campaignId: binding.campaignId,
        campaignRevision: binding.campaignRevision,
        intentGeneration: binding.intentGeneration,
        connectionId: binding.connectionId,
        connectionRevision: binding.connectionRevision,
        accountId: binding.accountId,
        accountRevision: binding.accountRevision,
        provider: binding.provider,
        remoteAccountId: binding.remoteAccountId,
        remoteCampaignId: binding.remoteCampaignId,
        targetStatus: binding.targetStatus,
        configuredStatus: binding.configuredStatus,
        dispatchSnapshotHash: binding.dispatchSnapshotHash,
        originalsQuiescentAtReview: binding.originalsQuiescentAtReview,
        readBoundaryAt: binding.readBoundaryAt,
        observedAt: binding.observedAt,
        expiresAt: binding.expiresAt,
      }),
    )
    .digest("hex");
}

export function remoteAdvertisingStopRequestHash(input: {
  workspaceId: string;
  actorId: string;
  campaignId: string;
  reviewId: string;
  reviewHash: string;
  confirmRemotePause: true;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        protocol: "advertising-remote-pause-confirmation-v1",
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        campaignId: input.campaignId,
        reviewId: input.reviewId,
        reviewHash: input.reviewHash,
        confirmRemotePause: input.confirmRemotePause,
      }),
    )
    .digest("hex");
}

/** An aborted/expired/unknown transport has no terminal no-effects authority. */
export type OriginalAdvertisingTransportOutcome =
  | "confirmed_response"
  | "definitive_no_effect"
  | "unknown";

export type RemoteAdvertisingStopState =
  | "requested"
  | "reserved"
  | "reconciling"
  | "configured_paused_observed"
  | "manual_resolution_required"
  | "superseded";

/** This public view separates an observed configured status from delivery/spend.
 * Construct it only from the repository's verified original receipt set and a
 * subsequent exact-account/campaign readback; client booleans are not evidence. */
export type RemoteAdvertisingStopView = Readonly<{
  id: string;
  campaignId: string;
  intentGeneration: number;
  state: RemoteAdvertisingStopState;
  remoteCampaignId: string;
  configuredStatus: "PAUSED" | "ACTIVE" | null;
  configuredStatusObservedAt: string | null;
  originalDispatchesQuiescent: boolean;
  remotePauseConfirmed: boolean;
  deliveryOrSpendStopped: false;
  manualResolutionRequired: boolean;
  lastCheckedAt: string | null;
}>;
