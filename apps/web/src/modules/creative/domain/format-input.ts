import { formats } from "@/components/fastlane/data";
import { studioMode } from "./studio-catalog";

export type FormatInputOperation = "image" | "video";
export type VersionedAssetRef = { assetId: string; version: number };
export type VersionedSetRef = {
  setId: string;
  version: number;
  members: VersionedAssetRef[];
};
export type FormatInput = {
  formatKey: string;
  modeKey: string;
  operation: FormatInputOperation;
  prompt: string;
  options?: Record<string, unknown>;
  media?: VersionedAssetRef[];
  sets?: VersionedSetRef[];
};
export type CanonicalFormatInput = {
  formatKey: string;
  modeKey: "ai:image" | "ai:video" | "image" | "video" | "slideshow";
  operation: FormatInputOperation;
  prompt: string;
  options: {
    aspectRatio?: "9:16" | "1:1" | "16:9";
    durationSeconds?: 15 | 30 | 60;
    language?: "en" | "es" | "fr" | "de";
    captionStyle?: "Classic" | "Outline" | "Yellow Pop" | "Off";
    mentionBrand?: boolean;
    seed?: number;
  };
  requiresMedia: boolean;
  requiredMediaType?: "image" | "video";
};
export type FormatInputValidation =
  | { ok: true; value: CanonicalFormatInput }
  | { ok: false; error: { code: "VALIDATION_ERROR"; message: string } };

const definitions = new Map(
  formats.map((format) => [format.slug.split("?")[0], format]),
);
export function draftMediaType(
  formatKey: string,
  modeKey: string,
): "image" | "video" | undefined {
  if (formatKey === "custom" && (modeKey === "image" || modeKey === "video"))
    return modeKey;
  const needs = definitions.get(formatKey)?.needs;
  if (needs) return needs.toLowerCase().includes("video") ? "video" : "image";
  return modeKey.startsWith("ai:") || formatKey === "slideshow"
    ? "image"
    : undefined;
}

const aspectRatios = new Set(["9:16", "1:1", "16:9"]);
const durations = new Set([15, 30, 60]);
const languages = new Set(["en", "es", "fr", "de"]);
const captionStyles = new Set(["Classic", "Outline", "Yellow Pop", "Off"]);

function invalid(message: string): FormatInputValidation {
  return { ok: false, error: { code: "VALIDATION_ERROR", message } };
}

function validRef(ref: VersionedAssetRef) {
  return (
    typeof ref.assetId === "string" &&
    /^[0-9a-f-]{36}$/i.test(ref.assetId) &&
    Number.isSafeInteger(ref.version) &&
    ref.version > 0
  );
}

/**
 * Validates the public format/mode/option shell. It intentionally returns no
 * caller-provided media or set references: the access port must authorize and
 * canonicalize those records before the quote snapshot is persisted.
 */
export function validateGenerationFormatInput(
  input: FormatInput,
): FormatInputValidation {
  const formatKey = input.formatKey;
  const format = definitions.get(formatKey);
  if (!format) return invalid("Unknown creative format.");

  const validMode =
    formatKey === "ai"
      ? input.modeKey === "ai:image" || input.modeKey === "ai:video"
      : formatKey === "custom"
        ? input.modeKey === "video"
        : input.modeKey === studioMode(format.slug);
  if (!validMode)
    return invalid("This mode is not supported for the selected format.");

  const operation =
    input.modeKey === "ai:image" || input.modeKey === "image"
      ? "image"
      : "video";
  if (input.operation !== operation) {
    return invalid("Operation does not match the selected format mode.");
  }

  if (typeof input.prompt !== "string")
    return invalid("Prompt or script is required.");
  const prompt = input.prompt.trim();
  if (prompt.length < 1 || prompt.length > 10_000) {
    return invalid("Prompt or script must contain 1 to 10,000 characters.");
  }

  const media = input.media ?? [];
  const sets = input.sets ?? [];
  if (!Array.isArray(media) || !Array.isArray(sets)) {
    return invalid("Media and set references are invalid.");
  }
  if (
    media.length > 10 ||
    sets.length > 10 ||
    sets.some((set) => !Array.isArray(set.members) || set.members.length > 100)
  ) {
    return invalid("Media and set reference limits were exceeded.");
  }
  if (media.some((ref) => !validRef(ref))) {
    return invalid("Media references require a valid ID and version.");
  }
  if (
    sets.some(
      (set) =>
        typeof set.setId !== "string" ||
        !/^[0-9a-f-]{36}$/i.test(set.setId) ||
        !Number.isSafeInteger(set.version) ||
        set.version < 1 ||
        !Array.isArray(set.members) ||
        set.members.length < 1 ||
        set.members.some((member) => !validRef(member)),
    )
  ) {
    return invalid(
      "Set references require a valid set version and ordered members.",
    );
  }

  const allAssetIds = [
    ...media.map((ref) => ref.assetId),
    ...sets.flatMap((set) => set.members.map((member) => member.assetId)),
  ];
  const setIds = sets.map((set) => set.setId);
  if (
    new Set(allAssetIds).size !== allAssetIds.length ||
    new Set(setIds).size !== setIds.length
  ) {
    return invalid("Duplicate media or set references are not allowed.");
  }

  const requiredMediaType = format.needs
    ? format.needs.toLowerCase().includes("video")
      ? "video"
      : "image"
    : undefined;
  const requiresMedia =
    Boolean(format.needs) ||
    formatKey === "slideshow" ||
    formatKey === "custom";
  if (
    requiresMedia &&
    media.length + sets.reduce((count, set) => count + set.members.length, 0) <
      1
  ) {
    return invalid(
      "Select at least one verified media item or set for this format.",
    );
  }

  const sourceOptions = input.options ?? {};
  if (
    !sourceOptions ||
    typeof sourceOptions !== "object" ||
    Array.isArray(sourceOptions)
  ) {
    return invalid("Generation options are invalid.");
  }
  const allowed = new Set<string>();
  if (input.modeKey === "ai:image") {
    allowed.add("aspectRatio");
    allowed.add("seed");
  } else if (input.modeKey !== "image") {
    allowed.add("language");
    allowed.add("captionStyle");
    allowed.add("mentionBrand");
    if (input.modeKey !== "slideshow") allowed.add("durationSeconds");
    if (input.modeKey === "ai:video") {
      allowed.add("aspectRatio");
      allowed.add("seed");
    }
  }
  for (const key of Object.keys(sourceOptions)) {
    if (!allowed.has(key))
      return invalid(`Option ${key} is not supported for this format mode.`);
  }

  const options: CanonicalFormatInput["options"] = {};
  const values = sourceOptions;
  if (values.aspectRatio !== undefined) {
    if (
      typeof values.aspectRatio !== "string" ||
      !aspectRatios.has(values.aspectRatio)
    ) {
      return invalid("Aspect ratio is not supported.");
    }
    options.aspectRatio =
      values.aspectRatio as CanonicalFormatInput["options"]["aspectRatio"];
  }
  if (values.durationSeconds !== undefined) {
    if (
      typeof values.durationSeconds !== "number" ||
      !durations.has(values.durationSeconds)
    ) {
      return invalid("Duration must be 15, 30, or 60 seconds.");
    }
    options.durationSeconds = values.durationSeconds as 15 | 30 | 60;
  }
  if (values.language !== undefined) {
    if (
      typeof values.language !== "string" ||
      !languages.has(values.language)
    ) {
      return invalid("Language is not supported.");
    }
    options.language =
      values.language as CanonicalFormatInput["options"]["language"];
  }
  if (values.captionStyle !== undefined) {
    if (
      typeof values.captionStyle !== "string" ||
      !captionStyles.has(values.captionStyle)
    ) {
      return invalid("Caption style is not supported.");
    }
    options.captionStyle =
      values.captionStyle as CanonicalFormatInput["options"]["captionStyle"];
  }
  if (values.mentionBrand !== undefined) {
    if (typeof values.mentionBrand !== "boolean")
      return invalid("Brand mention must be true or false.");
    options.mentionBrand = values.mentionBrand;
  }
  if (values.seed !== undefined) {
    if (
      typeof values.seed !== "number" ||
      !Number.isSafeInteger(values.seed) ||
      values.seed < 0 ||
      values.seed > 2_147_483_647
    ) {
      return invalid("Seed must be a whole number from 0 to 2,147,483,647.");
    }
    options.seed = values.seed;
  }

  return {
    ok: true,
    value: {
      formatKey,
      modeKey: input.modeKey as CanonicalFormatInput["modeKey"],
      operation,
      prompt,
      options,
      requiresMedia,
      requiredMediaType,
    },
  };
}
