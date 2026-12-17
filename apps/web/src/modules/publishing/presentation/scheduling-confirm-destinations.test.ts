import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const routes = vi.hoisted(() => ({
  confirmPlacement: vi.fn(),
  confirmPlacementBatch: vi.fn(),
}));
vi.mock("../scheduling-composition", () => routes);

import { POST } from "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route";

const workspaceId = randomUUID();
const origin = "https://slowlane.example";
const post = (body: unknown, source = origin) =>
  POST(
    new Request(
      `${origin}/api/publishing/workspaces/${workspaceId}/placements/confirm`,
      {
        method: "POST",
        headers: {
          origin: source,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
    ),
  );
const item = () => ({
  placementId: randomUUID(),
  expectedRevision: 1,
  reviewDigest: "a".repeat(64),
});
const first = item();
const second = item();
const input = {
  requestKey: randomUUID(),
  consent: true,
  destinations: [first, second],
};
beforeEach(() => vi.stubEnv("APP_ORIGIN", origin));
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

describe("manual scheduling confirmation", () => {
  it("keeps the single-placement command and result intact", async () => {
    const single = { requestKey: randomUUID(), ...first };
    const result = {
      placementId: first.placementId,
      revision: 1,
      state: "scheduled",
    };
    routes.confirmPlacement.mockResolvedValue(result);
    const response = await post(single);
    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual(result);
    expect(routes.confirmPlacement).toHaveBeenCalledWith(workspaceId, single);
    expect(routes.confirmPlacementBatch).not.toHaveBeenCalled();
  });
  it.each([2, 20])(
    "submits an ordered group of %i approvals as a single command",
    async (count) => {
      const body = {
        ...input,
        destinations: Array.from({ length: count }, item),
      };
      const result = {
        placements: body.destinations.map((row) => ({
          placementId: row.placementId,
          state: "scheduled",
        })),
      };
      routes.confirmPlacementBatch.mockResolvedValue(result);
      const response = await post(body);
      expect(response.status).toBe(200);
      expect((await response.json()).data).toEqual(result);
      expect(routes.confirmPlacementBatch).toHaveBeenCalledExactlyOnceWith(
        workspaceId,
        body,
      );
      expect(routes.confirmPlacement).not.toHaveBeenCalled();
    },
  );
  it.each([
    { ...input, consent: undefined },
    { ...input, consent: false },
    { ...input, operation: "automated" },
    { ...input, destinations: [] },
    { ...input, destinations: [first] },
    { ...input, destinations: Array.from({ length: 21 }, item) },
    { ...input, destinations: [first, first] },
    {
      ...input,
      destinations: [
        first,
        { ...first, placementId: first.placementId.toUpperCase() },
      ],
    },
    {
      ...input,
      destinations: [first, { ...second, requestKey: randomUUID() }],
    },
    { ...input, destinations: [first, { ...second, accountId: randomUUID() }] },
    { ...input, destinations: [first, { ...second, expectedRevision: 0 }] },
    { ...input, destinations: [first, { ...second, reviewDigest: "bad" }] },
    { ...input, ...first },
  ])(
    "rejects invalid, mixed or duplicate approvals before composition %#",
    async (body) => {
      const response = await post(body);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect(routes.confirmPlacementBatch).not.toHaveBeenCalled();
      expect(routes.confirmPlacement).not.toHaveBeenCalled();
    },
  );
  it("runs the existing mutation guard for batch consent", async () => {
    expect((await post(input, "https://other.example")).status).toBe(403);
    expect(routes.confirmPlacementBatch).not.toHaveBeenCalled();
  });
});
