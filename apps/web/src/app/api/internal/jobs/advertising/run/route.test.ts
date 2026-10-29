import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  capability: { purpose: "advertising.jobs.run" },
  requireCapability: vi.fn(),
  runBatch: vi.fn(),
}));

vi.mock("@/lib/jobs/service", () => ({
  requireServiceCapability: mocks.requireCapability,
}));
vi.mock("@/modules/advertising/application/server-composition", () => ({
  runAdvertisingJobBatch: mocks.runBatch,
}));

import { POST } from "./route";

describe("internal advertising job route", () => {
  beforeEach(() => {
    mocks.requireCapability.mockReset().mockReturnValue(mocks.capability);
    mocks.runBatch
      .mockReset()
      .mockResolvedValue({ candidates: 0, remaining: false });
  });

  it("requires the advertising job capability and forwards bounded controls only", async () => {
    const response = await POST(
      new Request("http://localhost/api/internal/jobs/advertising/run", {
        method: "POST",
        headers: {
          authorization: "Bearer test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ limit: 2, budgetMs: 5000 }),
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.requireCapability).toHaveBeenCalledWith(
      expect.any(Request),
      "advertising.jobs.run",
    );
    expect(mocks.runBatch).toHaveBeenCalledWith(mocks.capability, {
      limit: 2,
      budgetMs: 5000,
    });
  });

  it("rejects caller-selected tenant or actor identifiers", async () => {
    const response = await POST(
      new Request("http://localhost/api/internal/jobs/advertising/run", {
        method: "POST",
        headers: {
          authorization: "Bearer test-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          workspaceId: "attacker-workspace",
          initiatorUserId: "attacker",
        }),
      }),
    );
    expect(response.status).toBe(400);
    expect(mocks.runBatch).not.toHaveBeenCalled();
  });
});
