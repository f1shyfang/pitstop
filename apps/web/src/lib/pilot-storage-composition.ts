import "server-only";
import { getAdvertisingPilotCapacityBinding } from "@/modules/advertising/infrastructure/pilot-capacity-composition";
import type { PilotPorts } from "@/modules/billing/application/pilot-ports";
import type { BillingPilotStorageQuota } from "@/modules/billing/application/pilot-storage-quota";
import { createPilotRuntime } from "@/modules/billing/infrastructure/pilot-runtime";
import { createBillingPilotStorageQuota } from "@/modules/billing/infrastructure/pilot-storage-quota";
import { createCreativePilotStorageEvidenceBinding } from "@/modules/creative/infrastructure/media/pilot-storage-evidence";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import { createIntelligencePilotCapacityCollector } from "@/modules/intelligence/infrastructure/pilot-capacity-evidence";
import intelligenceCapacitySource from "@/modules/intelligence/infrastructure/pilot-capacity-source.json";
import { createPilotCompetitorRecoverySource } from "@/modules/intelligence/infrastructure/pilot-competitor-recovery-source";
import recoverySource from "@/modules/intelligence/infrastructure/pilot-competitor-recovery-source.json";

import { createPlanningPilotCampaignOpeningCollector } from "@/modules/planning/infrastructure/pilot-campaign-opening";
import planningOpeningSource from "@/modules/planning/infrastructure/pilot-campaign-opening-source.json";
import { createPilotPublishingConnectionOpeningCollector } from "@/modules/publishing/infrastructure/pilot-connection-opening";
import publishingOpeningSource from "@/modules/publishing/infrastructure/pilot-connection-opening-source.json";

let composition:
  | { pilot: PilotPorts; storageQuota: BillingPilotStorageQuota }
  | undefined;
export function getPilotStorageComposition() {
  if (!composition) {
    const advertising = getAdvertisingPilotCapacityBinding();
    const storageQuota = createBillingPilotStorageQuota(
      createCreativePilotStorageEvidenceBinding(),
    );
    composition = {
      storageQuota,
      pilot: createPilotRuntime(
        {},
        {
          "advertising.campaigns": advertising.collector,
          "intelligence.competitors": createIntelligencePilotCapacityCollector(
            intelligenceCapacitySource.sha256,
          ),
          "planning.campaigns": createPlanningPilotCampaignOpeningCollector(
            planningOpeningSource.sha256,
          ),
          "storage.bytes": createCreativePilotStorageOpeningCollector(),
          "publishing.connections":
            createPilotPublishingConnectionOpeningCollector(
              publishingOpeningSource.sha256,
            ),
        },
        {},
        storageQuota,
        createPilotCompetitorRecoverySource(recoverySource.sha256),
        [
          ...advertising
            .readDefaultProducerBindings()
            .map(({ meter }) => meter),
          "planning.campaigns",
        ],
      ),
    };
  }
  return composition;
}
