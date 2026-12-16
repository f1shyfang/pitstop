import { z } from "zod";

const productAssetReferenceSchema = z
  .object({
    assetId: z.string().uuid(),
    expectedAssetVersion: z.string().min(1).max(160),
  })
  .strict();

export const productSubmissionSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative().safe(),
    name: z.string().trim().min(1).max(200),
    description: z.string().max(4000).default(""),
    priceDisplay: z.string().max(200).default(""),
    photos: z.array(productAssetReferenceSchema).max(20).optional(),
    demo: productAssetReferenceSchema.nullable().optional(),
  })
  .strict()
  .superRefine((value, context) => {
    const photos = value.photos ?? [];
    const assets = [...photos, ...(value.demo ? [value.demo] : [])];
    if (assets.length > 20)
      context.addIssue({
        code: "custom",
        path: ["photos"],
        message: "A product submission can include at most 20 media files.",
      });
    if (new Set(assets.map((asset) => asset.assetId)).size !== assets.length)
      context.addIssue({
        code: "custom",
        path: ["photos"],
        message: "Product media contains a duplicate asset.",
      });
  });

export type ProductAssetReference = z.infer<typeof productAssetReferenceSchema>;
export type ProductSubmission = z.infer<typeof productSubmissionSchema>;
