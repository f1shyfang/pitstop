import type { PurchaseAdmissionPort } from "../application/ports";

type PurchaseAdmissionPolicy = Pick<
  PurchaseAdmissionPort,
  | "resolveSupplierPolicyOnAppTx"
  | "resolveEntitlementOnAppTx"
  | "resolveCurrencyOnAppTx"
>;

/**
 * New admissions stay closed until Billing and Provisioning bind the approved supplier,
 * entitlement, and currency registries. Committed idempotency replays do not consult these.
 */
export function unavailablePurchaseAdmissionPolicy(): PurchaseAdmissionPolicy {
  return {
    resolveSupplierPolicyOnAppTx: async () => ({
      policyVersion: "provisioning-supplier/unconfigured-v1",
      decision: "unavailable",
      reason: "approved_supplier_mapping_missing",
    }),
    resolveEntitlementOnAppTx: async () => ({
      policyVersion: "provisioning-purchase/unconfigured-v1",
      decision: "unavailable",
      reason: "approved_purchase_entitlement_mapping_missing",
    }),
    resolveCurrencyOnAppTx: async () => ({
      policyVersion: "billing-currency/unconfigured-v1",
      decision: "unavailable",
      reason: "approved_purchase_currency_registry_missing",
    }),
  };
}
