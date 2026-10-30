import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { AppTx } from "@/lib/db";
import { workspaceId } from "@/modules/identity/domain/ids";
import {
  type CreativeAssetConstraint,
  CreativeAssetUnavailableError,
  createCreativeAssetPort,
} from "./creative-asset";

type Row = {
  workspace_id: string;
  id: string;
  version: number;
  status: string;
  upload_state: string;
  quota_state: string;
  context: string;
  mime: string | null;
  byte_size: number | null;
  checksum_sha256: string | null;
  storage_version: string | null;
  object_key: string;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
};

const workspace = workspaceId("workspace-a");
const imageConstraints: CreativeAssetConstraint = {
  allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
  maxBytes: 10 * 1024 * 1024,
  maxWidth: 4096,
  maxHeight: 4096,
  maxPixels: 40_000_000,
};

function readyRow(id: string, override: Partial<Row> = {}): Row {
  return {
    workspace_id: "workspace-a",
    id,
    version: 8,
    status: "ready",
    upload_state: "complete",
    quota_state: "committed",
    context: "library",
    mime: "image/png",
    byte_size: 4096,
    checksum_sha256: "b".repeat(64),
    storage_version: "immutable-v8",
    object_key: "private/workspace-a/media/id",
    width: 1600,
    height: 900,
    duration_ms: null,
    ...override,
  };
}

function transactionWith(rows: Row[] = []) {
  const dialect = new PgDialect();
  const statements: { sql: string; params: unknown[] }[] = [];
  const execute = vi.fn(async (statement: SQL) => {
    statements.push(dialect.sqlToQuery(statement));
    return rows;
  });
  return {
    tx: { execute } as unknown as AppTx,
    execute,
    statements,
  };
}

describe("transaction-bound Creative asset port", () => {
  it("locks requested media in deterministic order and returns the exact measured manifest", async () => {
    const { tx, statements } = transactionWith([
      readyRow("asset-z"),
      readyRow("asset-a"),
    ]);
    const port = createCreativeAssetPort();
    const order: string[] = [];

    const result = await port.withReadyAssets(
      tx,
      [
        {
          workspaceId: workspace,
          assetId: "asset-z",
          usage: "ad_image",
          expectedVersion: "8",
          constraints: imageConstraints,
        },
        {
          workspaceId: workspace,
          assetId: "asset-a",
          usage: "ad_image",
          expectedVersion: "8",
          constraints: imageConstraints,
        },
      ],
      async (assets) => {
        order.push("persist-start");
        expect(assets.map((asset) => asset.assetId)).toEqual([
          "asset-z",
          "asset-a",
        ]);
        expect(assets[0]).toMatchObject({
          version: "8",
          status: "ready",
          usage: "ad_image",
          context: "library",
          mimeType: "image/png",
          measuredBytes: 4096,
          durationMs: null,
          checksumSha256: "b".repeat(64),
          objectVersion: "immutable-v8",
        });
        expect(assets[0]?.objectKey).not.toContain("https://");
        await Promise.resolve();
        order.push("persist-finished");
        return "attached";
      },
    );

    expect(result).toBe("attached");
    expect(order).toEqual(["persist-start", "persist-finished"]);
    expect(statements[0]?.sql).toMatch(
      /ORDER BY workspace_id ASC, id ASC\s+FOR UPDATE/i,
    );
    expect(statements[0]?.params).toEqual([workspace, "asset-z", "asset-a"]);
  });

  it.each([
    ["staging", "pending"],
    ["validating", "pending"],
    ["rejected", "failed"],
    ["archived", "revoked"],
  ])(
    "inspects %s as %s without returning measured metadata",
    async (dbStatus, expectedStatus) => {
      const { tx } = transactionWith([readyRow("asset", { status: dbStatus })]);
      const [asset] = await createCreativeAssetPort().inspect(tx, workspace, [
        { assetId: "asset", version: "8" },
        { assetId: "foreign-asset", version: "3" },
      ]);
      expect(asset).toMatchObject({
        status: expectedStatus,
        mimeType: null,
        measuredBytes: null,
        durationMs: null,
      });
    },
  );

  it.each([
    {
      label: "JPEG",
      row: readyRow("asset", {
        mime: "image/jpeg",
        byte_size: 10 * 1024 * 1024,
      }),
    },
    {
      label: "WebP",
      row: readyRow("asset", {
        mime: "image/webp",
        byte_size: 10 * 1024 * 1024,
      }),
    },
    {
      label: "MP4 at its duration cap",
      row: readyRow("asset", {
        mime: "video/mp4",
        width: 1280,
        height: 720,
        duration_ms: 180_000,
      }),
    },
    {
      label: "MOV at its duration cap",
      row: readyRow("asset", {
        mime: "video/quicktime",
        width: 1280,
        height: 720,
        duration_ms: 180_000,
      }),
    },
  ])(
    "supports type-specific past-ad constraints for $label",
    async ({ row }) => {
      const { tx } = transactionWith([row]);
      const constraint: CreativeAssetConstraint = {
        allowedMimeTypes: [
          "image/jpeg",
          "image/png",
          "image/webp",
          "video/mp4",
          "video/quicktime",
        ],
        maxBytes: 50 * 1024 * 1024,
        mimeTypePolicies: {
          "image/jpeg": { maxBytes: 10 * 1024 * 1024 },
          "image/png": { maxBytes: 10 * 1024 * 1024 },
          "image/webp": { maxBytes: 10 * 1024 * 1024 },
          "video/mp4": {
            maxBytes: 50 * 1024 * 1024,
            maxDurationMs: 180_000,
          },
          "video/quicktime": {
            maxBytes: 50 * 1024 * 1024,
            maxDurationMs: 180_000,
          },
        },
      };
      const persisted = await createCreativeAssetPort().withReadyAssets(
        tx,
        [
          {
            workspaceId: workspace,
            assetId: "asset",
            usage: "past_ad",
            constraints: constraint,
          },
        ],
        async (assets) => assets,
      );
      expect(persisted).toHaveLength(1);
    },
  );

  it("rejects mixed image/video MIME lists without exact per-type constraints", async () => {
    const { tx } = transactionWith([readyRow("asset")]);
    const persist = vi.fn(async () => "must-not-persist");
    const mixed = {
      allowedMimeTypes: ["image/jpeg", "video/mp4"],
      maxBytes: 50 * 1024 * 1024,
    };
    await expect(
      createCreativeAssetPort().withReadyAssets(
        tx,
        [
          {
            workspaceId: workspace,
            assetId: "asset",
            usage: "past_ad",
            constraints: mixed,
          },
        ],
        persist,
      ),
    ).rejects.toBeInstanceOf(CreativeAssetUnavailableError);
    expect(persist).not.toHaveBeenCalled();
  });

  it("caps Brand library video at 180 seconds while preserving composer ten-minute media", async () => {
    const constraint: CreativeAssetConstraint = {
      allowedMimeTypes: ["video/mp4"],
      maxBytes: 50 * 1024 * 1024,
      maxDurationMs: 600_000,
    };
    const { tx: libraryTx } = transactionWith([
      readyRow("asset", {
        mime: "video/mp4",
        width: 1280,
        height: 720,
        duration_ms: 180_001,
      }),
    ]);
    await expect(
      createCreativeAssetPort().withReadyAssets(
        libraryTx,
        [
          {
            workspaceId: workspace,
            assetId: "asset",
            usage: "footage",
            constraints: constraint,
          },
        ],
        async (assets) => assets,
      ),
    ).rejects.toBeInstanceOf(CreativeAssetUnavailableError);

    const { tx: composerTx } = transactionWith([
      readyRow("asset", {
        context: "composer",
        mime: "video/mp4",
        width: 1280,
        height: 720,
        duration_ms: 600_000,
      }),
    ]);
    await expect(
      createCreativeAssetPort().withReadyAssets(
        composerTx,
        [
          {
            workspaceId: workspace,
            assetId: "asset",
            usage: "footage",
            constraints: constraint,
          },
        ],
        async (assets) => assets,
      ),
    ).resolves.toHaveLength(1);
  });

  it("keeps foreign and stale reads non-disclosing", async () => {
    const { tx } = transactionWith([readyRow("asset")]);
    const results = await createCreativeAssetPort().inspect(tx, workspace, [
      { assetId: "asset", version: "7" },
      { assetId: "missing", version: "1" },
    ]);
    expect(results[0]).toMatchObject({
      status: "stale",
      mimeType: null,
      measuredBytes: null,
    });
    expect(results[1]).toEqual({
      workspaceId: workspace,
      assetId: "missing",
      version: "1",
      status: "foreign",
      mimeType: null,
      measuredBytes: null,
      durationMs: null,
    });
  });

  it.each([
    ["stale version", readyRow("asset"), "7", imageConstraints],
    [
      "unsupported MIME",
      readyRow("asset", { mime: "image/gif" }),
      "8",
      imageConstraints,
    ],
    [
      "unmeasured bytes",
      readyRow("asset", { byte_size: null }),
      "8",
      imageConstraints,
    ],
    [
      "uncommitted quota",
      readyRow("asset", { quota_state: "reserved" }),
      "8",
      imageConstraints,
    ],
    [
      "unbounded size",
      readyRow("asset"),
      "8",
      { ...imageConstraints, maxBytes: 100 * 1024 * 1024 + 1 },
    ],
    [
      "unpublished MIME",
      readyRow("asset"),
      "8",
      { ...imageConstraints, allowedMimeTypes: ["image/gif"] },
    ],
    [
      "missing measured image dimensions despite broad constraints",
      readyRow("asset", { width: null, height: null }),
      "8",
      { allowedMimeTypes: ["image/png"], maxBytes: 10 * 1024 * 1024 },
    ],
    [
      "missing video duration despite broad constraints",
      readyRow("asset", {
        mime: "video/mp4",
        width: 1920,
        height: 1080,
        duration_ms: null,
      }),
      "8",
      { allowedMimeTypes: ["video/mp4"], maxBytes: 50 * 1024 * 1024 },
    ],
    [
      "missing pronunciation duration despite broad constraints",
      readyRow("asset", {
        context: "pronunciation_audio",
        mime: "audio/mpeg",
        width: null,
        height: null,
        duration_ms: null,
      }),
      "8",
      { allowedMimeTypes: ["audio/mpeg"], maxBytes: 10 * 1024 * 1024 },
    ],
  ] as [string, Row, string, CreativeAssetConstraint][])(
    "rejects %s before the persist callback",
    async (_name, row, expectedVersion, constraints) => {
      const { tx } = transactionWith([row]);
      const persist = vi.fn(async () => "must-not-persist");
      await expect(
        createCreativeAssetPort().withReadyAssets(
          tx,
          [
            {
              workspaceId: workspace,
              assetId: "asset",
              usage: "ad_image",
              expectedVersion,
              constraints,
            },
          ],
          persist,
        ),
      ).rejects.toBeInstanceOf(CreativeAssetUnavailableError);
      expect(persist).not.toHaveBeenCalled();
    },
  );

  it("requires every requested asset to belong to the same workspace and rejects duplicate IDs", async () => {
    const { tx } = transactionWith([readyRow("asset")]);
    const port = createCreativeAssetPort();
    const persist = vi.fn(async () => "must-not-persist");
    const request = {
      assetId: "asset",
      usage: "ad_image",
      constraints: imageConstraints,
    };
    await expect(
      port.withReadyAssets(
        tx,
        [
          { ...request, workspaceId: workspace },
          { ...request, workspaceId: workspace },
        ],
        persist,
      ),
    ).rejects.toBeInstanceOf(CreativeAssetUnavailableError);
    await expect(
      port.withReadyAssets(
        tx,
        [
          { ...request, workspaceId: workspace },
          {
            ...request,
            assetId: "different",
            workspaceId: workspaceId("workspace-b"),
          },
        ],
        persist,
      ),
    ).rejects.toBeInstanceOf(CreativeAssetUnavailableError);
    expect(persist).not.toHaveBeenCalled();
  });

  it("returns only a versioned private application path and uses a revocation-conflicting share lock", async () => {
    const { tx, statements } = transactionWith([readyRow("asset")]);
    const preview = await createCreativeAssetPort().privatePreview(
      tx,
      workspace,
      "asset",
      "8",
    );
    expect(preview).toBe(
      "/api/workspaces/workspace-a/creative/media/asset/preview?version=8",
    );
    expect(preview).not.toContain("https://");
    expect(statements[0]?.sql).toMatch(/FOR SHARE/i);
  });
});
