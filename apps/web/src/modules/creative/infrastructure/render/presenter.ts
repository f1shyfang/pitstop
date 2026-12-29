import {
  type RenderCapability,
  type RenderCaptionInput,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderEffectId,
  type RenderInput,
  type RenderLayer,
  type RenderOutput,
  type RenderPort,
  type RenderResolvedSource,
  type RenderSourceInput,
  type RenderSourceRole,
  type RenderTimeline,
  type RenderTiming,
  render,
  renderLimits,
  renderSourceRoles,
} from "../../domain/render-contract";

/**
 * On-camera presenter formats (Creative-F05).
 *
 * These four catalogue slugs share one bounded shape: a person composited over
 * footage, one narration track and an optional brand mark. The shared contract
 * in `domain/render-contract` owns request validation, pinned resolution and
 * layer ordering; this module owns the format semantics the contract cannot
 * express, and it owns them per slug:
 *
 * - `street-interview` separates the interviewer from the response: the
 *   interviewer overlay answers first, then the respondent footage alone.
 * - `notes-green-screen` reveals the notes card only after a presenter-only
 *   lead, and its script notes divide the reveal into one beat each. The card
 *   is an image, so the note text reaches the picture as one caption cue per
 *   beat, wrapped to the caption line width; nothing shows a note in the lead
 *   or the tail.
 * - `speaking-hook` stops narration at the hook cut so the demo runs silent,
 *   and starts the demo at that cut so its opening steps play on screen.
 * - `talking-head-green-screen` keeps the demo as the background and insets the
 *   avatar for the closing span.
 *
 * The contract orders pins. The format places the presenter, demo scenes,
 * narration and script cues. `renderFormat` validates the policy,
 * then calls the domain `render` with a port that re-times the composed
 * timeline to that policy. Nothing here resolves storage, opens a socket or
 * encodes media, and no effect is applied that the contract did not approve.
 */

export const formatKeys = [
  "street-interview",
  "notes-green-screen",
  "speaking-hook",
  "talking-head-green-screen",
] as const;

export type PresenterFormatKey = (typeof formatKeys)[number];

/**
 * The format semantics `RenderInput` cannot carry. A direction must name the
 * same format as the request, and every window is whole output milliseconds.
 */
export type PresenterDirection =
  | Readonly<{
      formatKey: "street-interview";
      /** Half-open span where the interviewer answers over the respondent. */
      questionMs: number;
    }>
  | Readonly<{
      formatKey: "notes-green-screen";
      /** Script notes in reading order; each note holds one beat on screen. */
      notes: readonly string[];
      /** Presenter-only lead before and after the notes card is revealed. */
      leadMs: number;
    }>
  | Readonly<{
      formatKey: "speaking-hook";
      /**
       * Half-open span where the speaker says the hook and narration plays.
       * The demo scenes tile the rest, so their playback starts at its end.
       */
      hookMs: number;
    }>
  | Readonly<{
      formatKey: "talking-head-green-screen";
      /** Half-open closing span where the avatar is inset over the demo. */
      insetMs: number;
    }>;

const formatEffects: readonly RenderEffectId[] = [
  "caption-overlay",
  "scene-transition",
];

/** The one composition each slug is pinned to. A port declares exactly these. */
export const formatCapabilities: readonly RenderCapability[] = [
  {
    formatKey: "street-interview",
    compositionKey: "street-interview:interviewer+respondent",
    mime: "video/mp4",
    effectIds: formatEffects,
  },
  {
    formatKey: "notes-green-screen",
    compositionKey: "notes-green-screen:presenter+notes-beats",
    mime: "video/mp4",
    effectIds: formatEffects,
  },
  {
    formatKey: "speaking-hook",
    compositionKey: "speaking-hook:hook+silent-demo",
    mime: "video/mp4",
    effectIds: formatEffects,
  },
  {
    formatKey: "talking-head-green-screen",
    compositionKey: "talking-head-green-screen:demo+avatar-tail",
    mime: "video/mp4",
    effectIds: formatEffects,
  },
];

/** The pinned capability for one slug; the list above always contains it. */
function expectedCapability(formatKey: PresenterFormatKey): RenderCapability {
  for (const capability of formatCapabilities) {
    if (capability.formatKey === formatKey) return capability;
  }
  throw new RenderContractError(
    "INVALID_CAPABILITY",
    "This presenter format has no composition.",
  );
}

/** Every format keeps at least a second on each side of its own cut. */
const minBeatMs = 1_000;
const minNoteBeatMs = 100;
const maxNotes = 20;
const maxNoteChars = 200;
const requiredRoles: Record<PresenterFormatKey, string> = {
  "street-interview":
    "A street interview needs one interviewer overlay, a respondent scene and one voiceover.",
  "notes-green-screen":
    "A notes green screen needs one presenter scene, one notes overlay and one voiceover.",
  "speaking-hook":
    "A speaking hook needs one speaker overlay, a demo scene and one voiceover.",
  "talking-head-green-screen":
    "A talking-head green screen needs one demo scene, one avatar overlay and one voiceover.",
};

/** Where this format puts the person, the narration and its caption cuts. */
type PresenterPolicy = Readonly<{
  person: RenderTiming;
  narration: RenderTiming;
  /** Output-time cuts a caption cue may not straddle. */
  cuts: readonly number[];
  /** Cue text the format shows itself, in reading order; usually empty. */
  cues: readonly PresenterCue[];
  /** Scene pins tile this window instead of the whole output; unset elsewhere. */
  demoFromMs?: number;
}>;

/** One caption cue a presenter format supplies, pinned to one beat. */
type PresenterCue = Readonly<{ timing: RenderTiming; text: string }>;

function fail(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

function presenterKey(formatKey: string): PresenterFormatKey {
  const key = typeof formatKey === "string" ? formatKey.trim() : "";
  const match = formatKeys.find((candidate) => candidate === key);
  if (!match) {
    fail("UNSUPPORTED_FORMAT", "This presenter format is not available.");
  }
  return match;
}

function assertDuration(durationMs: number): void {
  if (
    !Number.isSafeInteger(durationMs) ||
    durationMs < renderLimits.minVideoDurationMs ||
    durationMs > renderLimits.maxVideoDurationMs
  ) {
    fail(
      "INVALID_DURATION",
      "Presenter renders last 1,000 to 60,000 milliseconds.",
    );
  }
}

function assertPortCapability(
  port: RenderPort,
  formatKey: PresenterFormatKey,
): void {
  const expected = expectedCapability(formatKey);
  const declared = port
    .capabilities()
    .filter((capability) => capability.formatKey === formatKey);
  if (declared.length === 0) {
    fail("UNSUPPORTED_FORMAT", "This render format is not available.");
  }
  if (declared.length > 1) {
    fail("INVALID_CAPABILITY", "One capability may serve a presenter format.");
  }
  const [capability] = declared;
  if (
    typeof capability.compositionKey !== "string" ||
    capability.compositionKey.trim() !== expected.compositionKey ||
    capability.mime !== expected.mime
  ) {
    fail(
      "INVALID_CAPABILITY",
      "This port is not approved for this presenter composition.",
    );
  }
}

type RoleCounts = Record<RenderSourceRole, number>;

function roleCounts(sources: readonly RenderSourceInput[]): RoleCounts {
  const counts: RoleCounts = {
    scene: 0,
    overlay: 0,
    brand: 0,
    voiceover: 0,
    music: 0,
  };
  for (const source of sources) {
    const role = source?.role;
    if (typeof role === "string" && Object.hasOwn(renderSourceRoles, role)) {
      counts[role as RenderSourceRole] += 1;
    }
  }
  return counts;
}

function assertSources(
  formatKey: PresenterFormatKey,
  sources: readonly RenderSourceInput[],
): void {
  if (!Array.isArray(sources)) {
    fail("INVALID_SOURCE", "Presenter sources must be a list.");
  }
  const counts = roleCounts(sources);
  if (counts.scene < 1 || counts.overlay !== 1 || counts.voiceover !== 1) {
    fail("INVALID_ROLE", requiredRoles[formatKey]);
  }
  if (formatKey === "notes-green-screen" && counts.scene !== 1) {
    fail("INVALID_ROLE", "The notes presenter is one continuous scene.");
  }
}

function assertScriptNotes(notes: readonly string[]): void {
  if (!Array.isArray(notes) || notes.length < 1 || notes.length > maxNotes) {
    fail("INVALID_PROMPT", `A notes script needs 1 to ${maxNotes} lines.`);
  }
  for (const note of notes) {
    const text = typeof note === "string" ? note.trim() : "";
    if (text.length < 1 || text.length > maxNoteChars || text.includes("\0")) {
      fail(
        "INVALID_PROMPT",
        `Every script note needs 1 to ${maxNoteChars} characters.`,
      );
    }
  }
}

// Allow 17 em at 36px on the 720px canvas. Use conservative widths for
// ordinary prose and leave room for wider symbols. Prefer word boundaries,
// falling back to a grapheme boundary for an unbroken token.
function wrapNote(text: string): string {
  const segments = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const chars = Array.from(
    segments.segment(noteWords(text)),
    (part) => part.segment,
  );
  const lines: string[] = [];
  let start = 0;
  while (start < chars.length) {
    let end = start;
    let space = -1;
    let width = 0;
    while (end < chars.length) {
      const char = chars[end];
      if (char === " ") space = end;
      for (const point of char) {
        if (/\p{Mark}/u.test(point)) continue;
        width += point === " " ? 0.35 : /[a-ln-vx-z0-9]/.test(point) ? 0.67 : 1;
      }
      if (width > 17) break;
      end++;
    }
    if (end === start)
      fail("INVALID_PROMPT", "A script character exceeds the note width.");
    if (end < chars.length && space > start) end = space;
    lines.push(chars.slice(start, end).join(""));
    start = end + Number(chars[end] === " ");
  }
  return lines.join("\n");
}

function policyFor(
  direction: PresenterDirection,
  durationMs: number,
): PresenterPolicy {
  if (!direction || typeof direction !== "object") {
    fail("INVALID_CAPABILITY", "Presenter direction is required.");
  }
  const whole: RenderTiming = { startMs: 0, endMs: durationMs };
  switch (direction.formatKey) {
    case "street-interview": {
      const { questionMs } = direction;
      if (
        !Number.isSafeInteger(questionMs) ||
        questionMs < minBeatMs ||
        questionMs > durationMs - minBeatMs
      ) {
        fail(
          "INVALID_DURATION",
          "The interviewer needs 1,000 milliseconds and the response the rest.",
        );
      }
      return {
        person: { startMs: 0, endMs: questionMs },
        narration: whole,
        cuts: [questionMs],
        cues: [],
      };
    }
    case "notes-green-screen": {
      const { notes, leadMs } = direction;
      assertScriptNotes(notes);
      if (
        !Number.isSafeInteger(leadMs) ||
        leadMs < 0 ||
        leadMs > Math.floor(durationMs / 3)
      ) {
        fail(
          "INVALID_DURATION",
          "The presenter lead is at most a third of the render.",
        );
      }
      const span = durationMs - 2 * leadMs;
      if (span < notes.length * minNoteBeatMs) {
        fail(
          "INVALID_DURATION",
          `Every script note needs ${minNoteBeatMs} milliseconds on screen.`,
        );
      }
      const edges = [
        ...notes.map(
          (_, index) => leadMs + Math.round((index * span) / notes.length),
        ),
        durationMs - leadMs,
      ];
      const beats: PresenterCue[] = notes.map((note, index) => ({
        timing: { startMs: edges[index], endMs: edges[index + 1] },
        text: note.trim(),
      }));
      return {
        person: { startMs: leadMs, endMs: durationMs - leadMs },
        narration: whole,
        cuts: edges,
        cues: beats,
      };
    }
    case "speaking-hook": {
      const { hookMs } = direction;
      if (
        !Number.isSafeInteger(hookMs) ||
        hookMs < minBeatMs ||
        hookMs > durationMs - minBeatMs
      ) {
        fail(
          "INVALID_DURATION",
          "The hook needs 1,000 milliseconds and the demo the rest.",
        );
      }
      return {
        person: { startMs: 0, endMs: hookMs },
        narration: { startMs: 0, endMs: hookMs },
        cuts: [hookMs],
        cues: [],
        demoFromMs: hookMs,
      };
    }
    case "talking-head-green-screen": {
      const { insetMs } = direction;
      if (
        !Number.isSafeInteger(insetMs) ||
        insetMs < minBeatMs ||
        insetMs > Math.floor(durationMs / 2)
      ) {
        fail(
          "INVALID_DURATION",
          "The avatar tail needs 1,000 milliseconds and at most half the render.",
        );
      }
      const startMs = durationMs - insetMs;
      return {
        person: { startMs, endMs: durationMs },
        narration: whole,
        cuts: [startMs],
        cues: [],
      };
    }
    default:
      return fail(
        "UNSUPPORTED_FORMAT",
        "This presenter format is not available.",
      );
  }
}

/** A cue displayed across a cut would show the old layer past it. */
function straddlesCut(timing: RenderTiming, cuts: readonly number[]): boolean {
  return cuts.some((cut) => timing.startMs < cut && cut < timing.endMs);
}

function assertCuts(
  captions: readonly RenderCaptionInput[],
  cuts: readonly number[],
): void {
  if (!Array.isArray(captions)) return;
  for (const caption of captions) {
    if (
      !caption ||
      !Number.isSafeInteger(caption.startMs) ||
      !Number.isSafeInteger(caption.endMs)
    ) {
      continue;
    }
    if (straddlesCut(caption, cuts)) {
      fail(
        "INVALID_CAPTION",
        "A caption cue may not straddle a presenter cut.",
      );
    }
  }
}

/** Compares note text by its words, so the line breaks a wrap adds are equal. */
function noteWords(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Whether an authored cue already shows the note its beat carries. */
function matchesPresentedCue(
  cues: readonly PresenterCue[],
  caption: RenderCaptionInput,
): boolean {
  const text = typeof caption.text === "string" ? noteWords(caption.text) : "";
  return cues.some(
    (cue) =>
      cue.timing.startMs === caption.startMs &&
      cue.timing.endMs === caption.endMs &&
      noteWords(cue.text) === text,
  );
}

/**
 * A script note can only reach the picture as cue text over the notes card, so
 * the format places one cue per note across the reveal and hands the contract a
 * cue list that already holds them. Authored cues keep their place in the lead
 * and tail, an authored cue that repeats a note is not shown twice however the
 * note wraps, and an authored cue that would compete with a note over the card
 * is rejected rather than guessed at.
 */
function withPresentedCues(
  captions: readonly RenderCaptionInput[],
  cues: readonly PresenterCue[],
): readonly RenderCaptionInput[] {
  if (cues.length === 0 || !Array.isArray(captions)) return captions;
  const revealFromMs = cues[0].timing.startMs;
  const revealToMs = cues[cues.length - 1].timing.endMs;
  const supplied: RenderCaptionInput[] = cues.map(({ timing, text }) => ({
    startMs: timing.startMs,
    endMs: timing.endMs,
    text: wrapNote(text),
  }));
  const merged: RenderCaptionInput[] = [];
  let placed = false;
  const placeSupplied = () => {
    if (placed) return;
    merged.push(...supplied);
    placed = true;
  };
  for (const caption of captions) {
    if (
      !caption ||
      !Number.isSafeInteger(caption.startMs) ||
      !Number.isSafeInteger(caption.endMs)
    ) {
      // A malformed cue is the contract's to reject, in its own words.
      merged.push(caption);
      continue;
    }
    if (caption.endMs <= revealFromMs) {
      merged.push(caption);
      continue;
    }
    placeSupplied();
    if (caption.startMs >= revealToMs) {
      merged.push(caption);
      continue;
    }
    if (matchesPresentedCue(cues, caption)) continue;
    fail(
      "INVALID_CAPTION",
      "A caption cue over the notes card must match a script note.",
    );
  }
  placeSupplied();
  return merged;
}

function sameSource(a: RenderResolvedSource, b: RenderResolvedSource) {
  return (
    a.assetId === b.assetId &&
    a.version === b.version &&
    a.role === b.role &&
    a.mime === b.mime &&
    a.byteLength === b.byteLength
  );
}

/**
 * The contract validated the timeline it built; this re-checks the re-timed one
 * so a policy preserves the selected pins and no cue that
 * reaches composition can cross a cut the request was checked against.
 */
function assertPresentTiming(
  before: RenderTimeline,
  after: RenderTimeline,
  cuts: readonly number[],
): void {
  const fits = (timing: RenderTiming) =>
    Number.isSafeInteger(timing.startMs) &&
    Number.isSafeInteger(timing.endMs) &&
    timing.startMs >= 0 &&
    timing.endMs > timing.startMs &&
    timing.endMs <= after.durationMs;

  if (
    before.formatKey !== after.formatKey ||
    before.compositionKey !== after.compositionKey ||
    before.mime !== after.mime ||
    before.durationMs !== after.durationMs ||
    before.layers.length !== after.layers.length ||
    before.audio.length !== after.audio.length
  ) {
    fail("INVALID_TIMING", "Presenter timing cannot change the timeline.");
  }

  for (const [index, layer] of after.layers.entries()) {
    const original = before.layers[index];
    if (layer.layer !== index || !fits(layer.timing)) {
      fail("INVALID_TIMING", "Presenter timing must stay inside the render.");
    }
    if (layer.kind === "caption") {
      if (original.kind !== "caption" || layer.text !== original.text) {
        fail("INVALID_TIMING", "Presenter timing cannot rewrite a caption.");
      }
      // The request was checked eagerly, but a caller that keeps editing its
      // cue list, or an approved effect that moves a cue, can cross a cut.
      if (straddlesCut(layer.timing, cuts)) {
        fail(
          "INVALID_CAPTION",
          "A caption cue may not straddle a presenter cut.",
        );
      }
      continue;
    }
    if (
      original.kind !== "scene" ||
      original.source.role !== layer.source.role ||
      !sameSource(layer.source, original.source)
    ) {
      fail("UNRESOLVED_SOURCE", "Presenter timing cannot substitute a source.");
    }
  }

  for (const [index, track] of after.audio.entries()) {
    const original = before.audio[index];
    if (track.track !== index || !fits(track.timing)) {
      fail("INVALID_TIMING", "Presenter timing must stay inside the render.");
    }
    if (
      track.gainDb !== original.gainDb ||
      track.source.role !== original.source.role ||
      !sameSource(track.source, original.source)
    ) {
      fail("UNRESOLVED_SOURCE", "Presenter timing cannot change the audio.");
    }
  }
}

/**
 * The contract tiles scene pins evenly across the whole output, so a demo
 * behind a speaking hook would spend its opening steps hidden and could be
 * frozen on its last frame before anyone sees it. The demo slides to the cut:
 * the same pins keep their order, tile the remaining window without a gap, and
 * start their own playback clock the moment they first appear. Overlay, brand
 * and audio layers keep the windows the format gave them.
 */
function tileDemo(
  layers: readonly RenderLayer[],
  fromMs: number,
  durationMs: number,
): readonly RenderLayer[] {
  const count = layers.filter(
    (layer) => layer.kind === "scene" && layer.source.role === "scene",
  ).length;
  if (count === 0) return layers;
  const span = durationMs - fromMs;
  if (span < count) {
    fail("INVALID_DURATION", "The demo needs room after the hook.");
  }
  let index = 0;
  return layers.map((layer) => {
    if (layer.kind !== "scene" || layer.source.role !== "scene") return layer;
    const startMs = fromMs + Math.floor((index * span) / count);
    const endMs = fromMs + Math.floor(((index + 1) * span) / count);
    index += 1;
    return { ...layer, timing: { startMs, endMs } };
  });
}

function retime(
  timeline: RenderTimeline,
  policy: PresenterPolicy,
): RenderTimeline {
  const placed = timeline.layers.map((layer) =>
    layer.kind === "scene" && layer.source.role === "overlay"
      ? {
          ...layer,
          timing: policy.person,
          ...(timeline.formatKey === "talking-head-green-screen"
            ? { placement: "bottom-right" as const }
            : {}),
        }
      : layer,
  );
  const layers =
    policy.demoFromMs === undefined
      ? placed
      : tileDemo(placed, policy.demoFromMs, timeline.durationMs);
  const audio = timeline.audio.map((track) =>
    track.source.role === "voiceover"
      ? { ...track, timing: policy.narration }
      : track,
  );
  const retimed: RenderTimeline = { ...timeline, layers, audio };
  assertPresentTiming(timeline, retimed, policy.cuts);
  // Check the actual post-effect note cues, including order and timing.
  // A valid user caption can occur before or after the reveal only.
  if (policy.cues.length) {
    let index = 0;
    for (const layer of layers) {
      if (
        layer.kind !== "caption" ||
        layer.timing.endMs <= policy.person.startMs ||
        layer.timing.startMs >= policy.person.endMs
      )
        continue;
      const expected = policy.cues[index++];
      if (
        !expected ||
        layer.timing.startMs !== expected.timing.startMs ||
        layer.timing.endMs !== expected.timing.endMs ||
        layer.text !== wrapNote(expected.text)
      ) {
        fail("INVALID_CAPTION", "The notes reveal must preserve the script.");
      }
    }
    if (index !== policy.cues.length)
      fail("INVALID_CAPTION", "The notes reveal lost a script cue.");
  }
  return retimed;
}

function presenterPort(
  port: RenderPort,
  policy: PresenterPolicy,
  demo: boolean,
): RenderPort {
  return {
    capabilities: () => port.capabilities(),
    async resolve(source) {
      const resolved = await port.resolve(source);
      // The catalogue promises "a demo video" for the two demo formats.
      if (
        demo &&
        source.role === "scene" &&
        typeof resolved?.mime === "string" &&
        resolved.mime !== "video/mp4"
      ) {
        fail("INVALID_SOURCE", "This format needs a demo video.");
      }
      return resolved;
    },
    compose: (timeline) => port.compose(retime(timeline, policy)),
    effects: port.effects,
  };
}

/**
 * Validates one presenter slug against its direction and role requirements,
 * then renders it through the shared contract. The port still resolves every
 * pinned version and composes every byte; the format policy only decides where
 * the person, the narration and the caption cuts fall, and which cues the
 * format shows itself. Format rejections happen before the port resolves a pin
 * or runs an approved effect.
 */
export async function renderFormat(
  input: RenderInput,
  port: RenderPort,
  direction: PresenterDirection,
): Promise<RenderOutput> {
  const formatKey = presenterKey(input.formatKey);
  if (direction?.formatKey !== formatKey) {
    fail("INVALID_CAPABILITY", "The direction must match the render format.");
  }
  assertPortCapability(port, formatKey);
  assertDuration(input.durationMs);
  assertSources(formatKey, input.sources);
  const policy = policyFor(direction, input.durationMs);
  assertCuts(input.captions, policy.cuts);
  const captions = withPresentedCues(input.captions, policy.cues);
  const demo =
    formatKey === "speaking-hook" || formatKey === "talking-head-green-screen";
  return render(
    { ...input, formatKey, captions },
    presenterPort(port, policy, demo),
  );
}
