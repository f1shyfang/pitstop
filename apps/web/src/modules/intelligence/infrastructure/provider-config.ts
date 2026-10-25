import { createHash } from "node:crypto";
import type { ResearchType } from "../application/research";

/** Stable, non-secret configuration fingerprint persisted at acceptance. */
export function researchProviderConfigRevision(type: ResearchType): string {
  const config =
    type === "competitor_ads"
      ? {
          provider: "meta_ad_library",
          apiVersion: process.env.META_AD_LIBRARY_API_VERSION ?? null,
          countries: (process.env.META_AD_LIBRARY_COUNTRIES ?? "")
            .split(",")
            .map((country) => country.trim().toUpperCase())
            .filter(Boolean)
            .sort(),
          rightsConfirmed:
            process.env.META_AD_LIBRARY_RIGHTS_CONFIRMED === "true",
          mapping: "page-id-v1",
        }
      : type === "customer_sources" || type === "trend_sources"
        ? {
            provider: "tavily",
            endpoint: "https://api.tavily.com/search",
            depth: "basic",
            maxResults: 10,
            sourceMapping: "v1",
          }
        : { provider: "analysis", revision: "unconfigured" };
  return createHash("sha256").update(JSON.stringify(config)).digest("hex");
}
