import { describe, expect, it } from "vitest";
import {
  assertBriefSnapshotSize,
  normalizedText,
  validateAngleName,
} from "./contracts";
import {
  assertCampaignReady,
  type BriefReadyContext,
  type CampaignDraft,
  createBriefSnapshot,
} from "./model";

describe("planning input contracts", () => {
  it("normalizes names and rejects normalization expansion past the code point limit", () => {
    expect(normalizedText("  Cafe\u0301   Plan ")).toBe("café plan");
    expect(validateAngleName(" New   angle ").normalizedName).toBe("new angle");
    expect(() => validateAngleName("ﬃ".repeat(41))).toThrow(
      "Normalized angle name is too long",
    );
  });

  it("measures canonical snapshot size as UTF-8 bytes", () => {
    const exact = { value: "é".repeat(16_377) };
    expect(
      new TextEncoder().encode(JSON.stringify(exact)).byteLength,
    ).toBeLessThan(32_768);
    expect(() =>
      assertBriefSnapshotSize({ value: "é".repeat(16_390) }),
    ).toThrow("32 KiB");
  });

  it("requires five active described angles and usable accounts for review", () => {
    const campaign: CampaignDraft = {
      id: "campaign",
      workspaceId: "workspace",
      version: 1,
      state: "draft",
      audienceId: "audience",
      objectiveText: "Build awareness",
      objectiveVersion: 2,
      audienceSnapshot: { label: "People", version: 1 },
      angleIds: ["1", "2", "3", "4", "5"],
      accountRefs: [{ kind: "organic", id: "acct", sourceVersion: "4" }],
      channel: "organic",
      format: "mix",
      pace: "daily",
      spokenCaptions: true,
      currentStep: 5,
      reviewBriefId: null,
      archivedAt: null,
    };
    const context: BriefReadyContext = {
      objective: { text: "Build awareness", version: 2 },
      audience: { id: "audience", label: "People", version: 1, active: true },
      angles: campaign.angleIds.map((id) => ({
        id,
        name: `Angle ${id}`,
        description: "Describe this angle",
        provenance: "manual",
        active: true,
      })),
      accountStatus: new Map([
        ["organic:acct", { connected: true, usable: true, sourceVersion: "4" }],
      ]),
    };
    expect(() => assertCampaignReady(campaign, context)).not.toThrow();
    expect(createBriefSnapshot(campaign, context).angles).toHaveLength(5);
    context.angles[0]!.active = false;
    expect(() => assertCampaignReady(campaign, context)).toThrow(
      "five distinct active angles",
    );
  });
});
