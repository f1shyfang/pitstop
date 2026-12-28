/**
 * Reply formats: baby-podcast, comment-reply, ask-me-a-question and
 * casual-car-ride (Creative-F05).
 *
 * Every slug pins one composition and one dialogue shape. This module owns the
 * slug, the mode's role inventory and the speaker-attributed cue track, then
 * delegates to `render()` in the render contract, which validates the request,
 * resolves the exact pinned versions it is handed and composes only ordered
 * layers. Format timing (the host turns, the reply card, the question sticker,
 * the call connect beat and the dialogue start) travels through the approved
 * `scene-transition` and `caption-overlay` effects, chained ahead of any adapter
 * the caller bound. The turns each host speaks, and the side each driver takes,
 * ride along on the layers as structural metadata the compositor reads back.
 * Nothing here reads storage, opens a socket or calls a provider.
 */

import {
  approvedRenderEffects,
  type RenderAudioTrack,
  type RenderCaptionInput,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderLayer,
  type RenderOutput,
  type RenderPort,
  type RenderScene,
  type RenderSourceInput,
  type RenderSourceRole,
  type RenderTiming,
  render,
  renderSourceRoles,
} from "../../domain/render-contract";

/** The slugs this module owns. Nothing else renders here. */
export const formatKeys = [
  "baby-podcast",
  "comment-reply",
  "ask-me-a-question",
  "casual-car-ride",
] as const;

export type ReplyFormatKey = (typeof formatKeys)[number];

/** Composition each slug is pinned to, for a caller binding a port. */
export const formatCompositions: Readonly<Record<ReplyFormatKey, string>> = {
  "baby-podcast": "baby-podcast:two-host-alternating-cut",
  "comment-reply": "comment-reply:creator-take+reply-card",
  "ask-me-a-question": "ask-me-a-question:creator-answer+question-sticker",
  "casual-car-ride": "casual-car-ride:dual-driver-call",
};

/**
 * One speaker attribution per caption cue. `"audience"` marks the quoted
 * viewer sentence on a reply card or question sticker: it is shown on the
 * overlay, never spoken by an on-camera speaker.
 */
export type ReplySpeaker = number | "audience";

/**
 * Typed semantics the render contract does not carry: who says each cue and
 * the viewer text the overlay pin shows. Sticker text is checked against the
 * opening cue, so this cannot introduce copy the cue track does not hold.
 */
export type ReplyDirection = Readonly<{
  /** Speaker per cue, index aligned with `input.captions`. */
  speakers: readonly ReplySpeaker[];
  /** The viewer comment or follower question carried by the overlay pin. */
  sticker?: string;
}>;

type ReplyLayout =
  | "two-host-cut"
  | "pinned-reply-card"
  | "dismissed-question-sticker"
  | "dual-driver-call";

type RoleRule = Readonly<{ min: number; max: number }>;

type ReplyFormat = Readonly<{
  key: ReplyFormatKey;
  layout: ReplyLayout;
  compositionKey: string;
  /** Roles the mode may carry. An unlisted role must not appear at all. */
  roles: Readonly<Partial<Record<RenderSourceRole, RoleRule>>>;
  minDurationMs: number;
  maxDurationMs: number;
}>;

/** Output time a car ride spends connecting before either driver speaks. */
const connectBeatMs = 400;
/** Shortest readable speaker turn, in output time. */
const minTurnMs = 500;
/** Shortest and longest a reply card or question sticker stays readable. */
const minStickerMs = 1_200;
const maxStickerMs = 4_000;
/** Reply cards quote short viewer comments; question stickers are tighter. */
const maxCommentChars = 160;
const maxQuestionChars = 140;

const roleOrder: readonly RenderSourceRole[] = [
  "scene",
  "overlay",
  "brand",
  "voiceover",
  "music",
];

/**
 * Pin order is speaking order. `two-host-cut` takes host 0 then host 1 as its
 * scene pins and switches between them on every turn each host speaks.
 * `dual-driver-call` takes the driver who opens as its scene pin and the other
 * driver as its overlay pin, both on screen for the call, side by side. Both
 * reply modes take the creator as the scene pin and the reply card or question
 * sticker as the overlay pin.
 */
const replyFormats: Readonly<Record<ReplyFormatKey, ReplyFormat>> = {
  "baby-podcast": {
    key: "baby-podcast",
    layout: "two-host-cut",
    compositionKey: formatCompositions["baby-podcast"],
    roles: {
      scene: { min: 2, max: 2 },
      brand: { min: 0, max: 1 },
      voiceover: { min: 1, max: 1 },
      music: { min: 0, max: 1 },
    },
    minDurationMs: 4_000,
    maxDurationMs: 60_000,
  },
  "comment-reply": {
    key: "comment-reply",
    layout: "pinned-reply-card",
    compositionKey: formatCompositions["comment-reply"],
    roles: {
      scene: { min: 1, max: 1 },
      overlay: { min: 1, max: 1 },
      brand: { min: 0, max: 1 },
      voiceover: { min: 1, max: 1 },
      music: { min: 0, max: 1 },
    },
    minDurationMs: 2_200,
    maxDurationMs: 45_000,
  },
  "ask-me-a-question": {
    key: "ask-me-a-question",
    layout: "dismissed-question-sticker",
    compositionKey: formatCompositions["ask-me-a-question"],
    roles: {
      scene: { min: 1, max: 1 },
      overlay: { min: 1, max: 1 },
      brand: { min: 0, max: 1 },
      voiceover: { min: 1, max: 1 },
      music: { min: 0, max: 1 },
    },
    minDurationMs: 2_200,
    maxDurationMs: 45_000,
  },
  "casual-car-ride": {
    key: "casual-car-ride",
    layout: "dual-driver-call",
    compositionKey: formatCompositions["casual-car-ride"],
    roles: {
      scene: { min: 1, max: 1 },
      overlay: { min: 1, max: 1 },
      brand: { min: 0, max: 1 },
      voiceover: { min: 1, max: 1 },
    },
    minDurationMs: 2_400,
    maxDurationMs: 45_000,
  },
};

function fail(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

/**
 * Validates one reply slug through its pinned composition, role inventory and
 * dialogue, then composes it. Request rejections happen before the port
 * resolves a pin or an effect runs.
 */
export async function renderFormat(
  input: RenderInput,
  port: RenderPort,
  direction: ReplyDirection,
): Promise<RenderOutput> {
  const format = replyFormatOf(input.formatKey);
  assertCapability(format, port);
  assertDuration(input, format);
  const sources = assertPins(input, format);
  const captions = assertDialogue(input, format, direction);
  return render(
    { ...input, formatKey: format.key, sources, captions },
    withFormatTiming(port, timingOf(format, captions, direction.speakers)),
  );
}

function replyFormatOf(formatKey: string): ReplyFormat {
  const key = typeof formatKey === "string" ? formatKey.trim() : "";
  if (!Object.hasOwn(replyFormats, key)) {
    fail("UNSUPPORTED_FORMAT", `Only ${formatKeys.join(", ")} render here.`);
  }
  return replyFormats[key as ReplyFormatKey];
}

/** A port may only serve the composition and container this slug pins. */
function assertCapability(format: ReplyFormat, port: RenderPort): void {
  const declared = port
    .capabilities()
    .filter(({ formatKey }) => formatKey === format.key);
  if (declared.length === 0) {
    fail("UNSUPPORTED_FORMAT", `The port does not serve ${format.key}.`);
  }
  if (declared.length > 1) {
    fail("INVALID_CAPABILITY", "One capability may serve a reply format.");
  }
  const [capability] = declared;
  if (capability.mime !== "video/mp4") {
    fail("INVALID_CAPABILITY", `${format.key} renders video.`);
  }
  if (capability.compositionKey.trim() !== format.compositionKey) {
    fail(
      "MISSING_CAPABILITY",
      `${format.key} needs the ${format.compositionKey} composition.`,
    );
  }
}

function assertDuration(input: RenderInput, format: ReplyFormat): void {
  if (
    !Number.isSafeInteger(input.durationMs) ||
    input.durationMs < format.minDurationMs ||
    input.durationMs > format.maxDurationMs
  ) {
    const range = `${format.minDurationMs}-${format.maxDurationMs} ms`;
    fail("INVALID_DURATION", `${format.key} renders ${range}.`);
  }
}

function roleOf(role: string): RenderSourceRole {
  if (typeof role !== "string" || !Object.hasOwn(renderSourceRoles, role)) {
    fail(
      "INVALID_ROLE",
      "Source roles are scene, overlay, brand, voiceover or music.",
    );
  }
  return role as RenderSourceRole;
}

function roleRequirement(role: RenderSourceRole, rule: RoleRule): string {
  const range =
    rule.min === rule.max
      ? `exactly ${rule.min}`
      : `${rule.min} to ${rule.max}`;
  return `${range} ${role} source${rule.max === 1 ? "" : "s"}`;
}

/** Every pinned speaker input the mode needs, and nothing it does not. */
function assertPins(
  input: RenderInput,
  format: ReplyFormat,
): readonly RenderSourceInput[] {
  if (!Array.isArray(input.sources)) {
    fail("INVALID_SOURCE", "Reply sources must be a list.");
  }
  const counts = new Map<RenderSourceRole, number>();
  for (const source of input.sources) {
    if (
      !source ||
      typeof source.assetId !== "string" ||
      source.assetId.trim().length === 0
    ) {
      fail("INVALID_SOURCE", "Every reply source requires an asset ID.");
    }
    if (!Number.isSafeInteger(source.version) || source.version < 1) {
      fail(
        "INVALID_VERSION",
        "Every reply source requires a pinned positive version.",
      );
    }
    const role = roleOf(source.role);
    counts.set(role, (counts.get(role) ?? 0) + 1);
  }
  for (const role of roleOrder) {
    const count = counts.get(role) ?? 0;
    const rule = format.roles[role];
    if (!rule) {
      if (count > 0) {
        fail("INVALID_ROLE", `${format.key} carries no ${role} source.`);
      }
      continue;
    }
    if (count < rule.min) {
      fail(
        "MISSING_LAYER",
        `${format.key} requires ${roleRequirement(role, rule)}.`,
      );
    }
    if (count > rule.max) {
      fail(
        "INVALID_ROLE",
        `${format.key} takes ${roleRequirement(role, rule)}.`,
      );
    }
  }
  return input.sources;
}

function assertDialogue(
  input: RenderInput,
  format: ReplyFormat,
  direction: ReplyDirection,
): readonly RenderCaptionInput[] {
  const { captions } = input;
  if (!Array.isArray(captions) || captions.length === 0) {
    fail("INVALID_CAPTION", `${format.key} carries its dialogue as cues.`);
  }
  if (
    !direction ||
    !Array.isArray(direction.speakers) ||
    direction.speakers.length !== captions.length
  ) {
    fail("INVALID_CAPTION", "Reply directions need one speaker per cue.");
  }
  const cues = captions.map((cue): RenderCaptionInput => {
    if (
      !Number.isSafeInteger(cue.startMs) ||
      !Number.isSafeInteger(cue.endMs) ||
      cue.startMs < 0 ||
      cue.endMs <= cue.startMs ||
      cue.endMs > input.durationMs
    ) {
      fail("INVALID_TIMING", "Every reply cue must sit inside the duration.");
    }
    if (typeof cue.text !== "string" || cue.text.trim().length === 0) {
      fail("INVALID_CAPTION", "Every reply cue carries its line.");
    }
    return { startMs: cue.startMs, endMs: cue.endMs, text: cue.text.trim() };
  });
  const { speakers } = direction;
  switch (format.layout) {
    case "two-host-cut":
      assertTwoHostCut(cues, speakers, input.durationMs);
      break;
    case "pinned-reply-card":
      assertReplyCard(cues, speakers, input.durationMs);
      break;
    case "dismissed-question-sticker":
      assertQuestion(cues, speakers, input.durationMs);
      break;
    case "dual-driver-call":
      assertCall(cues, speakers, input.durationMs);
      break;
  }
  assertSticker(format, cues, direction);
  return cues;
}

/** Two hosts alternate turns so both faces carry the episode. */
function assertTwoHostCut(
  cues: readonly RenderCaptionInput[],
  speakers: readonly ReplySpeaker[],
  durationMs: number,
): void {
  if (cues.length < 2) {
    fail("INVALID_CAPTION", "Two podcast hosts need a turn each.");
  }
  assertAlternating(speakers, "Two podcast hosts alternate turns.");
  assertTurns(cues, 0, durationMs, "The podcast");
  assertTurnLength(cues, "Podcast");
}

/** One quoted comment, then a single continuous reply take. */
function assertReplyCard(
  cues: readonly RenderCaptionInput[],
  speakers: readonly ReplySpeaker[],
  durationMs: number,
): void {
  if (cues.length !== 2) {
    fail(
      "INVALID_CAPTION",
      "A comment reply is one quoted comment and one reply take.",
    );
  }
  if (speakers[0] !== "audience" || speakers[1] !== 0) {
    fail("INVALID_CAPTION", "The comment is quoted, then the creator answers.");
  }
  assertTurns(cues, 0, durationMs, "The comment reply");
  assertStickerCue(cues);
  assertTurnLength(cues.slice(1), "Reply");
}

/** One question, then one to three answer segments from the creator. */
function assertQuestion(
  cues: readonly RenderCaptionInput[],
  speakers: readonly ReplySpeaker[],
  durationMs: number,
): void {
  if (cues.length < 2 || cues.length > 4) {
    fail(
      "INVALID_CAPTION",
      "A question takes one sticker and one to three answer segments.",
    );
  }
  if (speakers[0] !== "audience") {
    fail("INVALID_CAPTION", "The question sticker opens the answer.");
  }
  if (speakers.slice(1).some((speaker) => speaker !== 0)) {
    fail("INVALID_CAPTION", "Only the creator answers a follower question.");
  }
  assertTurns(cues, 0, durationMs, "The question answer");
  assertStickerCue(cues);
  assertTurnLength(cues.slice(1), "Answer");
}

/** Two drivers on one call: their lines ping-pong once it connects. */
function assertCall(
  cues: readonly RenderCaptionInput[],
  speakers: readonly ReplySpeaker[],
  durationMs: number,
): void {
  if (cues.length < 4) {
    fail("INVALID_CAPTION", "A car ride call needs two lines per driver.");
  }
  assertAlternating(speakers, "The two drivers alternate lines.");
  assertTurns(cues, connectBeatMs, durationMs, "The car ride call");
  assertTurnLength(cues, "Call");
}

function assertAlternating(
  speakers: readonly ReplySpeaker[],
  message: string,
): void {
  for (const [index, speaker] of speakers.entries()) {
    if (speaker !== index % 2) fail("INVALID_CAPTION", message);
  }
}

/** Cue spans tile the dialogue window without a gap or an early ending. */
function assertTurns(
  cues: readonly RenderCaptionInput[],
  fromMs: number,
  durationMs: number,
  label: string,
): void {
  if (cues[0].startMs !== fromMs) {
    fail("INVALID_TIMING", `${label} opens at ${fromMs} milliseconds.`);
  }
  for (const [index, cue] of cues.entries()) {
    const previous = cues[index - 1];
    if (previous && cue.startMs !== previous.endMs) {
      fail("INVALID_TIMING", `${label} turns follow on without a gap.`);
    }
  }
  if (cues[cues.length - 1].endMs !== durationMs) {
    fail("INVALID_TIMING", `${label} runs to the end of the render.`);
  }
}

function assertTurnLength(
  cues: readonly RenderCaptionInput[],
  label: string,
): void {
  for (const cue of cues) {
    if (cue.endMs - cue.startMs < minTurnMs) {
      fail(
        "INVALID_TIMING",
        `${label} turns last at least ${minTurnMs} milliseconds.`,
      );
    }
  }
}

function assertStickerCue(cues: readonly RenderCaptionInput[]): void {
  const duration = cues[0].endMs - cues[0].startMs;
  if (duration < minStickerMs || duration > maxStickerMs) {
    fail(
      "INVALID_TIMING",
      `A sticker stays readable for ${minStickerMs} to ${maxStickerMs} ms.`,
    );
  }
}

/**
 * The overlay pin carries the viewer sticker. Its text is the opening cue, so
 * the card shows exactly what the cue track holds.
 */
function assertSticker(
  format: ReplyFormat,
  cues: readonly RenderCaptionInput[],
  direction: ReplyDirection,
): void {
  const sticker =
    typeof direction.sticker === "string" ? direction.sticker.trim() : "";
  const carried =
    format.layout === "pinned-reply-card" ||
    format.layout === "dismissed-question-sticker";
  if (!carried) {
    if (direction.sticker !== undefined || sticker.length > 0) {
      fail("INVALID_CAPTION", `${format.key} carries no viewer sticker.`);
    }
    return;
  }
  if (sticker.length === 0) {
    fail("INVALID_CAPTION", `${format.key} requires its sticker text.`);
  }
  if (sticker !== cues[0].text) {
    fail("INVALID_CAPTION", "The sticker text is the opening cue verbatim.");
  }
  const limit =
    format.layout === "pinned-reply-card" ? maxCommentChars : maxQuestionChars;
  if (sticker.length > limit) {
    fail(
      "INVALID_CAPTION",
      `A ${format.key} sticker holds ${limit} characters.`,
    );
  }
  if (
    format.layout === "dismissed-question-sticker" &&
    !sticker.endsWith("?")
  ) {
    fail("INVALID_CAPTION", "A follower's question ends with a question mark.");
  }
}

/** One side of a split call frame: the pair keeps both drivers visible. */
type ReplyPlacement = "left" | "right";

/**
 * Structural additions a scene layer carries to the compositor. The domain
 * contract owns neither, so they travel beside its validated fields.
 */
type SpannedScene = RenderScene & {
  readonly visibleSpans: readonly RenderTiming[];
};
type PlacedScene = RenderScene & { readonly placement: ReplyPlacement };

type FormatTiming = Readonly<{
  /** Turns each podcast host is on screen for, in scene pin order. */
  sceneSpans: readonly (readonly RenderTiming[])[] | undefined;
  /** Split the call frame so the second driver never covers the first. */
  splitCall: boolean;
  /** Output time where a dismissed question sticker leaves the frame. */
  stickerEndMs: number | undefined;
  /** Output time where the brand enters after the call connects. */
  brandStartMs: number | undefined;
  /** Output time where the first on-camera speaker starts talking. */
  dialogueStartMs: number;
}>;

const formatEffects: readonly RenderEffectId[] = [
  "scene-transition",
  "caption-overlay",
];

/** Dialogue-derived layer timing for the approved effect adapter below. */
function timingOf(
  format: ReplyFormat,
  cues: readonly RenderCaptionInput[],
  speakers: readonly ReplySpeaker[],
): FormatTiming {
  const still: FormatTiming = {
    sceneSpans: undefined,
    splitCall: false,
    stickerEndMs: undefined,
    brandStartMs: undefined,
    dialogueStartMs: cues[0].startMs,
  };
  switch (format.layout) {
    case "two-host-cut":
      return { ...still, sceneSpans: turnSpans(cues, speakers) };
    case "pinned-reply-card":
      return { ...still, dialogueStartMs: cues[1].startMs };
    case "dismissed-question-sticker":
      return {
        ...still,
        stickerEndMs: cues[0].endMs,
        dialogueStartMs: cues[1].startMs,
      };
    case "dual-driver-call":
      return { ...still, splitCall: true, brandStartMs: connectBeatMs };
  }
}

/**
 * The turns each host speaks, indexed by speaker. The scene pins speak in turn,
 * so scene 0 carries every turn of speaker 0 and scene 1 the rest of the
 * episode. Every accepted turn lands in exactly one list.
 */
function turnSpans(
  cues: readonly RenderCaptionInput[],
  speakers: readonly ReplySpeaker[],
): readonly (readonly RenderTiming[])[] {
  const hosts: RenderTiming[][] = [[], []];
  for (const [index, cue] of cues.entries()) {
    const speaker = speakers[index];
    if (speaker === 0 || speaker === 1) {
      hosts[speaker].push({ startMs: cue.startMs, endMs: cue.endMs });
    }
  }
  return hosts;
}

/**
 * Retimes only the layers the format owns: the dismissed sticker, the brand
 * after the connect beat and the dialogue track that starts with the first
 * on-camera speaker, and tags the host turns and the call sides the compositor
 * reads. Captions, a music bed, the contract's scene tiling and pinned sources
 * are left exactly as the contract built them, so re-applying the effect is
 * idempotent and the contract still re-validates the result.
 */
function dialogueTiming(timing: FormatTiming): RenderEffectAdapter {
  return {
    effectIds: formatEffects,
    async apply({ timeline }) {
      let scenes = 0;
      const layers = timeline.layers.map((layer) => {
        let index = 0;
        if (layer.kind === "scene" && layer.source.role === "scene") {
          index = scenes;
          scenes += 1;
        }
        return retimeLayer(layer, index, timing, timeline.durationMs);
      });
      return {
        ...timeline,
        layers,
        audio: retimeAudio(timeline.audio, timing, timeline.durationMs),
      };
    },
  };
}

/**
 * The pinned dialogue starts where the first on-camera speaker starts talking,
 * so a connect beat or a quoted sticker stays silent instead of playing speech
 * its cue track has not reached. A music bed still covers the whole render.
 */
function retimeAudio(
  audio: readonly RenderAudioTrack[],
  timing: FormatTiming,
  durationMs: number,
): readonly RenderAudioTrack[] {
  if (timing.dialogueStartMs === 0) return audio;
  return audio.map((track) =>
    track.source.role === "voiceover"
      ? {
          ...track,
          timing: { startMs: timing.dialogueStartMs, endMs: durationMs },
        }
      : track,
  );
}

/**
 * The turns a scene layer is visible for, indexed by scene pin. The contract
 * still tiles the scenes; every turn a host speaks is tagged on that host's
 * layer so the compositor can cut back to them.
 */
function retimeLayer(
  layer: RenderLayer,
  sceneIndex: number,
  timing: FormatTiming,
  durationMs: number,
): RenderLayer {
  if (layer.kind === "caption") return layer;
  const { role } = layer.source;
  if (role === "scene") {
    const visibleSpans = timing.sceneSpans?.[sceneIndex];
    if (visibleSpans) {
      const host: SpannedScene = { ...layer, visibleSpans };
      return host;
    }
    if (timing.splitCall && sceneIndex === 0) {
      const driver: PlacedScene = { ...layer, placement: "left" };
      return driver;
    }
  }
  if (role === "overlay") {
    if (timing.stickerEndMs !== undefined) {
      return { ...layer, timing: { startMs: 0, endMs: timing.stickerEndMs } };
    }
    if (timing.splitCall) {
      const driver: PlacedScene = { ...layer, placement: "right" };
      return driver;
    }
  }
  if (role === "brand" && timing.brandStartMs !== undefined) {
    return {
      ...layer,
      timing: { startMs: timing.brandStartMs, endMs: durationMs },
    };
  }
  return layer;
}

/**
 * Binds the format's timing adapter ahead of the caller's, so a bound adapter
 * still styles the retimed timeline. Only approved effects are declared, and
 * only the capability may authorize them.
 */
function withFormatTiming(port: RenderPort, timing: FormatTiming): RenderPort {
  const own = dialogueTiming(timing);
  const bound = port.effects;
  const boundIds = (bound?.effectIds ?? []).filter((effectId) =>
    approvedRenderEffects.includes(effectId),
  );
  const effectIds: readonly RenderEffectId[] = [
    ...new Set([...own.effectIds, ...boundIds]),
  ];
  return {
    capabilities: () => port.capabilities(),
    resolve: (source) => port.resolve(source),
    compose: (timeline) => port.compose(timeline),
    effects: {
      effectIds,
      async apply({ effectId, timeline }) {
        const retimed = await own.apply({ effectId, timeline });
        if (!bound?.effectIds.includes(effectId)) return retimed;
        return bound.apply({ effectId, timeline: retimed });
      },
    },
  };
}
