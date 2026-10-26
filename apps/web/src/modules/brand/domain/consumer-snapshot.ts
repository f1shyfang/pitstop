import type { BrandMediaUsage } from "./media";
import type {
  BrandFieldKey,
  KnowledgeField,
  Product,
  SellingMode,
} from "./model";

export type BrandSnapshotMediaReference = {
  assetId: string;
  version: string;
  usage: BrandMediaUsage;
  productId: string | null;
  ordinal: number;
  isMain: boolean;
  mimeType: string;
  measuredBytes: number;
  durationSeconds: number | null;
};

export type BrandSnapshotProduct = Product & {
  photos: BrandSnapshotMediaReference[];
  demo: BrandSnapshotMediaReference | null;
};

export type BrandSnapshotMedia = {
  /** `complete` means every page was read and every association inspected. */
  completeness: "complete" | "unavailable";
  assets: BrandSnapshotMediaReference[];
};

/** Immutable Brand input saved with a consumer's job or intent. */
export type BrandConsumerSnapshotV2 = {
  schemaVersion: 2;
  workspaceId: string;
  knowledgeRevision: number;
  capturedAt: string;
  timezone: "UTC";
  timezoneSource: "utc-fallback";
  facts: {
    website: KnowledgeField | null;
    fields: Partial<Record<BrandFieldKey, KnowledgeField>>;
  };
  rules: Array<{
    id: string;
    kind: "do" | "dont";
    text: string;
    ordinal: number;
  }>;
  promotion: { text: string; lastDay: string | null } | null;
  sellingMode: SellingMode;
  selectedMode:
    | { mode: "service"; description: KnowledgeField | null }
    | { mode: "products"; products: BrandSnapshotProduct[] };
  pronunciation: {
    text: KnowledgeField | null;
    confirmed: boolean;
    audio: BrandSnapshotMediaReference | null;
  };
  media: BrandSnapshotMedia;
  contentHash: string;
};
