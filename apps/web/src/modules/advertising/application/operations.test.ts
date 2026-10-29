import { describe, expect, it } from "vitest";
import type { CampaignSnapshot } from "../domain/advertising";
import type { ProviderDispatchStep } from "../domain/provider";
import { createMetaProvider } from "../infrastructure/meta-provider";
import {
  confirmOperation,
  createReviewState,
  remoteCampaignIdFromExpected,
  reviewSnapshotHash,
  snapshotHash,
  validateActivationProviderPlan,
  validatePausedProviderPlan,
  validatePreparedSteps,
} from "./operations";

const snapshot: CampaignSnapshot = {
  schemaVersion: 1,
  campaign: {
    id: "campaign",
    workspaceId: "workspace",
    accountId: "account",
    name: "C",
    objective: "OUTCOME_TRAFFIC",
    lifecycle: "draft",
    revision: 3,
    budgetMode: "daily",
    amountMinor: "1000",
    currency: "USD",
    startsAt: "2026-10-26T00:00:00.000Z",
    endsAt: "2026-10-27T00:00:00.000Z",
    timezone: "UTC",
  },
  account: {
    id: "account",
    provider: "meta",
    externalAccountId: "act_1",
    name: "Account",
    currency: "USD",
    timezone: "UTC",
    revision: 2,
    trafficOptimizationGoal: "LINK_CLICKS",
    trafficBillingEvent: "IMPRESSIONS",
  },
  adSets: [
    {
      id: "set",
      name: "Set",
      targeting: { geo_locations: { countries: ["US"] } },
      placements: { publisher_platforms: ["facebook"] },
      startsAt: null,
      endsAt: null,
      ads: [
        {
          id: "ad",
          name: "Ad",
          creativeReference: null,
          creativeVersion: null,
          providerImageHash: "hash",
          pageId: "page",
          message: "hello",
          destinationUrl: "https://example.com",
        },
      ],
    },
  ],
};
const step = (
  ordinal: number,
  kind: ProviderDispatchStep["kind"],
  providerKey: string,
): ProviderDispatchStep => ({
  ordinal,
  kind,
  method: "POST",
  path: "/test",
  body: {},
  providerKey,
  localId: providerKey,
});

describe("advertising operation snapshots", () => {
  it("canonicalizes hierarchy order and binds short-lived review to actor/workspace", () => {
    const review = createReviewState({
      id: "review",
      workspaceId: "workspace",
      actorId: "actor",
      snapshot,
      dependencyVersions: {},
      connectionRevision: 4,
      now: new Date("2026-10-25T00:00:00Z"),
    });
    expect(review.expiresAt).toBe("2026-10-25T00:10:00.000Z");
    expect(review.snapshotHash).toBe(reviewSnapshotHash(review));
    expect(() =>
      confirmOperation({
        review,
        workspaceId: "other",
        actorId: "actor",
        requestKey: "1234567890123456",
        snapshotHash: review.snapshotHash,
        now: new Date("2026-10-25T00:01:00Z"),
        operationId: "op",
      }),
    ).toThrow(/actor and workspace/);
    expect(() =>
      confirmOperation({
        review,
        workspaceId: "workspace",
        actorId: "actor",
        requestKey: "short",
        snapshotHash: review.snapshotHash,
        now: new Date("2026-10-25T00:01:00Z"),
        operationId: "op",
      }),
    ).toThrow(/request key/);
    expect(() =>
      confirmOperation({
        review,
        workspaceId: "workspace",
        actorId: "actor",
        requestKey: "1234567890123456",
        snapshotHash: review.snapshotHash,
        now: new Date("2026-10-25T00:10:00Z"),
        operationId: "op",
      }),
    ).toThrow(/expired/);
  });

  it("rejects activation steps mixed with create-paused writes and requires campaign-last activation", () => {
    expect(() =>
      validatePreparedSteps([
        step(0, "campaign", "c"),
        step(1, "activate_campaign", "ca"),
      ]),
    ).toThrow(/cannot contain activation/);
    expect(() =>
      validatePreparedSteps([step(0, "activate_campaign", "ca")], "activate"),
    ).toThrow(/requires every ad/);
    expect(
      validatePreparedSteps(
        [
          step(0, "activate_ad", "a"),
          step(1, "activate_ad_set", "s"),
          step(2, "activate_campaign", "c"),
        ],
        "activate",
      ),
    ).toHaveLength(3);
    expect(() =>
      validatePreparedSteps(
        [
          step(0, "activate_ad_set", "s"),
          step(1, "activate_ad", "a"),
          step(2, "activate_campaign", "c"),
        ],
        "activate",
      ),
    ).toThrow(/order ads/);
  });

  it("permits the full 1,601-step Meta image hierarchy bound and rejects larger plans", () => {
    const maximum = Array.from({ length: 1_601 }, (_, ordinal) =>
      step(ordinal, "campaign", `campaign:${ordinal}`),
    );
    expect(validatePreparedSteps(maximum)).toHaveLength(1_601);
    expect(() =>
      validatePreparedSteps([
        ...maximum,
        step(1_601, "campaign", "campaign:overflow"),
      ]),
    ).toThrow(/step count/);
  });

  it("binds every paused request effect to the reviewed snapshot and rejects active or substituted payloads", () => {
    const plan: ProviderDispatchStep[] = [
      {
        ordinal: 0,
        kind: "campaign",
        method: "POST",
        path: "act_1/campaigns",
        body: {
          name: "C",
          objective: "OUTCOME_TRAFFIC",
          special_ad_categories: "[]",
          status: "PAUSED",
          buying_type: "AUCTION",
          daily_budget: "1000",
        },
        providerKey: "campaign:campaign",
        localId: "campaign",
      },
      {
        ordinal: 1,
        kind: "ad_set",
        method: "POST",
        path: "act_1/adsets",
        body: {
          name: "Set",
          optimization_goal: "LINK_CLICKS",
          billing_event: "IMPRESSIONS",
          targeting: {
            kind: "json",
            value: {
              geo_locations: { countries: ["US"] },
              publisher_platforms: ["facebook"],
            },
          },
          campaign_id: { kind: "reference", providerKey: "campaign:campaign" },
          status: "PAUSED",
          start_time: "2026-10-26T00:00:00.000Z",
          end_time: "2026-10-27T00:00:00.000Z",
        },
        providerKey: "ad_set:set",
        localId: "set",
        parentLocalId: "campaign",
      },
      {
        ordinal: 2,
        kind: "ad_creative",
        method: "POST",
        path: "act_1/adcreatives",
        body: {
          name: "Ad",
          object_story_spec: {
            kind: "json",
            value: {
              page_id: "page",
              link_data: {
                image_hash: "hash",
                message: "hello",
                link: "https://example.com",
              },
            },
          },
        },
        providerKey: "creative:ad",
        localId: "ad",
      },
      {
        ordinal: 3,
        kind: "ad",
        method: "POST",
        path: "act_1/ads",
        body: {
          name: "Ad",
          adset_id: { kind: "reference", providerKey: "ad_set:set" },
          creative: {
            kind: "json",
            value: { creative_id: "" },
            references: [{ path: ["creative_id"], providerKey: "creative:ad" }],
          },
          status: "PAUSED",
        },
        providerKey: "ad:ad",
        localId: "ad",
        parentLocalId: "set",
      },
    ];
    expect(validatePausedProviderPlan(snapshot, plan)).toEqual(plan);
    expect(() =>
      validatePausedProviderPlan(snapshot, [
        { ...plan[0]!, body: { ...plan[0]!.body, status: "ACTIVE" } },
        ...plan.slice(1),
      ]),
    ).toThrow(/exactly match/);
    expect(() =>
      validatePausedProviderPlan(snapshot, [
        { ...plan[0]!, body: { ...plan[0]!.body, daily_budget: "999999" } },
        ...plan.slice(1),
      ]),
    ).toThrow(/exactly match/);
  });

  it("accepts the exact Meta image upload plan bound to the reviewed Creative manifest", () => {
    const withAsset: CampaignSnapshot = {
      ...snapshot,
      adSets: snapshot.adSets.map((set) => ({
        ...set,
        ads: set.ads.map((ad) => ({
          ...ad,
          creativeReference: "00000000-0000-4000-8000-000000000006",
          creativeVersion: "immutable-v7",
          providerImageHash: null,
          creativeAsset: {
            checksumSha256: "a".repeat(64),
            mimeType: "image/png",
            measuredBytes: 4096,
            width: 640,
            height: 480,
          },
        })),
      })),
    };
    const provider = createMetaProvider({
      appId: "app-id",
      appSecret: "app-secret",
    });
    const metaPlan = provider.buildPausedSteps(withAsset);
    expect(metaPlan.map((item) => item.kind)).toEqual([
      "campaign",
      "ad_set",
      "image_upload",
      "ad_creative",
      "ad",
    ]);
    expect(validatePausedProviderPlan(withAsset, metaPlan)).toEqual(metaPlan);
    expect(() =>
      validatePausedProviderPlan(
        withAsset,
        metaPlan.map((item) =>
          item.kind === "image_upload"
            ? { ...item, body: { ...item.body, assetChecksum: "f".repeat(64) } }
            : item,
        ),
      ),
    ).toThrow(/exactly match/);
    expect(() => validatePausedProviderPlan(snapshot, metaPlan)).toThrow(
      /exactly match/,
    );
  });

  it("binds activation requests to the accepted remote campaign ID", () => {
    const inventory = { adSetIds: ["200002"], adIds: ["300003"] };
    const steps: ProviderDispatchStep[] = [
      {
        ordinal: 0,
        kind: "activate_ad",
        method: "POST",
        path: "300003",
        body: { status: "ACTIVE" },
        providerKey: "activate:ad:300003",
        localId: "300003",
        parentLocalId: "200002",
      },
      {
        ordinal: 1,
        kind: "activate_ad_set",
        method: "POST",
        path: "200002",
        body: { status: "ACTIVE" },
        providerKey: "activate:ad_set:200002",
        localId: "200002",
        parentLocalId: "100001",
      },
      {
        ordinal: 2,
        kind: "activate_campaign",
        method: "POST",
        path: "100001",
        body: { status: "ACTIVE" },
        providerKey: "activate:campaign:100001",
        localId: "100001",
      },
    ];
    expect(validateActivationProviderPlan(inventory, "100001", steps)).toEqual(
      steps,
    );
    expect(() =>
      validateActivationProviderPlan(inventory, "local-campaign-uuid", steps),
    ).toThrow(/exact reviewed hierarchy/);
    expect(remoteCampaignIdFromExpected({ campaignId: "100001" })).toBe(
      "100001",
    );
    expect(() =>
      remoteCampaignIdFromExpected({ id: "local-campaign-uuid" }),
    ).toThrow(/remote campaign ID/);
  });
});
