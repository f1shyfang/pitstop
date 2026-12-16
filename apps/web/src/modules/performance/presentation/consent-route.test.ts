import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GET,
  PUT,
} from "@/app/api/workspaces/[workspaceId]/performance/consent/route";
import { GET as summary } from "@/app/api/workspaces/[workspaceId]/performance/summary/route";
import { IdentityError } from "@/lib/api/errors";

const boundary = vi.hoisted(() => ({
  role: "owner" as "owner" | "member" | "outsider",
  transaction: {
    select: vi.fn(() => ({
      from: () => ({ where: () => ({ limit: async () => [{ version: 7 }] }) }),
    })),
  },
  entitlement: vi.fn(),
  getConsent: vi.fn(),
  readAnalytics: vi.fn(),
  updateConsent: vi.fn(),
  withWorkspaceMutation: vi.fn(),
}));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => ({ userId: "current-owner" }),
}));
vi.mock("@/lib/auth/workspace", () => ({
  withWorkspaceMutation: boundary.withWorkspaceMutation,
}));
vi.mock("../infrastructure/billing-entitlement", () => ({
  performanceBillingEntitlement: boundary.entitlement,
}));
vi.mock("../infrastructure/repository", async (original) => ({
  ...(await original<typeof import("../infrastructure/repository")>()),
  getConsent: boundary.getConsent,
  readAnalytics: boundary.readAnalytics,
  updateConsent: boundary.updateConsent,
}));

const route = { params: Promise.resolve({ workspaceId: "current-workspace" }) };
function request(enabled?: boolean, origin = "https://slowlane.invalid") {
  return new Request(
    "https://slowlane.invalid/api/workspaces/other-workspace/performance/consent",
    {
      method: enabled === undefined ? "GET" : "PUT",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "x-performance-workspace-id": "spoofed-workspace",
      },
      ...(enabled === undefined ? {} : { body: JSON.stringify({ enabled }) }),
    },
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("APP_ORIGIN", "https://slowlane.invalid");
  boundary.role = "owner";
  boundary.withWorkspaceMutation.mockImplementation(
    async (_actor, workspaceId, required, run) => {
      if (
        boundary.role === "outsider" ||
        (required === "owner" && boundary.role !== "owner")
      )
        throw new IdentityError("FORBIDDEN", "Workspace access denied.");
      return run(boundary.transaction, { workspaceId, role: boundary.role });
    },
  );
  boundary.readAnalytics.mockResolvedValue({ totals: [] });
  boundary.getConsent.mockResolvedValue({
    enabled: true,
    generation: "3",
    changedAt: null,
  });
  boundary.updateConsent.mockResolvedValue({
    enabled: false,
    generation: "4",
    changed: true,
  });
});

afterEach(() => vi.unstubAllEnvs());

describe("default Performance consent route privacy recovery", () => {
  it.each(["missing", "denied", "unavailable"])(
    "allows member read and owner disable with %s Billing eligibility",
    async (eligibility) => {
      if (eligibility === "missing")
        boundary.entitlement.mockRejectedValue(
          new IdentityError(
            "PROVIDER_UNAVAILABLE",
            "Billing configuration missing.",
          ),
        );
      else
        boundary.entitlement.mockResolvedValue({
          decision: eligibility,
          policyVersion: null,
        });
      boundary.role = "member";
      const read = await GET(request(), route);
      expect(read.status).toBe(200);
      expect(await read.json()).toMatchObject({
        data: { enabled: true, generation: "3" },
      });
      boundary.role = "owner";
      const disabled = await PUT(request(false), route);
      expect(disabled.status).toBe(200);
      expect(await disabled.json()).toMatchObject({
        data: { enabled: false, generation: "4" },
      });
      expect(disabled.headers.get("cache-control")).toBe("private, no-store");
      expect(boundary.entitlement).not.toHaveBeenCalled();
      expect(boundary.updateConsent).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: "current-owner",
          workspaceId: "current-workspace",
          transaction: boundary.transaction,
          analyticsEntitled: false,
          membershipVersion: 7,
        }),
        false,
      );
    },
  );

  it.each(["missing", "denied", "unavailable"])(
    "allows owner withdrawal independently of read with %s Billing eligibility",
    async (eligibility) => {
      if (eligibility === "missing")
        boundary.entitlement.mockRejectedValue(
          new IdentityError(
            "PROVIDER_UNAVAILABLE",
            "Billing configuration missing.",
          ),
        );
      else
        boundary.entitlement.mockResolvedValue({
          decision: eligibility,
          policyVersion: null,
        });
      const response = await PUT(request(false), route);
      expect(response.status).toBe(200);
      expect(boundary.entitlement).not.toHaveBeenCalled();
      expect(boundary.updateConsent).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: "current-workspace",
          transaction: boundary.transaction,
        }),
        false,
      );
    },
  );

  it.each(["denied", "unavailable", "missing", "operational-error"])(
    "refuses enable for %s eligibility",
    async (eligibility) => {
      if (eligibility === "missing" || eligibility === "operational-error")
        boundary.entitlement.mockRejectedValue(new Error(eligibility));
      else
        boundary.entitlement.mockResolvedValue({
          decision: eligibility,
          policyVersion: null,
        });
      const response = await PUT(request(true), route);
      expect(response.ok).toBe(false);
      expect(boundary.entitlement).toHaveBeenCalledWith(
        expect.objectContaining({
          transaction: boundary.transaction,
          principal: {
            kind: "user",
            context: expect.objectContaining({
              workspaceId: "current-workspace",
            }),
          },
        }),
      );
      expect(boundary.updateConsent).not.toHaveBeenCalled();
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    },
  );

  it.each(["missing", "denied", "unavailable"])(
    "preserves the default analytics gate for %s eligibility",
    async (eligibility) => {
      if (eligibility === "missing")
        boundary.entitlement.mockRejectedValue(
          new IdentityError(
            "PROVIDER_UNAVAILABLE",
            "Billing configuration missing.",
          ),
        );
      else
        boundary.entitlement.mockResolvedValue({
          decision: eligibility,
          policyVersion: null,
        });
      const response = await summary(request(), route);
      expect(response.status).toBe(eligibility === "missing" ? 503 : 402);
      expect(boundary.entitlement).toHaveBeenCalledOnce();
      expect(boundary.readAnalytics).not.toHaveBeenCalled();
    },
  );

  it("permits enable only after actual Billing approves the same transaction", async () => {
    boundary.entitlement.mockResolvedValue({
      decision: "allowed",
      policyVersion: "actual-policy",
    });
    const response = await PUT(request(true), route);
    expect(response.status).toBe(200);
    expect(boundary.updateConsent).toHaveBeenCalledWith(
      expect.objectContaining({
        analyticsEntitled: true,
        entitlementVersion: "actual-policy",
        transaction: boundary.transaction,
      }),
      true,
    );
  });

  it.each(["member", "outsider"] as const)(
    "rejects %s disabling consent",
    async (role) => {
      boundary.role = role;
      const response = await PUT(request(false), route);
      expect(response.status).toBe(403);
      expect(boundary.updateConsent).not.toHaveBeenCalled();
    },
  );

  it("rejects outsider reads", async () => {
    boundary.role = "outsider";
    expect((await GET(request(), route)).status).toBe(403);
    expect(boundary.getConsent).not.toHaveBeenCalled();
  });

  it("keeps CSRF protection on owner disables", async () => {
    expect(
      (await PUT(request(false, "https://outside.invalid"), route)).status,
    ).toBe(403);
    expect(boundary.withWorkspaceMutation).not.toHaveBeenCalled();
    expect(boundary.updateConsent).not.toHaveBeenCalled();
  });
});
