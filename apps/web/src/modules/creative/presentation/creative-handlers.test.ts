import { afterEach, describe, expect, it, vi } from "vitest";
import type { createCreativeService } from "../application/creative-service";
import type {
  CreativePrincipal,
  CreativeTransaction,
} from "../domain/contracts";
import { createCreativeCollectionHandlers } from "./creative-handlers";

const principal: CreativePrincipal = {
  actorId: "00000000-0000-4000-8000-000000000001",
  workspaceId: "00000000-0000-4000-8000-000000000002",
  permissions: new Set(["read", "write"]),
};

describe("creative collection HTTP boundary", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("rejects unexpected fields before calling application services", async () => {
    vi.stubEnv("APP_ORIGIN", "http://local");
    const service = {
      createCreative: vi.fn(),
      listCreatives: vi.fn(),
      createVariant: vi.fn(),
    } as unknown as ReturnType<typeof createCreativeService>;
    const handlers = createCreativeCollectionHandlers({
      identity: {
        guardMutation: vi.fn(),
        withWorkspaceRead: vi.fn(),
        withWorkspaceMutation: vi.fn(),
      },
      service,
    });
    const response = await handlers.POST(
      new Request("http://local/api/creative/creatives", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://local",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          title: "Draft",
          formatKey: "slideshow",
          modeKey: "slideshow",
          actorId: "spoof",
        }),
      }),
    );
    expect(response.status).toBe(400);
    expect(service.createCreative).not.toHaveBeenCalled();
  });

  it("uses the Identity port and returns a no-store workspace result", async () => {
    vi.stubEnv("APP_ORIGIN", "http://local");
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
    const tx = { unsafe: vi.fn() } as unknown as CreativeTransaction;
    const withMutation = vi.fn(
      async (
        _request: Request,
        _required: "member" | "owner",
        callback: (
          principal: CreativePrincipal,
          tx: CreativeTransaction,
        ) => Promise<unknown>,
      ) => callback(principal, tx),
    );
    const handlers = createCreativeCollectionHandlers({
      identity: {
        guardMutation: vi.fn(),
        withWorkspaceRead: vi.fn(),
        withWorkspaceMutation: async <T>(
          request: Request,
          required: "member" | "owner",
          run: (
            principal: CreativePrincipal,
            tx: CreativeTransaction,
          ) => Promise<T>,
        ) => {
          return (await withMutation(request, required, run)) as T;
        },
      },
      service,
    });
    const response = await handlers.POST(
      new Request("http://local/api/creative/creatives", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          origin: "http://local",
          "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({
          title: "Draft",
          formatKey: "slideshow",
          modeKey: "slideshow",
        }),
      }),
    );
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(withMutation).toHaveBeenCalledWith(
      expect.any(Request),
      "member",
      expect.any(Function),
    );
    expect(service.createCreative).toHaveBeenCalledWith(tx, principal, {
      title: "Draft",
      formatKey: "slideshow",
      modeKey: "slideshow",
      origin: {},
    });
    expect(await response.json()).toMatchObject({
      data: { creative: record },
      meta: { requestId: expect.any(String) },
    });
  });
});

it("returns 200 only for an original saved-child replay and retains 201 for fresh creation", async () => {
  const { createCreativeVariantHandler } = await import("./creative-handlers");
  const id = "10000000-0000-4000-8000-000000000001";
  const createVariant = vi
    .fn()
    .mockResolvedValueOnce({ id, replayed: true })
    .mockResolvedValueOnce({ id });
  const handlers = createCreativeVariantHandler({
    identity: {
      guardMutation: vi.fn(),
      withWorkspaceRead: vi.fn(),
      withWorkspaceMutation: async <T>(
        _request: Request,
        _role: "member" | "owner",
        run: (
          principal: CreativePrincipal,
          tx: CreativeTransaction,
        ) => Promise<T>,
      ) => run(principal, { unsafe: vi.fn() }),
    },
    service: { createVariant } as unknown as ReturnType<
      typeof createCreativeService
    >,
  });
  const post = () =>
    handlers.POST(
      new Request(
        `http://local/api/workspaces/${principal.workspaceId}/creative/creatives/${id}/variants`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            creationId: id,
            parentVariantId: id,
            input: { prompt: "Exact" },
            language: "en",
          }),
        },
      ),
      { params: Promise.resolve({ creativeId: id }) },
    );
  expect((await post()).status).toBe(200);
  expect((await post()).status).toBe(201);
  const invalid = await handlers.POST(
    new Request("http://local/api/creative/creatives/x/variants", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        creationId: id,
        parentVariantId: id,
        input: {
          creationReceipt: { creationId: id, requestHash: "a".repeat(64) },
        },
      }),
    }),
    { params: Promise.resolve({ creativeId: id }) },
  );
  expect(invalid.status).toBe(400);
  expect(createVariant).toHaveBeenCalledTimes(2);
});
