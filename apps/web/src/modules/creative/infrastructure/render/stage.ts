/**
 * Stage-bound Creative formats (Creative-F05).
 *
 * Four catalog formats are bound here: a phone screen capture with a presenter
 * (`green-screen-mobile-app`), a news desk with a chyron (`news-anchor`), a
 * conference stage carrying one idea (`ted-talk`) and a two-host conversation
 * (`podcast`). Each one names the roles it authorises, its bottom-to-top visual
 * stack, the audio tracks it mixes and the duration window it holds.
 *
 * `RenderInput` carries no layout semantics, so `stageLayout` exposes them as
 * typed metadata and `renderFormat` binds them to the domain contract. The
 * module validates the request, hands the exact pinned versions to the injected
 * port, then re-checks the ordered timeline the port composed — composition,
 * pins, turns, caption text, cue order and mix — before the bytes leave the
 * contract. The contract is handed a detached copy of what was validated, so a
 * caller cannot change a render while it is in flight. Nothing here fetches,
 * stores or shells out, and every format that is not listed stays unsupported.
 */
import {
  type RenderAudioRole,
  type RenderCapability,
  type RenderCaption,
  type RenderCaptionInput,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderEffectId,
  type RenderInput,
  type RenderLayer,
  type RenderMime,
  type RenderOutput,
  type RenderPort,
  type RenderScene,
  type RenderSourceInput,
  type RenderSourceRole,
  type RenderTimeline,
  type RenderTiming,
  render,
  renderAudioGainDb,
  renderSourceRoles,
} from "../../domain/render-contract";

/** The formats this stage owns, in catalog order. */
export const formatKeys = [
  "green-screen-mobile-app",
  "news-anchor",
  "ted-talk",
  "podcast",
] as const;

export type StageFormatKey = (typeof formatKeys)[number];

/** One named position in a format's composition. */
type StageSlot = Readonly<{
  /** Stable position name, e.g. `capture` or `presenter`. */
  slot: string;
  role: RenderSourceRole;
  /** What a source bound here must carry. */
  purpose: string;
  /** Optional positions may stay empty; required ones must be bound. */
  required: boolean;
}>;

type StageFormat = Readonly<{
  formatKey: StageFormatKey;
  compositionKey: string;
  mime: RenderMime;
  /** Inclusive output window, in whole milliseconds. */
  duration: Readonly<{ minMs: number; maxMs: number }>;
  /** Visual stack, bottom layer first: scenes, then overlay, then brand. */
  visuals: readonly StageSlot[];
  /** Authorised audio roles. The mix order follows the request order. */
  audio: readonly StageSlot[];
  /** Whether a request must carry caption cues. */
  cues: "required" | "optional";
}>;

const stageFormats: readonly StageFormat[] = [
  {
    formatKey: "green-screen-mobile-app",
    compositionKey: "green-screen-mobile-app:capture+presenter",
    mime: "video/mp4",
    duration: { minMs: 3_000, maxMs: 30_000 },
    visuals: [
      {
        slot: "capture",
        role: "scene",
        purpose: "The app screen capture that fills the frame",
        required: true,
      },
      {
        slot: "presenter",
        role: "overlay",
        purpose: "The presenter filmed against a green screen",
        required: true,
      },
      {
        slot: "app-mark",
        role: "brand",
        purpose: "The app mark shown over the capture",
        required: false,
      },
    ],
    audio: [
      {
        slot: "presenter-voice",
        role: "voiceover",
        purpose: "The presenter talking the viewer through the app",
        required: true,
      },
      {
        slot: "music-bed",
        role: "music",
        purpose: "A bed mixed below the presenter",
        required: false,
      },
    ],
    cues: "optional",
  },
  {
    formatKey: "news-anchor",
    compositionKey: "news-anchor:desk+chyron",
    mime: "video/mp4",
    duration: { minMs: 5_000, maxMs: 60_000 },
    visuals: [
      {
        slot: "desk",
        role: "scene",
        purpose: "The anchor read from the studio desk",
        required: true,
      },
      {
        slot: "chyron",
        role: "overlay",
        purpose: "The broadcast chyron over the desk",
        required: true,
      },
      {
        slot: "studio-mark",
        role: "brand",
        purpose: "The station mark in the broadcast corner",
        required: false,
      },
    ],
    audio: [
      {
        slot: "anchor-voice",
        role: "voiceover",
        purpose: "The anchor reading tonight's top story",
        required: true,
      },
      {
        slot: "broadcast-bed",
        role: "music",
        purpose: "The news bed every bulletin carries",
        required: true,
      },
    ],
    cues: "optional",
  },
  {
    formatKey: "ted-talk",
    compositionKey: "ted-talk:stage+idea",
    mime: "video/mp4",
    duration: { minMs: 5_000, maxMs: 60_000 },
    visuals: [
      {
        slot: "stage",
        role: "scene",
        purpose: "The speaker alone on the conference stage",
        required: true,
      },
      {
        slot: "slide",
        role: "overlay",
        purpose: "The slide carrying the one idea",
        required: false,
      },
      {
        slot: "event-mark",
        role: "brand",
        purpose: "The event mark behind the speaker",
        required: true,
      },
    ],
    audio: [
      {
        slot: "speaker-voice",
        role: "voiceover",
        purpose: "The speaker delivering the talk",
        required: true,
      },
      {
        slot: "hall-bed",
        role: "music",
        purpose: "A bed under the room",
        required: false,
      },
    ],
    cues: "optional",
  },
  {
    formatKey: "podcast",
    compositionKey: "podcast:host-guest-turns",
    mime: "video/mp4",
    duration: { minMs: 3_000, maxMs: 60_000 },
    visuals: [
      {
        slot: "opening",
        role: "scene",
        purpose: "The first speaker's camera on the opening turn",
        required: true,
      },
      {
        slot: "answering",
        role: "scene",
        purpose: "The second speaker's camera answering that turn",
        required: true,
      },
      {
        slot: "title",
        role: "brand",
        purpose: "The show title over the conversation",
        required: false,
      },
    ],
    audio: [
      {
        slot: "dialogue",
        role: "voiceover",
        purpose: "The conversation both cameras share",
        required: true,
      },
      {
        slot: "theme",
        role: "music",
        purpose: "The show theme under the dialogue",
        required: false,
      },
    ],
    cues: "required",
  },
];

/** A slot resolved to the exact pinned source the request supplied. */
export type StageBinding = Readonly<{
  slot: string;
  role: RenderSourceRole;
  purpose: string;
  assetId: string;
  version: number;
}>;

/** The layout, roles and cues a request carries outside `RenderInput`. */
export type StageLayout = Readonly<{
  formatKey: StageFormatKey;
  compositionKey: string;
  mime: RenderMime;
  durationMs: number;
  /** Bottom-to-top visual stack, in composition order. */
  layers: readonly StageBinding[];
  /** Authorised audio tracks, in mix order. */
  audio: readonly StageBinding[];
  /** Caption cues in cue order; empty when the request carries none. */
  cues: readonly RenderTiming[];
}>;

/**
 * The capability each stage format needs a port to declare. Declaring an effect
 * here is not an approval: a port must also bind an adapter that lists the same
 * effect before the contract will apply it.
 */
export function stageCapabilities(): readonly RenderCapability[] {
  return stageFormats.map(({ formatKey, compositionKey, mime, visuals }) => {
    const effectIds: RenderEffectId[] = ["caption-overlay"];
    if (visuals.filter((slot) => slot.role === "scene").length > 1) {
      effectIds.push("scene-transition");
    }
    return { formatKey, compositionKey, mime, effectIds };
  });
}

function fail(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

function stageFormatOf(formatKey: string): StageFormat {
  const format = stageFormats.find((entry) => entry.formatKey === formatKey);
  if (!format) {
    fail(
      "UNSUPPORTED_FORMAT",
      `Only ${formatKeys.join(", ")} render on the stage.`,
    );
  }
  return format;
}

function assertStageDuration(format: StageFormat, durationMs: number): number {
  const { minMs, maxMs } = format.duration;
  if (
    !Number.isSafeInteger(durationMs) ||
    durationMs < minMs ||
    durationMs > maxMs
  ) {
    fail(
      "INVALID_DURATION",
      `${format.formatKey} renders ${minMs / 1000} to ${maxMs / 1000} seconds.`,
    );
  }
  return durationMs;
}

function bindSlot(slot: StageSlot, source: RenderSourceInput): StageBinding {
  if (typeof source.assetId !== "string" || source.assetId.length === 0) {
    fail("INVALID_SOURCE", `${slot.slot} needs a pinned asset.`);
  }
  if (!Number.isSafeInteger(source.version) || source.version < 1) {
    fail("INVALID_VERSION", `${slot.slot} needs a pinned version.`);
  }
  return {
    slot: slot.slot,
    role: slot.role,
    purpose: slot.purpose,
    assetId: source.assetId.toLowerCase(),
    version: source.version,
  };
}

/** Bottom-to-top visual bindings and mix-order audio bindings. */
type StageSources = Readonly<{
  layers: readonly StageBinding[];
  audio: readonly StageBinding[];
}>;

function bindSources(
  format: StageFormat,
  sources: readonly RenderSourceInput[],
): StageSources {
  if (!Array.isArray(sources)) {
    fail("INVALID_SOURCE", "Stage sources must be a list.");
  }
  const positions = new Map<RenderSourceRole, StageSlot[]>();
  for (const slot of [...format.visuals, ...format.audio]) {
    const list = positions.get(slot.role);
    if (list) list.push(slot);
    else positions.set(slot.role, [slot]);
  }
  const supplied = new Map<RenderSourceRole, RenderSourceInput[]>();
  for (const source of sources) {
    if (!source || typeof source.role !== "string") {
      fail("INVALID_ROLE", "Every stage source needs a role.");
    }
    if (!Object.hasOwn(renderSourceRoles, source.role)) {
      fail(
        "INVALID_ROLE",
        "Source roles are scene, overlay, brand, voiceover or music.",
      );
    }
    const role = source.role as RenderSourceRole;
    if (!positions.has(role)) {
      fail("INVALID_ROLE", `${format.formatKey} carries no ${role} slot.`);
    }
    const list = supplied.get(role);
    if (list) list.push(source);
    else supplied.set(role, [source]);
  }
  const bound = new Map<string, StageBinding>();
  for (const [role, slots] of positions) {
    const given = supplied.get(role) ?? [];
    if (given.length > slots.length) {
      if (role === "scene") {
        const turns = slots.length === 1 ? "turn" : "turns";
        fail(
          "INVALID_SOURCE",
          `${format.formatKey} has ${slots.length} scene ${turns}.`,
        );
      }
      fail("INVALID_ROLE", `${format.formatKey} carries one ${role} slot.`);
    }
    for (const [index, source] of given.entries()) {
      const slot = slots.at(index);
      if (!slot) continue;
      bound.set(slot.slot, bindSlot(slot, source));
    }
    for (const slot of slots) {
      if (!slot.required || bound.has(slot.slot)) continue;
      fail(
        "MISSING_LAYER",
        `${format.formatKey} needs a ${slot.slot} ${role}.`,
      );
    }
  }
  const layers: StageBinding[] = [];
  for (const slot of format.visuals) {
    const binding = bound.get(slot.slot);
    if (binding) layers.push(binding);
  }
  const audioSlots = new Map<RenderSourceRole, StageSlot>();
  for (const slot of format.audio) audioSlots.set(slot.role, slot);
  const audio: StageBinding[] = [];
  for (const { role } of sources) {
    const slot = audioSlots.get(role as RenderSourceRole);
    const binding = slot ? bound.get(slot.slot) : undefined;
    if (binding) audio.push(binding);
  }
  return { layers, audio };
}

function bindCues(
  format: StageFormat,
  captions: readonly RenderCaptionInput[],
): readonly RenderTiming[] {
  if (!Array.isArray(captions)) {
    fail("INVALID_CAPTION", "Stage captions must be a list.");
  }
  if (format.cues === "required" && captions.length === 0) {
    fail("INVALID_CAPTION", `${format.formatKey} needs caption cues.`);
  }
  return captions.map((caption) => ({
    startMs: caption.startMs,
    endMs: caption.endMs,
  }));
}

/**
 * Binds one request to its format: which roles it authorises, which pinned
 * source fills each position, its audio tracks and its caption cues. Every
 * request rejection happens here, before a port resolves or composes anything.
 */
export function stageLayout(input: RenderInput): StageLayout {
  const format = stageFormatOf(input.formatKey);
  const durationMs = assertStageDuration(format, input.durationMs);
  const { layers, audio } = bindSources(format, input.sources);
  return {
    formatKey: format.formatKey,
    compositionKey: format.compositionKey,
    mime: format.mime,
    durationMs,
    layers,
    audio,
    cues: bindCues(format, input.captions),
  };
}

function isStagedVisual(layer: RenderLayer): layer is RenderScene {
  return layer.kind === "scene";
}

function isStagedCaption(layer: RenderLayer): layer is RenderCaption {
  return layer.kind === "caption";
}

/**
 * The caption text of exactly what `stageLayout` accepted, trimmed the way the
 * contract trims it. `StageLayout` carries cue timings only, so the validated
 * text travels with the bound port rather than widening the exported layout.
 */
function stagedCueTexts(
  captions: readonly RenderCaptionInput[],
): readonly string[] {
  return captions.map(({ text }) =>
    typeof text === "string" ? text.trim() : "",
  );
}

/**
 * Caption cues keep their validated text, their order and their count. An
 * approved effect may restate the cue boundaries, but only an ordered,
 * non-overlapping sequence of the unchanged text proves the cues survived.
 */
function assertStagedCaptions(
  cueTexts: readonly string[],
  captions: readonly RenderCaption[],
  durationMs: number,
): void {
  if (captions.length !== cueTexts.length) {
    fail(
      "INVALID_CAPTION",
      captions.length < cueTexts.length
        ? "The port dropped a caption cue."
        : "The port added a caption cue.",
    );
  }
  let previousEndMs = 0;
  for (const [index, caption] of captions.entries()) {
    const expected = cueTexts.at(index);
    const text =
      typeof caption.text === "string" ? caption.text.trim() : undefined;
    if (expected === undefined || text !== expected) {
      fail("INVALID_CAPTION", "The port rewrote a validated caption cue.");
    }
    const { startMs, endMs } = caption.timing;
    if (startMs < previousEndMs || endMs <= startMs || endMs > durationMs) {
      fail("INVALID_TIMING", "Caption cues must stay ordered without overlap.");
    }
    previousEndMs = endMs;
  }
}

/**
 * Checks the ordered timeline a port is about to compose against the bound
 * layout: the composition, every pinned source, the speaker turns, the caption
 * cues and the authorised gain per audio track. An approved effect may restate
 * timings, but it may not reseat a pin, substitute or reorder a cue, or change
 * the mix.
 */
function assertStagedTimeline(
  layout: StageLayout,
  cueTexts: readonly string[],
  timeline: RenderTimeline,
): void {
  if (
    timeline.formatKey !== layout.formatKey ||
    timeline.compositionKey !== layout.compositionKey ||
    timeline.mime !== layout.mime
  ) {
    fail("INVALID_CAPABILITY", "The port switched the staged composition.");
  }
  if (timeline.durationMs !== layout.durationMs) {
    fail("INVALID_DURATION", "The port changed the staged duration.");
  }
  const visuals = timeline.layers.filter(isStagedVisual);
  if (visuals.length !== layout.layers.length) {
    fail("MISSING_LAYER", "The port dropped a staged visual layer.");
  }
  assertStagedCaptions(
    cueTexts,
    timeline.layers.filter(isStagedCaption),
    timeline.durationMs,
  );
  for (const [index, layer] of visuals.entries()) {
    const binding = layout.layers[index];
    if (!binding) {
      fail("MISSING_LAYER", "The port composed an unstaged visual layer.");
    }
    if (layer.source.role !== binding.role) {
      fail(
        "INVALID_ROLE",
        `The ${binding.slot} layer is a ${layer.source.role}.`,
      );
    }
    if (
      layer.source.assetId !== binding.assetId ||
      layer.source.version !== binding.version
    ) {
      fail(
        "UNRESOLVED_SOURCE",
        `The ${binding.slot} layer is not the pinned source.`,
      );
    }
  }
  let covered = 0;
  for (const layer of visuals) {
    if (layer.source.role !== "scene") continue;
    if (layer.timing.startMs !== covered) {
      fail("INVALID_TIMING", "Speaker turns must tile the duration.");
    }
    covered = layer.timing.endMs;
  }
  if (covered !== timeline.durationMs) {
    fail("INVALID_TIMING", "Speaker turns must cover the duration.");
  }
  if (timeline.audio.length !== layout.audio.length) {
    fail("MISSING_LAYER", "The port dropped an authorised audio track.");
  }
  for (const [index, track] of timeline.audio.entries()) {
    const binding = layout.audio[index];
    if (!binding) {
      fail("MISSING_LAYER", "The port mixed an unauthorised track.");
    }
    if (track.track !== index || track.source.role !== binding.role) {
      fail("INVALID_ROLE", `The ${binding.slot} track is not in mix order.`);
    }
    if (
      track.source.assetId !== binding.assetId ||
      track.source.version !== binding.version
    ) {
      fail(
        "UNRESOLVED_SOURCE",
        `The ${binding.slot} track is not the pinned source.`,
      );
    }
    if (track.gainDb !== renderAudioGainDb[binding.role as RenderAudioRole]) {
      fail("INVALID_ROLE", `The ${binding.slot} track keeps its set gain.`);
    }
    const { startMs, endMs } = track.timing;
    if (startMs < 0 || endMs <= startMs || endMs > timeline.durationMs) {
      fail(
        "INVALID_TIMING",
        `The ${binding.slot} track falls outside the duration.`,
      );
    }
  }
}

function bindStage(
  port: RenderPort,
  layout: StageLayout,
  cueTexts: readonly string[],
): RenderPort {
  const matches = port
    .capabilities()
    .filter((capability) => capability.formatKey === layout.formatKey);
  if (matches.length === 0) {
    fail(
      "MISSING_CAPABILITY",
      `The render port does not serve ${layout.formatKey}.`,
    );
  }
  if (matches.length > 1) {
    fail("INVALID_CAPABILITY", `One capability may serve ${layout.formatKey}.`);
  }
  const [capability] = matches;
  if (
    capability.compositionKey.trim() !== layout.compositionKey ||
    capability.mime !== layout.mime
  ) {
    fail(
      "INVALID_CAPABILITY",
      `${layout.formatKey} composes as ${capability.compositionKey}.`,
    );
  }
  return {
    capabilities: () => port.capabilities(),
    resolve: (source) => port.resolve(source),
    ...(port.effects ? { effects: port.effects } : {}),
    async compose(timeline) {
      assertStagedTimeline(layout, cueTexts, timeline);
      return port.compose(timeline);
    },
  };
}

/**
 * A detached copy of exactly what `stageLayout` accepted. The contract builds
 * its timeline from `captions`, `prompt` and `durationMs` only after the port
 * has resolved every pin, so the caller's arrays must not stay reachable: a
 * caller that reuses or rewrites its request mid-render would otherwise change
 * what is composed, or turn a valid request into a spurious failure.
 */
function stagedRequest(input: RenderInput, layout: StageLayout): RenderInput {
  return {
    formatKey: layout.formatKey,
    prompt: input.prompt,
    durationMs: layout.durationMs,
    sources: input.sources.map(({ assetId, version, role }) => ({
      assetId,
      version,
      role,
    })),
    captions: input.captions.map(({ startMs, endMs, text }) => ({
      startMs,
      endMs,
      text,
    })),
  };
}

/**
 * Validates one request against its stage format and renders it through the
 * injected port. The port still owns storage and provider access: it receives
 * only pins this request supplied, an approved effect adapter it already
 * declared and the ordered timeline the contract built.
 */
export async function renderFormat(
  input: RenderInput,
  port: RenderPort,
): Promise<RenderOutput> {
  const layout = stageLayout(input);
  const staged = stagedRequest(input, layout);
  return render(
    staged,
    bindStage(port, layout, stagedCueTexts(staged.captions)),
  );
}
