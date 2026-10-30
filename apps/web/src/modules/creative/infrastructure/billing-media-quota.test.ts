import type { AppTx } from "@/lib/db";
import type { MediaQuotaReservation } from "@/modules/billing/application/media-quota";
import type { BillingConsumerPrincipal } from "@/modules/billing/infrastructure/consumer-runtime";
import type {
  MediaQuotaCall,
  TransactionalMediaUploadQuotaPort,
} from "../application/media-quota-ports";
import { describe, expect, it, vi } from "vitest";
import { createBillingMediaQuotaPort } from "./billing-media-quota";

const workspaceId = "f9f59582-93d0-4c91-8640-f59260ef91f4";
const actorId = "12510fa6-1cfb-4d3e-97db-c2ca565f0106";
const reservationId = "786e15e7-c89d-4c4b-8a94-4571f76a1b66";
const reservationKey = "creative:upload:786e15e7-c89d-4c4b-8a94-4571f76a1b66";

function makeCall(): MediaQuotaCall {
  return {
    tx: { execute: vi.fn() } as unknown as AppTx,
    principal: {
      kind: "identity",
      actor: {
        userId: actorId,
        clerkUserId: "clerk-test-user",
        sessionId: "clerk-test-session",
      },
      workspaceId,
    } as unknown as BillingConsumerPrincipal,
  };
}

function makeReservation(
  overrides: Partial<MediaQuotaReservation> = {},
): MediaQuotaReservation {
  return {
    id: reservationId,
    workspaceId,
    actorId,
    uploadId: reservationKey,
    reservationKey,
    requestedBytes: "64",
    actualBytes: null,
    deletedBytes: null,
    state: "held",
    ...overrides,
  };
}

function makeControlledBilling() {
  const reserve = vi.fn(async () => ({ id: reservationId }));
  const commit = vi.fn(async () => undefined);
  const release = vi.fn(async () => undefined);
  const lookup = vi.fn<
    (
      tx: AppTx,
      principal: BillingConsumerPrincipal,
      id: string,
    ) => Promise<MediaQuotaReservation | null>
  >(async () => makeReservation());

  return { reserve, commit, release, lookup };
}

describe("Billing media quota adapter", () => {
  it("passes the exact caller AppTx and authorized principal to each Billing method", async () => {
    const call = makeCall();
    const billing = makeControlledBilling();
    const port: TransactionalMediaUploadQuotaPort =
      createBillingMediaQuotaPort(billing);

    await expect(
      port.reserve({ call, bytes: 64, reservationKey }),
    ).resolves.toEqual({ id: reservationId });
    await port.commit({ call, reservationId, actualBytes: 61 });
    await port.release({ call, reservationId });

    expect(billing.reserve).toHaveBeenCalledWith(call.tx, call.principal, {
      bytes: 64,
      reservationKey,
    });
    expect(billing.commit).toHaveBeenCalledWith(
      call.tx,
      call.principal,
      reservationId,
      61,
    );
    expect(billing.release).toHaveBeenCalledWith(
      call.tx,
      call.principal,
      reservationId,
    );
  });

  it("rejects inexact mutation byte counts before calling Billing", async () => {
    const call = makeCall();
    const billing = makeControlledBilling();
    const port = createBillingMediaQuotaPort(billing);

    await expect(
      port.reserve({ call, bytes: 1.5, reservationKey }),
    ).rejects.toThrow("valid exact integer");
    await expect(
      port.commit({ call, reservationId, actualBytes: -1 }),
    ).rejects.toThrow("valid exact integer");
    expect(billing.reserve).not.toHaveBeenCalled();
    expect(billing.commit).not.toHaveBeenCalled();
  });

  it("maps scoped Billing lookup results to safe Creative states", async () => {
    const call = makeCall();
    const billing = makeControlledBilling();
    const port = createBillingMediaQuotaPort(billing);

    await expect(port.lookup({ call, reservationId })).resolves.toEqual({
      state: "held",
    });
    billing.lookup.mockResolvedValueOnce(
      makeReservation({ state: "committed", actualBytes: "61" }),
    );
    await expect(port.lookup({ call, reservationId })).resolves.toEqual({
      state: "committed",
      actualBytes: "61",
    });
    billing.lookup.mockResolvedValueOnce(
      makeReservation({ state: "deleted", actualBytes: "61" }),
    );
    await expect(port.lookup({ call, reservationId })).resolves.toEqual({
      state: "deleted",
      actualBytes: "61",
    });
    billing.lookup.mockResolvedValueOnce(null);
    await expect(port.lookup({ call, reservationId })).resolves.toEqual({
      state: "absent",
    });
    billing.lookup.mockResolvedValueOnce(
      makeReservation({ workspaceId: "cae2cbf6-25aa-40df-a7e4-022aadce6872" }),
    );
    await expect(port.lookup({ call, reservationId })).resolves.toEqual({
      state: "unknown",
    });
  });

  it("turns Billing lookup failures and malformed results into unknown", async () => {
    const call = makeCall();
    const billing = makeControlledBilling();
    const port = createBillingMediaQuotaPort(billing);

    billing.lookup.mockRejectedValueOnce(new Error("private database detail"));
    await expect(port.lookup({ call, reservationId })).resolves.toEqual({
      state: "unknown",
    });
    billing.lookup.mockResolvedValueOnce(
      makeReservation({ actualBytes: "not-a-byte-count" }),
    );
    await expect(port.lookup({ call, reservationId })).resolves.toEqual({
      state: "unknown",
    });
    billing.lookup.mockResolvedValueOnce(makeReservation({ id: actorId }));
    await expect(port.lookup({ call, reservationId })).resolves.toEqual({
      state: "unknown",
    });
  });

  it("preserves Billing mutation failures so the owning transaction can roll back", async () => {
    const call = makeCall();
    const billing = makeControlledBilling();
    const port = createBillingMediaQuotaPort(billing);
    const failure = new Error("billing mutation failed");
    billing.reserve.mockRejectedValueOnce(failure);

    await expect(
      port.reserve({ call, bytes: 64, reservationKey }),
    ).rejects.toBe(failure);
  });
});
