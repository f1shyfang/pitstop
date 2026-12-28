/**
 * Product-person compositions (Creative-F05).
 *
 * `talking-head-ugc`, `ugc-reaction`, `product-spokesperson` and `unboxing`
 * all put a person on camera, so they differ exactly where the catalog differs:
 * whether a claim is answered, whether a product close-up is stacked, when a
 * sealed package becomes a reveal, and that the presenter's voice always
 * arrives as its own resolved track. This module owns only that policy.
 * `render()` from the domain contract stays the only path that resolves pinned
 * versions, applies approved effects and composes bytes: nothing here reads
 * storage, opens a socket or calls a provider.
 */

import { formats } from "@/components/fastlane/data";
import {
  type RenderCaptionInput,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderOutput,
  type RenderPort,
  type RenderResolvedSource,
  type RenderSource,
  type RenderSourceInput,
  type RenderSourceMime,
  type RenderSourceRole,
  type RenderTimeline,
  type RenderTiming,
  render,
} from "../../domain/render-contract";

/** The four catalog slugs this checkout composes. */
export const formatKeys = [
  "talking-head-ugc",
  "ugc-reaction",
  "product-spokesperson",
  "unboxing",
] as const;

export type ProductFormatKey = (typeof formatKeys)[number];

/** One role the catalog implies, with the containers it may resolve as. */
type Slot = Readonly<{
  role: RenderSourceRole;
  label: string;
  mimes: readonly RenderSourceMime[];
}>;

/**
 * Typed composition metadata for one format. The takes are the footage the
 * catalog's description asks for and the product close-up is the media its
 * `needs` entry asks for; both are validated here, never in the prompt or in
 * an asset ID.
 */
export type ProductFormatPlan = Readonly<{
  formatKey: ProductFormatKey;
  label: string;
  /** Port-declared composition this format is pinned to. */
  compositionKey: string;
  mime: "video/mp4";
  minDurationMs: number;
  maxDurationMs: number;
  /** Sequential takes in catalog order: the first take leads. */
  takes: readonly Slot[];
  /** Relative take widths, so a claim or a sealed box yields to its answer. */
  takeWeights: readonly number[];
  /** The product close-up stacked above the takes, when the catalog asks. */
  product?: Slot;
  brand?: Slot;
  /** The presenter's voice, always resolved as its own audio track. */
  voiceover: Slot;
  music?: Slot;
  /** Approved effects the composition always needs before it can be cut. */
  effects: readonly RenderEffectId[];
}>;

const stills: readonly RenderSourceMime[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
];
const motion: readonly RenderSourceMime[] = ["video/mp4"];
const visuals: readonly RenderSourceMime[] = [...motion, ...stills];
const speech: readonly RenderSourceMime[] = ["audio/wav", "audio/mpeg"];

const productSlot: Slot = {
  role: "overlay",
  label: "product close-up",
  mimes: stills,
};
const brandSlot: Slot = { role: "brand", label: "brand layer", mimes: stills };
const voiceoverSlot: Slot = {
  role: "voiceover",
  label: "presenter voice",
  mimes: speech,
};
const musicSlot: Slot = { role: "music", label: "music bed", mimes: speech };

export const productFormatPlans: Readonly<
  Record<ProductFormatKey, ProductFormatPlan>
> = {
  "talking-head-ugc": {
    formatKey: "talking-head-ugc",
    label: "Talking Head UGC",
    compositionKey: "talking-head-ugc:take",
    mime: "video/mp4",
    minDurationMs: 5_000,
    maxDurationMs: 60_000,
    takes: [{ role: "scene", label: "presenter take", mimes: motion }],
    takeWeights: [1],
    brand: brandSlot,
    voiceover: voiceoverSlot,
    music: musicSlot,
    effects: [],
  },
  "ugc-reaction": {
    formatKey: "ugc-reaction",
    label: "UGC + Reaction",
    compositionKey: "ugc-reaction:claim+answer",
    mime: "video/mp4",
    minDurationMs: 4_000,
    maxDurationMs: 60_000,
    takes: [
      { role: "scene", label: "claim clip", mimes: motion },
      { role: "scene", label: "answer take", mimes: motion },
    ],
    takeWeights: [2, 3],
    brand: brandSlot,
    voiceover: voiceoverSlot,
    music: musicSlot,
    effects: ["scene-transition"],
  },
  "product-spokesperson": {
    formatKey: "product-spokesperson",
    label: "Product Spokesperson",
    compositionKey: "product-spokesperson:take+closeup",
    mime: "video/mp4",
    minDurationMs: 4_000,
    maxDurationMs: 60_000,
    takes: [{ role: "scene", label: "presenter take", mimes: motion }],
    takeWeights: [1],
    product: productSlot,
    brand: brandSlot,
    voiceover: voiceoverSlot,
    music: musicSlot,
    effects: [],
  },
  unboxing: {
    formatKey: "unboxing",
    label: "Unboxing",
    compositionKey: "unboxing:sealed+reveal+closeup",
    mime: "video/mp4",
    minDurationMs: 6_000,
    maxDurationMs: 60_000,
    takes: [
      { role: "scene", label: "sealed package", mimes: visuals },
      { role: "scene", label: "reveal", mimes: motion },
    ],
    takeWeights: [2, 3],
    product: productSlot,
    brand: brandSlot,
    voiceover: voiceoverSlot,
    music: musicSlot,
    effects: ["scene-transition"],
  },
};

const sourceRoles = ["scene", "overlay", "brand", "voiceover", "music"];

function fail(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

function isFormatKey(value: string): value is ProductFormatKey {
  return (formatKeys as readonly string[]).includes(value);
}

function planFor(formatKey: string): ProductFormatPlan {
  const key = typeof formatKey === "string" ? formatKey.trim() : "";
  if (!isFormatKey(key)) {
    fail("UNSUPPORTED_FORMAT", "This render format is not available.");
  }
  return productFormatPlans[key];
}

/**
 * The catalog owns which media a format needs. A plan whose product close-up
 * disagrees with the catalog would silently accept or drop product footage, so
 * the mismatch is rejected instead of guessed.
 */
function assertCatalogPlan(plan: ProductFormatPlan): void {
  const entry = formats.find((format) => format.slug === plan.formatKey);
  if (!entry) {
    fail("UNSUPPORTED_FORMAT", `${plan.label} is not in the catalog.`);
  }
  if (Boolean(plan.product) !== Boolean(entry.needs)) {
    fail(
      "UNSUPPORTED_FORMAT",
      `${plan.label} no longer matches its catalog media need.`,
    );
  }
}

function assertCapability(
  plan: ProductFormatPlan,
  port: RenderPort,
  captionCount: number,
): void {
  const matches = port
    .capabilities()
    .filter((capability) => capability.formatKey === plan.formatKey);
  if (matches.length === 0) {
    fail("UNSUPPORTED_FORMAT", `${plan.label} is not available to this port.`);
  }
  if (matches.length > 1) {
    fail("INVALID_CAPABILITY", `One capability may serve ${plan.formatKey}.`);
  }
  const [capability] = matches;
  if (capability.mime !== plan.mime) {
    fail("INVALID_CAPABILITY", `${plan.label} composes a video.`);
  }
  const composition =
    typeof capability.compositionKey === "string"
      ? capability.compositionKey.trim()
      : "";
  if (composition !== plan.compositionKey) {
    fail(
      "INVALID_CAPABILITY",
      `${plan.label} composes ${plan.compositionKey}.`,
    );
  }
  const declared = capability.effectIds ?? [];
  const needed: readonly RenderEffectId[] = [
    ...plan.effects,
    ...(captionCount > 0 ? (["caption-overlay"] as const) : []),
  ];
  for (const effectId of needed) {
    if (!declared.includes(effectId)) {
      fail(
        "MISSING_CAPABILITY",
        `${plan.label} needs the approved ${effectId} effect.`,
      );
    }
  }
}

function assertDuration(plan: ProductFormatPlan, durationMs: number): void {
  const inside =
    Number.isSafeInteger(durationMs) &&
    durationMs >= plan.minDurationMs &&
    durationMs <= plan.maxDurationMs;
  if (!inside) {
    const from = plan.minDurationMs / 1000;
    const to = plan.maxDurationMs / 1000;
    fail("INVALID_DURATION", `${plan.label} lasts ${from} to ${to} seconds.`);
  }
}

function takeTimings(
  plan: ProductFormatPlan,
  durationMs: number,
): readonly RenderTiming[] {
  const total = plan.takeWeights.reduce((sum, weight) => sum + weight, 0);
  const timings: RenderTiming[] = [];
  let startMs = 0;
  let weighted = 0;
  for (const [index, weight] of plan.takeWeights.entries()) {
    weighted += weight;
    const last = index === plan.takeWeights.length - 1;
    const share = Math.floor((durationMs * weighted) / total);
    const endMs = last ? durationMs : share;
    timings.push({ startMs, endMs });
    startMs = endMs;
  }
  return timings;
}

/**
 * A cue belongs to the take it is spoken over. A claim, an answer, a sealed box
 * and a reveal are separate beats, so a cue may not cross one of those cuts.
 */
function assertCueTakes(
  plan: ProductFormatPlan,
  durationMs: number,
  captions: readonly RenderCaptionInput[],
): void {
  if (plan.takes.length < 2 || !Array.isArray(captions)) return;
  const cuts = takeTimings(plan, durationMs).slice(1);
  for (const caption of captions) {
    if (!caption) continue;
    const { startMs, endMs } = caption;
    const bounded =
      Number.isSafeInteger(startMs) &&
      Number.isSafeInteger(endMs) &&
      startMs >= 0 &&
      endMs > startMs &&
      endMs <= durationMs;
    if (!bounded) continue;
    if (cuts.some((cut) => startMs < cut.startMs && endMs > cut.startMs)) {
      fail("INVALID_TIMING", `${plan.label} keeps every cue inside one take.`);
    }
  }
}

/**
 * The domain contract reads cue timing and text when it builds the timeline,
 * which happens after every pin has been resolved. The render therefore gives
 * it its own copy of each cue, so a caller that still holds the array cannot
 * edit a validated cue between validation and composition.
 */
function snapshotCaptions(
  captions: readonly RenderCaptionInput[],
): readonly RenderCaptionInput[] {
  return captions.map((caption) =>
    caption && typeof caption === "object"
      ? { startMs: caption.startMs, endMs: caption.endMs, text: caption.text }
      : caption,
  );
}

type PlacedSource = Readonly<{ slot: Slot; pin: RenderSourceInput }>;

type PlannedRequest = Readonly<{
  /** Pinned sources in bottom-to-top, then audio, composition order. */
  sources: readonly RenderSourceInput[];
  slots: ReadonlyMap<string, Slot>;
}>;

function stackedSlot(plan: ProductFormatPlan, role: string): Slot | undefined {
  if (role === "overlay") return plan.product;
  if (role === "brand") return plan.brand;
  if (role === "voiceover") return plan.voiceover;
  if (role === "music") return plan.music;
  return undefined;
}

/**
 * Requires the roles the catalog implies and orders them: the takes in the
 * order the request declares them, then the product close-up, then the brand
 * layer, then the presenter's voice. Audio is mixed by the port in this order.
 */
function planRequest(
  plan: ProductFormatPlan,
  sources: readonly RenderSourceInput[],
): PlannedRequest {
  if (!Array.isArray(sources)) {
    fail("INVALID_SOURCE", "Render sources must be a list.");
  }
  const takes: PlacedSource[] = [];
  const stacked: PlacedSource[] = [];
  const seen = new Set<string>();
  for (const source of sources) {
    if (!source || typeof source.assetId !== "string") {
      fail("INVALID_SOURCE", "Every render source requires an asset ID.");
    }
    const assetId = source.assetId.toLowerCase();
    if (seen.has(assetId)) {
      fail("DUPLICATE_SOURCE", "Duplicate render sources are not allowed.");
    }
    seen.add(assetId);
    const { role } = source;
    if (role === "scene") {
      const slot = plan.takes[takes.length];
      if (!slot) {
        fail(
          "INVALID_ROLE",
          `${plan.label} renders ${plan.takes.length} takes.`,
        );
      }
      takes.push({ slot, pin: source });
      continue;
    }
    const slot = stackedSlot(plan, role);
    if (!slot) {
      const message = sourceRoles.includes(role)
        ? `${plan.label} carries no ${role} source.`
        : "Source roles are scene, overlay, brand, voiceover or music.";
      fail("INVALID_ROLE", message);
    }
    if (stacked.some((entry) => entry.slot.role === slot.role)) {
      fail("INVALID_ROLE", `A render carries one ${slot.role} source.`);
    }
    stacked.push({ slot, pin: source });
  }
  for (let index = takes.length; index < plan.takes.length; index += 1) {
    fail(
      "MISSING_LAYER",
      `${plan.label} needs the ${plan.takes[index].label}.`,
    );
  }
  const overlay = stacked.find((entry) => entry.slot.role === "overlay");
  if (plan.product && !overlay) {
    fail("MISSING_LAYER", `${plan.label} needs a ${plan.product.label}.`);
  }
  const voice = stacked.find((entry) => entry.slot.role === "voiceover");
  if (!voice) {
    fail("MISSING_LAYER", `${plan.label} needs the ${plan.voiceover.label}.`);
  }
  const ofRole = (role: RenderSourceRole) =>
    stacked.filter((entry) => entry.slot.role === role);
  const ordered: PlacedSource[] = [
    ...takes,
    ...ofRole("overlay"),
    ...ofRole("brand"),
    voice,
    ...ofRole("music"),
  ];
  return {
    sources: ordered.map((entry) => entry.pin),
    slots: new Map<string, Slot>(
      ordered.map((entry): [string, Slot] => [
        entry.pin.assetId.toLowerCase(),
        entry.slot,
      ]),
    ),
  };
}

/**
 * Cuts the takes on the plan's weights and holds the product close-up back
 * until the final take, so a sealed package is not given away before its
 * reveal and a claim is not covered while it is being made.
 */
function arrange(
  plan: ProductFormatPlan,
  timeline: RenderTimeline,
): RenderTimeline {
  const timings = takeTimings(plan, timeline.durationMs);
  const revealAt = timings[timings.length - 1].startMs;
  let take = 0;
  const layers = timeline.layers.map((layer) => {
    if (layer.kind === "caption") return layer;
    const { role } = layer.source;
    if (role === "scene") {
      const timing = timings[take] ?? layer.timing;
      take += 1;
      return { ...layer, timing };
    }
    if (role === "overlay") {
      return {
        ...layer,
        timing: { startMs: revealAt, endMs: timeline.durationMs },
      };
    }
    return layer;
  });
  return { ...timeline, layers };
}

type ExpectedShape = Readonly<{
  layers: readonly string[];
  audio: readonly string[];
}>;

/**
 * The composed timeline must still be the composition this format declares.
 * Approved effects may change timing; they may not add, drop or reorder a
 * source role, nor leave the takes with a gap.
 */
function assertComposition(
  plan: ProductFormatPlan,
  expected: ExpectedShape,
  timeline: RenderTimeline,
): void {
  if (
    timeline.formatKey !== plan.formatKey ||
    timeline.compositionKey !== plan.compositionKey ||
    timeline.mime !== plan.mime
  ) {
    fail("INVALID_CAPABILITY", `The port composed ${plan.label} elsewhere.`);
  }
  const layers = timeline.layers.map((layer) =>
    layer.kind === "caption" ? "caption" : layer.source.role,
  );
  const audio = timeline.audio.map((track) => track.source.role);
  const same = (left: readonly string[], right: readonly string[]) =>
    left.length === right.length &&
    left.every((role, index) => role === right[index]);
  if (!same(layers, expected.layers) || !same(audio, expected.audio)) {
    fail(
      "INVALID_CAPABILITY",
      `${plan.label} was composed with undeclared layers.`,
    );
  }
  let coveredTo = 0;
  for (const layer of timeline.layers) {
    if (layer.kind !== "scene" || layer.source.role !== "scene") continue;
    if (layer.timing.startMs !== coveredTo) {
      fail("INVALID_TIMING", `${plan.label} cuts between its takes cleanly.`);
    }
    coveredTo = layer.timing.endMs;
  }
  if (coveredTo !== timeline.durationMs) {
    fail("INVALID_TIMING", `${plan.label} takes cover the whole render.`);
  }
}

/**
 * Binds the port to this format for one render: every pin is re-checked against
 * its declared slot, the port's own approved adapter is preserved and only
 * refined, and the composed timeline is verified before any bytes are returned.
 */
function plannedPort(
  plan: ProductFormatPlan,
  request: PlannedRequest,
  captionCount: number,
  port: RenderPort,
): RenderPort {
  const isAudio = (role: string) => role === "voiceover" || role === "music";
  const expected: ExpectedShape = {
    layers: [
      ...request.sources
        .filter((source) => !isAudio(source.role))
        .map((source) => source.role),
      ...Array.from({ length: captionCount }, () => "caption"),
    ],
    audio: request.sources
      .filter((source) => isAudio(source.role))
      .map((source) => source.role),
  };
  const adapter = port.effects;
  const effects: RenderEffectAdapter | undefined = adapter
    ? {
        effectIds: adapter.effectIds,
        async apply(input) {
          return arrange(plan, await adapter.apply(input));
        },
      }
    : undefined;
  return {
    capabilities: () => port.capabilities(),
    async resolve(pin: RenderSource): Promise<RenderResolvedSource> {
      const slot = request.slots.get(pin.assetId.toLowerCase());
      if (!slot || slot.role !== pin.role) {
        fail("INVALID_ROLE", `${plan.label} resolved an undeclared role.`);
      }
      const resolved = await port.resolve(pin);
      if (!resolved || resolved.assetId !== pin.assetId) {
        fail("UNRESOLVED_SOURCE", `${plan.label} resolved a different asset.`);
      }
      if (resolved.version !== pin.version) {
        fail("INVALID_VERSION", `${plan.label} resolved a stale version.`);
      }
      if (resolved.role !== pin.role) {
        fail("INVALID_ROLE", `${plan.label} resolved a different role.`);
      }
      if (!slot.mimes.includes(resolved.mime)) {
        fail(
          "UNRESOLVED_SOURCE",
          `${plan.label} needs the ${slot.label} as ${slot.mimes.join(" or ")}.`,
        );
      }
      return resolved;
    },
    async compose(timeline) {
      assertComposition(plan, expected, timeline);
      return port.compose(timeline);
    },
    ...(effects ? { effects } : {}),
  };
}

/**
 * Renders one of the four product formats. Catalog roles, take order, cue
 * boundaries and the product close-up are this module's policy; `render()`
 * remains the only path that resolves pins, applies approved effects and
 * composes bytes.
 */
export async function renderFormat(
  input: RenderInput,
  port: RenderPort,
): Promise<RenderOutput> {
  const plan = planFor(input.formatKey);
  assertCatalogPlan(plan);
  const requested = input.captions;
  const captions = Array.isArray(requested)
    ? snapshotCaptions(requested)
    : requested;
  const captionCount = Array.isArray(captions) ? captions.length : 0;
  assertCapability(plan, port, captionCount);
  assertDuration(plan, input.durationMs);
  const request = planRequest(plan, input.sources);
  assertCueTakes(plan, input.durationMs, captions);
  const output = await render(
    {
      formatKey: plan.formatKey,
      prompt: input.prompt,
      durationMs: input.durationMs,
      sources: request.sources,
      captions,
    },
    plannedPort(plan, request, captionCount, port),
  );
  if (output.mime !== plan.mime) {
    fail("INVALID_OUTPUT", `${plan.label} composes a video.`);
  }
  return output;
}
