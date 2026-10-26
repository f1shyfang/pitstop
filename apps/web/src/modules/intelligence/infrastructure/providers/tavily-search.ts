import { z } from "zod";
import { IntelligenceError } from "../../domain/errors";
import { boundedJson, type ProviderResult, safeHttpUrl } from "./shared";

const responseSchema = z
  .object({
    results: z
      .array(
        z.object({
          title: z.string().max(500),
          url: z.string().max(2048),
          content: z.string().max(10_000),
          id: z.string().optional(),
          published_date: z.string().nullable().optional(),
        }),
      )
      .max(10),
    request_id: z.string().max(256).optional(),
    usage: z
      .object({ credits: z.number().int().positive().max(1000) })
      .optional(),
  })
  .passthrough();
export type TavilyConfig = {
  apiKey?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};
export async function searchSources(
  query: string,
  config: TavilyConfig,
): Promise<ProviderResult> {
  if (!config.apiKey || query.trim().length < 3 || query.length > 500)
    throw new IntelligenceError("unavailable", "tavily_not_configured");
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    config.timeoutMs ?? 15_000,
  );
  try {
    const response = await (config.fetch ?? fetch)(
      "https://api.tavily.com/search",
      {
        method: "POST",
        redirect: "error",
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          query: query.trim(),
          search_depth: "basic",
          max_results: 10,
          include_answer: false,
          include_raw_content: false,
          include_usage: true,
        }),
      },
    );
    const parsed = responseSchema.safeParse(await boundedJson(response));
    if (!parsed.success)
      throw new IntelligenceError("validation", "tavily_invalid_response");
    return {
      provider: "tavily",
      version: "search",
      requestId: parsed.data.request_id,
      ...(parsed.data.request_id && parsed.data.usage
        ? {
            billingUsageReference: parsed.data.request_id,
            billingUsageUnits: String(parsed.data.usage.credits),
          }
        : {}),
      outcome: "succeeded",
      observations: parsed.data.results.map((item) => ({
        title: item.title.trim(),
        url: safeHttpUrl(item.url),
        excerpt: item.content.trim(),
        ...(item.id ? { externalId: item.id } : {}),
        observedAt: null,
        ...(item.published_date
          ? { sourceMetadata: { publishedDate: item.published_date } }
          : {}),
      })),
    };
  } catch (error) {
    if (error instanceof IntelligenceError) throw error;
    throw new IntelligenceError("unavailable", "tavily_transport_error");
  } finally {
    clearTimeout(timer);
  }
}
