/**
 * Bounded Creative render contract (Creative-C02, Creative-F03..F07).
 *
 * The contract owns request validation, layer ordering and layer timing. A
 * `RenderPort` owns everything that leaves this module: it resolves the exact
 * pinned source versions it is handed and composes only the ordered timeline it
 * receives. Nothing here reads storage, opens a socket or calls a provider, and
 * the public request DTOs in `./contracts` are untouched.
 */

/** Output containers the contract can hand back to a caller. */
export type RenderMime = "video/mp4" | "image/png";

/** Source containers a resolved pinned input may carry. */
export type RenderSourceMime =
  | "image/png"
  | "image/jpeg"
  | "image/webp"
  | "video/mp4"
  | "audio/mpeg"
  | "audio/wav";

/** Visual roles stack in input order; audio roles mix in parallel. */
export type RenderVisualRole = "scene" | "overlay" | "brand";
export type RenderAudioRole = "voiceover" | "music";
export type RenderSourceRole = RenderVisualRole | RenderAudioRole;

export const renderSourceRoles = {
  scene: "visual",
  overlay: "visual",
  brand: "visual",
  voiceover: "audio",
  music: "audio",
} as const;

/** One brand layer and one track per audio role; scenes may repeat. */
export const renderSingleLayerRoles: readonly RenderSourceRole[] = [
  "brand",
  "voiceover",
  "music",
];

/** Music beds are mixed below narration rather than at full level. */
export const renderAudioGainDb: Record<RenderAudioRole, number> = {
  voiceover: 0,
  music: -12,
};

/** The only effects a port may apply. Everything else is unapproved. */
export const approvedRenderEffects = [
  "caption-overlay",
  "scene-transition",
] as const;

export type RenderEffectId = (typeof approvedRenderEffects)[number];

export const renderLimits = {
  maxPromptChars: 10_000,
  maxVisualSources: 10,
  minVideoDurationMs: 1_000,
  maxVideoDurationMs: 60_000,
  stillDurationMs: 0,
  maxCaptions: 100,
  maxCaptionChars: 500,
} as const;

/** Untrusted request shape. Roles stay `string` until they are validated. */
export type RenderSourceInput = Readonly<{
  assetId: string;
  version: number;
  role: string;
}>;

export type RenderCaptionInput = Readonly<{
  startMs: number;
  endMs: number;
  text: string;
}>;

export type RenderInput = Readonly<{
  formatKey: string;
  prompt: string;
  durationMs: number;
  sources: readonly RenderSourceInput[];
  captions: readonly RenderCaptionInput[];
}>;

export type RenderOutput = Readonly<{
  bytes: Uint8Array;
  mime: RenderMime;
}>;

/** Half-open output-time span in milliseconds. */
export type RenderTiming = Readonly<{ startMs: number; endMs: number }>;

/** Canonical pinned reference, after role validation. */
export type RenderSource = Readonly<{
  assetId: string;
  version: number;
  role: RenderSourceRole;
}>;

/** What a port returns for one pin: identity, container and measured size. */
export type RenderResolvedSource = Readonly<{
  assetId: string;
  version: number;
  role: RenderSourceRole;
  mime: RenderSourceMime;
  byteLength: number;
}>;

export type RenderScene = Readonly<{
  kind: "scene";
  /** Composition order, bottom layer first. */
  layer: number;
  timing: RenderTiming;
  source: RenderResolvedSource;
}>;

export type RenderAudioTrack = Readonly<{
  kind: "audio";
  track: number;
  timing: RenderTiming;
  gainDb: number;
  source: RenderResolvedSource;
}>;

export type RenderCaption = Readonly<{
  kind: "caption";
  /** Composed above every visual layer. */
  layer: number;
  timing: RenderTiming;
  text: string;
}>;

export type RenderLayer = RenderScene | RenderCaption;

export type RenderTimeline = Readonly<{
  formatKey: string;
  /** Port-declared composition this timeline is pinned to. */
  compositionKey: string;
  mime: RenderMime;
  prompt: string;
  durationMs: number;
  /** Bottom to top: scenes, overlays, brand, then captions. */
  layers: readonly RenderLayer[];
  audio: readonly RenderAudioTrack[];
}>;

/** What one port is approved to render. No capability means no work. */
export type RenderCapability = Readonly<{
  formatKey: string;
  compositionKey: string;
  mime: RenderMime;
  /** Approved effects this capability may apply; omit when none is approved. */
  effectIds?: readonly RenderEffectId[];
}>;

/**
 * Only approved effects may reach a timeline. An adapter lists the effects it
 * implements, so its presence is never taken as blanket approval.
 */
export interface RenderEffectAdapter {
  readonly effectIds: readonly RenderEffectId[];
  apply(input: {
    effectId: RenderEffectId;
    timeline: RenderTimeline;
  }): Promise<RenderTimeline>;
}

/**
 * Everything this contract needs from outside itself. `resolve` must return the
 * exact pinned version it is given. `compose` owns storage and provider access
 * and receives only a validated, already ordered timeline.
 */
export interface RenderPort {
  capabilities(): readonly RenderCapability[];
  resolve(source: RenderSource): Promise<RenderResolvedSource>;
  compose(timeline: RenderTimeline): Promise<RenderOutput>;
  effects?: RenderEffectAdapter;
}

export type RenderContractErrorCode =
  | "UNSUPPORTED_FORMAT"
  | "INVALID_CAPABILITY"
  | "MISSING_CAPABILITY"
  | "INVALID_PROMPT"
  | "INVALID_DURATION"
  | "INVALID_SOURCE"
  | "INVALID_VERSION"
  | "INVALID_ROLE"
  | "DUPLICATE_SOURCE"
  | "MISSING_LAYER"
  | "INVALID_TIMING"
  | "INVALID_CAPTION"
  | "UNRESOLVED_SOURCE"
  | "INVALID_OUTPUT";

export class RenderContractError extends Error {
  constructor(
    readonly code: RenderContractErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RenderContractError";
  }
}

function fail(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

const visualMimes: readonly RenderSourceMime[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "video/mp4",
];
const audioMimes: readonly RenderSourceMime[] = ["audio/mpeg", "audio/wav"];

const assetIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function renderRoleOf(role: string): RenderSourceRole | undefined {
  if (!Object.hasOwn(renderSourceRoles, role)) return undefined;
  return role as RenderSourceRole;
}

function sourceMimeFits(role: RenderSourceRole, mime: RenderSourceMime) {
  const kind = renderSourceRoles[role];
  if (kind === "audio") return audioMimes.includes(mime);
  return visualMimes.includes(mime);
}

function assertRenderDuration(durationMs: number, mime: RenderMime): void {
  if (!Number.isSafeInteger(durationMs) || durationMs < 0) {
    fail("INVALID_DURATION", "Render duration must be whole milliseconds.");
  }
  if (mime === "image/png") {
    if (durationMs !== renderLimits.stillDurationMs) {
      fail("INVALID_DURATION", "A still render carries no output duration.");
    }
    return;
  }
  if (
    durationMs < renderLimits.minVideoDurationMs ||
    durationMs > renderLimits.maxVideoDurationMs
  ) {
    fail(
      "INVALID_DURATION",
      "Video renders last between 1,000 and 60,000 milliseconds.",
    );
  }
}

function canonicalSources(
  sources: readonly RenderSourceInput[],
  mime: RenderMime,
): RenderSource[] {
  const pins: RenderSource[] = [];
  if (!Array.isArray(sources)) {
    fail("INVALID_SOURCE", "Render sources must be a list.");
  }
  const assetIds = new Set<string>();
  const singleRoles = new Set<RenderSourceRole>();
  let visualCount = 0;
  for (const source of sources) {
    if (!source || typeof source.assetId !== "string") {
      fail("INVALID_SOURCE", "Every render source requires an asset ID.");
    }
    if (!assetIdPattern.test(source.assetId)) {
      fail("INVALID_SOURCE", "Every render source requires an asset ID.");
    }
    if (!Number.isSafeInteger(source.version) || source.version < 1) {
      fail(
        "INVALID_VERSION",
        "Every render source requires a pinned positive version.",
      );
    }
    const role = renderRoleOf(source.role);
    if (!role) {
      fail(
        "INVALID_ROLE",
        "Source roles are scene, overlay, brand, voiceover or music.",
      );
    }
    if (renderSourceRoles[role] === "audio" && mime === "image/png") {
      fail("INVALID_ROLE", "A still render carries no audio track.");
    }
    if (renderSingleLayerRoles.includes(role)) {
      if (singleRoles.has(role)) {
        fail(
          "INVALID_ROLE",
          "A render carries one brand layer and one track per role.",
        );
      }
      singleRoles.add(role);
    }
    const assetId = source.assetId.toLowerCase();
    if (assetIds.has(assetId)) {
      fail("DUPLICATE_SOURCE", "Duplicate render sources are not allowed.");
    }
    assetIds.add(assetId);
    pins.push({ assetId, version: source.version, role });
    if (renderSourceRoles[role] === "visual") visualCount += 1;
  }
  if (visualCount === 0) {
    fail("MISSING_LAYER", "At least one visual source is required.");
  }
  if (visualCount > renderLimits.maxVisualSources) {
    fail(
      "INVALID_SOURCE",
      `At most ${renderLimits.maxVisualSources} visual sources are allowed.`,
    );
  }
  return pins;
}

function assertRenderCaptions(
  captions: readonly RenderCaptionInput[],
  mime: RenderMime,
  durationMs: number,
): void {
  if (!Array.isArray(captions)) {
    fail("INVALID_CAPTION", "Render captions must be a list.");
  }
  if (captions.length === 0) return;
  if (mime === "image/png") {
    fail("INVALID_TIMING", "A still render carries no caption timing.");
  }
  if (captions.length > renderLimits.maxCaptions) {
    fail(
      "INVALID_CAPTION",
      `At most ${renderLimits.maxCaptions} caption cues are allowed.`,
    );
  }
  let previousEndMs = 0;
  for (const caption of captions) {
    const insideDuration =
      Number.isSafeInteger(caption.startMs) &&
      Number.isSafeInteger(caption.endMs) &&
      caption.startMs >= 0 &&
      caption.endMs > caption.startMs &&
      caption.endMs <= durationMs;
    if (!insideDuration) {
      fail(
        "INVALID_TIMING",
        "Every caption cue must start and end inside the duration.",
      );
    }
    if (caption.startMs < previousEndMs) {
      fail("INVALID_TIMING", "Caption cues must be ordered without overlap.");
    }
    previousEndMs = caption.endMs;
    const text = typeof caption.text === "string" ? caption.text.trim() : "";
    if (text.length < 1 || text.length > renderLimits.maxCaptionChars) {
      fail(
        "INVALID_CAPTION",
        `Caption text must contain 1 to ${renderLimits.maxCaptionChars}.`,
      );
    }
  }
}

function assertRenderInput(input: RenderInput, capability: RenderCapability) {
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (prompt.length < 1 || prompt.length > renderLimits.maxPromptChars) {
    fail(
      "INVALID_PROMPT",
      `A render prompt must contain 1 to ${renderLimits.maxPromptChars}.`,
    );
  }
  assertRenderDuration(input.durationMs, capability.mime);
  const pins = canonicalSources(input.sources, capability.mime);
  assertRenderCaptions(input.captions, capability.mime, input.durationMs);
  return pins;
}

/** Effects the request needs before any pin is resolved or byte composed. */
function requiredRenderEffects(input: RenderInput): readonly RenderEffectId[] {
  const scenes = input.sources.filter(
    (source) => renderRoleOf(source.role) === "scene",
  );
  const effects: RenderEffectId[] = [];
  if (input.captions.length > 0) effects.push("caption-overlay");
  if (scenes.length > 1) effects.push("scene-transition");
  return effects;
}

function resolveRenderCapability(
  port: RenderPort,
  formatKey: string,
): RenderCapability {
  const requested = typeof formatKey === "string" ? formatKey.trim() : "";
  const capabilities = port.capabilities();
  const matches = capabilities.filter(
    (capability) => capability.formatKey === requested,
  );
  if (matches.length === 0) {
    fail("UNSUPPORTED_FORMAT", "This render format is not available.");
  }
  if (matches.length > 1) {
    fail("INVALID_CAPABILITY", "One capability may serve a render format.");
  }
  const capability = matches[0];
  if (capability.mime !== "video/mp4" && capability.mime !== "image/png") {
    fail("INVALID_CAPABILITY", "A render capability needs a container.");
  }
  const compositionKey =
    typeof capability.compositionKey === "string"
      ? capability.compositionKey.trim()
      : "";
  if (compositionKey.length === 0) {
    fail("INVALID_CAPABILITY", "A render capability needs a composition.");
  }
  for (const effectId of capability.effectIds ?? []) {
    if (!approvedRenderEffects.includes(effectId)) {
      fail("INVALID_CAPABILITY", "Only approved effects may be declared.");
    }
  }
  return { ...capability, formatKey: requested, compositionKey };
}

function assertEffectCapability(
  capability: RenderCapability,
  effects: readonly RenderEffectId[],
  adapter: RenderEffectAdapter | undefined,
): void {
  if (effects.length === 0) return;
  const declared = capability.effectIds ?? [];
  const adapted = adapter?.effectIds ?? [];
  for (const effectId of effects) {
    if (!declared.includes(effectId)) {
      fail("MISSING_CAPABILITY", `This capability omits ${effectId}.`);
    }
    if (!adapted.includes(effectId)) {
      fail("MISSING_CAPABILITY", `No approved ${effectId} adapter is bound.`);
    }
  }
}

function assertTimingInside(timing: RenderTiming, durationMs: number): void {
  const whole =
    Number.isSafeInteger(timing.startMs) && Number.isSafeInteger(timing.endMs);
  if (!whole) {
    fail("INVALID_TIMING", "Layer timing must be whole milliseconds.");
  }
  const bounded =
    timing.startMs >= 0 &&
    timing.endMs >= timing.startMs &&
    timing.endMs <= durationMs;
  if (!bounded) {
    fail("INVALID_TIMING", "Layer timing must stay inside the duration.");
  }
  if (durationMs > 0 && timing.endMs === timing.startMs) {
    fail("INVALID_TIMING", "Every layer needs a positive duration.");
  }
}

/**
 * Per-layer bounds and sequential coverage. Adapters return timelines too, so
 * this runs again after every approved effect.
 */
function assertRenderTimeline(timeline: RenderTimeline): void {
  const scenes: RenderScene[] = [];
  const order = { scene: 0, overlay: 1, brand: 2, caption: 3 };
  let previous = 0;
  for (const [index, layer] of timeline.layers.entries()) {
    const role = layer.kind === "caption" ? "caption" : layer.source.role;
    if (
      layer.layer !== index ||
      role === "music" ||
      role === "voiceover" ||
      order[role] < previous
    ) {
      fail(
        "INVALID_TIMING",
        "Layers must be indexed in bottom-to-top composition order.",
      );
    }
    previous = order[role];
    if (layer.kind === "scene") scenes.push(layer);
    assertTimingInside(layer.timing, timeline.durationMs);
  }
  for (const [index, track] of timeline.audio.entries()) {
    if (track.track !== index) {
      fail("INVALID_TIMING", "Audio tracks must be indexed in order.");
    }
    assertTimingInside(track.timing, timeline.durationMs);
  }
  const sequential = scenes.filter((scene) => scene.source.role === "scene");
  if (sequential.length === 0) {
    if (scenes.length === 0) {
      fail("INVALID_TIMING", "A render needs at least one visual layer.");
    }
    // Overlays may overlap or start out of stacking order. Only sort the
    // visual subset so the compositor still receives bottom-to-top layers.
    let coveredUntil = 0;
    for (const { timing } of scenes.sort(
      (a, b) => a.timing.startMs - b.timing.startMs,
    )) {
      if (timing.startMs > coveredUntil) {
        fail(
          "INVALID_TIMING",
          "Visual layers must cover the duration without gaps.",
        );
      }
      coveredUntil = Math.max(coveredUntil, timing.endMs);
    }
    if (coveredUntil !== timeline.durationMs) {
      fail("INVALID_TIMING", "Visual layers must cover the duration.");
    }
    return;
  }
  if (sequential[0].timing.startMs !== 0) {
    fail("INVALID_TIMING", "Sequential scenes start at zero.");
  }
  for (let index = 1; index < sequential.length; index += 1) {
    const previous = sequential[index - 1];
    if (sequential[index].timing.startMs !== previous.timing.endMs) {
      fail("INVALID_TIMING", "Sequential scenes must tile without a gap.");
    }
  }
  const last = sequential[sequential.length - 1];
  if (last.timing.endMs !== timeline.durationMs) {
    fail("INVALID_TIMING", "Sequential scenes must cover the duration.");
  }
}

function timelineSources(timeline: RenderTimeline) {
  return [
    ...timeline.layers.flatMap((layer) =>
      layer.kind === "scene" ? [layer.source] : [],
    ),
    ...timeline.audio.map((track) => track.source),
  ];
}

async function applyApprovedEffects(
  timeline: RenderTimeline,
  capability: RenderCapability,
  effects: readonly RenderEffectId[],
  adapter: RenderEffectAdapter | undefined,
): Promise<RenderTimeline> {
  assertEffectCapability(capability, effects, adapter);
  if (effects.length === 0) return timeline;
  if (!adapter) {
    fail("MISSING_CAPABILITY", "No approved effect adapter is bound.");
  }
  let applied = timeline;
  for (const effectId of effects) {
    applied = await adapter.apply({
      effectId,
      timeline: structuredClone(applied),
    });
    if (applied.durationMs !== timeline.durationMs) {
      fail("INVALID_TIMING", "An effect cannot change the output duration.");
    }
    if (
      applied.formatKey !== timeline.formatKey ||
      applied.mime !== timeline.mime ||
      applied.compositionKey !== timeline.compositionKey
    ) {
      fail("INVALID_CAPABILITY", "An effect cannot switch compositions.");
    }
    const before = timelineSources(timeline);
    const after = timelineSources(applied);
    if (
      before.length !== after.length ||
      before.some(
        (source, index) =>
          source.assetId !== after[index].assetId ||
          source.version !== after[index].version ||
          source.role !== after[index].role ||
          source.mime !== after[index].mime ||
          source.byteLength !== after[index].byteLength,
      )
    ) {
      fail("UNRESOLVED_SOURCE", "An effect cannot substitute pinned sources.");
    }
    assertRenderTimeline(applied);
  }
  return applied;
}

function verifyResolution(
  source: RenderSource,
  resolved: RenderResolvedSource,
): RenderResolvedSource {
  if (!resolved || typeof resolved.assetId !== "string") {
    fail("UNRESOLVED_SOURCE", "The port did not resolve a pinned source.");
  }
  if (resolved.assetId !== source.assetId) {
    fail("UNRESOLVED_SOURCE", "The port resolved a different asset.");
  }
  if (resolved.version !== source.version) {
    fail("INVALID_VERSION", "The port resolved a different version.");
  }
  if (resolved.role !== source.role) {
    fail("INVALID_ROLE", "The port resolved a different role.");
  }
  if (!sourceMimeFits(source.role, resolved.mime)) {
    fail("UNRESOLVED_SOURCE", "The port resolved an incompatible container.");
  }
  if (!Number.isSafeInteger(resolved.byteLength) || resolved.byteLength < 1) {
    fail("UNRESOLVED_SOURCE", "The port resolved a source without bytes.");
  }
  return resolved;
}

function sliceTiming(index: number, count: number, durationMs: number) {
  const startMs = Math.floor((index * durationMs) / count);
  const endMs = Math.floor(((index + 1) * durationMs) / count);
  return { startMs, endMs };
}

function buildRenderTimeline(
  source: RenderInput,
  capability: RenderCapability,
  resolved: readonly RenderResolvedSource[],
): RenderTimeline {
  const layers: RenderLayer[] = [];
  const scenes = resolved.filter((entry) => entry.role === "scene");
  for (const [index, entry] of scenes.entries()) {
    const timing = sliceTiming(index, scenes.length, source.durationMs);
    const layer = layers.length;
    layers.push({ kind: "scene", layer, timing, source: entry });
  }
  const stackedRoles: readonly RenderVisualRole[] = ["overlay", "brand"];
  for (const role of stackedRoles) {
    for (const entry of resolved) {
      if (entry.role !== role) continue;
      const timing = { startMs: 0, endMs: source.durationMs };
      const layer = layers.length;
      layers.push({ kind: "scene", layer, timing, source: entry });
    }
  }
  for (const caption of source.captions) {
    layers.push({
      kind: "caption",
      layer: layers.length,
      timing: { startMs: caption.startMs, endMs: caption.endMs },
      text: caption.text.trim(),
    });
  }
  const tracks = resolved.filter(
    (entry) => renderSourceRoles[entry.role] === "audio",
  );
  const audio: RenderAudioTrack[] = [];
  for (const entry of tracks) {
    audio.push({
      kind: "audio",
      track: audio.length,
      timing: { startMs: 0, endMs: source.durationMs },
      gainDb: renderAudioGainDb[entry.role as RenderAudioRole],
      source: entry,
    });
  }
  const timeline: RenderTimeline = {
    formatKey: capability.formatKey,
    compositionKey: capability.compositionKey,
    mime: capability.mime,
    prompt: source.prompt.trim(),
    durationMs: source.durationMs,
    layers,
    audio,
  };
  assertRenderTimeline(timeline);
  return timeline;
}

function assertRenderOutput(
  output: RenderOutput,
  capability: RenderCapability,
): RenderOutput {
  if (!output || !(output.bytes instanceof Uint8Array)) {
    fail("INVALID_OUTPUT", "The render port returned no bytes.");
  }
  if (output.bytes.byteLength === 0) {
    fail("INVALID_OUTPUT", "The render port returned no bytes.");
  }
  if (output.mime !== capability.mime) {
    fail("INVALID_OUTPUT", "The port returned an unexpected container.");
  }
  return output;
}

/**
 * Validates the request against the port's declared capability, resolves every
 * pinned source, composes the ordered timeline and returns the composed bytes.
 * Request rejections happen before the port resolves or composes; resolution
 * drift, adapter output and composed bytes are checked on real returned state.
 */
export async function render(
  input: RenderInput,
  port: RenderPort,
): Promise<RenderOutput> {
  const capability = resolveRenderCapability(port, input.formatKey);
  const pins = assertRenderInput(input, capability);
  const effects = requiredRenderEffects(input);
  assertEffectCapability(capability, effects, port.effects);
  const resolved: RenderResolvedSource[] = [];
  for (const source of pins) {
    const pinned = await port.resolve(source);
    resolved.push(verifyResolution(source, pinned));
  }
  const built = buildRenderTimeline(input, capability, resolved);
  const timeline = await applyApprovedEffects(
    built,
    capability,
    effects,
    port.effects,
  );
  const output = await port.compose(timeline);
  return assertRenderOutput(output, capability);
}
