import "server-only";

export type DeliveryCode =
  | "provider_accepted"
  | "provider_rejected"
  | "provider_unknown"
  | "lease_expired"
  | "requester_removed"
  | "requester_not_owner"
  | "invitation_inactive"
  | "provider_unconfigured";

export type DeliveryEvent =
  | { action: "delivery_claim"; outcome: "started"; count: 1 }
  | {
      action: "delivery_outcome";
      outcome: "accepted" | "failed" | "unknown" | "cancelled" | "unavailable";
      code: DeliveryCode;
      count: 1;
    }
  | { action: "delivery_queue"; count: number; ageSeconds: number }
  | { action: "delivery_expired_started"; count: number }
  | { action: "delivery_unknown"; count: number }
  | {
      action: "delivery_run";
      outcome: "completed" | "failed";
      code: "ok" | "forbidden" | "unavailable" | "internal";
      durationMs: number;
    };

export type DeliveryEventSink = (event: DeliveryEvent) => unknown;

const codes = new Set<DeliveryCode>([
  "provider_accepted",
  "provider_rejected",
  "provider_unknown",
  "lease_expired",
  "requester_removed",
  "requester_not_owner",
  "invitation_inactive",
  "provider_unconfigured",
]);
const ownKeys = (value: object, expected: string[]) => {
  const keys = Object.keys(value).sort();
  return (
    keys.length === expected.length &&
    keys.every((key, i) => key === expected[i])
  );
};
const integer = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const duration = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export function isDeliveryEvent(value: unknown): value is DeliveryEvent {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const event = value as Record<string, unknown>;
  switch (event.action) {
    case "delivery_claim":
      return (
        ownKeys(event, ["action", "count", "outcome"]) &&
        event.outcome === "started" &&
        event.count === 1
      );
    case "delivery_outcome":
      return (
        ownKeys(event, ["action", "code", "count", "outcome"]) &&
        event.count === 1 &&
        codes.has(event.code as DeliveryCode) &&
        ((event.outcome === "accepted" && event.code === "provider_accepted") ||
          (event.outcome === "failed" && event.code === "provider_rejected") ||
          (event.outcome === "unknown" &&
            (event.code === "provider_unknown" ||
              event.code === "lease_expired")) ||
          (event.outcome === "cancelled" &&
            (event.code === "requester_removed" ||
              event.code === "requester_not_owner" ||
              event.code === "invitation_inactive")) ||
          (event.outcome === "unavailable" &&
            event.code === "provider_unconfigured"))
      );
    case "delivery_queue":
      return (
        ownKeys(event, ["action", "ageSeconds", "count"]) &&
        integer(event.count) &&
        duration(event.ageSeconds)
      );
    case "delivery_expired_started":
    case "delivery_unknown":
      return ownKeys(event, ["action", "count"]) && integer(event.count);
    case "delivery_run":
      return (
        ownKeys(event, ["action", "code", "durationMs", "outcome"]) &&
        duration(event.durationMs) &&
        ((event.outcome === "completed" && event.code === "ok") ||
          (event.outcome === "failed" &&
            ["forbidden", "unavailable", "internal"].includes(
              String(event.code),
            )))
      );
    default:
      return false;
  }
}

function localLog(event: DeliveryEvent): void {
  console.info("identity.delivery", event);
}

/** Emit only a fresh, closed-shape projection. A broken sink never affects delivery. */
export function emitDeliveryEvent(
  value: unknown,
  sink: DeliveryEventSink = localLog,
): void {
  if (!isDeliveryEvent(value)) return;
  const event = { ...value } as DeliveryEvent;
  try {
    const result = sink(event);
    if (
      result &&
      typeof (result as unknown as PromiseLike<unknown>).then === "function"
    ) {
      void Promise.resolve(result).catch(() => undefined);
    }
  } catch {
    // Telemetry is best effort; never log sink exceptions or event input.
  }
}
