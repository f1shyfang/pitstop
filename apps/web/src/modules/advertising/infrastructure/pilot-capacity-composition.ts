import "server-only";
import {
  archiveAdvertisingCampaignWithPilotInTransaction,
  createAdvertisingCampaignWithPilotInTransaction,
} from "./pilot-campaign-lifecycle";
import { createAdvertisingPilotCapacityCollector } from "./pilot-capacity-evidence";
import source from "./pilot-capacity-source.json";

let binding: ReturnType<typeof build> | undefined;
function build() {
  const collector = createAdvertisingPilotCapacityCollector(source.sha256);
  const lifecycle = Object.freeze({
    createInTransaction: createAdvertisingCampaignWithPilotInTransaction,
    archiveInTransaction: archiveAdvertisingCampaignWithPilotInTransaction,
  });
  // Metadata only: the local ten-campaign producer is wired. This is never
  // grant/quota/account/provider/approval/funding or dispatch authority.
  const report = Object.freeze({
    meter: "advertising.campaigns",
    producer: "advertising",
    wiring: Object.freeze({
      state: "bound",
      protocol: "advertising-pilot-owner-v1",
    }),
    readiness: Object.freeze({ state: "ready" }),
  });
  return Object.freeze({
    collector,
    lifecycle,
    readDefaultProducerBindings: () => Object.freeze([report]),
  });
}
/** Same concrete default bundle is used by actual domain commands and by the
 * shared enrollment collector/report composition. No caller-supplied registry,
 * fake verifier, optional effect callbacks or alternate database are accepted. */
export function getAdvertisingPilotCapacityBinding() {
  binding ??= build();
  return binding;
}
