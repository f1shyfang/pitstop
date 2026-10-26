import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/modules/brand/presentation/runtime", () => ({
  getBrandComposition: () => ({ service: {} }),
}));
vi.mock(
  "@/modules/brand/infrastructure/drizzle-brand-media-repository",
  () => ({ DrizzleBrandMediaRepository: class {} }),
);
vi.mock(
  "@/modules/brand/infrastructure/creative-ready-association-adapter",
  () => ({ createCreativeReadyAssociationAdapter: () => ({}) }),
);
vi.mock("@/modules/brand/application/brand-consumer-snapshot", () => ({
  captureBrandSnapshot: vi.fn(async (_tx, _workspace, revision) => ({
    schemaVersion: 2,
    knowledgeRevision: revision,
  })),
}));

import { captureBrandSnapshot } from "@/modules/brand/application/brand-consumer-snapshot";
import { GenerationValidationError } from "../application/generation-jobs";
import { captureCreativeBrandSnapshot } from "./brand-consumer";

const workspaceId = "40000000-0000-4000-8000-000000000001";
const actorId = "40000000-0000-4000-8000-000000000002";
const input = (expectedRevision: string) => ({
  tx: {
    appTx: {},
    workspaceContext: { workspaceId, actor: { userId: actorId } },
  } as never,
  workspaceId,
  actorId,
  expectedRevision,
  capturedAt: new Date("2026-10-26T00:00:00.000Z"),
});

describe("Creative Brand capture adapter revision validation", () => {
  beforeEach(() => vi.clearAllMocks());
  it("accepts the valid empty-kit revision zero at the actual capture boundary", async () => {
    await expect(
      captureCreativeBrandSnapshot(input("0")),
    ).resolves.toMatchObject({ schemaVersion: 2, knowledgeRevision: 0 });
    expect(captureBrandSnapshot).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ workspaceId, actor: { userId: actorId } }),
      0,
      input("0").capturedAt,
      expect.any(Object),
    );
  });

  it.each(["", "-1", "01", "1.5", "9007199254740992", "nope"])(
    "returns a typed validation failure for malformed revision %j",
    async (revision) => {
      await expect(
        captureCreativeBrandSnapshot(input(revision)),
      ).rejects.toBeInstanceOf(GenerationValidationError);
      expect(captureBrandSnapshot).not.toHaveBeenCalled();
    },
  );
});
