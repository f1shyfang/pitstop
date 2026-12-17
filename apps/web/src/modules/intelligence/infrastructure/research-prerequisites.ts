import "server-only";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { parseErasureKeyring } from "../application/erasure";
import {
  parseResearchKeyring,
  type ResearchKeyring,
} from "../application/pilot-research-keyring";

export function readResearchPrerequisites() {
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
  const digestSecret = process.env.INTELLIGENCE_IDEMPOTENCY_HMAC_KEY;
  const digestReady = Boolean(digestSecret && digestSecret.length >= 32);
  let serviceReady = false;
  try {
    serviceCapabilityForCli("intelligence.jobs.run");
    serviceReady = true;
  } catch {}
  const workerReady =
    process.env.INTELLIGENCE_RUNNER_ENABLED === "true" &&
    serviceReady &&
    digestReady;
  return { keyring, erasureConfigured, digestSecret, digestReady, workerReady };
}
