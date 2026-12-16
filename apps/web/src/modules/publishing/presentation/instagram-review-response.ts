import "server-only";
import { z } from "zod";

const uuid = z.uuid(),
  sha = z.string().regex(/^[a-f0-9]{64}$/u);
/** Explicit response whitelist: never serialize the immutable object locator,
 * vault/session metadata or server-only proof contexts stored with a review. */
const publicReview = z.object({
  placementId: uuid,
  revision: z.number().int().positive(),
  digest: sha,
  expiresAt: z.iso.datetime({ offset: true }),
  accountLabel: z.string().max(200),
  duplicateRiskWarning: z
    .object({
      digest: sha,
      count: z.number().int().positive(),
      priorPlacementIds: z.array(uuid).max(50),
    })
    .optional(),
  state: z.literal("draft").optional(),
  snapshot: z.object({
    creativeVersionId: uuid,
    mediaId: uuid,
    assetVersion: z.string(),
    mediaContentType: z.literal("video/mp4"),
    mediaBytes: z.number().int().positive(),
    accountId: uuid,
    mode: z.literal("instagram_reels"),
    caption: z.string().max(5000),
    audience: z.literal("public"),
    disclosures: z.array(z.string()).max(64),
    providerOptions: z.object({ shareToFeed: z.boolean().optional() }),
    scheduledAt: z.iso.datetime({ offset: true }),
    timeZone: z.string().max(64),
    chosenOffset: z.string(),
    campaignId: uuid,
  }),
});
export function publicInstagramReviewResponse(value: unknown) {
  return publicReview.parse(value);
}
