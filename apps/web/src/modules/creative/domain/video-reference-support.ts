/** The current AI-video submit contract transports prompt/options, not private media or sets. */
export function hasUnsupportedVideoReferences(
  operation: unknown,
  modeKey: unknown,
  references: unknown,
): boolean {
  if (operation !== "video" || modeKey !== "ai:video") return false;
  if (
    !references ||
    typeof references !== "object" ||
    Array.isArray(references)
  )
    return false;
  const sources = references as Record<string, unknown>;
  return [sources.media, sources.sets].some(
    (items) => Array.isArray(items) && items.length > 0,
  );
}

export const unsupportedVideoReferencesMessage =
  "Video generation cannot use selected media or sets yet. Your draft keeps these exact references. Remove them explicitly and save a new draft revision to request prompt-only generation.";
