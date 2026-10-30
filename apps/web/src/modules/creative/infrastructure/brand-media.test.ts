import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import type { AppTx } from "@/lib/db";
import { workspaceId } from "@/modules/identity/domain/ids";
import {
  BRAND_MEDIA_POLICY_VERSION,
  BrandMediaAssociationError,
  type BrandUsage,
  createBrandReadyAssociationPort,
} from "./brand-media";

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

function readyRow(id: string, override: Partial<Row> = {}): Row {
  return {
    workspace_id: "workspace-1",
    id,
    version: 3,
    status: "ready",
    upload_state: "complete",
    quota_state: "committed",
    context: "library",
    mime: "image/png",
    byte_size: 1024,
    checksum_sha256: "a".repeat(64),
    storage_version: "s3-version-1",
    object_key: "workspace-1/media/asset",
    width: 1600,
    height: 900,
    duration_ms: null,
    ...override,
  };
}

function transactionWith(rows: Row[] = []) {
  const dialect = new PgDialect();
  const queries: { sql: string; params: unknown[] }[] = [];
  const execute = vi.fn(async (statement: SQL) => {
    const query = dialect.sqlToQuery(statement);
    queries.push(query);
    return rows;
  });
  return {
    tx: { execute } as unknown as AppTx,
    execute,
    queries,
  };
}

const workspace = workspaceId("workspace-1");

describe("Brand Ready Association adapter", () => {
  it("publishes a stable Brand media policy version for capability and audit records", () => {
    expect(BRAND_MEDIA_POLICY_VERSION).toBe("brand-media-v1");
  });

  it("locks in deterministic order and preserves request order through commit callback", async () => {
    const { tx, queries } = transactionWith([
      readyRow("asset-b"),
      readyRow("asset-a"),
    ]);
    const port = createBrandReadyAssociationPort();
    const observed: string[] = [];
    const value = await port.withReadyAssociation(
      tx,
      [
        {
          workspaceId: workspace,
          assetId: "asset-b",
          usage: "general_photo",
          expectedVersion: "3",
        },
        {
          workspaceId: workspace,
          assetId: "asset-a",
          usage: "logo",
          expectedVersion: "3",
        },
      ],
      async (ready) => {
        observed.push("persist-start");
        expect(ready.map((asset) => asset.assetId)).toEqual([
          "asset-b",
          "asset-a",
        ]);
        expect(ready[0]).toMatchObject({
          version: "3",
          status: "ready",
          usage: "general_photo",
          mimeType: "image/png",
          measuredBytes: 1024,
          durationSeconds: null,
        });
        await Promise.resolve();
        observed.push("persist-finish");
        return "saved";
      },
    );

    expect(value).toBe("saved");
    expect(observed).toEqual(["persist-start", "persist-finish"]);
    expect(queries[0]?.sql).toMatch(
      /ORDER BY workspace_id ASC, id ASC\s+FOR UPDATE/i,
    );
    expect(queries[0]?.params).toEqual([workspace, "asset-b", "asset-a"]);
  });

  it.each([
    ["pending", { status: "staging" }],
    ["failed", { status: "rejected" }],
    ["revoked", { status: "archived" }],
  ])(
    "inspect represents %s without leaking measured media metadata",
    async (status, override) => {
      const { tx } = transactionWith([
        readyRow("pending", override as Partial<Row>),
      ]);
      const port = createBrandReadyAssociationPort();
      const [result] = await port.inspect(tx, workspace, [
        { assetId: "pending", version: "3" },
        { assetId: "other-workspace-id", version: "4" },
      ]);

      expect(result).toMatchObject({
        status,
        mimeType: null,
        measuredBytes: null,
      });
      const foreign = (
        await port.inspect(tx, workspace, [
          { assetId: "other-workspace-id", version: "4" },
        ])
      )[0];
      expect(foreign).toEqual({
        workspaceId: workspace,
        assetId: "other-workspace-id",
        version: "4",
        status: "foreign",
        mimeType: null,
        measuredBytes: null,
        durationSeconds: null,
      });
    },
  );

  it("reports stale exact-version reads distinctly while a current version remains ready", async () => {
    const { tx } = transactionWith([readyRow("asset-current")]);
    const port = createBrandReadyAssociationPort();
    const [stale, current] = await port.inspect(tx, workspace, [
      { assetId: "asset-current", version: "2" },
      { assetId: "asset-current", version: "3" },
    ]);
    expect(stale?.status).toBe("stale");
    expect(current).toMatchObject({
      status: "ready",
      mimeType: "image/png",
      measuredBytes: 1024,
    });
  });

  it.each([
    ["image mime", "logo", { mime: "image/gif" }],
    ["image byte cap", "product_image", { byte_size: 10 * 1024 * 1024 + 1 }],
    ["image dimension cap", "general_photo", { width: 5000, height: 4000 }],
    [
      "past-ad video duration",
      "past_ad",
      { mime: "video/mp4", duration_ms: 180_001 },
    ],
    [
      "general footage duration",
      "general_footage",
      { mime: "video/mp4", duration_ms: 180_001 },
    ],
    [
      "past-ad image byte cap",
      "past_ad",
      { mime: "image/jpeg", byte_size: 10 * 1024 * 1024 + 1 },
    ],
    [
      "video byte cap",
      "general_footage",
      {
        mime: "video/quicktime",
        byte_size: 50 * 1024 * 1024 + 1,
        duration_ms: 1000,
      },
    ],
    [
      "demo context",
      "demo",
      { mime: "video/mp4", context: "library", duration_ms: 1000 },
    ],
    [
      "demo duration",
      "demo",
      { mime: "video/quicktime", context: "demo_video", duration_ms: 30_001 },
    ],
    [
      "audio allowlist",
      "pronunciation",
      { mime: "audio/flac", context: "pronunciation_audio", duration_ms: 1000 },
    ],
    [
      "audio duration",
      "pronunciation",
      {
        mime: "audio/mpeg",
        context: "pronunciation_audio",
        duration_ms: 60_001,
      },
    ],
  ] as [string, BrandUsage, Partial<Row>][])(
    "rejects invalid %s based on measured metadata",
    async (_name, usage, override) => {
      const videoOverrides = override.mime?.startsWith("video/")
        ? { width: null, height: null }
        : {};
      const audioOverrides = override.mime?.startsWith("audio/")
        ? { width: null, height: null }
        : {};
      const { tx } = transactionWith([
        readyRow("asset", {
          ...videoOverrides,
          ...audioOverrides,
          ...override,
        } as Partial<Row>),
      ]);
      const port = createBrandReadyAssociationPort();
      const persist = vi.fn(async () => "should-not-save");

      await expect(
        port.withReadyAssociation(
          tx,
          [{ workspaceId: workspace, assetId: "asset", usage }],
          persist,
        ),
      ).rejects.toBeInstanceOf(BrandMediaAssociationError);
      expect(persist).not.toHaveBeenCalled();
    },
  );

  it.each([
    {
      label: "JPEG image",
      row: {
        mime: "image/jpeg",
        byte_size: 10 * 1024 * 1024,
        width: 1280,
        height: 720,
        duration_ms: null,
      },
    },
    {
      label: "WebP image",
      row: {
        mime: "image/webp",
        byte_size: 10 * 1024 * 1024,
        width: 1280,
        height: 720,
        duration_ms: null,
      },
    },
    {
      label: "MP4 video at the inclusive duration cap",
      row: {
        mime: "video/mp4",
        byte_size: 50 * 1024 * 1024,
        width: 1280,
        height: 720,
        duration_ms: 180_000,
      },
    },
    {
      label: "MOV video at the inclusive duration cap",
      row: {
        mime: "video/quicktime",
        byte_size: 50 * 1024 * 1024,
        width: 1280,
        height: 720,
        duration_ms: 180_000,
      },
    },
  ])(
    "accepts past-ad $label under its measured family policy",
    async ({ row }) => {
      const { tx } = transactionWith([readyRow("asset", row)]);
      const port = createBrandReadyAssociationPort();
      const persisted = vi.fn(async (assets: unknown[]) => assets);
      await expect(
        port.withReadyAssociation(
          tx,
          [{ workspaceId: workspace, assetId: "asset", usage: "past_ad" }],
          persisted,
        ),
      ).resolves.toHaveLength(1);
      expect(persisted).toHaveBeenCalledOnce();
    },
  );

  it("rejects expected-version mismatch, duplicate IDs, and mixed workspace IDs", async () => {
    const { tx } = transactionWith([readyRow("asset")]);
    const port = createBrandReadyAssociationPort();
    const persist = vi.fn(async () => "saved");

    await expect(
      port.withReadyAssociation(
        tx,
        [
          {
            workspaceId: workspace,
            assetId: "asset",
            usage: "logo",
            expectedVersion: "2",
          },
        ],
        persist,
      ),
    ).rejects.toBeInstanceOf(BrandMediaAssociationError);
    await expect(
      port.withReadyAssociation(
        tx,
        [
          { workspaceId: workspace, assetId: "asset", usage: "logo" },
          { workspaceId: workspace, assetId: "asset", usage: "logo" },
        ],
        persist,
      ),
    ).rejects.toBeInstanceOf(BrandMediaAssociationError);
    await expect(
      port.withReadyAssociation(
        tx,
        [
          { workspaceId: workspace, assetId: "asset", usage: "logo" },
          {
            workspaceId: workspaceId("workspace-2"),
            assetId: "other",
            usage: "logo",
          },
        ],
        persist,
      ),
    ).rejects.toBeInstanceOf(BrandMediaAssociationError);
    expect(persist).not.toHaveBeenCalled();
  });

  it("enforces conservative collection defaults within the 1..50 bound", async () => {
    const port = createBrandReadyAssociationPort();
    const transaction = {} as AppTx;
    const limits: Record<BrandUsage, number> = {
      logo: 1,
      product_image: 50,
      general_photo: 50,
      general_footage: 50,
      past_ad: 50,
      demo: 50,
      pronunciation: 1,
    };
    for (const [usage, expected] of Object.entries(limits) as [
      BrandUsage,
      number,
    ][]) {
      await expect(
        port.associationLimit(transaction, workspace, usage, null),
      ).resolves.toBe(expected);
      expect(expected).toBeGreaterThanOrEqual(1);
      expect(expected).toBeLessThanOrEqual(50);
    }
  });

  it("returns a versioned same-origin access path without issuing or persisting a signed URL", async () => {
    const { tx, queries } = transactionWith([readyRow("preview-id")]);
    const port = createBrandReadyAssociationPort();
    await expect(
      port.privatePreview(tx, workspace, "preview-id", "3"),
    ).resolves.toBe(
      "/api/workspaces/workspace-1/creative/media/preview-id/preview?version=3",
    );
    expect(queries[0]?.sql).toMatch(/FOR SHARE/i);
    await expect(
      port.privatePreview(tx, workspace, "preview-id", "2"),
    ).resolves.toBeNull();
  });
});
