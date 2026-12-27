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
  "decision.reconciled": { targetType: "performance_decision", metadata: {} },
  "decision.resumed": {
    targetType: "performance_decision",
    metadata: { replayed: { kind: "boolean" } },
  },
  "conversion.imported": {
    targetType: "performance_source",
    metadata: { accepted: { kind: "integer", min: 0, max: 100 } },
  },
  "touchpoint.imported": {
    targetType: "performance_source",
    metadata: { accepted: { kind: "integer", min: 0, max: 100 } },
  },
  "adjustment.imported": {
    targetType: "performance_source",
    metadata: { accepted: { kind: "integer", min: 0, max: 100 } },
  },
});
