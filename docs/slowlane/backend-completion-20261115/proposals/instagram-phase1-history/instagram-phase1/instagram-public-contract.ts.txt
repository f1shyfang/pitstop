import { z } from "zod";

/** Prototype contract pinned to the current retrieved reference, not an app
 * approval, deployment-version upgrade or default readiness declaration. */
export const INSTAGRAM_REVIEWED_API_VERSION = "v27.0" as const;
export const INSTAGRAM_TOP_MEDIA_PAGE_SIZE = 50;
export const INSTAGRAM_TOP_MEDIA_MAX_PAGES = 3;
export const INSTAGRAM_READ_MAX_RUNTIME_MS = 25_000;
export const graphId = z.string().regex(/^[0-9]{1,64}$/u);
export const instagramContainerSchema = z.object({
  id: graphId,
  status_code: z.enum([
    "IN_PROGRESS",
    "FINISHED",
    "PUBLISHED",
    "ERROR",
    "EXPIRED",
  ]),
});
export const instagramMediaIdentitySchema = z.object({
  id: graphId,
  owner: z.object({ id: graphId }),
  media_type: z.string(),
  media_product_type: z.string(),
  is_ai_generated: z.boolean().optional(),
});
export const instagramTopMediaPageSchema = z.object({
  data: z.array(z.object({ id: graphId })).max(INSTAGRAM_TOP_MEDIA_PAGE_SIZE),
  paging: z
    .object({
      cursors: z
        .object({ after: z.string().min(1).max(4096).optional() })
        .optional(),
      next: z.string().url().optional(),
    })
    .optional(),
});
export type InstagramReadBudget = Readonly<{
  deadlineAtMs: number;
  signal?: AbortSignal;
}>;
export type InstagramUnknownReason =
  | "original_public_contract_required"
  | "unsupported_version"
  | "invalid_lookup"
  | "budget_exhausted"
  | "invalid_budget"
  | "provider_unavailable"
  | "rate_limited"
  | "container_identity_unavailable"
  | "media_identity_unavailable"
  | "media_owner_mismatch"
  | "media_product_mismatch"
  | "required_label_unavailable"
  | "unsupported_disclosure"
  | "public_match_absent"
  | "page_bound_reached"
  | "repeated_page"
  | "pagination_unavailable"
  | "provider_page_unavailable"
  | "rate_bound_reached";
export type InstagramUnknown = Readonly<{
  kind: "unknown";
  public: false;
  reason: InstagramUnknownReason;
}>;
export type InstagramPublicReceipt = Readonly<{
  kind: "public";
  public: true;
  receipt: Readonly<{
    protocol: "instagram_hashtag_top_media_public_v1";
    apiVersion: typeof INSTAGRAM_REVIEWED_API_VERSION;
    mediaId: string;
    ownerId: string;
    hashtagId: string;
    mediaType: "VIDEO";
    mediaProductType: "REELS";
    isAiGenerated: boolean | null;
    identityDigest: string;
    publicPageDigest: string;
    pageOrdinal: number;
  }>;
}>;
