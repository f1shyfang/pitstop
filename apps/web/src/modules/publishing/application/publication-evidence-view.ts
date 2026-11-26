import { z } from "zod";
/** Display aggregate bound; each authenticated server page is at most100 IDs. */
export const tiktokPublicEvidencePageSchema = z
  .strictObject({
    protocol: z.literal("tiktok_public_evidence_view_v1"),
    operationId: z.uuid(),
    version: z.string().regex(/^[1-9][0-9]{0,15}$/u),
    publicIds: z.array(z.string().regex(/^[0-9]{1,20}$/u)).max(20_000),
    cardinalityAttention: z.boolean(),
    reservationState: z.enum(["held", "captured", "released"]),
    hasMore: z.boolean(),
  })
  .superRefine((page, context) => {
    if (new Set(page.publicIds).size !== page.publicIds.length)
      context.addIssue({ code: "custom", message: "Duplicate public IDs." });
    if (!page.cardinalityAttention && page.publicIds.length > 1)
      context.addIssue({
        code: "custom",
        message: "Multiple direct public IDs require actual attention facts.",
      });
  });
export const publicationEvidenceResponseSchema = z
  .strictObject({
    page: tiktokPublicEvidencePageSchema,
    nextCursor: z.string().min(1).max(2048).nullable(),
  })
  .superRefine((response, context) => {
    if (response.page.hasMore !== (response.nextCursor !== null))
      context.addIssue({
        code: "custom",
        message: "Evidence paging state is incomplete.",
      });
  });
export type PublicationEvidenceResponse = z.infer<
  typeof publicationEvidenceResponseSchema
>;
