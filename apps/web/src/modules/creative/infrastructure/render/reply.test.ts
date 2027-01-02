import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  type RenderCapability,
  RenderContractError,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderLayer,
  type RenderPort,
  type RenderSource,
  type RenderSourceMime,
  type RenderSourceRole,
  type RenderTimeline,
  type RenderTiming,
  renderSourceRoles,
} from "../../domain/render-contract";
import { createLocalRenderPort, type LocalRenderSource } from "./compositor";
import {
  formatCompositions,
  formatKeys,
  type ReplyDirection,
  renderFormat,
} from "./reply";

const asset = (id: number) =>
  `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`;

type Pin = Readonly<{ id: number; role: RenderSourceRole }>;

type Line = Readonly<{ startMs: number; endMs: number; text: string }>;

function pin(id: number, role: RenderSourceRole, version = 4) {
  return { assetId: asset(id), version, role };
}

function request(
  formatKey: (typeof formatKeys)[number],
  durationMs: number,
  sources: readonly Pin[],
  captions: readonly Line[],
): RenderInput {
  return {
    formatKey,
    prompt: "Two hosts work through the launch.",
    durationMs,
    sources: sources.map(({ id, role }) => pin(id, role)),
    captions,
  };
}

function extraPin(pins: readonly Pin[], entry: Pin): Pin[] {
  return [...pins, entry];
}

function capability(formatKey: (typeof formatKeys)[number]): RenderCapability {
  return {
    formatKey,
    compositionKey: formatCompositions[formatKey],
    mime: "video/mp4",
    effectIds: ["caption-overlay", "scene-transition"],
  };
}

function capabilities(): readonly RenderCapability[] {
  return formatKeys.map((formatKey) => capability(formatKey));
}

type PortOptions = Readonly<{
  capabilities?: readonly RenderCapability[];
  /** Resolve a version the request did not pin. */
  driftVersion?: boolean;
  /** Refuse one role, as a port without that pin would. */
  missingRole?: RenderSourceRole;
  effects?: RenderEffectAdapter;
}>;

type Recording = Readonly<{
  port: RenderPort;
  resolved: RenderSource[];
  timelines: RenderTimeline[];
}>;

function recordingPort(options: PortOptions = {}): Recording {
  const resolved: RenderSource[] = [];
  const timelines: RenderTimeline[] = [];
  const declared = options.capabilities ?? capabilities();
  const port: RenderPort = {
    capabilities: () => declared,
    async resolve(source) {
      resolved.push(source);
      if (options.missingRole === source.role) {
        throw new RenderContractError("UNRESOLVED_SOURCE", "No pinned bytes.");
      }
      const mime: RenderSourceMime =
        renderSourceRoles[source.role] === "audio" ? "audio/wav" : "image/png";
      return {
        assetId: source.assetId,
        version: options.driftVersion ? source.version + 1 : source.version,
        role: source.role,
        mime,
        byteLength: 2048,
      };
    },
    async compose(timeline) {
      timelines.push(timeline);
      return { bytes: new Uint8Array([9, 8, 7]), mime: "video/mp4" };
    },
    ...(options.effects ? { effects: options.effects } : {}),
  };
  return { port, resolved, timelines };
}

function spans(timeline: RenderTimeline) {
  return timeline.layers.map((layer) => [
    layer.kind === "caption" ? `caption:${layer.text}` : layer.source.role,
    layer.timing.startMs,
    layer.timing.endMs,
  ]);
}

/**
 * The turns a scene layer stays visible for and the side it takes. The reply
 * formats add both beside the contract's layer fields, so the same composed
 * layer is read here as those contract fields plus the additions.
 */
type LayerMetadata = Readonly<{
  kind: RenderLayer["kind"];
  timing: RenderTiming;
  source?: Readonly<{ role: RenderSourceRole }>;
  visibleSpans?: readonly RenderTiming[];
  placement?: "left" | "right";
}>;

function metadata(timeline: RenderTimeline): readonly LayerMetadata[] {
  return timeline.layers;
}

/** Visible turns per visual layer, in composition order. */
function turns(timeline: RenderTimeline) {
  return metadata(timeline)
    .filter((layer) => layer.kind === "scene")
    .map((layer) => [
      layer.source?.role,
      layer.timing.startMs,
      layer.timing.endMs,
      layer.visibleSpans?.map(({ startMs, endMs }) => [startMs, endMs]) ?? null,
    ]);
}

/** Side each visual layer takes, in composition order. */
function placements(timeline: RenderTimeline) {
  return metadata(timeline)
    .filter((layer) => layer.kind === "scene")
    .map((layer) => [layer.source?.role, layer.placement ?? null]);
}

function tracks(timeline: RenderTimeline) {
  return timeline.audio.map((track) => [
    track.source.role,
    track.gainDb,
    track.timing.startMs,
    track.timing.endMs,
  ]);
}

const podcastCaptions: Line[] = [
  { startMs: 0, endMs: 1_000, text: "So this is the whole product?" },
  { startMs: 1_000, endMs: 2_000, text: "It is, and it ships today." },
  { startMs: 2_000, endMs: 3_000, text: "That is a lot of pressure." },
  { startMs: 3_000, endMs: 4_000, text: "Deadpan is the whole bit." },
];
const podcastPins: Pin[] = [
  { id: 1, role: "scene" },
  { id: 2, role: "scene" },
  { id: 3, role: "voiceover" },
  { id: 4, role: "music" },
];
const podcastDirection: ReplyDirection = { speakers: [0, 1, 0, 1] };

/** One speaker and their take, with no sticker and no bed. */
const speakerPins: Pin[] = [
  { id: 1, role: "scene" },
  { id: 3, role: "voiceover" },
];

const deadAirCaptions: Line[] = [
  podcastCaptions[0],
  podcastCaptions[1],
  { startMs: 2_100, endMs: 3_000, text: "That is a lot of pressure." },
  { startMs: 3_000, endMs: 4_000, text: "Deadpan is the whole bit." },
];

const commentText = "Tell me this is not another AI wrapper.";
const commentCaptions: Line[] = [
  { startMs: 0, endMs: 1_200, text: commentText },
  { startMs: 1_200, endMs: 3_000, text: "It is not. Here is the funnel." },
];
const commentDirection: ReplyDirection = {
  speakers: ["audience", 0],
  sticker: commentText,
};
const cardPins: Pin[] = [
  { id: 1, role: "scene" },
  { id: 2, role: "overlay" },
  { id: 3, role: "voiceover" },
];

const twoTakeCaptions: Line[] = [
  commentCaptions[0],
  { startMs: 1_200, endMs: 2_000, text: "It is not." },
  { startMs: 2_000, endMs: 3_000, text: "Here is the funnel." },
];

const shortCardCaptions: Line[] = [
  { startMs: 0, endMs: 600, text: commentText },
  { startMs: 600, endMs: 3_000, text: "It is not. Here is the funnel." },
];

const questionText = "How long does setup take?";
const questionCaptions: Line[] = [
  { startMs: 0, endMs: 1_200, text: questionText },
  { startMs: 1_200, endMs: 2_000, text: "About four minutes." },
  { startMs: 2_000, endMs: 3_000, text: "Then it is live." },
];
const questionDirection: ReplyDirection = {
  speakers: ["audience", 0, 0],
  sticker: questionText,
};

const unpunctuatedCaptions: Line[] = [
  { startMs: 0, endMs: 1_200, text: "How long does setup take" },
  { startMs: 1_200, endMs: 3_000, text: "About four minutes." },
];

const clippedAnswerCaptions: Line[] = [
  { startMs: 0, endMs: 1_200, text: questionText },
  { startMs: 1_200, endMs: 1_300, text: "Yes." },
  { startMs: 1_300, endMs: 2_500, text: "Then it is live." },
];

const carCaptions: Line[] = [
  { startMs: 400, endMs: 1_000, text: "Can you hear me?" },
  { startMs: 1_000, endMs: 1_600, text: "Loud and clear." },
  { startMs: 1_600, endMs: 2_100, text: "I fixed the funnel." },
  { startMs: 2_100, endMs: 2_600, text: "On a drive?" },
];
const carPins: Pin[] = [
  { id: 1, role: "scene" },
  { id: 2, role: "overlay" },
  { id: 3, role: "brand" },
  { id: 4, role: "voiceover" },
];
const carDirection: ReplyDirection = { speakers: [0, 1, 0, 1] };

const midSentenceCaptions: Line[] = [
  { startMs: 0, endMs: 1_000, text: "Can you hear me?" },
  carCaptions[1],
  carCaptions[2],
  carCaptions[3],
];

describe("reply format renders", () => {
  it("hands every podcast turn back to the host who speaks", async () => {
    const recording = recordingPort();
    const output = await renderFormat(
      request("baby-podcast", 4_000, podcastPins, podcastCaptions),
      recording.port,
      podcastDirection,
    );
    expect(output.mime).toBe("video/mp4");
    expect([...output.bytes]).toEqual([9, 8, 7]);
    expect(
      recording.resolved.map(({ role, assetId }) => [role, assetId]),
    ).toEqual([
      ["scene", asset(1)],
      ["scene", asset(2)],
      ["voiceover", asset(3)],
      ["music", asset(4)],
    ]);
    const [timeline] = recording.timelines;
    expect(timeline.compositionKey).toBe(formatCompositions["baby-podcast"]);
    // The contract still tiles the two scene pins; the turns each host speaks
    // ride along so the compositor can cut back and forth.
    expect(turns(timeline)).toEqual([
      [
        "scene",
        0,
        2_000,
        [
          [0, 1_000],
          [2_000, 3_000],
        ],
      ],
      [
        "scene",
        2_000,
        4_000,
        [
          [1_000, 2_000],
          [3_000, 4_000],
        ],
      ],
    ]);
    expect(spans(timeline)).toEqual([
      ["scene", 0, 2_000],
      ["scene", 2_000, 4_000],
      ["caption:So this is the whole product?", 0, 1_000],
      ["caption:It is, and it ships today.", 1_000, 2_000],
      ["caption:That is a lot of pressure.", 2_000, 3_000],
      ["caption:Deadpan is the whole bit.", 3_000, 4_000],
    ]);
    expect(tracks(timeline)).toEqual([
      ["voiceover", 0, 0, 4_000],
      ["music", -12, 0, 4_000],
    ]);
  });

  it("carries every accepted podcast turn of an odd dialogue", async () => {
    // Host 0 opens, host 1 answers and host 0 lands the episode.
    const captions: Line[] = [
      podcastCaptions[0],
      podcastCaptions[1],
      { startMs: 2_000, endMs: 4_000, text: podcastCaptions[2].text },
    ];
    const recording = recordingPort();
    await renderFormat(
      request("baby-podcast", 4_000, podcastPins, captions),
      recording.port,
      { speakers: [0, 1, 0] },
    );
    const [timeline] = recording.timelines;
    expect(turns(timeline)).toEqual([
      [
        "scene",
        0,
        2_000,
        [
          [0, 1_000],
          [2_000, 4_000],
        ],
      ],
      ["scene", 2_000, 4_000, [[1_000, 2_000]]],
    ]);
    expect(tracks(timeline)).toEqual([
      ["voiceover", 0, 0, 4_000],
      ["music", -12, 0, 4_000],
    ]);
  });

  it("keeps the reply card up for the creator take", async () => {
    const recording = recordingPort();
    await renderFormat(
      request(
        "comment-reply",
        3_000,
        extraPin(cardPins, { id: 4, role: "music" }),
        commentCaptions,
      ),
      recording.port,
      commentDirection,
    );
    const [timeline] = recording.timelines;
    expect(timeline.compositionKey).toBe(formatCompositions["comment-reply"]);
    expect(spans(timeline)).toEqual([
      ["scene", 0, 3_000],
      ["overlay", 0, 3_000],
      ["caption:Tell me this is not another AI wrapper.", 0, 1_200],
      ["caption:It is not. Here is the funnel.", 1_200, 3_000],
    ]);
    // The quoted comment is never spoken, so the take starts with the answer
    // while the music bed still covers the sticker.
    expect(tracks(timeline)).toEqual([
      ["voiceover", 0, 1_200, 3_000],
      ["music", -12, 0, 3_000],
    ]);
  });

  it("clears the question sticker as the answer starts", async () => {
    const recording = recordingPort();
    await renderFormat(
      request("ask-me-a-question", 3_000, cardPins, questionCaptions),
      recording.port,
      questionDirection,
    );
    const [timeline] = recording.timelines;
    expect(timeline.compositionKey).toBe(
      formatCompositions["ask-me-a-question"],
    );
    expect(spans(timeline)).toEqual([
      ["scene", 0, 3_000],
      ["overlay", 0, 1_200],
      ["caption:How long does setup take?", 0, 1_200],
      ["caption:About four minutes.", 1_200, 2_000],
      ["caption:Then it is live.", 2_000, 3_000],
    ]);
    // The answer is the only spoken part of a follower question.
    expect(tracks(timeline)).toEqual([["voiceover", 0, 1_200, 3_000]]);
  });

  it("holds both drivers behind the connect beat", async () => {
    const recording = recordingPort();
    await renderFormat(
      request("casual-car-ride", 2_600, carPins, carCaptions),
      recording.port,
      carDirection,
    );
    const [timeline] = recording.timelines;
    expect(timeline.compositionKey).toBe(formatCompositions["casual-car-ride"]);
    expect(spans(timeline)).toEqual([
      ["scene", 0, 2_600],
      ["overlay", 0, 2_600],
      ["brand", 400, 2_600],
      ["caption:Can you hear me?", 400, 1_000],
      ["caption:Loud and clear.", 1_000, 1_600],
      ["caption:I fixed the funnel.", 1_600, 2_100],
      ["caption:On a drive?", 2_100, 2_600],
    ]);
    // Neither driver speaks before the call connects.
    expect(tracks(timeline)).toEqual([["voiceover", 0, 400, 2_600]]);
  });

  it("gives each driver a side so neither covers the other", async () => {
    const recording = recordingPort();
    await renderFormat(
      request("casual-car-ride", 2_600, carPins, carCaptions),
      recording.port,
      carDirection,
    );
    const [timeline] = recording.timelines;
    // The overlay driver can no longer sit centred over the scene driver.
    expect(placements(timeline)).toEqual([
      ["scene", "left"],
      ["overlay", "right"],
      ["brand", null],
    ]);
    expect(spans(timeline).slice(0, 3)).toEqual([
      ["scene", 0, 2_600],
      ["overlay", 0, 2_600],
      ["brand", 400, 2_600],
    ]);
    expect(tracks(timeline)).toEqual([["voiceover", 0, 400, 2_600]]);
  });

  it("runs a bound adapter after the format timing", async () => {
    const seen: { effectId: RenderEffectId; layers: unknown }[] = [];
    const caller: RenderEffectAdapter = {
      effectIds: ["caption-overlay"],
      async apply({ effectId, timeline }) {
        seen.push({ effectId, layers: spans(timeline) });
        return timeline;
      },
    };
    const recording = recordingPort({ effects: caller });
    await renderFormat(
      request("ask-me-a-question", 3_000, cardPins, questionCaptions),
      recording.port,
      questionDirection,
    );
    expect(seen.map(({ effectId }) => effectId)).toEqual(["caption-overlay"]);
    expect(seen[0].layers).toEqual([
      ["scene", 0, 3_000],
      ["overlay", 0, 1_200],
      ["caption:How long does setup take?", 0, 1_200],
      ["caption:About four minutes.", 1_200, 2_000],
      ["caption:Then it is live.", 2_000, 3_000],
    ]);
  });

  it("rejects bad slugs, roles, dialogue and pins", async () => {
    async function rejects(
      label: string,
      input: RenderInput,
      direction: ReplyDirection,
      code: string,
      options: PortOptions = {},
    ) {
      const recording = recordingPort(options);
      await expect(
        renderFormat(input, recording.port, direction),
        label,
      ).rejects.toMatchObject({ code });
      expect(recording.resolved, label).toEqual([]);
      expect(recording.timelines, label).toEqual([]);
    }
    await rejects(
      "a catalog slug this module does not own",
      {
        ...request("comment-reply", 3_000, cardPins, commentCaptions),
        formatKey: "podcast",
      },
      commentDirection,
      "UNSUPPORTED_FORMAT",
    );
    await rejects(
      "a comment reply without its reply card",
      request("comment-reply", 3_000, speakerPins, commentCaptions),
      commentDirection,
      "MISSING_LAYER",
    );
    await rejects(
      "a podcast with one host",
      request("baby-podcast", 4_000, speakerPins, podcastCaptions),
      podcastDirection,
      "MISSING_LAYER",
    );
    await rejects(
      "a podcast carrying a sticker overlay",
      request(
        "baby-podcast",
        4_000,
        extraPin(podcastPins, { id: 5, role: "overlay" }),
        podcastCaptions,
      ),
      podcastDirection,
      "INVALID_ROLE",
    );
    await rejects(
      "an unknown speaker role",
      request(
        "casual-car-ride",
        2_600,
        extraPin(carPins, { id: 5, role: "narrator" as RenderSourceRole }),
        carCaptions,
      ),
      carDirection,
      "INVALID_ROLE",
    );
    await rejects(
      "an unpinned source version",
      {
        ...request("casual-car-ride", 2_600, carPins, carCaptions),
        sources: carPins.map(({ id, role }) => pin(id, role, 0)),
      },
      carDirection,
      "INVALID_VERSION",
    );
    await rejects(
      "a podcast below its duration floor",
      request("baby-podcast", 3_000, podcastPins, podcastCaptions),
      podcastDirection,
      "INVALID_DURATION",
    );
    await rejects(
      "one host taking consecutive turns",
      request("baby-podcast", 4_000, podcastPins, podcastCaptions),
      { speakers: [0, 0, 1, 0] },
      "INVALID_CAPTION",
    );
    await rejects(
      "podcast turns with dead air between them",
      request("baby-podcast", 4_000, podcastPins, deadAirCaptions),
      podcastDirection,
      "INVALID_TIMING",
    );
    await rejects(
      "a comment reply with two answer takes",
      request("comment-reply", 3_000, cardPins, twoTakeCaptions),
      { speakers: ["audience", 0, 0], sticker: commentText },
      "INVALID_CAPTION",
    );
    await rejects(
      "a reply card too short to read",
      request("comment-reply", 3_000, cardPins, shortCardCaptions),
      commentDirection,
      "INVALID_TIMING",
    );
    await rejects(
      "a sticker that is not the opening cue",
      request("comment-reply", 3_000, cardPins, commentCaptions),
      { ...commentDirection, sticker: "Tell me this is not a wrapper." },
      "INVALID_CAPTION",
    );
    await rejects(
      "a question without a question mark",
      request("ask-me-a-question", 3_000, cardPins, unpunctuatedCaptions),
      { speakers: ["audience", 0], sticker: "How long does setup take" },
      "INVALID_CAPTION",
    );
    await rejects(
      "a question answered by the audience",
      request("ask-me-a-question", 3_000, cardPins, questionCaptions),
      { speakers: ["audience", 0, "audience"], sticker: questionText },
      "INVALID_CAPTION",
    );
    await rejects(
      "a question answered in a flash",
      request("ask-me-a-question", 2_500, cardPins, clippedAnswerCaptions),
      { speakers: ["audience", 0, 0], sticker: questionText },
      "INVALID_TIMING",
    );
    await rejects(
      "a car ride that opens mid-sentence",
      request("casual-car-ride", 2_600, carPins, midSentenceCaptions),
      carDirection,
      "INVALID_TIMING",
    );
    await rejects(
      "a car ride with one line per driver",
      request("casual-car-ride", 2_600, carPins, carCaptions.slice(0, 2)),
      { speakers: [0, 1] },
      "INVALID_CAPTION",
    );
    await rejects(
      "a car ride carrying a sticker",
      request("casual-car-ride", 2_600, carPins, carCaptions),
      { ...carDirection, sticker: "Are you there?" },
      "INVALID_CAPTION",
    );
    await rejects(
      "directions that skip a cue",
      request("casual-car-ride", 2_600, carPins, carCaptions),
      { speakers: [0, 1, 0] },
      "INVALID_CAPTION",
    );
    await rejects(
      "a port serving another composition",
      request("casual-car-ride", 2_600, carPins, carCaptions),
      carDirection,
      "MISSING_CAPABILITY",
      {
        capabilities: [
          {
            formatKey: "casual-car-ride",
            compositionKey: "casual-car-ride:single-take",
            mime: "video/mp4",
            effectIds: ["caption-overlay"],
          },
        ],
      },
    );
    await rejects(
      "a capability without the cue effect",
      request("comment-reply", 3_000, cardPins, commentCaptions),
      commentDirection,
      "MISSING_CAPABILITY",
      {
        capabilities: [
          {
            formatKey: "comment-reply",
            compositionKey: formatCompositions["comment-reply"],
            mime: "video/mp4",
          },
        ],
      },
    );
  });

  it("rejects stale and unavailable pins before composing", async () => {
    const stale = recordingPort({ driftVersion: true });
    await expect(
      renderFormat(
        request("baby-podcast", 4_000, podcastPins, podcastCaptions),
        stale.port,
        podcastDirection,
      ),
    ).rejects.toMatchObject({ code: "INVALID_VERSION" });
    expect(stale.resolved).toHaveLength(1);
    expect(stale.timelines).toEqual([]);

    const missing = recordingPort({ missingRole: "music" });
    await expect(
      renderFormat(
        request("baby-podcast", 4_000, podcastPins, podcastCaptions),
        missing.port,
        podcastDirection,
      ),
    ).rejects.toMatchObject({ code: "UNRESOLVED_SOURCE" });
    expect(missing.timelines).toEqual([]);

    const unsupported = recordingPort({
      capabilities: capabilities().filter(
        ({ formatKey }) => formatKey !== "casual-car-ride",
      ),
    });
    await expect(
      renderFormat(
        request("casual-car-ride", 2_600, carPins, carCaptions),
        unsupported.port,
        carDirection,
      ),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    expect(unsupported.resolved).toEqual([]);
  });
});

function ffmpeg(args: string[], input?: Uint8Array) {
  return execFileSync(
    "/usr/bin/ffmpeg",
    [
      "-nostdin",
      "-v",
      "error",
      "-filter_threads",
      "1",
      "-threads",
      "1",
      ...args,
      "-threads",
      "1",
      "pipe:1",
    ],
    { input, timeout: 5000, maxBuffer: 4 * 1024 * 1024 },
  );
}

function local(
  id: number,
  role: RenderSourceRole,
  mime: RenderSourceMime,
  bytes: Uint8Array,
): LocalRenderSource {
  return {
    assetId: asset(id),
    version: 4,
    role,
    mime,
    byteLength: bytes.byteLength,
    bytes,
  };
}

function still(
  id: number,
  color: string,
  role: RenderSourceRole = "scene",
): LocalRenderSource {
  return local(
    id,
    role,
    "image/png",
    ffmpeg([
      "-f",
      "lavfi",
      "-i",
      `color=${color}:s=72x128`,
      "-frames:v",
      "1",
      "-c:v",
      "png",
      "-f",
      "image2pipe",
    ]),
  );
}

function tone(
  id: number,
  hz: number,
  role: RenderSourceRole = "voiceover",
): LocalRenderSource {
  const wav = ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${hz}:sample_rate=48000:duration=2`,
    "-f",
    "wav",
  ]);
  // A pipe is not seekable. Finalize both RIFF chunk lengths for decoding.
  const data = wav.indexOf("data") + 4;
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - data - 4, data);
  return local(id, role, "audio/wav", wav);
}

function frames(bytes: Uint8Array) {
  return ffmpeg(
    ["-i", "pipe:0", "-vf", "scale=8:8", "-pix_fmt", "rgb24", "-f", "rawvideo"],
    bytes,
  );
}

function audioSamples(bytes: Uint8Array) {
  return ffmpeg(
    [
      "-i",
      "pipe:0",
      "-map",
      "0:a:0",
      "-ac",
      "1",
      "-ar",
      "48000",
      "-f",
      "f32le",
    ],
    bytes,
  );
}

function pixel(rgb: Buffer, frame: number, x = 4) {
  const offset = (frame * 64 + 32 + x) * 3;
  return Array.from(rgb.subarray(offset, offset + 3)).map((channel) =>
    channel > 180 ? 255 : channel < 50 ? 0 : channel,
  );
}

/** Amplitude of one 50 ms window, away from AAC frame boundaries. */
function amplitude(pcm: Buffer, ms: number, hz: number) {
  let sin = 0;
  let cos = 0;
  for (let i = 0; i < 2_400; i += 1) {
    const sample = pcm.readFloatLE(4 * (ms * 48 + i));
    const angle = (2 * Math.PI * hz * i) / 48_000;
    sin += sample * Math.sin(angle);
    cos += sample * Math.cos(angle);
  }
  return Math.hypot(sin, cos) / 1_200;
}

const red = [255, 0, 0];
const blue = [0, 0, 255];
const lime = [0, 255, 0];

const cardSources = () => [
  still(1, "red"),
  still(2, "blue", "overlay"),
  tone(3, 520),
];

describe("reply format local samples", () => {
  it("cuts the podcast to the second host", async () => {
    const sources = [
      still(1, "red"),
      still(2, "blue"),
      tone(3, 520),
      tone(4, 180, "music"),
    ];
    const output = await renderFormat(
      request("baby-podcast", 4_000, podcastPins, podcastCaptions),
      createLocalRenderPort({ capabilities: capabilities(), sources }),
      podcastDirection,
    );
    expect(output.mime).toBe("video/mp4");
    const rgb = frames(output.bytes);
    expect(rgb.length).toBe(120 * 64 * 3);
    expect(
      [0, 29, 30, 59, 60, 89, 90, 119].map((frame) => pixel(rgb, frame)),
    ).toEqual([red, red, blue, blue, red, red, blue, blue]);
  });

  it("keeps the reply card in the local take", async () => {
    const output = await renderFormat(
      request("comment-reply", 3_000, cardPins, commentCaptions),
      createLocalRenderPort({
        capabilities: capabilities(),
        sources: cardSources(),
      }),
      commentDirection,
    );
    const pcm = audioSamples(output.bytes);
    // The 1.2 s delay must survive timestamp normalization. Allow one AAC
    // frame of encoder padding at the end of the three-second timeline.
    expect(pcm.length / 4).toBeGreaterThanOrEqual(144_000);
    expect(pcm.length / 4).toBeLessThan(144_000 + 1_024);
    expect(amplitude(pcm, 1_100, 520)).toBeLessThan(0.002);
    expect(amplitude(pcm, 1_300, 520)).toBeGreaterThan(0.09);
    const rgb = frames(output.bytes);
    expect(rgb.length).toBe(90 * 64 * 3);
    expect([0, 60, 89].map((frame) => pixel(rgb, frame))).toEqual([
      blue,
      blue,
      blue,
    ]);
  });

  it("clears the sticker in the local answer", async () => {
    const output = await renderFormat(
      request("ask-me-a-question", 3_000, cardPins, questionCaptions),
      createLocalRenderPort({
        capabilities: capabilities(),
        sources: cardSources(),
      }),
      questionDirection,
    );
    const rgb = frames(output.bytes);
    expect([0, 35, 36, 89].map((frame) => pixel(rgb, frame))).toEqual([
      blue,
      blue,
      red,
      red,
    ]);
  });

  it("starts the call brand and holds the connect beat silent", async () => {
    const sources = [
      still(1, "red"),
      still(2, "blue", "overlay"),
      still(3, "lime", "brand"),
      tone(4, 520),
    ];
    const output = await renderFormat(
      request("casual-car-ride", 2_600, carPins, carCaptions),
      createLocalRenderPort({ capabilities: capabilities(), sources }),
      carDirection,
    );
    const rgb = frames(output.bytes);
    expect(rgb.length).toBe(78 * 64 * 3);
    expect([0, 11].map((frame) => pixel(rgb, frame, 1))).toEqual([red, red]);
    expect([0, 11, 12, 40, 77].map((frame) => pixel(rgb, frame, 6))).toEqual([
      blue,
      blue,
      lime,
      lime,
      lime,
    ]);
    const pcm = audioSamples(output.bytes);
    expect(pcm.length / 4).toBeGreaterThanOrEqual(124_800);
    expect(pcm.length / 4).toBeLessThan(124_800 + 1_024);
    // Neither driver speaks until the call connects at 400 ms.
    expect(amplitude(pcm, 150, 520)).toBeLessThan(0.002);
    expect(amplitude(pcm, 500, 520)).toBeGreaterThan(0.09);
  });

  it("rejects a local port without the sticker", async () => {
    const sources = cardSources();
    const withoutSticker = createLocalRenderPort({
      capabilities: capabilities(),
      sources: sources.filter((source) => source.role !== "overlay"),
    });
    await expect(
      renderFormat(
        request("ask-me-a-question", 3_000, cardPins, questionCaptions),
        withoutSticker,
        questionDirection,
      ),
    ).rejects.toMatchObject({ code: "UNRESOLVED_SOURCE" });

    const drift = createLocalRenderPort({
      capabilities: capabilities(),
      sources: sources.map((source) =>
        source.role === "overlay" ? { ...source, version: 5 } : source,
      ),
    });
    await expect(
      renderFormat(
        request("ask-me-a-question", 3_000, cardPins, questionCaptions),
        drift,
        questionDirection,
      ),
    ).rejects.toMatchObject({ code: "UNRESOLVED_SOURCE" });
  });
});
