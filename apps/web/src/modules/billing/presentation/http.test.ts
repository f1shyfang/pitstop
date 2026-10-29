import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BillingError,
  type BillingSummaryReadResult,
} from "../domain/contracts";
import type { BillingHttpBindings } from "./http";
import { configureBillingHttp, readBilling } from "./http";

const workspaceId = "20000000-0000-4000-8000-000000000001";

function bindings(
  overrides: Partial<BillingHttpBindings> = {},
): BillingHttpBindings {
  const configured: BillingSummaryReadResult = {
    availability: { state: "configured" },
    scope: "workspace",
    plan: null,
    credits: null,
    capabilities: [],
    asOf: "2026-10-26T00:00:00.000Z",
  };
  return {
    requireActor: vi.fn(async () => ({
      userId: "10000000-0000-4000-8000-000000000001",
    })),
    resolveWorkspace: vi.fn(async () => ({
      actorId: "10000000-0000-4000-8000-000000000001",
      workspaceId,
      role: "owner" as const,
      membershipVersion: "membership-v1",
      ownershipVersion: "10000000-0000-4000-8000-000000000001",
    })),
    workspaceSummary: vi.fn(async () => configured),
    guardMutation: vi.fn(),
    summary: vi.fn(async () => configured),
    catalog: vi.fn(async () => ({})),
    usage: vi.fn(async () => ({})),
    ledger: vi.fn(async () => ({})),
    quotes: vi.fn(async () => ({})),
    reservations: vi.fn(async () => ({})),
    checkout: vi.fn(async () => ({})),
    feedback: vi.fn(async () => ({})),
    referralSummary: vi.fn(async () => ({})),
    ...overrides,
  };
}

afterEach(() => configureBillingHttp(bindings()));

describe("Billing HTTP summary transport", () => {
  it("uses the dedicated summary binding and preserves the private success envelope", async () => {
    const runtime = bindings();
    configureBillingHttp(runtime);
    const response = await readBilling(
      new Request(`https://app.test/api/billing/${workspaceId}/summary`),
      workspaceId,
      "summary",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-request-id")).toBeNull();
    expect(runtime.workspaceSummary).toHaveBeenCalledOnce();
    expect(runtime.resolveWorkspace).not.toHaveBeenCalled();
    expect(await response.json()).toEqual({
      data: expect.objectContaining({ availability: { state: "configured" } }),
      meta: { requestId: expect.any(String) },
    });
  });

  it("keeps UUID validation ahead of the summary binding", async () => {
    const runtime = bindings();
    configureBillingHttp(runtime);
    const response = await readBilling(
      new Request("https://app.test/api/billing/invalid/summary"),
      "invalid",
      "summary",
    );
    expect(response.status).toBe(400);
    expect(runtime.workspaceSummary).not.toHaveBeenCalled();
  });

  it("preserves genuine configuration and unknown failures", async () => {
    const reconciliation = bindings({
      workspaceSummary: vi.fn(async () => {
        throw new BillingError(
          "CONFIGURATION_UNAVAILABLE",
          "Billing funding link requires owner reconciliation.",
          true,
        );
      }),
    });
    configureBillingHttp(reconciliation);
    const unavailable = await readBilling(
      new Request(`https://app.test/api/billing/${workspaceId}/summary`),
      workspaceId,
      "summary",
    );
    expect(unavailable.status).toBe(503);
    expect((await unavailable.json()).error.code).toBe(
      "CONFIGURATION_UNAVAILABLE",
    );

    const unknown = bindings({
      workspaceSummary: vi.fn(async () => {
        throw new Error("database connection lost");
      }),
    });
    configureBillingHttp(unknown);
    const failed = await readBilling(
      new Request(`https://app.test/api/billing/${workspaceId}/summary`),
      workspaceId,
      "summary",
    );
    expect(failed.status).toBe(500);
    expect((await failed.json()).error.code).toBe("INTERNAL_ERROR");
  });
});
