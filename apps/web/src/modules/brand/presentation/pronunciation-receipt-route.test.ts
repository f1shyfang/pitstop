import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  composition: null as unknown,
  appendAudit: vi.fn(async () => {}),
  getProfile: vi.fn(),
  findReceipt: vi.fn(),
  confirmText: vi.fn(),
  confirmAudio: vi.fn(),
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

const workspaceId = "00000000-0000-4000-8000-000000000301";
const actor = {
  userId: "00000000-0000-4000-8000-000000000302",
  role: "owner" as const,
  clerkUserId: "brand-pronunciation-route-test",
  sessionId: "brand-pronunciation-route-session",
};
const context = { workspaceId, actor };
const transaction = {};
const currentProfile = {
  revision: 19,
  fields: { country: { value: "Current workspace fact" } },
  pronunciation: {
    text: { value: "Current pronunciation" },
    audio: { assetId: "00000000-0000-4000-8000-000000000303", version: "v3" },
  },
};
const textKey = "00000000-0000-4000-8000-000000000304";
const audioKey = "00000000-0000-4000-8000-000000000305";

function request(key: string) {
  return new Request(
    `https://brand.test/api/brand/${workspaceId}/pronunciation`,
    {
      method: "POST",
      headers: {
        origin: "https://brand.test",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({ action: "confirm", expectedRevision: 16 }),
    },
  );
}

describe("pronunciation confirmation receipt replay route", () => {
  beforeEach(() => {
    process.env.APP_ORIGIN = "https://brand.test";
    mocks.appendAudit.mockClear();
    mocks.getProfile.mockReset().mockResolvedValue(currentProfile);
    mocks.findReceipt
      .mockReset()
      .mockImplementation(async ({ idempotencyKey }) =>
        idempotencyKey === textKey
          ? { committedRevision: 17 }
          : idempotencyKey === audioKey
            ? { committedRevision: 18 }
            : null,
      );
    mocks.confirmText.mockReset();
    mocks.confirmAudio.mockReset();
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
      service: {
        findPronunciationConfirmationReceipt: mocks.findReceipt,
        getProfile: mocks.getProfile,
        confirmPronunciation: mocks.confirmText,
      },
      mediaService: { confirmPronunciationAudio: mocks.confirmAudio },
    } as unknown as BrandComposition;
  });

  afterEach(() => {
    delete process.env.APP_ORIGIN;
  });

  it("returns current profile with saved commit revisions for text and audio receipt replays", async () => {
    const { POST } = await import(
      "@/app/api/brand/[workspaceId]/pronunciation/route"
    );
    const routeContext = { params: Promise.resolve({ workspaceId }) };

    for (const [key, committedRevision] of [
      [textKey, 17],
      [audioKey, 18],
    ] as const) {
      const sent = request(key);
      expect(brandAuditAction(sent)).toBe("pronunciation.confirmed");
      const response = await POST(sent, routeContext);
      expect(response.status).toBe(200);
      expect((await response.json()).data).toMatchObject({
        replayed: true,
        committedRevision,
        result: null,
        profile: currentProfile,
      });
    }

    expect(mocks.findReceipt).toHaveBeenCalledTimes(2);
    expect(mocks.getProfile).toHaveBeenCalledTimes(2);
    expect(mocks.confirmText).not.toHaveBeenCalled();
    expect(mocks.confirmAudio).not.toHaveBeenCalled();
    expect(mocks.appendAudit).not.toHaveBeenCalled();
  });
});
