/**
 * Video Hook & Demo (Creative-F07, catalog slug `video-hook-and-demo`).
 *
 * One approved hook clip and one approved demo clip, joined exactly once at
 * the cut the caller selects. The bounded render contract in
 * `../../domain/render-contract` owns request validation, role checks, layer
 * order and the generic timeline; this module owns what the contract cannot
 * express: the two clip slots, the selected cut, the single join at that cut
 * and the proof that the delivered container carries one video track and one
 * unbroken audio bed.
 *
 * Nothing here fetches, stores or shells out. The pinned port authorizes the
 * capability, resolves the pinned versions and composes the ordered timeline.
 */
import {
  type RenderCapability,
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
  type RenderSource,
  type RenderSourceRole,
  type RenderTimeline,
  type RenderTiming,
  render,
} from "../../domain/render-contract";

/** Catalog formats this module composes. */
export const formatKeys = ["video-hook-and-demo"] as const;

export type HookDemoFormatKey = (typeof formatKeys)[number];

/** Composition a pinned port must authorize to serve this format. */
export const hookDemoCompositionKey = "hook-then-demo";

/** The approved effects this format needs and implements itself. */
const ownedEffects: readonly RenderEffectId[] = [
  "caption-overlay",
  "scene-transition",
];

/** The only capability this format accepts from a pinned port. */
export const hookDemoCapability: RenderCapability = {
  formatKey: formatKeys[0],
  compositionKey: hookDemoCompositionKey,
  mime: "video/mp4",
  effectIds: ownedEffects,
};

/** `domain/format-input.ts` offers 15, 30 or 60 second video outputs. */
export const hookDemoOutputMs: readonly number[] = [15_000, 30_000, 60_000];

export const hookDemoLimits = {
  /** A shorter hook reads as a title card, not a hook. */
  minCutMs: 1_000,
  /** One approved clip never runs longer than 30 seconds. */
  maxClipMs: 30_000,
  /** The demo needs room to read after the cut. */
  minDemoMs: 1_000,
} as const;

/** The compositor normalizes both clips onto one canvas at this frame rate. */
export const hookDemoFrameRate = 30;

/**
 * Request metadata the bounded contract does not carry: which approved clip
 * ends where. Resolution reports containers and byte lengths only, so the cut
 * comes from whoever chose the hook clip, never from a prompt or asset ID.
 */
export type HookDemoCut = Readonly<{
  /** Output time where the hook ends, on a whole frame of the canvas. */
  hookDurationMs: number;
}>;

const clipMime = "video/mp4";
const stillMimes: readonly string[] = ["image/png", "image/jpeg", "image/webp"];
const audioMimes: readonly string[] = ["audio/mpeg", "audio/wav"];
const stackRoles: readonly RenderSourceRole[] = ["brand", "voiceover", "music"];

/** A delivered cut may not drift by more than two frames of the output. */
const videoDriftMs = (2 * 1000) / hookDemoFrameRate;

/** One AAC frame at 48 kHz; the mixed bed pads by less than a few frames. */
const audioFrameMs = 1024 / 48;

function fail(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

function assertFormatKey(input: RenderInput): HookDemoFormatKey {
  const requested =
    typeof input.formatKey === "string" ? input.formatKey.trim() : "";
  for (const formatKey of formatKeys) {
    if (formatKey === requested) return formatKey;
  }
  return fail(
    "UNSUPPORTED_FORMAT",
    "This composition renders video-hook-and-demo only.",
  );
}

function assertOutputDuration(durationMs: number): void {
  if (hookDemoOutputMs.includes(durationMs)) return;
  fail(
    "INVALID_DURATION",
    "Video Hook & Demo renders 15, 30 or 60 second outputs.",
  );
}

/**
 * Both clips are `scene` sources in request order: the hook first, the demo
 * second. The remaining roles keep their contract meaning and stay optional.
 */
function assertClips(input: RenderInput): void {
  if (!Array.isArray(input.sources)) {
    fail("INVALID_SOURCE", "Render sources must be a list.");
  }
  const stacked = new Map<string, number>();
  let clips = 0;
  for (const source of input.sources) {
    const role = typeof source?.role === "string" ? source.role.trim() : "";
    if (role === "scene") {
      clips += 1;
      continue;
    }
    if (!stackRoles.includes(role as RenderSourceRole)) {
      fail(
        "INVALID_ROLE",
        "Source roles here are scene, brand, voiceover or music.",
      );
    }
    const used = (stacked.get(role) ?? 0) + 1;
    if (used > 1) {
      fail(
        "INVALID_ROLE",
        "A render carries one brand layer and one track per role.",
      );
    }
    stacked.set(role, used);
  }
  if (clips === 2) return;
  fail(
    "MISSING_LAYER",
    "Video Hook & Demo needs one approved hook clip and one demo clip.",
  );
}

/** The cut lands on a whole frame and leaves a readable demo behind it. */
function assertCut(cut: HookDemoCut, durationMs: number): number {
  const hookMs = cut?.hookDurationMs;
  if (!Number.isSafeInteger(hookMs)) {
    fail("INVALID_TIMING", "The hook cut is whole milliseconds.");
  }
  if (hookMs < hookDemoLimits.minCutMs || hookMs > hookDemoLimits.maxClipMs) {
    fail(
      "INVALID_TIMING",
      "The hook ends one second to thirty seconds after the output starts.",
    );
  }
  if ((hookMs * hookDemoFrameRate) % 1000 !== 0) {
    fail("INVALID_TIMING", "The hook cut lands on a whole 30 fps frame.");
  }
  const demoMs = durationMs - hookMs;
  if (demoMs < hookDemoLimits.minDemoMs || demoMs > hookDemoLimits.maxClipMs) {
    fail(
      "INVALID_TIMING",
      "The demo runs one second to thirty seconds after the cut.",
    );
  }
  return hookMs;
}

/** A cue belongs to the hook or to the demo, never to both at once. */
function assertCues(
  cues: readonly RenderTiming[],
  hookMs: number,
  durationMs: number,
): void {
  if (!Array.isArray(cues)) {
    fail("INVALID_CAPTION", "Render captions must be a list.");
  }
  for (const cue of cues) {
    const insideHook = cue.startMs >= 0 && cue.endMs <= hookMs;
    const insideDemo = cue.startMs >= hookMs && cue.endMs <= durationMs;
    if (insideHook || insideDemo) continue;
    fail(
      "INVALID_TIMING",
      "A caption cue stays inside the hook or the demo, never across the cut.",
    );
  }
}

/**
 * The pinned port, not this module, authorizes the composition. A port that
 * omits an approved effect can never have one applied for this format.
 */
function assertCapability(port: RenderPort): void {
  const capabilities = port.capabilities();
  const matches = capabilities.filter(
    (capability) => capability.formatKey === formatKeys[0],
  );
  if (matches.length === 0) {
    fail("UNSUPPORTED_FORMAT", "This render format is not available.");
  }
  if (matches.length > 1) {
    fail("INVALID_CAPABILITY", "One capability may serve a render format.");
  }
  const [capability] = matches;
  if (
    capability.mime !== hookDemoCapability.mime ||
    capability.compositionKey.trim() !== hookDemoCompositionKey
  ) {
    fail(
      "INVALID_CAPABILITY",
      "Video Hook & Demo needs the hook-then-demo composition as video/mp4.",
    );
  }
  for (const effectId of ownedEffects) {
    if ((capability.effectIds ?? []).includes(effectId)) continue;
    fail("MISSING_CAPABILITY", `This capability omits ${effectId}.`);
  }
}

/** A pinned version is usable only when its container can play its role. */
function containerFits(role: RenderSourceRole, mime: string): boolean {
  if (role === "scene") return mime === clipMime;
  if (role === "brand") return stillMimes.includes(mime);
  return audioMimes.includes(mime);
}

function verifyContainer(
  source: RenderSource,
  resolved: RenderResolvedSource,
): RenderResolvedSource {
  // A port that answers with nothing is unresolved, never a crash: the
  // contract reports that code, so this guard must not dereference first.
  if (!resolved || typeof resolved.mime !== "string") {
    fail("UNRESOLVED_SOURCE", "The port did not resolve a pinned source.");
  }
  if (!containerFits(source.role, resolved.mime)) {
    fail(
      "UNRESOLVED_SOURCE",
      "The pinned version cannot play its role in this composition.",
    );
  }
  return resolved;
}

function isSceneRole(layer: RenderLayer): layer is RenderScene {
  return layer.kind === "scene" && layer.source.role === "scene";
}

/**
 * The approved transition for this format: the two sequential clips are
 * retimed onto `[0, cut)` and `[cut, duration)`. Every other layer keeps the
 * timing the contract gave it, so overlays, brand, cues and audio are not
 * retimed by the join.
 */
function joinAtCut(timeline: RenderTimeline, hookMs: number): RenderTimeline {
  const clips = timeline.layers.filter(isSceneRole);
  if (clips.length !== 2) {
    fail("MISSING_LAYER", "The joined timeline needs both approved clips.");
  }
  const spans = new Map<RenderLayer, RenderTiming>();
  spans.set(clips[0], { startMs: 0, endMs: hookMs });
  spans.set(clips[1], { startMs: hookMs, endMs: timeline.durationMs });
  return {
    ...timeline,
    layers: timeline.layers.map((layer) => {
      const span = spans.get(layer);
      if (!span || layer.kind !== "scene") return layer;
      return { ...layer, timing: span };
    }),
  };
}

/**
 * The port's own approved adapter keeps its treatments; this format applies
 * its cut last so the selected boundary wins over generic scene timing.
 */
function cutEffects(port: RenderPort, hookMs: number): RenderEffectAdapter {
  const bound = port.effects;
  return {
    effectIds: [...new Set([...(bound?.effectIds ?? []), ...ownedEffects])],
    async apply({ effectId, timeline }) {
      const prepared = bound?.effectIds.includes(effectId)
        ? await bound.apply({ effectId, timeline })
        : timeline;
      if (effectId !== "scene-transition") return prepared;
      return joinAtCut(prepared, hookMs);
    },
  };
}

/** The timeline the port receives, before it decodes or encodes anything. */
function assertJoined(timeline: RenderTimeline, hookMs: number): void {
  const clips = timeline.layers.filter(isSceneRole);
  if (clips.length !== 2) {
    fail("MISSING_LAYER", "The joined timeline needs both approved clips.");
  }
  const [hook, demo] = clips;
  if (hook.timing.startMs !== 0 || hook.timing.endMs !== hookMs) {
    fail("INVALID_TIMING", "The hook plays once, up to the cut.");
  }
  if (
    demo.timing.startMs !== hookMs ||
    demo.timing.endMs !== timeline.durationMs
  ) {
    fail("INVALID_TIMING", "The demo plays from the cut to the output end.");
  }
  for (const track of timeline.audio) {
    const covers =
      track.timing.startMs === 0 && track.timing.endMs === timeline.durationMs;
    if (!covers) {
      fail("INVALID_TIMING", "The audio bed runs unbroken across the cut.");
    }
  }
  assertCues(
    timeline.layers.flatMap((layer) =>
      layer.kind === "caption" ? [layer.timing] : [],
    ),
    hookMs,
    timeline.durationMs,
  );
}

type ContainerTrack = Readonly<{ handler: string; durationMs: number }>;

type Mp4Box = Readonly<{ type: string; start: number; end: number }>;

function asciiAt(bytes: Uint8Array, offset: number) {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

/** Walks one container level. A broken or truncated box ends the scan. */
function boxesIn(
  bytes: Uint8Array,
  view: DataView,
  from: number,
  to: number,
): Mp4Box[] {
  const boxes: Mp4Box[] = [];
  let offset = from;
  while (offset + 8 <= to) {
    const size = view.getUint32(offset);
    const end = size === 0 ? to : offset + size;
    if (size !== 0 && (size < 8 || end > to)) break;
    boxes.push({ type: asciiAt(bytes, offset + 4), start: offset + 8, end });
    offset = end;
  }
  return boxes;
}

/**
 * Reads the delivered track clocks without shelling out: every `trak` carries
 * its handler and a media header clock we can compare to the picture.
 */
function readTracks(bytes: Uint8Array): ContainerTrack[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const top = boxesIn(bytes, view, 0, bytes.byteLength);
  const moov = top.find((box) => box.type === "moov");
  if (!moov) {
    fail("INVALID_OUTPUT", "The render is not one MP4 container.");
  }
  const tracks: ContainerTrack[] = [];
  for (const trak of boxesIn(bytes, view, moov.start, moov.end)) {
    if (trak.type !== "trak") continue;
    const inside = boxesIn(bytes, view, trak.start, trak.end);
    const mdia = inside.find((box) => box.type === "mdia");
    if (!mdia) continue;
    const children = boxesIn(bytes, view, mdia.start, mdia.end);
    const handler = children.find((box) => box.type === "hdlr");
    const header = children.find((box) => box.type === "mdhd");
    if (!handler || !header) continue;
    const version = bytes[header.start];
    const clock = header.start + (version === 1 ? 20 : 12);
    const size = version === 1 ? 12 : 8;
    if (clock + size > header.end) continue;
    const timescale = view.getUint32(clock);
    if (!timescale) continue;
    const duration =
      version === 1
        ? Number(view.getBigUint64(clock + 4))
        : view.getUint32(clock + 4);
    tracks.push({
      handler: asciiAt(bytes, handler.start + 8),
      durationMs: (duration * 1000) / timescale,
    });
  }
  return tracks;
}

/**
 * Continuity the port could still break while encoding: one joined video
 * track covering the requested output and, when the bed was mixed, one audio
 * track that is not shorter than the picture it sits under.
 */
function assertContainer(output: RenderOutput, timeline: RenderTimeline): void {
  const tracks = readTracks(output.bytes);
  const video = tracks.filter((track) => track.handler === "vide");
  if (video.length !== 1) {
    fail("INVALID_OUTPUT", "The composition delivers one joined video track.");
  }
  const pictureMs = video[0].durationMs;
  if (Math.abs(pictureMs - timeline.durationMs) > videoDriftMs) {
    fail("INVALID_OUTPUT", "The delivered picture misses the output duration.");
  }
  const audio = tracks.filter((track) => track.handler === "soun");
  const expected = timeline.audio.length > 0 ? 1 : 0;
  if (audio.length !== expected) {
    fail(
      "INVALID_OUTPUT",
      "The composition delivers one mixed audio track, or none.",
    );
  }
  if (audio.length === 0) return;
  const slack = audio[0].durationMs - pictureMs;
  if (slack < -audioFrameMs || slack > 4 * audioFrameMs) {
    fail("INVALID_OUTPUT", "The audio bed does not run across the cut.");
  }
}

/**
 * Renders the composition through the bounded contract. `render` validates
 * the request, resolves every pin through the pinned port and composes the
 * ordered timeline; this module supplies the approved cut and verifies both
 * the composed timeline and the delivered container before returning bytes.
 */
export async function renderFormat(
  input: RenderInput,
  port: RenderPort,
  cut: HookDemoCut,
): Promise<RenderOutput> {
  assertFormatKey(input);
  assertOutputDuration(input.durationMs);
  assertClips(input);
  const hookMs = assertCut(cut, input.durationMs);
  assertCues(input.captions, hookMs, input.durationMs);
  assertCapability(port);
  return render(input, {
    capabilities: () => port.capabilities(),
    resolve: async (source) => {
      const resolved = await port.resolve(source);
      return verifyContainer(source, resolved);
    },
    effects: cutEffects(port, hookMs),
    compose: async (timeline) => {
      assertJoined(timeline, hookMs);
      const output = await port.compose(timeline);
      assertContainer(output, timeline);
      return output;
    },
  });
}
