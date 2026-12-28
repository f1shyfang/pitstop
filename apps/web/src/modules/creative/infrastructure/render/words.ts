/**
 * Words-over-footage formats (Creative-F04).
 *
 * Four catalog entries share one request shape but not one composition:
 * `wall-of-text` is a still card, `cutting-fruit` lands a punchline over two
 * kitchen shots, `on-a-walk` types one line per beat of a walking selfie and
 * `netflix-documentary` opens on a lower third over an establishing shot.
 *
 * `RenderInput` cannot carry any of that. `renderFormat` therefore takes the
 * caller's authorized footage plan (`WordsFootage`), matches it against the
 * pinned sources in the request, checks the format's duration, role and cue
 * rules, derives the timed type cues from the prompt and only then calls the
 * domain `render` contract, which resolves every pin through the port. A port
 * that serves one of these slugs with another composition, another container
 * or another format's plates is rejected before it resolves anything, so a
 * static draft is never promoted to video. No bytes, storage, provider or
 * process access lives here.
 */

import {
  type RenderCapability,
  type RenderCaptionInput,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderInput,
  type RenderMime,
  type RenderOutput,
  type RenderPort,
  type RenderSourceInput,
  type RenderSourceRole,
  render,
  renderSourceRoles,
} from "../../domain/render-contract";

/** The exact catalog slugs this module composes. */
export const formatKeys = [
  "wall-of-text",
  "cutting-fruit",
  "on-a-walk",
  "netflix-documentary",
] as const;

export type WordsFormatKey = (typeof formatKeys)[number];

/** One ordered shot the caller was authorized to pin for a beat. */
export type WordsFootage = Readonly<{
  beat: string;
  assetId: string;
  version: number;
}>;

/** How a format sets the prompt: casing, line width and line count. */
type TypeRule = Readonly<{
  uppercase: boolean;
  wrapChars: number;
  maxLines: number;
}>;

/** When a format shows its type. Stills rasterize the prompt in the port. */
type CueRule =
  | Readonly<{ kind: "none" }>
  | Readonly<{ kind: "tiled"; type: TypeRule }>
  | Readonly<{ kind: "opening-beat"; type: TypeRule }>
  | Readonly<{
      kind: "punchline";
      startsAtBasisPoints: number;
      type: TypeRule;
    }>;

export type WordsFormatRequirements = Readonly<{
  mime: RenderMime;
  /** Ordered shots; the request pins exactly one scene source per beat. */
  beats: readonly string[];
  minDurationMs: number;
  maxDurationMs: number;
  roles: Readonly<{
    required: readonly RenderSourceRole[];
    allowed: readonly RenderSourceRole[];
  }>;
  cues: CueRule;
}>;

/**
 * The semantics one of these slugs needs beyond `RenderInput`. Callers read it
 * to pin footage and durations; `renderFormat` enforces it.
 */
export const formatRequirements: Readonly<
  Record<WordsFormatKey, WordsFormatRequirements>
> = {
  "wall-of-text": {
    mime: "image/png",
    beats: ["card"],
    minDurationMs: 0,
    maxDurationMs: 0,
    roles: { required: ["scene"], allowed: ["scene", "brand"] },
    cues: { kind: "none" },
  },
  "cutting-fruit": {
    mime: "video/mp4",
    beats: ["hook", "reveal"],
    minDurationMs: 10_000,
    maxDurationMs: 30_000,
    roles: {
      required: ["scene", "music"],
      allowed: ["scene", "overlay", "brand", "music"],
    },
    cues: {
      kind: "punchline",
      startsAtBasisPoints: 5_500,
      type: { uppercase: true, wrapChars: 24, maxLines: 2 },
    },
  },
  "on-a-walk": {
    mime: "video/mp4",
    beats: ["open", "walk", "close"],
    minDurationMs: 15_000,
    maxDurationMs: 60_000,
    roles: {
      required: ["scene", "voiceover"],
      allowed: ["scene", "overlay", "brand", "voiceover", "music"],
    },
    cues: {
      kind: "tiled",
      type: { uppercase: false, wrapChars: 28, maxLines: 2 },
    },
  },
  "netflix-documentary": {
    mime: "video/mp4",
    beats: ["establishing", "interview"],
    minDurationMs: 15_000,
    maxDurationMs: 60_000,
    roles: {
      required: ["scene", "voiceover", "music"],
      allowed: ["scene", "overlay", "brand", "voiceover", "music"],
    },
    cues: {
      kind: "opening-beat",
      type: { uppercase: false, wrapChars: 32, maxLines: 2 },
    },
  },
};

const basisPoints = 10_000;

function fail(code: RenderContractErrorCode, message: string): never {
  throw new RenderContractError(code, message);
}

function wordsFormat(formatKey: string): WordsFormatKey {
  const requested = typeof formatKey === "string" ? formatKey.trim() : "";
  if (!(formatKeys as readonly string[]).includes(requested)) {
    fail(
      "UNSUPPORTED_FORMAT",
      "This format is not a words-over-footage format.",
    );
  }
  return requested as WordsFormatKey;
}

function checkCapability(
  capabilities: readonly RenderCapability[],
  formatKey: WordsFormatKey,
  spec: WordsFormatRequirements,
): void {
  const matches = capabilities.filter(
    (capability) => capability.formatKey === formatKey,
  );
  if (matches.length === 0) {
    fail("UNSUPPORTED_FORMAT", `${formatKey} is not available in this port.`);
  }
  if (matches.length > 1) {
    fail("INVALID_CAPABILITY", "One capability may serve a render format.");
  }
  const [capability] = matches;
  if (capability.mime !== spec.mime) {
    fail(
      "INVALID_CAPABILITY",
      formatKey === "wall-of-text"
        ? "wall-of-text is a still; a static draft is never promoted to video."
        : `${formatKey} renders ${spec.mime}.`,
    );
  }
  const compositionKey =
    typeof capability.compositionKey === "string"
      ? capability.compositionKey.trim()
      : "";
  if (!compositionKey.startsWith(`${formatKey}:`)) {
    fail("INVALID_CAPABILITY", `${formatKey} needs its own composition.`);
  }
}

function checkDuration(
  formatKey: WordsFormatKey,
  spec: WordsFormatRequirements,
  durationMs: number,
): void {
  if (!Number.isSafeInteger(durationMs) || durationMs < 0) {
    fail("INVALID_DURATION", "Render duration must be whole milliseconds.");
  }
  if (durationMs >= spec.minDurationMs && durationMs <= spec.maxDurationMs) {
    return;
  }
  if (spec.mime === "image/png") {
    fail(
      "INVALID_DURATION",
      "wall-of-text is a still; a static draft is never promoted to video.",
    );
  }
  fail(
    "INVALID_DURATION",
    `${formatKey} renders ${spec.minDurationMs} to ${spec.maxDurationMs} ms.`,
  );
}

function checkCaptions(
  formatKey: WordsFormatKey,
  captions: readonly RenderCaptionInput[],
): void {
  if (!Array.isArray(captions) || captions.length > 0) {
    fail(
      "INVALID_CAPTION",
      `${formatKey} owns its timed type; pass no caption cues.`,
    );
  }
}

/**
 * The still card rasterizes the prompt verbatim from a text file, so a NUL byte
 * would cut the type short there. Refuse it before a pin resolves or the port
 * composes, exactly as the contract refuses a prompt that is not text.
 */
function checkLiteralPrompt(
  formatKey: WordsFormatKey,
  spec: WordsFormatRequirements,
  prompt: unknown,
): void {
  if (spec.cues.kind !== "none") return;
  const text = typeof prompt === "string" ? prompt : "";
  if (text.includes("\0")) {
    fail(
      "INVALID_PROMPT",
      `${formatKey} rasterizes its prompt literally; it carries no NUL bytes.`,
    );
  }
}

function checkRoles(
  formatKey: WordsFormatKey,
  spec: WordsFormatRequirements,
  sources: readonly RenderSourceInput[],
): void {
  if (!Array.isArray(sources)) {
    fail("INVALID_SOURCE", "Render sources must be a list.");
  }
  const present = new Set<RenderSourceRole>();
  for (const source of sources) {
    const role = source?.role;
    if (!Object.hasOwn(renderSourceRoles, role as string)) {
      fail(
        "INVALID_ROLE",
        "Source roles are scene, overlay, brand, voiceover or music.",
      );
    }
    present.add(role as RenderSourceRole);
  }
  for (const role of present) {
    if (!spec.roles.allowed.includes(role)) {
      fail("INVALID_ROLE", `${formatKey} carries no ${role} layer.`);
    }
  }
  for (const role of spec.roles.required) {
    if (!present.has(role)) {
      fail("MISSING_LAYER", `${formatKey} needs a ${role} layer.`);
    }
  }
}

/**
 * The footage plan is the caller's authorization: every beat must map to the
 * scene pin at the same position and version, so ordered footage cannot be
 * swapped or served from a superseded version.
 */
function checkFootage(
  formatKey: WordsFormatKey,
  spec: WordsFormatRequirements,
  sources: readonly RenderSourceInput[],
  footage: readonly WordsFootage[],
): void {
  if (!Array.isArray(footage) || footage.length !== spec.beats.length) {
    fail(
      "MISSING_LAYER",
      `${formatKey} pins one shot per beat: ${spec.beats.join(", ")}.`,
    );
  }
  const scenes = sources.filter((source) => source.role === "scene");
  if (scenes.length !== spec.beats.length) {
    fail(
      "MISSING_LAYER",
      `${formatKey} needs ${spec.beats.length} scene sources.`,
    );
  }
  for (const [index, beat] of spec.beats.entries()) {
    const shot = footage[index];
    if (!shot || shot.beat !== beat) {
      fail(
        "INVALID_SOURCE",
        `${formatKey} footage runs ${spec.beats.join(", ")} in that order.`,
      );
    }
    const pinned = scenes[index];
    const sameAsset =
      typeof pinned?.assetId === "string" &&
      typeof shot.assetId === "string" &&
      pinned.assetId.toLowerCase() === shot.assetId.toLowerCase();
    if (!sameAsset) {
      fail(
        "INVALID_SOURCE",
        `${formatKey} footage does not match the pinned ${beat} shot.`,
      );
    }
    if (shot.version !== pinned.version) {
      fail(
        "INVALID_VERSION",
        `${formatKey} footage is pinned to a stale ${beat} version.`,
      );
    }
  }
}

function overflow(rule: TypeRule, formatKey: WordsFormatKey): never {
  return fail(
    "INVALID_CAPTION",
    `${formatKey} sets at most ${rule.maxLines} lines of ${rule.wrapChars} characters.`,
  );
}

/** Wraps every word inside the rule, or refuses a prompt the type cannot hold. */
function layoutLines(
  words: readonly string[],
  rule: TypeRule,
  formatKey: WordsFormatKey,
): string[] {
  const lines: string[] = [];
  let current = "";
  let index = 0;
  while (index < words.length) {
    const word = rule.uppercase ? words[index].toUpperCase() : words[index];
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= rule.wrapChars) {
      current = candidate;
      index += 1;
      continue;
    }
    if (!current) overflow(rule, formatKey);
    lines.push(current);
    current = "";
    if (lines.length === rule.maxLines) overflow(rule, formatKey);
  }
  if (current) lines.push(current);
  return lines;
}

function typeOf(
  words: readonly string[],
  rule: TypeRule,
  formatKey: WordsFormatKey,
): string {
  return layoutLines(words, rule, formatKey).join("\n");
}

function splitWords(prompt: string): string[] {
  return prompt.split(/\s+/).filter((word) => word.length > 0);
}

function groupWords(words: readonly string[], groups: number): string[][] {
  const size = Math.floor(words.length / groups);
  const extra = words.length % groups;
  const grouped: string[][] = [];
  let taken = 0;
  for (let index = 0; index < groups; index += 1) {
    const count = size + (index < extra ? 1 : 0);
    grouped.push(words.slice(taken, taken + count));
    taken += count;
  }
  return grouped;
}

/**
 * The timed type treatment: one punchline over the reveal, one line per walk
 * beat, or a single lower third over the establishing shot.
 */
function formatCues(
  formatKey: WordsFormatKey,
  spec: WordsFormatRequirements,
  input: RenderInput,
): RenderCaptionInput[] {
  const rule = spec.cues;
  if (rule.kind === "none") return [];
  // The prompt is an untrusted request field. A value that is not text carries
  // no type, so it derives no cue and the contract rejects it as INVALID_PROMPT
  // exactly as it does for an empty prompt.
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  const words = splitWords(prompt);
  if (words.length === 0) return [];
  if (rule.kind === "punchline") {
    const startMs = Math.floor(
      (input.durationMs * rule.startsAtBasisPoints) / basisPoints,
    );
    if (startMs < 1 || startMs >= input.durationMs) {
      fail("INVALID_TIMING", `${formatKey} types its line inside the clip.`);
    }
    const text = typeOf(words, rule.type, formatKey);
    return [{ startMs, endMs: input.durationMs, text }];
  }
  if (rule.kind === "opening-beat") {
    const endMs = Math.floor(input.durationMs / spec.beats.length);
    if (endMs < 1) {
      fail("INVALID_TIMING", `${formatKey} types its title inside the clip.`);
    }
    return [{ startMs: 0, endMs, text: typeOf(words, rule.type, formatKey) }];
  }
  const grouped = groupWords(words, spec.beats.length);
  const cues: RenderCaptionInput[] = [];
  for (const [index, group] of grouped.entries()) {
    if (group.length === 0) continue;
    const startMs = Math.floor((index * input.durationMs) / grouped.length);
    const endMs = Math.floor(((index + 1) * input.durationMs) / grouped.length);
    if (endMs <= startMs) {
      fail("INVALID_TIMING", `${formatKey} types each line inside a beat.`);
    }
    cues.push({ startMs, endMs, text: typeOf(group, rule.type, formatKey) });
  }
  return cues;
}

/**
 * Renders one of `formatKeys` from an authorized footage plan. Every format
 * rule and every pin comparison happens before the port is asked to resolve or
 * compose, and the domain contract re-checks resolution drift, effect approval
 * and the composed container on the real returned state.
 */
export async function renderFormat(
  input: RenderInput,
  port: RenderPort,
  footage: readonly WordsFootage[],
): Promise<RenderOutput> {
  const formatKey = wordsFormat(input.formatKey);
  const spec = formatRequirements[formatKey];
  checkCapability(port.capabilities(), formatKey, spec);
  checkDuration(formatKey, spec, input.durationMs);
  checkCaptions(formatKey, input.captions);
  checkLiteralPrompt(formatKey, spec, input.prompt);
  checkRoles(formatKey, spec, input.sources);
  checkFootage(formatKey, spec, input.sources, footage);
  const captions = formatCues(formatKey, spec, input);
  return render({ ...input, formatKey, captions }, port);
}
