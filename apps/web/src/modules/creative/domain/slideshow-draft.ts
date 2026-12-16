import { z } from "zod";

export const SLIDE_DRAFT_MAX_SLIDES = 50;
export const SLIDE_DRAFT_MAX_TEXT_LENGTH = 5000;

function isPlainSlideText(text: string): boolean {
  for (const character of text) {
    const point = character.codePointAt(0) ?? 0;
    if (
      (point < 32 && point !== 9 && point !== 10 && point !== 13) ||
      (point >= 127 && point <= 159) ||
      (point >= 0xd800 && point <= 0xdfff)
    )
      return false;
  }
  return true;
}
/** Authoring only. This schema does not describe rendered output or admission. */
export const slideCompositionSchema = z.strictObject({
  version: z.literal(1),
  slides: z
    .array(
      z.strictObject({
        media: z.strictObject({
          assetId: z.uuid().toLowerCase(),
          version: z.number().int().positive(),
        }),
        // Preserve exact well-formed editable text, including ordinary multiline whitespace.
        text: z
          .string()
          .max(SLIDE_DRAFT_MAX_TEXT_LENGTH)
          .refine(isPlainSlideText),
      }),
    )
    .max(SLIDE_DRAFT_MAX_SLIDES),
});
export type SlideComposition = z.infer<typeof slideCompositionSchema>;
export const slideDraftImageMimeTypes = [
  "image/jpeg",
  "image/png",
  "image/webp",
] as const;

export function hasExactSlideSelection(
  composition: SlideComposition,
  selection: {
    media?: Array<{ assetId: string; version: number }>;
    sets?: Array<{ members: Array<{ assetId: string; version: number }> }>;
  },
): boolean {
  const selected = [
    ...(selection.media ?? []),
    ...(selection.sets ?? []).flatMap((set) => set.members),
  ];
  if (selected.length !== composition.slides.length) return false;
  const versions = new Map(selected.map((ref) => [ref.assetId, ref.version]));
  const seen = new Set<string>();
  return composition.slides.every(({ media }) => {
    if (
      seen.has(media.assetId) ||
      versions.get(media.assetId) !== media.version
    )
      return false;
    seen.add(media.assetId);
    return true;
  });
}

/** Read-only protocol discovery; it makes no generation/renderer availability claim. */
export function slideshowDraftCapability(formatKey: string, modeKey: string) {
  return formatKey === "slideshow" && modeKey === "slideshow"
    ? {
        slideComposition: {
          version: 1 as const,
          maxSlides: SLIDE_DRAFT_MAX_SLIDES,
          maxTextLength: SLIDE_DRAFT_MAX_TEXT_LENGTH,
        },
      }
    : null;
}
