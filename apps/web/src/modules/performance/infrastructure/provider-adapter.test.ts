import { describe, expect, it, vi } from "vitest";
import {
  MetaAdsInsightsAdapter,
  type ProviderConnection,
  YouTubeAnalyticsAdapter,
} from "./provider-adapter";
import { providerCursorValue } from "./worker";

const canonicalConnection = (
  provider: "meta" | "youtube",
): ProviderConnection => ({
  sourceId: "f4c1c8a2-8af7-43a7-9de7-2ef69e598030",
  provider,
  externalAccountId: provider === "meta" ? "123456" : "UCabc123",
  accessToken: "secret-token-fixture",
  apiVersion: provider === "meta" ? "v25.0" : undefined,
  reportingTimeZone: "America/Los_Angeles",
});

describe("real provider transport contracts", () => {
  it("resumes from decoded JSONB string cursors and wrapped cursor adapters", () => {
    expect(providerCursorValue("opaque-page-2")).toBe("opaque-page-2");
    expect(providerCursorValue({ value: "opaque-page-3" })).toBe(
      "opaque-page-3",
    );
    expect(providerCursorValue({ value: 4 })).toBeNull();
  });

  it("queries YouTube Analytics reports with channel, date range, metrics and daily dimension", async () => {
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
        rows: [["2026-01-01", 42, 4, 2]],
        rowCount: 1,
      }),
    );
    const adapter = new YouTubeAnalyticsAdapter(fetcher);
    const result = await adapter.fetchPage({
      connection: canonicalConnection("youtube"),
      from: new Date("2026-01-01T08:00:00Z"),
      to: new Date("2026-01-02T08:00:00Z"),
      generation: 17,
    });
    const [url, init] = fetcher.mock.calls[0];
    expect(new URL(String(url)).origin).toBe(
      "https://youtubeanalytics.googleapis.com",
    );
    expect(new URL(String(url)).pathname).toBe("/v2/reports");
    expect(new URL(String(url)).searchParams.get("ids")).toBe(
      "channel==UCabc123",
    );
    expect(new URL(String(url)).searchParams.get("metrics")).toBe(
      "views,likes,comments",
    );
    expect(new URL(String(url)).searchParams.get("dimensions")).toBe("day");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer secret-token-fixture",
    );
    expect(result.observations).toHaveLength(3);
    expect(result.observations[0].revisionOrder).toBe(17);
    expect(result.observations[0].intervalStart).toBe(
      "2026-01-01T08:00:00.000Z",
    );
    expect(result.coverage).toHaveLength(3);
    expect(result.rangeComplete).toBe(true);
    expect(result.completeThrough).toBe("2026-01-02T08:00:00.000Z");
  });

  it("requests read-only account-level Meta daily insights, preserves currency minor units and paging", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        data: [
          {
            date_start: "2026-03-08",
            date_stop: "2026-03-08",
            impressions: "1250",
            spend: "42",
            account_currency: "JPY",
          },
        ],
        paging: {
          cursors: { after: "next-page" },
          next: "https://graph.facebook.com/v25.0/act_123456/insights?after=next-page",
        },
      }),
    );
    const adapter = new MetaAdsInsightsAdapter(fetcher);
    const result = await adapter.fetchPage({
      connection: canonicalConnection("meta"),
      from: new Date("2026-03-08T08:00:00Z"),
      to: new Date("2026-03-09T07:00:00Z"),
      generation: 4,
    });
    const [url, init] = fetcher.mock.calls[0];
    const parsed = new URL(String(url));
    expect(parsed.origin).toBe("https://graph.facebook.com");
    expect(parsed.pathname).toBe("/v25.0/act_123456/insights");
    expect(parsed.searchParams.get("level")).toBe("account");
    expect(parsed.searchParams.get("time_increment")).toBe("1");
    expect(parsed.searchParams.get("after")).toBeNull();
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer secret-token-fixture",
    );
    expect(result.cursor).toBe("next-page");
    expect(result.rangeComplete).toBe(false);
    expect(
      result.observations.find((item) => item.metric === "spend")?.amountMinor,
    ).toBe("42");
    expect(
      result.observations.find((item) => item.metric === "impressions")
        ?.intervalStart,
    ).toBe("2026-03-08T08:00:00.000Z");
  });

  it("rejects provider HTTP and malformed schema responses without exposing the response body", async () => {
    const failed = new MetaAdsInsightsAdapter(
      vi.fn<typeof fetch>(
        async () => new Response("secret upstream detail", { status: 500 }),
      ),
    );
    await expect(
      failed.fetchPage({
        connection: canonicalConnection("meta"),
        from: new Date("2026-01-01Z"),
        to: new Date("2026-01-02Z"),
        generation: 1,
      }),
    ).rejects.toThrow("provider_http_500");
    const malformed = new YouTubeAnalyticsAdapter(
      vi.fn<typeof fetch>(async () => Response.json({ kind: "wrong" })),
    );
    await expect(
      malformed.fetchPage({
        connection: canonicalConnection("youtube"),
        from: new Date("2026-01-01Z"),
        to: new Date("2026-01-02Z"),
        generation: 1,
      }),
    ).rejects.toThrow("youtube_response_contract_invalid");
  });

  it("uses Meta paging.next rather than a dangling cursor and reports the exact local-day query", async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        data: [
          {
            date_start: "2026-01-01",
            date_stop: "2026-01-01",
            impressions: "0",
            spend: "0",
            account_currency: "USD",
          },
        ],
        paging: { cursors: { after: "dangling-but-final" } },
      }),
    );
    const result = await new MetaAdsInsightsAdapter(fetcher).fetchPage({
      connection: canonicalConnection("meta"),
      from: new Date("2026-01-01T08:00:00.000Z"),
      to: new Date("2026-01-02T08:00:00.000Z"),
      generation: 1,
    });
    const url = new URL(String(fetcher.mock.calls[0][0]));
    expect(JSON.parse(url.searchParams.get("time_range") ?? "{}")).toEqual({
      since: "2026-01-01",
      until: "2026-01-01",
    });
    expect(result.cursor).toBeNull();
    expect(result.rangeComplete).toBe(true);
    expect(result.completeThrough).toBe("2026-01-02T08:00:00.000Z");
  });

  it("keeps generation content hashes stable across retries while verification time advances", async () => {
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
        rows: [["2026-01-01", 42, 4, 2]],
        rowCount: 1,
      }),
    );
    const adapter = new YouTubeAnalyticsAdapter(fetcher);
    const input = {
      connection: canonicalConnection("youtube"),
      from: new Date("2026-01-01T08:00:00Z"),
      to: new Date("2026-01-02T08:00:00Z"),
      generation: 7,
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-01-03T00:00:00Z"));
    const first = await adapter.fetchPage(input);
    vi.setSystemTime(new Date("2026-01-04T00:00:00Z"));
    const retry = await adapter.fetchPage(input);
    expect(first.observations.map((item) => item.payloadHash)).toEqual(
      retry.observations.map((item) => item.payloadHash),
    );
    expect(first.observations[0].providerAsOf).not.toBe(
      retry.observations[0].providerAsOf,
    );
    vi.useRealTimers();
  });

  it("rejects unsafe YouTube integer JSON values before precision is lost", async () => {
    const adapter = new YouTubeAnalyticsAdapter(
      vi.fn<typeof fetch>(async () =>
        Response.json({
          kind: "youtubeAnalytics#resultTable",
          columnHeaders: ["day", "views", "likes", "comments"].map(
            (name, index) => ({
              name,
              dataType: index ? "INTEGER" : "STRING",
              columnType: index ? "METRIC" : "DIMENSION",
            }),
          ),
          rows: [["2026-01-01", Number.MAX_SAFE_INTEGER + 1, 4, 2]],
          rowCount: 1,
        }),
      ),
    );
    await expect(
      adapter.fetchPage({
        connection: canonicalConnection("youtube"),
        from: new Date("2026-01-01T08:00:00Z"),
        to: new Date("2026-01-02T08:00:00Z"),
        generation: 1,
      }),
    ).rejects.toThrow("youtube_metric_unsafe_number");
  });
});
