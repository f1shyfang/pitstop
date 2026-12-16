import { createHash } from "node:crypto";
import { z } from "zod";

export type PerformancePlatform =
  | "tiktok"
  | "instagram"
  | "youtube"
  | "linkedin"
  | "meta";
export type ProviderConnection = {
  sourceId: string;
  provider: PerformancePlatform;
  externalAccountId: string;
  accessToken: string;
  apiVersion?: string;
  /** Required where provider daily reports use the account's local reporting day. */
  reportingTimeZone?: string;

  dispatchExpiresAt?: number;
};
export type ProviderObservation = {
  logicalKey: string;
  revisionKey: string;
  revisionOrder: number;
  payloadHash: string;
  metric:
    | "views"
    | "likes"
    | "comments"
    | "impressions"
    | "spend"
    | "ad_conversions";
  definitionVersion: string;
  intervalStart: string;
  intervalEnd: string;
  kind: "interval" | "cumulative";
  value: string | null;
  amountMinor: string | null;
  currency: string | null;
  /** Opaque provider counter epoch; it must change when a cumulative counter resets. */
  counterEpoch?: string | null;
  dimensions: Record<string, string | null>;
  providerAsOf: string;
};
export type ProviderPage = {
  observations: ProviderObservation[];
  cursor: string | null;
  completeThrough: string | null;
  rangeComplete: boolean;
  coverage: {
    metric: string;
    definitionVersion: string;
    dimensions: Record<string, string | null>;
    start: string;
    end: string;
    complete: boolean;
    baselineAvailable: boolean;
  }[];
};
export type ProviderFetchRequest = {
  connection: ProviderConnection;
  from: Date;
  to: Date;
  generation: number;
  cursor?: string | null;
  signal?: AbortSignal;
};

function assertConnectionIdentity(connection: ProviderConnection): void {
  if (
    !connection.sourceId.trim() ||
    !connection.externalAccountId.trim() ||
    !/^[\x21-\x7e]{1,8192}$/.test(connection.accessToken) ||
    connection.accessToken.trim() !== connection.accessToken
  )
    throw new Error("provider_connection_identity_invalid");
}

export interface PerformanceProviderAdapter {
  readonly platform: PerformancePlatform;
  capabilities(): { metrics: readonly string[]; filters: readonly string[] };
  fetchPage(input: ProviderFetchRequest): Promise<ProviderPage>;
}

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
function coversRange(
  segments: ProviderPage["coverage"],
  metric: string,
  from: Date,
  to: Date,
): boolean {
  let cursor = from.getTime();
  for (const segment of segments
    .filter((item) => item.metric === metric && item.complete)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start))) {
    const start = Date.parse(segment.start),
      end = Date.parse(segment.end);
    if (end <= cursor) continue;
    if (start > cursor) return false;
    cursor = Math.max(cursor, end);
    if (cursor >= to.getTime()) return true;
  }
  return cursor >= to.getTime();
}
function calendarDay(value: Date, zone: string) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(value)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function accountDayToUtc(day: string, zone: string): string {
  const desired = Date.parse(`${day}T00:00:00.000Z`);
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  let candidate = desired;
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = Object.fromEntries(
      formatter
        .formatToParts(new Date(candidate))
        .map((part) => [part.type, part.value]),
    );
    const observed = Date.UTC(
      Number(parts.year),
      Number(parts.month) - 1,
      Number(parts.day),
      Number(parts.hour),
      Number(parts.minute),
      Number(parts.second),
    );
    candidate += desired - observed;
  }
  return new Date(candidate).toISOString();
}

function moneyToMinor(value: string, currency: string): string {
  if (
    !/^[A-Z]{3}$/.test(currency) ||
    !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)
  )
    throw new Error("invalid provider money value");
  const places =
    new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2;
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = value.replace(/^-/, "").split(".");
  if (fraction.length > places && /[^0]/.test(fraction.slice(places)))
    throw new Error("provider money precision exceeds currency exponent");
  const minor =
    BigInt(whole) * BigInt(10 ** places) +
    BigInt(
      (fraction.slice(0, places) + "0".repeat(places)).slice(0, places) || "0",
    );
  return (negative ? -minor : minor).toString();
}

function observation(
  input: Omit<
    ProviderObservation,
    "payloadHash" | "revisionOrder" | "revisionKey"
  > & { generation: number },
): ProviderObservation {
  const { generation, ...rawPayload } = input;
  const payload = {
    ...rawPayload,
    counterEpoch: rawPayload.counterEpoch ?? null,
  };
  const { providerAsOf: _providerAsOf, ...content } = payload;
  return {
    ...payload,
    revisionKey: `fetch-${generation}`,
    revisionOrder: generation,
    payloadHash: digest(content),
  };
}

function safeResponseJson(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error(`provider_http_${response.status}`);
  const size = Number(response.headers.get("content-length") ?? 0);
  if (size > 1_000_000) throw new Error("provider_response_too_large");
  return response.text().then((text) => {
    if (text.length > 1_000_000) throw new Error("provider_response_too_large");
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error("provider_response_not_json");
    }
  });
}

const youtubeResponseSchema = z
  .object({
    kind: z.literal("youtubeAnalytics#resultTable"),
    columnHeaders: z.array(
      z.object({
        name: z.string(),
        dataType: z.string(),
        columnType: z.string(),
      }),
    ),
    rows: z.array(z.array(z.union([z.string(), z.number()]))).optional(),
    rowCount: z.number().int().nonnegative().optional(),
  })
  .passthrough();

/** YouTube Analytics reports.query adapter (OAuth yt-analytics.readonly). */
export class YouTubeAnalyticsAdapter implements PerformanceProviderAdapter {
  readonly platform = "youtube" as const;
  constructor(private readonly fetcher: typeof fetch = fetch) {}
  capabilities() {
    return {
      metrics: ["views", "likes", "comments"],
      filters: ["day", "video"],
    };
  }

  async fetchPage(input: ProviderFetchRequest): Promise<ProviderPage> {
    if (input.connection.provider !== this.platform)
      throw new Error("youtube_connection_contract_missing");
    assertConnectionIdentity(input.connection);
    const reportingTimeZone = "America/Los_Angeles";
    const startDate = calendarDay(input.from, reportingTimeZone),
      endDate = calendarDay(
        new Date(input.to.getTime() - 1),
        reportingTimeZone,
      );
    const startIndex = input.cursor ? Number(input.cursor) : 1;
    if (!Number.isSafeInteger(startIndex) || startIndex < 1)
      throw new Error("youtube_cursor_invalid");
    const url = new URL("https://youtubeanalytics.googleapis.com/v2/reports");
    url.search = new URLSearchParams({
      ids: `channel==${input.connection.externalAccountId}`,
      startDate,
      endDate,
      metrics: "views,likes,comments",
      dimensions: "day",
      sort: "day",
      maxResults: "200",
      startIndex: String(startIndex),
    }).toString();
    const response = await this.fetcher(url, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: input.signal,
      headers: {
        authorization: `Bearer ${input.connection.accessToken}`,
        accept: "application/json",
      },
    });
    const parsed = youtubeResponseSchema.safeParse(
      await safeResponseJson(response),
    );
    if (!parsed.success) throw new Error("youtube_response_contract_invalid");
    const columns = parsed.data.columnHeaders.map((column) => column.name);
    const rows = parsed.data.rows ?? [];
    const now = new Date().toISOString();
    const observations: ProviderObservation[] = [];
    const coverage: ProviderPage["coverage"] = [];
    let completeThrough: string | null = null;
    for (const row of rows) {
      const values = Object.fromEntries(
        columns.map((column, index) => [column, row[index]]),
      );
      if (
        typeof values.day !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(values.day)
      )
        throw new Error("youtube_day_invalid");
      const start = accountDayToUtc(values.day, reportingTimeZone);
      const nextDay = new Date(Date.parse(`${values.day}T00:00:00Z`) + 86400000)
        .toISOString()
        .slice(0, 10);
      const end = accountDayToUtc(nextDay, reportingTimeZone);
      completeThrough = end;
      for (const metric of ["views", "likes", "comments"] as const) {
        const raw = values[metric];
        if (typeof raw !== "number" && typeof raw !== "string")
          throw new Error("youtube_metric_missing");
        if (typeof raw === "number" && !Number.isSafeInteger(raw))
          throw new Error("youtube_metric_unsafe_number");
        const value = String(raw);
        if (
          !/^(0|[1-9]\d*)$/.test(value) ||
          BigInt(value) > BigInt("9223372036854775807")
        )
          throw new Error("youtube_metric_invalid");
        const dimension = {};
        observations.push(
          observation({
            generation: input.generation,
            logicalKey: `youtube:${input.connection.externalAccountId}:${values.day}:${metric}`,
            metric,
            definitionVersion: "youtube-analytics-v2-channel-day-v1",
            intervalStart: start,
            intervalEnd: end,
            kind: "interval",
            value,
            amountMinor: null,
            currency: null,
            dimensions: dimension,
            providerAsOf: now,
          }),
        );
        coverage.push({
          metric,
          definitionVersion: "youtube-analytics-v2-channel-day-v1",
          dimensions: dimension,
          start,
          end,
          complete: true,
          baselineAvailable: true,
        });
      }
    }
    const nextIndex = startIndex + rows.length;
    const hasMore =
      parsed.data.rowCount === undefined
        ? rows.length === 200
        : nextIndex <= parsed.data.rowCount;
    const cursor = hasMore ? String(nextIndex) : null;
    if (cursor) completeThrough = null;
    return {
      observations,
      cursor,
      completeThrough,
      rangeComplete:
        !cursor &&
        completeThrough !== null &&
        Date.parse(completeThrough) >= input.to.getTime(),
      coverage,
    };
  }
}

const metaRowSchema = z
  .object({
    date_start: z.string(),
    date_stop: z.string(),
    impressions: z.string().optional(),
    spend: z.string().optional(),
    account_currency: z.string().optional(),
    actions: z
      .array(z.object({ action_type: z.string(), value: z.string() }))
      .optional(),
  })
  .passthrough();
const metaResponseSchema = z
  .object({
    data: z.array(metaRowSchema),
    paging: z
      .object({
        cursors: z.object({ after: z.string().optional() }).optional(),
        next: z.string().url().optional(),
      })
      .optional(),
  })
  .passthrough();

/** Meta Marketing API Ad Insights adapter. Reads account ad insights only. */
export class MetaAdsInsightsAdapter implements PerformanceProviderAdapter {
  readonly platform = "meta" as const;
  constructor(private readonly fetcher: typeof fetch = fetch) {}
  capabilities() {
    return { metrics: ["impressions", "spend"], filters: [] };
  }

  async fetchPage(input: ProviderFetchRequest): Promise<ProviderPage> {
    if (
      input.connection.provider !== this.platform ||
      !input.connection.apiVersion ||
      !/^v\d+\.\d+$/.test(input.connection.apiVersion) ||
      !input.connection.reportingTimeZone
    )
      throw new Error("meta_connection_contract_missing");
    assertConnectionIdentity(input.connection);
    const reportingTimeZone = input.connection.reportingTimeZone;
    if (!reportingTimeZone) throw new Error("meta_reporting_time_zone_missing");
    const accountId = input.connection.externalAccountId.startsWith("act_")
      ? input.connection.externalAccountId
      : `act_${input.connection.externalAccountId}`;
    if (!/^act_\d+$/.test(accountId))
      throw new Error("meta_account_id_invalid");
    const url = new URL(
      `https://graph.facebook.com/${input.connection.apiVersion}/${accountId}/insights`,
    );
    const timeRange = JSON.stringify({
      since: calendarDay(input.from, reportingTimeZone),
      until: calendarDay(new Date(input.to.getTime() - 1), reportingTimeZone),
    });
    const parameters: Record<string, string> = {
      level: "account",
      time_increment: "1",
      time_range: timeRange,
      fields: "date_start,date_stop,impressions,spend,account_currency",
      limit: "500",
    };
    if (input.cursor) parameters.after = input.cursor;
    url.search = new URLSearchParams(parameters).toString();
    const response = await this.fetcher(url, {
      method: "GET",
      redirect: "error",
      cache: "no-store",
      signal: input.signal,
      headers: {
        authorization: `Bearer ${input.connection.accessToken}`,
        accept: "application/json",
      },
    });
    const parsed = metaResponseSchema.safeParse(
      await safeResponseJson(response),
    );
    if (!parsed.success) throw new Error("meta_response_contract_invalid");
    const now = new Date().toISOString();
    const observations: ProviderObservation[] = [];
    const coverage: ProviderPage["coverage"] = [];
    for (const row of parsed.data.data) {
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(row.date_start) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(row.date_stop)
      )
        throw new Error("meta_date_invalid");
      const start = accountDayToUtc(
        row.date_start,
        input.connection.reportingTimeZone,
      );
      const nextDay = new Date(
        Date.parse(`${row.date_stop}T00:00:00Z`) + 86400000,
      )
        .toISOString()
        .slice(0, 10);
      const end = accountDayToUtc(nextDay, input.connection.reportingTimeZone);
      const dimensions = {};
      if (row.impressions !== undefined) {
        if (
          !/^(0|[1-9]\d*)$/.test(row.impressions) ||
          BigInt(row.impressions) > BigInt("9223372036854775807")
        )
          throw new Error("meta_impressions_invalid");
        const payload = observation({
          generation: input.generation,
          logicalKey: `meta:${input.connection.externalAccountId}:${row.date_start}:impressions`,
          metric: "impressions",
          definitionVersion: "meta-marketing-insights-account-day-v1",
          intervalStart: start,
          intervalEnd: end,
          kind: "interval",
          value: row.impressions,
          amountMinor: null,
          currency: null,
          dimensions,
          providerAsOf: now,
        });
        observations.push(payload);
        coverage.push({
          metric: "impressions",
          definitionVersion: payload.definitionVersion,
          dimensions,
          start,
          end,
          complete: true,
          baselineAvailable: true,
        });
      }
      if (row.spend !== undefined && row.account_currency) {
        const amountMinor = moneyToMinor(row.spend, row.account_currency);
        const payload = observation({
          generation: input.generation,
          logicalKey: `meta:${input.connection.externalAccountId}:${row.date_start}:spend`,
          metric: "spend",
          definitionVersion: "meta-marketing-insights-account-day-v1",
          intervalStart: start,
          intervalEnd: end,
          kind: "interval",
          value: null,
          amountMinor,
          currency: row.account_currency,
          dimensions,
          providerAsOf: now,
        });
        observations.push(payload);
        coverage.push({
          metric: "spend",
          definitionVersion: payload.definitionVersion,
          dimensions,
          start,
          end,
          complete: true,
          baselineAvailable: true,
        });
      }
    }
    const hasNext = Boolean(parsed.data.paging?.next);
    const cursor = hasNext
      ? (parsed.data.paging?.cursors?.after ?? null)
      : null;
    if (hasNext && !cursor) throw new Error("meta_pagination_cursor_missing");
    const rangeComplete =
      !cursor &&
      ["impressions", "spend"].every((metric) =>
        coversRange(coverage, metric, input.from, input.to),
      );
    const completeThrough = rangeComplete
      ? new Date(
          Math.min(
            input.to.getTime(),
            Math.max(...coverage.map((segment) => Date.parse(segment.end))),
          ),
        ).toISOString()
      : null;
    return {
      observations,
      cursor,
      completeThrough,
      rangeComplete,
      coverage,
    };
  }
}

export const concreteProviderAdapters: readonly PerformanceProviderAdapter[] = [
  new YouTubeAnalyticsAdapter(),
  new MetaAdsInsightsAdapter(),
];

export const providerCatalog = [
  {
    provider: "tiktok",
    configured: false,
    metrics: [],
    filters: [],
    reason: "contract_pending",
  },
  {
    provider: "instagram",
    configured: false,
    metrics: [],
    filters: [],
    reason: "contract_pending",
  },
  {
    provider: "youtube",
    configured: false,
    metrics: ["views", "likes", "comments"],
    filters: ["channel", "day"],
    reason: "source_unavailable",
  },
  {
    provider: "linkedin",
    configured: false,
    metrics: [],
    filters: [],
    reason: "contract_pending",
  },
  {
    provider: "meta",
    configured: false,
    metrics: ["impressions", "spend"],
    filters: ["account", "day"],
    reason: "source_unavailable",
  },
] as const;
