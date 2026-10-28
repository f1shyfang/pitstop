import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { ErrorCode } from "@/lib/api/contracts";

describe("Brand route error mapping across module reloads", () => {
  it("returns a stale cached service conflict as HTTP 409 with its message", async () => {
    const previousErrors = await import("../domain/errors");
    const staleServiceError = new previousErrors.BrandError(
      "conflict",
      "Brand profile changed. Reload it before saving.",
      409,
    );
    vi.resetModules();

    const [profileRoute, runtime, { IdentityError }] = await Promise.all([
      import("@/app/api/brand/[workspaceId]/profile/route"),
      import("./runtime"),
      import("@/lib/api/errors"),
    ]);
    const workspaceId = randomUUID();
    const actorId = randomUUID();
    const identity = {
      identityRoute:
        (handler: (request: Request) => Promise<unknown>) =>
        async (request: Request) => {
          try {
            return Response.json({ data: await handler(request) });
          } catch (error) {
            if (error instanceof IdentityError)
              return Response.json(
                {
                  error: { code: error.code, message: error.message },
                },
                { status: error.status },
              );
            throw error;
          }
        },
      guardMutation: vi.fn(),
      toApiError: (error: { code: string; message: string; status: number }) =>
        new IdentityError(error.code as ErrorCode, error.message, error.status),
      withAuthorizedRead: async () => {
        throw new Error("Read path was not expected.");
      },
      withWorkspaceMutation: async (
        _request: Request,
        _requestedWorkspaceId: string,
        _required: "member",
        run: (
          transaction: object,
          context: { workspaceId: string; actor: { userId: string } },
        ) => Promise<unknown>,
      ) => run({}, { workspaceId, actor: { userId: actorId } }),
    };
    runtime.installBrandCompositionForTests({
      identity,
      service: {
        patchProfile: async () => {
          throw staleServiceError;
        },
      },
    } as unknown as import("./runtime").BrandComposition);

    try {
      const response = await profileRoute.PATCH(
        new Request(`https://brand.test/api/brand/${workspaceId}/profile`, {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "Idempotency-Key": randomUUID(),
          },
          body: JSON.stringify({
            expectedRevision: 5,
            patch: { name: "stale" },
          }),
        }),
        { params: Promise.resolve({ workspaceId }) },
      );

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        error: {
          code: "CONFLICT",
          message: "Brand profile changed. Reload it before saving.",
        },
      });
    } finally {
      runtime.resetBrandCompositionForTests();
    }
  });
});
