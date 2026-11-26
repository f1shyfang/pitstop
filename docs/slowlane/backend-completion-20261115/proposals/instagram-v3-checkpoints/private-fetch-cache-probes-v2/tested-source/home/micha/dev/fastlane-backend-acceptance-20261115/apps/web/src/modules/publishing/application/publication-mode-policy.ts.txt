import type { Capability } from "../contracts";

export function gateInboxCapability(capability: Capability): Capability {
  return capability.mode === "tiktok_inbox" && capability.available
    ? { ...capability, available: false, reason: "unsupported" }
    : capability;
}
