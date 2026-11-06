import { describe, expect, it, vi } from "vitest";
import {
  type DeliveryEvent,
  emitDeliveryEvent,
  isDeliveryEvent,
} from "./observability";

describe("Identity delivery observability", () => {
  it("accepts only the closed, correctly paired event contract", () => {
    const valid: DeliveryEvent[] = [
      { action: "delivery_claim", outcome: "started", count: 1 },
      {
        action: "delivery_outcome",
        outcome: "accepted",
        code: "provider_accepted",
        count: 1,
      },
      { action: "delivery_queue", count: 0, ageSeconds: 0 },
      { action: "delivery_expired_started", count: 1 },
      { action: "delivery_unknown", count: 1 },
      {
        action: "delivery_run",
        outcome: "failed",
        code: "internal",
        durationMs: 0,
      },
    ];
    for (const event of valid) expect(isDeliveryEvent(event)).toBe(true);
    expect(
      isDeliveryEvent({
        action: "delivery_outcome",
        outcome: "accepted",
        code: "lease_expired",
        count: 1,
      }),
    ).toBe(false);
    expect(
      isDeliveryEvent({ action: "delivery_queue", count: -1, ageSeconds: 0 }),
    ).toBe(false);
    expect(
      isDeliveryEvent({
        action: "delivery_run",
        outcome: "completed",
        code: "forbidden",
        durationMs: 1,
      }),
    ).toBe(false);
    expect(isDeliveryEvent({ ...valid[0], invitationId: "pii-canary" })).toBe(
      false,
    );
  });

  it("projects a fresh safe object and isolates synchronous or asynchronous sink failures", async () => {
    const event = {
      action: "delivery_queue",
      count: 2,
      ageSeconds: 7,
    } as const;
    const seen: unknown[] = [];
    emitDeliveryEvent(event, (value) => {
      seen.push(value);
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).not.toBe(event);
    emitDeliveryEvent(event, () => {
      throw new Error("email-canary token-canary");
    });
    const reject = vi.fn(() =>
      Promise.reject(new Error("provider-body-canary")),
    );
    emitDeliveryEvent(event, reject);
    await Promise.resolve();
    await Promise.resolve();
    expect(reject).toHaveBeenCalledOnce();
  });

  it("never forwards unsafe caller fields or error text to the local sink", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      emitDeliveryEvent({
        action: "delivery_unknown",
        count: 1,
        error: "email-canary bearer-canary provider-body-canary",
      });
      expect(info).not.toHaveBeenCalled();
      emitDeliveryEvent({ action: "delivery_unknown", count: 1 });
      expect(info).toHaveBeenCalledWith("identity.delivery", {
        action: "delivery_unknown",
        count: 1,
      });
      expect(JSON.stringify(info.mock.calls)).not.toMatch(/canary/);
    } finally {
      info.mockRestore();
    }
  });
});
