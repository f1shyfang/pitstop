import { z } from "zod";
export const instagramEvidencePageSchema = z.strictObject({
  protocol: z.literal("instagram_original_evidence_view_v1"),
  operationId: z.uuid(),
  version: z.string().regex(/^[1-9][0-9]{0,15}$/u),
  evidenceRevision: z.string().regex(/^[a-f0-9]{64}$/u),
  state: z.enum([
    "unconfirmed",
    "public_observed",
    "original_locator_conflict",
  ]),
  reservationState: z.enum(["held", "captured", "released"]),
  media: z
    .array(
      z.strictObject({
        id: z.string().regex(/^[1-9][0-9]{0,63}$/u),
        publicObserved: z.boolean(),
      }),
    )
    .max(20000),
  hasMore: z.boolean(),
});
export const instagramEvidenceResponseSchema = z
  .strictObject({
    page: instagramEvidencePageSchema,
    nextCursor: z.string().min(1).max(2048).nullable(),
  })
  .refine((value) => value.page.hasMore === (value.nextCursor !== null));
export type InstagramEvidenceResponse = z.infer<
  typeof instagramEvidenceResponseSchema
>;
