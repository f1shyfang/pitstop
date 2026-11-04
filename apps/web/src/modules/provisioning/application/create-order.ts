import type { AppTx } from "@/lib/db";
import type { ProvisioningRepository } from "./ports";

export type CreateOrderOnAppTxCommand = Omit<
  Parameters<ProvisioningRepository["createOrder"]>[0],
  "transaction"
>;

/**
 * Keeps the route's current Identity-owned transaction as the sole transaction owner. The
 * repository composes Provisioning writes with the Billing supplied-AppTx producer on this tx.
 */
export function createOrderOnAppTx(
  tx: AppTx,
  repository: ProvisioningRepository,
  command: CreateOrderOnAppTxCommand,
) {
  return repository.createOrder({ ...command, transaction: tx });
}
