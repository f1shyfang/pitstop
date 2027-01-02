import { type Format, formats } from "@/components/fastlane/data";

export function studioMode(slug: string) {
  switch (slug) {
    case "ai?tab=images":
      return "ai:image";
    case "ai?tab=videos":
      return "ai:video";
    case "wall-of-text":
      return "image";
    case "custom":
      return "custom";
    case "slideshow":
      return "slideshow";
    default:
      return "video";
  }
}

function unavailableReason(format: Format) {
  switch (format.slug) {
    case "ai?tab=images":
      return "Image generation is not configured for this workspace.";
    case "ai?tab=videos":
      return "Video generation is not configured for this workspace.";
    case "wall-of-text":
      return "Wall of Text static image composition is unavailable. You can save an image draft; generation is not enabled.";
    case "custom":
      return "Save your own image or video as a draft. Custom uploads do not use a generator.";
    case "slideshow":
      return "Slideshow rendering is unavailable. You can save an ordered image draft.";
    case "video-hook-and-demo":
      return "Video stitching is unavailable. You can save a draft.";
    case "character-swap":
      return "Character replacement is unavailable. You can save a draft.";
    default:
      return `${format.name} rendering is unavailable. You can save a draft.`;
  }
}

type StudioModel = { id: string; label: string; operation: "image" | "video" };

/** One record per exact draft mode. A video provider cannot render a
 * specialized format just because its output is also video. */
export function studioCapabilities(
  models: readonly StudioModel[] = [],
  videoOptions: string[] = [],
) {
  return formats.flatMap((format) => {
    const formatKey = format.slug.split("?")[0];
    const mode = studioMode(format.slug);
    const modes = mode === "custom" ? ["image", "video"] : [mode];
    return modes.map((modeKey) => {
      const supported =
        formatKey === "ai"
          ? models.filter((model) => modeKey === `ai:${model.operation}`)
          : [];
      const available = supported.length > 0;
      return {
        formatKey,
        modeKey,
        available,
        ...(available ? {} : { reason: unavailableReason(format) }),
        models: supported,
        options: available && modeKey === "ai:video" ? videoOptions : [],
      };
    });
  });
}

export type StudioCapability = ReturnType<typeof studioCapabilities>[number];
