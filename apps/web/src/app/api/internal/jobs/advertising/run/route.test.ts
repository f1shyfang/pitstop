import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  capability: { purpose: "advertising.jobs.run" },
  requireCapability: vi.fn(),
  runBatch: vi.fn(),
  runStop: vi.fn(),
}));

vi.mock("@/lib/jobs/service", () => ({
  requireServiceCapability: mocks.requireCapability,
}));
vi.mock("@/modules/advertising/application/server-composition", () => ({
  runAdvertisingJobBatch: mocks.runBatch,
}));

vi.mock("@/modules/advertising/infrastructure/remote-stop-runtime", () => ({
  configuredRemoteAdvertisingStopRuntime: () => ({ run: mocks.runStop }),
}));

import { POST } from "./route";

describe("internal advertising job route", () => {
  beforeEach(() => {
    mocks.requireCapability.mockReset().mockReturnValue(mocks.capability);
    mocks.runStop
      .mockReset()
      .mockResolvedValue({ processed: true, remotePauseConfirmed: false });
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
  it("forwards only a stored stop identifier with the actual Advertising capability", async () => {
    const stopId = "11111111-1111-4111-8111-111111111111";
    const response = await POST(
      new Request("http://localhost/api/internal/jobs/advertising/run", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stopId, budgetMs: 5000, readOnly: true }),
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.runStop).toHaveBeenCalledWith(mocks.capability, stopId, {
      budgetMs: 5000,
      readOnly: true,
    });
    expect(mocks.runBatch).not.toHaveBeenCalled();
  });
  it("rejects mixed stop/batch and caller-selected tenant envelopes", async () => {
    for (const extra of [
      { limit: 2 },
      { workspaceId: "11111111-1111-4111-8111-111111111111" },
      { initiatorUserId: "attacker" },
    ]) {
      const response = await POST(
        new Request("http://localhost/api/internal/jobs/advertising/run", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            stopId: "11111111-1111-4111-8111-111111111111",
            ...extra,
          }),
        }),
      );
      expect(response.status).toBe(400);
    }
    expect(mocks.runStop).not.toHaveBeenCalled();
    expect(mocks.runBatch).not.toHaveBeenCalled();
  });
});
