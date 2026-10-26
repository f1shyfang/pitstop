import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { BillingError } from "../domain/contracts";
import {
  type PurchaseBinding,
  type PurchaseOrderAuthority,
  reservePurchaseIntentOnAppTx,
} from "./purchase-payments";

const binding: PurchaseBinding = {
  operationId: "10000000-0000-4000-8000-000000000001",
  workspaceId: "20000000-0000-4000-8000-000000000001",
  orderId: "30000000-0000-4000-8000-000000000001",
  amountMinor: "12500",
  currency: "USD",
};
const actor = { userId: "40000000-0000-4000-8000-000000000001" };
const ownerContext = {
  actorId: actor.userId,
  workspaceId: binding.workspaceId,
  role: "owner" as const,
};
const row = {
  id: "50000000-0000-4000-8000-000000000001",
  operation_id: binding.operationId,
  workspace_id: binding.workspaceId,
  initiator_user_id: actor.userId,
  order_id: binding.orderId,
  amount_minor: binding.amountMinor,
  currency: binding.currency,
  state: "pending",
  paid_minor: "0",
  authorized_minor: "0",
  authorization_expires_at: null,
  refunded_minor: "0",
  evidence_version: 1,
  provider: "stripe",
  provider_payment_id: null,
  updated_at: "2026-10-26T00:00:00.000Z",
};
const identity = {
  resolveAuthorizedContext: vi.fn(async (tx: AppTx) => {
    expect(tx).toBe(transaction);
    return ownerContext;
  }),
};
const orderAuthority: PurchaseOrderAuthority = {
  verifyPersistedOrder: vi.fn(async (tx, input) => {
    expect(tx).toBe(transaction);
    expect(input.initiatorUserId).toBe(actor.userId);
    return { ...input, verified: true as const };
  }),
};
const transaction = { execute: vi.fn() } as unknown as AppTx;

describe("same-AppTx purchase intent reservation", () => {
  it("persists the immutable intent and Billing outbox on the caller transaction", async () => {
    const execute = vi.mocked(transaction.execute);
    execute
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([
        { id: row.id, operation_id: row.operation_id },
      ] as never)
      .mockResolvedValueOnce([] as never);

    const result = await reservePurchaseIntentOnAppTx({
      tx: transaction,
      identity,
      actor,
      workspaceId: binding.workspaceId,
      binding,
      orderAuthority,
    });

    expect(result).toMatchObject({
      ...binding,
      initiatorUserId: actor.userId,
      evidenceId: row.id,
      state: "pending",
      replay: false,
    });
    expect(identity.resolveAuthorizedContext).toHaveBeenCalledTimes(1);
    expect(orderAuthority.verifyPersistedOrder).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it("replays an exact existing operation and rejects a changed immutable binding", async () => {
    const execute = vi.mocked(transaction.execute);
    execute.mockResolvedValueOnce([row] as never);
    await expect(
      reservePurchaseIntentOnAppTx({
        tx: transaction,
        identity,
        actor,
        workspaceId: binding.workspaceId,
        binding,
        orderAuthority,
      }),
    ).resolves.toMatchObject({ replay: true, evidenceId: row.id });

    execute.mockResolvedValueOnce([{ ...row, amount_minor: "12501" }] as never);
    await expect(
      reservePurchaseIntentOnAppTx({
        tx: transaction,
        identity,
        actor,
        workspaceId: binding.workspaceId,
        binding,
        orderAuthority,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError && error.code === "IDEMPOTENCY_CONFLICT",
    );
  });

  it("fails before persistence when owner authority or order evidence is unavailable", async () => {
    const execute = vi.mocked(transaction.execute);
    execute.mockClear();
    await expect(
      reservePurchaseIntentOnAppTx({
        tx: transaction,
        identity: {
          resolveAuthorizedContext: async () => ({
            ...ownerContext,
            role: "member" as const,
          }),
        },
        actor,
        workspaceId: binding.workspaceId,
        binding,
        orderAuthority,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError && error.code === "FORBIDDEN",
    );
    expect(execute).not.toHaveBeenCalled();
  });
});
