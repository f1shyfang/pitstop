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
    status?: "ready" | "pending" | "failed" | "revoked" | "foreign";
    foreignWorkspace?: boolean;
    initialLinks?: BrandMediaLink[];
    readyResponse?: "partial" | "empty" | "duplicate" | "wrong_usage";
  } = {},
) {
  const links: BrandMediaLink[] = [...(input.initialLinks ?? [])];
  let readinessChecks = 0;
  const repository = {
    mutate: async (
      _transaction: object,
      _command: unknown,
      apply: (transaction: object, profileId: string) => Promise<unknown>,
    ) => ({ revision: 1, result: await apply(tx, profileId), replayed: false }),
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
    insertLink: async (
      _transaction: object,
      values: Omit<BrandMediaLink, "id" | "createdAt" | "ordinal"> & {
        ordinal?: number;
        id?: string;
      },
    ) => {
      const link: BrandMediaLink = {
        ...values,
        id: values.id!,
        ordinal: links.length,
        createdAt: "2026-10-24T00:00:00.000Z",
      };
      links.push(link);
      return link;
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
    ): Promise<BrandAssetInspection[]> =>
      assets.map((asset) => ({
        ...asset,
        workspaceId: input.foreignWorkspace
          ? "00000000-0000-4000-8000-000000000999"
          : workspaceId,
        status,
        mimeType: status === "ready" ? "image/webp" : null,
        measuredBytes: status === "ready" ? 12345 : null,
        durationSeconds: null,
      })),
    privatePreview: async () => "https://private-preview.invalid/signed-token",
  };
  return {
    service: new BrandMediaService(repository as never, ready),
    links,
    readinessChecks: () => readinessChecks,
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
      isMain: false,
      previewUrl: null,
    });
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
