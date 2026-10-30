import "server-only";
import type { AppTx } from "@/lib/db";
import type { WorkspaceId } from "@/modules/identity/domain/ids";
import {
  type CreativeAssetConstraint,
  type CreativeAssetInspection,
  CreativeAssetUnavailableError,
  createCreativeAssetPort,
} from "./creative-asset";

export type BrandUsage =
  | "logo"
  | "product_image"
  | "general_photo"
  | "general_footage"
  | "past_ad"
  | "demo"
  | "pronunciation";

/** Bump when Brand's accepted MIME, measured-size, or duration rules change. */
export const BRAND_MEDIA_POLICY_VERSION = "brand-media-v1" as const;

export type BrandReadyAsset = {
  workspaceId: string;
  assetId: string;
  version: string;
  status: "ready";
  usage: BrandUsage;
  mimeType: string;
  measuredBytes: number;
  durationSeconds: number | null;
};

export type BrandAssetInspection = {
  workspaceId: string;
  assetId: string;
  version: string;
  status: "ready" | "pending" | "failed" | "revoked" | "foreign" | "stale";
  mimeType: string | null;
  measuredBytes: number | null;
  durationSeconds: number | null;
};

export interface BrandReadyAssociationPort {
  associationLimit(
    transaction: AppTx,
    workspaceId: WorkspaceId,
    usage: BrandUsage,
    productId: string | null,
  ): Promise<number>;
  withReadyAssociation<T>(
    transaction: AppTx,
    assets: Array<{
      workspaceId: WorkspaceId;
      assetId: string;
      usage: BrandUsage;
      expectedVersion?: string;
    }>,
    persist: (ready: BrandReadyAsset[]) => Promise<T>,
  ): Promise<T>;
  inspect(
    transaction: AppTx,
    workspaceId: WorkspaceId,
    assets: Array<{ assetId: string; version: string }>,
  ): Promise<BrandAssetInspection[]>;
  privatePreview(
    transaction: AppTx,
    workspaceId: WorkspaceId,
    assetId: string,
    version: string,
  ): Promise<string | null>;
}

export class BrandMediaAssociationError extends Error {
  readonly code = "MEDIA_NOT_AVAILABLE";

  constructor() {
    super("One or more media assets are unavailable for this association.");
    this.name = "BrandMediaAssociationError";
  }
}

const IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"] as const;
const VIDEO_MIMES = ["video/mp4", "video/quicktime"] as const;
const AUDIO_MIMES = [
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/ogg",
  "audio/webm",
] as const;
const IMAGE_BYTES = 10 * 1024 * 1024;
const VIDEO_BYTES = 50 * 1024 * 1024;
const DEMO_BYTES = 100 * 1024 * 1024;
const AUDIO_BYTES = 10 * 1024 * 1024;
const VIDEO_DURATION_MS = 180 * 1000;
const DEMO_DURATION_MS = 30 * 1000;
const AUDIO_DURATION_MS = 60 * 1000;
const IMAGE_DIMENSIONS = {
  maxWidth: 4096,
  maxHeight: 4096,
  maxPixels: 40_000_000,
} as const;

const CONSTRAINTS: Record<BrandUsage, CreativeAssetConstraint> = {
  logo: {
    allowedMimeTypes: IMAGE_MIMES,
    maxBytes: IMAGE_BYTES,
    ...IMAGE_DIMENSIONS,
  },
  product_image: {
    allowedMimeTypes: IMAGE_MIMES,
    maxBytes: IMAGE_BYTES,
    ...IMAGE_DIMENSIONS,
  },
  general_photo: {
    allowedMimeTypes: IMAGE_MIMES,
    maxBytes: IMAGE_BYTES,
    ...IMAGE_DIMENSIONS,
  },
  general_footage: {
    allowedMimeTypes: VIDEO_MIMES,
    maxBytes: VIDEO_BYTES,
    maxDurationMs: VIDEO_DURATION_MS,
  },
  past_ad: {
    allowedMimeTypes: [...IMAGE_MIMES, ...VIDEO_MIMES],
    maxBytes: VIDEO_BYTES,
    mimeTypePolicies: {
      "image/jpeg": { maxBytes: IMAGE_BYTES },
      "image/png": { maxBytes: IMAGE_BYTES },
      "image/webp": { maxBytes: IMAGE_BYTES },
      "video/mp4": {
        maxBytes: VIDEO_BYTES,
        maxDurationMs: VIDEO_DURATION_MS,
      },
      "video/quicktime": {
        maxBytes: VIDEO_BYTES,
        maxDurationMs: VIDEO_DURATION_MS,
      },
    },
  },
  demo: {
    allowedMimeTypes: VIDEO_MIMES,
    maxBytes: DEMO_BYTES,
    requiredContext: "demo_video",
    maxDurationMs: DEMO_DURATION_MS,
  },
  pronunciation: {
    allowedMimeTypes: AUDIO_MIMES,
    maxBytes: AUDIO_BYTES,
    requiredContext: "pronunciation_audio",
    maxDurationMs: AUDIO_DURATION_MS,
  },
};

/**
 * Code policy until Brand billing/collection entitlements are supplied:
 * one logo and one pronunciation reference, otherwise the API's 50-item cap.
 * These are collection bounds, not price or billing behavior.
 */
const DEFAULT_COLLECTION_LIMIT: Record<BrandUsage, number> = {
  logo: 1,
  product_image: 50,
  general_photo: 50,
  general_footage: 50,
  past_ad: 50,
  demo: 50,
  pronunciation: 1,
};

function toInspection(row: CreativeAssetInspection): BrandAssetInspection {
  return {
    workspaceId: row.workspaceId,
    assetId: row.assetId,
    version: row.version,
    status: row.status,
    mimeType: row.mimeType,
    measuredBytes: row.measuredBytes,
    durationSeconds: row.durationMs === null ? null : row.durationMs / 1000,
  };
}

/** Brand policy adapter over the shared transaction-bound Creative media engine. */
export function createBrandReadyAssociationPort(): BrandReadyAssociationPort {
  const assets = createCreativeAssetPort();
  return {
    async associationLimit(_transaction, _workspaceId, usage, _productId) {
      const limit = DEFAULT_COLLECTION_LIMIT[usage];
      if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
        throw new Error("Brand media collection policy is unavailable.");
      }
      return limit;
    },

    async withReadyAssociation(transaction, requested, persist) {
      try {
        return await assets.withReadyAssets(
          transaction,
          requested.map((asset) => ({
            ...asset,
            constraints: CONSTRAINTS[asset.usage],
          })),
          (ready) =>
            persist(
              ready.map((asset) => ({
                workspaceId: asset.workspaceId,
                assetId: asset.assetId,
                version: asset.version,
                status: "ready",
                usage: asset.usage,
                mimeType: asset.mimeType,
                measuredBytes: asset.measuredBytes,
                durationSeconds:
                  asset.durationMs === null ? null : asset.durationMs / 1000,
              })),
            ),
        );
      } catch (error) {
        if (error instanceof CreativeAssetUnavailableError) {
          throw new BrandMediaAssociationError();
        }
        throw error;
      }
    },

    async inspect(transaction, workspaceId, requested) {
      const result = await assets.inspect(transaction, workspaceId, requested);
      return result.map(toInspection);
    },

    privatePreview(transaction, workspaceId, assetId, version) {
      return assets.privatePreview(transaction, workspaceId, assetId, version);
    },
  };
}
