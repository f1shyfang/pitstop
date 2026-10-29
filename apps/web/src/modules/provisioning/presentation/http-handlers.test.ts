import { describe, expect, it, vi } from "vitest";
import type { SupplierPort } from "../adapters/supplier";
import type {
  ProvisioningIdentityPort,
  ProvisioningRepository,
  PurchasePaymentPort,
} from "../application/ports";
import { forbidden, unauthenticated } from "../domain/errors";
import type { ActorContext, ProvisioningOrder } from "../domain/model";
import { createProvisioningHttpHandlers } from "./http-handlers";

const workspaceId = "934a1020-6f50-4e80-9d8b-1031116c19e6";
const orderId = "a89e921f-1d50-4b13-a3fa-86723653e59b";
const actor: ActorContext = { actorId: "user-1", workspaceId, role: "owner" };
const order: ProvisioningOrder = {
  id: orderId,
  workspaceId,
  offerId: "d87559be-e67a-4e77-93d7-ddf4b2b50cf6",
  offerVersion: 1,
  quotedPriceMinor: 5000,
  currency: "USD",
  fulfillment: "pending",
  payment: "pending",
  recovery: "clear",
  cancelRequestedAt: null,
  version: 1,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function createHarness(
  overrides: {
    requireActor?: ProvisioningIdentityPort["requireActor"];
    withWorkspaceMutation?: ProvisioningIdentityPort["withWorkspaceMutation"];
    atomicAuthorization?: boolean;
    supplierConfigured?: boolean;
  } = {},
) {
  const repository = {
    listOffers: vi.fn(),
    listOrders: vi.fn().mockResolvedValue({ items: [order], nextCursor: null }),
    listAssignments: vi.fn(),
    getOrder: vi.fn().mockResolvedValue(order),
    getOffer: vi.fn(),
    hasAvailableUnit: vi.fn(),
    synchronizeSupplierOffers: vi.fn(),
    createOrder: vi.fn(),
    requestCancellation: vi.fn(),
    assign: vi.fn(),
    release: vi.fn(),
  } as unknown as ProvisioningRepository;
  const identity: ProvisioningIdentityPort = {
    guardMutation: vi.fn(),
    requireActor:
      overrides.requireActor ??
      vi.fn().mockResolvedValue({
        userId: actor.actorId,
        clerkUserId: "clerk-1",
        sessionId: "session-1",
      }),
    requireWorkspace: vi.fn().mockResolvedValue({
      workspaceId,
      actor: {
        userId: actor.actorId,
        clerkUserId: "clerk-1",
        sessionId: "session-1",
      },
      role: "owner",
    }),
    withWorkspaceMutation:
      overrides.withWorkspaceMutation ??
      vi.fn(async (_user, _workspace, _role, run) =>
        run(
          {},
          {
            workspaceId,
            actor: {
              userId: actor.actorId,
              clerkUserId: "clerk-1",
              sessionId: "session-1",
            },
            role: "owner",
          },
        ),
      ),
  };
  const purchasePayment = {
    supportsAtomicAuthorization: overrides.atomicAuthorization ?? false,
    reservePurchase: vi.fn(),
    cancelOrRefundPurchase: vi.fn(),
    captureVerifiedPurchase: vi.fn(),
    lookupPurchaseOperation: vi.fn(),
    lookupCancellationOperation: vi.fn(),
    lookupCaptureOperation: vi.fn(),
  } as unknown as PurchasePaymentPort;
  const supplier = {
    isConfigured: () => overrides.supplierConfigured ?? false,
    listOffers: vi.fn(),
    submitOrder: vi.fn(),
    cancelOrder: vi.fn(),
    lookup: vi.fn(),
  } as unknown as SupplierPort;
  return {
    handlers: createProvisioningHttpHandlers({
      identity,
      purchasePayment,
      repository,
      supplier,
      supplierId: "configured-http",
    }),
    repository,
    identity,
    purchasePayment,
    supplier,
  };
}

describe("provisioning HTTP boundaries", () => {
  it("rejects unauthenticated reads before touching the repository", async () => {
    const { handlers, repository } = createHarness({
      requireActor: vi.fn().mockRejectedValue(unauthenticated()),
    });
    const response = await handlers.orders(
      new Request(`https://app.example/api/provisioning/${workspaceId}/orders`),
      workspaceId,
    );
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body.error.code).toBe("UNAUTHENTICATED");
    expect(body.error.requestId).toBeTruthy();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(repository.listOrders).not.toHaveBeenCalled();
  });

  it("rejects member mutations inside the shared workspace lock before creating orders", async () => {
    const { handlers, repository, purchasePayment } = createHarness({
      withWorkspaceMutation: vi.fn().mockRejectedValue(forbidden()),
    });
    const response = await handlers.createOrder(
      new Request(
        `https://app.example/api/provisioning/${workspaceId}/orders`,
        {
          method: "POST",
          headers: {
            origin: "https://app.example",
            "content-type": "application/json",
            "idempotency-key": "request-key-1",
          },
          body: JSON.stringify({
            offerId: order.offerId,
            offerVersion: 1,
            quotedPriceMinor: 5000,
            currency: "USD",
            quantity: 1,
          }),
        },
      ),
      workspaceId,
    );

    expect(response.status).toBe(403);
    expect(repository.createOrder).not.toHaveBeenCalled();
    expect(purchasePayment.reservePurchase).not.toHaveBeenCalled();
  });

  it("fails closed before order writes when atomic purchase authorization is unavailable", async () => {
    const { handlers, repository } = createHarness();
    const response = await handlers.createOrder(
      new Request(
        `https://app.example/api/provisioning/${workspaceId}/orders`,
        {
          method: "POST",
          headers: {
            origin: "https://app.example",
            "content-type": "application/json",
            "idempotency-key": "payment-unavailable-1",
          },
          body: JSON.stringify({
            offerId: order.offerId,
            offerVersion: 1,
            quotedPriceMinor: 5000,
            currency: "USD",
            quantity: 1,
          }),
        },
      ),
      workspaceId,
    );

    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("PROVIDER_UNAVAILABLE");
    expect(repository.createOrder).not.toHaveBeenCalled();
  });

  it("fails before order writes when supplier credentials are missing even with payment ready", async () => {
    const { handlers, repository } = createHarness({
      atomicAuthorization: true,
      supplierConfigured: false,
    });
    const response = await handlers.createOrder(
      new Request(
        `https://app.example/api/provisioning/${workspaceId}/orders`,
        {
          method: "POST",
          headers: {
            origin: "https://app.example",
            "content-type": "application/json",
            "idempotency-key": "supplier-unavailable-1",
          },
          body: JSON.stringify({
            offerId: order.offerId,
            offerVersion: 1,
            quotedPriceMinor: 5000,
            currency: "USD",
            quantity: 1,
          }),
        },
      ),
      workspaceId,
    );

    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe("PROVIDER_UNAVAILABLE");
    expect(repository.createOrder).not.toHaveBeenCalled();
  });

  it("redacts workspace and payment references from the order DTO", async () => {
    const { handlers } = createHarness();
    const response = await handlers.order(
      new Request(
        `https://app.example/api/provisioning/${workspaceId}/orders/${orderId}`,
      ),
      workspaceId,
      orderId,
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.id).toBe(orderId);
    expect(body.data.workspaceId).toBeUndefined();
    expect(body.data.billingAuthorizationRef).toBeUndefined();
    expect(body.meta.requestId).toBeTruthy();
  });
});
