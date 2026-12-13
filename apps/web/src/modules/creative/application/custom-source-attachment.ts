import { z } from "zod";

export const customSourceAttachmentCommandSchema = z
  .object({
    requestKey: z
      .string()
      .uuid()
      .transform((value) => value.toLowerCase()),
    expectedCreativeVersion: z.number().int().positive().max(2147483645),
    expectedVariantVersion: z.number().int().positive().max(2147483645),
    rightsAcknowledged: z.literal(true),
  })
  .strict();
export type CustomSourceAttachmentCommand = z.infer<
  typeof customSourceAttachmentCommandSchema
>;

const savedCustomSourceSchema = z
  .object({
    formatKey: z.literal("custom"),
    modeKey: z.enum(["image", "video"]),
    media: z
      .array(
        z
          .object({
            assetId: z.string().uuid(),
            version: z.number().int().positive(),
          })
          .strict(),
      )
      .length(1),
    notes: z.string().nullable().optional(),
  })
  .strict();
export function parseSavedCustomAttachmentSource(input: unknown) {
  const result = savedCustomSourceSchema.safeParse(input);
  if (!result.success)
    throw new CustomSourceAttachmentError(
      "CONFLICT",
      "Save one supported Custom source before attaching it.",
    );
  return {
    kind: result.data.modeKey,
    mediaId: result.data.media[0].assetId.toLowerCase(),
    version: result.data.media[0].version,
  };
}
export class CustomSourceAttachmentError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "CONFLICT" | "PROVIDER_UNAVAILABLE",
    message: string,
  ) {
    super(message);
    this.name = "CustomSourceAttachmentError";
  }
}
export type CustomSourceAttachmentProjection = {
  id: string;
  protocol: "creative_custom_attachment_v1";
  creativeId: string;
  variantId: string;
  source: {
    assetId: string;
    version: number;
    kind: "image" | "video";
    mime: string;
    bytes: number;
    width: number;
    height: number;
    durationMs: number | null;
  };
  attachedAt: string;
  distributionEligible: false;
};
