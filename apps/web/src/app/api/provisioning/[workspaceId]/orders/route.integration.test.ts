import { beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import { GET } from "./route";

const workspaceId = "934a1020-6f50-4e80-9d8b-1031116c19e6";
const actor = {
  userId: "6a8c8190-45f8-4dd6-9485-8261357ddbe9",
  clerkUserId: "clerk-owner",
  sessionId: "session-1",
};
const { listOrders, requireActor, withWorkspaceMutation } = vi.hoisted(() => ({
  listOrders: vi.fn(),
  requireActor: vi.fn(),
  withWorkspaceMutation: vi.fn(),
}));

vi.mock("@/lib/auth/actor", () => ({
  requireActor: (...args: unknown[]) => requireActor(...args),
}));
vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspace: vi.fn(),
  withWorkspaceMutation: (...args: unknown[]) => withWorkspaceMutation(...args),
}));
vi.mock("@/lib/db", () => ({ getDb: () => ({}) }));
vi.mock(
  "@/modules/provisioning/infrastructure/drizzle-provisioning-repository",
  () => ({
    createDrizzleProvisioningRepository: () => ({ listOrders }),
    createDrizzleProvisioningRunnerStore: vi.fn(),
  }),
);
vi.mock("@/modules/provisioning/adapters/supplier", () => ({
  supplierFromEnvironment: () => ({ listOffers: vi.fn() }),
}));

describe("bound provisioning orders route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.PROVISIONING_SUPPLIER_ID = "supplier-configured";
    requireActor.mockResolvedValue(actor);
    withWorkspaceMutation.mockImplementation(
      (_actor, _workspaceId, _role, callback) =>
        callback({}, { workspaceId, actor, role: "owner" }),
    );
    listOrders.mockResolvedValue({ items: [], nextCursor: null });
  });

  it("uses the shared actor/workspace services and the current workspace UUID", async () => {
    const response = await GET(
      new Request(`https://app.example/api/provisioning/${workspaceId}/orders`),
      { params: Promise.resolve({ workspaceId }) },
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual({ items: [], nextCursor: null });
    expect(body.meta.requestId).toBeTruthy();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(requireActor).toHaveBeenCalledOnce();
    expect(withWorkspaceMutation).toHaveBeenCalledWith(
      actor,
      workspaceId,
      "member",
      expect.any(Function),
    );
    expect(listOrders).toHaveBeenCalledWith({
      transaction: {},
      workspaceId,
      limit: 25,
      cursor: undefined,
    });
  });

  it("maps an unauthenticated shared actor failure to the canonical failure envelope", async () => {
    requireActor.mockRejectedValueOnce(
      new IdentityError("UNAUTHENTICATED", "Sign in to continue."),
    );
    const response = await GET(
      new Request(`https://app.example/api/provisioning/${workspaceId}/orders`),
      { params: Promise.resolve({ workspaceId }) },
    );
    const body = await response.json();

    expect(response.status).toBe(401);
    expect(body.error.code).toBe("UNAUTHENTICATED");
    expect(body.error.requestId).toBeTruthy();
    expect(withWorkspaceMutation).not.toHaveBeenCalled();
  });
});
