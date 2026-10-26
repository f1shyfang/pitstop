import { describe, expect, it, vi } from "vitest";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { type BrandProfile, createEmptyProfile } from "../domain/model";
import {
  BRAND_SNAPSHOT_MAX_BYTES,
  type BrandSnapshotAuthorizedWorkspace,
  BrandSnapshotCaptureError,
  captureBrandSnapshot,
} from "./brand-consumer-snapshot";

vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspaceInTransaction: vi.fn(
    async (_tx: AppTx, actor: WorkspaceContext["actor"], id: string) => ({
      workspaceId: id,
      actor,
      role: "member" as const,
    }),
  ),
}));

const workspaceId = "a7e8b14f-2f93-4a12-a5ea-fc3f908f5fc4";
const actorId = "2c4f1ac3-9514-4869-bd89-e2d7a2bdf8de";
function makeTransaction(
  isolation = "repeatable read",
  membershipExists = true,
): AppTx {
  let statement = 0;
  return {
    execute: vi.fn(async () => {
      statement += 1;
      if (statement % 2 === 1)
        return membershipExists ? [{ userId: actorId }] : [];
      return [{ isolation }];
    }),
  } as unknown as AppTx;
}
const transaction = makeTransaction();
const authorizedWorkspace = {
  workspaceId,
  actor: {
    userId: actorId,
    clerkUserId: "clerk-user",
    sessionId: "session",
  },
  role: "member",
} as unknown as BrandSnapshotAuthorizedWorkspace;

function profile(overrides: Partial<BrandProfile> = {}): BrandProfile {
  return {
    ...createEmptyProfile(workspaceId),
    revision: 7,
    website: {
      value: "https://example.test/",
      provenance: { source: "user", actorId },
    },
    fields: {
      name: {
        value: "Example",
        provenance: {
          source: "extraction",
          jobId: workspaceId,
          sourceUrl: "https://example.test/",
          retrievedAt: "2026-01-02T03:04:05.000Z",
        },
      },
    },
    rules: [
      {
        id: "rule-b",
        kind: "do",
        text: "Keep it clear",
        normalizedText: "keep it clear",
        ordinal: 1,
      },
      {
        id: "rule-a",
        kind: "do",
        text: "Be accurate",
        normalizedText: "be accurate",
        ordinal: 0,
      },
    ],
    promotion: { text: "Winter offer", lastDay: "2026-01-02" },
    ...overrides,
  };
}

function link(index: number, productId: string | null = null) {
  return {
    id: `link-${index}`,
    workspaceId,
    profileId: "profile-1",
    assetId: `asset-${index}`,
    assetVersion: `v${index}`,
    usage: productId ? ("product_image" as const) : ("general_photo" as const),
    productId,
    ordinal: index,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function inspection(asset: { assetId: string; version: string }) {
  return {
    workspaceId,
    assetId: asset.assetId,
    version: asset.version,
    status: "ready" as const,
    mimeType: "image/jpeg",
    measuredBytes: 1234,
    durationSeconds: null,
  };
}

function services(
  current: BrandProfile,
  listPageState = vi.fn().mockResolvedValue({
    profileId: "profile-1",
    revision: current.revision,
    items: [],
    hasMore: false,
  }),
  inspect = vi.fn(
    async (
      _tx: AppTx,
      _workspaceId: string,
      requested: Array<{ assetId: string; version: string }>,
    ) => requested.map(inspection),
  ),
) {
  return {
    brand: { getProfile: vi.fn(async () => current) },
    mediaRepository: { listPageState } as never,
    readyAssociation: { inspect } as never,
  };
}

describe("captureBrandSnapshot", () => {
  it("uses the authorized AppTx, reads all association pages, and inspects in batches of at most 50", async () => {
    const links = Array.from({ length: 51 }, (_, index) => link(index));
    const listPageState = vi
      .fn()
      .mockResolvedValueOnce({
        profileId: "profile-1",
        revision: 7,
        items: links.slice(0, 50),
        hasMore: true,
      })
      .mockResolvedValueOnce({
        profileId: "profile-1",
        revision: 7,
        items: links.slice(50),
        hasMore: false,
      });
    const inspect = vi.fn(
      async (
        _tx: AppTx,
        _workspaceId: string,
        requested: Array<{ assetId: string; version: string }>,
      ) => requested.map(inspection),
    );
    const deps = services(profile(), listPageState, inspect);

    const result = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T23:59:59.000Z"),
      deps,
    );

    expect(deps.brand.getProfile).toHaveBeenCalledTimes(2);
    expect(requireWorkspaceInTransaction).toHaveBeenCalledWith(
      transaction,
      authorizedWorkspace.actor,
      workspaceId,
      "member",
    );
    expect(deps.brand.getProfile).toHaveBeenNthCalledWith(
      1,
      workspaceId,
      transaction,
    );
    expect(listPageState).toHaveBeenNthCalledWith(1, workspaceId, transaction, {
      limit: 50,
    });
    expect(listPageState).toHaveBeenNthCalledWith(2, workspaceId, transaction, {
      limit: 50,
      afterId: "link-49",
    });
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(inspect.mock.calls.map((call) => call[2].length)).toEqual([50, 1]);
    expect(inspect.mock.calls.every((call) => call[0] === transaction)).toBe(
      true,
    );
    expect(result.schemaVersion).toBe(2);
    expect(result.knowledgeRevision).toBe(7);
    expect(result.capturedAt).toBe("2026-01-02T23:59:59.000Z");
    expect(result.timezoneSource).toBe("utc-fallback");
    expect(result.promotion).toEqual({
      text: "Winter offer",
      lastDay: "2026-01-02",
    });
    expect(result.rules.map((rule) => rule.id)).toEqual(["rule-a", "rule-b"]);
    expect(result.media.assets).toHaveLength(51);
    expect(result.media.completeness).toBe("complete");
    expect(JSON.stringify(result)).not.toContain("previewUrl");
  });

  it("marks unavailable media explicitly rather than claiming a complete media view", async () => {
    const result = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T12:00:00.000Z"),
      { brand: { getProfile: vi.fn(async () => profile()) } },
    );

    expect(result.media).toEqual({
      completeness: "unavailable",
      assets: [],
    });
    expect(result.pronunciation.confirmed).toBe(false);
  });

  it("marks an expired promotion from the supplied UTC capture date", async () => {
    const result = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-03T00:00:00.000Z"),
      services(profile()),
    );
    expect(result.promotion).toBeNull();
  });

  it("selects only service content and excludes product assets in service mode", async () => {
    const productId = "8e773fed-1adf-43f3-9aa5-d68622235291";
    const source = profile({
      sellingMode: "service",
      serviceDescription: {
        value: "Repairs",
        provenance: { source: "user", actorId },
      },
    });
    const listPageState = vi.fn().mockResolvedValue({
      profileId: "profile-1",
      revision: 7,
      items: [link(1, productId)],
      hasMore: false,
    });
    const inspect = vi.fn();
    const result = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T12:00:00.000Z"),
      services(source, listPageState, inspect),
    );
    expect(result.selectedMode).toEqual({
      mode: "service",
      description: source.serviceDescription,
    });
    expect(result.media).toEqual({ completeness: "complete", assets: [] });
    expect(inspect).not.toHaveBeenCalled();
  });

  it("chooses the first ready ordered product photo as main and carries demo refs", async () => {
    const productId = "8e773fed-1adf-43f3-9aa5-d68622235291";
    const source = profile({
      products: [
        {
          id: productId,
          name: "Product",
          description: "",
          priceDisplay: "",
          archivedAt: null,
          revision: 1,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    const photo1 = link(1, productId);
    const photo2 = { ...link(2, productId), ordinal: 2 };
    const demo = { ...link(3, productId), usage: "demo" as const, ordinal: 0 };
    const listPageState = vi.fn().mockResolvedValue({
      profileId: "profile-1",
      revision: 7,
      items: [photo1, photo2, demo],
      hasMore: false,
    });
    const result = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T12:00:00.000Z"),
      services(source, listPageState),
    );
    const product =
      result.selectedMode.mode === "products"
        ? result.selectedMode.products[0]
        : undefined;
    expect(product?.photos.map((item) => [item.assetId, item.isMain])).toEqual([
      ["asset-1", true],
      ["asset-2", false],
    ]);
    expect(product?.demo?.assetId).toBe("asset-3");
  });

  it("keeps content hash stable across capture times and changes it when content changes", async () => {
    const source = profile();
    const noLinks = () =>
      services(
        source,
        vi.fn().mockResolvedValue({
          profileId: "profile-1",
          revision: 7,
          items: [],
          hasMore: false,
        }),
      );
    const one = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T00:00:00.000Z"),
      noLinks(),
    );
    const two = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T00:01:00.000Z"),
      noLinks(),
    );
    expect(one.capturedAt).not.toBe(two.capturedAt);
    expect(one.contentHash).toBe(two.contentHash);

    source.fields.name = {
      value: "Changed",
      provenance: { source: "user", actorId },
    };
    const changed = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T00:00:00.000Z"),
      noLinks(),
    );
    expect(changed.contentHash).not.toBe(one.contentHash);
  });

  it("rejects an expected knowledge revision that is already stale", async () => {
    await expect(
      captureBrandSnapshot(
        transaction,
        authorizedWorkspace,
        6,
        new Date("2026-01-02T12:00:00.000Z"),
        services(profile()),
      ),
    ).rejects.toMatchObject({ code: "KNOWLEDGE_CHANGED" });
  });

  it("fails closed when the supplied transaction is not repeatable-read or serializable", async () => {
    const readCommittedTransaction = makeTransaction("read committed");
    await expect(
      captureBrandSnapshot(
        readCommittedTransaction,
        authorizedWorkspace,
        7,
        new Date("2026-01-02T12:00:00.000Z"),
        services(profile()),
      ),
    ).rejects.toMatchObject({ code: "INCONSISTENT_TRANSACTION" });
  });

  it("rejects a workspace context with no current membership row to lock", async () => {
    await expect(
      captureBrandSnapshot(
        makeTransaction("repeatable read", false),
        authorizedWorkspace,
        7,
        new Date("2026-01-02T12:00:00.000Z"),
        services(profile()),
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("fails closed if Identity cannot revalidate current membership in the supplied transaction", async () => {
    vi.mocked(requireWorkspaceInTransaction).mockRejectedValueOnce(
      new Error("workspace membership revoked"),
    );
    await expect(
      captureBrandSnapshot(
        transaction,
        authorizedWorkspace,
        7,
        new Date("2026-01-02T12:00:00.000Z"),
        services(profile()),
      ),
    ).rejects.toThrow("workspace membership revoked");
  });

  it("fails if the aggregate changes during capture", async () => {
    const before = profile();
    const after = { ...before, revision: before.revision + 1 };
    const getProfile = vi
      .fn()
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(after);
    const listPageState = vi.fn().mockResolvedValue({
      profileId: "profile-1",
      revision: before.revision,
      items: [],
      hasMore: false,
    });

    await expect(
      captureBrandSnapshot(
        transaction,
        authorizedWorkspace,
        7,
        new Date("2026-01-02T12:00:00.000Z"),
        {
          brand: { getProfile },
          mediaRepository: { listPageState } as never,
          readyAssociation: { inspect: vi.fn() } as never,
        },
      ),
    ).rejects.toMatchObject({ code: "KNOWLEDGE_CHANGED" });
  });

  it("fails explicitly when the serialized snapshot exceeds 2 MiB", async () => {
    const huge = profile({
      fields: {
        name: {
          value: "x".repeat(BRAND_SNAPSHOT_MAX_BYTES + 20),
          provenance: { source: "user", actorId },
        },
      },
    });
    const listPageState = vi.fn().mockResolvedValue({
      profileId: "profile-1",
      revision: 7,
      items: [],
      hasMore: false,
    });
    await expect(
      captureBrandSnapshot(
        transaction,
        authorizedWorkspace,
        7,
        new Date("2026-01-02T12:00:00.000Z"),
        services(huge, listPageState),
      ),
    ).rejects.toMatchObject({ code: "SNAPSHOT_TOO_LARGE" });
  });

  it("rejects an invalid capture timestamp", async () => {
    await expect(
      captureBrandSnapshot(
        transaction,
        authorizedWorkspace,
        7,
        new Date(Number.NaN),
        services(profile()),
      ),
    ).rejects.toBeInstanceOf(BrandSnapshotCaptureError);
  });
});
