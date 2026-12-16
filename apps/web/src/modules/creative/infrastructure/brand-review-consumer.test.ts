import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { createEmptyProfile } from "@/modules/brand/domain/model";
import { GenerationConflictError } from "../application/generation-jobs";
import type { CreativeTransaction } from "../domain/contracts";
import { createPostgresGenerationAccess } from "./generation-access";
import type { CreativeSql } from "./postgres-creative-repository";

const h = vi.hoisted(() => ({
  getProfile: vi.fn(),
  listPage: vi.fn(),
  inspect: vi.fn(),
  requireWorkspace: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspaceInTransaction: h.requireWorkspace,
}));
vi.mock("@/modules/brand/presentation/runtime", () => ({
  getBrandComposition: () => ({ service: { getProfile: h.getProfile } }),
}));
vi.mock(
  "@/modules/brand/infrastructure/drizzle-brand-media-repository",
  () => ({
    DrizzleBrandMediaRepository: class {
      listPageState = h.listPage;
    },
  }),
);
vi.mock(
  "@/modules/brand/infrastructure/creative-ready-association-adapter",
  () => ({
    createCreativeReadyAssociationAdapter: () => ({ inspect: h.inspect }),
  }),
);
const workspaceId = "9f000000-0000-4000-8000-000000000001";
const actorId = "9f000000-0000-4000-8000-000000000002";
const assetId = "9f000000-0000-4000-8000-000000000003";
const context = {
  workspaceId,
  actor: {
    userId: actorId,
    clerkUserId: "controlled",
    sessionId: "controlled-session",
  },
  role: "member",
} as unknown as WorkspaceContext;
const profile = { ...createEmptyProfile(workspaceId), revision: 7 };
beforeEach(() => {
  vi.clearAllMocks();
  h.requireWorkspace.mockImplementation(async () => context);
  h.getProfile.mockResolvedValue(profile);
  h.listPage.mockResolvedValue({
    profileId: workspaceId,
    revision: 7,
    hasMore: false,
    items: [
      {
        id: assetId,
        workspaceId,
        profileId: workspaceId,
        assetId,
        assetVersion: "1",
        usage: "general_photo",
        productId: null,
        ordinal: 0,
        createdAt: "2026-01-01T00:00:00Z",
      },
    ],
  });
  h.inspect.mockResolvedValue([
    {
      workspaceId,
      assetId,
      version: "1",
      status: "ready",
      mimeType: "image/png",
      measuredBytes: 123,
      durationSeconds: null,
    },
  ]);
});
function transaction(member = true) {
  let n = 0;
  const execute = vi.fn(async () =>
    ++n % 2
      ? member
        ? [{ userId: actorId }]
        : []
      : [{ isolation: "repeatable read" }],
  );
  return {
    appTx: { execute } as unknown as AppTx,
    workspaceContext: context,
    unsafe: vi.fn(),
  } as CreativeTransaction;
}
const read = () => {
  const method = createPostgresGenerationAccess(
    {} as CreativeSql,
  ).readCurrentBrand;
  if (!method) throw Error("Current Brand snapshot reader missing");
  return method;
};
describe("Creative current Brand snapshot reader", () => {
  it("uses actual canonical Brand capture and the same member AppTx for all reads", async () => {
    const tx = transaction();
    const capturedAt = new Date("2026-01-01T12:00:00Z");
    const snapshot = await read()({ tx, workspaceId, actorId, capturedAt });
    expect(snapshot).toMatchObject({
      schemaVersion: 2,
      workspaceId,
      knowledgeRevision: 7,
      capturedAt: capturedAt.toISOString(),
      media: { completeness: "complete", assets: [{ assetId, version: "1" }] },
    });
    expect(snapshot.contentHash).toMatch(/^[a-f0-9]{64}$/);
    for (const call of h.getProfile.mock.calls)
      expect(call).toEqual([workspaceId, tx.appTx]);
    expect(h.requireWorkspace).toHaveBeenCalledWith(
      tx.appTx,
      context.actor,
      workspaceId,
      "member",
    );
    expect(h.listPage.mock.calls[0][1]).toBe(tx.appTx);
    expect(h.inspect.mock.calls[0][0]).toBe(tx.appTx);
    expect(tx.unsafe).not.toHaveBeenCalled();
  });
  it.each(["foreign-workspace", "foreign-actor", "unbound"])(
    "does not read private Brand data for a mismatched transaction: %s",
    async (kind) => {
      const tx = transaction();
      await expect(
        read()({
          tx: kind === "unbound" ? { unsafe: vi.fn() } : tx,
          workspaceId: kind === "foreign-workspace" ? assetId : workspaceId,
          actorId: kind === "foreign-actor" ? assetId : actorId,
          capturedAt: new Date(),
        }),
      ).rejects.toThrow(/authorized/);
      expect(h.getProfile).not.toHaveBeenCalled();
      expect(h.inspect).not.toHaveBeenCalled();
    },
  );
  it("rechecks current membership before returning the canonical capture", async () => {
    await expect(
      read()({
        tx: transaction(false),
        workspaceId,
        actorId,
        capturedAt: new Date(),
      }),
    ).rejects.toThrow();
    expect(h.inspect).not.toHaveBeenCalled();
  });
  it("rejects a stale aggregate rather than presenting it as current", async () => {
    h.getProfile
      .mockResolvedValueOnce(profile)
      .mockResolvedValue({ ...profile, revision: 8 });
    await expect(
      read()({
        tx: transaction(),
        workspaceId,
        actorId,
        capturedAt: new Date(),
      }),
    ).rejects.toBeInstanceOf(GenerationConflictError);
    expect(h.inspect).not.toHaveBeenCalled();
  });
});
