import { z } from "zod";

export const INSTAGRAM_REVIEW_MAX_GETS = 7;
export const INSTAGRAM_REVIEW_WINDOW_MS = 10_000;
export const INSTAGRAM_REVIEW_PROTOCOL = "instagram_reels_review_v1";
export const INSTAGRAM_V3_PROTOCOL = "pilot_publishing_post_v3";
export const instagramReviewSelectionSchema = z.strictObject({
  derivedApprovalId: z.uuid(),
  selectedHashtag: z.string().regex(/^#[A-Za-z0-9_]{1,100}$/u),
  expectedAccountRevision: z.string().regex(/^[1-9][0-9]{0,15}$/u),
});
export type InstagramReviewSelection = z.infer<
  typeof instagramReviewSelectionSchema
>;
const sha = z.string().regex(/^[a-f0-9]{64}$/u);
export const instagramOperatorUseManifestSchema = z.strictObject({
  protocol: z.literal("instagram_reviewed_use_v1"),
  product: z.literal("instagram_facebook_login_page_linked"),
  appId: z.string().regex(/^[1-9][0-9]{0,63}$/u),
  graphVersion: z.literal("v27.0"),
  reviewedAt: z.iso.datetime({ offset: true }),
  appReviewEvidenceSha256: sha,
  businessVerificationEvidenceSha256: sha,
  allowedDiscoveryUseEvidenceSha256: sha,
  minimalAccountingRetentionEvidenceSha256: sha,
  applicableAgreementsEvidenceSha256: sha,
  licensingRetentionBackupPolicySha256: sha,
  graphContractSha256: sha,
});
export type InstagramOperatorUseManifest = z.infer<
  typeof instagramOperatorUseManifestSchema
>;
const integer = z.number().int().nonnegative().max(9_000_000_000_000_000);
export const instagramQuotaSchema = z.strictObject({
  usage: integer,
  total: integer.positive(),
  duration: z.literal(86400),
});
export type InstagramQuota = z.infer<typeof instagramQuotaSchema>;
export type InstagramReviewReadProblem =
  | "identity_changed"
  | "permissions_missing"
  | "page_binding_changed"
  | "page_bound_reached"
  | "hashtag_unavailable"
  | "public_access_unavailable"
  | "quota_unavailable"
  | "provider_quota_exhausted"
  | "provider_unavailable";
export type InstagramReviewFacts = Readonly<{
  facebookUserId: string;
  professionalAccountId: string;
  pageId: string;
  pageTasks: readonly string[];
  grantedScopes: readonly string[];
  hashtagId: string;
  quota: Readonly<InstagramQuota>;
  getCount: number;
}>;
export type InstagramReviewReadResult =
  | Readonly<{ kind: "observed"; facts: InstagramReviewFacts }>
  | Readonly<{ kind: "unavailable"; reason: InstagramReviewReadProblem }>;

/** Only safe fields cross the authenticated route. Internal request/vault,
 * session, source locator, phase and evidence-producer details stay private. */
export type InstagramReviewPublicState =
  | Readonly<{
      state: "ready";
      receiptId: string;
      expiresAt: string;
      selectedHashtag: string;
    }>
  | Readonly<{ state: "in_progress"; requestKey: string }>
  | Readonly<{
      state: "refresh_required";
      requestKey: string;
      reason: "expired" | "abandoned";
    }>
  | Readonly<{ state: "unavailable"; reason: string }>;

/** Locators are not authority: the factory validates this object by identity. */
export type InstagramReviewReceiptHandle = Readonly<{
  kind: "instagram_review_receipt_handle";
}>;
