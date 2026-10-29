import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupplierPort } from "@/modules/provisioning/adapters/supplier";
import type {
  ProvisioningIdentityPort,
  ProvisioningRepository,
  PurchasePaymentPort,
} from "@/modules/provisioning/application/ports";
import { createProvisioningHttpHandlers } from "@/modules/provisioning/presentation/http-handlers";
import { GET, POST } from "./route";

const workspaceId = "934a1020-6f50-4e80-9d8b-1031116c19e6";
const actor = {
  userId: "6a8c8190-45f8-4dd6-9485-8261357ddbe9",
  clerkUserId: "clerk-owner",
  sessionId: "session-1",
};
const { boundHandlers, requireActor, withWorkspaceMutation } = vi.hoisted(
  () => ({
    boundHandlers: { current: null as unknown },
    requireActor: vi.fn(),
    withWorkspaceMutation: vi.fn(),
  }),
);

vi.mock("@/lib/auth/actor", () => ({
  requireActor: (...args: unknown[]) => requireActor(...args),
}));
vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspace: vi.fn(),
  withWorkspaceMutation: (...args: unknown[]) => withWorkspaceMutation(...args),
}));
vi.mock("@/lib/db", () => ({ getDb: () => ({}) }));
vi.mock("@/modules/provisioning/presentation/runtime", async (loadActual) => {
  const actual =
    await loadActual<
      typeof import("@/modules/provisioning/presentation/runtime")
    >();
  return { ...actual, getProvisioningHandlers: () => boundHandlers.current };
});

describe("bound create route supplier gate", () => {
  const listOrders = vi.fn();
  const createOrder = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    requireActor.mockResolvedValue(actor);
    withWorkspaceMutation.mockImplementation(
      (_actor, _workspaceId, _role, callback) =>
        callback(
          { transactionId: "workspace-tx" },
          {
            workspaceId,
            actor,
            role: "owner",
          },
        ),
    );
    listOrders.mockResolvedValue({
      items: [{ id: "persisted-order" }],
      nextCursor: null,
    });
    const identity: ProvisioningIdentityPort = {
      guardMutation: vi.fn(),
      requireActor: () => requireActor(),
      requireWorkspace: vi.fn(),
      withWorkspaceMutation: (who, id, role, callback) =>
        withWorkspaceMutation(who, id, role, callback),
    };
    const repository = {
      listOrders,
      createOrder,
    } as unknown as ProvisioningRepository;
    const purchasePayment = {
      supportsAtomicAuthorization: true,
      reservePurchase: vi.fn(),
    } as unknown as PurchasePaymentPort;
    const supplier = { isConfigured: () => false } as unknown as SupplierPort;
    boundHandlers.current = createProvisioningHttpHandlers({
      identity,
      purchasePayment,
      repository,
      supplier,
      supplierId: "unconfigured",
    });
  });

  it("keeps persisted reads working and rejects create before order writes", async () => {
    const read = await GET(
      new Request(`https://app.example/api/provisioning/${workspaceId}/orders`),
      { params: Promise.resolve({ workspaceId }) },
    );
    expect(read.status).toBe(200);
    expect((await read.json()).data.items).toEqual([{ id: "persisted-order" }]);
    expect(listOrders).toHaveBeenCalledOnce();

    const response = await POST(
      new Request(
        `https://app.example/api/provisioning/${workspaceId}/orders`,
        {
          method: "POST",
          headers: {
            origin: "https://app.example",
            "content-type": "application/json",
            "idempotency-key": "bound-supplier-missing",
          },
          body: JSON.stringify({
            offerId: "bbbd89f4-81bc-4ff8-a765-7bafdf22af88",
            offerVersion: 1,
            quotedPriceMinor: 5000,
            currency: "USD",
            quantity: 1,
          }),
        },
      ),
      { params: Promise.resolve({ workspaceId }) },
    );
    const body = await response.json();
    expect(response.status).toBe(503);
    expect(body.error.code).toBe("PROVIDER_UNAVAILABLE");
    expect(createOrder).not.toHaveBeenCalled();
    expect(listOrders).toHaveBeenCalledOnce();
  });
});
