import { describe, expect, it, vi } from "vitest";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const evidenceId = "10000000-0000-4000-8000-000000000002";
const repository = new IntelligenceRepository(async () => {
  throw new Error("Evidence detail must use the supplied transaction");
});

describe("evidence detail provenance", () => {
  it.each([
    {
      kind: "manual_customer",
      origin: "provider",
      provider: "tavily",
      provider_version: "search",
    },
    {
      kind: "trend_source",
      origin: "provider",
      provider: "tavily",
      provider_version: "search",
    },
    {
      kind: "competitor_ad",
      origin: "provider",
      provider: "meta_ad_library",
      provider_version: "v1.0",
    },
    {
      kind: "manual_customer",
      origin: "manual",
      provider: null,
      provider_version: null,
    },
  ])(
    "retains $kind / $provider provenance without claiming verified content",
    async (provenance) => {
      const row = {
        id: evidenceId,
        ...provenance,
        current_revision: 2,
        version: 3,
        excerpt:
          "An attributed observation, not independently verified content",
        reference_url: "https://example.com/source",
        observed_at: null,
        captured_at: new Date("2026-11-05T00:00:00Z"),
        external_id: provenance.provider ? "provider-source-id" : null,
      };
      const execute = vi.fn(async () => [row]);
      const detail = await repository.getEvidence(
        { execute } as AppTxExecutor,
        workspaceId,
        evidenceId,
      );
      expect(detail).toEqual({ ...row, verified: false });
      expect(execute).toHaveBeenCalledTimes(1);
      expect(row).not.toHaveProperty("verified");
    },
  );

  it("does not create a provenance DTO for missing or filtered-out evidence", async () => {
    const tx = { execute: vi.fn(async () => []) } as AppTxExecutor;
    await expect(
      repository.getEvidence(tx, workspaceId, evidenceId),
    ).rejects.toMatchObject({ code: "not_found" });
  });
});
