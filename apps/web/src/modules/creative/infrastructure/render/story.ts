import "server-only";
import {
  type RenderCapability,
  type RenderCaption,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderLayer,
  type RenderOutput,
  type RenderPort,
  type RenderScene,
  type RenderTimeline,
  type RenderTiming,
  render,
} from "../../domain/render-contract";

/**
 * Specialized story compositions (Creative-F06).
 *
 * `comic`, `paper-cutout`, `studio-ghibli` and `zack-d` are the only formats
 * this module serves. Each slug owns one pinned composition in
 * `formatCapabilities`, one cut pacing and one cue treatment, so the authorized
 * narration lands on the cuts the port resolved.
 *
 * `renderFormat` validates the format's own requirements, requires the port to
 * declare the approved effects it needs, and hands the pinned request to the
 * domain contract. The only extra work is local: the approved effects retime
 * cuts, overlay/brand layers and narration cues on the timeline the contract
 * already resolved. Nothing here reads storage, opens a socket or calls a
 * provider.
 */

export const formatKeys = [
  "comic",
  "paper-cutout",
  "studio-ghibli",
  "zack-d",
] as const;

export type StoryFormatKey = (typeof formatKeys)[number];

/** Every story format cuts between shots and carries narration cues. */
const requiredEffects: readonly RenderEffectId[] = [
  "caption-overlay",
  "scene-transition",
];

export type StoryFormatMetadata = Readonly<{
  formatKey: StoryFormatKey;
  /** Pinned composition the port must advertise for this slug. */
  compositionKey: string;
  mime: "video/mp4";
  /** Scene sources this pacing needs before it can cut. */
  minScenes: number;
  /** Shortest cut the pacing can express, in milliseconds. */
  minCutMs: number;
  /** Authorized narration cues required to match words to cuts. */
  minCues: number;
  /** Narration is a spoken track, never a music bed. */
  narrationRole: "voiceover";
  effectIds: readonly RenderEffectId[];
}>;

export const formatMetadata: Readonly<
  Record<StoryFormatKey, StoryFormatMetadata>
> = {
  comic: {
    formatKey: "comic",
    compositionKey: "comic:panel-grid+cue-locked-captions",
    mime: "video/mp4",
    minScenes: 2,
    minCutMs: 240,
    minCues: 1,
    narrationRole: "voiceover",
    effectIds: requiredEffects,
  },
  "paper-cutout": {
    formatKey: "paper-cutout",
    compositionKey: "paper-cutout:stepped-layers+quantized-captions",
    mime: "video/mp4",
    minScenes: 2,
    minCutMs: 250,
    minCues: 1,
    narrationRole: "voiceover",
    effectIds: requiredEffects,
  },
  "studio-ghibli": {
    formatKey: "studio-ghibli",
    compositionKey: "studio-ghibli:long-holds+shot-captions",
    mime: "video/mp4",
    minScenes: 2,
    minCutMs: 320,
    minCues: 1,
    narrationRole: "voiceover",
    effectIds: requiredEffects,
  },
  "zack-d": {
    formatKey: "zack-d",
    compositionKey: "zack-d:multi-cut+payoff-hold",
    mime: "video/mp4",
    minScenes: 3,
    minCutMs: 120,
    minCues: 1,
    narrationRole: "voiceover",
    effectIds: requiredEffects,
  },
};

/** The compositions a caller binds into its port for these four slugs. */
export const formatCapabilities: readonly RenderCapability[] = formatKeys.map(
  (formatKey) => {
    const { compositionKey, mime, effectIds } = formatMetadata[formatKey];
    return { formatKey, compositionKey, mime, effectIds };
  },
);

type Cut = RenderTiming;

function reject(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

function metadataFor(formatKey: string): StoryFormatMetadata {
  const key = typeof formatKey === "string" ? formatKey.trim() : "";
  const metadata = formatKeys.find((entry) => entry === key);
  if (!metadata) {
    reject("UNSUPPORTED_FORMAT", "This story format is not available.");
  }
  return formatMetadata[metadata];
}

function countRole(
  sources: readonly { role?: string }[],
  role: string,
): number {
  return sources.filter((source) => source?.role === role).length;
}

/** The port's own capability is the only approval surface this module reads. */
function assertCapability(port: RenderPort, metadata: StoryFormatMetadata) {
  const declared = port
    .capabilities()
    .filter((entry) => entry.formatKey === metadata.formatKey);
  if (declared.length === 0) {
    reject(
      "UNSUPPORTED_FORMAT",
      `This render port does not serve ${metadata.formatKey}.`,
    );
  }
  if (declared.length > 1) {
    reject("INVALID_CAPABILITY", "One capability may serve a story format.");
  }
  const capability = declared[0];
  if (capability.mime !== metadata.mime) {
    reject(
      "INVALID_CAPABILITY",
      `${metadata.formatKey} renders ${metadata.mime} only.`,
    );
  }
  // A capability can arrive from configuration, so it is checked, not trusted.
  const compositionKey =
    typeof capability.compositionKey === "string"
      ? capability.compositionKey.trim()
      : "";
  if (compositionKey !== metadata.compositionKey) {
    reject(
      "INVALID_CAPABILITY",
      `This port is pinned to another ${metadata.formatKey} composition.`,
    );
  }
  const approved = capability.effectIds ?? [];
  const bound = port.effects?.effectIds ?? [];
  for (const effectId of metadata.effectIds) {
    if (!approved.includes(effectId)) {
      reject(
        "MISSING_CAPABILITY",
        `${metadata.formatKey} requires the approved ${effectId} effect.`,
      );
    }
    if (port.effects && !bound.includes(effectId)) {
      reject(
        "MISSING_CAPABILITY",
        `The bound effect adapter omits ${effectId}.`,
      );
    }
  }
}

/** Roles, cues and the cut budget the format needs before any work starts. */
function assertRequest(input: RenderInput, metadata: StoryFormatMetadata) {
  const { formatKey, minScenes, minCutMs, minCues, narrationRole } = metadata;
  if (!Array.isArray(input.sources)) {
    reject("INVALID_SOURCE", "Render sources must be a list.");
  }
  const scenes = countRole(input.sources, "scene");
  if (scenes < minScenes) {
    reject(
      "MISSING_LAYER",
      `${formatKey} cuts between at least ${minScenes} scenes.`,
    );
  }
  const narration = countRole(input.sources, narrationRole);
  if (narration === 0) {
    reject("MISSING_LAYER", `${formatKey} needs one authorized narration.`);
  }
  if (narration > 1) {
    reject("INVALID_ROLE", "A story render carries one narration track.");
  }
  if (!Array.isArray(input.captions) || input.captions.length < minCues) {
    reject(
      "MISSING_LAYER",
      `${formatKey} needs at least ${minCues} narration cue.`,
    );
  }
  const budget = scenes * minCutMs;
  if (!Number.isSafeInteger(input.durationMs) || input.durationMs < budget) {
    reject(
      "INVALID_DURATION",
      `${formatKey} needs ${budget} ms for ${scenes} cuts.`,
    );
  }
}

function partition(timeline: RenderTimeline) {
  const scenes: RenderScene[] = [];
  const overlays: RenderScene[] = [];
  const brands: RenderScene[] = [];
  const captions: RenderCaption[] = [];
  for (const layer of timeline.layers) {
    if (layer.kind === "caption") captions.push(layer);
    else if (layer.source.role === "scene") scenes.push(layer);
    else if (layer.source.role === "overlay") overlays.push(layer);
    else if (layer.source.role === "brand") brands.push(layer);
    else {
      reject("INVALID_ROLE", "Visual layers are scene, overlay or brand.");
    }
  }
  return { scenes, overlays, brands, captions };
}

function restack(
  timeline: RenderTimeline,
  scenes: readonly RenderScene[],
  overlays: readonly RenderScene[],
  brands: readonly RenderScene[],
  captions: readonly RenderCaption[],
): RenderTimeline {
  const visuals = [...scenes, ...overlays, ...brands];
  const layers: RenderLayer[] = [
    ...visuals.map((visual, index) => ({ ...visual, layer: index })),
    ...captions.map((caption, index) => ({
      ...caption,
      layer: visuals.length + index,
    })),
  ];
  return { ...timeline, layers };
}

/** Cut weights: long painted holds, rapid escalation, panels or equal steps. */
function weightsFor(
  formatKey: StoryFormatKey,
  count: number,
): readonly number[] {
  const even = Array.from({ length: count }, () => 1);
  switch (formatKey) {
    case "studio-ghibli":
      return [3, ...even.slice(1)];
    case "zack-d":
      return [...even.slice(1), 3];
    case "comic":
      return Array.from({ length: count }, (_, index) =>
        index % 2 === 0 ? 2 : 1,
      );
    case "paper-cutout":
      return even;
  }
}

function weightedCuts(
  weights: readonly number[],
  durationMs: number,
  minCutMs: number,
): Cut[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let cumulative = 0;
  let endMs = 0;
  return weights.map((weight, index) => {
    const startMs = endMs;
    cumulative += weight;
    // Preserve the weighted boundary whenever it leaves room for each cut.
    const preferred = Math.floor((cumulative * durationMs) / total);
    const latest = durationMs - (weights.length - index - 1) * minCutMs;
    endMs = Math.min(latest, Math.max(startMs + minCutMs, preferred));
    return { startMs, endMs };
  });
}

/** Stop-motion steps: every cut lands on a whole step of the output clock. */
function steppedCuts(durationMs: number, count: number, stepMs: number): Cut[] {
  const bounds = [0];
  for (let index = 1; index < count; index += 1) {
    const steps = Math.floor((durationMs * index) / (count * stepMs));
    bounds.push(steps * stepMs);
  }
  bounds.push(durationMs);
  return bounds.slice(1).map((endMs, index) => ({
    startMs: bounds[index],
    endMs,
  }));
}

function cutsFor(
  metadata: StoryFormatMetadata,
  durationMs: number,
  count: number,
): Cut[] {
  if (count < 1) {
    reject("MISSING_LAYER", "A story composition needs one scene cut.");
  }
  if (metadata.formatKey === "paper-cutout") {
    return steppedCuts(durationMs, count, metadata.minCutMs);
  }
  return weightedCuts(
    weightsFor(metadata.formatKey, count),
    durationMs,
    metadata.minCutMs,
  );
}

function cutAt(cuts: readonly Cut[], ms: number): Cut {
  return (
    cuts.find((cut) => ms >= cut.startMs && ms < cut.endMs) ??
    cuts[cuts.length - 1]
  );
}

/** Overlay movement: painted matte, punch-in panel, payoff reveal or inset. */
function overlaySpan(
  metadata: StoryFormatMetadata,
  cuts: readonly Cut[],
  index: number,
): Cut {
  const cut = cuts[index % cuts.length];
  const halfway = cut.startMs + Math.floor((cut.endMs - cut.startMs) / 2);
  switch (metadata.formatKey) {
    case "comic":
      return { startMs: cut.startMs, endMs: halfway };
    case "paper-cutout": {
      const startMs = cut.startMs + metadata.minCutMs;
      const endMs = cut.endMs - metadata.minCutMs;
      return endMs > startMs ? { startMs, endMs } : cut;
    }
    case "studio-ghibli":
      return cut;
    case "zack-d":
      return { startMs: halfway, endMs: cut.endMs };
  }
}

/** Brand movement: a tail card sized by each pacing. */
function brandSpan(
  metadata: StoryFormatMetadata,
  cuts: readonly Cut[],
  durationMs: number,
): Cut {
  const last = cuts[cuts.length - 1];
  switch (metadata.formatKey) {
    case "studio-ghibli":
      return { startMs: Math.floor(durationMs * 0.8), endMs: durationMs };
    case "zack-d":
      return {
        startMs: last.startMs + Math.floor((last.endMs - last.startMs) / 2),
        endMs: durationMs,
      };
    case "comic":
      return { startMs: Math.floor(durationMs * 0.9), endMs: durationMs };
    case "paper-cutout":
      return { startMs: last.endMs - metadata.minCutMs, endMs: durationMs };
  }
}

/** Cue bases: words open a hold, close before a cut, fill a panel or step. */
function cueBase(metadata: StoryFormatMetadata, timing: Cut, cut: Cut): Cut {
  switch (metadata.formatKey) {
    case "studio-ghibli":
      return {
        startMs: cut.startMs,
        endMs: Math.min(timing.endMs, cut.endMs),
      };
    case "zack-d":
      return {
        startMs: timing.startMs,
        endMs: Math.min(timing.endMs, cut.endMs),
      };
    case "comic":
      return { startMs: cut.startMs, endMs: cut.endMs };
    case "paper-cutout": {
      const stepMs = metadata.minCutMs;
      return {
        startMs: Math.floor(timing.startMs / stepMs) * stepMs,
        endMs: Math.ceil(timing.endMs / stepMs) * stepMs,
      };
    }
  }
}

/**
 * Keeps a cue inside the duration, after the previous cue and before the next
 * cue's own words. A cue that would collapse keeps its authored timing.
 */
function stageCue(
  base: Cut,
  previousEndMs: number,
  nextStartMs: number,
  durationMs: number,
): Cut | undefined {
  const startMs = Math.max(base.startMs, previousEndMs);
  const endMs = Math.min(base.endMs, nextStartMs, durationMs);
  return endMs > startMs ? { startMs, endMs } : undefined;
}

/** Approved `caption-overlay` work: narration cues settle onto the cuts. */
function matchCues(
  metadata: StoryFormatMetadata,
  timeline: RenderTimeline,
): RenderTimeline {
  const { scenes, overlays, brands, captions } = partition(timeline);
  const cuts = cutsFor(metadata, timeline.durationMs, scenes.length);
  const matched: Cut[] = [];
  let previousEndMs = 0;
  for (const [index, caption] of captions.entries()) {
    const nextStartMs =
      index + 1 < captions.length
        ? captions[index + 1].timing.startMs
        : timeline.durationMs;
    const base = cueBase(
      metadata,
      caption.timing,
      cutAt(cuts, caption.timing.startMs),
    );
    const timing =
      stageCue(base, previousEndMs, nextStartMs, timeline.durationMs) ??
      caption.timing;
    previousEndMs = timing.endMs;
    matched.push(timing);
  }
  return restack(
    timeline,
    scenes,
    overlays,
    brands,
    captions.map((cue, index) => ({ ...cue, timing: matched[index] })),
  );
}

/** Approved `scene-transition` work: cuts, overlay movement and brand card. */
function craftCuts(
  metadata: StoryFormatMetadata,
  timeline: RenderTimeline,
): RenderTimeline {
  const { scenes, overlays, brands, captions } = partition(timeline);
  const cuts = cutsFor(metadata, timeline.durationMs, scenes.length);
  const brand = brandSpan(metadata, cuts, timeline.durationMs);
  return restack(
    timeline,
    scenes.map((scene, index) => ({ ...scene, timing: cuts[index] })),
    overlays.map((overlay, index) => ({
      ...overlay,
      timing: overlaySpan(metadata, cuts, index),
    })),
    brands.map((layer) => ({ ...layer, timing: brand })),
    captions,
  );
}

function treat(
  metadata: StoryFormatMetadata,
  effectId: RenderEffectId,
  timeline: RenderTimeline,
): RenderTimeline {
  return effectId === "caption-overlay"
    ? matchCues(metadata, timeline)
    : craftCuts(metadata, timeline);
}

/**
 * Renders one of `formatKeys` through the bounded Creative render contract.
 *
 * Every rejection happens before the port resolves a pin: an unknown slug, a
 * port that advertises another composition, a capability or bound adapter that
 * omits an approved effect, missing scenes, narration or cues, and a cut budget
 * the duration cannot hold. Pinned-version drift and composed bytes are checked
 * by the contract on what the port actually returns.
 */
export async function renderFormat(
  input: RenderInput,
  port: RenderPort,
): Promise<RenderOutput> {
  const metadata = metadataFor(input.formatKey);
  assertCapability(port, metadata);
  assertRequest(input, metadata);
  const approved = port.effects;
  const effects: RenderEffectAdapter = {
    effectIds: metadata.effectIds,
    async apply({ effectId, timeline }) {
      const staged = approved
        ? await approved.apply({ effectId, timeline })
        : timeline;
      return treat(metadata, effectId, staged);
    },
  };
  return render(input, {
    capabilities: () => port.capabilities(),
    resolve: (source) => port.resolve(source),
    compose: (timeline) => port.compose(timeline),
    effects,
  });
}
