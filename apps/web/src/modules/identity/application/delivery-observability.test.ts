import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  deliverySnapshotEvents,
  sampleDeliveryQueueWithDb,
} from "./delivery-observability";

describe("delivery aggregate contract", () => {
  const priorToken = process.env.INTERNAL_JOB_TOKEN;
  const priorScopes = process.env.INTERNAL_JOB_SCOPES;
  afterEach(() => {
    if (priorToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
    else process.env.INTERNAL_JOB_TOKEN = priorToken;
    if (priorScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
    else process.env.INTERNAL_JOB_SCOPES = priorScopes;
  });

  it("normalizes an empty queue to zero age and emits only the aggregate projection", () => {
    const events = deliverySnapshotEvents({
      sampledAt: new Date("2026-11-05T00:00:00.000Z"),
      queuedCount: 0,
      oldestQueuedAgeSeconds: 9_999,
      expiredStartedCount: 2,
      unknownCount: 3,
    });
    expect(events).toEqual([
      { action: "delivery_queue", count: 0, ageSeconds: 0 },
      { action: "delivery_expired_started", count: 2 },
      { action: "delivery_unknown", count: 3 },
    ]);
  });

  it("rejects wrong, forged, and newly disabled capabilities before any query", async () => {
    process.env.INTERNAL_JOB_TOKEN = "identity-aggregate-test-token-0123456789";
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run,billing.jobs.run";
    const select = vi.fn();
    const fakeDb = { select } as unknown as AppDb;
    const identity = serviceCapabilityForCli("identity.jobs.run");
    const wrong = serviceCapabilityForCli("billing.jobs.run");
    const forged = { purpose: "identity.jobs.run" } as never;
    await expect(
      sampleDeliveryQueueWithDb(fakeDb, wrong),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      sampleDeliveryQueueWithDb(fakeDb, forged),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    process.env.INTERNAL_JOB_SCOPES = "billing.jobs.run";
    await expect(
      sampleDeliveryQueueWithDb(fakeDb, identity),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(select).not.toHaveBeenCalled();
  });
});
