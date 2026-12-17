import { formats } from "@/components/fastlane/data";
import type { BrandImageInputRequirement } from "./generation-input-requirements";
import { slideshowDraftCapability } from "./slideshow-draft";
import { staticTextDraftCapability } from "./static-text-draft";

export function studioDraftCapability(formatKey: string, modeKey: string) {
  return (
    slideshowDraftCapability(formatKey, modeKey) ??
    staticTextDraftCapability(formatKey, modeKey)
  );
}

// Each entry represents one generation mode. Custom's upload-only draft
// choices are separate from its unavailable generation entry.
export function generationCatalogEntry(slug: string) {
  if (slug === "ai?tab=images") return { formatKey: "ai", modeKey: "ai:image" };
  if (slug === "ai?tab=videos") return { formatKey: "ai", modeKey: "ai:video" };
  return {
    formatKey: slug,
    modeKey:
      slug === "slideshow"
        ? "slideshow"
        : slug === "wall-of-text"
          ? "image"
          : "video",
  };
}

export const generationCatalog = formats.map(({ slug }) =>
  generationCatalogEntry(slug),
);

export type GenerationCatalogModel = {
  id: string;
  label: string;
  operation: "image" | "video";
  inputRequirement?: BrandImageInputRequirement;
};

function unavailableReason(mode: string) {
  switch (mode) {
    case "image":
      return "Wall of Text static image composition is unavailable. You can save an image draft; generation is not enabled.";
    case "ai:image":
      return "Image generation is not configured for this workspace.";
    case "ai:video":
      return "Video generation is not configured for this workspace.";
    default:
      return "This generation format is unavailable.";
  }
}

export function studioGenerationCapabilities(
  models: readonly GenerationCatalogModel[],
  terminalConfigured: boolean,
) {
  return generationCatalog.map(({ formatKey, modeKey }) => {
    // Only the two AI modes have a configured producer contract. A shared
    // output type alone cannot make a composition or upload generatable.
    const supported = models.filter(
      (model) => formatKey === "ai" && modeKey === `ai:${model.operation}`,
    );
    const available = terminalConfigured && supported.length > 0;
    const draftInput = studioDraftCapability(formatKey, modeKey);
    return {
      formatKey,
      modeKey,
      available,
      ...(draftInput ? { draftInput } : {}),
      ...(available ? {} : { reason: unavailableReason(modeKey) }),
      models: supported,
      options: [],
    };
  });
}
