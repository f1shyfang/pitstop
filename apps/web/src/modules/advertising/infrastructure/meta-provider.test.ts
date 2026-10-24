import { describe, expect, it, vi } from "vitest";
import type { CampaignSnapshot } from "../domain/advertising";
import { createMetaProvider } from "./meta-provider";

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

describe("Meta Marketing API adapter", () => {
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
    expect(steps[1]?.body.campaign_id).toBe(`{{${snapshot.campaign.id}}}`);
    expect(JSON.parse(steps[2]?.body.object_story_spec ?? "{}")).toEqual({
      page_id: "page-7",
      link_data: {
        image_hash: "meta-image-hash",
        message: "Find the new collection.",
        link: "https://example.com/new",
      },
    });
    expect(steps[3]?.body.creative).toContain("creative:");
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

  it("preflight rejects unverified provider budget limits", async () => {
    const provider = createMetaProvider({
      appId: "app-id",
      appSecret: "app-secret",
    });
    expect(
      (await provider.preflight(snapshot)).map((issue) => issue.code),
    ).toContain("limits_unverified");
  });
});
