/** Metadata for the existing reviewed single-Brand-image transport, not activation. */
export const brandImageInputRequirement = {
  kind: "brand_image",
  imageCount: 1,
  maxBytes: 750 * 1024,
  mimeTypes: ["image/jpeg", "image/png", "image/webp"],
  ordinaryMediaAllowed: false,
  setsAllowed: false,
} as const;
export type BrandImageInputRequirement = typeof brandImageInputRequirement;
