import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type RemoteAdvertisingStopReviewBinding,
  remoteAdvertisingPauseConfirmationSchema,
  remoteAdvertisingPauseReviewSchema,
  remoteAdvertisingStopRequestHash,
  remoteAdvertisingStopReviewHash,
} from "./remote-stopping";

const binding: RemoteAdvertisingStopReviewBinding = {
  protocol: "advertising-remote-pause-v1",
  workspaceId: randomUUID(),
  actorId: randomUUID(),
  campaignId: randomUUID(),
  campaignRevision: 3,
  intentGeneration: 2,
  connectionId: randomUUID(),
  connectionRevision: 4,
  accountId: randomUUID(),
  accountRevision: 5,
  provider: "meta",
  remoteAccountId: "act_1001",
  remoteCampaignId: "1002",
  targetStatus: "PAUSED",
  configuredStatus: "ACTIVE",
  dispatchSnapshotHash: "a".repeat(64),
  originalsQuiescentAtReview: false,
  readBoundaryAt: "2026-11-15T12:00:00.000Z",
  observedAt: "2026-11-15T12:00:00.000Z",
  expiresAt: "2026-11-15T12:10:00.000Z",
};

describe("explicit remote-pause command boundary", () => {
  it("requires explicit remote consent and rejects caller target/authority fields", () => {
    const command = {
      reviewId: randomUUID(),
      reviewHash: "a".repeat(64),
      requestKey: randomUUID(),
      confirmRemotePause: true,
    };
    expect(
      remoteAdvertisingPauseConfirmationSchema.safeParse(command).success,
    ).toBe(true);
    for (const consent of [false, undefined, "true", 1]) {
      expect(
        remoteAdvertisingPauseConfirmationSchema.safeParse({
          ...command,
          confirmRemotePause: consent,
        }).success,
      ).toBe(false);
    }
    for (const extra of [
      { remoteCampaignId: "foreign" },
      { actorId: randomUUID() },
      { originalDispatchesQuiescent: true },
      { targetStatus: "ACTIVE" },
    ]) {
      expect(
        remoteAdvertisingPauseConfirmationSchema.safeParse({
          ...command,
          ...extra,
        }).success,
      ).toBe(false);
    }
    expect(
      remoteAdvertisingPauseReviewSchema.safeParse({
        expectedRevision: 1,
        expectedIntentGeneration: 1,
        targetStatus: "PAUSED",
      }).success,
    ).toBe(false);
  });
  it("binds review identity to tenant, owner, generation, exact remote target and connection versions", () => {
    const original = remoteAdvertisingStopReviewHash(binding);
    for (const field of [
      "workspaceId",
      "actorId",
      "campaignId",
      "connectionId",
      "accountId",
      "remoteAccountId",
      "remoteCampaignId",
      "observedAt",
      "expiresAt",
    ] as const) {
      expect(
        remoteAdvertisingStopReviewHash({
          ...binding,
          [field]: `${binding[field]}-changed`,
        }),
      ).not.toBe(original);
    }
    for (const field of [
      "campaignRevision",
      "intentGeneration",
      "connectionRevision",
      "accountRevision",
    ] as const) {
      expect(
        remoteAdvertisingStopReviewHash({
          ...binding,
          [field]: binding[field] + 1,
        }),
      ).not.toBe(original);
    }
    expect(remoteAdvertisingStopReviewHash({ ...binding })).toBe(original);
  });
  it("cannot substitute another review, actor or campaign while retaining a command key", () => {
    const command = {
      workspaceId: binding.workspaceId,
      actorId: binding.actorId,
      campaignId: binding.campaignId,
      reviewId: randomUUID(),
      reviewHash: remoteAdvertisingStopReviewHash(binding),
      confirmRemotePause: true as const,
    };
    const original = remoteAdvertisingStopRequestHash(command);
    for (const field of [
      "workspaceId",
      "actorId",
      "campaignId",
      "reviewId",
      "reviewHash",
    ] as const) {
      expect(
        remoteAdvertisingStopRequestHash({
          ...command,
          [field]: `${command[field]}-changed`,
        }),
      ).not.toBe(original);
    }
  });
});
