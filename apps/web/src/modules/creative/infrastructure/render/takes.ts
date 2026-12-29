/**
 * Camera-led house formats (Creative-F05): `yapper`, `three-takes`,
 * `two-people-car` and `whiteboard-explainer`.
 *
 * `render` owns request validation, pinned resolution, layer order and cue
 * timing. This module adds the direction a prompt cannot carry: how many visual
 * layers each look pins, how long the look may run, and how its caption cues line
 * up with the shots and the voice track. It also pins the composition each look
 * must be composed as, so a port cannot silently render it with another
 * composition, and names the side of the split frame each car speaker holds so
 * the driver is never hidden by the passenger. Nothing here reads storage, opens
 * a socket or calls a provider.
 */

import { formats } from "@/components/fastlane/data";
import {
  RenderContractError,
  type RenderContractErrorCode,
  type RenderInput,
  type RenderOutput,
  type RenderPort,
  type RenderScene,
  type RenderSourceRole,
  type RenderTimeline,
  render,
  renderLimits,
} from "../../domain/render-contract";
import { studioMode } from "../../domain/studio-catalog";

/** The four slugs this module renders, in catalog order. */
export const formatKeys = [
  "yapper",
  "three-takes",
  "two-people-car",
  "whiteboard-explainer",
] as const;

export type TakesFormatKey = (typeof formatKeys)[number];

/** Who sits in which half of the split screen. */
export type TakesSpeaker = "driver" | "passenger";

/** Visual roles the contract stacks bottom to top. */
export type TakesVisualRole = "scene" | "overlay";

/** Which half of the split frame a car speaker sits in. */
export type TakesPlacement = "left" | "right";

/** The side of the split each supplied visual role carries. */
type TakesPlacements = Readonly<
  Partial<Record<TakesVisualRole, TakesPlacement>>
>;

/**
 * A car visual carrying the side of the split it belongs on. `placement` is
 * structural: `RenderScene` does not declare it and the contract's checks read
 * only the fields they know, so it reaches `compose` beside the pinned source
 * and survives the effect pass, which clones the timeline.
 */
export type TakesPlacedScene = RenderScene &
  Readonly<{ placement?: TakesPlacement }>;

/** The driver holds the left half of the car frame, the passenger the right. */
const speakerPlacements: Readonly<Record<TakesSpeaker, TakesPlacement>> = {
  driver: "left",
  passenger: "right",
};

/**
 * Direction `RenderInput` cannot carry. It is never folded into the prompt or an
 * asset ID: a car conversation names the role carrying each speaker, and a
 * whiteboard explainer names how many diagram stages the reveal draws.
 */
export type TakesDirection = Readonly<{
  speakers?: Readonly<Record<TakesSpeaker, TakesVisualRole>>;
  stages?: number;
}>;

/** Each look's composition. A port must declare exactly this key to render it. */
export const formatCompositions: Readonly<Record<TakesFormatKey, string>> = {
  yapper: "yapper:monologue-captions",
  "three-takes": "three-takes:sequential-takes",
  "two-people-car": "two-people-car:split-dialogue",
  "whiteboard-explainer": "whiteboard-explainer:progressive-diagram",
};

/** How a look's caption cues must meet its shots. */
type CueRule = "contiguous" | "one-per-take";

type TakesSpec = Readonly<{
  compositionKey: string;
  /** Shortest cut that still lets the speaker land the line. */
  minDurationMs: number;
  scenes: number;
  overlays: number;
  cueRule: CueRule;
  minCues: number;
  maxCues: number;
}>;

const specs: Readonly<Record<TakesFormatKey, TakesSpec>> = {
  // One unbroken take to the front camera: a single monologue scene, captioned
  // end to end so the yapper never appears to cut mid-thought.
  yapper: {
    compositionKey: formatCompositions.yapper,
    minDurationMs: 5_000,
    scenes: 1,
    overlays: 0,
    cueRule: "contiguous",
    minCues: 1,
    maxCues: 20,
  },
  // Three takes on the contract's equal thirds, one cue per take so the mic
  // hand-off lands with the speaker rather than in the middle of a sentence.
  "three-takes": {
    compositionKey: formatCompositions["three-takes"],
    minDurationMs: 6_000,
    scenes: 3,
    overlays: 0,
    cueRule: "one-per-take",
    minCues: 3,
    maxCues: 3,
  },
  // Two speakers held at once: the driver is the scene and the passenger stacks
  // over it for the whole drive, with the dialogue mixed once on the voice track.
  "two-people-car": {
    compositionKey: formatCompositions["two-people-car"],
    minDurationMs: 8_000,
    scenes: 1,
    overlays: 1,
    cueRule: "contiguous",
    minCues: 2,
    maxCues: 30,
  },
  // A hand-drawn reveal: one canvas, and the diagram advances a stage per cue.
  "whiteboard-explainer": {
    compositionKey: formatCompositions["whiteboard-explainer"],
    minDurationMs: 15_000,
    scenes: 1,
    overlays: 0,
    cueRule: "contiguous",
    minCues: 2,
    maxCues: 6,
  },
};

type RoleCounts = Record<RenderSourceRole, number>;

const catalog = new Map(
  formats.map((format) => [format.slug.split("?")[0], format]),
);

function fail(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

function isFormatKey(formatKey: string): formatKey is TakesFormatKey {
  return (formatKeys as readonly string[]).includes(formatKey);
}

function assertCatalog(key: TakesFormatKey): void {
  const format = catalog.get(key);
  if (!format || studioMode(key) !== "video") {
    fail(
      "UNSUPPORTED_FORMAT",
      `The catalog does not offer ${key} as a rendered video format.`,
    );
  }
}

function approveCapability(port: RenderPort, key: TakesFormatKey): void {
  const matches = port
    .capabilities()
    .filter((capability) => capability.formatKey === key);
  if (matches.length === 0) {
    fail("MISSING_CAPABILITY", `No render capability is bound for ${key}.`);
  }
  if (matches.length > 1) {
    fail("INVALID_CAPABILITY", `One capability may serve ${key}.`);
  }
  const capability = matches[0];
  if (
    capability.mime !== "video/mp4" ||
    capability.compositionKey.trim() !== formatCompositions[key]
  ) {
    fail(
      "INVALID_CAPABILITY",
      `${key} is composed as ${formatCompositions[key]} in video/mp4.`,
    );
  }
  if (!(capability.effectIds ?? []).includes("caption-overlay")) {
    fail("MISSING_CAPABILITY", `The ${key} capability omits caption-overlay.`);
  }
}

function assertDuration(
  key: TakesFormatKey,
  spec: TakesSpec,
  durationMs: number,
): void {
  const bounded =
    Number.isSafeInteger(durationMs) &&
    durationMs >= spec.minDurationMs &&
    durationMs <= renderLimits.maxVideoDurationMs;
  if (!bounded) {
    fail(
      "INVALID_DURATION",
      `${key} runs for ${spec.minDurationMs} to ${renderLimits.maxVideoDurationMs} whole milliseconds.`,
    );
  }
}

function countRoles(input: RenderInput): RoleCounts {
  if (!Array.isArray(input.sources)) {
    fail("INVALID_SOURCE", "Render sources must be a list.");
  }
  const counts: RoleCounts = {
    scene: 0,
    overlay: 0,
    brand: 0,
    voiceover: 0,
    music: 0,
  };
  for (const source of input.sources) {
    if (!source || typeof source.assetId !== "string") {
      fail("INVALID_SOURCE", "Every camera-led source needs an asset ID.");
    }
    if (!Object.hasOwn(counts, source.role)) {
      fail(
        "INVALID_ROLE",
        "Camera-led formats carry scene, overlay, brand, voiceover or music pins.",
      );
    }
    counts[source.role as RenderSourceRole] += 1;
  }
  return counts;
}

function requireLayers(
  key: TakesFormatKey,
  role: "scene" | "overlay",
  count: number,
  expected: number,
): void {
  if (count < expected) {
    fail("MISSING_LAYER", `${key} needs ${expected} ${role} pin(s).`);
  }
  if (count > expected) {
    fail("INVALID_ROLE", `${key} carries exactly ${expected} ${role} pin(s).`);
  }
}

function assertRoles(
  input: RenderInput,
  key: TakesFormatKey,
  spec: TakesSpec,
): void {
  const counts = countRoles(input);
  requireLayers(key, "scene", counts.scene, spec.scenes);
  requireLayers(key, "overlay", counts.overlay, spec.overlays);
  // Every camera-led look is spoken: the voice track must cover the same span as
  // the shots it was drafted against.
  if (counts.voiceover < 1) {
    fail("MISSING_LAYER", `${key} needs one voice track matching its shots.`);
  }
  if (counts.voiceover > 1) {
    fail("INVALID_ROLE", `${key} carries one voice track.`);
  }
  if (counts.music > 1) fail("INVALID_ROLE", `${key} carries one music bed.`);
  if (counts.brand > 1) fail("INVALID_ROLE", `${key} carries one brand layer.`);
}

const visualRoles: readonly TakesVisualRole[] = ["scene", "overlay"];

function assertSpeakers(key: TakesFormatKey, direction: TakesDirection): void {
  const { speakers } = direction;
  if (key !== "two-people-car") {
    if (speakers !== undefined) {
      fail("INVALID_ROLE", `${key} carries no driver/passenger mapping.`);
    }
    return;
  }
  if (speakers === undefined) {
    fail(
      "MISSING_LAYER",
      "two-people-car needs the role carrying each speaker in the split.",
    );
  }
  for (const speaker of ["driver", "passenger"] as const) {
    if (!visualRoles.includes(speakers[speaker])) {
      fail("INVALID_ROLE", "Speakers sit in the scene or overlay layer.");
    }
  }
  if (speakers.driver === speakers.passenger) {
    fail("INVALID_ROLE", "The driver and passenger hold different layers.");
  }
}

function assertCues(
  input: RenderInput,
  key: TakesFormatKey,
  spec: TakesSpec,
): void {
  const cues = input.captions;
  if (!Array.isArray(cues)) {
    fail("INVALID_CAPTION", "Render captions must be a list.");
  }
  if (cues.length < spec.minCues || cues.length > spec.maxCues) {
    fail(
      "INVALID_CAPTION",
      `${key} carries ${spec.minCues} to ${spec.maxCues} caption cue(s).`,
    );
  }
  for (const cue of cues) {
    if (!cue) fail("INVALID_TIMING", `A ${key} cue needs a span.`);
    const inside =
      Number.isSafeInteger(cue.startMs) &&
      Number.isSafeInteger(cue.endMs) &&
      cue.startMs >= 0 &&
      cue.endMs > cue.startMs &&
      cue.endMs <= input.durationMs;
    if (!inside) {
      fail("INVALID_TIMING", `Every ${key} cue must sit inside the duration.`);
    }
  }
  for (const [index, cue] of cues.entries()) {
    if (spec.cueRule === "one-per-take") {
      // The contract tiles one scene per take. The take's own cue must stay in
      // its own shot so a hand-off never contradicts the picture.
      const start = Math.floor((index * input.durationMs) / cues.length);
      const end = Math.floor(((index + 1) * input.durationMs) / cues.length);
      if (cue.startMs < start || cue.endMs > end) {
        fail(
          "INVALID_TIMING",
          `Take ${index + 1} keeps its cue inside its own shot.`,
        );
      }
      continue;
    }
    const previous = cues[index - 1];
    const tiled =
      index === 0 ? cue.startMs === 0 : cue.startMs === previous.endMs;
    if (!tiled) {
      fail("INVALID_TIMING", `${key} cues must tile from the first frame.`);
    }
  }
  if (
    spec.cueRule === "contiguous" &&
    cues[cues.length - 1].endMs !== input.durationMs
  ) {
    fail("INVALID_TIMING", `${key} cues must caption the whole duration.`);
  }
}

function assertStages(
  key: TakesFormatKey,
  spec: TakesSpec,
  direction: TakesDirection,
  cueCount: number,
): void {
  const { stages } = direction;
  if (key !== "whiteboard-explainer") {
    if (stages !== undefined) {
      fail("INVALID_CAPTION", `${key} draws no staged diagram.`);
    }
    return;
  }
  if (stages === undefined) {
    fail("MISSING_LAYER", "whiteboard-explainer needs its diagram stages.");
  }
  if (!Number.isSafeInteger(stages) || stages < 2 || stages > spec.maxCues) {
    fail(
      "INVALID_CAPTION",
      `whiteboard-explainer draws 2 to ${spec.maxCues} diagram stages.`,
    );
  }
  if (stages !== cueCount) {
    fail(
      "INVALID_CAPTION",
      "Every diagram stage needs exactly one cue so the drawing follows the voice.",
    );
  }
  // The port draws stage i over cue i's span, so the stage count and the cue
  // boundaries are the reveal timing it receives in the timeline.
}

/**
 * The request `render` composes: exactly the values validated above, copied so
 * that a caller still holding its own arrays cannot change the request while
 * `render` awaits a pin resolution and then rebuilds the timeline from it.
 */
function snapshotInput(
  input: RenderInput,
  formatKey: TakesFormatKey,
): RenderInput {
  return {
    formatKey,
    prompt: input.prompt,
    durationMs: input.durationMs,
    sources: input.sources.map((source) => ({ ...source })),
    captions: input.captions.map((cue) => ({ ...cue })),
  };
}

/**
 * The validated split, keyed by the layer carrying each speaker and read once,
 * before `render` resolves a pin, so a caller still holding `direction` cannot
 * change the mapping while the render is in flight.
 */
function readPlacements(
  direction: TakesDirection,
): TakesPlacements | undefined {
  const { speakers } = direction;
  if (speakers === undefined) return undefined;
  const placements: Partial<Record<TakesVisualRole, TakesPlacement>> = {};
  for (const speaker of ["driver", "passenger"] as const) {
    const role = speakers[speaker];
    if (role !== "scene" && role !== "overlay") continue;
    placements[role] = speakerPlacements[speaker];
  }
  if (placements.scene === undefined || placements.overlay === undefined) {
    return undefined;
  }
  return placements;
}

/**
 * Adds each car visual's side of the split to the timeline `compose` receives.
 * Layer order, timing, sources and captions are copied unchanged: the contract
 * has already validated the timeline this decorates.
 */
function placeSpeakers(
  timeline: RenderTimeline,
  placements: TakesPlacements,
): RenderTimeline {
  return {
    ...timeline,
    layers: timeline.layers.map((layer) => {
      if (layer.kind !== "scene") return layer;
      const role = layer.source.role;
      if (role !== "scene" && role !== "overlay") return layer;
      const placement = placements[role];
      if (placement === undefined) return layer;
      const placed: TakesPlacedScene = { ...layer, placement };
      return placed;
    }),
  };
}

/**
 * The port `render` validates, resolves and composes through, with the car
 * placement added on the way into the caller's own `compose`. Every other call,
 * including the effect adapter, is delegated to the caller's port, so capability
 * and output checks are unchanged.
 */
function withPlacements(
  port: RenderPort,
  placements: TakesPlacements | undefined,
): RenderPort {
  if (placements === undefined) return port;
  return {
    capabilities: () => port.capabilities(),
    resolve: (source) => port.resolve(source),
    effects: port.effects,
    compose: async (timeline) =>
      port.compose(placeSpeakers(timeline, placements)),
  };
}

/**
 * Validates one camera-led look against the catalog, the port's approved
 * capability and its own direction, then hands the validated values to
 * `render`. Request rejections happen before the port resolves a pin or applies
 * an effect; resolution drift, effect output and composed bytes stay `render`'s
 * to check on the state the port actually returns.
 */
export async function renderFormat(
  input: RenderInput,
  port: RenderPort,
  direction: TakesDirection = {},
): Promise<RenderOutput> {
  const formatKey =
    typeof input.formatKey === "string" ? input.formatKey.trim() : "";
  if (!isFormatKey(formatKey)) {
    fail("UNSUPPORTED_FORMAT", `This module renders ${formatKeys.join(", ")}.`);
  }
  assertCatalog(formatKey);
  const spec = specs[formatKey];
  approveCapability(port, formatKey);
  assertDuration(formatKey, spec, input.durationMs);
  assertRoles(input, formatKey, spec);
  assertSpeakers(formatKey, direction);
  const placements = readPlacements(direction);
  assertCues(input, formatKey, spec);
  assertStages(formatKey, spec, direction, input.captions.length);
  return render(
    snapshotInput(input, formatKey),
    withPlacements(port, placements),
  );
}
