import { afterEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({ reviewPlacementReschedule: vi.fn() }));
vi.mock("../scheduling-composition", () => dependencies);

import { POST } from "@/app/api/publishing/workspaces/[workspaceId]/placements/reschedule/review/route";
import { placementRescheduleReviewHandler } from "./scheduling-handlers";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const placementId = "10000000-0000-4000-8000-000000000001";
const payload = {
  requestKey: "20000000-0000-4000-8000-000000000001",
  placementId,
  expectedRevision: 3,
  localDateTime: "2026-11-10T10:30",
  timeZone: "Australia/Sydney",
};
const originalAppOrigin = process.env.APP_ORIGIN;

afterEach(() => {
  vi.clearAllMocks();
  if (originalAppOrigin === undefined) delete process.env.APP_ORIGIN;
  else process.env.APP_ORIGIN = originalAppOrigin;
});

describe("Publishing reschedule review HTTP boundary", () => {
  it("accepts only the time-only command and extracts its workspace", async () => {
    dependencies.reviewPlacementReschedule.mockResolvedValue({
      placementId,
      revision: 4,
      digest: "a".repeat(64),
      expiresAt: "2026-11-04T10:15:00.000Z",
      snapshot: {},
      accountLabel: "Studio account",
      state: "draft",
    });
    const request = new Request(
      `https://slowlane.example/api/publishing/workspaces/${workspaceId}/placements/reschedule/review`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    await expect(
      placementRescheduleReviewHandler(request),
    ).resolves.toMatchObject({ placementId, revision: 4, state: "draft" });
    expect(dependencies.reviewPlacementReschedule).toHaveBeenCalledWith(
      workspaceId,
      payload,
      { signal: request.signal },
    );
  });

  it.each([
    { ...payload, caption: "replacement content" },
    { ...payload, accountId: "30000000-0000-4000-8000-000000000001" },
    { ...payload, providerOptions: { publishNow: true } },
  ])(
    "rejects content and execution fields before composition",
    async (body) => {
      await expect(
        placementRescheduleReviewHandler(
          new Request(
            `https://slowlane.example/api/publishing/workspaces/${workspaceId}/placements/reschedule/review`,
            {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(body),
            },
          ),
        ),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
      expect(dependencies.reviewPlacementReschedule).not.toHaveBeenCalled();
    },
  );

  it("runs mutation origin and content guards before the handler", async () => {
    process.env.APP_ORIGIN = "https://slowlane.example";
    const response = await POST(
      new Request(
        `https://slowlane.example/api/publishing/workspaces/${workspaceId}/placements/reschedule/review`,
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
    expect(dependencies.reviewPlacementReschedule).not.toHaveBeenCalled();
  });
});
