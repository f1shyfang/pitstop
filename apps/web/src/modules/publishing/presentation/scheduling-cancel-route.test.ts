import { afterEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({ cancelPlacement: vi.fn() }));
vi.mock("../scheduling-composition", () => dependencies);

import { POST } from "@/app/api/publishing/workspaces/[workspaceId]/placements/cancel/route";
import { placementCancelHandler } from "./scheduling-handlers";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const placementId = "10000000-0000-4000-8000-000000000001";
const payload = {
  requestKey: "20000000-0000-4000-8000-000000000001",
  placementId,
  expectedRevision: 1,
};
const originalAppOrigin = process.env.APP_ORIGIN;

afterEach(() => {
  vi.clearAllMocks();
  if (originalAppOrigin === undefined) delete process.env.APP_ORIGIN;
  else process.env.APP_ORIGIN = originalAppOrigin;
});

describe("Publishing cancellation HTTP boundary", () => {
  it("parses the strict typed request and extracts its workspace", async () => {
    dependencies.cancelPlacement.mockResolvedValue({
      placementId,
      revision: 1,
      state: "cancelled",
    });
    await expect(
      placementCancelHandler(
        new Request(
          `https://slowlane.example/api/publishing/workspaces/${workspaceId}/placements/cancel`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
          },
        ),
      ),
    ).resolves.toEqual({ placementId, revision: 1, state: "cancelled" });
    expect(dependencies.cancelPlacement).toHaveBeenCalledWith(
      workspaceId,
      payload,
    );
  });

  it("rejects changed shapes before entering the composition", async () => {
    await expect(
      placementCancelHandler(
        new Request(
          `https://slowlane.example/api/publishing/workspaces/${workspaceId}/placements/cancel`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...payload, providerDelete: true }),
          },
        ),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(dependencies.cancelPlacement).not.toHaveBeenCalled();
  });

  it("runs mutation origin and content guards before the handler", async () => {
    process.env.APP_ORIGIN = "https://slowlane.example";
    const response = await POST(
      new Request(
        `https://slowlane.example/api/publishing/workspaces/${workspaceId}/placements/cancel`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            origin: "https://attacker.example",
            "sec-fetch-site": "same-origin",
          },
          body: JSON.stringify(payload),
        },
      ),
    );
    expect(response.status).toBe(403);
    expect(dependencies.cancelPlacement).not.toHaveBeenCalled();
  });
});

it.each(["draft", "scheduled"])(
  "accepts the strict explicit %s cancellation intent",
  async (expectedState) => {
    dependencies.cancelPlacement.mockResolvedValue({
      placementId,
      revision: 1,
      state: "cancelled",
    });
    const body = { ...payload, expectedState };
    await placementCancelHandler(
      new Request(
        `https://slowlane.example/api/publishing/workspaces/${workspaceId}/placements/cancel`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      ),
    );
    expect(dependencies.cancelPlacement).toHaveBeenCalledWith(
      workspaceId,
      body,
    );
  },
);
it.each(["cancelled", "processing", null, 1])(
  "rejects unsupported expected state %s",
  async (expectedState) => {
    await expect(
      placementCancelHandler(
        new Request(
          `https://slowlane.example/api/publishing/workspaces/${workspaceId}/placements/cancel`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ ...payload, expectedState }),
          },
        ),
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(dependencies.cancelPlacement).not.toHaveBeenCalled();
  },
);
