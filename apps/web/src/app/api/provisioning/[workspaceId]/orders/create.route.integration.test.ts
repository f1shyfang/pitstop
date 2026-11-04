import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupplierPort } from "@/modules/provisioning/adapters/supplier";
import type {
  ProvisioningIdentityPort,
  ProvisioningRepository,
  PurchaseAdmissionPort,
} from "@/modules/provisioning/application/ports";
import { ProvisioningError } from "@/modules/provisioning/domain/errors";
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
  const createOrder = vi.fn(
    async (input: {
      supplierReady: () => boolean;
      purchaseAdmission: PurchaseAdmissionPort;
    }) => {
      if (!input.supplierReady())
        throw new ProvisioningError(
          "provider_unavailable",
          "supplier unavailable after replay lookup",
          503,
        );
      return { order: {} as never, replayed: false };
    },
  );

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
    const purchaseAdmission: PurchaseAdmissionPort = {
      supportsAtomicIntent: true,
      resolveSupplierPolicyOnAppTx: vi.fn().mockResolvedValue({
        policyVersion: "test-supplier-v1",
        decision: "allowed",
        reason: "test",
      }),
      resolveEntitlementOnAppTx: vi.fn().mockResolvedValue({
        policyVersion: "test-v1",
        decision: "allowed",
        reason: "test",
      }),
      resolveCurrencyOnAppTx: vi.fn().mockResolvedValue({
        policyVersion: "test-currency-v1",
        decision: "allowed",
        reason: "test",
      }),
      reservePurchaseIntentOnAppTx: vi.fn(),
    };
    const supplier = { isConfigured: () => false } as unknown as SupplierPort;
    boundHandlers.current = createProvisioningHttpHandlers({
      identity,
      purchaseAdmission,
      repository,
      supplier,
      supplierId: "unconfigured",
    });
  });

  it("keeps persisted reads working and performs mutable readiness checks after repository replay lookup", async () => {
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
    expect(createOrder).toHaveBeenCalledOnce();
    expect(listOrders).toHaveBeenCalledOnce();
  });
});
