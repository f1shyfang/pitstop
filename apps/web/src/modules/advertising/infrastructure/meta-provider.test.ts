import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { ServiceCapability } from "@/lib/jobs/service";
import type { CampaignSnapshot } from "../domain/advertising";
import type { ExpectedRemoteHierarchy } from "../domain/provider";
import {
  buildExpectedRemoteHierarchy,
  createMetaProvider,
} from "./meta-provider";

const snapshot: CampaignSnapshot = {
  schemaVersion: 1,
  campaign: {
    id: "00000000-0000-4000-8000-000000000001",
    workspaceId: "00000000-0000-4000-8000-000000000002",
    accountId: "00000000-0000-4000-8000-000000000003",
    name: "Spring sale",
    objective: "OUTCOME_TRAFFIC",
    lifecycle: "draft",
    revision: 1,
    budgetMode: "daily",
    amountMinor: "10000",
    currency: "USD",
    startsAt: "2030-05-01T00:00:00.000Z",
    endsAt: "2030-05-07T00:00:00.000Z",
    timezone: "UTC",
  },
  account: {
    id: "00000000-0000-4000-8000-000000000003",
    provider: "meta",
    externalAccountId: "act_123456",
    name: "Shop Ads",
    currency: "USD",
    timezone: "UTC",
    revision: 1,
    trafficOptimizationGoal: "LINK_CLICKS",
    trafficBillingEvent: "IMPRESSIONS",
  },
  adSets: [
    {
      id: "00000000-0000-4000-8000-000000000004",
      name: "Adults in New York",
      targeting: { geo_locations: { countries: ["US"] } },
      placements: {
        publisher_platforms: ["facebook"],
        facebook_positions: ["feed"],
      },
      startsAt: null,
      endsAt: null,
      ads: [
        {
          id: "00000000-0000-4000-8000-000000000005",
          name: "Product image",
          creativeReference: "00000000-0000-4000-8000-000000000006",
          creativeVersion: "7",
          providerImageHash: "meta-image-hash",
          pageId: "page-7",
          message: "Find the new collection.",
          destinationUrl: "https://example.com/new",
        },
      ],
    },
  ],
};
const remoteHierarchy: ExpectedRemoteHierarchy = {
  accountLocalId: "00000000-0000-4000-8000-000000000003",
  accountId: "act_123456",
  campaignId: "100001",
  campaignObjective: "OUTCOME_TRAFFIC",
  timezone: "UTC",
  budgetMode: "daily",
  amountMinor: "10000",
  currency: "USD",
  startsAt: "2030-05-01T00:00:00.000Z",
  endsAt: "2030-05-07T00:00:00.000Z",
  dependencyVersions: { creative: "7" },
  adSets: [
    {
      id: "200001",
      startsAt: "2030-05-01T00:00:00.000Z",
      endsAt: "2030-05-07T00:00:00.000Z",
      optimizationGoal: "LINK_CLICKS",
      billingEvent: "IMPRESSIONS",
      promotedObject: null,
      providerTargeting: {
        geo_locations: { countries: ["US"] },
        publisher_platforms: ["facebook"],
        facebook_positions: ["feed"],
      },
      ads: [
        {
          id: "300001",
          creativeId: "400001",
          creative: {
            name: "Product image",
            pageId: "page-7",
            imageHash: "meta-image-hash",
            message: "Find the new collection.",
            destinationUrl: "https://example.com/new",
            creativeReference: "00000000-0000-4000-8000-000000000006",
            creativeVersion: "7",
          },
        },
      ],
    },
  ],
};

function hierarchyTransport(
  options: {
    extraSetPage?: boolean;
    wrongAccount?: boolean;
    campaignStatus?: string;
    adSetStatus?: string;
    adStatus?: string;
    targetCountryChange?: string;
    creativeMessageChange?: string;
    optimizationGoalChange?: string;
    billingEventChange?: string;
    promotedObjectChange?: Record<string, unknown>;
  } = {},
) {
  return vi.fn(async (url: URL) => {
    if (url.pathname.endsWith("/100001"))
      return Response.json({
        id: "100001",
        account_id: options.wrongAccount ? "999" : "123456",
        status: options.campaignStatus ?? "PAUSED",
        objective: "OUTCOME_TRAFFIC",
        daily_budget: "10000",
        lifetime_budget: null,
      });
    if (url.pathname.endsWith("/100001/adsets")) {
      if (options.extraSetPage && !url.searchParams.has("after"))
        return Response.json({
          data: [
            {
              id: "200001",
              account_id: "123456",
              campaign_id: "100001",
              status: options.adSetStatus ?? "PAUSED",
              optimization_goal:
                options.optimizationGoalChange ?? "LINK_CLICKS",
              billing_event: options.billingEventChange ?? "IMPRESSIONS",
              promoted_object: options.promotedObjectChange ?? null,
              start_time: "2030-05-01T00:00:00.000Z",
              end_time: "2030-05-07T00:00:00.000Z",
              targeting: {
                ...remoteHierarchy.adSets[0]!.providerTargeting,
                geo_locations: {
                  countries: [options.targetCountryChange ?? "US"],
                },
              },
            },
          ],
          paging: {
            next: "https://graph.facebook.com/v26.0/100001/adsets?after=extra",
          },
        });
      if (options.extraSetPage)
        return Response.json({
          data: [
            {
              id: "200002",
              account_id: "123456",
              campaign_id: "100001",
              status: options.adSetStatus ?? "PAUSED",
              optimization_goal:
                options.optimizationGoalChange ?? "LINK_CLICKS",
              billing_event: options.billingEventChange ?? "IMPRESSIONS",
              promoted_object: options.promotedObjectChange ?? null,
              start_time: "2030-05-01T00:00:00.000Z",
              end_time: "2030-05-07T00:00:00.000Z",
            },
          ],
        });
      const data = [
        {
          id: "200001",
          account_id: "123456",
          campaign_id: "100001",
          status: options.adSetStatus ?? "PAUSED",
          optimization_goal: options.optimizationGoalChange ?? "LINK_CLICKS",
          billing_event: options.billingEventChange ?? "IMPRESSIONS",
          promoted_object: options.promotedObjectChange ?? null,
          start_time: "2030-05-01T00:00:00.000Z",
          end_time: "2030-05-07T00:00:00.000Z",
          targeting: {
            ...remoteHierarchy.adSets[0]!.providerTargeting,
            geo_locations: { countries: [options.targetCountryChange ?? "US"] },
          },
        },
      ];
      return Response.json({ data });
    }
    if (url.pathname.endsWith("/200001/ads"))
      return Response.json({
        data: [
          {
            id: "300001",
            account_id: "123456",
            campaign_id: "100001",
            adset_id: "200001",
            status: options.adStatus ?? "PAUSED",
            creative: {
              id: "400001",
              name: "Product image",
              object_story_spec: {
                page_id: "page-7",
                link_data: {
                  image_hash: "meta-image-hash",
                  message:
                    options.creativeMessageChange ?? "Find the new collection.",
                  link: "https://example.com/new",
                },
              },
            },
          },
        ],
      });
    return new Response("{}", { status: 404 });
  });
}

describe("Meta Marketing API adapter", () => {
  it("builds activation bindings from the accepted snapshot and provider mappings", () => {
    const expected = buildExpectedRemoteHierarchy(
      snapshot,
      new Map([
        [`campaign:${snapshot.campaign.id}`, "100001"],
        [`ad_set:${snapshot.adSets[0]!.id}`, "200001"],
        [`creative:${snapshot.adSets[0]!.ads[0]!.id}`, "400001"],
        [`ad:${snapshot.adSets[0]!.ads[0]!.id}`, "300001"],
      ]),
      { creative: "7", billing: "policy-1" },
    );
    expect(expected).toMatchObject({
      campaignObjective: "OUTCOME_TRAFFIC",
      startsAt: snapshot.campaign.startsAt,
      endsAt: snapshot.campaign.endsAt,
      dependencyVersions: { creative: "7", billing: "policy-1" },
      adSets: [
        {
          providerTargeting: remoteHierarchy.adSets[0]?.providerTargeting,
          ads: [
            {
              creative: {
                pageId: "page-7",
                imageHash: "meta-image-hash",
                destinationUrl: "https://example.com/new",
                creativeVersion: "7",
              },
            },
          ],
        },
      ],
    });
  });

  it("reports unconfigured credentials without pretending to connect", () => {
    expect(createMetaProvider({}).availability()).toEqual({
      status: "unavailable",
      provider: "meta",
      reason:
        "Meta provider credentials or approved API version are not configured.",
    });
  });

  it("builds a paused campaign → ad set → creative → ad request graph", () => {
    const provider = createMetaProvider({
      appId: "app-id",
      appSecret: "app-secret",
    });
    const steps = provider.buildPausedSteps(snapshot);
    expect(steps.map((step) => step.kind)).toEqual([
      "campaign",
      "ad_set",
      "ad_creative",
      "ad",
    ]);
    expect(steps.map((step) => step.body.status)).toEqual([
      "PAUSED",
      "PAUSED",
      undefined,
      "PAUSED",
    ]);
    expect(steps[0]).toMatchObject({
      path: "act_123456/campaigns",
      body: { objective: "OUTCOME_TRAFFIC", daily_budget: "10000" },
    });
    expect(steps[1]?.body.campaign_id).toEqual({
      kind: "reference",
      providerKey: `campaign:${snapshot.campaign.id}`,
    });
    expect(steps[2]?.body.object_story_spec).toEqual({
      kind: "json",
      value: {
        page_id: "page-7",
        link_data: {
          image_hash: "meta-image-hash",
          message: "Find the new collection.",
          link: "https://example.com/new",
        },
      },
    });
    expect(steps[3]?.body.creative).toEqual({
      kind: "json",
      value: { creative_id: "" },
      references: [
        {
          path: ["creative_id"],
          providerKey: `creative:${snapshot.adSets[0]!.ads[0]!.id}`,
        },
      ],
    });
  });

  it("sends a documented form request with appsecret_proof and treats response loss as unknown", async () => {
    const transport = vi.fn(async () => new Response("{}", { status: 200 }));
    const provider = createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      transport,
    );
    const [step] = provider.buildPausedSteps(snapshot);
    const result = await provider.dispatchStep("secret-token", step!);
    expect(result).toEqual({
      state: "unknown",
      safeError: "Meta response did not include a verifiable object ID.",
    });
    const [url, init] = transport.mock.calls[0] as unknown as [
      URL,
      RequestInit,
    ];
    expect(url.toString()).toBe(
      "https://graph.facebook.com/v26.0/act_123456/campaigns",
    );
    expect(init.method).toBe("POST");
    expect(String(init.body)).toContain("appsecret_proof=");
    expect(String(init.body)).toContain("status=PAUSED");
    expect(url.searchParams.has("access_token")).toBe(false);
    expect(result.safeError).not.toContain("secret-token");
  });

  it("marks provider timeouts and ambiguous server errors unknown, never retry-safe", async () => {
    const provider = createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      async () => new Response("{}", { status: 500 }),
    );
    const [step] = provider.buildPausedSteps(snapshot);
    expect(await provider.dispatchStep("secret-token", step!)).toMatchObject({
      state: "unknown",
    });
  });

  it("does not infer PAUSED from a successful create ID response", async () => {
    const provider = createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      async () => Response.json({ id: "100001" }),
    );
    const [step] = provider.buildPausedSteps(snapshot);
    expect(await provider.dispatchStep("secret-token", step!)).toEqual({
      state: "confirmed",
      providerId: "100001",
    });
  });

  it("uploads only reviewed private image bytes and accepts the returned Meta hash", async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x01]);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const creativeSnapshot = structuredClone(snapshot);
    creativeSnapshot.adSets[0]!.ads[0]!.providerImageHash = null;
    creativeSnapshot.adSets[0]!.ads[0]!.creativeAsset = {
      checksumSha256: checksum,
      mimeType: "image/jpeg",
      measuredBytes: bytes.byteLength,
      width: 1,
      height: 1,
    };
    const transport = vi.fn(async (_url: URL, init: RequestInit) => {
      expect(init.method).toBe("POST");
      expect(init.body).toBeInstanceOf(FormData);
      expect((init.body as FormData).get("access_token")).toBe("secret-token");
      return Response.json({
        images: {
          "advertising-00000000-0000-4000-8000-000000000006.jpg": {
            hash: "aabbccddeeff0011",
          },
        },
      });
    });
    const reader = { readReadyImage: vi.fn(async () => bytes) };
    const provider = createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      transport,
      reader,
    );
    const step = provider
      .buildPausedSteps(creativeSnapshot)
      .find((item) => item.kind === "image_upload")!;
    const context = {
      workspaceId: snapshot.campaign.workspaceId,
      initiatorUserId: "00000000-0000-4000-8000-000000000007",
      operationId: "00000000-0000-4000-8000-000000000008",
      serviceCapability: {
        purpose: "advertising.jobs.run",
      } as ServiceCapability,
    };
    const result = await provider.dispatchStep(
      "secret-token",
      step,
      new Map(),
      context,
    );
    expect(transport).toHaveBeenCalledOnce();
    expect(reader.readReadyImage).toHaveBeenCalledWith(
      expect.objectContaining({
        assetChecksum: checksum,
        assetVersion: "7",
        contentType: "image/jpeg",
      }),
    );
    expect(result).toEqual({
      state: "confirmed",
      providerId: "aabbccddeeff0011",
    });
  });

  it("does not send image bytes when the worker deadline expires during the private read", async () => {
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0x00, 0x01]);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    const creativeSnapshot = structuredClone(snapshot);
    creativeSnapshot.adSets[0]!.ads[0]!.providerImageHash = null;
    creativeSnapshot.adSets[0]!.ads[0]!.creativeAsset = {
      checksumSha256: checksum,
      mimeType: "image/jpeg",
      measuredBytes: bytes.byteLength,
      width: 1,
      height: 1,
    };
    const controller = new AbortController();
    const transport = vi.fn(async () => Response.json({ images: {} }));
    const reader = {
      readReadyImage: vi.fn(async () => {
        controller.abort();
        return bytes;
      }),
    };
    const provider = createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      transport,
      reader,
    );
    const step = provider
      .buildPausedSteps(creativeSnapshot)
      .find((item) => item.kind === "image_upload")!;
    const context = {
      workspaceId: snapshot.campaign.workspaceId,
      initiatorUserId: "00000000-0000-4000-8000-000000000007",
      operationId: "00000000-0000-4000-8000-000000000008",
      serviceCapability: {
        purpose: "advertising.jobs.run",
      } as ServiceCapability,
      signal: controller.signal,
    };
    const result = await provider.dispatchStep(
      "secret-token",
      step,
      new Map(),
      context,
    );
    expect(result).toMatchObject({ state: "rejected" });
    expect(transport).not.toHaveBeenCalled();
  });

  it("substitutes provider references structurally and preserves literal template-like copy", async () => {
    const creativeSnapshot = structuredClone(snapshot);
    creativeSnapshot.adSets[0]!.ads[0]!.name = "Get {{offer}} today";
    const transport = vi.fn(async () => Response.json({ id: "900001" }));
    const provider = createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      transport,
    );
    const adStep = provider
      .buildPausedSteps(creativeSnapshot)
      .find((step) => step.kind === "ad")!;
    const result = await provider.dispatchStep(
      "secret-token",
      adStep,
      new Map([
        [`ad_set:${creativeSnapshot.adSets[0]!.id}`, "200001"],
        [`creative:${creativeSnapshot.adSets[0]!.ads[0]!.id}`, "400001"],
      ]),
    );
    const [, init] = transport.mock.calls[0] as unknown as [URL, RequestInit];
    const form = new URLSearchParams(String(init.body));
    expect(form.get("name")).toBe("Get {{offer}} today");
    expect(form.get("adset_id")).toBe("200001");
    expect(JSON.parse(form.get("creative") ?? "{}")).toEqual({
      creative_id: "400001",
    });
    expect(result.state).toBe("confirmed");
  });

  it("prepares activation as status-only ads, then ad sets, then campaign", () => {
    const provider = createMetaProvider({
      appId: "app-id",
      appSecret: "app-secret",
    });
    const steps = provider.buildActivationSteps(remoteHierarchy);
    expect(steps.map((step) => step.kind)).toEqual([
      "activate_ad",
      "activate_ad_set",
      "activate_campaign",
    ]);
    expect(steps.map((step) => step.path)).toEqual([
      "300001",
      "200001",
      "100001",
    ]);
    expect(
      steps.every(
        (step) =>
          Object.keys(step.body).length === 1 && step.body.status === "ACTIVE",
      ),
    ).toBe(true);
  });

  it("requires complete matching remote membership before activation", async () => {
    const transport = hierarchyTransport();
    const provider = createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      transport,
    );
    const result = await provider.inspectHierarchy(
      "secret-token",
      remoteHierarchy,
    );
    expect(result.complete).toBe(true);
    expect(result.membership).toEqual({
      adSetIds: ["200001"],
      adIds: ["300001"],
    });
    expect(result.campaignStatus).toBe("PAUSED");
    expect(result.fingerprint).toMatch(/^[a-f0-9]{64}$/);
    const urls = transport.mock.calls.map(
      (call) => (call as unknown as [URL, RequestInit])[0],
    );
    const setFields =
      urls
        .find((url) => url.pathname.endsWith("/adsets"))
        ?.searchParams.get("fields") ?? "";
    const adFields =
      urls
        .find((url) => url.pathname.endsWith("/ads"))
        ?.searchParams.get("fields") ?? "";
    expect(setFields).toContain("targeting");
    expect(setFields).not.toContain("adset_id");
    expect(setFields).not.toContain("creative");
    expect(adFields).toContain("adset_id");
    expect(adFields).toContain("creative");
    expect(adFields).not.toContain("start_time");
    expect(adFields).not.toContain("targeting");
  });

  it("binds objective, effective targeting, creative content and dependency versions", async () => {
    const targeting = await createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      hierarchyTransport({ targetCountryChange: "CA" }),
    ).inspectHierarchy("secret-token", remoteHierarchy);
    expect(targeting.complete).toBe(false);
    expect(targeting.blockers.map((blocker) => blocker.code)).toContain(
      "targeting_drift",
    );

    const creative = await createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      hierarchyTransport({ creativeMessageChange: "Different message" }),
    ).inspectHierarchy("secret-token", remoteHierarchy);
    expect(creative.complete).toBe(false);
    expect(creative.blockers.map((blocker) => blocker.code)).toContain(
      "creative_drift",
    );

    const optimization = await createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      hierarchyTransport({ optimizationGoalChange: "REACH" }),
    ).inspectHierarchy("secret-token", remoteHierarchy);
    expect(optimization.complete).toBe(false);
    expect(optimization.blockers.map((blocker) => blocker.code)).toContain(
      "delivery_optimization_drift",
    );

    const billing = await createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      hierarchyTransport({ billingEventChange: "CLICKS" }),
    ).inspectHierarchy("secret-token", remoteHierarchy);
    expect(billing.complete).toBe(false);
    expect(billing.blockers.map((blocker) => blocker.code)).toContain(
      "delivery_optimization_drift",
    );

    const promotedObject = await createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      hierarchyTransport({ promotedObjectChange: { page_id: "unexpected" } }),
    ).inspectHierarchy("secret-token", remoteHierarchy);
    expect(promotedObject.complete).toBe(false);
    expect(promotedObject.blockers.map((blocker) => blocker.code)).toContain(
      "delivery_optimization_drift",
    );
  });

  it("accepts only the explicit child status phase supplied by the durable activation operation", async () => {
    const provider = createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      hierarchyTransport({ adSetStatus: "ACTIVE", adStatus: "ACTIVE" }),
    );
    const statuses = {
      campaign: "PAUSED" as const,
      adSets: { "200001": "ACTIVE" as const },
      ads: { "300001": "ACTIVE" as const },
    };
    expect(
      (
        await provider.inspectHierarchy(
          "secret-token",
          remoteHierarchy,
          statuses,
        )
      ).complete,
    ).toBe(true);
    const wrongPhase = await provider.inspectHierarchy(
      "secret-token",
      remoteHierarchy,
      { ...statuses, adSets: {} },
    );
    expect(wrongPhase.complete).toBe(false);
    expect(wrongPhase.blockers[0]?.code).toBe("invalid_expected_statuses");
  });

  it("stops hierarchy traversal at the global request budget", async () => {
    const adSets = Array.from({ length: 80 }, (_, index) => ({
      id: String(200100 + index),
      startsAt: remoteHierarchy.startsAt,
      endsAt: remoteHierarchy.endsAt,
      optimizationGoal: remoteHierarchy.adSets[0]!.optimizationGoal,
      billingEvent: remoteHierarchy.adSets[0]!.billingEvent,
      promotedObject: null,
      providerTargeting: { geo_locations: { countries: ["US"] } },
      ads: [],
    }));
    const largeExpected = { ...remoteHierarchy, adSets };
    const transport = vi.fn(async (url: URL) => {
      if (url.pathname.endsWith("/100001"))
        return Response.json({
          id: "100001",
          account_id: "123456",
          objective: "OUTCOME_TRAFFIC",
          status: "PAUSED",
          daily_budget: "10000",
          lifetime_budget: null,
        });
      if (url.pathname.endsWith("/100001/adsets"))
        return Response.json({
          data: adSets.map((set) => ({
            id: set.id,
            account_id: "123456",
            campaign_id: "100001",
            status: "PAUSED",
            optimization_goal: set.optimizationGoal,
            billing_event: set.billingEvent,
            start_time: set.startsAt,
            end_time: set.endsAt,
            targeting: set.providerTargeting,
          })),
        });
      if (url.pathname.endsWith("/ads")) {
        if (!url.searchParams.has("after")) {
          const next = new URL(url);
          next.searchParams.set("after", "second");
          return Response.json({
            data: [],
            paging: { next: next.toString() },
          });
        }
        return Response.json({ data: [] });
      }
      return new Response("{}", { status: 404 });
    });
    const result = await createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      transport,
    ).inspectHierarchy("secret-token", largeExpected);
    expect(result.complete).toBe(false);
    expect(result.blockers.map((blocker) => blocker.code)).toContain(
      "traversal_budget_exhausted",
    );
    expect(transport).toHaveBeenCalledTimes(150);
  });

  it("blocks an extra ad set discovered on a later page", async () => {
    const provider = createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      hierarchyTransport({ extraSetPage: true }),
    );
    const result = await provider.inspectHierarchy(
      "secret-token",
      remoteHierarchy,
    );
    expect(result.complete).toBe(false);
    expect(result.blockers.map((blocker) => blocker.code)).toContain(
      "hierarchy_drift",
    );
  });

  it("blocks hierarchy identity mismatches and does not trust local IDs alone", async () => {
    const provider = createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      hierarchyTransport({ wrongAccount: true }),
    );
    const result = await provider.inspectHierarchy(
      "secret-token",
      remoteHierarchy,
    );
    expect(result.complete).toBe(false);
    expect(result.blockers.map((blocker) => blocker.code)).toContain(
      "account_mismatch",
    );
  });

  it("lookup verifies kind-specific account and parent bindings", async () => {
    const transport = vi.fn(async () =>
      Response.json({
        id: "300001",
        account_id: "123456",
        campaign_id: "100001",
        adset_id: "WRONG",
        status: "PAUSED",
      }),
    );
    const provider = createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      transport,
    );
    const result = await provider.lookupStep("secret-token", "300001", {
      kind: "ad",
      accountId: "act_123456",
      campaignId: "100001",
      parentId: "200001",
      expectedStatus: "PAUSED",
    });
    expect(result.state).toBe("unknown");
    expect(result.safeError).toContain("parent");
    const [url] = transport.mock.calls[0] as unknown as [URL, RequestInit];
    const fields = url.searchParams.get("fields") ?? "";
    expect(fields).toContain("adset_id");
    expect(fields).not.toContain("start_time");
    expect(fields).not.toContain("targeting");
  });

  it("verifies creative lookup by content without inventing an ad status", async () => {
    const creative = remoteHierarchy.adSets[0]!.ads[0]!.creative;
    const transport = vi.fn(async (url: URL) => {
      expect(url.searchParams.get("fields")).not.toContain("status");
      return Response.json({
        id: "400001",
        account_id: "123456",
        name: creative.name,
        object_story_spec: {
          page_id: creative.pageId,
          link_data: {
            image_hash: creative.imageHash,
            message: creative.message,
            link: creative.destinationUrl,
          },
        },
      });
    });
    const result = await createMetaProvider(
      { appId: "app-id", appSecret: "app-secret" },
      transport,
    ).lookupStep("secret-token", "400001", {
      kind: "ad_creative",
      accountId: "act_123456",
      campaignId: "100001",
      expectedCreative: creative,
    });
    expect(result).toMatchObject({ state: "confirmed", providerId: "400001" });
    expect(result.providerStatus).toBeUndefined();
  });

  it("preflight rejects unverified provider budget limits", async () => {
    const provider = createMetaProvider({
      appId: "app-id",
      appSecret: "app-secret",
    });
    expect(
      (await provider.preflight(snapshot)).map((issue) => issue.code),
    ).toContain("limits_unverified");
  });

  it.each([
    [
      "daily",
      "100",
      { minimumDailyMinor: "100", maximumBudgetMinor: "200" },
      [],
    ],
    [
      "daily",
      "200",
      { minimumDailyMinor: "100", maximumBudgetMinor: "200" },
      [],
    ],
    [
      "lifetime",
      "100",
      { minimumLifetimeMinor: "100", maximumBudgetMinor: "200" },
      [],
    ],
    [
      "daily",
      "99",
      { minimumDailyMinor: "100", maximumBudgetMinor: "200" },
      ["provider_budget_limit"],
    ],
    [
      "lifetime",
      "201",
      { minimumLifetimeMinor: "100", maximumBudgetMinor: "200" },
      ["provider_budget_limit"],
    ],
    [
      "daily",
      "100",
      { minimumDailyMinor: "0", maximumBudgetMinor: "200" },
      ["limits_unverified"],
    ],
    [
      "daily",
      "100",
      { minimumDailyMinor: "201", maximumBudgetMinor: "200" },
      ["limits_unverified"],
    ],
    ["daily", "100", { minimumDailyMinor: "100" }, ["limits_unverified"]],
    [
      "daily",
      "100",
      { minimumDailyMinor: 100, maximumBudgetMinor: "200" },
      ["limits_unverified"],
    ],
    [
      "daily",
      "100",
      {
        minimumDailyMinor: "100",
        maximumBudgetMinor: "200",
        minimumLifetimeMinor: null,
      },
      [],
    ],
    [
      "daily",
      "999999999999",
      { minimumDailyMinor: "1", maximumBudgetMinor: "999999999999999999999" },
      [],
    ],
  ] as const)(
    "preflight checks %s budget %s with exact selected-mode limits",
    async (budgetMode, amountMinor, limits, expectedCodes) => {
      const transport = vi.fn(async () => {
        throw new Error("preflight must not perform HTTP");
      });
      const candidate = {
        ...snapshot,
        campaign: { ...snapshot.campaign, budgetMode, amountMinor },
        account: {
          ...snapshot.account,
          ...limits,
        } as CampaignSnapshot["account"],
      } as CampaignSnapshot;
      const budgetIssues = (
        await createMetaProvider(
          { appId: "offline-app", appSecret: "offline-secret" },
          transport,
        ).preflight(candidate)
      ).filter((item) => item.path === "budget" || item.path === "amountMinor");
      expect(budgetIssues.map((item) => item.code)).toEqual(expectedCodes);
      expect(transport).not.toHaveBeenCalled();
    },
  );

  it.each(["", "bad", "1.2", "1e3", "+1", "-1", "0", 1, null, {}, []])(
    "does not throw or compare malformed amount %s",
    async (amountMinor) => {
      const candidate = {
        ...snapshot,
        campaign: { ...snapshot.campaign, amountMinor },
        account: {
          ...snapshot.account,
          minimumDailyMinor: "1",
          maximumBudgetMinor: "100000",
        },
      } as unknown as CampaignSnapshot;
      const budgetIssues = (
        await createMetaProvider({
          appId: "offline-app",
          appSecret: "offline-secret",
        }).preflight(candidate)
      ).filter((item) => item.path === "budget" || item.path === "amountMinor");
      expect(budgetIssues).toHaveLength(1);
      expect(budgetIssues[0]?.path).toBe("amountMinor");
    },
  );

  it("puts only the selected exact minor-unit amount on the paused campaign step", () => {
    const candidate = {
      ...snapshot,
      campaign: {
        ...snapshot.campaign,
        budgetMode: "daily" as const,
        amountMinor: "123456789",
      },
      account: {
        ...snapshot.account,
        minimumDailyMinor: "1",
        maximumBudgetMinor: "999999999999",
      },
    };
    const steps = createMetaProvider({
      appId: "offline-app",
      appSecret: "offline-secret",
    }).buildPausedSteps(candidate);
    expect(steps[0]?.body).toMatchObject({
      daily_budget: "123456789",
      status: "PAUSED",
    });
    expect(steps[0]?.body).not.toHaveProperty("lifetime_budget");
    expect(
      steps
        .filter((step) => step.kind === "ad_set")
        .every(
          (step) =>
            !("daily_budget" in step.body) && !("lifetime_budget" in step.body),
        ),
    ).toBe(true);
  });
});

describe("Meta dispatch invocation budget", () => {
  it("rejects an already expired invocation signal before any ordinary HTTP transport without a service/media context", async () => {
    const transport = vi.fn(async () => Response.json({ id: "900001" }));
    const provider = createMetaProvider(
      { appId: "offline-app", appSecret: "offline-secret" },
      transport,
    );
    const [step] = provider.buildPausedSteps(snapshot);
    if (!step) throw new Error("controlled_step_required");
    const signal = AbortSignal.abort(new Error("invocation_deadline"));
    expect(
      await provider.dispatchStep(
        "controlled-token",
        step,
        new Map(),
        undefined,
        signal,
      ),
    ).toMatchObject({ state: "rejected" });
    expect(transport).not.toHaveBeenCalled();
  });
  it("passes the remaining invocation abort to ordinary HTTP transport without requiring Creative/service context", async () => {
    let observed: AbortSignal | undefined;
    const controller = new AbortController();
    const transport = vi.fn(
      async (_url: URL | string, options?: RequestInit) => {
        observed = options?.signal ?? undefined;
        controller.abort();
        return Response.json({ id: "900001" });
      },
    );
    const provider = createMetaProvider(
      { appId: "offline-app", appSecret: "offline-secret" },
      transport,
    );
    const [step] = provider.buildPausedSteps(snapshot);
    if (!step) throw new Error("controlled_step_required");
    await provider.dispatchStep(
      "controlled-token",
      step,
      new Map(),
      undefined,
      controller.signal,
    );
    expect(transport).toHaveBeenCalledOnce();
    expect(observed?.aborted).toBe(true);
  });
});
