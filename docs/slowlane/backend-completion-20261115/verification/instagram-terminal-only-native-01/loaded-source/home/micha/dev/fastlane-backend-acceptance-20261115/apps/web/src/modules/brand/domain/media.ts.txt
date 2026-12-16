import { z } from "zod";

export const brandMediaUsages = [
  "logo",
  "product_image",
  "general_photo",
  "general_footage",
  "past_ad",
  "demo",
  "pronunciation",
] as const;

export type BrandMediaUsage = (typeof brandMediaUsages)[number];
export type BrandMediaLink = {
  id: string;
  workspaceId: string;
  profileId: string;
  assetId: string;
  assetVersion: string;
  usage: BrandMediaUsage;
  productId: string | null;
  ordinal: number;
  createdAt: string;
};

export type BrandMediaUnavailableReason =
  | "missing"
  | "revoked"
  | "version_changed";

export type BrandMediaView = Omit<
  BrandMediaLink,
  "assetId" | "assetVersion"
> & {
  /** Null for an inspection that cannot be safely tied to this tenant/link. */
  assetId: string | null;
  assetVersion: string | null;
  availability: "ready" | "unavailable" | "pending" | "failed";
  unavailableReason: BrandMediaUnavailableReason | null;
  previewUrl: string | null;
  mimeType: string | null;
  measuredBytes: number | null;
  durationSeconds: number | null;
  isMain: boolean;
};
export type BrandMediaPage = {
  items: BrandMediaView[];
  nextCursor: string | null;
};

export const mediaListQuerySchema = z
  .object({
    usage: z.enum(brandMediaUsages).optional(),
    productId: z
      .union([z.string().uuid(), z.literal("null"), z.null()])
      .transform((value) => (value === "null" ? null : value))
      .optional(),
    limit: z.coerce.number().int().min(1).max(50).default(24),
    cursor: z.string().min(1).max(1024).optional(),
  })
  .strict();

export const mediaMutationSchema = z
  .object({
    expectedRevision: z.number().int().nonnegative().safe(),
  })
  .strict();

export const attachMediaSchema = mediaMutationSchema
  .extend({
    assetId: z.string().uuid(),
    usage: z
      .enum(brandMediaUsages)
      .refine(
        (usage) => usage !== "pronunciation",
        "Pronunciation audio must use the pronunciation command.",
      ),
    productId: z.string().uuid().nullable().optional(),
    expectedAssetVersion: z.string().min(1).max(160).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.usage === "product_image" && !value.productId)
      ctx.addIssue({
        code: "custom",
        path: ["productId"],
        message: "Product photos must belong to a product.",
      });
    if (
      value.usage !== "product_image" &&
      value.usage !== "demo" &&
      value.productId
    )
      ctx.addIssue({
        code: "custom",
        path: ["productId"],
        message: "Only product photos and demos may reference a product.",
      });
  });

export const productDemoSchema = mediaMutationSchema
  .extend({
    productId: z.string().uuid(),
    assetId: z.string().uuid(),
    expectedAssetVersion: z.string().min(1).max(160).optional(),
  })
  .strict();

export const clearProductDemoSchema = mediaMutationSchema
  .extend({ productId: z.string().uuid() })
  .strict();

export const detachMediaSchema = mediaMutationSchema
  .extend({ linkId: z.string().uuid() })
  .strict();
export const pronunciationAudioSchema = mediaMutationSchema
  .extend({
    text: z.string().trim().min(1).max(500),
    assetId: z.string().uuid(),
    expectedAssetVersion: z.string().min(1).max(160).optional(),
  })
  .strict();
export const clearPronunciationAudioSchema = mediaMutationSchema
  .extend({ text: z.string().trim().min(1).max(500) })
  .strict();
export const confirmPronunciationSchema = mediaMutationSchema.strict();
export const classifyMediaSchema = mediaMutationSchema
  .extend({
    linkId: z.string().uuid(),
    usage: z
      .enum(brandMediaUsages)
      .refine(
        (usage) => usage !== "pronunciation",
        "Pronunciation audio must use the pronunciation command.",
      ),
    productId: z.string().uuid().nullable().optional(),
  })
  .strict();
export const orderMediaSchema = mediaMutationSchema
  .extend({
    usage: z
      .enum(brandMediaUsages)
      .refine(
        (usage) => usage !== "pronunciation",
        "Pronunciation audio cannot be reordered.",
      ),
    productId: z.string().uuid().nullable().optional(),
    linkIds: z.array(z.string().uuid()).min(1).max(50),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.usage === "product_image" && !value.productId)
      ctx.addIssue({
        code: "custom",
        path: ["productId"],
        message: "Product photo order requires a product.",
      });
    if (
      value.usage !== "product_image" &&
      value.usage !== "demo" &&
      value.productId
    )
      ctx.addIssue({
        code: "custom",
        path: ["productId"],
        message: "Only product photos and demos may reference a product.",
      });
    if (new Set(value.linkIds).size !== value.linkIds.length)
      ctx.addIssue({
        code: "custom",
        path: ["linkIds"],
        message: "Order contains duplicate links.",
      });
  });

export function assertMediaCollection(
  usage: BrandMediaUsage,
  productId: string | null | undefined,
): string | null {
  const product = productId ?? null;
  if (usage === "product_image" && !product)
    throw new TypeError("Product photos must belong to an active product.");
  if (usage !== "product_image" && usage !== "demo" && product)
    throw new TypeError(
      "Only product photos and demos may reference a product.",
    );
  return product;
}
