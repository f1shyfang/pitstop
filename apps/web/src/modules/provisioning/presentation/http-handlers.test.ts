import { describe, expect, it, vi } from "vitest";
import type { SupplierPort } from "../adapters/supplier";
import type {
  ProvisioningIdentityPort,
  ProvisioningRepository,
  PurchaseAdmissionPort,
} from "../application/ports";
import {
  forbidden,
  ProvisioningError,
  unauthenticated,
} from "../domain/errors";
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
    createOrder: vi.fn(
      async (input: {
        supplierReady: () => boolean;
        purchaseAdmission: PurchaseAdmissionPort;
      }) => {
        if (!input.supplierReady())
          throw new ProvisioningError(
            "provider_unavailable",
            "supplier unavailable",
            503,
          );
        if (!input.purchaseAdmission.supportsAtomicIntent)
          throw new ProvisioningError(
            "billing_unavailable",
            "billing unavailable",
            503,
          );
        return { order, replayed: false };
      },
    ),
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
  const purchaseAdmission: PurchaseAdmissionPort = {
    supportsAtomicIntent: overrides.atomicAuthorization ?? false,
    resolveSupplierPolicyOnAppTx: vi.fn().mockResolvedValue({
      policyVersion: "test-supplier-v1",
      decision: "allowed",
      reason: "test-approved",
    }),
    resolveEntitlementOnAppTx: vi.fn().mockResolvedValue({
      policyVersion: "test-v1",
      decision: "allowed",
      reason: "test-approved",
    }),
    resolveCurrencyOnAppTx: vi.fn().mockResolvedValue({
      policyVersion: "test-currency-v1",
      decision: "allowed",
      reason: "test-approved",
    }),
    reservePurchaseIntentOnAppTx: vi.fn(),
  };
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
      purchaseAdmission,
      repository,
      supplier,
      supplierId: "configured-http",
    }),
    repository,
    identity,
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
    const { handlers, repository } = createHarness({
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
  });

  it("passes new requests to the transaction owner, which rejects unavailable atomic admission", async () => {
    const { handlers, repository } = createHarness({
      supplierConfigured: true,
    });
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
    expect(repository.createOrder).toHaveBeenCalledOnce();
  });

  it("checks supplier readiness within the transaction owner after replay lookup", async () => {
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
    expect(repository.createOrder).toHaveBeenCalledOnce();
  });

  it("replays a committed request before checking current supplier or Billing availability", async () => {
    const { handlers, repository } = createHarness({
      atomicAuthorization: false,
      supplierConfigured: false,
    });
    vi.mocked(repository.createOrder).mockResolvedValue({
      order,
      replayed: true,
    });

    const response = await handlers.createOrder(
      new Request(
        `https://app.example/api/provisioning/${workspaceId}/orders`,
        {
          method: "POST",
          headers: {
            origin: "https://app.example",
            "content-type": "application/json",
            "idempotency-key": "already-committed",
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

    expect(response.status).toBe(200);
    expect((await response.json()).data.replayed).toBe(true);
    expect(repository.createOrder).toHaveBeenCalledOnce();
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
