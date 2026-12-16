import "server-only";
import { createHash } from "node:crypto";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { parseErasureKeyring } from "../application/erasure";
import {
  parseResearchKeyring,
  type ResearchKeyring,
} from "../application/pilot-research-keyring";
import type { ResearchConfig } from "../application/research";
import { researchProviderConfigRevision } from "./provider-config";

export type PublicSourceType = "customer_sources" | "trend_sources";

/** Deployment records approval of public-source licensing, retention and backup
 * restore suppression here. A digest identifies the reviewed policy; this code
 * neither supplies that policy nor approves it. Private-claim sharing is separate. */
export function readPublicSourceConfiguration(type: PublicSourceType) {
  let keyring: ResearchKeyring | null = null;
  try {
    keyring = parseResearchKeyring(
      process.env.INTELLIGENCE_RESEARCH_HMAC_KEYRING,
    );
  } catch {}
  let erasureConfigured = false;
  try {
    parseErasureKeyring(process.env.INTELLIGENCE_ERASURE_HMAC_KEYRING);
    erasureConfigured = true;
  } catch {}
  const policy = process.env.INTELLIGENCE_PUBLIC_SOURCE_POLICY_SHA256;
  const policyReady = Boolean(policy && /^[0-9a-f]{64}$/u.test(policy));
  const digestSecret = process.env.INTELLIGENCE_IDEMPOTENCY_HMAC_KEY;
  const digestReady = Boolean(digestSecret && digestSecret.length >= 32);
  let serviceReady = false;
  try {
    serviceCapabilityForCli("intelligence.jobs.run");
    serviceReady = true;
  } catch {}
  const config: ResearchConfig = {
    metaReady: false,
    tavilyReady: Boolean(process.env.TAVILY_API_KEY?.trim()),
    analysisReady: false,
    workerReady:
      process.env.INTELLIGENCE_RUNNER_ENABLED === "true" &&
      serviceReady &&
      digestReady,
    privacyReady: policyReady,
    maxCompetitors: 10,
  };
  const unavailableReasons = [
    ...(!keyring ? ["research_keyring_unavailable"] : []),
    ...(!erasureConfigured ? ["erasure_keyring_unavailable"] : []),
    ...(!digestReady ? ["research_digest_unavailable"] : []),
    ...(!config.tavilyReady ? ["tavily_not_configured"] : []),
    ...(!config.workerReady ? ["durable_worker_not_configured"] : []),
    ...(!policyReady ? ["public_source_policy_not_configured"] : []),
  ];
  return {
    config,
    keyring,
    digestSecret,
    unavailableReasons,
    ready: unavailableReasons.length === 0,
    revision: createHash("sha256")
      .update(
        JSON.stringify({
          protocol: "pilot-public-source/v1",
          provider: researchProviderConfigRevision(type),
          policy: policyReady ? policy : null,
        }),
      )
      .digest("hex"),
  };
}
