import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  composition: null as unknown,
  appendAudit: vi.fn(async () => {}),
  setDemo: vi.fn(),
  clearDemo: vi.fn(),
  getProfile: vi.fn(),
}));

vi.mock("./runtime", () => ({
  getBrandComposition: () => mocks.composition,
}));
vi.mock("./audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./audit")>();
  return { ...actual, appendBrandUserAudit: mocks.appendAudit };
});

import { brandAuditAction } from "./audit";
import type { BrandComposition } from "./runtime";

const workspaceId = "00000000-0000-4000-8000-000000000201";
const productId = "00000000-0000-4000-8000-000000000202";
const actor = {
  userId: "00000000-0000-4000-8000-000000000203",
  role: "owner" as const,
  clerkUserId: "brand-demo-route-test",
  sessionId: "brand-demo-route-session",
};
const context = { workspaceId, actor };
const transaction = {};
const profile = { revision: 7, products: [] };

function request(method: string, body: unknown) {
  return new Request(
    `https://brand.test/api/brand/${workspaceId}/products/${productId}/demo`,
    {
      method,
      headers: {
        origin: "https://brand.test",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "Idempotency-Key": crypto.randomUUID(),
      },
      body: JSON.stringify(body),
    },
  );
}

describe("product demo write routes", () => {
  beforeEach(() => {
    process.env.APP_ORIGIN = "https://brand.test";
    mocks.appendAudit.mockClear();
    mocks.setDemo.mockReset().mockResolvedValue({
      revision: 8,
      result: { id: "00000000-0000-4000-8000-000000000204" },
      replayed: false,
    });
    mocks.clearDemo.mockReset().mockResolvedValue({
      revision: 9,
      result: null,
      replayed: true,
    });
    mocks.getProfile.mockReset().mockResolvedValue(profile);
    const identity = {
      identityRoute:
        (handler: (incoming: Request) => Promise<unknown>) =>
        async (incoming: Request) => {
          try {
            return Response.json({ data: await handler(incoming) });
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
      guardMutation: vi.fn(),
      toApiError: (error: { code: string; message: string; status: number }) =>
        Object.assign(new Error(error.message), error),
      withWorkspaceMutation: async (
        _request: Request,
        _workspaceId: string,
        _required: "member",
        run: (tx: object, requestContext: typeof context) => Promise<unknown>,
      ) => run(transaction, context),
    };
    mocks.composition = {
      identity,
      service: { getProfile: mocks.getProfile },
      mediaService: {
        setProductDemo: mocks.setDemo,
        clearProductDemo: mocks.clearDemo,
      },
    } as unknown as BrandComposition;
  });

  afterEach(() => {
    delete process.env.APP_ORIGIN;
  });

  it("routes both demo methods through the audited handler and suppresses replay audit", async () => {
    const { PUT, DELETE } = await import(
      "@/app/api/brand/[workspaceId]/products/[productId]/demo/route"
    );
    const routeContext = {
      params: Promise.resolve({ workspaceId, productId }),
    };
    const putRequest = request("PUT", {
      expectedRevision: 7,
      assetId: "00000000-0000-4000-8000-000000000205",
      expectedAssetVersion: "creative-v4",
    });
    expect(brandAuditAction(putRequest)).toBe("media.updated");
    const put = await PUT(putRequest, routeContext);
    expect(put.status).toBe(200);
    expect((await put.json()).data).toMatchObject({
      profile,
      result: { id: "00000000-0000-4000-8000-000000000204" },
      replayed: false,
    });
    expect(mocks.setDemo).toHaveBeenCalledWith(
      {
        transaction,
        workspaceId,
        actorId: actor.userId,
        idempotencyKey: expect.any(String),
        expectedRevision: 7,
      },
      {
        expectedRevision: 7,
        assetId: "00000000-0000-4000-8000-000000000205",
        expectedAssetVersion: "creative-v4",
        productId,
      },
    );

    const deleteRequest = request("DELETE", { expectedRevision: 8 });
    expect(brandAuditAction(deleteRequest)).toBe("media.updated");
    const deleted = await DELETE(deleteRequest, routeContext);
    expect(deleted.status).toBe(200);
    expect((await deleted.json()).data).toMatchObject({
      profile,
      result: null,
      replayed: true,
    });
    expect(mocks.clearDemo).toHaveBeenCalledWith(
      {
        transaction,
        workspaceId,
        actorId: actor.userId,
        idempotencyKey: expect.any(String),
        expectedRevision: 8,
      },
      { expectedRevision: 8, productId },
    );
    expect(mocks.getProfile).toHaveBeenCalledTimes(2);
    expect(mocks.appendAudit).toHaveBeenCalledTimes(1);
    expect(mocks.appendAudit).toHaveBeenCalledWith(transaction, {
      workspaceId,
      actorId: actor.userId,
      action: "media.updated",
    });
  });
});
