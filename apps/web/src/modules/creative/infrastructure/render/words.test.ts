import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formats } from "@/components/fastlane/data";
import { studioMode } from "@/modules/creative/domain/studio-catalog";
import {
  approvedRenderEffects,
  type RenderCapability,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderMime,
  type RenderPort,
  type RenderResolvedSource,
  type RenderSource,
  type RenderSourceMime,
  type RenderSourceRole,
  type RenderTimeline,
  renderSourceRoles,
} from "../../domain/render-contract";
import { createLocalRenderPort, type LocalRenderSource } from "./compositor";
import {
  formatKeys,
  formatRequirements,
  renderFormat,
  type WordsFootage,
  type WordsFormatKey,
} from "./words";

function pinned(index: number) {
  return `${String(index).padStart(8, "0")}-0000-4000-8000-000000000000`;
}

const brandAsset = pinned(90);
const voiceoverAsset = pinned(91);
const musicAsset = pinned(92);

type Span = Readonly<{ startMs: number; endMs: number }>;
type Cue = Span & Readonly<{ text: string }>;

type WordsSample = Readonly<{
  formatKey: WordsFormatKey;
  mime: RenderMime;
  compositionKey: string;
  durationMs: number;
  prompt: string;
  footage: readonly WordsFootage[];
  audio: readonly ("voiceover" | "music")[];
  brand: boolean;
  scenes: readonly Span[];
  cues: readonly Cue[];
  audioTracks: readonly { role: "voiceover" | "music"; gainDb: number }[];
  layerRoles: readonly (RenderSourceRole | "caption")[];
}>;

const samples: readonly WordsSample[] = [
  {
    formatKey: "wall-of-text",
    mime: "image/png",
    compositionKey: "wall-of-text:text-raster",
    durationMs: 0,
    prompt: "  Take a seat and watch the numbers.  ",
    footage: [{ beat: "card", assetId: pinned(1), version: 2 }],
    audio: [],
    brand: true,
    scenes: [{ startMs: 0, endMs: 0 }],
    cues: [],
    audioTracks: [],
    layerRoles: ["scene", "brand"],
  },
  {
    formatKey: "cutting-fruit",
    mime: "video/mp4",
    compositionKey: "cutting-fruit:kitchen-cuts",
    durationMs: 10_000,
    prompt: "this knife goes through anything",
    footage: [
      { beat: "hook", assetId: pinned(2), version: 3 },
      { beat: "reveal", assetId: pinned(3), version: 5 },
    ],
    audio: ["music"],
    brand: false,
    scenes: [
      { startMs: 0, endMs: 5_000 },
      { startMs: 5_000, endMs: 10_000 },
    ],
    cues: [
      {
        startMs: 5_500,
        endMs: 10_000,
        text: "THIS KNIFE GOES THROUGH\nANYTHING",
      },
    ],
    audioTracks: [{ role: "music", gainDb: -12 }],
    layerRoles: ["scene", "scene", "caption"],
  },
  {
    formatKey: "on-a-walk",
    mime: "video/mp4",
    compositionKey: "on-a-walk:walking-selfie",
    durationMs: 30_000,
    prompt: "three founders tell me the same thing about pricing",
    footage: [
      { beat: "open", assetId: pinned(4), version: 1 },
      { beat: "walk", assetId: pinned(5), version: 2 },
      { beat: "close", assetId: pinned(6), version: 6 },
    ],
    audio: ["voiceover", "music"],
    brand: true,
    scenes: [
      { startMs: 0, endMs: 10_000 },
      { startMs: 10_000, endMs: 20_000 },
      { startMs: 20_000, endMs: 30_000 },
    ],
    cues: [
      { startMs: 0, endMs: 10_000, text: "three founders tell" },
      { startMs: 10_000, endMs: 20_000, text: "me the same" },
      { startMs: 20_000, endMs: 30_000, text: "thing about pricing" },
    ],
    audioTracks: [
      { role: "voiceover", gainDb: 0 },
      { role: "music", gainDb: -12 },
    ],
    layerRoles: [
      "scene",
      "scene",
      "scene",
      "brand",
      "caption",
      "caption",
      "caption",
    ],
  },
  {
    formatKey: "netflix-documentary",
    mime: "video/mp4",
    compositionKey: "netflix-documentary:interview",
    durationMs: 30_000,
    prompt: "the quiet collapse of a nine year company",
    footage: [
      { beat: "establishing", assetId: pinned(7), version: 4 },
      { beat: "interview", assetId: pinned(8), version: 9 },
    ],
    audio: ["voiceover", "music"],
    brand: false,
    scenes: [
      { startMs: 0, endMs: 15_000 },
      { startMs: 15_000, endMs: 30_000 },
    ],
    cues: [
      {
        startMs: 0,
        endMs: 15_000,
        text: "the quiet collapse of a nine\nyear company",
      },
    ],
    audioTracks: [
      { role: "voiceover", gainDb: 0 },
      { role: "music", gainDb: -12 },
    ],
    layerRoles: ["scene", "scene", "caption"],
  },
];

function sampleOf(formatKey: WordsFormatKey): WordsSample {
  const sample = samples.find((entry) => entry.formatKey === formatKey);
  if (!sample) throw new Error(`No sample for ${formatKey}.`);
  return sample;
}

function requestOf(sample: WordsSample): RenderInput {
  const audioAssets = { voiceover: voiceoverAsset, music: musicAsset };
  return {
    formatKey: sample.formatKey,
    prompt: sample.prompt,
    durationMs: sample.durationMs,
    sources: [
      ...sample.footage.map((shot) => ({
        assetId: shot.assetId,
        version: shot.version,
        role: "scene",
      })),
      ...sample.audio.map((role) => ({
        assetId: audioAssets[role],
        version: 4,
        role,
      })),
      ...(sample.brand
        ? [{ assetId: brandAsset, version: 7, role: "brand" as const }]
        : []),
    ],
    captions: [],
  };
}

function capabilityOf(sample: WordsSample): RenderCapability {
  return {
    formatKey: sample.formatKey,
    compositionKey: sample.compositionKey,
    mime: sample.mime,
    ...(sample.mime === "video/mp4"
      ? { effectIds: approvedRenderEffects }
      : {}),
  };
}

function resolvedMime(
  role: RenderSourceRole,
  visual: RenderSourceMime,
): RenderSourceMime {
  return renderSourceRoles[role] === "audio" ? "audio/mpeg" : visual;
}

type RecordedCalls = {
  capabilities: number;
  resolved: RenderSource[];
  composed: RenderTimeline[];
  applied: RenderEffectId[];
};

function createRecordingPort(options: {
  capabilities: readonly RenderCapability[];
  visualMime?: RenderSourceMime;
  effects?: readonly RenderEffectId[];
  resolve?: (source: RenderSource) => RenderResolvedSource;
}) {
  const calls: RecordedCalls = {
    capabilities: 0,
    resolved: [],
    composed: [],
    applied: [],
  };
  const effects: RenderEffectAdapter | undefined = options.effects
    ? {
        effectIds: options.effects,
        async apply({ effectId, timeline }) {
          calls.applied.push(effectId);
          return timeline;
        },
      }
    : undefined;
  const port: RenderPort = {
    capabilities() {
      calls.capabilities += 1;
      return options.capabilities;
    },
    async resolve(source) {
      calls.resolved.push(source);
      if (options.resolve) return options.resolve(source);
      return {
        ...source,
        mime: resolvedMime(source.role, options.visualMime ?? "video/mp4"),
        byteLength: 2_048,
      };
    },
    async compose(timeline) {
      calls.composed.push(timeline);
      return {
        bytes: new Uint8Array([timeline.layers.length, 1]),
        mime: timeline.mime,
      };
    },
    ...(effects ? { effects } : {}),
  };
  return { port, calls };
}

function visualMimeOf(sample: WordsSample): RenderSourceMime {
  return sample.mime === "image/png" ? "image/png" : "video/mp4";
}

describe("words-over-footage format compositions", () => {
  it.each(samples)(
    "composes $formatKey as one ordered timeline",
    async (sample) => {
      const request = requestOf(sample);
      const { port, calls } = createRecordingPort({
        capabilities: [capabilityOf(sample)],
        visualMime: visualMimeOf(sample),
        effects:
          sample.mime === "video/mp4" ? approvedRenderEffects : undefined,
      });

      const output = await renderFormat(request, port, sample.footage);

      expect(output.mime).toBe(sample.mime);
      expect(output.bytes.byteLength).toBeGreaterThan(0);
      expect(calls.capabilities).toBeGreaterThanOrEqual(1);
      expect(calls.resolved).toEqual(request.sources);
      expect(calls.composed).toHaveLength(1);
      const timeline = calls.composed[0];
      expect(timeline.formatKey).toBe(sample.formatKey);
      expect(timeline.compositionKey).toBe(sample.compositionKey);
      expect(timeline.mime).toBe(sample.mime);
      expect(timeline.durationMs).toBe(sample.durationMs);
      expect(timeline.prompt).toBe(sample.prompt.trim());
      const roles: string[] = [];
      for (const layer of timeline.layers) {
        roles.push(layer.kind === "caption" ? "caption" : layer.source.role);
      }
      expect(roles).toEqual(sample.layerRoles);
      const sceneTimings = timeline.layers.flatMap((layer) =>
        layer.kind === "scene" && layer.source.role === "scene"
          ? [layer.timing]
          : [],
      );
      expect(sceneTimings).toEqual(sample.scenes);
      const cues = timeline.layers.flatMap((layer) =>
        layer.kind === "caption" ? [{ ...layer.timing, text: layer.text }] : [],
      );
      expect(cues).toEqual(sample.cues);
      expect(
        timeline.audio.map(({ source, gainDb }) => ({
          role: source.role,
          gainDb,
        })),
      ).toEqual(sample.audioTracks);
      expect(calls.applied).toEqual(
        sample.mime === "video/mp4"
          ? ["caption-overlay", "scene-transition"]
          : [],
      );
    },
  );

  it("names only catalog slugs and keeps the static draft a still", () => {
    const catalogSlugs = formats.map((format) => format.slug);
    for (const formatKey of formatKeys) {
      expect(catalogSlugs).toContain(formatKey);
      const [format] = formats.filter((entry) => entry.slug === formatKey);
      expect(format.needs).toBeUndefined();
      expect(studioMode(formatKey)).toBe(
        formatKey === "wall-of-text" ? "image" : "video",
      );
      expect(formatRequirements[formatKey].mime).toBe(
        formatKey === "wall-of-text" ? "image/png" : "video/mp4",
      );
    }
    expect(formatKeys).toEqual([
      "wall-of-text",
      "cutting-fruit",
      "on-a-walk",
      "netflix-documentary",
    ]);
  });
});

describe("words format request rejections", () => {
  async function rejected(
    sample: WordsSample,
    code: RenderContractErrorCode,
    options: {
      request?: RenderInput;
      footage?: readonly WordsFootage[];
      capabilities?: readonly RenderCapability[];
      effects?: readonly RenderEffectId[];
    } = {},
  ) {
    const { port, calls } = createRecordingPort({
      capabilities: options.capabilities ?? [capabilityOf(sample)],
      visualMime: visualMimeOf(sample),
      effects:
        options.effects ??
        (sample.mime === "video/mp4" ? approvedRenderEffects : undefined),
    });
    const error = await renderFormat(
      options.request ?? requestOf(sample),
      port,
      options.footage ?? sample.footage,
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(RenderContractError);
    expect(error).toMatchObject({ code });
    expect(calls.resolved).toEqual([]);
    expect(calls.composed).toEqual([]);
    expect(calls.applied).toEqual([]);
  }

  it("rejects a slug this module does not compose", async () => {
    const still = sampleOf("wall-of-text");
    await rejected(still, "UNSUPPORTED_FORMAT", {
      request: { ...requestOf(still), formatKey: "talking-head-ugc" },
    });
  });

  it("never promotes the static draft to video", async () => {
    const still = sampleOf("wall-of-text");
    await rejected(still, "INVALID_DURATION", {
      request: { ...requestOf(still), durationMs: 15_000 },
    });
  });

  it("rejects a port that serves the static format as video", async () => {
    const still = sampleOf("wall-of-text");
    await rejected(still, "INVALID_CAPABILITY", {
      capabilities: [{ ...capabilityOf(still), mime: "video/mp4" }],
    });
  });

  it("rejects a capability that belongs to another composition", async () => {
    const still = sampleOf("wall-of-text");
    await rejected(still, "INVALID_CAPABILITY", {
      capabilities: [
        {
          ...capabilityOf(still),
          compositionKey: "slideshow:ordered-images+typography",
        },
      ],
    });
  });

  it("rejects a still that carries an overlay", async () => {
    const still = sampleOf("wall-of-text");
    const request = requestOf(still);
    await rejected(still, "INVALID_ROLE", {
      request: {
        ...request,
        sources: [
          ...request.sources,
          { assetId: pinned(93), version: 1, role: "overlay" },
        ],
      },
    });
  });

  const audioCases: readonly {
    formatKey: WordsFormatKey;
    role: "voiceover" | "music";
  }[] = [
    { formatKey: "on-a-walk", role: "voiceover" },
    { formatKey: "netflix-documentary", role: "music" },
  ];
  it.each(audioCases)(
    "$formatKey rejects a request without its $role layer",
    async ({ formatKey, role }) => {
      const sample = sampleOf(formatKey);
      const request = requestOf(sample);
      await rejected(sample, "MISSING_LAYER", {
        request: {
          ...request,
          sources: request.sources.filter((source) => source.role !== role),
        },
      });
    },
  );

  it("rejects narration on the punchline format", async () => {
    const sample = sampleOf("cutting-fruit");
    const request = requestOf(sample);
    await rejected(sample, "INVALID_ROLE", {
      request: {
        ...request,
        sources: [
          ...request.sources,
          { assetId: voiceoverAsset, version: 1, role: "voiceover" },
        ],
      },
    });
  });

  it("rejects caller captions because the format owns its timed type", async () => {
    const sample = sampleOf("cutting-fruit");
    await rejected(sample, "INVALID_CAPTION", {
      request: {
        ...requestOf(sample),
        captions: [{ startMs: 0, endMs: 1_000, text: "mine" }],
      },
    });
  });

  it("rejects a prompt the type treatment cannot hold", async () => {
    const sample = sampleOf("cutting-fruit");
    const prompt = Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ");
    await rejected(sample, "INVALID_CAPTION", {
      request: { ...requestOf(sample), prompt },
    });
  });

  const untrustedPromptCases: readonly WordsFormatKey[] = [...formatKeys];
  it.each(untrustedPromptCases)(
    "%s rejects a prompt that is not text through the contract",
    async (formatKey) => {
      const sample = sampleOf(formatKey);
      // Untrusted request field: a missing prompt is not a type, so the
      // contract must reject it, not the cue derivation crash on it.
      await rejected(sample, "INVALID_PROMPT", {
        request: {
          ...requestOf(sample),
          prompt: undefined as unknown as string,
        },
      });
    },
  );

  it("rejects a still prompt carrying a NUL before the port composes", async () => {
    const still = sampleOf("wall-of-text");
    // The card rasterizes the prompt from a text file, so a NUL byte would
    // truncate the type. It is refused before any pin resolves or byte composes.
    await rejected(still, "INVALID_PROMPT", {
      request: { ...requestOf(still), prompt: "Take a seat.\0then silence" },
    });
  });

  const durationCases: readonly {
    formatKey: WordsFormatKey;
    durationMs: number;
  }[] = [
    { formatKey: "on-a-walk", durationMs: 5_000 },
    { formatKey: "on-a-walk", durationMs: 15_000.5 },
    { formatKey: "on-a-walk", durationMs: 60_001 },
    { formatKey: "cutting-fruit", durationMs: 45_000 },
    { formatKey: "netflix-documentary", durationMs: 2_500 },
  ];
  it.each(durationCases)(
    "$formatKey rejects a $durationMs ms request",
    async ({ formatKey, durationMs }) => {
      const sample = sampleOf(formatKey);
      await rejected(sample, "INVALID_DURATION", {
        request: { ...requestOf(sample), durationMs },
      });
    },
  );

  it("rejects footage that skips a beat", async () => {
    const sample = sampleOf("cutting-fruit");
    await rejected(sample, "MISSING_LAYER", {
      footage: sample.footage.slice(0, 1),
    });
  });

  it("rejects footage pinned in the wrong order", async () => {
    const sample = sampleOf("on-a-walk");
    await rejected(sample, "INVALID_SOURCE", {
      footage: [sample.footage[1], sample.footage[0], sample.footage[2]],
    });
  });

  it("rejects footage that does not match the pinned shot", async () => {
    const sample = sampleOf("netflix-documentary");
    await rejected(sample, "INVALID_SOURCE", {
      footage: [
        { ...sample.footage[0], assetId: pinned(99) },
        sample.footage[1],
      ],
    });
  });

  it("rejects footage pinned to a stale version", async () => {
    const sample = sampleOf("netflix-documentary");
    await rejected(sample, "INVALID_VERSION", {
      footage: [{ ...sample.footage[0], version: 5 }, sample.footage[1]],
    });
  });
});

describe("words format resolution and effect approval", () => {
  it("rejects a port that resolves a superseded version", async () => {
    const sample = sampleOf("cutting-fruit");
    const { port, calls } = createRecordingPort({
      capabilities: [capabilityOf(sample)],
      effects: approvedRenderEffects,
      resolve: (source) => ({
        ...source,
        version: source.version + 1,
        mime: resolvedMime(source.role, "video/mp4"),
        byteLength: 2_048,
      }),
    });

    await expect(
      renderFormat(requestOf(sample), port, sample.footage),
    ).rejects.toMatchObject({ code: "INVALID_VERSION" });
    expect(calls.resolved).toHaveLength(1);
    expect(calls.composed).toEqual([]);
    expect(calls.applied).toEqual([]);
  });

  it("rejects a port with no capability for the format", async () => {
    const sample = sampleOf("on-a-walk");
    const { port, calls } = createRecordingPort({ capabilities: [] });
    await expect(
      renderFormat(requestOf(sample), port, sample.footage),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    expect(calls.resolved).toEqual([]);
  });

  it("rejects two capabilities claiming one format", async () => {
    const sample = sampleOf("cutting-fruit");
    const { port, calls } = createRecordingPort({
      capabilities: [
        capabilityOf(sample),
        { ...capabilityOf(sample), compositionKey: "cutting-fruit:second" },
      ],
      effects: approvedRenderEffects,
    });
    await expect(
      renderFormat(requestOf(sample), port, sample.footage),
    ).rejects.toMatchObject({ code: "INVALID_CAPABILITY" });
    expect(calls.resolved).toEqual([]);
  });

  it("refuses to compose the derived type without an approved adapter", async () => {
    const sample = sampleOf("netflix-documentary");
    const { port, calls } = createRecordingPort({
      capabilities: [capabilityOf(sample)],
    });
    await expect(
      renderFormat(requestOf(sample), port, sample.footage),
    ).rejects.toMatchObject({ code: "MISSING_CAPABILITY" });
    expect(calls.resolved).toEqual([]);
    expect(calls.composed).toEqual([]);
  });

  it("refuses an adapter that was not approved for the caption effect", async () => {
    const sample = sampleOf("netflix-documentary");
    const { port, calls } = createRecordingPort({
      capabilities: [capabilityOf(sample)],
      effects: ["scene-transition"],
    });
    await expect(
      renderFormat(requestOf(sample), port, sample.footage),
    ).rejects.toMatchObject({ code: "MISSING_CAPABILITY" });
    expect(calls.resolved).toEqual([]);
    expect(calls.composed).toEqual([]);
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
    { input, timeout: 15_000, maxBuffer: 8 * 1024 * 1024 },
  );
}

function source(
  id: number,
  role: RenderSourceRole,
  mime: RenderSourceMime,
  bytes: Uint8Array,
): LocalRenderSource {
  return {
    assetId: `00000000-0000-4000-8000-${String(id).padStart(12, "0")}`,
    version: 2,
    role,
    mime,
    byteLength: bytes.byteLength,
    bytes,
  };
}

function image(
  id: number,
  color: string,
  role: RenderSourceRole,
  size = "72x128",
) {
  return source(
    id,
    role,
    "image/png",
    ffmpeg([
      "-f",
      "lavfi",
      "-i",
      `color=${color}:s=${size}`,
      "-frames:v",
      "1",
      "-c:v",
      "png",
      "-f",
      "image2pipe",
    ]),
  );
}

function pinOf(entry: LocalRenderSource): RenderSource {
  return { assetId: entry.assetId, version: entry.version, role: entry.role };
}

function decodeFrames(bytes: Uint8Array) {
  return ffmpeg(
    ["-i", "pipe:0", "-vf", "scale=8:8", "-pix_fmt", "rgb24", "-f", "rawvideo"],
    bytes,
  );
}

function pixel(rgb: Buffer, frame: number, row: number, col: number) {
  const offset = (frame * 64 + row * 8 + col) * 3;
  return Array.from(rgb.subarray(offset, offset + 3)).map((channel) =>
    channel > 180 ? 255 : channel < 50 ? 0 : channel,
  );
}

function captionLit(bytes: Uint8Array, atSeconds: number) {
  const gray = ffmpeg(
    [
      "-i",
      "pipe:0",
      "-vf",
      `select='eq(n,${atSeconds * 30})',crop=720:120:0:1160`,
      "-fps_mode",
      "passthrough",
      "-pix_fmt",
      "gray",
      "-f",
      "rawvideo",
    ],
    bytes,
  );
  expect(gray.length).toBe(720 * 120);
  return gray.some((value) => value > 180);
}

function toneAmplitude(pcm: Buffer, fromSample: number, hz: number) {
  let sin = 0;
  let cos = 0;
  for (let index = 0; index < 2_400; index += 1) {
    const sample = pcm.readFloatLE(4 * (fromSample + index));
    const angle = (2 * Math.PI * hz * index) / 48_000;
    sin += sample * Math.sin(angle);
    cos += sample * Math.cos(angle);
  }
  return Math.hypot(sin, cos) / 1_200;
}

const red = [255, 0, 0];
const blue = [0, 0, 255];

const canvas = { width: 720, height: 1280, channels: 3 };

function fullPixels(bytes: Uint8Array) {
  const rgb = ffmpeg(
    ["-i", "pipe:0", "-pix_fmt", "rgb24", "-f", "rawvideo"],
    bytes,
  );
  // One still frame at the full canvas resolution, not a scaled preview.
  expect(rgb.length).toBe(canvas.width * canvas.height * canvas.channels);
  return rgb;
}

/**
 * The plate is solid red and the mark solid blue, so every other pixel on the
 * card is rasterized type. Counting and bounding them shows the type is there,
 * centered and unclipped, whatever colour the lettering is drawn in.
 */
function typeInk(rgb: Buffer) {
  const background = (offset: number) =>
    (Math.abs(rgb[offset] - red[0]) <= 24 &&
      Math.abs(rgb[offset + 1] - red[1]) <= 24 &&
      Math.abs(rgb[offset + 2] - red[2]) <= 24) ||
    (Math.abs(rgb[offset] - blue[0]) <= 24 &&
      Math.abs(rgb[offset + 1] - blue[1]) <= 24 &&
      Math.abs(rgb[offset + 2] - blue[2]) <= 24);
  let count = 0;
  let minX = canvas.width;
  let maxX = -1;
  let minY = canvas.height;
  let maxY = -1;
  for (let y = 0; y < canvas.height; y += 1) {
    for (let x = 0; x < canvas.width; x += 1) {
      if (background((y * canvas.width + x) * canvas.channels)) continue;
      count += 1;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  return { count, minX, maxX, minY, maxY };
}

describe("words formats over the bounded local compositor", () => {
  const effects: RenderEffectAdapter = {
    effectIds: approvedRenderEffects,
    async apply({ timeline }) {
      return timeline;
    },
  };

  let scratch: string;
  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "words-render-"));
    vi.stubEnv("TMPDIR", scratch);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    const remaining = await readdir(scratch);
    await rm(scratch, { recursive: true, force: true });
    expect(remaining).toEqual([]);
  });

  it("rasterizes the wall-of-text prompt as one still PNG over its pinned plate", async () => {
    const plate = image(1, "red", "scene");
    const mark = image(2, "blue", "brand", "72x72");
    const port = createLocalRenderPort({
      capabilities: [
        {
          formatKey: "wall-of-text",
          compositionKey: "wall-of-text:text-raster",
          mime: "image/png",
        },
      ],
      sources: [plate, mark],
    });
    const card = (prompt: string) =>
      renderFormat(
        {
          formatKey: "wall-of-text",
          prompt,
          durationMs: 0,
          sources: [pinOf(plate), pinOf(mark)],
          captions: [],
        },
        port,
        [{ beat: "card", assetId: plate.assetId, version: plate.version }],
      );

    const output = await card("Take a seat.");
    expect(output.mime).toBe("image/png");
    // The plate and the mark stay where the timeline placed them. Sample the
    // upper half, away from the centered type band.
    const scaled = decodeFrames(output.bytes);
    expect(scaled.length).toBe(64 * 3);
    expect(pixel(scaled, 0, 0, 4)).toEqual(red);
    expect(pixel(scaled, 0, 2, 1)).toEqual(blue);

    const typed = fullPixels(output.bytes);
    const ink = typeInk(typed);
    // Enough ink to read as the requested lettering rather than noise.
    expect(ink.count).toBeGreaterThan(400);
    // Centered and fully inside the card, so no glyph is clipped away.
    expect(ink.minX).toBeGreaterThan(8);
    expect(ink.maxX).toBeLessThan(canvas.width - 8);
    expect(ink.minY).toBeGreaterThan(8);
    expect(ink.maxY).toBeLessThan(canvas.height - 8);
    expect(
      Math.abs((ink.minX + ink.maxX) / 2 - canvas.width / 2),
    ).toBeLessThanOrEqual(140);

    // A changed prompt changes the lettering over the same plate and mark.
    const changed = await card("Numbers do not lie.");
    const reTyped = fullPixels(changed.bytes);
    expect(typeInk(reTyped).count).toBeGreaterThan(400);
    let differing = 0;
    for (let index = 0; index < typed.length; index += 1) {
      if (typed[index] !== reTyped[index]) differing += 1;
    }
    expect(differing).toBeGreaterThan(400);
  }, 60_000);

  it("decodes the cutting-fruit clip in footage order with its punchline", async () => {
    const hook = image(1, "red", "scene");
    const reveal = image(2, "blue", "scene");
    const bed = source(
      3,
      "music",
      "audio/mpeg",
      ffmpeg([
        "-f",
        "lavfi",
        "-i",
        "sine=frequency=1200:sample_rate=48000:duration=12",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "128k",
        "-f",
        "mp3",
      ]),
    );
    const port = createLocalRenderPort({
      capabilities: [
        {
          formatKey: "cutting-fruit",
          compositionKey: "cutting-fruit:kitchen-cuts",
          mime: "video/mp4",
          effectIds: approvedRenderEffects,
        },
      ],
      sources: [hook, reveal, bed],
      effects,
    });

    const output = await renderFormat(
      {
        formatKey: "cutting-fruit",
        prompt: "cut the noise",
        durationMs: 10_000,
        sources: [pinOf(hook), pinOf(reveal), pinOf(bed)],
        captions: [],
      },
      port,
      [
        { beat: "hook", assetId: hook.assetId, version: hook.version },
        { beat: "reveal", assetId: reveal.assetId, version: reveal.version },
      ],
    );

    expect(output.mime).toBe("video/mp4");
    const rgb = decodeFrames(output.bytes);
    expect(rgb.length).toBe(300 * 64 * 3);
    expect([30, 210].map((frame) => pixel(rgb, frame, 4, 4))).toEqual([
      red,
      blue,
    ]);
    expect([1, 7].map((second) => captionLit(output.bytes, second))).toEqual([
      false,
      true,
    ]);

    const pcm = ffmpeg(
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
      output.bytes,
    );
    expect(pcm.length / 4).toBeGreaterThanOrEqual(48_000 * 10 - 4_096);
    // The music bed is present and mixed at the contract's -12 dB.
    const amplitude = toneAmplitude(pcm, 72_000, 1_200);
    expect(amplitude).toBeGreaterThan(0.015);
    expect(amplitude).toBeLessThan(0.08);
    expect(toneAmplitude(pcm, 72_000, 700)).toBeLessThan(0.01);
  }, 60_000);
});
