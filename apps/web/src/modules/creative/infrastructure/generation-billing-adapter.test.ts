import { describe, expect, it, vi } from "vitest";
import { GenerationUnavailableError } from "../application/generation-jobs";
import type { CreativeTransaction } from "../domain/contracts";
import { createGenerationBillingAdapter } from "./generation-billing-adapter";

const workspaceId = "60000000-0000-4000-8000-000000000001";
const actorId = "60000000-0000-4000-8000-000000000002";

function fixture() {
  const actor = { userId: actorId } as never;
  const billingQuote = vi.fn(
    async (
      _tx: unknown,
      _principal: unknown,
      _input: { action: string; inputs: Record<string, unknown> },
    ) => ({
      quoteId: "80000000-0000-4000-8000-000000000001",
      units: "configured-units",
      catalogVersion: "approved-catalog",
      expiresAt: "2027-01-01T00:00:00.000Z",
    }),
  );
  const billingReserve = vi.fn(
    async (
      _tx: unknown,
      _principal: unknown,
      _input: {
        action: string;
        quoteId: string;
        inputs: Record<string, unknown>;
        idempotencyKey: string;
      },
    ) => ({
      operationId: "90000000-0000-4000-8000-000000000001",
      state: "reserved",
      units: "configured-units",
      replay: false,
    }),
  );
  const billing = {
    generation: { quote: billingQuote, reserve: billingReserve },
  } as never;
  const tx = {
    appTx: { tx: true },
    workspaceContext: {
      workspaceId,
      actor,
      role: "member",
    },
  } as unknown as CreativeTransaction;
  return {
    adapter: createGenerationBillingAdapter(billing),
    billingQuote,
    billingReserve,
    tx,
    actor,
  };
}

describe("generation Billing adapter", () => {
  it("uses the actual member transaction and only the public configured-action quote port", async () => {
    const { adapter, billingQuote, tx, actor } = fixture();
    const result = await adapter.quote({
      tx,
      workspaceId,
      actorId,
      operation: "image",
      inputHash: "a".repeat(64),
      snapshot: { prompt: "snapshot stays in Creative" },
      capabilityVersion: "model-version",
    });
    expect(result).toEqual({
      quoteId: "80000000-0000-4000-8000-000000000001",
      price: { units: "configured-units", catalogVersion: "approved-catalog" },
      expiresAt: new Date("2027-01-01T00:00:00.000Z"),
    });
    expect(billingQuote).toHaveBeenCalledWith(
      tx.appTx,
      { kind: "identity", actor, workspaceId },
      {
        action: "creative.static",
        inputs: {
          inputHash: "a".repeat(64),
          capabilityVersion: "model-version",
          operation: "image",
        },
      },
    );
  });

  it("fails closed when the transaction actor or workspace does not match", async () => {
    const { adapter, billingQuote, tx } = fixture();
    await expect(
      adapter.quote({
        tx,
        workspaceId,
        actorId: "60000000-0000-4000-8000-000000000099",
        operation: "image",
        inputHash: "a".repeat(64),
        snapshot: {},
        capabilityVersion: "v1",
      }),
    ).rejects.toBeInstanceOf(GenerationUnavailableError);
    expect(billingQuote).not.toHaveBeenCalled();
  });

  it("uses registered action names and rejects unsupported operations", async () => {
    const { adapter, billingQuote, tx } = fixture();
    await adapter.quote({
      tx,
      workspaceId,
      actorId,
      operation: "video",
      inputHash: "b".repeat(64),
      snapshot: {},
      capabilityVersion: "v2",
    });
    expect(billingQuote.mock.calls[0]?.[2].action).toBe("creative.video");
    await expect(
      adapter.quote({
        tx,
        workspaceId,
        actorId,
        operation: "persona_training",
        inputHash: "c".repeat(64),
        snapshot: {},
        capabilityVersion: "v2",
      }),
    ).rejects.toBeInstanceOf(GenerationUnavailableError);
    expect(billingQuote).toHaveBeenCalledTimes(1);
  });

  it("keeps reservation and settlement unavailable until runner evidence is wired", async () => {
    const { adapter } = fixture();
    await expect(
      adapter.reserve({
        workspaceId,
        actorId,
        quoteId: "q",
        idempotencyKey: "reservation-idempotency",
      }),
    ).rejects.toBeInstanceOf(GenerationUnavailableError);
  });

  it("reserves the persisted quote through Billing on the same member transaction", async () => {
    const { adapter, billingReserve, tx, actor } = fixture();
    const result = await adapter.reserveForApproval!({
      tx,
      workspaceId,
      actorId,
      operation: "image",
      inputHash: "d".repeat(64),
      capabilityVersion: "approved-version",
      billingQuoteId: "80000000-0000-4000-8000-000000000055",
      idempotencyKey: `creative:approval:${"e".repeat(64)}`,
    });
    expect(result).toEqual({
      status: "reserved",
      reservationId: "90000000-0000-4000-8000-000000000001",
    });
    expect(billingReserve).toHaveBeenCalledWith(
      tx.appTx,
      { kind: "identity", actor, workspaceId },
      {
        action: "creative.static",
        quoteId: "80000000-0000-4000-8000-000000000055",
        inputs: {
          inputHash: "d".repeat(64),
          capabilityVersion: "approved-version",
          operation: "image",
        },
        idempotencyKey: `creative:approval:${"e".repeat(64)}`,
      },
    );
  });
});
