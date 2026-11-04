import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import type {
  PurchaseBinding,
  PurchaseOrderAuthority,
} from "@/modules/billing/application/purchase-payments";
import type {
  ActorContext,
  CursorPage,
  ProvisioningAssignment,
  ProvisioningOffer,
  ProvisioningOrder,
  ProvisioningPlatform,
} from "../domain/model";

export interface ProvisioningIdentityPort {
  guardMutation(request: Request): void;
  requireActor(): Promise<Actor>;
  requireWorkspace(
    actor: Actor,
    workspaceId: string,
    required?: "member" | "owner",
  ): Promise<{
    workspaceId: string;
    actor: { userId: string; clerkUserId: string; sessionId: string };
    role: "owner" | "member";
  }>;
  withWorkspaceMutation<T>(
    actor: Actor,
    workspaceId: string,
    required: "member" | "owner",
    run: (
      transaction: AppTx,
      context: {
        workspaceId: string;
        actor: Actor;
        role: "owner" | "member";
      },
    ) => Promise<T>,
  ): Promise<T>;
}

export interface PurchasePaymentPort {
  reservePurchase(input: {
    workspaceId: string;
    initiatorUserId: string;
    orderId: string;
    amountMinor: number;
    currency: string;
    operationId: string;
  }): Promise<
    | {
        status: "authorized";
        authorizationRef: string;
        expiresAt: string;
        evidenceRef: string;
      }
    | { status: "rejected"; evidenceRef: string }
    | { status: "pending"; evidenceRef: string }
    | { status: "unknown" }
  >;
  cancelOrRefundPurchase(input: {
    workspaceId: string;
    initiatorUserId: string;
    orderId: string;
    operationId: string;
    authorizationRef: string | null;
  }): Promise<{
    status: "confirmed" | "unknown";
    paymentState: "failed" | "refunded";
    evidenceRef?: string;
  }>;
  lookupPurchaseOperation(input: {
    workspaceId: string;
    initiatorUserId: string;
    orderId: string;
    operationId: string;
  }): ReturnType<PurchasePaymentPort["reservePurchase"]>;
  lookupCancellationOperation(input: {
    workspaceId: string;
    initiatorUserId: string;
    orderId: string;
    operationId: string;
  }): ReturnType<PurchasePaymentPort["cancelOrRefundPurchase"]>;
  captureVerifiedPurchase(input: {
    workspaceId: string;
    initiatorUserId: string;
    orderId: string;
    amountMinor: number;
    currency: string;
    authorizationRef: string;
    operationId: string;
    supplierEvidenceId: string;
  }): Promise<{ status: "confirmed" | "unknown"; evidenceRef?: string }>;
  lookupCaptureOperation(input: {
    workspaceId: string;
    initiatorUserId: string;
    orderId: string;
    operationId: string;
  }): ReturnType<PurchasePaymentPort["captureVerifiedPurchase"]>;
}

/** Explicit, versioned policy result. Missing policy is unavailable, never implicitly allowed. */
export type PurchaseAdmissionEntitlement = {
  policyVersion: string;
  decision: "allowed" | "denied" | "unavailable";
  reason: string;
};

/**
 * Billing-owned purchase admission boundary. The resolver and intent writer receive the exact
 * owner AppTx used for Provisioning rows; the production resolver remains unavailable until an
 * approved purchase-plan mapping is bound.
 */
export interface PurchaseAdmissionPort {
  supportsAtomicIntent: boolean;
  resolveSupplierPolicyOnAppTx(
    tx: AppTx,
    supplierId: string,
  ): Promise<PurchaseAdmissionEntitlement>;
  resolveEntitlementOnAppTx(
    tx: AppTx,
    scope: { workspaceId: string; actorId: string },
  ): Promise<PurchaseAdmissionEntitlement>;
  resolveCurrencyOnAppTx(
    tx: AppTx,
    currency: string,
  ): Promise<PurchaseAdmissionEntitlement>;
  reservePurchaseIntentOnAppTx(input: {
    tx: AppTx;
    actor: Actor;
    binding: PurchaseBinding;
    orderAuthority: PurchaseOrderAuthority;
  }): Promise<unknown>;
}

export interface ProvisioningRepository {
  getOffer(input: { offerId: string }): Promise<ProvisioningOffer | null>;
  hasAvailableUnit(input: { platform: ProvisioningPlatform }): Promise<boolean>;
  synchronizeSupplierOffers(input: {
    supplierId: string;
    offers: Array<
      Omit<ProvisioningOffer, "id"> & {
        externalOfferId: string;
        sourceEvidenceRef: string;
      }
    >;
  }): Promise<ProvisioningOffer[]>;
  listOffers(input: {
    transaction?: AppTx;
    supplierId?: string;
    platform?: ProvisioningPlatform;
    limit: number;
    cursor?: string;
  }): Promise<CursorPage<ProvisioningOffer>>;
  listOrders(input: {
    transaction?: AppTx;
    workspaceId: string;
    limit: number;
    cursor?: string;
  }): Promise<CursorPage<ProvisioningOrder>>;
  listAssignments(input: {
    transaction?: AppTx;
    workspaceId: string;
    limit: number;
    cursor?: string;
  }): Promise<CursorPage<ProvisioningAssignment>>;
  getOrder(input: {
    transaction?: AppTx;
    workspaceId: string;
    orderId: string;
  }): Promise<ProvisioningOrder | null>;
  createOrder(input: {
    transaction: AppTx;
    actor: ActorContext;
    identityActor: Actor;
    orderId: string;
    operationId: string;
    billingOperationId: string;
    offerId: string;
    offerVersion: number;
    quotedPriceMinor: number;
    currency: string;
    idempotencyKey: string;
    requestHash: string;
    supplierReady: () => boolean;
    supplierId: string;
    purchaseAdmission: PurchaseAdmissionPort;
  }): Promise<{ order: ProvisioningOrder; replayed: boolean }>;
  requestCancellation(input: {
    transaction: AppTx;
    actor: ActorContext;
    operationId: string;
    orderId: string;
    expectedVersion: number;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{
    order: ProvisioningOrder;
    operationId: string;
    authorizationRef: string | null;
    dispatched: boolean;
    replayed: boolean;
  }>;
  assign(input: {
    transaction: AppTx;
    actor: ActorContext;
    orderId: string;
    expectedVersion: number;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{ assignment: ProvisioningAssignment; replayed: boolean }>;
  release(input: {
    transaction: AppTx;
    actor: ActorContext;
    assignmentId: string;
    expectedVersion: number;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{ assignment: ProvisioningAssignment; replayed: boolean }>;
}
