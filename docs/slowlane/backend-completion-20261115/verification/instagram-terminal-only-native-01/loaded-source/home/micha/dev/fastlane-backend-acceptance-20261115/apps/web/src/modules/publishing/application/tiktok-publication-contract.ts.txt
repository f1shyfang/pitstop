import { z } from "zod";

export const TIKTOK_DIRECT_PROTOCOL = "pilot_publishing_post_v2" as const;
export const TIKTOK_CREATOR_MAX_AGE_MS = 5 * 60_000;
export const TIKTOK_UPLOAD_MAX_AGE_MS = 60 * 60_000;
export const TIKTOK_DIRECT_MAX_VIDEO_BYTES = 52_428_800;
export const TIKTOK_PUBLIC_PRIVACY = "PUBLIC_TO_EVERYONE" as const;
const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);

/** Only the normalized response of the actual credential-bound creator query.
 * These are read facts, never a caller's declaration of publishing authority. */
export const tiktokCreatorInfoSchema = z.strictObject({
  username: z.string().min(1).max(128),
  nickname: z.string().min(1).max(256),
  privacyLevelOptions: z.array(z.string().min(1).max(64)).min(1).max(8),
  commentDisabled: z.boolean(),
  duetDisabled: z.boolean(),
  stitchDisabled: z.boolean(),
  maxVideoPostDurationSec: z.number().int().positive().max(3600),
});
export type TikTokCreatorInfo = z.infer<typeof tiktokCreatorInfoSchema>;

/** All consent fields are explicit. No schema default chooses a public audience,
 * enables interactions, or agrees to provider terms for the user. */
export const tiktokDirectConsentSchema = z
  .strictObject({
    creatorReceiptId: z.uuid(),
    creatorReceiptDigest: sha256,
    privacyLevel: z.literal(TIKTOK_PUBLIC_PRIVACY),
    allowComment: z.boolean(),
    allowDuet: z.boolean(),
    allowStitch: z.boolean(),
    commercialContent: z.boolean(),
    brandOrganic: z.boolean(),
    brandContent: z.boolean(),
    musicUsageConfirmed: z.literal(true),
    brandedContentTermsConfirmed: z.boolean(),
  })
  .superRefine((value, context) => {
    if (value.commercialContent !== (value.brandOrganic || value.brandContent))
      context.addIssue({
        code: "custom",
        message:
          "Choose at least one actual commercial-content category when disclosure is enabled.",
        path: ["commercialContent"],
      });
    if (value.brandContent && !value.brandedContentTermsConfirmed)
      context.addIssue({
        code: "custom",
        message:
          "Acknowledge TikTok's branded-content terms for branded content.",
        path: ["brandedContentTermsConfirmed"],
      });
  });
export type TikTokDirectConsent = z.infer<typeof tiktokDirectConsentSchema>;

export const tiktokCreatorReceiptSchema = z.strictObject({
  protocol: z.literal("tiktok_creator_review_v1"),
  receiptId: z.uuid(),
  workspaceId: z.uuid(),
  actorId: z.uuid(),
  accountId: z.uuid(),
  accountRevision: z.string().regex(/^[1-9][0-9]{0,15}$/u),
  credentialId: z.uuid(),
  providerSubject: z.string().min(1).max(256),
  observedAt: z.iso.datetime({ offset: true, precision: 6 }),
  creator: tiktokCreatorInfoSchema,
  auditId: z.uuid(),
  digest: sha256,
});
export type TikTokCreatorReceipt = z.infer<typeof tiktokCreatorReceiptSchema>;

/** The query is authorized with the exact original token and publish ID. Public
 * post IDs stay strings; JSON number parsing must never round TikTok int64 IDs. */
export const tiktokStatusReceiptSchema = z
  .strictObject({
    protocol: z.literal("tiktok_direct_status_v1"),
    publishId: z.string().min(1).max(64),
    status: z.enum([
      "PROCESSING_UPLOAD",
      "PROCESSING_DOWNLOAD",
      "PUBLISH_COMPLETE",
      "FAILED",
    ]),
    uploadedBytes: z
      .number()
      .int()
      .nonnegative()
      .max(TIKTOK_DIRECT_MAX_VIDEO_BYTES)
      .nullable(),
    downloadedBytes: z
      .number()
      .int()
      .nonnegative()
      .max(TIKTOK_DIRECT_MAX_VIDEO_BYTES)
      .nullable(),
    publicIds: z.array(z.string().regex(/^[0-9]{1,20}$/u)).max(100),
    failureReason: z.string().min(1).max(128).nullable(),
  })
  .superRefine((value, context) => {
    if (new Set(value.publicIds).size !== value.publicIds.length)
      context.addIssue({
        code: "custom",
        message: "Duplicate public IDs are not canonical evidence.",
        path: ["publicIds"],
      });
    if (value.status !== "PUBLISH_COMPLETE" && value.publicIds.length)
      context.addIssue({
        code: "custom",
        message: "Public IDs require exact completed delivery.",
        path: ["publicIds"],
      });
    if ((value.status === "FAILED") !== (value.failureReason !== null))
      context.addIssue({
        code: "custom",
        message: "Failure reason must match the failed status.",
        path: ["failureReason"],
      });
  });
export type TikTokStatusReceipt = z.infer<typeof tiktokStatusReceiptSchema>;

export function assertTikTokCreatorConsent(
  creator: TikTokCreatorInfo,
  consent: TikTokDirectConsent,
  durationMs: number,
) {
  tiktokCreatorInfoSchema.parse(creator);
  tiktokDirectConsentSchema.parse(consent);
  if (
    !Number.isSafeInteger(durationMs) ||
    durationMs < 1 ||
    durationMs > creator.maxVideoPostDurationSec * 1000
  )
    throw new Error("tiktok_video_duration_unavailable");
  if (!creator.privacyLevelOptions.includes(consent.privacyLevel))
    throw new Error("tiktok_public_privacy_unavailable");
  if (
    (consent.allowComment && creator.commentDisabled) ||
    (consent.allowDuet && creator.duetDisabled) ||
    (consent.allowStitch && creator.stitchDisabled)
  )
    throw new Error("tiktok_interaction_permission_changed");
}

export const tiktokApprovedContextSchema = z
  .strictObject({
    protocol: z.literal("tiktok_direct_snapshot_v1"),
    creatorReceiptId: z.uuid(),
    creatorReceiptDigest: sha256,
    creator: tiktokCreatorInfoSchema,
    consent: tiktokDirectConsentSchema,
    durationMs: z.number().int().positive().max(3_600_000),
    auditRevision: sha256,
    urlPropertyRevision: sha256,
    schedulingRevision: sha256,
  })
  .superRefine((value, ctx) => {
    if (
      value.creatorReceiptId !== value.consent.creatorReceiptId ||
      value.creatorReceiptDigest !== value.consent.creatorReceiptDigest
    )
      ctx.addIssue({
        code: "custom",
        message: "Creator consent must name this exact original receipt.",
      });
  });
export type TikTokApprovedContext = z.infer<typeof tiktokApprovedContextSchema>;
export const tiktokCreatorReviewResponseSchema = z.strictObject({
  receiptId: z.uuid(),
  accountId: z.uuid(),
  accountRevision: z.string().regex(/^[1-9][0-9]{0,15}$/u),
  digest: sha256,
  observedAt: z.iso.datetime({ offset: true, precision: 6 }),
  expiresAt: z.iso.datetime({ offset: true, precision: 6 }),
  creator: tiktokCreatorInfoSchema,
});
export type TikTokCreatorReviewResponse = z.infer<
  typeof tiktokCreatorReviewResponseSchema
>;
