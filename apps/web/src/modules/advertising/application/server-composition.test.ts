import { describe, expect, it, vi } from "vitest";
import type { CampaignSnapshot } from "../domain/advertising";
import type {
  AdvertisingProvider,
  RemoteHierarchyInspection,
} from "../domain/provider";
import { createMetaProvider } from "../infrastructure/meta-provider";
import {
  advertisingAccounts,
  advertisingCampaigns,
  advertisingConnections,
  advertisingOperations,
} from "../infrastructure/schema";
import { reviewSnapshotHash, sha256, stableJson } from "./operations";
import { createAdvertisingServerComposition } from "./server-composition";

describe("advertising server composition", () => {
  it("caps batch candidates and returns only aggregate job outcomes", async () => {
    const observed: number[] = [];
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => [] }),
        }),
      }),
    };
    const provider = {
      availability: () => ({
        status: "unavailable",
        provider: "meta",
        reason: "test",
      }),
    } as unknown as AdvertisingProvider;
    const withMutation = vi.fn();
    const composition = createAdvertisingServerComposition({
      db: db as never,
      provider,
      creativeAssets: { withReadyAssets: vi.fn() } as never,
      credentials: { getCredential: async () => null },
      planning: { check: async () => ({ allowed: false }) },
      billing: { check: async () => ({ allowed: false }) },
      withServiceMutation: withMutation as never,
      listCandidates: async (limit) => {
        observed.push(limit);
        return [];
      },
      now: () => new Date("2026-01-01T00:00:00.000Z"),
    });
    const result = await composition.runBatch(
      { purpose: "advertising.jobs.run" } as never,
      { limit: 500, budgetMs: 90_000 },
    );
    expect(observed).toEqual([25]);
    expect(result).toEqual({
      candidates: 0,
      claimed: 0,
      accepted: 0,
      rejected: 0,
      unresolved: 0,
      manualResolutionRequired: 0,
      quarantined: 0,
      blocked: 0,
      remaining: false,
    });
    expect(withMutation).not.toHaveBeenCalled();
  });
});

const boundary = vi.hoisted(() => ({
  dispatch: vi.fn(),
  reconcile: vi.fn(),
  finish: vi.fn(),
  reserve: vi.fn(),
}));
vi.mock("../infrastructure/operations-repository", () => ({
  claimAdvertisingOperation: boundary.dispatch,
  claimAdvertisingReconciliationOperation: boundary.reconcile,
  finishAdvertisingOperation: boundary.finish,
  reserveAdvertisingStep: boundary.reserve,
  recordAdvertisingStepResult: async () => ({ acceptedByFence: true }),
  renewAdvertisingLease: async () => true,
  quarantineExpiredAdvertisingOperations: vi.fn(),
}));
vi.mock("../infrastructure/dispatch-terminal-repository", () => ({
  retainOriginalOperationDispatchInTransaction: async () => ({}),
  retainOriginalDispatchResultInTransaction: vi.fn(),
}));

// Local composition regressions only. No Meta transport or funded producer is used.
function fixture(
  reconcile = false,
  billingVersion: string | null = "policy-1",
) {
  vi.clearAllMocks();
  const manifest = {
    checksumSha256: "a".repeat(64),
    mimeType: "image/png",
    measuredBytes: 200,
    width: 800,
    height: 800,
  } as const;
  const workspaceId = "00000000-0000-4000-8000-000000000002";
  const snapshot: CampaignSnapshot = {
    schemaVersion: 1,
    campaign: {
      id: "campaign",
      workspaceId,
      accountId: "local",
      name: "Draft",
      objective: "OUTCOME_TRAFFIC",
      lifecycle: "draft",
      revision: 1,
      budgetMode: "daily",
      amountMinor: "10000",
      currency: "USD",
      startsAt: "2030-05-01T00:00:00.000Z",
      endsAt: "2030-05-07T00:00:00.000Z",
      timezone: "UTC",
    },
    account: {
      id: "local",
      provider: "meta",
      externalAccountId: "act_123456",
      name: "Account",
      currency: "USD",
      timezone: "UTC",
      revision: 1,
      trafficOptimizationGoal: "LINK_CLICKS",
      trafficBillingEvent: "IMPRESSIONS",
    },
    adSets: [
      {
        id: "set",
        name: "Set",
        targeting: { geo_locations: { countries: ["US"] } },
        placements: {
          publisher_platforms: ["facebook"],
          facebook_positions: ["feed"],
        },
        startsAt: null,
        endsAt: null,
        ads: [
          {
            id: "ad",
            name: "Ad",
            creativeReference: "asset",
            creativeVersion: "7",
            creativeAsset: manifest,
            providerImageHash: null,
            pageId: "123",
            message: "Example",
            destinationUrl: "https://example.com/",
          },
        ],
      },
    ],
  };
  const adapter = createMetaProvider(
    { appId: "fixture", appSecret: "fixture" },
    vi.fn(),
  );
  const providerSteps = adapter.buildPausedSteps(snapshot);
  const planning = { reference: "plan", version: "v1" };
  const dependencyVersions = {
    planning,
    billing: billingVersion,
    advertisingExecution: {
      accountRevision: 1,
      connectionRevision: 1,
      providerSteps,
      providerPlanHash: sha256(stableJson(providerSteps)),
    },
  };
  const reviewed = {
    kind: "create_paused",
    snapshot,
    dependencyVersions,
    accountRevision: 1,
    connectionRevision: 1,
  } as const;
  const operation = {
    ...reviewed,
    kind: "create_paused",
    id: "op",
    workspaceId,
    actorId: "owner",
    campaignId: "campaign",
    snapshotHash: reviewSnapshotHash(reviewed),
    fence: 1,
  };
  const ids = ["100001", "200001", "image-hash", "400001", "300001"];
  const steps = structuredClone(providerSteps).map((request) => ({
    request,
    kind: request.kind,
    ordinal: request.ordinal,
    state: reconcile ? "confirmed" : "prepared",
    providerId: reconcile ? ids[request.ordinal] : null,
  }));
  const claim = {
    operation,
    steps,
    review: { dependencyVersions, snapshotHash: operation.snapshotHash },
  };
  boundary.dispatch.mockResolvedValue(reconcile ? null : claim);
  boundary.reconcile.mockResolvedValue(reconcile ? claim : null);
  boundary.finish.mockResolvedValue(true);
  const campaign = {
    ...snapshot.campaign,
    lifecycle: reconcile ? "reconciliation_required" : "submitting",
    displayTimezone: "UTC",
    startsAt: new Date(snapshot.campaign.startsAt ?? ""),
    endsAt: new Date(snapshot.campaign.endsAt ?? ""),
    planningReference: "plan" as string | null,
    planningVersion: "v1" as string | null,
  };
  const account = {
    ...snapshot.account,
    connectionId: "connection",
    state: "connected",
    providerTimezone: "UTC",
    capabilities: {
      ...snapshot.account,
      minimumDailyMinor: "100",
      maximumBudgetMinor: "20000",
    },
  };
  const rows = new Map<unknown, unknown>([
    [advertisingCampaigns, campaign],
    [advertisingAccounts, account],
    [
      advertisingConnections,
      { state: "connected", revision: 1, secretRef: "fixture" },
    ],
    [advertisingOperations, operation],
  ]);
  const tx = {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({ limit: async () => [rows.get(table)] }),
      }),
    }),
  };
  const inspection: RemoteHierarchyInspection = {
    complete: true,
    campaignStatus: "PAUSED",
    observedAt: "2026-01-01T00:00:00Z",
    fingerprint: "observed",
    blockers: [],
    membership: { adSetIds: ["200001"], adIds: ["300001"] },
  };
  const inspectHierarchy = vi
    .fn<AdvertisingProvider["inspectHierarchy"]>()
    .mockResolvedValue(inspection);
  const dispatchStep = vi
    .fn<AdvertisingProvider["dispatchStep"]>()
    .mockImplementation(async (_, step) => ({
      state: "confirmed",
      providerId: ids[step.ordinal],
    }));
  const getCredential = vi
    .fn<() => Promise<string | null>>()
    .mockResolvedValue("fixture");
  const checkPlanning = vi
    .fn()
    .mockResolvedValue({ allowed: true, version: "v1" });
  const checkBilling = vi
    .fn()
    .mockResolvedValue({ allowed: true, version: "policy-1" });
  const composition = createAdvertisingServerComposition({
    db: { transaction: async (work: () => unknown) => work() } as never,
    provider: {
      ...adapter,
      preflight: async () => [],
      inspectHierarchy,
      dispatchStep,
    },
    creativeAssets: {
      withReadyAssets: async (
        _tx: unknown,
        _requests: unknown,
        persist: (assets: unknown[]) => unknown,
      ) => persist([{ assetId: "asset", version: "7", ...manifest }]),
    } as never,
    imageUploadReady: true,
    credentials: { getCredential },
    planning: { check: checkPlanning },
    billing: { check: checkBilling },
    withServiceMutation: async (_cap, _scope, _role, work) =>
      work(tx as never, {} as never),
    now: () => new Date("2026-01-01T00:00:00Z"),
  });
  const run = async () =>
    (
      await composition.runWorkspaceOperation(
        { purpose: "advertising.jobs.run" } as never,
        {
          operationId: "op",
          workspaceId,
          initiatorUserId: "owner",
          state: reconcile ? "reconciliation_required" : "queued",
          leaseExpiresAt: null,
          nextReconcileAt: null,
        },
      )
    ).results[0]?.state;
  return {
    run,
    review: claim.review,
    operation,
    steps,
    campaign,
    account,
    checkPlanning,
    checkBilling,
    getCredential,
    inspectHierarchy,
    dispatchStep,
    inspection,
  };
}

describe("paused-only admission", () => {
  it.each([false, true])(
    "defers activation before credentials under #119 (reconciliation %s)",
    async (reconcile) => {
      const f = fixture(reconcile);
      f.operation.kind = "activate";
      expect(await f.run()).toBe("manual_resolution_required");
      expect(f.checkPlanning).not.toHaveBeenCalled();
      expect(f.getCredential).not.toHaveBeenCalled();
      expect(f.inspectHierarchy).not.toHaveBeenCalled();
      expect(f.dispatchStep).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      "active payload",
      (f) => {
        f.steps[0].request.body.status = "ACTIVE";
      },
    ],
    [
      "mixed step",
      (f) => {
        f.steps[0].kind = "activate_campaign";
      },
    ],
    [
      "changed account",
      (f) => {
        f.account.externalAccountId = "act_999";
      },
    ],
    [
      "detached Planning",
      (f) => {
        f.campaign.planningReference = null;
        f.campaign.planningVersion = null;
      },
    ],
    [
      "Planning version absent",
      (f) => {
        f.checkPlanning.mockResolvedValue({ allowed: true });
      },
    ],
    [
      "Planning changed",
      (f) => {
        f.checkPlanning.mockResolvedValue({ allowed: true, version: "v2" });
      },
    ],
    [
      "Planning unavailable",
      (f) => {
        f.checkPlanning.mockRejectedValue(new Error("private"));
      },
    ],
    [
      "Billing unavailable",
      (f) => {
        f.checkBilling.mockRejectedValue(new Error("private"));
      },
    ],
    [
      "Billing denied",
      (f) => {
        f.checkBilling.mockResolvedValue({
          allowed: false,
          version: "policy-1",
        });
      },
    ],
    [
      "Billing changed",
      (f) => {
        f.checkBilling.mockResolvedValue({
          allowed: true,
          version: "policy-2",
        });
      },
    ],
    [
      "Billing version absent",
      (f) => {
        f.checkBilling.mockResolvedValue({ allowed: true });
      },
    ],
  ] satisfies [string, (f: ReturnType<typeof fixture>) => void][])(
    "rejects %s before credential resolution",
    async (_, change) => {
      const f = fixture();
      change(f);
      expect(await f.run()).toBe("rejected");
      expect(f.getCredential).not.toHaveBeenCalled();
      expect(boundary.reserve).not.toHaveBeenCalled();
      expect(f.dispatchStep).not.toHaveBeenCalled();
    },
  );
  it("requires reviewed Billing evidence even when a policy would allow", async () => {
    const f = fixture(false, null);
    expect(await f.run()).toBe("rejected");
    expect(f.checkBilling).not.toHaveBeenCalled();
    expect(f.getCredential).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    "blocks a mismatched review hash (reconciliation %s)",
    async (reconcile) => {
      const f = fixture(reconcile);
      f.review.snapshotHash = "different";
      expect(await f.run()).toBe(
        reconcile ? "reconciliation_required" : "rejected",
      );
      expect(f.getCredential).not.toHaveBeenCalled();
      expect(f.inspectHierarchy).not.toHaveBeenCalled();
      expect(f.dispatchStep).not.toHaveBeenCalled();
    },
  );
  it("keeps an uncertain write unresolved without a durable ID", async () => {
    const f = fixture(true);
    f.steps[0].providerId = null;
    expect(await f.run()).toBe("reconciliation_required");
    expect(f.inspectHierarchy).not.toHaveBeenCalled();
    expect(f.dispatchStep).not.toHaveBeenCalled();
  });
  it("rejects blank credentials", async () => {
    const f = fixture();
    f.getCredential.mockResolvedValue(" ");
    expect(await f.run()).toBe("rejected");
    expect(f.getCredential).toHaveBeenCalledOnce();
    expect(boundary.reserve).not.toHaveBeenCalled();
  });
  it("stops before the next write when funding changes after a confirmed step", async () => {
    const f = fixture();
    f.checkBilling
      .mockResolvedValueOnce({ allowed: true, version: "policy-1" })
      .mockResolvedValueOnce({ allowed: true, version: "policy-1" })
      .mockResolvedValue({ allowed: false });
    expect(await f.run()).toBe("reconciliation_required");
    expect(f.dispatchStep).toHaveBeenCalledTimes(1);
  });
  it.each([false, true])(
    "requires the reviewed paused hierarchy (reconciliation %s)",
    async (reconcile) => {
      const f = fixture(reconcile);
      expect(await f.run()).toBe("accepted");
      expect(f.checkPlanning).toHaveBeenCalledWith(
        expect.objectContaining({
          reference: "plan",
          version: "v1",
          workspaceId: f.operation.workspaceId,
        }),
      );
      expect(f.checkBilling).toHaveBeenCalledWith(
        expect.objectContaining({
          version: "policy-1",
          campaignId: "campaign",
        }),
      );
      expect(
        f.dispatchStep.mock.calls.map(([, step]) => step.body.status),
      ).toEqual(
        reconcile ? [] : ["PAUSED", "PAUSED", undefined, undefined, "PAUSED"],
      );
      expect(f.inspectHierarchy.mock.calls[0]?.[1]).toMatchObject({
        accountId: "act_123456",
        campaignId: "100001",
        amountMinor: "10000",
        adSets: [
          {
            id: "200001",
            ads: [
              {
                id: "300001",
                creativeId: "400001",
                creative: { imageHash: "image-hash", creativeVersion: "7" },
              },
            ],
          },
        ],
      });
    },
  );
  it.each([
    { complete: false },
    { campaignStatus: "ACTIVE" },
    { fingerprint: null },
    { blockers: [{ code: "changed", message: "changed" }] },
    { membership: { adSetIds: ["200001"], adIds: ["300001", "999"] } },
    { membership: { adSetIds: [], adIds: ["300001"] } },
  ])(
    "keeps uncertain readback unresolved for both paths: %j",
    async (change) => {
      for (const reconcile of [false, true]) {
        const f = fixture(reconcile);
        Object.assign(f.inspection, change);
        expect(await f.run()).toBe("reconciliation_required");
        expect(f.inspectHierarchy).toHaveBeenCalledOnce();
        if (reconcile) expect(f.dispatchStep).not.toHaveBeenCalled();
      }
    },
  );
});
