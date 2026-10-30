import "server-only";
import type { PilotPorts } from "@/modules/billing/application/pilot-ports";
import type { BillingPilotStorageQuota } from "@/modules/billing/application/pilot-storage-quota";
import { createPilotRuntime } from "@/modules/billing/infrastructure/pilot-runtime";
import { createBillingPilotStorageQuota } from "@/modules/billing/infrastructure/pilot-storage-quota";
import { createCreativePilotStorageEvidenceBinding } from "@/modules/creative/infrastructure/media/pilot-storage-evidence";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";

let composition:
  | { pilot: PilotPorts; storageQuota: BillingPilotStorageQuota }
  | undefined;
export function getPilotStorageComposition() {
  if (!composition) {
    const storageQuota = createBillingPilotStorageQuota(
      createCreativePilotStorageEvidenceBinding(),
    );
    composition = {
      storageQuota,
      pilot: createPilotRuntime(
        {},
        { "storage.bytes": createCreativePilotStorageOpeningCollector() },
        {},
        storageQuota,
      ),
    };
  }
  return composition;
}
