import { describe, expect, it, vi } from "vitest";
import {
  MetaAdsInsightsAdapter,
  type ProviderConnection,
  YouTubeAnalyticsAdapter,
} from "./provider-adapter";

const youtube: ProviderConnection = {
  sourceId: "22222222-2222-4222-8222-222222222222",
  provider: "youtube",
  externalAccountId: "UCabc123",
  accessToken: "token",
};
const meta: ProviderConnection = {
  sourceId: youtube.sourceId,
  provider: "meta",
  externalAccountId: "123456",
  accessToken: "token",
  apiVersion: "v25.0",
  reportingTimeZone: "America/Los_Angeles",
};
const range = {
  from: new Date("2026-03-08T08:00:00Z"),
  to: new Date("2026-03-09T07:00:00Z"),
  generation: 1,
};

describe("provider connection identity guards", () => {
  it("rejects an empty or unsafe YouTube identity before making a request", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const adapter = new YouTubeAnalyticsAdapter(fetcher);
    const invalidConnections: ProviderConnection[] = [
      { ...youtube, accessToken: " " },
      { ...youtube, sourceId: " " },
      { ...youtube, externalAccountId: " " },
    ];
    for (const connection of invalidConnections) {
      await expect(adapter.fetchPage({ connection, ...range })).rejects.toThrow(
        "provider_connection_identity_invalid",
      );
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("preserves YouTube Pacific reporting days across the spring DST boundary", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        kind: "youtubeAnalytics#resultTable",
        columnHeaders: ["day", "views", "likes", "comments"].map(
          (name, index) => ({
            name,
            dataType: index ? "INTEGER" : "STRING",
            columnType: index ? "METRIC" : "DIMENSION",
          }),
        ),
        rows: [["2026-03-08", 42, 4, 2]],
      }),
    );
    await new YouTubeAnalyticsAdapter(fetcher).fetchPage({
      connection: youtube,
      ...range,
    });
    const request = new URL(String(fetcher.mock.calls[0][0]));
    expect(request.searchParams.get("startDate")).toBe("2026-03-08");
    expect(request.searchParams.get("endDate")).toBe("2026-03-08");
  });

  it("rejects invalid Meta account identity before network access", async () => {
    const fetcher = vi.fn<typeof fetch>();
    await expect(
      new MetaAdsInsightsAdapter(fetcher).fetchPage({
        connection: { ...meta, externalAccountId: "not-an-account" },
        ...range,
      }),
    ).rejects.toThrow("meta_account_id_invalid");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
