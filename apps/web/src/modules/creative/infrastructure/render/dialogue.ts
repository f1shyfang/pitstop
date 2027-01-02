/**
 * Dialogue formats (Creative-F06): talking objects, talking animals, talking
 * puppets and the educational skeleton.
 *
 * Every catalog subject style is paired with the speech cues that carry it, the
 * motion treatment its pinned composition applies and the audio it needs. None
 * of that is expressible on `RenderInput`, so a caller passes a
 * `DialogueDirection`: it names the pinned `scene` that plays the subject, the
 * pinned `voiceover` that voices it and the spoken lines in speaker order.
 *
 * This module only validates the request and hands the bounded contract in
 * `domain/render-contract` an ordered timeline request. It resolves no pin,
 * applies no effect and composes no byte itself, so a port still decides what
 * gets rendered. Every rejection below happens before the port is asked for a
 * pin, a byte or an effect.
 */

import {
  type RenderCapability,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderInput,
  type RenderOutput,
  type RenderPort,
  type RenderSourceInput,
  type RenderSourceRole,
  render,
  renderLimits,
  renderSourceRoles,
} from "../../domain/render-contract";

/** Catalog slugs this module owns, in catalog order. */
export const formatKeys = [
  "talking-objects",
  "talking-animals",
  "talking-puppet",
  "skeleton",
] as const;

export type DialogueFormatKey = (typeof formatKeys)[number];

/** The catalog subject style each format pairs with. */
export type DialogueSubjectStyle = "object" | "animal" | "puppet" | "skeleton";

/** Motion the format's pinned composition applies to its subject. */
export type DialogueMotion =
  | "locked-off"
  | "walk-and-talk"
  | "marionette-stride"
  | "diagram-pan";

/** Speaker keys a direction may attribute a line to. */
export const dialogueSpeakerKeys = ["subject", "narrator"] as const;

export type DialogueSpeakerKey = (typeof dialogueSpeakerKeys)[number];

export type DialogueLine = Readonly<{
  /** Untrusted speaker key; only `subject` and `narrator` have a source. */
  speaker: string;
  startMs: number;
  endMs: number;
  text: string;
}>;

/**
 * Direction a dialogue format cannot derive from `RenderInput`: which pins play
 * the subject and its voice, and who says each spoken line.
 */
export type DialogueDirection = Readonly<{
  /** Pinned `scene` source that plays the on-screen subject. */
  subjectAssetId: string;
  /** Pinned `voiceover` source that voices the subject and any narration. */
  voiceAssetId: string;
  /** Ordered speech cues that tile the whole output duration. */
  lines: readonly DialogueLine[];
}>;

export type DialoguePreset = Readonly<{
  subjectStyle: DialogueSubjectStyle;
  motion: DialogueMotion;
  /** The one composition a port must be pinned to for this format. */
  compositionKey: string;
  durationMs: Readonly<{ min: number; max: number }>;
  roles: Readonly<{
    /** Subject shot plus the day beats it is cut with. */
    scenes: Readonly<{ min: number; max: number }>;
    /** Stacked callouts above the subject. */
    overlays: Readonly<{ min: number; max: number }>;
    /** Every dialogue format also carries exactly one `voiceover` track. */
    music: "required" | "optional" | "forbidden";
  }>;
  cues: Readonly<{ min: number; max: number; minMs: number }>;
  /** Whether the subject itself must speak at least one line. */
  subjectSpeaks: boolean;
}>;

type DialoguePresetTable = Readonly<Record<DialogueFormatKey, DialoguePreset>>;

/**
 * The catalog pairing for each slug. A locked-off object shot cannot cut; a
 * talking animal is cut with its day; the puppet is one held errand; the
 * skeleton is a single lesson shot that callouts point at.
 */
export const dialoguePresets: DialoguePresetTable = {
  "talking-objects": {
    subjectStyle: "object",
    motion: "locked-off",
    compositionKey: "talking-objects:object-monologue",
    durationMs: { min: 2_000, max: 20_000 },
    roles: {
      scenes: { min: 1, max: 1 },
      overlays: { min: 0, max: 0 },
      music: "optional",
    },
    cues: { min: 1, max: 6, minMs: 500 },
    subjectSpeaks: true,
  },
  "talking-animals": {
    subjectStyle: "animal",
    motion: "walk-and-talk",
    compositionKey: "talking-animals:day-in-life",
    durationMs: { min: 3_000, max: 30_000 },
    roles: {
      scenes: { min: 1, max: 3 },
      overlays: { min: 0, max: 0 },
      music: "optional",
    },
    cues: { min: 1, max: 8, minMs: 600 },
    subjectSpeaks: true,
  },
  "talking-puppet": {
    subjectStyle: "puppet",
    motion: "marionette-stride",
    compositionKey: "talking-puppet:errand-monologue",
    durationMs: { min: 2_000, max: 20_000 },
    roles: {
      scenes: { min: 1, max: 1 },
      overlays: { min: 0, max: 0 },
      music: "required",
    },
    cues: { min: 2, max: 8, minMs: 400 },
    subjectSpeaks: true,
  },
  skeleton: {
    subjectStyle: "skeleton",
    motion: "diagram-pan",
    compositionKey: "skeleton:lesson-narration",
    durationMs: { min: 5_000, max: 60_000 },
    roles: {
      scenes: { min: 1, max: 1 },
      overlays: { min: 0, max: 2 },
      music: "forbidden",
    },
    cues: { min: 3, max: 12, minMs: 800 },
    subjectSpeaks: false,
  },
};

function fail(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

function dialogueFormatKey(formatKey: string): DialogueFormatKey {
  const requested = typeof formatKey === "string" ? formatKey.trim() : "";
  const match = formatKeys.find((candidate) => candidate === requested);
  if (!match) {
    fail("UNSUPPORTED_FORMAT", "This slug is not a dialogue format.");
  }
  return match;
}

/**
 * A dialogue slug is only renderable through the one composition approved for
 * its subject style. The port still owns every byte the composition produces.
 */
function assertDialogueCapability(
  port: RenderPort,
  formatKey: DialogueFormatKey,
  preset: DialoguePreset,
): void {
  const matches = port
    .capabilities()
    .filter((capability) => capability.formatKey === formatKey);
  if (matches.length === 0) {
    fail("UNSUPPORTED_FORMAT", "This render format is not available.");
  }
  if (matches.length > 1) {
    fail("INVALID_CAPABILITY", "One capability may serve a dialogue format.");
  }
  const [capability] = matches;
  if (capability.mime !== "video/mp4") {
    fail("INVALID_CAPABILITY", "Dialogue formats render video.");
  }
  const compositionKey =
    typeof capability.compositionKey === "string"
      ? capability.compositionKey.trim()
      : "";
  if (compositionKey !== preset.compositionKey) {
    fail(
      "INVALID_CAPABILITY",
      "This port is not pinned to the format's composition.",
    );
  }
}

function assertDialogueDuration(
  durationMs: number,
  preset: DialoguePreset,
): void {
  const { min, max } = preset.durationMs;
  if (
    !Number.isSafeInteger(durationMs) ||
    durationMs < min ||
    durationMs > max
  ) {
    fail(
      "INVALID_DURATION",
      `This format renders between ${min} and ${max} milliseconds.`,
    );
  }
}

type DialoguePins = ReadonlyMap<string, RenderSourceRole>;

/**
 * Counts the pinned roles the preset requires and returns the canonical asset
 * lookup the direction is resolved against. Brand layers are stacked by the
 * contract and are left alone here.
 */
function pinnedRoles(
  sources: readonly RenderSourceInput[],
  preset: DialoguePreset,
): DialoguePins {
  if (!Array.isArray(sources)) {
    fail("INVALID_SOURCE", "Render sources must be a list.");
  }
  const pins = new Map<string, RenderSourceRole>();
  const counts: Record<RenderSourceRole, number> = {
    scene: 0,
    overlay: 0,
    brand: 0,
    voiceover: 0,
    music: 0,
  };
  for (const source of sources) {
    const role = source?.role;
    if (typeof role !== "string" || !Object.hasOwn(renderSourceRoles, role)) {
      fail(
        "INVALID_ROLE",
        "Source roles are scene, overlay, brand, voiceover or music.",
      );
    }
    if (typeof source.assetId !== "string" || source.assetId.length === 0) {
      fail("INVALID_SOURCE", "Every render source requires an asset ID.");
    }
    const pinned = role as RenderSourceRole;
    counts[pinned] += 1;
    pins.set(source.assetId.toLowerCase(), pinned);
  }
  const { scenes, overlays, music } = preset.roles;
  if (counts.scene < scenes.min || counts.scene > scenes.max) {
    fail(
      "INVALID_ROLE",
      `This format carries ${scenes.min} to ${scenes.max} subject scenes.`,
    );
  }
  if (counts.overlay < overlays.min || counts.overlay > overlays.max) {
    fail(
      "INVALID_ROLE",
      `This format carries ${overlays.min} to ${overlays.max} overlays.`,
    );
  }
  if (counts.voiceover !== 1) {
    fail(
      "INVALID_ROLE",
      "A dialogue format carries exactly one voiceover track.",
    );
  }
  if (music === "required" && counts.music !== 1) {
    fail("INVALID_ROLE", "This format carries exactly one music bed.");
  }
  if (music === "forbidden" && counts.music !== 0) {
    fail("INVALID_ROLE", "This format carries no music bed.");
  }
  if (music === "optional" && counts.music > 1) {
    fail("INVALID_ROLE", "A dialogue format carries at most one music bed.");
  }
  return pins;
}

function assertPinnedAsset(
  pins: DialoguePins,
  assetId: string,
  role: RenderSourceRole,
  message: string,
): void {
  const pinned =
    typeof assetId === "string"
      ? pins.get(assetId.trim().toLowerCase())
      : undefined;
  if (!pinned) fail("INVALID_SOURCE", message);
  if (pinned !== role) fail("INVALID_ROLE", message);
}

type DialogueCaption = Readonly<{
  startMs: number;
  endMs: number;
  text: string;
}>;

/**
 * Attributes every spoken line to a mapped speaker and turns the direction into
 * the caption track the contract composes. Cues tile the whole duration so no
 * beat of a talking-subject cut is left without its line, and an unmapped
 * speaker is rejected rather than silently dropped.
 */
function dialogueCues(
  direction: DialogueDirection,
  input: RenderInput,
  preset: DialoguePreset,
  pins: DialoguePins,
): readonly DialogueCaption[] {
  if (!direction || typeof direction !== "object") {
    fail("INVALID_SOURCE", "A dialogue direction is required.");
  }
  assertPinnedAsset(
    pins,
    direction.subjectAssetId,
    "scene",
    "The subject must be the pinned scene source.",
  );
  assertPinnedAsset(
    pins,
    direction.voiceAssetId,
    "voiceover",
    "The dialogue voice must be the pinned voiceover track.",
  );
  if (Array.isArray(input.captions) && input.captions.length > 0) {
    fail(
      "INVALID_CAPTION",
      "Dialogue cues carry a speaker; pass them as direction lines.",
    );
  }
  const { lines } = direction;
  if (!Array.isArray(lines)) {
    fail("INVALID_CAPTION", "Dialogue lines must be a list.");
  }
  const { cues } = preset;
  if (lines.length < cues.min || lines.length > cues.max) {
    fail(
      "INVALID_CAPTION",
      `This format carries ${cues.min} to ${cues.max} speech cues.`,
    );
  }
  const captions: DialogueCaption[] = [];
  let cursor = 0;
  let subjectSpeaks = false;
  for (const line of lines) {
    const speaker =
      typeof line?.speaker === "string" ? line.speaker.trim() : "";
    if (!dialogueSpeakerKeys.some((key) => key === speaker)) {
      fail(
        "INVALID_CAPTION",
        `No pinned source is mapped to the ${speaker || "empty"} speaker.`,
      );
    }
    const insideDuration =
      Number.isSafeInteger(line.startMs) &&
      Number.isSafeInteger(line.endMs) &&
      line.startMs === cursor &&
      line.endMs > line.startMs &&
      line.endMs <= input.durationMs;
    if (!insideDuration) {
      fail(
        "INVALID_TIMING",
        "Speech cues must tile the duration without gaps or overlap.",
      );
    }
    if (line.endMs - line.startMs < cues.minMs) {
      fail(
        "INVALID_CAPTION",
        `Every speech cue lasts at least ${cues.minMs} milliseconds.`,
      );
    }
    const text = typeof line.text === "string" ? line.text.trim() : "";
    if (text.length < 1 || text.length > renderLimits.maxCaptionChars) {
      fail(
        "INVALID_CAPTION",
        `Cue text must contain 1 to ${renderLimits.maxCaptionChars}.`,
      );
    }
    if (speaker === "subject") subjectSpeaks = true;
    cursor = line.endMs;
    captions.push({ startMs: line.startMs, endMs: line.endMs, text });
  }
  if (cursor !== input.durationMs) {
    fail("INVALID_TIMING", "Speech cues must cover the whole duration.");
  }
  if (preset.subjectSpeaks && !subjectSpeaks) {
    fail("INVALID_CAPTION", "The subject speaks at least one line.");
  }
  return captions;
}

/**
 * Renders one dialogue slug through `port`. The slug, its composition, its
 * duration window, its pinned roles and every speaker are checked before the
 * contract resolves a pin, so a rejection never reaches an approved effect or
 * the encoder.
 */
export async function renderFormat(
  input: RenderInput,
  port: RenderPort,
  direction: DialogueDirection,
): Promise<RenderOutput> {
  const formatKey = dialogueFormatKey(input.formatKey);
  const preset = dialoguePresets[formatKey];
  assertDialogueCapability(port, formatKey, preset);
  assertDialogueDuration(input.durationMs, preset);
  const pins = pinnedRoles(input.sources, preset);
  const captions = dialogueCues(direction, input, preset, pins);
  return render(
    {
      formatKey,
      prompt: input.prompt,
      durationMs: input.durationMs,
      sources: input.sources,
      captions,
    },
    port,
  );
}

/** Capability a port must declare to render one dialogue slug. */
export function dialogueCapability(
  formatKey: DialogueFormatKey,
): RenderCapability {
  return {
    formatKey,
    compositionKey: dialoguePresets[formatKey].compositionKey,
    mime: "video/mp4",
    effectIds: ["caption-overlay", "scene-transition"],
  };
}
