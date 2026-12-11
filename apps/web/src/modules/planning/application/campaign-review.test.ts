import { describe, expect, it, vi } from "vitest";
import type { BrandConsumerSnapshotV2 } from "@/modules/brand/domain/consumer-snapshot";
import type { BriefSnapshot } from "../domain/model";
import {
  type CampaignReviewRepository,
  createCampaignReviewService,
} from "./campaign-review";

const snapshot: BriefSnapshot = {
  schemaVersion: 1,
  objective: { text: "Grow local awareness", version: 1 },
  audience: {
    id: "10000000-0000-4000-8000-000000000001",
    label: "Local founders",
    version: 4,
  },
  angles: Array.from({ length: 5 }, (_, index) => ({
    id: `20000000-0000-4000-8000-00000000000${index + 1}`,
    name: `Angle ${index + 1}`,
    description: `Description ${index + 1}`,
    provenance: "manual" as const,
  })),
  accounts: [
    {
      kind: "organic",
      id: "30000000-0000-4000-8000-000000000001",
      sourceVersion: "provider-version-7",
    },
  ],
  channel: "organic",
  format: "video",
  pace: "daily",
  spokenCaptions: false,
};

const brandSnapshot = {
  schemaVersion: 2,
  workspaceId: "workspace",
  knowledgeRevision: 12,
  capturedAt: "2026-10-26T12:00:00.000Z",
  timezone: "UTC",
  timezoneSource: "utc-fallback",
  facts: { website: null, fields: {} },
  rules: [],
  promotion: null,
  sellingMode: "service",
  selectedMode: { mode: "service", description: null },
  pronunciation: { text: null, confirmed: false, audio: null },
  media: { completeness: "complete", assets: [] },
  contentHash: "a".repeat(64),
} as BrandConsumerSnapshotV2;

describe("Campaign review transitions", () => {
  it("persists only a snapshot verified by the owner ports in the caller transaction", async () => {
    const tx = { name: "AppTx" };
    const repository: CampaignReviewRepository = {
      replayCampaignReview: vi.fn(async () => null),
      submitCampaignReview: vi.fn(async (input) => ({
        campaign: { id: input.campaignId, state: "review" },
        briefId: "40000000-0000-4000-8000-000000000001",
      })),
      approveCampaign: vi.fn(),
    };
    const references = {
      lockResearchPrefix: vi.fn(async () => {}),
      prepareResearchReview: vi.fn(async () => ({
        researchEpoch: 0,
        selectedUseVersion: null,
      })),
      persistResearchReview: vi.fn(async () => {}),
      verifyResearchReview: vi.fn(async () => true),
      createVerifiedSnapshot: vi.fn(async (receivedTx: typeof tx) => {
        expect(receivedTx).toBe(tx);
        return snapshot;
      }),
      verifyApproval: vi.fn(async () => "allowed" as const),
      captureBrandSnapshot: vi.fn(async (receivedTx: typeof tx) => {
        expect(receivedTx).toBe(tx);
        return brandSnapshot;
      }),
    };
    const service = createCampaignReviewService(references);
    const result = await service.submitReview({
      tx,
      repository,
      scope: { workspaceId: "workspace", actorId: "owner" },
      campaignId: "campaign",
      expectedVersion: 7,
      idempotencyKey: "review-key",
      brandRef: { kind: "current", expectedKnowledgeRevision: 12 },
      authorizedWorkspace: {} as never,
    });
    expect(result).toMatchObject({ briefId: expect.any(String) });
    expect(repository.submitCampaignReview).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshot,
        brandSnapshot,
        brandReference: { kind: "current", expectedKnowledgeRevision: 12 },
        expectedVersion: 7,
        idempotencyKey: "review-key",
      }),
    );
  });

  it("replays a saved review before reading changing campaign or Brand state", async () => {
    const saved = {
      campaign: { id: "campaign", state: "review" },
      briefId: "40000000-0000-4000-8000-000000000001",
    };
    const repository: CampaignReviewRepository = {
      replayCampaignReview: vi.fn(async () => saved),
      submitCampaignReview: vi.fn(),
      approveCampaign: vi.fn(),
    };
    const references = {
      lockResearchPrefix: vi.fn(async () => {}),
      prepareResearchReview: vi.fn(async () => ({
        researchEpoch: 0,
        selectedUseVersion: null,
      })),
      persistResearchReview: vi.fn(async () => {}),
      verifyResearchReview: vi.fn(async () => true),
      createVerifiedSnapshot: vi.fn(),
      verifyApproval: vi.fn(async () => "allowed" as const),
      captureBrandSnapshot: vi.fn(),
    };
    const service = createCampaignReviewService(references);
    const result = await service.submitReview({
      tx: {},
      repository,
      scope: { workspaceId: "workspace", actorId: "owner" },
      campaignId: "campaign",
      expectedVersion: 7,
      idempotencyKey: "review-key",
      brandRef: { kind: "current", expectedKnowledgeRevision: 12 },
      authorizedWorkspace: {} as never,
    });
    expect(result).toBe(saved);
    expect(repository.replayCampaignReview).toHaveBeenCalledOnce();
    expect(references.createVerifiedSnapshot).not.toHaveBeenCalled();
    expect(references.captureBrandSnapshot).not.toHaveBeenCalled();
    expect(repository.submitCampaignReview).not.toHaveBeenCalled();
  });

  it("requires current Publishing approval verification before changing state", async () => {
    const repository: CampaignReviewRepository = {
      replayCampaignReview: vi.fn(async () => null),
      submitCampaignReview: vi.fn(),
      approveCampaign: vi.fn(async () => ({
        id: "campaign",
        state: "approved",
      })),
    };
    const verifyApproval = vi.fn(async () => "unavailable" as const);
    const service = createCampaignReviewService({
      lockResearchPrefix: vi.fn(async () => {}),
      prepareResearchReview: vi.fn(async () => ({
        researchEpoch: 0,
        selectedUseVersion: null,
      })),
      persistResearchReview: vi.fn(async () => {}),
      verifyResearchReview: vi.fn(async () => true),
      createVerifiedSnapshot: async () => null,
      verifyApproval,
      captureBrandSnapshot: async () => brandSnapshot,
    });
    await expect(
      service.approve({
        tx: {},
        repository,
        scope: { workspaceId: "workspace", actorId: "owner" },
        campaignId: "campaign",
        expectedVersion: 8,
        briefId: "brief",
        idempotencyKey: "approve-key",
      }),
    ).rejects.toMatchObject({ code: "DEPENDENCY_UNAVAILABLE", status: 503 });
    expect(verifyApproval).toHaveBeenCalledOnce();
    expect(repository.approveCampaign).not.toHaveBeenCalled();
  });
});

for (const mode of ["review", "approval"] as const)
  it(`denies cached ${mode} when exact research binding is no longer current`, async () => {
    const calls: string[] = [];
    const repository = {
      replayCampaignReview: async () => {
        calls.push("replay");
        return { campaign: { id: "campaign" }, briefId: "brief" };
      },
      replayCampaignApproval: async () => {
        calls.push("replay");
        return { id: "campaign" };
      },
      submitCampaignReview: vi.fn(),
      approveCampaign: vi.fn(),
    };
    const references = {
      lockResearchPrefix: async () => {
        calls.push("prefix");
      },
      prepareResearchReview: async () => ({}),
      persistResearchReview: vi.fn(),
      verifyResearchReview: async () => {
        calls.push("verify");
        return false;
      },
      createVerifiedSnapshot: async () => snapshot,
      verifyApproval: async () => "allowed" as const,
      captureBrandSnapshot: async () => brandSnapshot,
    };
    const service = createCampaignReviewService(references);
    const input = {
      tx: {},
      repository,
      scope: { workspaceId: "workspace", actorId: "owner" },
      campaignId: "campaign",
      expectedVersion: 1,
      idempotencyKey: "key",
      briefId: "brief",
      brandRef: { kind: "current" as const, expectedKnowledgeRevision: 12 },
      authorizedWorkspace: {} as never,
    };
    await expect(
      mode === "review" ? service.submitReview(input) : service.approve(input),
    ).rejects.toMatchObject({ code: "VERSION_CONFLICT" });
    expect(calls).toEqual(["prefix", "replay", "verify"]);
    expect(repository.submitCampaignReview).not.toHaveBeenCalled();
    expect(repository.approveCampaign).not.toHaveBeenCalled();
  });
it("awaits exact real brief binding and propagates insert failure to caller transaction", async () => {
  const draft = Object.freeze({ researchEpoch: 4, selectedUseVersion: 4 });
  const tx = {};
  const bind = vi.fn(async (_tx, _scope, _campaign, brief, binding) => {
    expect(_tx).toBe(tx);
    expect(brief).toBe("real-brief");
    expect(binding).toBe(draft);
    throw Error("binding fault");
  });
  const service = createCampaignReviewService({
    lockResearchPrefix: async () => {},
    prepareResearchReview: async () => draft,
    persistResearchReview: bind,
    verifyResearchReview: async () => true,
    createVerifiedSnapshot: async () => snapshot,
    verifyApproval: async () => "allowed" as const,
    captureBrandSnapshot: async () => brandSnapshot,
  });
  await expect(
    service.submitReview({
      tx,
      repository: {
        replayCampaignReview: async () => null,
        submitCampaignReview: async () => ({
          campaign: { id: "campaign" },
          briefId: "real-brief",
        }),
        approveCampaign: vi.fn(),
      },
      scope: { workspaceId: "workspace", actorId: "owner" },
      campaignId: "campaign",
      expectedVersion: 1,
      idempotencyKey: "key",
      brandRef: { kind: "current", expectedKnowledgeRevision: 12 },
      authorizedWorkspace: {} as never,
    }),
  ).rejects.toThrow("binding fault");
  expect(bind).toHaveBeenCalledOnce();
});
