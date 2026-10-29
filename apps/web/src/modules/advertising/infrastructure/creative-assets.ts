import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { createCreativeAssetPort } from "@/modules/creative/infrastructure/creative-asset";
import { workspaceId as brandWorkspaceId } from "@/modules/identity/domain/ids";

const assets = createCreativeAssetPort();
const constraints = {
  allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"] as const,
  maxBytes: 10 * 1024 * 1024,
  maxWidth: 4096,
  maxHeight: 4096,
  maxPixels: 40_000_000,
};

type ReadyImageRow = {
  id: string;
  version: number | string;
  mime: string;
  byte_size: number | string;
  width: number;
  height: number;
  created_at: Date;
};

/** Returns only images that the Creative same-transaction adapter accepts for advertising. */
export async function listReadyAdImages(tx: AppTx, workspaceId: string) {
  const result = await tx.execute(sql`
    SELECT id, version, mime, byte_size, width, height, created_at
      FROM creative_media
     WHERE workspace_id = ${workspaceId}
       AND status = 'ready'
       AND upload_state = 'complete'
       AND quota_state = 'committed'
       AND mime IN ('image/jpeg', 'image/png', 'image/webp')
     ORDER BY created_at DESC, id ASC
     LIMIT 50
  `);
  const rows = Array.from(result as unknown as Iterable<ReadyImageRow>);
  if (rows.length === 0) return [];
  const ready = await assets.withReadyAssets(
    tx,
    rows.map((row) => ({
      workspaceId: brandWorkspaceId(workspaceId),
      assetId: row.id,
      usage: "advertising" as const,
      expectedVersion: String(row.version),
      constraints,
    })),
    async (verified) => verified,
  );
  const byId = new Map(ready.map((asset) => [asset.assetId, asset]));
  return rows.flatMap((row) => {
    const asset = byId.get(row.id);
    return asset
      ? [
          {
            id: asset.assetId,
            version: asset.version,
            mimeType: asset.mimeType,
            bytes: asset.measuredBytes,
            width: asset.width,
            height: asset.height,
            createdAt: new Date(row.created_at).toISOString(),
          },
        ]
      : [];
  });
}
