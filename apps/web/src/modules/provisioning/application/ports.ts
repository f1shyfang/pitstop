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
  requireActor(): Promise<{
    userId: string;
    clerkUserId: string;
    sessionId: string;
  }>;
  requireWorkspace(
    actor: { userId: string; clerkUserId: string; sessionId: string },
    workspaceId: string,
    required?: "member" | "owner",
  ): Promise<{
    workspaceId: string;
    actor: { userId: string; clerkUserId: string; sessionId: string };
    role: "owner" | "member";
  }>;
  withWorkspaceMutation<T>(
    actor: { userId: string; clerkUserId: string; sessionId: string },
    workspaceId: string,
    required: "member" | "owner",
    run: (
      transaction: unknown,
      context: {
        workspaceId: string;
        actor: { userId: string; clerkUserId: string; sessionId: string };
        role: "owner" | "member";
      },
    ) => Promise<T>,
  ): Promise<T>;
}

export interface PurchasePaymentPort {
  /** True only when authorization can be reserved idempotently in the same AppTx as the order/outbox. */
  supportsAtomicAuthorization: boolean;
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
    transaction?: unknown;
    supplierId?: string;
    platform?: ProvisioningPlatform;
    limit: number;
    cursor?: string;
  }): Promise<CursorPage<ProvisioningOffer>>;
  listOrders(input: {
    transaction?: unknown;
    workspaceId: string;
    limit: number;
    cursor?: string;
  }): Promise<CursorPage<ProvisioningOrder>>;
  listAssignments(input: {
    transaction?: unknown;
    workspaceId: string;
    limit: number;
    cursor?: string;
  }): Promise<CursorPage<ProvisioningAssignment>>;
  getOrder(input: {
    transaction?: unknown;
    workspaceId: string;
    orderId: string;
  }): Promise<ProvisioningOrder | null>;
  createOrder(input: {
    transaction: unknown;
    actor: ActorContext;
    orderId: string;
    operationId: string;
    billingOperationId: string;
    offerId: string;
    offerVersion: number;
    quotedPriceMinor: number;
    currency: string;
    idempotencyKey: string;
    requestHash: string;
    billingAuthorizationRef: string | null;
  }): Promise<{ order: ProvisioningOrder; replayed: boolean }>;
  requestCancellation(input: {
    transaction: unknown;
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
    transaction: unknown;
    actor: ActorContext;
    orderId: string;
    expectedVersion: number;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{ assignment: ProvisioningAssignment; replayed: boolean }>;
  release(input: {
    transaction: unknown;
    actor: ActorContext;
    assignmentId: string;
    expectedVersion: number;
    idempotencyKey: string;
    requestHash: string;
  }): Promise<{ assignment: ProvisioningAssignment; replayed: boolean }>;
}
