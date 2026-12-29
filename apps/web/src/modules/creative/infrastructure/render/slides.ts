import "server-only";
import { formats } from "@/components/fastlane/data";
import { draftMediaType } from "../../domain/format-input";
import {
  type RenderAudioRole,
  type RenderCapability,
  type RenderCaptionInput,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderLayer,
  type RenderOutput,
  type RenderPort,
  type RenderResolvedSource,
  type RenderScene,
  type RenderSourceInput,
  type RenderSourceMime,
  type RenderSourceRole,
  type RenderTimeline,
  type RenderTiming,
  render,
  renderAudioGainDb,
  renderLimits,
} from "../../domain/render-contract";
import { studioMode } from "../../domain/studio-catalog";

/**
 * Slideshow composition (Creative-F03).
 *
 * `render` in `domain/render-contract` owns request validation, layer order and
 * an even share of the duration per scene. A slideshow keeps two things the
 * request DTO cannot carry: the saved set member order and the display time
 * each slide keeps. This module takes both as explicit typed metadata, pins
 * every slide through the port, and composes the slideshow through the domain
 * `render` with a port that restores the saved slide boundaries as the
 * composition's approved `scene-transition` treatment.
 *
 * Nothing here opens a socket or reads storage: authorization is the port
 * resolving the exact pinned version, and the port's `slideshow` capability
 * must declare this composition, its container and every effect the request
 * needs. A scene outside the saved set, a stale version, a moving slide, a
 * duration the slides do not fill, a caption cue that crosses two slides or a
 * port that drifts is rejected before any effect runs.
 */

export const formatKeys = ["slideshow"] as const;

export type SlideshowFormatKey = (typeof formatKeys)[number];

/** Composition key a port must declare for this renderer's slug. */
export const slideshowCompositionKey = "slideshow:ordered-images+typography";

/** Container this composition emits. */
export const slideshowMime = "video/mp4";

/** One member of the saved set: pinned identity plus its kept display time. */
export type SlideshowSlide = Readonly<{
  assetId: string;
  version: number;
  durationMs: number;
}>;

/**
 * The saved selection the request cannot express: set members in saved order
 * with the display time each keeps. Roles, authorization and containers still
 * come from the pinned sources the port resolves, never from this metadata.
 */
export type SlideshowSelection = Readonly<{
  slides: readonly SlideshowSlide[];
}>;

const formatKey = formatKeys[0];
const slideRole: RenderSourceRole = "scene";
const assetIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const stillMimes: readonly RenderSourceMime[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
];
const audioRoles: readonly RenderAudioRole[] = ["voiceover", "music"];

type SlideshowPlan = Readonly<{
  capability: RenderCapability;
  slides: readonly SlideshowSlide[];
  boundaries: readonly RenderTiming[];
  captions: readonly RenderCaptionInput[];
  stacked: readonly RenderSourceInput[];
  audio: readonly RenderSourceInput[];
  durationMs: number;
}>;

function fail(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

/** The catalog entry and its draft policy must still describe image slides. */
function assertCatalogEntry(): void {
  const format = formats.find(
    (entry) => entry.slug.split("?")[0] === formatKey,
  );
  const unchanged =
    format !== undefined &&
    format.needs === undefined &&
    studioMode(formatKey) === "slideshow" &&
    draftMediaType(formatKey, "slideshow") === "image";
  if (!unchanged) {
    fail(
      "UNSUPPORTED_FORMAT",
      "The slideshow catalog entry no longer matches this renderer.",
    );
  }
}

function capabilityOf(port: RenderPort): RenderCapability {
  const capability = port
    .capabilities()
    .find((entry) => entry.formatKey === formatKey);
  if (!capability) {
    fail("UNSUPPORTED_FORMAT", "This render port cannot compose a slideshow.");
  }
  // A port may hand back a value outside its declared type. Reject it here with
  // the contract's own code so this check never turns it into a crash.
  const compositionKey =
    typeof capability.compositionKey === "string"
      ? capability.compositionKey.trim()
      : "";
  if (
    capability.mime !== slideshowMime ||
    compositionKey !== slideshowCompositionKey
  ) {
    fail(
      "INVALID_CAPABILITY",
      "The slideshow capability does not declare this composition.",
    );
  }
  return {
    ...capability,
    formatKey,
    compositionKey,
  };
}

function slidesOf(
  selection: SlideshowSelection,
  durationMs: number,
): readonly SlideshowSlide[] {
  const slides = selection.slides;
  if (
    !Array.isArray(slides) ||
    slides.length < 1 ||
    slides.length > renderLimits.maxVisualSources
  ) {
    fail(
      "INVALID_SOURCE",
      `A slideshow composes 1 to ${renderLimits.maxVisualSources} slides.`,
    );
  }
  const seen = new Set<string>();
  const normalized: SlideshowSlide[] = [];
  let total = 0;
  for (const slide of slides) {
    if (
      !slide ||
      typeof slide.assetId !== "string" ||
      !assetIdPattern.test(slide.assetId)
    ) {
      fail(
        "INVALID_SOURCE",
        "Every slideshow slide requires a saved asset ID.",
      );
    }
    if (!Number.isSafeInteger(slide.version) || slide.version < 1) {
      fail(
        "INVALID_VERSION",
        "Every slideshow slide requires a pinned positive version.",
      );
    }
    if (!Number.isSafeInteger(slide.durationMs) || slide.durationMs < 1) {
      fail(
        "INVALID_DURATION",
        "Every slideshow slide keeps a positive whole duration.",
      );
    }
    const assetId = slide.assetId.toLowerCase();
    if (seen.has(assetId)) {
      fail(
        "DUPLICATE_SOURCE",
        "A saved slideshow set carries each slide once.",
      );
    }
    seen.add(assetId);
    total += slide.durationMs;
    normalized.push({
      assetId,
      version: slide.version,
      durationMs: slide.durationMs,
    });
  }
  if (total !== durationMs) {
    fail(
      "INVALID_DURATION",
      "The saved slide durations must add up to the render duration.",
    );
  }
  return normalized;
}

/**
 * The contract rejects a repeated asset ID outright, whatever role or version
 * it pins. That has to happen on the request as sent: the rebuild below indexes
 * one entry per asset, so a second pin of the same asset would vanish and a
 * conflicting revision selection would silently become the one kept here.
 *
 * Validate entries before indexing the originals by their lowercase IDs.
 */
function assertUniqueSources(sources: readonly RenderSourceInput[]): void {
  if (!Array.isArray(sources)) {
    fail("INVALID_SOURCE", "Render sources must be a list.");
  }
  const seen = new Set<string>();
  for (const source of sources) {
    if (
      !source ||
      typeof source !== "object" ||
      typeof source.assetId !== "string"
    ) {
      fail("INVALID_SOURCE", "Every render source requires an asset ID.");
    }
    const assetId = source.assetId.toLowerCase();
    if (seen.has(assetId)) {
      fail("DUPLICATE_SOURCE", "Duplicate render sources are not allowed.");
    }
    seen.add(assetId);
  }
}

/**
 * Rebuilds the request source order from the saved set and checks that the
 * request selects exactly those scene pins. Stacked layers and audio keep their
 * request order; unvalidated roles pass through for the contract to reject.
 */
function orderedSources(input: RenderInput, slides: readonly SlideshowSlide[]) {
  const sources = input.sources;
  if (!sources.some((source) => source.role === slideRole)) {
    fail("MISSING_LAYER", "The slideshow set is missing its scene layer.");
  }
  const byAsset = new Map<string, RenderSourceInput>();
  for (const source of sources) {
    byAsset.set(source.assetId.toLowerCase(), source);
  }
  const ordered: RenderSourceInput[] = [];
  for (const slide of slides) {
    const source = byAsset.get(slide.assetId);
    if (!source) {
      fail(
        "INVALID_SOURCE",
        "The saved slideshow set names a slide the request omits.",
      );
    }
    if (source.role !== slideRole) {
      fail(
        "INVALID_ROLE",
        "Every slideshow slide is selected with the scene role.",
      );
    }
    if (source.version !== slide.version) {
      fail(
        "INVALID_VERSION",
        "The saved slideshow set is stale for one of its slides.",
      );
    }
    ordered.push(source);
  }
  const saved = new Set(slides.map((slide) => slide.assetId));
  for (const source of sources) {
    if (source.role !== slideRole) continue;
    if (!saved.has(source.assetId.toLowerCase())) {
      fail(
        "INVALID_SOURCE",
        "The request selects a scene outside the saved slideshow set.",
      );
    }
  }
  const rest = sources.filter((source) => source.role !== slideRole);
  return {
    order: [...ordered, ...rest],
    stacked: rest.filter(
      (source) => source.role === "overlay" || source.role === "brand",
    ),
    audio: rest.filter((source) =>
      audioRoles.includes(source.role as RenderAudioRole),
    ),
  };
}

function slideTimings(
  slides: readonly SlideshowSlide[],
): readonly RenderTiming[] {
  const boundaries: RenderTiming[] = [];
  let startMs = 0;
  for (const slide of slides) {
    const endMs = startMs + slide.durationMs;
    boundaries.push({ startMs, endMs });
    startMs = endMs;
  }
  return boundaries;
}

/**
 * Snapshots the cues this composition validated, so the timeline is built from
 * the checked cues rather than from a caller array that may change in flight.
 * A cue belongs to one slide; a cue across a cut would be split by a cut.
 */
function alignedCaptions(
  captions: readonly RenderCaptionInput[],
  boundaries: readonly RenderTiming[],
): readonly RenderCaptionInput[] {
  if (!Array.isArray(captions)) {
    fail("INVALID_CAPTION", "Slideshow captions must be a list.");
  }
  const aligned: RenderCaptionInput[] = [];
  for (const caption of captions) {
    if (!caption || typeof caption !== "object") {
      fail(
        "INVALID_CAPTION",
        "Every slideshow caption cue requires a span and text.",
      );
    }
    const onSlide = boundaries.some(
      ({ startMs, endMs }) =>
        caption.startMs >= startMs && caption.endMs <= endMs,
    );
    if (!onSlide) {
      fail(
        "INVALID_TIMING",
        "Every slideshow caption cue stays inside one slide.",
      );
    }
    aligned.push({
      startMs: caption.startMs,
      endMs: caption.endMs,
      text: caption.text,
    });
  }
  return aligned;
}

function samePins(
  composed: readonly RenderResolvedSource[],
  expected: readonly RenderSourceInput[],
): boolean {
  const key = (pin: RenderSourceInput | RenderResolvedSource) =>
    `${pin.role}:${pin.assetId.toLowerCase()}:${pin.version}`;
  const actual = new Set(composed.map(key));
  return (
    actual.size === expected.length &&
    expected.every((pin) => actual.has(key(pin)))
  );
}

/** Restores the saved slide boundaries that the contract shares evenly. */
function retimeSlides(
  timeline: RenderTimeline,
  plan: SlideshowPlan,
): RenderTimeline {
  const layers: RenderLayer[] = [];
  let index = 0;
  for (const layer of timeline.layers) {
    if (layer.kind !== "scene" || layer.source.role !== slideRole) {
      layers.push(layer);
      continue;
    }
    const slide = plan.slides[index];
    const boundary = plan.boundaries[index];
    if (!slide || !boundary) {
      fail("MISSING_LAYER", "The slideshow carries more scenes than slides.");
    }
    if (
      layer.source.assetId !== slide.assetId ||
      layer.source.version !== slide.version
    ) {
      fail("UNRESOLVED_SOURCE", "A saved slide was not pinned in order.");
    }
    layers.push({ ...layer, timing: boundary });
    index += 1;
  }
  if (index !== plan.slides.length) {
    fail("MISSING_LAYER", "The slideshow dropped a saved slide.");
  }
  return { ...timeline, layers };
}

/**
 * Runs on the timeline the port is about to compose: it keeps the saved order,
 * the saved durations, the stacked layers, the timed cues and the audio mix.
 */
function assertComposedTimeline(
  timeline: RenderTimeline,
  plan: SlideshowPlan,
): void {
  const { capability } = plan;
  if (
    timeline.formatKey !== formatKey ||
    timeline.compositionKey !== capability.compositionKey ||
    timeline.mime !== capability.mime ||
    timeline.durationMs !== plan.durationMs
  ) {
    fail(
      "INVALID_CAPABILITY",
      "The slideshow composition drifted from its capability.",
    );
  }
  const scenes: RenderScene[] = [];
  const captions: RenderCaptionInput[] = [];
  for (const layer of timeline.layers) {
    if (layer.kind === "scene") {
      scenes.push(layer);
    } else {
      captions.push({
        startMs: layer.timing.startMs,
        endMs: layer.timing.endMs,
        text: layer.text,
      });
    }
  }
  const slides = scenes.filter((scene) => scene.source.role === slideRole);
  if (slides.length !== plan.slides.length) {
    fail("MISSING_LAYER", "The composed slideshow lost a saved slide.");
  }
  for (const [index, scene] of slides.entries()) {
    const slide = plan.slides[index];
    const boundary = plan.boundaries[index];
    if (
      scene.source.assetId !== slide.assetId ||
      scene.source.version !== slide.version
    ) {
      fail("UNRESOLVED_SOURCE", "A saved slide resolved out of order.");
    }
    if (
      scene.timing.startMs !== boundary.startMs ||
      scene.timing.endMs !== boundary.endMs
    ) {
      fail("INVALID_TIMING", "A saved slide duration was not kept.");
    }
  }
  const stacked = scenes.filter((scene) => scene.source.role !== slideRole);
  if (
    !samePins(
      stacked.map((scene) => scene.source),
      plan.stacked,
    )
  ) {
    fail(
      "INVALID_SOURCE",
      "The composed slideshow changed its stacked layers.",
    );
  }
  if (captions.length !== plan.captions.length) {
    fail("INVALID_CAPTION", "The composed slideshow changed its caption cues.");
  }
  for (const [index, caption] of captions.entries()) {
    const expected = plan.captions[index];
    const kept =
      caption.text === expected.text.trim() &&
      caption.startMs === expected.startMs &&
      caption.endMs === expected.endMs;
    if (!kept) {
      fail(
        "INVALID_CAPTION",
        "The composed slideshow changed its caption cues.",
      );
    }
  }
  if (timeline.audio.length !== plan.audio.length) {
    fail("INVALID_SOURCE", "The composed slideshow changed its audio mix.");
  }
  for (const track of timeline.audio) {
    const role = track.source.role as RenderAudioRole;
    const expected = plan.audio.find(
      (source) =>
        source.assetId.toLowerCase() === track.source.assetId &&
        source.role === track.source.role,
    );
    const kept =
      expected !== undefined &&
      expected.version === track.source.version &&
      track.gainDb === renderAudioGainDb[role] &&
      track.timing.startMs === 0 &&
      track.timing.endMs === plan.durationMs;
    if (!kept) {
      fail("INVALID_SOURCE", "The composed slideshow changed its audio mix.");
    }
  }
}

/**
 * Only the effects this capability declares may reach the timeline. The saved
 * slide boundaries are this composition's `scene-transition`; `caption-overlay`
 * keeps the cues exactly as validated and the port draws them. A port's own
 * adapter is not consulted here: both approved effects are applied and checked
 * by this composition, and re-timing the result would defeat the kept durations.
 */
function bindPort(port: RenderPort, plan: SlideshowPlan): RenderPort {
  const approved: readonly RenderEffectId[] = plan.capability.effectIds ?? [];
  const effects: RenderEffectAdapter = {
    effectIds: approved,
    async apply({ effectId, timeline }) {
      if (effectId === "scene-transition") return retimeSlides(timeline, plan);
      if (effectId === "caption-overlay") return timeline;
      return fail(
        "MISSING_CAPABILITY",
        "The slideshow composes no other approved effect.",
      );
    },
  };
  return {
    capabilities: () => port.capabilities(),
    async resolve(pin) {
      const resolved = await port.resolve(pin);
      if (!resolved) {
        fail("UNRESOLVED_SOURCE", "The port resolved no slideshow source.");
      }
      if (pin.role === slideRole && !stillMimes.includes(resolved.mime)) {
        fail("UNRESOLVED_SOURCE", "A slideshow slide must be a still image.");
      }
      return resolved;
    },
    async compose(timeline) {
      assertComposedTimeline(timeline, plan);
      return port.compose(timeline);
    },
    effects,
  };
}

/**
 * Composes the `slideshow` slug from the saved selection. Every rejection
 * happens before a source is resolved, an effect is applied or a byte is
 * composed; the returned bytes are the port's own output for the verified
 * timeline.
 */
export async function renderFormat(
  input: RenderInput,
  port: RenderPort,
  selection: SlideshowSelection,
): Promise<RenderOutput> {
  const requested =
    typeof input.formatKey === "string" ? input.formatKey.trim() : "";
  if (requested !== formatKey) {
    fail(
      "UNSUPPORTED_FORMAT",
      "This renderer composes the slideshow format only.",
    );
  }
  assertCatalogEntry();
  assertUniqueSources(input.sources);
  const slides = slidesOf(selection, input.durationMs);
  const boundaries = slideTimings(slides);
  const selected = orderedSources(input, slides);
  const capability = capabilityOf(port);
  const captions = alignedCaptions(input.captions, boundaries);
  const plan: SlideshowPlan = {
    capability,
    slides,
    boundaries,
    captions,
    stacked: selected.stacked,
    audio: selected.audio,
    durationMs: input.durationMs,
  };
  return render(
    { ...input, formatKey: requested, captions, sources: selected.order },
    bindPort(port, plan),
  );
}
