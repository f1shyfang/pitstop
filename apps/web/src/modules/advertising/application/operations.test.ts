import { describe, expect, it } from "vitest";
import {
  confirmOperation,
  createReviewState,
  reviewSnapshotHash,
  validatePausedProviderPlan,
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
    expect(review.snapshotHash).toBe(reviewSnapshotHash(review));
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

  it("binds every paused request effect to the reviewed snapshot and rejects active or substituted payloads", () => {
    const plan: ProviderDispatchStep[] = [
      { ordinal: 0, kind: "campaign", method: "POST", path: "act_1/campaigns", body: { name: "C", objective: "OUTCOME_TRAFFIC", special_ad_categories: "[]", status: "PAUSED", buying_type: "AUCTION", daily_budget: "1000" }, providerKey: "campaign:campaign", localId: "campaign" },
      { ordinal: 1, kind: "ad_set", method: "POST", path: "act_1/adsets", body: { name: "Set", optimization_goal: "", billing_event: "", targeting: { kind: "json", value: {} }, campaign_id: { kind: "reference", providerKey: "campaign:campaign" }, status: "PAUSED", start_time: "2026-10-26T00:00:00.000Z", end_time: "2026-10-27T00:00:00.000Z" }, providerKey: "ad_set:set", localId: "set", parentLocalId: "campaign" },
      { ordinal: 2, kind: "ad_creative", method: "POST", path: "act_1/adcreatives", body: { name: "Ad", object_story_spec: { kind: "json", value: { page_id: "page", link_data: { image_hash: "hash", message: "hello", link: "https://example.com" } } } }, providerKey: "creative:ad", localId: "ad" },
      { ordinal: 3, kind: "ad", method: "POST", path: "act_1/ads", body: { name: "Ad", adset_id: { kind: "reference", providerKey: "ad_set:set" }, creative: { kind: "json", value: { creative_id: "" }, references: [{ path: ["creative_id"], providerKey: "creative:ad" }] }, status: "PAUSED" }, providerKey: "ad:ad", localId: "ad", parentLocalId: "set" },
    ];
    expect(validatePausedProviderPlan(snapshot, plan)).toEqual(plan);
    expect(() => validatePausedProviderPlan(snapshot, [{ ...plan[0]!, body: { ...plan[0]!.body, status: "ACTIVE" } }, ...plan.slice(1)])).toThrow(/exactly match/);
    expect(() => validatePausedProviderPlan(snapshot, [{ ...plan[0]!, body: { ...plan[0]!.body, daily_budget: "999999" } }, ...plan.slice(1)])).toThrow(/exactly match/);
  });
});
