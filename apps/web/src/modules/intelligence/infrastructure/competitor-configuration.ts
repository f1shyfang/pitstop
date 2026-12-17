import "server-only";
import { createHash } from "node:crypto";
import type { ResearchConfig } from "../application/research";
import type { MetaConfig } from "./providers/meta-ad-library";
import { readResearchPrerequisites } from "./research-prerequisites";

/** Server-only. Rights to Meta observations and the reviewed handling policy
 * are independent of public-source search and private-claim sharing. */
export function readCompetitorConfiguration() {
  const { keyring, erasureConfigured, digestReady, workerReady } =
    readResearchPrerequisites();
  const policy = process.env.INTELLIGENCE_COMPETITOR_POLICY_SHA256;
  const policyReady = Boolean(policy && /^[0-9a-f]{64}$/u.test(policy));
  const accessToken = process.env.META_AD_LIBRARY_ACCESS_TOKEN?.trim();
  const apiVersion = process.env.META_AD_LIBRARY_API_VERSION;
  const countries = (process.env.META_AD_LIBRARY_COUNTRIES ?? "")
    .split(",")
    .map((country) => country.trim().toUpperCase());
  const rightsConfirmed =
    process.env.META_AD_LIBRARY_RIGHTS_CONFIRMED === "true";
  const meta: MetaConfig = {
    accessToken,
    apiVersion,
    countries,
    rightsConfirmed,
  };
  const metaReady = Boolean(
    accessToken &&
      apiVersion &&
      /^v\d+\.\d+$/u.test(apiVersion) &&
      rightsConfirmed &&
      countries.length <= 256 &&
      countries.every((country) => /^[A-Z]{2}$/u.test(country)) &&
      new Set(countries).size === countries.length,
  );
  const config: ResearchConfig = {
    metaReady,
    tavilyReady: false,
    analysisReady: false,
    workerReady,
    privacyReady: policyReady && erasureConfigured,
    maxCompetitors: 10,
  };
  const unavailableReasons = [
    ...(!keyring ? ["research_keyring_unavailable"] : []),
    ...(!erasureConfigured ? ["erasure_keyring_unavailable"] : []),
    ...(!digestReady ? ["research_digest_unavailable"] : []),
    ...(!metaReady ? ["meta_research_not_configured"] : []),
    ...(!workerReady ? ["durable_worker_not_configured"] : []),
    ...(!policyReady ? ["competitor_policy_not_configured"] : []),
  ];
  const revision = createHash("sha256")
    .update(
      JSON.stringify({
        protocol: "pilot-competitor-ads/v1",
        provider: "meta_ad_library",
        apiVersion: apiVersion ?? null,
        countries,
        rightsConfirmed,
        mapping: "page-id-v1",
        policy: policyReady ? policy : null,
      }),
    )
    .digest("hex");
  return {
    config,
    keyring,
    meta,
    revision,
    ready: unavailableReasons.length === 0,
    unavailableReasons,
  };
}
