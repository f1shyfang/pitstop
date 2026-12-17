import { z } from "zod";
import { preferenceChoices } from "@/modules/planning/domain/preferences";
import { isPlainDraftText } from "./plain-draft-text";

export const STATIC_TEXT_MAX_LENGTH = 10_000;
export const staticTextStyles = preferenceChoices.textStyles;

// This stores author intent only. Never select a style from a preference pool
// or infer fonts, colors, duration, model inputs or a renderer from this draft.
export const staticTextCompositionSchema = z.strictObject({
  version: z.literal(1),
  text: z.string().max(STATIC_TEXT_MAX_LENGTH).refine(isPlainDraftText),
  textStyle: z.enum(staticTextStyles).optional(),
});
export type StaticTextComposition = z.infer<typeof staticTextCompositionSchema>;

// The legacy draft envelope is extensible. This versioned format admits
// only its own controls and the empty selections sent by the shared editor.
export const staticTextInputSchema = z.strictObject({
  formatKey: z.literal("wall-of-text"),
  modeKey: z.literal("image"),
  staticTextComposition: staticTextCompositionSchema,
  media: z.tuple([]).optional(),
  sets: z.tuple([]).optional(),
  options: z.strictObject({}).optional(),
});

export function staticTextDraftCapability(formatKey: string, modeKey: string) {
  return formatKey === "wall-of-text" && modeKey === "image"
    ? {
        staticTextComposition: {
          version: 1 as const,
          maxTextLength: STATIC_TEXT_MAX_LENGTH,
          textStyles: staticTextStyles,
        },
      }
    : null;
}
