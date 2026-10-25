import "server-only";
import { registerAuditActions } from "@/lib/audit";

registerAuditActions("performance", {
  "attribution.consent_changed": {
    targetType: "attribution_consent",
    metadata: { enabled: { kind: "boolean" } },
  },
  "decision.transitioned": {
    targetType: "performance_decision",
    metadata: { to: { kind: "enum", values: ["dismissed", "handed_off"] } },
  },
});
