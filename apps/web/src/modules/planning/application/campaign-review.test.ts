import { describe, expect, it, vi } from "vitest";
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

describe("Campaign review transitions", () => {
  it("persists only a snapshot verified by the owner ports in the caller transaction", async () => {
    const tx = { name: "AppTx" };
    const repository: CampaignReviewRepository = {
      submitCampaignReview: vi.fn(async (input) => ({
        campaign: { id: input.campaignId, state: "review" },
        briefId: "40000000-0000-4000-8000-000000000001",
      })),
      approveCampaign: vi.fn(),
    };
    const references = {
      createVerifiedSnapshot: vi.fn(async (receivedTx: typeof tx) => {
        expect(receivedTx).toBe(tx);
        return snapshot;
      }),
      verifyApproval: vi.fn(async () => "allowed" as const),
    };
    const service = createCampaignReviewService(references);
    const result = await service.submitReview({
      tx,
      repository,
      scope: { workspaceId: "workspace", actorId: "owner" },
      campaignId: "campaign",
      expectedVersion: 7,
      idempotencyKey: "review-key",
    });
    expect(result).toMatchObject({ briefId: expect.any(String) });
    expect(repository.submitCampaignReview).toHaveBeenCalledWith(
      expect.objectContaining({
        snapshot,
        expectedVersion: 7,
        idempotencyKey: "review-key",
      }),
    );
  });

  it("requires current Publishing approval verification before changing state", async () => {
    const repository: CampaignReviewRepository = {
      submitCampaignReview: vi.fn(),
      approveCampaign: vi.fn(async () => ({
        id: "campaign",
        state: "approved",
      })),
    };
    const verifyApproval = vi.fn(async () => "unavailable" as const);
    const service = createCampaignReviewService({
      createVerifiedSnapshot: async () => null,
      verifyApproval,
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
