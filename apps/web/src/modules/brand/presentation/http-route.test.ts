import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guardMutation as sharedGuardMutation } from "../../../lib/api/route";

const mockState = vi.hoisted(() => ({ composition: null as unknown }));
vi.mock("./runtime", () => ({
  getBrandComposition: () => mockState.composition,
}));

import type { BrandComposition } from "./runtime";
import {
  MAX_JSON_BODY_BYTES,
  readJson,
  runBrandRoute,
} from "./http";

const workspaceId = "00000000-0000-4000-8000-000000000100";
const context = {
  actor: {
    userId: "00000000-0000-4000-8000-000000000101",
    role: "owner" as const,
    clerkUserId: "brand-http-route-test",
    sessionId: "brand-http-route-session",
  },
  workspaceId,
};
type TestContext = typeof context;
const originalAppOrigin = process.env.APP_ORIGIN;
afterEach(() => {
  if (originalAppOrigin === undefined) delete process.env.APP_ORIGIN;
  else process.env.APP_ORIGIN = originalAppOrigin;
});

describe("Brand route JSON guard integration", () => {
  let guard: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    process.env.APP_ORIGIN = "https://brand.test";
    guard = vi.fn((request: Request, options?: { maxBytes?: number }) =>
      sharedGuardMutation(request, options),
    );
    const identity = {
      identityRoute: (handler: (request: Request) => Promise<unknown>) =>
        async (request: Request) => {
          try {
            return Response.json({ data: await handler(request) });
          } catch (error) {
            const typed = error as {
              code?: string;
              message?: string;
              status?: number;
            };
            return Response.json(
              {
                error: {
                  code: typed.code ?? "INTERNAL_ERROR",
                  message: typed.message ?? "Request failed.",
                },
              },
              { status: typed.status ?? 500 },
            );
          }
        },
      guardMutation: guard,
      toApiError: (error: { code: string; message: string; status: number }) =>
        Object.assign(new Error(error.message), error),
      withAuthorizedRead: async (
        _request: Request,
        _id: string,
        _required: "member",
        run: (transaction: object, context: TestContext) => Promise<unknown>,
      ) => run({}, context),
      withWorkspaceMutation: async (
        _request: Request,
        _id: string,
        _required: "member",
        run: (transaction: object, context: TestContext) => Promise<unknown>,
      ) => run({}, context),
    };
    mockState.composition = { identity } as unknown as BrandComposition;
  });

  function requestWithBody(
    body: string,
    declaredLength = new TextEncoder().encode(body).byteLength,
  ): Request {
    return new Request(`https://brand.test/api/brand/${workspaceId}/profile`, {
      method: "PATCH",
      headers: {
        origin: "https://brand.test",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "content-length": String(declaredLength),
      },
      body,
    });
  }

  async function send(body: string, declaredLength?: number) {
    const request = requestWithBody(body, declaredLength);
    return runBrandRoute(request, workspaceId, "write", async () => ({
      replayed: true,
      body: await readJson(request),
    }));
  }

  it(
    "passes the 64 KiB limit through Brand routing while shared routes keep their default",
    async () => {
      const payload = JSON.stringify({ value: "x".repeat(20_000) });
      const response = await send(payload);

      expect(response.status).toBe(200);
      expect(guard).toHaveBeenCalledWith(
        expect.any(Request),
        { maxBytes: MAX_JSON_BODY_BYTES },
      );
      expect(await response.json()).toMatchObject({
        data: { replayed: true, body: { value: "x".repeat(20_000) } },
      });
    },
  );

  it(
    "returns the shared VALIDATION_ERROR envelope at 413 for a streamed body over 64 KiB",
    async () => {
      const oversized = JSON.stringify("x".repeat(MAX_JSON_BODY_BYTES - 1));
      const response = await send(oversized, 1);

      expect(response.status).toBe(413);
      expect(guard).toHaveBeenCalledWith(
        expect.any(Request),
        { maxBytes: MAX_JSON_BODY_BYTES },
      );
      expect(await response.json()).toMatchObject({
        error: {
          code: "VALIDATION_ERROR",
          message: "JSON body exceeds the 64 KiB limit.",
        },
      });
    },
  );
});
