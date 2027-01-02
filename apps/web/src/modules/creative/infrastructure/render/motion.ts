import { formats } from "@/components/fastlane/data";
import {
  type RenderAudioRole,
  type RenderCapability,
  type RenderCaption,
  type RenderCaptionInput,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderOutput,
  type RenderPort,
  type RenderScene,
  type RenderSourceRole,
  type RenderTimeline,
  type RenderTiming,
  render,
  renderAudioGainDb,
  renderSourceRoles,
} from "../../domain/render-contract";

/**
 * Motion formats (Creative-F06): chalkboard, singing-ad, pixar and
 * pixar-green-screen.
 *
 * Each format owns its cue rules and its staging: chalkboard draws one panel
 * per spoken beat, singing-ad sings one lyric phrase per scene, pixar cuts
 * equal scene beats and pixar-green-screen keeps one presenter over changing
 * backgrounds. `render(input, port)` still owns request validation, pinning,
 * layer order and composition. This module validates the format against the
 * catalog, builds a typed plan, supplies the approved staging adapter a port
 * must inject, and verifies the timeline it receives before the port composes
 * it. Nothing here reads storage, a socket or a provider.
 */

/** The four motion-format slugs this module renders. */
export const formatKeys = [
  "chalkboard",
  "singing-ad",
  "pixar",
  "pixar-green-screen",
] as const;

export type MotionFormatKey = (typeof formatKeys)[number];

/** How a format reads the caption cues a caller supplies. */
type CueRule = "drawing-beats" | "lyric-phrases" | "optional";

/** Catalog-independent requirements for one motion format. */
export type MotionFormatSpec = Readonly<{
  compositionKey: string;
  minDurationMs: number;
  /** Roles the format cannot render without. */
  requiredRoles: readonly RenderSourceRole[];
  /** Every other role is rejected before the port resolves anything. */
  allowedRoles: readonly RenderSourceRole[];
  scenes: Readonly<{ min: number; max: number }>;
  cueRule: CueRule;
  /** Approved effects this format needs a bound capability to declare. */
  effectIds: readonly RenderEffectId[];
}>;

/** A validated format, labelled from the fastlane catalog. */
export type MotionFormat = MotionFormatSpec &
  Readonly<{ formatKey: MotionFormatKey; label: string }>;

const specs: Record<MotionFormatKey, MotionFormatSpec> = {
  // A hand draws chalk panels while one spoken beat plays per panel.
  chalkboard: {
    compositionKey: "chalkboard:chalk-beats",
    minDurationMs: 2_000,
    requiredRoles: ["scene", "voiceover"],
    allowedRoles: ["scene", "voiceover", "brand"],
    scenes: { min: 2, max: 9 },
    cueRule: "drawing-beats",
    effectIds: ["caption-overlay", "scene-transition"],
  },
  // One animated character sings a supplied original take, phrase by phrase.
  "singing-ad": {
    compositionKey: "singing-ad:lyric-phrases",
    minDurationMs: 4_000,
    requiredRoles: ["scene", "voiceover"],
    allowedRoles: ["scene", "voiceover", "brand"],
    scenes: { min: 1, max: 1 },
    cueRule: "lyric-phrases",
    effectIds: ["caption-overlay"],
  },
  // Feature-style cut: ordered scenes plus an optional original score.
  pixar: {
    compositionKey: "pixar:scene-motion",
    minDurationMs: 2_000,
    requiredRoles: ["scene", "voiceover"],
    allowedRoles: ["scene", "voiceover", "music", "brand"],
    scenes: { min: 2, max: 9 },
    cueRule: "optional",
    effectIds: ["caption-overlay", "scene-transition"],
  },
  // A presenter overlay stays put while the backgrounds behind them change.
  "pixar-green-screen": {
    compositionKey: "pixar-green-screen:presenter-over-backgrounds",
    minDurationMs: 2_000,
    requiredRoles: ["scene", "overlay", "voiceover"],
    allowedRoles: ["scene", "overlay", "voiceover", "brand"],
    scenes: { min: 2, max: 8 },
    cueRule: "optional",
    effectIds: ["caption-overlay", "scene-transition"],
  },
};

const catalog = new Map(formats.map((format) => [format.slug, format]));

function fail(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

/** Validates an exact slug against this module and the fastlane catalog. */
export function motionSpec(formatKey: string): MotionFormat {
  const key = typeof formatKey === "string" ? formatKey.trim() : "";
  const entry = catalog.get(key);
  if (!entry || !Object.hasOwn(specs, key)) {
    throw new RenderContractError(
      "UNSUPPORTED_FORMAT",
      "Only chalkboard, singing-ad, pixar and pixar-green-screen render here.",
    );
  }
  const known = key as MotionFormatKey;
  const spec = specs[known];
  // Hand out copies. This table is the module's role and effect policy, so a
  // caller that rewrote a returned spec would otherwise rewrite every later
  // request in this process.
  return {
    ...spec,
    formatKey: known,
    label: entry.name,
    requiredRoles: [...spec.requiredRoles],
    allowedRoles: [...spec.allowedRoles],
    effectIds: [...spec.effectIds],
    scenes: { ...spec.scenes },
  };
}

/** The capability a port must bind to render one motion format. */
export function motionCapability(formatKey: string): RenderCapability {
  const format = motionSpec(formatKey);
  return {
    formatKey: format.formatKey,
    compositionKey: format.compositionKey,
    mime: "video/mp4",
    effectIds: format.effectIds,
  };
}

export type MotionPin = Readonly<{
  assetId: string;
  version: number;
  role: RenderSourceRole;
}>;

/** One visual layer on its planned span. */
export type MotionStage = MotionPin & Readonly<{ timing: RenderTiming }>;

/** One audio track on its planned span and level. */
export type MotionTrack = Readonly<{
  role: RenderAudioRole;
  assetId: string;
  version: number;
  gainDb: number;
  timing: RenderTiming;
}>;

/** Everything a motion format fixes before a port resolves a single pin. */
export type MotionPlan = Readonly<{
  formatKey: MotionFormatKey;
  label: string;
  compositionKey: string;
  prompt: string;
  durationMs: number;
  /** Visual layers, bottom to top: scenes, then overlay and brand. */
  stages: readonly MotionStage[];
  captions: readonly RenderCaptionInput[];
  audio: readonly MotionTrack[];
  effectIds: readonly RenderEffectId[];
}>;

function readPins(input: RenderInput, format: MotionFormat): MotionPin[] {
  if (!Array.isArray(input.sources)) {
    fail("INVALID_SOURCE", `${format.label} sources must be a list.`);
  }
  return input.sources.map((source) => {
    if (!source || typeof source.assetId !== "string") {
      fail("INVALID_SOURCE", `${format.label} needs an asset ID per source.`);
    }
    const assetId = source.assetId.trim().toLowerCase();
    if (assetId.length === 0) {
      fail("INVALID_SOURCE", `${format.label} needs an asset ID per source.`);
    }
    const role = source.role;
    if (typeof role !== "string" || !Object.hasOwn(renderSourceRoles, role)) {
      fail("INVALID_ROLE", `${format.label} does not accept an unknown role.`);
    }
    if (!Number.isSafeInteger(source.version) || source.version < 1) {
      fail("INVALID_VERSION", `${format.label} needs a pinned source version.`);
    }
    const pinned = { assetId, version: source.version };
    return { ...pinned, role: role as RenderSourceRole };
  });
}

function assertRoles(format: MotionFormat, pins: readonly MotionPin[]) {
  const counts = new Map<RenderSourceRole, number>();
  for (const pin of pins) {
    if (!format.allowedRoles.includes(pin.role)) {
      fail("INVALID_ROLE", `${format.label} does not compose ${pin.role}.`);
    }
    counts.set(pin.role, (counts.get(pin.role) ?? 0) + 1);
  }
  for (const role of format.requiredRoles) {
    if (!counts.has(role)) {
      fail("MISSING_LAYER", `${format.label} needs a ${role} source.`);
    }
  }
  const scenes = counts.get("scene") ?? 0;
  if (scenes < format.scenes.min) {
    fail(
      "MISSING_LAYER",
      `${format.label} needs at least ${format.scenes.min} scene sources.`,
    );
  }
  if (scenes > format.scenes.max) {
    fail(
      "INVALID_SOURCE",
      `${format.label} composes at most ${format.scenes.max} scene sources.`,
    );
  }
  if ((counts.get("overlay") ?? 0) > 1) {
    fail("INVALID_ROLE", `${format.label} composes one overlay source.`);
  }
}

function readCues(
  format: MotionFormat,
  input: RenderInput,
  durationMs: number,
  sceneCount: number,
): RenderCaptionInput[] {
  if (!Array.isArray(input.captions)) {
    fail("INVALID_CAPTION", `${format.label} cues must be a list.`);
  }
  const captions: RenderCaptionInput[] = [];
  for (const cue of input.captions) {
    if (!cue || typeof cue.text !== "string") {
      fail("INVALID_CAPTION", `${format.label} needs text for every cue.`);
    }
    captions.push({
      startMs: cue.startMs,
      endMs: cue.endMs,
      text: cue.text.trim(),
    });
  }
  if (format.cueRule === "optional") return captions;
  if (captions.length === 0) {
    const unit = format.cueRule === "drawing-beats" ? "panel" : "phrase";
    fail("INVALID_CAPTION", `${format.label} needs one cue per ${unit}.`);
  }
  let expected = 0;
  for (const cue of captions) {
    if (cue.startMs !== expected) {
      fail("INVALID_TIMING", `${format.label} cues must tile from zero.`);
    }
    if (!Number.isSafeInteger(cue.endMs) || cue.endMs <= cue.startMs) {
      fail("INVALID_TIMING", `${format.label} cues need a positive span.`);
    }
    expected = cue.endMs;
  }
  if (expected !== durationMs) {
    fail("INVALID_TIMING", `${format.label} cues must end at the duration.`);
  }
  if (format.cueRule === "drawing-beats" && captions.length !== sceneCount) {
    fail("INVALID_TIMING", "Chalkboard draws one panel per cue.");
  }
  if (format.cueRule === "lyric-phrases" && captions.length < 2) {
    fail("INVALID_CAPTION", "Singing Ad needs at least two lyric cues.");
  }
  return captions;
}

function equalSlices(count: number, durationMs: number): RenderTiming[] {
  return Array.from({ length: count }, (_, index) => ({
    startMs: Math.floor((index * durationMs) / count),
    endMs: Math.floor(((index + 1) * durationMs) / count),
  }));
}

/**
 * Validates one motion request and fixes its layer spans, cue script and
 * tracks. It runs before the port resolves anything, so a missing role, a
 * forbidden layer or a cue that does not tile fails without provider work.
 */
export function motionPlan(input: RenderInput): MotionPlan {
  const format = motionSpec(input.formatKey);
  if (
    !Number.isSafeInteger(input.durationMs) ||
    input.durationMs < format.minDurationMs
  ) {
    fail(
      "INVALID_DURATION",
      `${format.label} renders for at least ${format.minDurationMs} ms.`,
    );
  }
  const durationMs = input.durationMs;
  const pins = readPins(input, format);
  assertRoles(format, pins);
  const scenes = pins.filter((pin) => pin.role === "scene");
  const captions = readCues(format, input, durationMs, scenes.length);
  const timings =
    format.cueRule === "drawing-beats"
      ? captions.map(({ startMs, endMs }) => ({ startMs, endMs }))
      : equalSlices(scenes.length, durationMs);
  const stages: MotionStage[] = scenes.map((pin, index) => ({
    ...pin,
    timing: timings[index],
  }));
  const full: RenderTiming = { startMs: 0, endMs: durationMs };
  const stacked: readonly RenderSourceRole[] = ["overlay", "brand"];
  for (const role of stacked) {
    for (const pin of pins) {
      if (pin.role === role) stages.push({ ...pin, timing: full });
    }
  }
  const audio: MotionTrack[] = [];
  for (const pin of pins) {
    if (renderSourceRoles[pin.role] !== "audio") continue;
    const role = pin.role as RenderAudioRole;
    audio.push({
      role,
      assetId: pin.assetId,
      version: pin.version,
      gainDb: renderAudioGainDb[role],
      timing: full,
    });
  }
  const effectIds: RenderEffectId[] = [];
  if (captions.length > 0) effectIds.push("caption-overlay");
  if (scenes.length > 1) effectIds.push("scene-transition");
  return {
    formatKey: format.formatKey,
    label: format.label,
    compositionKey: format.compositionKey,
    prompt: typeof input.prompt === "string" ? input.prompt.trim() : "",
    durationMs,
    stages,
    captions,
    audio,
    effectIds,
  };
}

function keyOf(pin: MotionPin): string {
  return `${pin.role}:${pin.assetId}:${pin.version}`;
}

function stageTimeline(
  plan: MotionPlan,
  timeline: RenderTimeline,
): RenderTimeline {
  // The adapter is bound to one request. It must not restage the layers of
  // another format or another duration.
  if (timeline.formatKey !== plan.formatKey) {
    fail("UNSUPPORTED_FORMAT", `${plan.label} does not stage another format.`);
  }
  if (timeline.durationMs !== plan.durationMs) {
    fail("INVALID_DURATION", `${plan.label} does not stage another duration.`);
  }
  const spans = new Map<string, RenderTiming>();
  for (const stage of plan.stages) spans.set(keyOf(stage), stage.timing);
  return {
    ...timeline,
    layers: timeline.layers.map((layer) => {
      if (layer.kind === "caption") return layer;
      const timing = spans.get(keyOf(layer.source));
      if (!timing) {
        throw new RenderContractError(
          "UNRESOLVED_SOURCE",
          `${plan.label} staged a source outside its plan.`,
        );
      }
      return { ...layer, timing };
    }),
  };
}

/**
 * The approved staging adapter for one motion request. A caller injects it
 * into the port (`effects`); the port's capability still has to declare the
 * same effects, so the adapter never approves itself.
 */
export function motionEffects(input: RenderInput): RenderEffectAdapter {
  const plan = motionPlan(input);
  return {
    effectIds: plan.effectIds,
    async apply({ timeline }) {
      return stageTimeline(plan, timeline);
    },
  };
}

function samePin(planned: MotionPin, resolved: MotionPin): boolean {
  return (
    planned.assetId === resolved.assetId &&
    planned.version === resolved.version &&
    planned.role === resolved.role
  );
}

function sameSpan(planned: RenderTiming, timing: RenderTiming): boolean {
  return planned.startMs === timing.startMs && planned.endMs === timing.endMs;
}

/** Rejects a composed timeline that left the format's plan. */
function assertMotionTimeline(plan: MotionPlan, timeline: RenderTimeline) {
  if (timeline.formatKey !== plan.formatKey) {
    fail("UNSUPPORTED_FORMAT", "The port composed another format.");
  }
  if (timeline.durationMs !== plan.durationMs) {
    fail("INVALID_DURATION", `${plan.label} left its duration.`);
  }
  // The contract only checks the timeline against whatever the port advertises,
  // so a port that names this slug but pins another composition would otherwise
  // compose this plan into the wrong format implementation.
  if (timeline.compositionKey !== plan.compositionKey) {
    fail("INVALID_CAPABILITY", `${plan.label} composed another composition.`);
  }
  if (timeline.prompt !== plan.prompt) {
    fail("INVALID_PROMPT", `${plan.label} left its prompt.`);
  }
  const scenes = timeline.layers.filter(
    (layer): layer is RenderScene => layer.kind === "scene",
  );
  const captions = timeline.layers.filter(
    (layer): layer is RenderCaption => layer.kind === "caption",
  );
  if (scenes.length !== plan.stages.length) {
    fail("MISSING_LAYER", `${plan.label} composed another layer count.`);
  }
  if (captions.length !== plan.captions.length) {
    fail("INVALID_CAPTION", `${plan.label} composed another cue count.`);
  }
  for (const [index, layer] of scenes.entries()) {
    const stage = plan.stages[index];
    if (!samePin(stage, layer.source)) {
      fail("UNRESOLVED_SOURCE", `${plan.label} composed another source.`);
    }
    if (!sameSpan(stage.timing, layer.timing)) {
      fail(
        "INVALID_TIMING",
        `${plan.label} moved ${stage.role} ${stage.assetId}.`,
      );
    }
  }
  for (const [index, layer] of captions.entries()) {
    const cue = plan.captions[index];
    const settled =
      layer.text === cue.text &&
      layer.timing.startMs === cue.startMs &&
      layer.timing.endMs === cue.endMs;
    if (!settled) {
      fail("INVALID_CAPTION", `${plan.label} composed another cue.`);
    }
  }
  if (timeline.audio.length !== plan.audio.length) {
    fail("MISSING_LAYER", `${plan.label} composed another track count.`);
  }
  for (const [index, track] of timeline.audio.entries()) {
    const planned = plan.audio[index];
    if (!samePin(planned, track.source)) {
      fail("UNRESOLVED_SOURCE", `${plan.label} mixed another track.`);
    }
    const settled =
      track.gainDb === planned.gainDb && sameSpan(planned.timing, track.timing);
    if (!settled) {
      fail("INVALID_TIMING", `${plan.label} mixed a track off its span.`);
    }
  }
}

/**
 * Renders one motion format through `render(input, port)`. The plan is fixed
 * before the port is touched, the port keeps its own capabilities, resolver,
 * effects and composer, and the composed timeline is verified against the plan
 * before any bytes leave the port.
 */
export async function renderFormat(
  input: RenderInput,
  port: RenderPort,
): Promise<RenderOutput> {
  const plan = motionPlan(input);
  const checked: RenderPort = {
    capabilities: () => port.capabilities(),
    resolve: (source) => port.resolve(source),
    async compose(timeline) {
      assertMotionTimeline(plan, timeline);
      return port.compose(timeline);
    },
    ...(port.effects ? { effects: port.effects } : {}),
  };
  return render(input, checked);
}
