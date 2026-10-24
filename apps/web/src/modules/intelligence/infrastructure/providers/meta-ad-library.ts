import { z } from "zod";
import { IntelligenceError } from "../../domain/errors";
import { boundedJson, type ProviderResult, safeHttpUrl } from "./shared";

const responseSchema = z
  .object({
    data: z
      .array(
        z
          .object({
            id: z.string().min(1).max(256),
            ad_snapshot_url: z.string().max(2048),
            ad_creative_bodies: z.array(z.string().max(10_000)).optional(),
            ad_delivery_start_time: z.string().optional(),
          })
          .passthrough(),
      )
      .max(100),
    paging: z
      .object({ next: z.string().optional(), cursors: z.unknown().optional() })
      .optional(),
  })
  .passthrough();
export type MetaConfig = {
  accessToken?: string;
  apiVersion?: string;
  countries?: string[];
  rightsConfirmed?: boolean;
  fetch?: typeof fetch;
  timeoutMs?: number;
};
export async function readCompetitorAds(
  metaPageId: string | null,
  config: MetaConfig,
): Promise<ProviderResult> {
  if (
    !config.accessToken ||
    !config.apiVersion ||
    !/^v\d+\.\d+$/u.test(config.apiVersion) ||
    !config.rightsConfirmed ||
    !config.countries?.length ||
    !metaPageId ||
    !/^\d{1,32}$/u.test(metaPageId)
  )
    throw new IntelligenceError("unavailable", "meta_research_not_configured");
  const url = new URL(
    `https://graph.facebook.com/${config.apiVersion}/ads_archive`,
  );
  url.searchParams.set("search_page_ids", metaPageId);
  url.searchParams.set(
    "ad_reached_countries",
    JSON.stringify(config.countries),
  );
  url.searchParams.set(
    "fields",
    "id,ad_snapshot_url,ad_creative_bodies,ad_delivery_start_time",
  );
  url.searchParams.set("limit", "100");
  url.searchParams.set("access_token", config.accessToken);
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    config.timeoutMs ?? 15_000,
  );
  try {
    const response = await (config.fetch ?? fetch)(url, {
      method: "GET",
      redirect: "error",
      signal: controller.signal,
    });
    const parsed = responseSchema.safeParse(await boundedJson(response));
    if (!parsed.success)
      throw new IntelligenceError("validation", "meta_invalid_response");
    return {
      provider: "meta_ad_library",
      version: config.apiVersion,
      outcome: parsed.data.paging?.next ? "partial" : "succeeded",
      observations: parsed.data.data.map((ad) => ({
        title: "Meta Ad Library observation",
        url: safeHttpUrl(ad.ad_snapshot_url),
        excerpt: ad.ad_creative_bodies?.[0]?.trim() ?? "",
        externalId: ad.id,
        observedAt: null,
        ...(ad.ad_delivery_start_time
          ? {
              sourceMetadata: {
                adDeliveryStartTime: ad.ad_delivery_start_time,
              },
            }
          : {}),
      })),
    };
  } catch (error) {
    if (error instanceof IntelligenceError) throw error;
    throw new IntelligenceError("unavailable", "meta_transport_error");
  } finally {
    clearTimeout(timer);
  }
}
