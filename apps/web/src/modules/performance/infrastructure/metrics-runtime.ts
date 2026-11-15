import "server-only";
import {
  createAdvertisingMetricsOwner,
  createReviewedMetaMetricsVersionPolicy,
} from "@/modules/advertising/infrastructure/metrics-owner";
import { createPublishingMetricsOwner } from "@/modules/publishing/infrastructure/metrics-owner";
import { publishingKeyringFromEnvironment } from "@/modules/publishing/infrastructure/secrets";
import { createMetricsConfigurationStore } from "./metrics-configuration-store";
import { createPerformanceSourceConnectionLookup } from "./source-connection";

export function createDefaultMetricsRuntime() {
  const keyring = publishingKeyringFromEnvironment() ?? {
    getKey: async () => null,
  };
  const metaVersionPolicy = createReviewedMetaMetricsVersionPolicy();
  const publishing = createPublishingMetricsOwner({ keyring });
  const advertising = createAdvertisingMetricsOwner({
    keyring,
    metaVersionPolicy,
  });
  const store = createMetricsConfigurationStore({
    publishing,
    advertising,
    metaVersionPolicy,
  });
  return {
    store,
    publishing,
    advertising,
    connections: createPerformanceSourceConnectionLookup({
      configuration: store.configuration,
      publishing,
      advertising,
      metaVersionPolicy,
    }),
  };
}
