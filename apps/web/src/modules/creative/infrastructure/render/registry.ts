/** Catalog entries describe supported shapes. Only the worker can bind an authorized port and plan. */
import {
  RenderContractError,
  type RenderInput,
  type RenderMime,
  type RenderOutput,
  type RenderPort,
} from "../../domain/render-contract";
import * as dialogue from "./dialogue";
import * as materials from "./materials";
import * as motion from "./motion";
import * as presenter from "./presenter";
import * as product from "./product";
import * as reply from "./reply";
import * as slides from "./slides";
import * as stage from "./stage";
import * as stitch from "./stitch";
import * as story from "./story";
import * as swap from "./swap";
import * as takes from "./takes";
import * as words from "./words";

export type RenderRegistryModeKey = "image" | "video" | "slideshow";
/** The composition module that owns an entry. */
export type RenderRegistryModuleKey =
  | "dialogue"
  | "materials"
  | "motion"
  | "presenter"
  | "product"
  | "reply"
  | "slides"
  | "stage"
  | "stitch"
  | "story"
  | "swap"
  | "takes"
  | "words";

/** `required` entries run only with a plan a trusted caller resolved. */
export type RenderRegistryPlanKind = "none" | "required" | "optional";

export type RenderRegistryEntry = Readonly<{
  /** Exact catalog format key; no alias and no wildcard. */
  formatKey: string;
  moduleKey: RenderRegistryModuleKey;
  /** The exact container this format composes. */
  mime: RenderMime;
  /** The mode a job must pin; a still never runs as a clip. */
  modeKey: RenderRegistryModeKey;
  plan: RenderRegistryPlanKind;
  render(
    input: RenderInput,
    port: RenderPort,
    plan?: unknown,
  ): Promise<RenderOutput>;
}>;

function register<Plan>(
  moduleKey: RenderRegistryModuleKey,
  module: {
    formatKeys: readonly string[];
    renderFormat(
      input: RenderInput,
      port: RenderPort,
      plan: Plan,
    ): Promise<RenderOutput>;
  },
  plan: RenderRegistryPlanKind,
): RenderRegistryEntry[] {
  return module.formatKeys.map((formatKey): RenderRegistryEntry => {
    const modeKey =
      formatKey === "wall-of-text"
        ? "image"
        : formatKey === "slideshow"
          ? "slideshow"
          : "video";
    const mime = modeKey === "image" ? "image/png" : "video/mp4";
    return Object.freeze({
      formatKey,
      moduleKey,
      mime,
      modeKey,
      plan,
      async render(
        input: RenderInput,
        port: RenderPort,
        authorizedPlan?: unknown,
      ) {
        if (input.formatKey !== formatKey)
          throw new RenderContractError(
            "UNSUPPORTED_FORMAT",
            "Render input differs from its registered format.",
          );
        if (plan === "none" && authorizedPlan !== undefined)
          throw new RenderContractError(
            "INVALID_CAPABILITY",
            "Unexpected render plan.",
          );
        if (plan === "required" && authorizedPlan == null)
          throw new RenderContractError(
            "MISSING_CAPABILITY",
            "Missing authorized render plan.",
          );
        const output = await module.renderFormat(
          input,
          port,
          authorizedPlan as Plan,
        );
        if (output.mime !== mime)
          throw new RenderContractError(
            "INVALID_CAPABILITY",
            "Renderer returned an unexpected container.",
          );
        return output;
      },
    });
  });
}

const entries = [
  ...register("dialogue", dialogue, "required"),
  ...register("materials", materials, "none"),
  ...register("motion", motion, "none"),
  ...register("presenter", presenter, "required"),
  ...register("product", product, "none"),
  ...register("reply", reply, "required"),
  ...register("slides", slides, "required"),
  ...register("stage", stage, "none"),
  ...register("stitch", stitch, "required"),
  ...register("story", story, "none"),
  ...register("swap", swap, "required"),
  ...register("takes", takes, "optional"),
  ...register("words", words, "required"),
];
const registryByFormatKey = new Map<string, RenderRegistryEntry>();
for (const candidate of entries) {
  if (registryByFormatKey.has(candidate.formatKey)) {
    throw new Error(
      `Render registry declares ${candidate.formatKey} twice; one entry serves one format.`,
    );
  }
  registryByFormatKey.set(candidate.formatKey, candidate);
}

/** Every validated local composition, one entry per exact format key. */
export const renderRegistry: readonly RenderRegistryEntry[] =
  Object.freeze(entries);

/** The entry that serves a format key, or undefined when none is configured. */
export function resolveRenderEntry(
  formatKey: unknown,
): RenderRegistryEntry | undefined {
  if (typeof formatKey !== "string") return undefined;
  return registryByFormatKey.get(formatKey);
}

/**
 * The entry that serves an exact format and mode pair. A still entry leaves a
 * clip mode unanswered, so a static draft is never promoted to video.
 */
export function resolveRenderEntryForMode(input: {
  formatKey: unknown;
  modeKey: unknown;
}): RenderRegistryEntry | undefined {
  const renderEntry = resolveRenderEntry(input.formatKey);
  if (!renderEntry || renderEntry.modeKey !== input.modeKey) return undefined;
  return renderEntry;
}
