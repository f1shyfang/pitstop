import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({
  requireActor: vi.fn(),
  withWorkspaceMutation: vi.fn(),
  enqueue: vi.fn(),
  getStatus: vi.fn(),
  createReview: vi.fn(),
  getCampaign: vi.fn(),
  preflightSnapshot: vi.fn(),
  preflightIssues: vi.fn(),
  preflightTransport: vi.fn(),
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
vi.mock("../infrastructure/repository", () => ({
  getCampaign: mocks.getCampaign,
}));
vi.mock("../infrastructure/meta-provider", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../infrastructure/meta-provider")>();
  return {
    ...actual,
    createMetaProvider: (
      ...args: Parameters<typeof actual.createMetaProvider>
    ) => {
      const provider = actual.createMetaProvider(...args);
      return {
        ...provider,
        preflight: async (
          snapshot: Parameters<typeof provider.preflight>[0],
        ) => {
          mocks.preflightSnapshot(snapshot);
          const issues = await provider.preflight(snapshot);
          mocks.preflightIssues(issues);
          return issues;
        },
      };
    },
  };
});
vi.mock("@/modules/creative/infrastructure/creative-asset", () => ({
  createCreativeAssetPort: () => ({
    withReadyAssets: async (
      _tx: unknown,
      requests: Array<{ assetId: string; expectedVersion: string }>,
      persist: (assets: Array<Record<string, unknown>>) => Promise<unknown>,
    ) =>
      persist(
        requests.map((request) => ({
          assetId: request.assetId,
          version: request.expectedVersion,
          checksumSha256: "a".repeat(64),
          mimeType: "image/png",
          measuredBytes: 10,
          width: 10,
          height: 10,
        })),
      ),
  }),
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
    mocks.preflightSnapshot.mockReset();
    mocks.preflightIssues.mockReset();
    mocks.enqueue.mockResolvedValue({
      id: "op",
      campaignId: campaign,
      kind: "create_paused",
      state: "queued",
      createdAt: new Date("2026-10-26T00:00:00Z"),
    });
  });

  // Request actor, transaction/account rows, campaign reader and Creative-ready asset are explicit fixture boundaries; Meta preflight itself is the production implementation.
  it.each([
    [
      "valid server-owned selected limits",
      { minimumDailyMinor: "0001", maximumBudgetMinor: "999999999999" },
      false,
    ],
    [
      "malformed selected minimum",
      { minimumDailyMinor: 1, maximumBudgetMinor: "999999999999" },
      true,
    ],
  ])(
    "projects %s through the real handler and offline provider preflight",
    async (_label, limits, blocked) => {
      const accountId = "10000000-0000-4000-8000-000000000007";
      const connectionId = "10000000-0000-4000-8000-000000000008";
      const assetId = "10000000-0000-4000-8000-000000000009";
      const account = {
        id: accountId,
        workspaceId: workspace,
        connectionId,
        revision: 3,
        capabilities: {
          trafficOptimizationGoal: "LINK_CLICKS",
          trafficBillingEvent: "IMPRESSIONS",
          ...limits,
        },
      };
      const connection = {
        id: connectionId,
        state: "connected",
        secretRef: "fixture-secret-ref",
        revision: 4,
      };
      const results = [account, connection];
      const tx = {
        select: () => {
          const query = {
            from: () => query,
            where: () => query,
            limit: async () => [results.shift()],
          };
          return query;
        },
      };
      mocks.withWorkspaceMutation.mockImplementation(
        async (_actor, _workspaceId, _role, run) => run(tx),
      );
      mocks.getCampaign.mockResolvedValue({
        id: campaign,
        workspaceId: workspace,
        accountId,
        name: "Budget projection",
        objective: "OUTCOME_TRAFFIC",
        lifecycle: "draft",
        revision: 7,
        budgetMode: "daily",
        amountMinor: BigInt(100),
        currency: "USD",
        startsAt: null,
        endsAt: null,
        displayTimezone: "UTC",
        planningReference: null,
        planningVersion: null,
        account: {
          ...account,
          provider: "meta",
          externalAccountId: "act_100",
          name: "Fixture",
          currency: "USD",
          providerTimezone: "UTC",
          state: "connected",
        },
        adSets: [
          {
            id: "10000000-0000-4000-8000-000000000010",
            name: "Set",
            targeting: {},
            placements: {},
            startsAt: null,
            endsAt: null,
            archivedAt: null,
            ads: [
              {
                id: "10000000-0000-4000-8000-000000000011",
                name: "Ad",
                creativeReference: assetId,
                creativeVersion: "5",
                providerImageHash: null,
                pageId: "page",
                message: "Message",
                destinationUrl: "https://example.test",
                archivedAt: null,
              },
            ],
          },
        ],
      });

      const { postAdvertisingReview } = await import("./operation-routes");
      const response = await postAdvertisingReview(
        request(
          `/api/advertising/${workspace}/campaigns/${campaign}/operations/review`,
          {},
        ),
      );
      expect(response.status).toBe(400);
      expect(mocks.preflightSnapshot).toHaveBeenCalledTimes(1);
      const projected = mocks.preflightSnapshot.mock.calls[0]?.[0];
      const body = await response.json();
      const budgetIssues = mocks.preflightIssues.mock.calls[0]?.[0] as Array<{
        code: string;
      }>;
      if (blocked) {
        expect(projected.account).not.toHaveProperty("minimumDailyMinor");
        expect(projected.account.maximumBudgetMinor).toBe("999999999999");
        expect(budgetIssues.map((item) => item.code)).toContain(
          "limits_unverified",
        );
      } else {
        expect(projected.account.minimumDailyMinor).toBe("0001");
        expect(projected.account.maximumBudgetMinor).toBe("999999999999");
        expect(budgetIssues.map((item) => item.code)).not.toContain(
          "limits_unverified",
        );
      }
      expect(body.error.fields.billing).toBeDefined();
      expect(mocks.createReview).not.toHaveBeenCalled();
    },
  );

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
