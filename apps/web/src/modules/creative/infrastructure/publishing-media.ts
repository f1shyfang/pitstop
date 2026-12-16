import "server-only";

import { distributionDisclosurePolicy } from "./distribution-disclosure-policy";
import { createDistributionMediaPort } from "./distribution-media";
import { createR2PrivateMediaStorageFromEnv } from "./media/r2-private-storage";

export { distributionDisclosurePolicy } from "./distribution-disclosure-policy";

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
