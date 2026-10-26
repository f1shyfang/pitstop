import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type { PurchaseBinding } from "@/modules/billing/application/purchase-payments";
import { BillingError } from "@/modules/billing/domain/contracts";
import { stableOperationId } from "../application/validation";
import {
  provisioningOperations,
  provisioningOrders,
} from "../infrastructure/schema";

vi.mock("server-only", () => ({}));

const workspaceId = "20000000-0000-4000-8000-000000000001";
const orderId = "30000000-0000-4000-8000-000000000001";
const initiatorUserId = "40000000-0000-4000-8000-000000000001";
const operationId = stableOperationId(`purchase-payment:${orderId}`);
const binding: PurchaseBinding = {
  operationId,
  workspaceId,
  orderId,
  amountMinor: "12500",
  currency: "USD",
};
const order = {
  id: orderId,
  workspaceId,
  creatorActorId: initiatorUserId,
  quotePriceMinor: 12500,
  currency: "USD",
  quoteSnapshot: { priceMinor: 12500, currency: "USD" },
};
const checkout = {
  operationId,
  workspaceId,
  orderId,
  kind: "checkout",
  providerNamespace: "purchase-payment",
};

function makeTx(overrides?: {
  order?: Record<string, unknown> | null;
  checkouts?: ReadonlyArray<Record<string, unknown>>;
  amountMinor?: string;
  currency?: string;
}) {
  const selectCalls: unknown[] = [];
  const tx = {
    select: vi.fn(() => {
      let table: unknown;
      const query = {
        from: (selectedTable: unknown) => {
          table = selectedTable;
          return query;
        },
        where: () => query,
        limit: async (count: number) => {
          selectCalls.push({ table, count });
          if (table === provisioningOrders)
            return overrides?.order === null ? [] : [overrides?.order ?? order];
          if (table === provisioningOperations)
            return overrides?.checkouts ?? [checkout];
          throw new Error("Unexpected table read");
        },
      };
      return query;
    }),
  };
  return { tx: tx as unknown as AppTx, selectCalls, select: tx.select };
}

describe("persisted purchase-order authority", () => {
  let authority: ReturnType<
    typeof import("./purchase-order-authority").createBillingPurchaseOrderAuthority
  >;

  beforeEach(async () => {
    const { createBillingPurchaseOrderAuthority } = await import(
      "./purchase-order-authority"
    );
    authority = createBillingPurchaseOrderAuthority();
  });

  it("returns its tuple from the persisted order and checkout rows", async () => {
    const { tx, selectCalls } = makeTx();

    await expect(
      authority.verifyPersistedOrder(tx, {
        ...binding,
        initiatorUserId,
      }),
    ).resolves.toEqual({
      verified: true,
      operationId,
      workspaceId,
      orderId,
      amountMinor: "12500",
      currency: "USD",
    });
    expect(selectCalls).toHaveLength(2);
    expect(
      selectCalls.map((call) => (call as { count: number }).count),
    ).toEqual([1, 2]);
  });

  it.each([
    [
      "creator",
      {
        order: {
          ...order,
          creatorActorId: "40000000-0000-4000-8000-000000000002",
        },
      },
    ],
    [
      "scalar quote price",
      { order: { ...order, quotePriceMinor: Number.MAX_SAFE_INTEGER + 1 } },
    ],
    [
      "quote snapshot price",
      {
        order: {
          ...order,
          quoteSnapshot: { ...order.quoteSnapshot, priceMinor: "12500" },
        },
      },
    ],
    [
      "quote snapshot currency",
      {
        order: {
          ...order,
          quoteSnapshot: { ...order.quoteSnapshot, currency: "EUR" },
        },
      },
    ],
    ["noncanonical amount", { amountMinor: "012500" }],
    ["changed amount", { amountMinor: "12501" }],
    ["changed currency", { currency: "EUR" }],
    [
      "operation id",
      {
        checkouts: [
          {
            ...checkout,
            operationId: "50000000-0000-4000-8000-000000000001",
          },
        ],
      },
    ],
    [
      "namespace",
      {
        checkouts: [{ ...checkout, providerNamespace: "other" }],
      },
    ],
    ["ambiguous checkout rows", { checkouts: [checkout, checkout] }],
  ] as const)("fails closed for a changed %s", async (_case, override) => {
    const { tx } = makeTx(override);
    await expect(
      authority.verifyPersistedOrder(tx, {
        ...binding,
        ...("amountMinor" in override
          ? { amountMinor: override.amountMinor }
          : {}),
        ...("currency" in override ? { currency: override.currency } : {}),
        initiatorUserId,
      }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError && error.code === "FORBIDDEN",
    );
  });

  it("fails closed when the persisted order is absent", async () => {
    const { tx, select } = makeTx({ order: null });
    await expect(
      authority.verifyPersistedOrder(tx, { ...binding, initiatorUserId }),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof BillingError && error.code === "FORBIDDEN",
    );
    expect(select).toHaveBeenCalledTimes(1);
  });
});
