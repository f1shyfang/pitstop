import "server-only";
import {
  type RenderCapability,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderLayer,
  type RenderMime,
  type RenderOutput,
  type RenderPort,
  type RenderScene,
  type RenderSourceRole,
  type RenderTimeline,
  type RenderTiming,
  render,
  renderLimits,
  renderSourceRoles,
} from "../../domain/render-contract";

/**
 * Stop-motion material formats (Creative-F26..F29).
 *
 * Claymation, Lego, Barbie and Felt are four approved material treatments of the
 * same bounded render contract. Each one owns a shot rhythm (weighted shot
 * lengths that tile the requested duration), a timed outgoing transition per
 * shot, a caption window inset per shot, and a music bed that enters with the
 * second shot so the cold open carries narration only. Each shot's transition is
 * forwarded to `compose` as `fadeOutMs` on its scene layer, so a compositor can
 * hold the transition instead of cutting. `renderFormat` validates the format's
 * requirements, pins the port capability to the material composition, then hands
 * the request to `render` with a port that applies the treatment through the two
 * approved effects (`caption-overlay`, `scene-transition`). The port still
 * resolves every pinned input and owns composition, storage and bytes; nothing
 * here reads a file, opens a socket or calls a provider.
 *
 * The surface name is metadata for the port that composes the material look.
 * A port that cannot compose the declared `compositionKey` must not declare the
 * capability, so an unapproved surface can never be substituted silently.
 */

/** The exact slugs this adapter implements. */
export const formatKeys = ["claymation", "lego", "barbie", "felt"] as const;

export type MaterialFormatKey = (typeof formatKeys)[number];

/** The physical material each slug treats its shots with. */
export type MaterialSurface =
  | "pressed-clay"
  | "brick-stud"
  | "gloss-doll"
  | "wool-fibre";

/** The approved effects every material format needs; a capability must list both. */
export const materialEffectIds: readonly RenderEffectId[] = [
  "caption-overlay",
  "scene-transition",
];

const materialRoles = {
  /** Narration is the only required audio role; shots are the only required visuals. */
  requiredRoles: ["scene", "voiceover"] as const,
  optionalRoles: ["overlay", "brand", "music"] as const,
} as const;

/**
 * Everything a caller needs that `RenderInput` does not carry: the pinned
 * composition, the material surface, the per-shot rhythm and the cue policy.
 */
export type MaterialTreatment = Readonly<{
  formatKey: MaterialFormatKey;
  /** Port-declared composition this format is pinned to. */
  compositionKey: string;
  surface: MaterialSurface;
  mime: RenderMime;
  /** Relative shot lengths in composition order. One caption cue per shot. */
  shotWeights: readonly number[];
  /** Outgoing transition held at the end of every shot. */
  transitionMs: number;
  /** Inset that keeps a cue clear of the shot's first frame and transition. */
  cueInsetMs: number;
  effectIds: readonly RenderEffectId[];
  requiredRoles: readonly RenderSourceRole[];
  optionalRoles: readonly RenderSourceRole[];
}>;

type MaterialTreatments = Record<MaterialFormatKey, MaterialTreatment>;

export const materialTreatments: MaterialTreatments = {
  claymation: {
    formatKey: "claymation",
    compositionKey: "claymation:pressed-clay-shots",
    surface: "pressed-clay",
    mime: "video/mp4",
    shotWeights: [1, 2, 3, 2],
    transitionMs: 120,
    cueInsetMs: 60,
    effectIds: materialEffectIds,
    ...materialRoles,
  },
  lego: {
    formatKey: "lego",
    compositionKey: "lego:brick-build-shots",
    surface: "brick-stud",
    mime: "video/mp4",
    shotWeights: [1, 1, 2, 1],
    transitionMs: 90,
    cueInsetMs: 40,
    effectIds: materialEffectIds,
    ...materialRoles,
  },
  barbie: {
    formatKey: "barbie",
    compositionKey: "barbie:gloss-doll-turn",
    surface: "gloss-doll",
    mime: "video/mp4",
    shotWeights: [2, 1, 1],
    transitionMs: 260,
    cueInsetMs: 140,
    effectIds: materialEffectIds,
    ...materialRoles,
  },
  felt: {
    formatKey: "felt",
    compositionKey: "felt:wool-fibre-cuts",
    surface: "wool-fibre",
    mime: "video/mp4",
    shotWeights: [1, 2, 1, 3, 1],
    transitionMs: 80,
    cueInsetMs: 50,
    effectIds: materialEffectIds,
    ...materialRoles,
  },
};

function fail(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

/** Resolve one of this adapter's slugs exactly. Trimmed or aliased keys do not match. */
export function readMaterialTreatment(formatKey: string): MaterialTreatment {
  if (
    typeof formatKey !== "string" ||
    !Object.hasOwn(materialTreatments, formatKey)
  ) {
    fail("UNSUPPORTED_FORMAT", "This render format is not available.");
  }
  return materialTreatments[formatKey as MaterialFormatKey];
}

/** The capability a port declares for one material format. */
export function materialCapability(formatKey: string): RenderCapability {
  const treatment = readMaterialTreatment(formatKey);
  return {
    formatKey: treatment.formatKey,
    compositionKey: treatment.compositionKey,
    mime: treatment.mime,
    effectIds: [...treatment.effectIds],
  };
}

export type MaterialShot = Readonly<{
  /** Zero-based shot index, which is also its scene composition order. */
  index: number;
  /** On-screen span. Consecutive shots tile the whole duration. */
  timing: RenderTiming;
  /** Timed transition held at the end of this shot. */
  transition: RenderTiming;
  /** Caption window inside this shot. */
  cue: RenderTiming;
}>;

/**
 * A visual layer as this treatment hands it to `compose`. `fadeOutMs` is the
 * shot's validated outgoing transition, carried as extra metadata on the
 * contract's scene layer so a compositor can hold the transition instead of
 * cutting; the compositor still owns how it renders that fade.
 */
export type MaterialSceneLayer = RenderScene & Readonly<{ fadeOutMs?: number }>;

/** The frame rate a material port composites at. */
const materialFps = 30;

/** First 30 fps frame index at or after `ms`, as the compositor rounds. */
function frameAtOrAfter(ms: number): number {
  return Math.ceil((ms * materialFps) / 1000);
}

/** The transition a shot holds, as the fade a compositor applies to it. */
function fadeOutOf(shot: MaterialShot): number {
  return shot.transition.endMs - shot.transition.startMs;
}

function shotPlan(
  treatment: MaterialTreatment,
  durationMs: number,
): readonly MaterialShot[] {
  if (
    !Number.isSafeInteger(durationMs) ||
    durationMs < renderLimits.minVideoDurationMs ||
    durationMs > renderLimits.maxVideoDurationMs
  ) {
    fail(
      "INVALID_DURATION",
      `${treatment.formatKey} renders ${renderLimits.minVideoDurationMs} to ${renderLimits.maxVideoDurationMs} milliseconds.`,
    );
  }
  const { transitionMs } = treatment;
  if (!Number.isSafeInteger(transitionMs) || transitionMs < 1) {
    fail(
      "INVALID_TIMING",
      `${treatment.formatKey} needs a whole transition duration.`,
    );
  }
  const total = treatment.shotWeights.reduce((sum, weight) => sum + weight, 0);
  const shots: MaterialShot[] = [];
  let cumulative = 0;
  for (const [index, weight] of treatment.shotWeights.entries()) {
    const startMs = Math.floor((durationMs * cumulative) / total);
    cumulative += weight;
    const endMs =
      index === treatment.shotWeights.length - 1
        ? durationMs
        : Math.floor((durationMs * cumulative) / total);
    const transitionStart = endMs - transitionMs;
    const cueStart = startMs + treatment.cueInsetMs;
    if (cueStart >= transitionStart) {
      fail(
        "INVALID_DURATION",
        `${treatment.formatKey} needs longer shots than ${durationMs} milliseconds allows.`,
      );
    }
    // A cue whose frame window is empty never reaches the screen: the 30 fps
    // compositor rounds both ends up and treats the end as exclusive.
    if (frameAtOrAfter(cueStart) >= frameAtOrAfter(transitionStart)) {
      fail(
        "INVALID_DURATION",
        `${treatment.formatKey} needs a cue that holds a 30 fps frame within ${durationMs} milliseconds.`,
      );
    }
    shots.push({
      index,
      timing: { startMs, endMs },
      transition: { startMs: transitionStart, endMs },
      cue: {
        startMs: cueStart,
        endMs: transitionStart,
      },
    });
  }
  return shots;
}

/**
 * The shot rhythm, timed transitions and cue windows one material format applies
 * to a duration. Shots tile `[0, durationMs)` in the material's weights. A
 * duration whose inset cue holds no whole 30 fps frame is rejected, because that
 * caption could never be drawn.
 */
export function materialShotPlan(
  formatKey: string,
  durationMs: number,
): readonly MaterialShot[] {
  return shotPlan(readMaterialTreatment(formatKey), durationMs);
}

function assertMaterialRequest(
  input: RenderInput,
  treatment: MaterialTreatment,
): void {
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (prompt.length < 1 || prompt.length > renderLimits.maxPromptChars) {
    fail("INVALID_PROMPT", `A ${treatment.formatKey} render needs a script.`);
  }
  shotPlan(treatment, input.durationMs);
  if (!Array.isArray(input.sources)) {
    fail("INVALID_SOURCE", "Render sources must be a list.");
  }
  if (!Array.isArray(input.captions)) {
    fail("INVALID_CAPTION", "Render captions must be a list.");
  }

  const roles = new Map<string, number>();
  const assetIds = new Set<string>();
  for (const source of input.sources) {
    if (!source || typeof source.assetId !== "string") {
      fail("INVALID_SOURCE", "Every render source requires an asset ID.");
    }
    // A stale or unpinned reference cannot be resolved to an approved version.
    if (!Number.isSafeInteger(source.version) || source.version < 1) {
      fail("INVALID_VERSION", "Every render source requires a pinned version.");
    }
    if (!Object.hasOwn(renderSourceRoles, source.role)) {
      fail(
        "INVALID_ROLE",
        "Source roles are scene, overlay, brand, voiceover or music.",
      );
    }
    const assetId = source.assetId.toLowerCase();
    if (assetIds.has(assetId)) {
      fail("DUPLICATE_SOURCE", "Duplicate render sources are not allowed.");
    }
    assetIds.add(assetId);
    roles.set(source.role, (roles.get(source.role) ?? 0) + 1);
  }

  const shots = treatment.shotWeights.length;
  const scenes = roles.get("scene") ?? 0;
  if (scenes < shots) {
    fail(
      "MISSING_LAYER",
      `${treatment.formatKey} composes ${shots} shots; ${scenes} scene sources supplied.`,
    );
  }
  if (scenes > shots) {
    fail(
      "INVALID_SOURCE",
      `${treatment.formatKey} composes ${shots} shots; ${scenes} scene sources supplied.`,
    );
  }
  const narrations = roles.get("voiceover") ?? 0;
  if (narrations === 0) {
    fail(
      "MISSING_LAYER",
      `${treatment.formatKey} needs one narration voiceover.`,
    );
  }
  if (narrations > 1) {
    fail(
      "INVALID_ROLE",
      `${treatment.formatKey} carries one narration voiceover.`,
    );
  }
  if ((roles.get("music") ?? 0) > 1) {
    fail(
      "INVALID_ROLE",
      `${treatment.formatKey} carries at most one music bed.`,
    );
  }

  const cues = input.captions.length;
  if (cues === 0) {
    fail(
      "MISSING_LAYER",
      `${treatment.formatKey} needs one caption cue per shot.`,
    );
  }
  if (cues !== shots) {
    fail(
      "INVALID_CAPTION",
      `${treatment.formatKey} composes ${shots} shots; ${cues} caption cues supplied.`,
    );
  }
}

/**
 * Authorization lives on the port. The capability must name this exact
 * composition and approve both effects, so a port can neither route the format
 * through a foreign composition nor reach `compose` without approval.
 */
function assertPinnedCapability(
  port: RenderPort,
  treatment: MaterialTreatment,
): void {
  const matches = port
    .capabilities()
    .filter((capability) => capability.formatKey === treatment.formatKey);
  if (matches.length === 0) {
    fail(
      "UNSUPPORTED_FORMAT",
      `${treatment.formatKey} is not available on this port.`,
    );
  }
  if (matches.length > 1) {
    fail("INVALID_CAPABILITY", "One capability may serve a render format.");
  }
  const [capability] = matches;
  if (capability.mime !== treatment.mime) {
    fail(
      "INVALID_CAPABILITY",
      `${treatment.formatKey} composes ${treatment.mime} only.`,
    );
  }
  // The port is a boundary, so the composition it declares may be absent.
  const compositionKey =
    typeof capability.compositionKey === "string"
      ? capability.compositionKey.trim()
      : "";
  if (compositionKey.length === 0) {
    fail("INVALID_CAPABILITY", "A render capability needs a composition.");
  }
  if (compositionKey !== treatment.compositionKey) {
    fail(
      "MISSING_CAPABILITY",
      `${treatment.formatKey} is pinned to the ${treatment.surface} composition.`,
    );
  }
  const approved = new Set(capability.effectIds ?? []);
  for (const effectId of treatment.effectIds) {
    if (!approved.has(effectId)) {
      fail("MISSING_CAPABILITY", `This capability omits ${effectId}.`);
    }
  }
}

/**
 * Cues keep their text and order; each one moves onto its own shot's window.
 * This runs after every delegated effect, so a caption whose timing an adapter
 * moved is put back on the shot it belongs to.
 */
function alignCaptionCues(
  layers: readonly RenderLayer[],
  plan: readonly MaterialShot[],
  treatment: MaterialTreatment,
): RenderLayer[] {
  const cues = layers.filter((layer) => layer.kind === "caption");
  if (cues.length === 0) {
    fail(
      "MISSING_LAYER",
      `${treatment.formatKey} needs one caption cue per shot.`,
    );
  }
  if (cues.length !== plan.length) {
    fail(
      "INVALID_CAPTION",
      `${treatment.formatKey} composes ${plan.length} shots; ${cues.length} caption cues supplied.`,
    );
  }
  let shot = 0;
  return layers.map((layer) => {
    if (layer.kind !== "caption") return layer;
    const timing = plan[shot].cue;
    shot += 1;
    return { ...layer, timing };
  });
}

/** Cues keep their text and order; each one moves onto its own shot. */
function alignMaterialCues(
  timeline: RenderTimeline,
  treatment: MaterialTreatment,
): RenderTimeline {
  const plan = shotPlan(treatment, timeline.durationMs);
  return {
    ...timeline,
    layers: alignCaptionCues(timeline.layers, plan, treatment),
  };
}

/**
 * Scenes take the material's shot rhythm and the outgoing transition each shot
 * holds, overlays and brand stay for the whole duration, narration covers
 * everything and the music bed enters on shot two. Cue windows are re-applied
 * here as well: this effect runs last, so a delegated edit cannot leave a cue
 * off its shot. Every window is planned from the validated request duration.
 */
function scheduleMaterialShots(
  timeline: RenderTimeline,
  treatment: MaterialTreatment,
): RenderTimeline {
  const plan = shotPlan(treatment, timeline.durationMs);
  const scenes = timeline.layers.filter(
    (layer) => layer.kind === "scene" && layer.source.role === "scene",
  );
  if (scenes.length !== plan.length) {
    fail(
      "INVALID_SOURCE",
      `${treatment.formatKey} composes ${plan.length} shots; ${scenes.length} scene sources supplied.`,
    );
  }
  let shot = 0;
  const layers = alignCaptionCues(timeline.layers, plan, treatment).map(
    (layer) => {
      if (layer.kind !== "scene") return layer;
      if (layer.source.role !== "scene") {
        // Stack persistent assets without the scene-only outgoing fade.
        const stacked: RenderScene = {
          kind: "scene",
          source: layer.source,
          layer: layer.layer,
          timing: { startMs: 0, endMs: timeline.durationMs },
        };
        return stacked;
      }
      const planned = plan[shot];
      shot += 1;
      const scheduled: MaterialSceneLayer = {
        ...layer,
        timing: planned.timing,
        fadeOutMs: fadeOutOf(planned),
      };
      return scheduled;
    },
  );
  const audio = timeline.audio.map((track) => {
    if (track.source.role !== "music") {
      return { ...track, timing: { startMs: 0, endMs: timeline.durationMs } };
    }
    return {
      ...track,
      timing: { startMs: plan[1].timing.startMs, endMs: timeline.durationMs },
    };
  });
  return { ...timeline, layers, audio };
}

/**
 * The approved treatment adapter. A port adapter that already declares an
 * effect keeps its own edit; the material timing is applied last so the pinned
 * composition always wins. Every shot, cue and audio window is derived from the
 * validated request duration rather than from whatever an effect returned. The
 * contract re-validates the result either way.
 */
function createTreatmentPort(
  port: RenderPort,
  treatment: MaterialTreatment,
  durationMs: number,
): RenderPort {
  const treatmentEffects: RenderEffectAdapter = {
    effectIds: treatment.effectIds,
    async apply({ effectId, timeline }) {
      const provider = port.effects;
      const delegated = provider?.effectIds.includes(effectId)
        ? await provider.apply({
            effectId,
            timeline: structuredClone(timeline),
          })
        : timeline;
      // Every window below is planned from the validated request duration, so a
      // delegated edit that moved it is rejected instead of being re-planned.
      if (delegated.durationMs !== durationMs) {
        fail("INVALID_TIMING", "An effect cannot change the output duration.");
      }
      return effectId === "caption-overlay"
        ? alignMaterialCues(delegated, treatment)
        : scheduleMaterialShots(delegated, treatment);
    },
  };
  return {
    capabilities: () => port.capabilities(),
    resolve: (source) => port.resolve(source),
    compose: (timeline) => port.compose(timeline),
    effects: treatmentEffects,
  };
}

/**
 * Renders one stop-motion material format. The slug, its shot/role/cue
 * requirements and the port's pinned capability are checked before the port
 * resolves a pin or an effect runs; only then does the domain contract resolve,
 * apply the material treatment and compose.
 */
export async function renderFormat(
  input: RenderInput,
  port: RenderPort,
): Promise<RenderOutput> {
  const treatment = readMaterialTreatment(input.formatKey);
  assertMaterialRequest(input, treatment);
  assertPinnedCapability(port, treatment);
  return render(input, createTreatmentPort(port, treatment, input.durationMs));
}
