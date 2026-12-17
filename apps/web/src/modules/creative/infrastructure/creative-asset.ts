import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type { WorkspaceId } from "@/modules/identity/domain/ids";
import type { UploadContext } from "../application/media-service";

const SUPPORTED_MEDIA_MIME = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "video/mp4",
  "video/quicktime",
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/ogg",
  "audio/webm",
]);
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_DURATION_MS = 10 * 60 * 1000;
const MAX_DIMENSION = 4096;
const MAX_PIXELS = 40_000_000;
const IMAGE_CONTEXTS = new Set([
  "library",
  "composer",
  "custom",
  "ai_reference",
  "persona_base",
  "product_image",
  "slideshow_member",
]);
const VIDEO_CONTEXTS = new Set([
  "library",
  "composer",
  "custom",
  "demo_video",
  "generated_output",
]);

export type CreativeAssetConstraint = {
  allowedMimeTypes: readonly string[];
  maxBytes: number;
  /** Per-container limits are required when one semantic use accepts image and video. */
  mimeTypePolicies?: Readonly<
    Record<string, { maxBytes: number; maxDurationMs?: number }>
  >;
  requiredContext?: UploadContext;
  maxDurationMs?: number;
  maxWidth?: number;
  maxHeight?: number;
  maxPixels?: number;
};

export type CreativeAssetRequest<TUsage extends string = string> = {
  workspaceId: WorkspaceId;
  assetId: string;
  usage: TUsage;
  expectedVersion?: string;
  constraints: CreativeAssetConstraint;
};

/** Internal immutable media manifest for transaction-bound server consumers. */
export type CreativeReadyAsset<TUsage extends string = string> = {
  workspaceId: string;
  assetId: string;
  version: string;
  status: "ready";
  usage: TUsage;
  context: UploadContext;
  mimeType: string;
  measuredBytes: number;
  durationMs: number | null;
  width: number | null;
  height: number | null;
  checksumSha256: string;
  objectKey: string;
  objectVersion: string;
};

export type CreativeAssetInspection = {
  workspaceId: string;
  assetId: string;
  version: string;
  status: "ready" | "pending" | "failed" | "revoked" | "foreign" | "stale";
  mimeType: string | null;
  measuredBytes: number | null;
  durationMs: number | null;
};

export interface CreativeAssetPort {
  withReadyAssets<T, TUsage extends string = string>(
    transaction: AppTx,
    assets: CreativeAssetRequest<TUsage>[],
    persist: (ready: CreativeReadyAsset<TUsage>[]) => Promise<T>,
  ): Promise<T>;
  inspect(
    transaction: AppTx,
    workspaceId: WorkspaceId,
    assets: Array<{ assetId: string; version: string }>,
  ): Promise<CreativeAssetInspection[]>;
  privatePreview(
    transaction: AppTx,
    workspaceId: WorkspaceId,
    assetId: string,
    version: string,
  ): Promise<string | null>;
}

type MediaRow = {
  workspace_id: string;
  id: string;
  version: number | string;
  status: string;
  upload_state: string;
  quota_state: string;
  context: UploadContext;
  mime: string | null;
  byte_size: number | string | null;
  checksum_sha256: string | null;
  storage_version: string | null;
  object_key: string;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
};

export class CreativeAssetUnavailableError extends Error {
  readonly code = "MEDIA_NOT_AVAILABLE";

  constructor() {
    super("One or more media assets are unavailable for this operation.");
    this.name = "CreativeAssetUnavailableError";
  }
}

function validConstraint(constraint: CreativeAssetConstraint): boolean {
  if (
    !Array.isArray(constraint.allowedMimeTypes) ||
    constraint.allowedMimeTypes.length === 0 ||
    !constraint.allowedMimeTypes.every(
      (mime) => typeof mime === "string" && SUPPORTED_MEDIA_MIME.has(mime),
    )
  ) {
    return false;
  }
  const families = new Set(
    constraint.allowedMimeTypes.map((mime) => mime.split("/", 1)[0]),
  );
  const family = families.size === 1 ? [...families][0] : undefined;
  const demoContext = constraint.requiredContext === "demo_video";
  const mimePolicies = constraint.mimeTypePolicies;
  if (families.size > 1) {
    if (
      families.size !== 2 ||
      !families.has("image") ||
      !families.has("video") ||
      !mimePolicies ||
      Object.keys(mimePolicies).length !== constraint.allowedMimeTypes.length ||
      !constraint.allowedMimeTypes.every((mime) => mime in mimePolicies) ||
      constraint.maxDurationMs !== undefined ||
      constraint.maxWidth !== undefined ||
      constraint.maxHeight !== undefined ||
      constraint.maxPixels !== undefined
    )
      return false;
    return (
      Number.isSafeInteger(constraint.maxBytes) &&
      constraint.maxBytes > 0 &&
      constraint.maxBytes <= MAX_FILE_BYTES &&
      constraint.allowedMimeTypes.every((mime) => {
        const mimeFamily = mime.split("/", 1)[0];
        const policy = mimePolicies[mime];
        if (!policy) return false;
        const maxBytesForMime =
          mimeFamily === "video"
            ? 50 * 1024 * 1024
            : mimeFamily === "image"
              ? 10 * 1024 * 1024
              : 0;
        return (
          Number.isSafeInteger(policy.maxBytes) &&
          policy.maxBytes > 0 &&
          policy.maxBytes <= maxBytesForMime &&
          policy.maxBytes <= constraint.maxBytes &&
          (mimeFamily === "image"
            ? policy.maxDurationMs === undefined
            : mimeFamily === "video" &&
              (policy.maxDurationMs === undefined ||
                (Number.isSafeInteger(policy.maxDurationMs) &&
                  policy.maxDurationMs > 0 &&
                  policy.maxDurationMs <= MAX_DURATION_MS)))
        );
      })
    );
  }
  if (mimePolicies) return false;
  const maxBytesForType =
    family === "video"
      ? demoContext
        ? 100 * 1024 * 1024
        : 50 * 1024 * 1024
      : 10 * 1024 * 1024;
  const maxDurationForType =
    family === "video"
      ? demoContext
        ? 30_000
        : MAX_DURATION_MS
      : family === "audio"
        ? 60_000
        : undefined;
  return (
    families.size === 1 &&
    Number.isSafeInteger(constraint.maxBytes) &&
    constraint.maxBytes > 0 &&
    constraint.maxBytes <= Math.min(MAX_FILE_BYTES, maxBytesForType) &&
    (family === "image" || family === "video" || family === "audio") &&
    !(demoContext && family !== "video") &&
    !(
      constraint.requiredContext === "pronunciation_audio" && family !== "audio"
    ) &&
    (constraint.maxDurationMs === undefined ||
      (Number.isSafeInteger(constraint.maxDurationMs) &&
        constraint.maxDurationMs > 0 &&
        maxDurationForType !== undefined &&
        constraint.maxDurationMs <= maxDurationForType)) &&
    (constraint.maxWidth === undefined ||
      (Number.isSafeInteger(constraint.maxWidth) &&
        constraint.maxWidth > 0 &&
        constraint.maxWidth <= MAX_DIMENSION &&
        family === "image")) &&
    (constraint.maxHeight === undefined ||
      (Number.isSafeInteger(constraint.maxHeight) &&
        constraint.maxHeight > 0 &&
        constraint.maxHeight <= MAX_DIMENSION &&
        family === "image")) &&
    (constraint.maxPixels === undefined ||
      (Number.isSafeInteger(constraint.maxPixels) &&
        constraint.maxPixels > 0 &&
        constraint.maxPixels <= MAX_PIXELS &&
        family === "image"))
  );
}

function isReadyRow(row: MediaRow): boolean {
  return (
    row.status === "ready" &&
    row.upload_state === "complete" &&
    row.quota_state === "committed" &&
    row.mime !== null &&
    row.byte_size !== null &&
    row.checksum_sha256 !== null &&
    /^[a-f0-9]{64}$/i.test(row.checksum_sha256) &&
    row.storage_version !== null &&
    row.storage_version.length > 0 &&
    row.object_key.length > 0
  );
}

function rowSatisfies(
  row: MediaRow,
  expectedVersion: string | undefined,
  constraint: CreativeAssetConstraint,
): boolean {
  if (!validConstraint(constraint) || !isReadyRow(row)) return false;
  const bytes = Number(row.byte_size);
  const version = Number(row.version);
  const mimePolicy = row.mime
    ? constraint.mimeTypePolicies?.[row.mime]
    : undefined;
  const maxBytes = mimePolicy?.maxBytes ?? constraint.maxBytes;
  if (
    !Number.isSafeInteger(bytes) ||
    bytes < 1 ||
    bytes > maxBytes ||
    !Number.isSafeInteger(version) ||
    (expectedVersion !== undefined &&
      String(row.version) !== expectedVersion) ||
    !row.mime ||
    !constraint.allowedMimeTypes.includes(row.mime) ||
    (constraint.requiredContext !== undefined &&
      row.context !== constraint.requiredContext)
  ) {
    return false;
  }

  if (row.mime.startsWith("image/")) {
    const width = row.width;
    const height = row.height;
    if (
      !IMAGE_CONTEXTS.has(row.context) ||
      bytes > 10 * 1024 * 1024 ||
      width === null ||
      height === null ||
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > MAX_DIMENSION ||
      height > MAX_DIMENSION ||
      width * height > MAX_PIXELS
    ) {
      return false;
    }
  } else if (row.mime.startsWith("audio/")) {
    const durationMs = row.duration_ms;
    if (
      row.context !== "pronunciation_audio" ||
      bytes > 10 * 1024 * 1024 ||
      durationMs === null ||
      !Number.isSafeInteger(durationMs) ||
      durationMs < 1 ||
      durationMs > 60_000
    ) {
      return false;
    }
  } else if (row.mime.startsWith("video/")) {
    const durationMs = row.duration_ms;
    const isDemo = row.context === "demo_video";
    const contextDurationLimit = isDemo
      ? 30_000
      : row.context === "library"
        ? 180_000
        : MAX_DURATION_MS;
    if (
      !VIDEO_CONTEXTS.has(row.context) ||
      bytes > (isDemo ? 100 : 50) * 1024 * 1024 ||
      durationMs === null ||
      !Number.isSafeInteger(durationMs) ||
      durationMs < 1 ||
      durationMs > contextDurationLimit
    ) {
      return false;
    }
  } else {
    return false;
  }

  const maxDurationMs = mimePolicy?.maxDurationMs ?? constraint.maxDurationMs;
  if (maxDurationMs !== undefined) {
    const durationMs = row.duration_ms;
    if (
      durationMs === null ||
      !Number.isSafeInteger(durationMs) ||
      durationMs < 1 ||
      durationMs > maxDurationMs
    ) {
      return false;
    }
  }

  if (
    constraint.maxWidth !== undefined ||
    constraint.maxHeight !== undefined ||
    constraint.maxPixels !== undefined
  ) {
    const width = row.width;
    const height = row.height;
    if (
      width === null ||
      height === null ||
      !Number.isSafeInteger(width) ||
      !Number.isSafeInteger(height) ||
      width < 1 ||
      height < 1 ||
      width > (constraint.maxWidth ?? MAX_DIMENSION) ||
      height > (constraint.maxHeight ?? MAX_DIMENSION) ||
      width * height > (constraint.maxPixels ?? MAX_PIXELS)
    ) {
      return false;
    }
  }

  return true;
}

function validIds(ids: string[]): boolean {
  return (
    ids.every(
      (id) => typeof id === "string" && id.length > 0 && id.length <= 128,
    ) && new Set(ids).size === ids.length
  );
}

async function selectRows(
  transaction: AppTx,
  workspaceId: WorkspaceId,
  assetIds: string[],
  lock: "update" | "share" | false,
): Promise<MediaRow[]> {
  if (assetIds.length === 0) return [];
  const idList = sql.join(
    assetIds.map((assetId) => sql`${assetId}`),
    sql`, `,
  );
  const statement = sql`
    SELECT workspace_id, id, version, status, upload_state, quota_state,
           context, mime, byte_size, checksum_sha256, storage_version, object_key,
           width, height, duration_ms
      FROM creative_media
     WHERE workspace_id = ${workspaceId}
       AND id IN (${idList})
     ORDER BY workspace_id ASC, id ASC
     ${lock === "update" ? sql`FOR UPDATE` : lock === "share" ? sql`FOR SHARE` : sql``}
  `;
  const result = await transaction.execute(statement);
  return Array.from(result as unknown as Iterable<MediaRow>);
}

function stateFor(row: MediaRow | undefined, expectedVersion: string) {
  if (!row) return "foreign" as const;
  if (row.status === "archived") return "revoked" as const;
  if (row.status === "staging" || row.status === "validating") {
    return "pending" as const;
  }
  if (row.status === "rejected") return "failed" as const;
  if (row.status !== "ready" || !isReadyRow(row)) return "failed" as const;
  return String(row.version) === expectedVersion ? "ready" : "stale";
}

function inspection(
  workspaceId: WorkspaceId,
  assetId: string,
  version: string,
  row?: MediaRow,
): CreativeAssetInspection {
  const status = stateFor(row, version);
  const expose = status === "ready" && row !== undefined;
  return {
    workspaceId,
    assetId,
    version,
    status,
    mimeType: expose ? row.mime : null,
    measuredBytes:
      expose && row.byte_size !== null ? Number(row.byte_size) : null,
    durationMs: expose ? row.duration_ms : null,
  };
}

function manifest<TUsage extends string>(
  row: MediaRow,
  request: CreativeAssetRequest<TUsage>,
): CreativeReadyAsset<TUsage> {
  if (
    row.mime === null ||
    row.byte_size === null ||
    row.checksum_sha256 === null ||
    row.storage_version === null
  ) {
    throw new CreativeAssetUnavailableError();
  }
  return {
    workspaceId: request.workspaceId,
    assetId: row.id,
    version: String(row.version),
    status: "ready",
    usage: request.usage,
    context: row.context,
    mimeType: row.mime,
    measuredBytes: Number(row.byte_size),
    durationMs: row.duration_ms,
    width: row.width,
    height: row.height,
    checksumSha256: row.checksum_sha256,
    objectKey: row.object_key,
    objectVersion: row.storage_version,
  };
}

/** Discovery only: known per-item policy misses are omitted; database failures propagate.
 * Writes must continue to use withReadyAssets for all-or-nothing validation.
 */
export async function readEligibleCreativeAssets<TUsage extends string>(
  transaction: AppTx,
  assets: CreativeAssetRequest<TUsage>[],
): Promise<CreativeReadyAsset<TUsage>[]> {
  if (assets.length === 0) return [];
  const first = assets[0];
  if (
    !first ||
    assets.length > 50 ||
    assets.some(
      (asset) =>
        asset.workspaceId !== first.workspaceId ||
        !validConstraint(asset.constraints),
    ) ||
    !validIds(assets.map((asset) => asset.assetId))
  ) {
    throw new CreativeAssetUnavailableError();
  }
  const rows = await selectRows(
    transaction,
    first.workspaceId,
    assets.map((asset) => asset.assetId),
    "share",
  );
  const byId = new Map(
    rows
      .filter((row) => row.workspace_id === first.workspaceId)
      .map((row) => [row.id, row]),
  );
  return assets.flatMap((asset) => {
    const row = byId.get(asset.assetId);
    return row && rowSatisfies(row, asset.expectedVersion, asset.constraints)
      ? [manifest(row, asset)]
      : [];
  });
}

/** Transaction-bound readiness, version, policy, and immutable manifest engine. */
/**
 * Non-locking, ordered readback for a page of already linked versions. A
 * missing or ineligible version must not hide eligible siblings or disclose
 * the current version, private storage coordinates, or integrity metadata.
 */
export async function inspectCreativeAssetRequirements(
  transaction: AppTx,
  workspaceId: WorkspaceId,
  assets: readonly {
    assetId: string;
    expectedVersion: string;
    constraints: CreativeAssetConstraint;
  }[],
) {
  if (assets.length > 50)
    throw new RangeError("Media inspection accepts at most 50 assets.");
  const ids = [...new Set(assets.map(({ assetId }) => assetId))];
  const rows = await selectRows(transaction, workspaceId, ids, false);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return assets.map(({ assetId, expectedVersion, constraints }) => {
    const row = byId.get(assetId);
    if (
      !row ||
      row.workspace_id !== workspaceId ||
      !rowSatisfies(row, expectedVersion, constraints) ||
      row.mime === null
    )
      return null;
    return {
      context: row.context,
      mimeType: row.mime,
      measuredBytes: Number(row.byte_size),
      width: row.width,
      height: row.height,
    };
  });
}

export function createCreativeAssetPort(): CreativeAssetPort {
  return {
    async withReadyAssets<T, TUsage extends string = string>(
      transaction: AppTx,
      assets: CreativeAssetRequest<TUsage>[],
      persist: (ready: CreativeReadyAsset<TUsage>[]) => Promise<T>,
    ) {
      if (assets.length === 0) return persist([]);
      const first = assets[0];
      if (!first || assets.length > 50) {
        throw new CreativeAssetUnavailableError();
      }
      const workspaceId = first.workspaceId;
      const assetIds = assets.map((asset) => asset.assetId);
      if (
        assets.some((asset) => asset.workspaceId !== workspaceId) ||
        !validIds(assetIds)
      ) {
        throw new CreativeAssetUnavailableError();
      }
      const rows = await selectRows(
        transaction,
        workspaceId,
        assetIds,
        "update",
      );
      const byId = new Map(rows.map((row) => [row.id, row]));
      const ready = assets.map((asset) => {
        const row = byId.get(asset.assetId);
        if (
          !row ||
          !rowSatisfies(row, asset.expectedVersion, asset.constraints)
        ) {
          throw new CreativeAssetUnavailableError();
        }
        return manifest(row, asset);
      });
      return persist(ready);
    },

    async inspect(transaction, workspaceId, assets) {
      if (assets.length > 50) {
        throw new RangeError("Media inspection accepts at most 50 assets.");
      }
      const uniqueIds = [...new Set(assets.map((asset) => asset.assetId))];
      const rows = await selectRows(transaction, workspaceId, uniqueIds, false);
      const byId = new Map(
        rows
          .filter((row) => row.workspace_id === workspaceId)
          .map((row) => [row.id, row]),
      );
      return assets.map((asset) =>
        inspection(
          workspaceId,
          asset.assetId,
          asset.version,
          byId.get(asset.assetId),
        ),
      );
    },

    async privatePreview(transaction, workspaceId, assetId, version) {
      if (!validIds([assetId])) return null;
      const [row] = await selectRows(
        transaction,
        workspaceId,
        [assetId],
        "share",
      );
      if (
        !row ||
        row.workspace_id !== workspaceId ||
        String(row.version) !== version ||
        !isReadyRow(row)
      ) {
        return null;
      }
      return `/api/workspaces/${encodeURIComponent(workspaceId)}/creative/media/${encodeURIComponent(assetId)}/preview?version=${encodeURIComponent(version)}`;
    },
  };
}
