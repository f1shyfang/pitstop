import { describe, expect, it, vi } from "vitest";
import type { CreativePrincipal } from "../domain/contracts";
import { createCreativeService } from "../application/creative-service";
import { createCreativeCollectionHandlers } from "./creative-handlers";

const principal: CreativePrincipal = {
  actorId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "00000000-0000-4000-8000-000000000002",
  permissions: new Set(["read", "write"]),
};

describe("creative collection HTTP boundary", () => {
  it("rejects unexpected fields before calling application services", async () => {
    const service = {
      createCreative: vi.fn(),
      listCreatives: vi.fn(),
      createVariant: vi.fn(),
    } as unknown as ReturnType<typeof createCreativeService>;
    const handlers = createCreativeCollectionHandlers({
      identity: { resolve: vi.fn().mockResolvedValue(principal) },
      service,
    });
    const response = await handlers.POST(
      new Request("http://local/api/creative/creatives", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Draft", formatKey: "slideshow", modeKey: "slideshow", actorId: "spoof" }),
      }),
    );
    expect(response.status).toBe(400);
    expect(service.createCreative).not.toHaveBeenCalled();
  });

  it("uses the Identity port and returns a no-store workspace result", async () => {
    const record = {
      id: "00000000-0000-4000-8000-000000000003",
      workspaceId: principal.workspaceId,
      title: "Draft",
      formatKey: "slideshow",
      modeKey: "slideshow",
      origin: {},
      version: 1,
      createdAt: "2026-10-24T00:00:00.000Z",
    };
    const service = {
      createCreative: vi.fn().mockResolvedValue(record),
      listCreatives: vi.fn(),
      createVariant: vi.fn(),
    } as unknown as ReturnType<typeof createCreativeService>;
    const resolve = vi.fn().mockResolvedValue(principal);
    const handlers = createCreativeCollectionHandlers({
      identity: { resolve },
      service,
    });
    const response = await handlers.POST(
      new Request("http://local/api/creative/creatives", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Draft", formatKey: "slideshow", modeKey: "slideshow" }),
      }),
    );
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(resolve).toHaveBeenCalledWith(expect.any(Request), "write");
    expect(service.createCreative).toHaveBeenCalledWith(principal, {
      title: "Draft",
      formatKey: "slideshow",
      modeKey: "slideshow",
      origin: {},
    });
    expect(await response.json()).toEqual({ creative: record });
  });
});
