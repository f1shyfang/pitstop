import "server-only";
import { and, eq } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type {
  PurchaseBinding,
  PurchaseOrderAuthority,
} from "@/modules/billing/application/purchase-payments";
import { BillingError } from "@/modules/billing/domain/contracts";
import { stableOperationId } from "../application/validation";
import {
  provisioningOperations,
  provisioningOrders,
} from "../infrastructure/schema";

function rejectUnprovenOrder(): never {
  throw new BillingError(
    "FORBIDDEN",
    "Purchase binding does not match a persisted Provisioning order",
  );
}

function isQuoteSnapshot(
  value: unknown,
  orderPriceMinor: number,
  orderCurrency: string,
): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const snapshot = value as Record<string, unknown>;
  return (
    typeof snapshot.priceMinor === "number" &&
    Number.isSafeInteger(snapshot.priceMinor) &&
    snapshot.priceMinor > 0 &&
    snapshot.priceMinor === orderPriceMinor &&
    snapshot.currency === orderCurrency
  );
}

/**
 * Verifies the immutable purchase tuple from persisted Provisioning rows on the caller's
 * transaction. It does not open a transaction, lock rows, write data, or contact a provider.
 */
export function createBillingPurchaseOrderAuthority(): PurchaseOrderAuthority {
  return {
    async verifyPersistedOrder(
      tx: AppTx,
      input: PurchaseBinding & { initiatorUserId: string },
    ) {
      const [order] = await tx
        .select({
          id: provisioningOrders.id,
          workspaceId: provisioningOrders.workspaceId,
          creatorActorId: provisioningOrders.creatorActorId,
          quotePriceMinor: provisioningOrders.quotePriceMinor,
          currency: provisioningOrders.currency,
          quoteSnapshot: provisioningOrders.quoteSnapshot,
        })
        .from(provisioningOrders)
        .where(
          and(
            eq(provisioningOrders.id, input.orderId),
            eq(provisioningOrders.workspaceId, input.workspaceId),
          ),
        )
        .limit(1);

      if (
        !order ||
        order.id !== input.orderId ||
        order.workspaceId !== input.workspaceId ||
        !input.initiatorUserId ||
        order.creatorActorId !== input.initiatorUserId ||
        typeof order.quotePriceMinor !== "number" ||
        !Number.isSafeInteger(order.quotePriceMinor) ||
        order.quotePriceMinor <= 0 ||
        typeof order.currency !== "string" ||
        !/^[A-Z]{3}$/.test(order.currency) ||
        !isQuoteSnapshot(
          order.quoteSnapshot,
          order.quotePriceMinor,
          order.currency,
        ) ||
        typeof input.amountMinor !== "string" ||
        !/^([1-9][0-9]*)$/.test(input.amountMinor) ||
        input.amountMinor !== order.quotePriceMinor.toString() ||
        input.currency !== order.currency
      )
        return rejectUnprovenOrder();

      const checkoutOperations = await tx
        .select({
          operationId: provisioningOperations.operationId,
          workspaceId: provisioningOperations.workspaceId,
          orderId: provisioningOperations.orderId,
          kind: provisioningOperations.kind,
          providerNamespace: provisioningOperations.providerNamespace,
        })
        .from(provisioningOperations)
        .where(
          and(
            eq(provisioningOperations.workspaceId, order.workspaceId),
            eq(provisioningOperations.orderId, order.id),
            eq(provisioningOperations.kind, "checkout"),
            eq(provisioningOperations.providerNamespace, "purchase-payment"),
          ),
        )
        .limit(2);
      const checkout = checkoutOperations[0];
      const expectedOperationId = stableOperationId(
        `purchase-payment:${order.id}`,
      );
      if (
        checkoutOperations.length !== 1 ||
        !checkout ||
        checkout.operationId !== input.operationId ||
        checkout.operationId !== expectedOperationId ||
        checkout.workspaceId !== order.workspaceId ||
        checkout.orderId !== order.id ||
        checkout.kind !== "checkout" ||
        checkout.providerNamespace !== "purchase-payment"
      )
        return rejectUnprovenOrder();

      return {
        verified: true as const,
        operationId: checkout.operationId,
        workspaceId: order.workspaceId,
        orderId: order.id,
        amountMinor: order.quotePriceMinor.toString(),
        currency: order.currency,
      };
    },
  };
}
