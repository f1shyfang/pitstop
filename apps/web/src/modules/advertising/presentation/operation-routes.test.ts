import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({
  requireActor: vi.fn(),
  withWorkspaceMutation: vi.fn(),
  enqueue: vi.fn(),
  getStatus: vi.fn(),
  createReview: vi.fn(),
}));

vi.mock("@/lib/auth/actor", () => ({ requireActor: mocks.requireActor }));
vi.mock("@/lib/auth/workspace", () => ({
  withWorkspaceMutation: mocks.withWorkspaceMutation,
}));
vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));
vi.mock("../infrastructure/operations-repository", () => ({
  createAdvertisingReview: mocks.createReview,
  enqueueAdvertisingOperation: mocks.enqueue,
  getAdvertisingOperationStatus: mocks.getStatus,
}));

const workspace = "10000000-0000-4000-8000-000000000001";
const campaign = "10000000-0000-4000-8000-000000000002";
const otherCampaign = "10000000-0000-4000-8000-000000000003";
const foreignWorkspace = "10000000-0000-4000-8000-000000000006";
const actor = {
  userId: "10000000-0000-4000-8000-000000000004",
  clerkUserId: "clerk",
  sessionId: "session",
};
const reviewId = "10000000-0000-4000-8000-000000000005";
const snapshotHash = "a".repeat(64);
const requestKey = "request-key-confirm-0001";
const originalAppOrigin = process.env.APP_ORIGIN;

afterAll(() => {
  if (originalAppOrigin === undefined) delete process.env.APP_ORIGIN;
  else process.env.APP_ORIGIN = originalAppOrigin;
});

function request(
  path: string,
  body: unknown = { reviewId, snapshotHash, requestKey },
) {
  return new Request(`https://local.test${path}`, {
    method: "POST",
    headers: {
      origin: "https://local.test",
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("advertising confirmation handler campaign parent binding", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    process.env.APP_ORIGIN = "https://local.test";
    mocks.requireActor.mockResolvedValue(actor);
    mocks.withWorkspaceMutation.mockImplementation(
      async (_actor, _workspaceId, _role, run) => run({}),
    );
    mocks.enqueue.mockResolvedValue({
      id: "op",
      campaignId: campaign,
      kind: "create_paused",
      state: "queued",
      createdAt: new Date("2026-10-26T00:00:00Z"),
    });
  });

  it("forwards the campaign ID parsed from the nested URL to the repository", async () => {
    const { postAdvertisingConfirm } = await import("./operation-routes");
    const response = await postAdvertisingConfirm(
      request(
        `/api/advertising/${workspace}/campaigns/${campaign}/operations/confirm`,
      ),
    );

    expect(response.status).toBe(200);
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        workspaceId: workspace,
        campaignId: campaign,
        reviewId,
        snapshotHash,
        requestKey,
      }),
    );
    expect(mocks.enqueue.mock.calls[0]?.[1].campaignId).not.toBe(otherCampaign);
  });

  it("rejects malformed campaign paths and body overrides before repository mutation", async () => {
    const { postAdvertisingConfirm } = await import("./operation-routes");
    const malformed = await postAdvertisingConfirm(
      request(
        `/api/advertising/${workspace}/campaigns/not-a-uuid/operations/confirm`,
      ),
    );
    const override = await postAdvertisingConfirm(
      request(
        `/api/advertising/${workspace}/campaigns/${campaign}/operations/confirm`,
        { reviewId, snapshotHash, requestKey, campaignId: otherCampaign },
      ),
    );

    expect(malformed.status).toBe(400);
    expect(override.status).toBe(400);
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.withWorkspaceMutation).not.toHaveBeenCalled();
  });

  it("keeps unauthenticated, foreign-workspace and non-owner requests outside repository execution", async () => {
    const { postAdvertisingConfirm } = await import("./operation-routes");
    mocks.requireActor.mockRejectedValueOnce(
      new IdentityError("UNAUTHENTICATED", "Sign in to continue."),
    );
    const unauthenticated = await postAdvertisingConfirm(
      request(
        `/api/advertising/${workspace}/campaigns/${campaign}/operations/confirm`,
      ),
    );

    mocks.withWorkspaceMutation.mockRejectedValueOnce(
      new IdentityError("NOT_FOUND", "Not found.", 404),
    );
    const foreignWorkspaceResponse = await postAdvertisingConfirm(
      request(
        `/api/advertising/${foreignWorkspace}/campaigns/${campaign}/operations/confirm`,
      ),
    );

    mocks.withWorkspaceMutation.mockRejectedValueOnce(
      new IdentityError("FORBIDDEN", "Workspace owner access required.", 403),
    );
    const deniedOwner = await postAdvertisingConfirm(
      request(
        `/api/advertising/${workspace}/campaigns/${campaign}/operations/confirm`,
      ),
    );

    expect(unauthenticated.status).toBe(401);
    expect(foreignWorkspaceResponse.status).toBe(404);
    expect(deniedOwner.status).toBe(403);
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });
});
