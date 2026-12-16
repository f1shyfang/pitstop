import { describe, expect, it, vi } from "vitest";
import { existingEffectIsEligible } from "./existing-effect-policy";
import {
  createGeneratedOutputDeletionService,
  type GeneratedOutputDeletionRepository,
} from "./generated-output-deletion";

const principal = {
  workspaceId: "workspace",
  actorId: "member",
  permissions: new Set<"archive">(["archive"]),
};
const input = {
  mediaId: "asset",
  expectedVersion: 4,
  idempotencyKey: "delete-0001",
};
function fixture() {
  const admit = vi.fn().mockResolvedValue({
    deletionId: "deletion",
    assetId: "asset",
    sourceVersion: 4,
  });
  const repository: GeneratedOutputDeletionRepository = {
    replay: vi.fn().mockResolvedValue(null),
    admit,
  };
  return {
    repository,
    admit,
    service: createGeneratedOutputDeletionService(repository),
  };
}
describe("captured output deletion admission", () => {
  it("reproduces refusal of captured cleanup without a durable admission", () => {
    expect(
      existingEffectIsEligible(
        {
          id: "job",
          execution_state: "output_verified",
          settlement_state: "captured",
          provider_key: "replicate",
          provider_external_id: "original",
          reservation_id: "paid",
          reserve_intent_at: null,
          materialization_intents: { "0": { cleanupState: "pending" } },
          output_quota_state: "committed",
        },
        { kind: "cleanup", operation_key: "creative:job:output-cleanup" },
        "claim_existing_work",
      ),
    ).toBe(false);
  });
  it("returns an immutable receipt and replays it after the output version changed", async () => {
    const f = fixture();
    expect(await f.service.admit(principal, input)).toEqual({
      deletionId: "deletion",
      assetId: "asset",
      sourceVersion: 4,
    });
    const hash = f.admit.mock.calls[0][2];
    vi.mocked(f.repository.replay).mockResolvedValue({
      deletionId: "deletion",
      assetId: "asset",
      sourceVersion: 4,
      requestedBy: "member",
      requestHash: hash,
    });
    expect(await f.service.admit(principal, input)).toEqual({
      deletionId: "deletion",
      assetId: "asset",
      sourceVersion: 4,
    });
    expect(f.admit).toHaveBeenCalledTimes(1);
    await expect(
      f.service.admit(principal, { ...input, expectedVersion: 5 }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      f.service.admit({ ...principal, actorId: "other" }, input),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(f.admit).toHaveBeenCalledTimes(1);
  });
  it("denies missing archive permission before admission or replay", async () => {
    const f = fixture();
    await expect(
      f.service.admit({ ...principal, permissions: new Set() }, input),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.repository.replay).not.toHaveBeenCalled();
    expect(f.admit).not.toHaveBeenCalled();
  });
});
