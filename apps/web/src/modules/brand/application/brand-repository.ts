import type { BrandMediaView } from "../domain/media";
import type { BrandProfile, Product, Promotion } from "../domain/model";

export type Actor = {
  userId: string;
  role: "member" | "owner";
  clerkUserId?: string;
  sessionId?: string;
};
export type CommandContext = {
  workspaceId: string;
  actorId: string;
  idempotencyKey: string;
  transaction?: object;
};
export type Mutation<T> = CommandContext & {
  expectedRevision: number;
  operation: string;
  payload: unknown;
  execute: (profile: BrandProfile) => { profile: BrandProfile; result: T };
};

/**
 * Atomic persistence boundary. Implementations must re-read a command receipt,
 * lock the workspace aggregate, check expectedRevision, persist changes and
 * receipt in one transaction. The callback must remain deterministic and local.
 */
export interface BrandRepository {
  getProfile(workspaceId: string, transaction?: object): Promise<BrandProfile>;
  findPronunciationConfirmationReceipt?(
    transaction: object,
    input: {
      workspaceId: string;
      actorId: string;
      idempotencyKey: string;
      expectedRevision: number;
    },
  ): Promise<{ committedRevision: number } | null>;
  mutate<T>(command: Mutation<T>): Promise<{
    profile: BrandProfile;
    result: T;
    committedRevision: number;
    replayed: boolean;
  }>;
  listProducts(
    workspaceId: string,
    includeArchived?: boolean,
  ): Promise<Product[]>;
  readContext(
    workspaceId: string,
    timezone: string,
    transaction?: object,
  ): Promise<BrandContext>;
}

export type BrandContext = {
  schemaVersion: 1;
  revision: number;
  observedAt: string;
  promotionExpiresAt: string | null;
  timezone: string;
  timezoneSource: "workspace" | "utc-fallback";
  fields: BrandProfile["fields"];
  website: BrandProfile["website"];
  rules: BrandProfile["rules"];
  promotion: Promotion | null;
  sellingMode: BrandProfile["sellingMode"];
  serviceDescription: BrandProfile["serviceDescription"] | null;
  products: Product[];
  pronunciation: BrandProfile["pronunciation"] & { confirmed: boolean };
  media: BrandMediaView[];
  mediaAvailable: boolean;
  mediaNextCursor: string | null;
};
