import "server-only";
import { createDistributionMediaPort } from "./distribution-media";
import { createR2PrivateMediaStorageFromEnv } from "./media/r2-private-storage";

/** Versioned Creative policy: all verified generation outputs disclose synthetic media. */
export const distributionDisclosurePolicy = {
  revision: 1,
  mandatory: ["synthetic_media"],
} as const;

export function createPublishingMediaPort() {
  const storage = createR2PrivateMediaStorageFromEnv();
  if (!storage) return null;
  return createDistributionMediaPort({
    storage,
    resolveEvidence: async (_tx, data) => ({
      sourceRevision: data.sourceRevision,
      mandatoryDisclosures: distributionDisclosurePolicy.mandatory,
      disclosurePolicyRevision: distributionDisclosurePolicy.revision,
    }),
  });
}
