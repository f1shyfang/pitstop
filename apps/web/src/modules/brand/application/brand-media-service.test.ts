import { describe, expect, it } from "vitest";
import { notFoundError } from "../domain/errors";
import type { BrandMediaLink } from "../domain/media";
import {
  type BrandAssetInspection,
  BrandMediaService,
  type ReadyBrandAsset,
} from "./brand-media-service";

const workspaceId = "00000000-0000-4000-8000-000000000101";
const profileId = "00000000-0000-4000-8000-000000000102";
const actorId = "00000000-0000-4000-8000-000000000103";
const assetId = "00000000-0000-4000-8000-000000000104";
const tx = {};

function makeHarness(
  input: {
    status?: "ready" | "pending" | "failed" | "revoked" | "foreign" | "stale";
    foreignWorkspace?: boolean;
    initialLinks?: BrandMediaLink[];
    readyResponse?: "partial" | "empty" | "duplicate" | "wrong_usage";
    activeProductCount?: number;
    failLinkInsertAt?: number;
  } = {},
) {
  const links: BrandMediaLink[] = [...(input.initialLinks ?? [])];
  const products: unknown[] = [];
  let readinessChecks = 0;
  let mutationCount = 0;
  let linkInsertions = 0;
  const inspectionBatchSizes: number[] = [];
  const repository = {
    mutate: async (
      _transaction: object,
      _command: unknown,
      apply: (transaction: object, profileId: string) => Promise<unknown>,
    ) => {
      mutationCount += 1;
      const oldLinks = [...links];
      const oldProducts = [...products];
      try {
        return {
          revision: 1,
          result: await apply(tx, profileId),
          replayed: false,
        };
      } catch (error) {
        links.splice(0, links.length, ...oldLinks);
        products.splice(0, products.length, ...oldProducts);
        throw error;
      }
    },
    countActiveProducts: async () =>
      input.activeProductCount ?? products.length,
    insertProduct: async (
      _transaction: object,
      _workspace: string,
      _profile: string,
      product: unknown,
    ) => {
      products.push(product);
    },
    list: async () => links,
    listState: async () => ({ revision: 1, items: links }),
    listPageState: async (
      _workspace: string,
      _transaction: object,
      input: {
        limit: number;
        usage?: string;
        productId?: string | null;
        afterId?: string;
      },
    ) => {
      const filtered = links.filter(
        (link) =>
          (!input.usage || link.usage === input.usage) &&
          (input.productId === undefined || link.productId === input.productId),
      );
      const start = input.afterId
        ? filtered.findIndex((link) => link.id === input.afterId) + 1
        : 0;
      const items = filtered.slice(start, start + input.limit);
      return {
        profileId,
        revision: 1,
        items,
        hasMore: start + items.length < filtered.length,
      };
    },
    listCollectionState: async (
      _transaction: object,
      workspace: string,
      currentProfileId: string,
      usage: string,
      productId: string | null,
      limit: number,
    ) => {
      const collection = links
        .filter(
          (link) =>
            link.workspaceId === workspace &&
            link.profileId === currentProfileId &&
            link.usage === usage &&
            link.productId === productId,
        )
        .sort((a, b) => a.ordinal - b.ordinal);
      return {
        items: collection.slice(0, limit),
        hasMore: collection.length > limit,
      };
    },
    nextOrdinal: async (
      _transaction: object,
      workspace: string,
      currentProfileId: string,
      usage: string,
      productId: string | null,
    ) =>
      Math.max(
        -1,
        ...links
          .filter(
            (link) =>
              link.workspaceId === workspace &&
              link.profileId === currentProfileId &&
              link.usage === usage &&
              link.productId === productId,
          )
          .map((link) => link.ordinal),
      ) + 1,
    productImagesForMain: async (
      _transaction: object,
      _workspace: string,
      _profile: string,
      productId: string,
      limit: number,
    ) =>
      links
        .filter(
          (link) =>
            link.usage === "product_image" && link.productId === productId,
        )
        .slice(0, limit),
    findLink: async (
      _transaction: object,
      _workspaceId: string,
      _profileId: string,
      id: string,
    ) => links.find((link) => link.id === id) ?? null,
    activeProduct: async () => true,
    productExists: async () => true,
    insertLink: async (
      _transaction: object,
      values: Omit<BrandMediaLink, "id" | "createdAt" | "ordinal"> & {
        ordinal?: number;
        id?: string;
      },
    ) => {
      linkInsertions += 1;
      if (input.failLinkInsertAt === linkInsertions)
        throw new Error("simulated association insert failure");
      const link: BrandMediaLink = {
        ...values,
        id: values.id!,
        ordinal: values.ordinal ?? links.length,
        createdAt: "2026-10-24T00:00:00.000Z",
      };
      links.push(link);
      return link;
    },
    replaceLinkAsset: async (
      _transaction: object,
      current: BrandMediaLink,
      replacement: { assetId: string; assetVersion: string },
    ) => {
      const index = links.findIndex((item) => item.id === current.id);
      if (index < 0) throw notFoundError();
      const updated = { ...links[index]!, ...replacement };
      links[index] = updated;
      return updated;
    },
    deleteLink: async (_transaction: object, current: BrandMediaLink) => {
      const index = links.findIndex((item) => item.id === current.id);
      if (index < 0) return false;
      links.splice(index, 1);
      return true;
    },
  };
  const status = input.status ?? "ready";
  const ready = {
    associationLimit: async () => 50,
    withReadyAssociation: async <T>(
      _transaction: object,
      requested: Array<{
        workspaceId: string;
        assetId: string;
        usage: string;
        expectedVersion?: string;
      }>,
      persist: (assets: ReadyBrandAsset[]) => Promise<T>,
    ) => {
      readinessChecks += 1;
      if (status !== "ready" || input.foreignWorkspace) throw notFoundError();
      const descriptors = requested.map((asset) => ({
        workspaceId: asset.workspaceId,
        assetId: asset.assetId,
        version: "creative-authoritative-v7",
        status: "ready" as const,
        usage: (input.readyResponse === "wrong_usage"
          ? "general_photo"
          : asset.usage) as ReadyBrandAsset["usage"],
        mimeType: "image/webp",
        measuredBytes: 12345,
        durationSeconds: null,
      }));
      if (input.readyResponse === "empty") return persist([]);
      if (input.readyResponse === "partial")
        return persist(
          descriptors.slice(0, Math.max(0, descriptors.length - 1)),
        );
      if (input.readyResponse === "duplicate")
        return persist([descriptors[0]!, descriptors[0]!]);
      return persist(descriptors);
    },
    inspect: async (
      _transaction: object,
      _workspaceId: string,
      assets: Array<{ assetId: string; version: string }>,
    ): Promise<BrandAssetInspection[]> => {
      inspectionBatchSizes.push(assets.length);
      return assets.map((asset) => ({
        ...asset,
        workspaceId: input.foreignWorkspace
          ? "00000000-0000-4000-8000-000000000999"
          : workspaceId,
        status,
        mimeType: status === "ready" ? "image/webp" : null,
        measuredBytes: status === "ready" ? 12345 : null,
        durationSeconds: null,
      }));
    },
    privatePreview: async () => "https://private-preview.invalid/signed-token",
  };
  return {
    service: new BrandMediaService(repository as never, ready),
    repository,
    links,
    readinessChecks: () => readinessChecks,
    inspectionBatchSizes: () => [...inspectionBatchSizes],
    products,
    mutationCount: () => mutationCount,
  };
}

const command = {
  transaction: tx,
  workspaceId,
  profileId,
  actorId,
  idempotencyKey: "00000000-0000-4000-8000-000000000105",
  expectedRevision: 0,
};

describe("Brand media associations", () => {
  it("submits a product with ordered photos and one demo in one mutation", async () => {
    const harness = makeHarness();
    const photoA = "00000000-0000-4000-8000-000000000121";
    const photoB = "00000000-0000-4000-8000-000000000122";
    const demo = "00000000-0000-4000-8000-000000000123";
    const result = await harness.service.submitProduct(command, {
      expectedRevision: 0,
      name: "Countertop mixer",
      photos: [
        { assetId: photoA, expectedAssetVersion: "photo-v1" },
        { assetId: photoB, expectedAssetVersion: "photo-v2" },
      ],
      demo: { assetId: demo, expectedAssetVersion: "demo-v3" },
    });

    expect(result.revision).toBe(1);
    expect(harness.mutationCount()).toBe(1);
    expect(result.result).toMatchObject({ name: "Countertop mixer" });
    expect(harness.products).toHaveLength(1);
    expect(
      harness.links.map(({ usage, assetId: id, ordinal }) => ({
        usage,
        id,
        ordinal,
      })),
    ).toEqual([
      { usage: "product_image", id: photoA, ordinal: 0 },
      { usage: "product_image", id: photoB, ordinal: 1 },
      { usage: "demo", id: demo, ordinal: 0 },
    ]);
    expect(harness.readinessChecks()).toBe(1);
  });

  it("allows text-only creation and rejects an over-limit active catalogue", async () => {
    const textOnly = makeHarness();
    await textOnly.service.submitProduct(command, {
      expectedRevision: 0,
      name: "Service kit",
    });
    expect(textOnly.products).toHaveLength(1);
    expect(textOnly.links).toHaveLength(0);
    expect(textOnly.readinessChecks()).toBe(0);
    expect(textOnly.mutationCount()).toBe(1);

    const full = makeHarness({ activeProductCount: 24 });
    await expect(
      full.service.submitProduct(command, {
        expectedRevision: 0,
        name: "25th product",
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect(full.products).toHaveLength(0);
  });

  it("rolls back product and all selected associations when a reference is unavailable", async () => {
    const harness = makeHarness({ foreignWorkspace: true });
    await expect(
      harness.service.submitProduct(command, {
        expectedRevision: 0,
        name: "Unavailable asset",
        photos: [{ assetId, expectedAssetVersion: "expected-v1" }],
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(harness.products).toHaveLength(0);
    expect(harness.links).toHaveLength(0);
  });

  it("rolls back the staged product when a later association insert fails", async () => {
    const harness = makeHarness({ failLinkInsertAt: 2 });
    await expect(
      harness.service.submitProduct(command, {
        expectedRevision: 0,
        name: "Rollback after first photo",
        photos: [
          {
            assetId: "00000000-0000-4000-8000-000000000124",
            expectedAssetVersion: "photo-v1",
          },
          {
            assetId: "00000000-0000-4000-8000-000000000125",
            expectedAssetVersion: "photo-v2",
          },
        ],
      }),
    ).rejects.toThrow("simulated association insert failure");
    expect(harness.mutationCount()).toBe(1);
    expect(harness.products).toHaveLength(0);
    expect(harness.links).toHaveLength(0);
  });

  it("enforces the combined 20-file selection limit and exact ready versions", async () => {
    const harness = makeHarness();
    const photos = Array.from({ length: 20 }, (_, index) => ({
      assetId: `00000000-0000-4000-8000-${(300 + index).toString().padStart(12, "0")}`,
      expectedAssetVersion: "v1",
    }));
    await expect(
      harness.service.submitProduct(command, {
        expectedRevision: 0,
        name: "Too much media",
        photos,
        demo: {
          assetId: "00000000-0000-4000-8000-000000000500",
          expectedAssetVersion: "v1",
        },
      }),
    ).rejects.toThrow();
    await expect(
      harness.service.submitProduct(command, {
        expectedRevision: 0,
        name: "Missing expected version",
        photos: [{ assetId, expectedAssetVersion: "" }],
      }),
    ).rejects.toThrow();
    expect(harness.products).toHaveLength(0);
  });

  it("allows 20 ordered photos when there is no demo selection", async () => {
    const harness = makeHarness();
    const photos = Array.from({ length: 20 }, (_, index) => ({
      assetId: `00000000-0000-4000-8000-${(600 + index).toString().padStart(12, "0")}`,
      expectedAssetVersion: "v1",
    }));
    const result = await harness.service.submitProduct(command, {
      expectedRevision: 0,
      name: "Twenty image product",
      photos,
    });
    expect(result.revision).toBe(1);
    expect(harness.mutationCount()).toBe(1);
    expect(harness.products).toHaveLength(1);
    expect(harness.links).toHaveLength(20);
    expect(harness.links.map((item) => item.ordinal)).toEqual(
      Array.from({ length: 20 }, (_, index) => index),
    );
  });

  it("persists Creative's authoritative ready version and resolves a private preview", async () => {
    const harness = makeHarness();
    const result = await harness.service.attach(command, {
      expectedRevision: 0,
      usage: "logo",
      assets: [{ assetId }],
    });
    expect(result.result[0]?.assetVersion).toBe("creative-authoritative-v7");
    expect(harness.links[0]?.usage).toBe("logo");
    const view = await harness.service.list(command);
    expect(view.items[0]).toMatchObject({
      availability: "ready",
      isMain: false,
      previewUrl: "https://private-preview.invalid/signed-token",
    });
  });

  it("accepts an explicit null product filter for unassigned media", async () => {
    const link: BrandMediaLink = {
      id: "00000000-0000-4000-8000-000000000106",
      workspaceId,
      profileId,
      assetId,
      assetVersion: "creative-authoritative-v7",
      usage: "logo",
      productId: null,
      ordinal: 0,
      createdAt: "2026-10-24T00:00:00.000Z",
    };
    const harness = makeHarness({ initialLinks: [link] });
    const page = await harness.service.list(command, { productId: null });
    expect(page.items.map((item) => item.id)).toEqual([link.id]);
    expect(page.nextCursor).toBeNull();
  });

  it.each(["revoked", "pending", "failed"] as const)(
    "does not associate a %s asset",
    async (status) => {
      const harness = makeHarness({ status });
      await expect(
        harness.service.attach(command, {
          expectedRevision: 0,
          usage: "general_photo",
          assets: [{ assetId }],
        }),
      ).rejects.toThrow();
      expect(harness.links).toHaveLength(0);
    },
  );

  it("rejects a foreign-workspace asset without revealing it", async () => {
    const harness = makeHarness({ foreignWorkspace: true });
    await expect(
      harness.service.attach(command, {
        expectedRevision: 0,
        usage: "logo",
        assets: [{ assetId }],
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(harness.links).toHaveLength(0);
  });

  it.each(["empty", "partial", "duplicate", "wrong_usage"] as const)(
    "rejects a %s Creative ready response without partial links",
    async (readyResponse) => {
      const harness = makeHarness({ readyResponse });
      const secondAssetId = "00000000-0000-4000-8000-000000000111";
      await expect(
        harness.service.attach(command, {
          expectedRevision: 0,
          usage: "logo",
          assets: [{ assetId }, { assetId: secondAssetId }],
        }),
      ).rejects.toThrow();
      expect(harness.links).toHaveLength(0);
    },
  );

  it("marks a later revoked association unavailable and never returns a preview", async () => {
    const harness = makeHarness();
    harness.links.push({
      id: "00000000-0000-4000-8000-000000000106",
      workspaceId,
      profileId,
      assetId,
      assetVersion: "creative-authoritative-v7",
      usage: "product_image",
      productId: "00000000-0000-4000-8000-000000000107",
      ordinal: 0,
      createdAt: "2026-10-24T00:00:00.000Z",
    });
    const revoked = makeHarness({ status: "revoked" });
    revoked.links.push(...harness.links);
    const view = await revoked.service.list(command);
    expect(view.items[0]).toMatchObject({
      availability: "unavailable",
      unavailableReason: "revoked",
      isMain: false,
      previewUrl: null,
    });
  });

  it("returns a generic sanitized association when inspection cannot prove tenant ownership", async () => {
    const link: BrandMediaLink = {
      id: "00000000-0000-4000-8000-000000000109",
      workspaceId,
      profileId,
      assetId,
      assetVersion: "foreign-version",
      usage: "demo",
      productId: "00000000-0000-4000-8000-000000000107",
      ordinal: 0,
      createdAt: "2026-10-24T00:00:00.000Z",
    };
    for (const inspection of [
      { status: "foreign" as const },
      { foreignWorkspace: true },
    ]) {
      const harness = makeHarness({ ...inspection, initialLinks: [link] });
      const view = await harness.service.list(command);
      expect(view.items[0]).toMatchObject({
        id: link.id,
        usage: "demo",
        productId: link.productId,
        ordinal: 0,
        availability: "unavailable",
        unavailableReason: null,
        assetId: null,
        assetVersion: null,
        previewUrl: null,
        mimeType: null,
        measuredBytes: null,
        durationSeconds: null,
      });
    }
  });

  it("keeps saved links visible as generic unavailable when Creative is not configured", async () => {
    const link: BrandMediaLink = {
      id: "00000000-0000-4000-8000-000000000109",
      workspaceId,
      profileId,
      assetId,
      assetVersion: "saved-v1",
      usage: "demo",
      productId: "00000000-0000-4000-8000-000000000107",
      ordinal: 2,
      createdAt: "2026-10-24T00:00:00.000Z",
    };
    const harness = makeHarness({ initialLinks: [link] });
    const service = new BrandMediaService(
      harness.repository as never,
      undefined,
    );
    const view = await service.list(command);

    expect(view.items[0]).toMatchObject({
      id: link.id,
      usage: "demo",
      productId: link.productId,
      ordinal: link.ordinal,
      availability: "unavailable",
      unavailableReason: null,
      assetId: null,
      assetVersion: null,
      previewUrl: null,
      mimeType: null,
      measuredBytes: null,
      durationSeconds: null,
      isMain: false,
    });
  });

  it("chunks inspection when a page spans multiple full product photo collections", async () => {
    const productIds = [
      "00000000-0000-4000-8000-000000000107",
      "00000000-0000-4000-8000-000000000108",
    ];
    const links = Array.from({ length: 50 }, (_, ordinal) =>
      productIds.map((productId, productIndex) => ({
        id: `00000000-0000-4000-8000-${String(20_000 + productIndex * 50 + ordinal).padStart(12, "0")}`,
        workspaceId,
        profileId,
        assetId: `00000000-0000-4000-8000-${String(30_000 + productIndex * 50 + ordinal).padStart(12, "0")}`,
        assetVersion: "creative-v1",
        usage: "product_image" as const,
        productId,
        ordinal,
        createdAt: "2026-10-24T00:00:00.000Z",
      })),
    ).flat();
    const harness = makeHarness({ initialLinks: links });
    const page = await harness.service.list(command, {
      usage: "product_image",
      limit: 50,
    });

    expect(page.items).toHaveLength(50);
    expect(harness.inspectionBatchSizes()).toEqual([50, 50]);
    expect(page.items.filter((item) => item.isMain)).toHaveLength(2);
    expect(page.items.every((item) => item.availability === "ready")).toBe(
      true,
    );
  });

  it("reports a version change without exposing usable media details", async () => {
    const link: BrandMediaLink = {
      id: "00000000-0000-4000-8000-000000000109",
      workspaceId,
      profileId,
      assetId,
      assetVersion: "saved-v1",
      usage: "demo",
      productId: "00000000-0000-4000-8000-000000000107",
      ordinal: 0,
      createdAt: "2026-10-24T00:00:00.000Z",
    };
    const harness = makeHarness({ status: "stale", initialLinks: [link] });
    const view = await harness.service.list(command);
    expect(view.items[0]).toMatchObject({
      availability: "unavailable",
      unavailableReason: "version_changed",
      assetId,
      assetVersion: "saved-v1",
      previewUrl: null,
      mimeType: null,
      measuredBytes: null,
      durationSeconds: null,
    });
  });

  it("keeps pending and failed states distinct without returning media descriptors", async () => {
    for (const status of ["pending", "failed"] as const) {
      const link: BrandMediaLink = {
        id: "00000000-0000-4000-8000-000000000109",
        workspaceId,
        profileId,
        assetId,
        assetVersion: "saved-v1",
        usage: "demo",
        productId: "00000000-0000-4000-8000-000000000107",
        ordinal: 0,
        createdAt: "2026-10-24T00:00:00.000Z",
      };
      const view = await makeHarness({
        status,
        initialLinks: [link],
      }).service.list(command);
      expect(view.items[0]).toMatchObject({
        availability: status,
        unavailableReason: null,
        previewUrl: null,
        mimeType: null,
        measuredBytes: null,
        durationSeconds: null,
      });
    }
  });

  it("attaches, replaces and detaches only one demo association per product", async () => {
    const harness = makeHarness();
    const productId = "00000000-0000-4000-8000-000000000107";
    const first = await harness.service.attach(command, {
      expectedRevision: 0,
      usage: "demo",
      productId,
      assets: [{ assetId }],
    });
    expect(first.result[0]).toMatchObject({
      usage: "demo",
      productId,
      assetId,
      ordinal: 0,
    });
    const firstLinkId = first.result[0]!.id;
    const replacementAssetId = "00000000-0000-4000-8000-000000000111";
    const replacement = await harness.service.setProductDemo(command, {
      expectedRevision: 0,
      productId,
      assetId: replacementAssetId,
    });
    expect(replacement.result).toMatchObject({
      id: firstLinkId,
      assetId: replacementAssetId,
      usage: "demo",
      productId,
    });
    expect(harness.links).toHaveLength(1);
    await expect(
      harness.service.attach(command, {
        expectedRevision: 0,
        usage: "demo",
        productId,
        assets: [{ assetId }],
      }),
    ).rejects.toThrow("replacement command");
    await expect(
      harness.service.attach(command, {
        expectedRevision: 0,
        usage: "demo",
        productId: "00000000-0000-4000-8000-000000000108",
        assets: [{ assetId }, { assetId: replacementAssetId }],
      }),
    ).rejects.toThrow("invalid");
    await harness.service.clearProductDemo(command, {
      expectedRevision: 0,
      productId,
    });
    expect(harness.links).toHaveLength(0);
  });

  it("rejects product IDs for non-product media and requires one product for product photos", async () => {
    const harness = makeHarness();
    await expect(
      harness.service.attach(command, {
        expectedRevision: 0,
        usage: "product_image",
        assets: [{ assetId }],
      }),
    ).rejects.toThrow("invalid");
    await expect(
      harness.service.attach(command, {
        expectedRevision: 0,
        usage: "logo",
        productId: "00000000-0000-4000-8000-000000000107",
        assets: [{ assetId }],
      }),
    ).rejects.toThrow("invalid");
    expect(harness.links).toHaveLength(0);
  });

  it("does not classify a second association into a product demo collection", async () => {
    const harness = makeHarness();
    const productId = "00000000-0000-4000-8000-000000000107";
    await harness.service.setProductDemo(command, {
      expectedRevision: 0,
      productId,
      assetId,
    });
    const otherAssetId = "00000000-0000-4000-8000-000000000111";
    const other = await harness.service.attach(command, {
      expectedRevision: 0,
      usage: "general_photo",
      assets: [{ assetId: otherAssetId }],
    });
    await expect(
      harness.service.classify(command, {
        expectedRevision: 0,
        linkId: other.result[0]!.id,
        usage: "demo",
        productId,
      }),
    ).rejects.toThrow("already has a demo");
    expect(harness.links).toHaveLength(2);
    expect(
      harness.links.find((link) => link.id === other.result[0]!.id)?.usage,
    ).toBe("general_photo");
  });

  it("cannot reclassify pronunciation audio through the generic media command", async () => {
    const link: BrandMediaLink = {
      id: "00000000-0000-4000-8000-000000000108",
      workspaceId,
      profileId,
      assetId,
      assetVersion: "v1",
      usage: "pronunciation",
      productId: null,
      ordinal: 0,
      createdAt: "2026-10-24T00:00:00.000Z",
    };
    const harness = makeHarness({ initialLinks: [link] });
    await expect(
      harness.service.classify(command, {
        expectedRevision: 0,
        linkId: link.id,
        usage: "logo",
      }),
    ).rejects.toThrow("pronunciation command");
    expect(harness.readinessChecks()).toBe(0);
  });

  it("bounds a bulk association command at 50 assets", async () => {
    const harness = makeHarness();
    const assets = Array.from({ length: 51 }, (_, index) => ({
      assetId: `00000000-0000-4000-8000-${String(index + 500).padStart(12, "0")}`,
    }));
    await expect(
      harness.service.attach(command, {
        expectedRevision: 0,
        usage: "logo",
        assets,
      }),
    ).rejects.toThrow("invalid");
    expect(harness.readinessChecks()).toBe(0);
    expect(harness.links).toHaveLength(0);
  });

  it("leaves a same-collection classification unchanged without colliding on ordinals", async () => {
    const link: BrandMediaLink = {
      id: "00000000-0000-4000-8000-000000000110",
      workspaceId,
      profileId,
      assetId,
      assetVersion: "v1",
      usage: "logo",
      productId: null,
      ordinal: 0,
      createdAt: "2026-10-24T00:00:00.000Z",
    };
    const harness = makeHarness({ initialLinks: [link] });
    const result = await harness.service.classify(command, {
      expectedRevision: 0,
      linkId: link.id,
      usage: "logo",
    });
    expect(result.result).toEqual(link);
    expect(harness.readinessChecks()).toBe(0);
  });

  it("replays pronunciation audio receipts before readiness and cannot overwrite a newer association", async () => {
    const profilePronunciation = {
      text: null,
      audio: null,
      confirmedFingerprint: null,
      confirmedBy: null,
      confirmedAt: null,
    };
    let pronunciation = profilePronunciation;
    let pronunciationLink: { assetId: string; assetVersion: string } | null =
      null;
    let revision = 0;
    let readinessChecks = 0;
    const receipts = new Map<
      string,
      { revision: number; result: unknown; replayed: boolean }
    >();
    const repository = {
      mutate: async (
        _transaction: object,
        command: { idempotencyKey: string; expectedRevision: number },
        apply: (transaction: object, profileId: string) => Promise<unknown>,
      ) => {
        const receipt = receipts.get(command.idempotencyKey);
        if (receipt) return { ...receipt, replayed: true };
        if (command.expectedRevision !== revision)
          throw new Error("stale revision");
        const result = await apply(tx, profileId);
        revision += 1;
        const response = { revision, result, replayed: false };
        receipts.set(command.idempotencyKey, response);
        return response;
      },
      getPronunciation: async () => pronunciation,
      updatePronunciation: async (
        _transaction: object,
        _workspace: string,
        _profile: string,
        value: typeof pronunciation,
      ) => {
        pronunciation = value;
      },
      replacePronunciationLink: async (
        _transaction: object,
        value: { assetId: string | null; assetVersion: string | null },
      ) => {
        pronunciationLink =
          value.assetId && value.assetVersion
            ? { assetId: value.assetId, assetVersion: value.assetVersion }
            : null;
      },
    };
    const ready = {
      associationLimit: async () => 50,
      withReadyAssociation: async <T>(
        _transaction: object,
        assets: Array<{ workspaceId: string; assetId: string; usage: string }>,
        persist: (readyAssets: ReadyBrandAsset[]) => Promise<T>,
      ) => {
        readinessChecks += 1;
        return persist(
          assets.map((asset) => ({
            ...asset,
            usage: asset.usage as ReadyBrandAsset["usage"],
            version: asset.assetId.endsWith("112")
              ? "asset-version-a"
              : "asset-version-b",
            status: "ready" as const,
            mimeType: "audio/mpeg",
            measuredBytes: 4567,
            durationSeconds: 1.2,
          })),
        );
      },
      inspect: async () => [],
      privatePreview: async () => null,
    };
    const service = new BrandMediaService(repository as never, ready);
    const oldAsset = "00000000-0000-4000-8000-000000000112";
    const newAsset = "00000000-0000-4000-8000-000000000113";
    const keyA = "00000000-0000-4000-8000-000000000114";
    const keyB = "00000000-0000-4000-8000-000000000115";
    const first = await service.setPronunciationAudio(
      { ...command, idempotencyKey: keyA, expectedRevision: 0 },
      { expectedRevision: 0, text: "A-cme", assetId: oldAsset },
    );
    await service.setPronunciationAudio(
      { ...command, idempotencyKey: keyB, expectedRevision: 1 },
      { expectedRevision: 1, text: "Acme", assetId: newAsset },
    );
    const replay = await service.setPronunciationAudio(
      { ...command, idempotencyKey: keyA, expectedRevision: 0 },
      { expectedRevision: 0, text: "A-cme", assetId: oldAsset },
    );
    expect(first.revision).toBe(1);
    expect(replay.replayed).toBe(true);
    expect(revision).toBe(2);
    expect(readinessChecks).toBe(2);
    expect(pronunciation.audio).toEqual({
      assetId: newAsset,
      version: "asset-version-b",
    });
    expect(pronunciationLink).toEqual({
      assetId: newAsset,
      assetVersion: "asset-version-b",
    });
  });

  it("confirms pronunciation only when Creative still holds the saved ready version", async () => {
    let revision = 0;
    let pronunciation = {
      text: { value: "Acme", provenance: { source: "user" as const, actorId } },
      audio: { assetId, version: "saved-version" },
      confirmedFingerprint: null as string | null,
      confirmedBy: null as string | null,
      confirmedAt: null as string | null,
    };
    const repository = {
      mutate: async (
        _transaction: object,
        _command: { expectedRevision: number },
        apply: (transaction: object, profileId: string) => Promise<unknown>,
      ) => {
        const result = await apply(tx, profileId);
        revision += 1;
        return { revision, result, replayed: false };
      },
      getPronunciation: async () => pronunciation,
      updatePronunciation: async (
        _transaction: object,
        _workspace: string,
        _profile: string,
        value: typeof pronunciation,
      ) => {
        pronunciation = value;
      },
    };
    let readyVersion = "saved-version";
    const ready = {
      associationLimit: async () => 50,
      withReadyAssociation: async <T>(
        _transaction: object,
        requested: Array<{
          workspaceId: string;
          assetId: string;
          usage: string;
        }>,
        persist: (assets: ReadyBrandAsset[]) => Promise<T>,
      ) =>
        persist(
          requested.map((item) => ({
            ...item,
            usage: item.usage as ReadyBrandAsset["usage"],
            version: readyVersion,
            status: "ready" as const,
            mimeType: "audio/mpeg",
            measuredBytes: 1000,
            durationSeconds: 1,
          })),
        ),
      inspect: async () => [],
      privatePreview: async () => null,
    };
    const service = new BrandMediaService(repository as never, ready);
    const confirmed = await service.confirmPronunciationAudio(command, {
      expectedRevision: 0,
    });
    expect(confirmed.result.confirmedBy).toBe(actorId);
    expect(revision).toBe(1);
    readyVersion = "rotated-version";
    await expect(
      service.confirmPronunciationAudio(
        { ...command, expectedRevision: 1 },
        { expectedRevision: 1 },
      ),
    ).rejects.toThrow("changed");
    expect(revision).toBe(1);
    expect(pronunciation.confirmedFingerprint).not.toBeNull();
  });
});
