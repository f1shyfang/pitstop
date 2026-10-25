import { describe, expect, it } from "vitest";
import {
  confirmOperation,
  createReviewState,
  snapshotHash,
  validatePreparedSteps,
} from "./operations";
import type { CampaignSnapshot } from "../domain/advertising";
import type { ProviderDispatchStep } from "../domain/provider";

const snapshot: CampaignSnapshot = {
  schemaVersion: 1,
  campaign: { id: "campaign", workspaceId: "workspace", accountId: "account", name: "C", objective: "OUTCOME_TRAFFIC", lifecycle: "draft", revision: 3, budgetMode: "daily", amountMinor: "1000", currency: "USD", startsAt: "2026-10-26T00:00:00.000Z", endsAt: "2026-10-27T00:00:00.000Z", timezone: "UTC" },
  account: { id: "account", provider: "meta", externalAccountId: "act_1", name: "Account", currency: "USD", timezone: "UTC", revision: 2 },
  adSets: [{ id: "set", name: "Set", targeting: {}, placements: {}, startsAt: null, endsAt: null, ads: [{ id: "ad", name: "Ad", creativeReference: null, creativeVersion: null, providerImageHash: "hash", pageId: "page", message: "hello", destinationUrl: "https://example.com" }] }],
};
const step = (ordinal: number, kind: ProviderDispatchStep["kind"], providerKey: string): ProviderDispatchStep => ({
  ordinal, kind, method: "POST", path: "/test", body: {}, providerKey, localId: providerKey,
});

describe("advertising operation snapshots", () => {
  it("canonicalizes hierarchy order and binds short-lived review to actor/workspace", () => {
    const review = createReviewState({ id: "review", workspaceId: "workspace", actorId: "actor", snapshot, dependencyVersions: {}, connectionRevision: 4, now: new Date("2026-10-25T00:00:00Z") });
    expect(review.expiresAt).toBe("2026-10-25T00:10:00.000Z");
    expect(review.snapshotHash).toBe(snapshotHash(review.snapshot));
    expect(() => confirmOperation({ review, workspaceId: "other", actorId: "actor", requestKey: "1234567890123456", snapshotHash: review.snapshotHash, now: new Date("2026-10-25T00:01:00Z"), operationId: "op" })).toThrow(/actor and workspace/);
    expect(() => confirmOperation({ review, workspaceId: "workspace", actorId: "actor", requestKey: "short", snapshotHash: review.snapshotHash, now: new Date("2026-10-25T00:01:00Z"), operationId: "op" })).toThrow(/request key/);
    expect(() => confirmOperation({ review, workspaceId: "workspace", actorId: "actor", requestKey: "1234567890123456", snapshotHash: review.snapshotHash, now: new Date("2026-10-25T00:10:00Z"), operationId: "op" })).toThrow(/expired/);
  });

  it("rejects activation steps mixed with create-paused writes and requires campaign-last activation", () => {
    expect(() => validatePreparedSteps([step(0, "campaign", "c"), step(1, "activate_campaign", "ca")])).toThrow(/cannot contain activation/);
    expect(() => validatePreparedSteps([step(0, "activate_campaign", "ca")], "activate")).toThrow(/requires every ad/);
    expect(validatePreparedSteps([step(0, "activate_ad", "a"), step(1, "activate_ad_set", "s"), step(2, "activate_campaign", "c")], "activate")).toHaveLength(3);
    expect(() => validatePreparedSteps([step(0, "activate_ad_set", "s"), step(1, "activate_ad", "a"), step(2, "activate_campaign", "c")], "activate")).toThrow(/order ads/);
  });
});
