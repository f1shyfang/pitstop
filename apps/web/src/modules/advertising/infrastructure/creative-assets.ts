import "server-only";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import { readEligibleCreativeAssets } from "@/modules/creative/infrastructure/creative-asset";
import { workspaceId as brandWorkspaceId } from "@/modules/identity/domain/ids";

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
  created_at_exact: string;
};

export type AdImagePageOptions = { limit: number; cursor?: string };
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
function invalidPage(): never {
  throw new IdentityError(
    "VALIDATION_ERROR",
    "Invalid image page. Reload images and try again.",
  );
}
function continuation(workspaceId: string, options?: AdImagePageOptions) {
  if (!options) return null;
  if (
    !Number.isSafeInteger(options.limit) ||
    options.limit < 1 ||
    options.limit > 50
  )
    invalidPage();
  if (options.cursor === undefined) return null;
  try {
    if (
      !options.cursor ||
      options.cursor.length > 512 ||
      !/^[A-Za-z0-9_-]+$/.test(options.cursor)
    )
      invalidPage();
    const bytes = Buffer.from(options.cursor, "base64url");
    if (bytes.toString("base64url") !== options.cursor) invalidPage();
    const value: unknown = JSON.parse(bytes.toString("utf8"));
    if (
      !Array.isArray(value) ||
      value.length !== 3 ||
      value[0] !== workspaceId ||
      typeof value[1] !== "string" ||
      !timestamp.test(value[1]) ||
      value[1].startsWith("0000-") ||
      !Number.isFinite(Date.parse(value[1])) ||
      new Date(value[1]).toISOString().slice(0, 19) !== value[1].slice(0, 19) ||
      typeof value[2] !== "string" ||
      !uuid.test(value[2])
    )
      invalidPage();
    return { createdAt: value[1] as string, id: value[2] as string };
  } catch {
    return invalidPage();
  }
}

/** Scan bounded candidates; continuation follows scanned rows, including policy misses. */
export async function listReadyAdImages(
  tx: AppTx,
  authorizedWorkspaceId: string,
  options?: AdImagePageOptions,
) {
  // PostgreSQL projects UUIDs in lowercase regardless of URL spelling.
  const workspaceId = authorizedWorkspaceId.toLowerCase();
  const cursor = continuation(workspaceId, options);
  const limit = options?.limit ?? 50;
  const result = await tx.execute(sql`
    SELECT id, version, mime, byte_size, width, height, created_at,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_exact
      FROM creative_media
     WHERE workspace_id = ${workspaceId}
       AND status = 'ready'
       AND upload_state = 'complete'
       AND quota_state = 'committed'
       AND mime IN ('image/jpeg', 'image/png', 'image/webp')
       ${cursor ? sql`AND (created_at < ${cursor.createdAt}::timestamptz OR (created_at = ${cursor.createdAt}::timestamptz AND id > ${cursor.id}::uuid))` : sql``}
     ORDER BY created_at DESC, id ASC
     LIMIT ${options ? limit + 1 : limit}
  `);
  const candidates = Array.from(result as unknown as Iterable<ReadyImageRow>);
  const rows = candidates.slice(0, limit);
  const ready = await readEligibleCreativeAssets(
    tx,
    rows.map((row) => ({
      workspaceId: brandWorkspaceId(workspaceId),
      assetId: row.id,
      usage: "advertising" as const,
      expectedVersion: String(row.version),
      constraints,
    })),
  );
  const byId = new Map(ready.map((asset) => [asset.assetId, asset]));
  const items = rows.flatMap((row) => {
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
  if (!options) return items;
  const last = rows.at(-1);
  const nextCursor =
    candidates.length > limit && last
      ? Buffer.from(
          JSON.stringify([workspaceId, last.created_at_exact, last.id]),
        ).toString("base64url")
      : null;
  return { items, nextCursor };
}
