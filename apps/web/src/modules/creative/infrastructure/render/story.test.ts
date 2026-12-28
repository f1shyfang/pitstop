import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { formats } from "@/components/fastlane/data";
import {
  type RenderCapability,
  type RenderCaption,
  RenderContractError,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderOutput,
  type RenderPort,
  type RenderResolvedSource,
  type RenderScene,
  type RenderSource,
  type RenderSourceInput,
  type RenderSourceMime,
  type RenderSourceRole,
  type RenderTimeline,
  renderSourceRoles,
} from "../../domain/render-contract";
import { createLocalRenderPort, type LocalRenderSource } from "./compositor";
import {
  formatCapabilities,
  formatKeys,
  formatMetadata,
  renderFormat,
  type StoryFormatKey,
} from "./story";

const assetId = (index: number) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const cues = [
  { startMs: 0, endMs: 2000, text: "The paper town wakes" },
  { startMs: 2000, endMs: 5000, text: "Folded streets unfold" },
  { startMs: 5000, endMs: 6000, text: "A single lamp stays" },
];

/** Three cuts, an inset panel, a brand card, narration and a music bed. */
const storySources: readonly RenderSourceInput[] = [
  { assetId: assetId(1), version: 2, role: "scene" },
  { assetId: assetId(2), version: 1, role: "scene" },
  { assetId: assetId(3), version: 4, role: "scene" },
  { assetId: assetId(4), version: 1, role: "overlay" },
  { assetId: assetId(5), version: 1, role: "brand" },
  { assetId: assetId(6), version: 3, role: "voiceover" },
  { assetId: assetId(7), version: 2, role: "music" },
];

function storyInput(
  formatKey: string,
  overrides: Partial<RenderInput> = {},
): RenderInput {
  return {
    formatKey,
    prompt: "A folded paper town wakes up",
    durationMs: overrides.durationMs ?? 6000,
    sources: overrides.sources ?? storySources,
    captions: overrides.captions ?? cues,
  };
}

/** Resolves with the rejection so a test can assert its contract code. */
function caught(run: Promise<RenderOutput>) {
  return run.catch((error: unknown) => error);
}

function capabilityFor(formatKey: StoryFormatKey): RenderCapability {
  const capability = formatCapabilities.find(
    (entry) => entry.formatKey === formatKey,
  );
  if (!capability) throw new Error(`No capability for ${formatKey}.`);
  return capability;
}

function sourceMime(role: RenderSourceRole): RenderSourceMime {
  return renderSourceRoles[role] === "audio" ? "audio/wav" : "video/mp4";
}

type Recorder = Readonly<{
  port: RenderPort;
  resolved: RenderSource[];
  composed: RenderTimeline[];
  effects: RenderEffectId[];
}>;

/** A port that records what the contract resolves and composes. */
function recordingPort(
  formatKey: StoryFormatKey,
  overrides: {
    capability?: RenderCapability;
    resolve?: (source: RenderSource) => RenderResolvedSource;
    compose?: (timeline: RenderTimeline) => RenderOutput;
    effectIds?: readonly RenderEffectId[];
  } = {},
): Recorder {
  const resolved: RenderSource[] = [];
  const composed: RenderTimeline[] = [];
  const effects: RenderEffectId[] = [];
  const effectsAdapter: RenderEffectAdapter = {
    effectIds: overrides.effectIds ?? ["caption-overlay", "scene-transition"],
    async apply({ effectId, timeline }) {
      effects.push(effectId);
      return timeline;
    },
  };
  const port: RenderPort = {
    capabilities: () => [overrides.capability ?? capabilityFor(formatKey)],
    async resolve(source) {
      resolved.push(source);
      if (overrides.resolve) return overrides.resolve(source);
      return { ...source, mime: sourceMime(source.role), byteLength: 2048 };
    },
    async compose(timeline) {
      composed.push(timeline);
      const output = overrides.compose?.(timeline);
      if (output) return output;
      return { bytes: new Uint8Array([7, 7, 7]), mime: timeline.mime };
    },
    effects: effectsAdapter,
  };
  return { port, resolved, composed, effects };
}

function scenesOf(timeline: RenderTimeline) {
  return timeline.layers.filter(
    (layer): layer is RenderScene =>
      layer.kind === "scene" && layer.source.role === "scene",
  );
}

function layersOf(timeline: RenderTimeline, role: RenderSourceRole) {
  return timeline.layers.filter(
    (layer): layer is RenderScene =>
      layer.kind === "scene" && layer.source.role === role,
  );
}

function captionsOf(timeline: RenderTimeline) {
  return timeline.layers.filter(
    (layer): layer is RenderCaption => layer.kind === "caption",
  );
}

type Span = readonly [number, number];

function span([startMs, endMs]: Span) {
  return { startMs, endMs };
}

type Expectation = Readonly<{
  formatKey: StoryFormatKey;
  cuts: readonly Span[];
  overlay: Span;
  brand: Span;
  cues: readonly Span[];
}>;

const expectations: readonly Expectation[] = [
  {
    formatKey: "comic",
    cuts: [
      [0, 2400],
      [2400, 3600],
      [3600, 6000],
    ],
    overlay: [0, 1200],
    brand: [5400, 6000],
    cues: [
      [0, 2000],
      [2000, 2400],
      [3600, 6000],
    ],
  },
  {
    formatKey: "paper-cutout",
    cuts: [
      [0, 2000],
      [2000, 4000],
      [4000, 6000],
    ],
    overlay: [250, 1750],
    brand: [5750, 6000],
    cues: [
      [0, 2000],
      [2000, 5000],
      [5000, 6000],
    ],
  },
  {
    formatKey: "studio-ghibli",
    cuts: [
      [0, 3600],
      [3600, 4800],
      [4800, 6000],
    ],
    overlay: [0, 3600],
    brand: [4800, 6000],
    cues: [
      [0, 2000],
      [2000, 3600],
      [4800, 6000],
    ],
  },
  {
    formatKey: "zack-d",
    cuts: [
      [0, 1200],
      [1200, 2400],
      [2400, 6000],
    ],
    overlay: [600, 1200],
    brand: [4200, 6000],
    cues: [
      [0, 1200],
      [2000, 2400],
      [5000, 6000],
    ],
  },
];

describe("specialized story formats", () => {
  it("serves exactly the four catalog slugs it implements", () => {
    const slugs = formats.map((format) => format.slug);
    expect(formatKeys).toHaveLength(4);
    expect(new Set(formatKeys).size).toBe(4);
    for (const formatKey of formatKeys) {
      expect(slugs.filter((slug) => slug === formatKey)).toHaveLength(1);
      const entry = formats.find((format) => format.slug === formatKey);
      expect(entry?.description.length).toBeGreaterThan(0);
      expect(entry?.needs).toBeUndefined();
      expect(formatMetadata[formatKey].mime).toBe("video/mp4");
    }
  });

  it.each(expectations)(
    "$formatKey matches the narration to its own cuts",
    async ({ formatKey, cuts, overlay, brand, cues: cueSpans }) => {
      const recorder = recordingPort(formatKey);
      const input = storyInput(formatKey);

      const output = await renderFormat(input, recorder.port);

      expect(output).toEqual({
        bytes: new Uint8Array([7, 7, 7]),
        mime: "video/mp4",
      });
      expect(recorder.resolved).toEqual(input.sources);
      expect(recorder.effects).toEqual(["caption-overlay", "scene-transition"]);
      expect(recorder.composed).toHaveLength(1);
      const timeline = recorder.composed[0];
      expect(timeline.formatKey).toBe(formatKey);
      expect(timeline.compositionKey).toBe(
        formatMetadata[formatKey].compositionKey,
      );
      expect(timeline.prompt).toBe(input.prompt);
      expect(timeline.durationMs).toBe(input.durationMs);
      expect(timeline.mime).toBe("video/mp4");
      expect(scenesOf(timeline).map((entry) => entry.timing)).toEqual(
        cuts.map(span),
      );
      expect(
        layersOf(timeline, "overlay").map((entry) => entry.timing),
      ).toEqual([span(overlay)]);
      expect(layersOf(timeline, "brand").map((entry) => entry.timing)).toEqual([
        span(brand),
      ]);
      expect(captionsOf(timeline).map((entry) => entry.timing)).toEqual(
        cueSpans.map(span),
      );
      expect(captionsOf(timeline).map((entry) => entry.text)).toEqual(
        input.captions.map((entry) => entry.text),
      );
      expect(timeline.layers.map((layer) => layer.layer)).toEqual([
        0, 1, 2, 3, 4, 5, 6, 7,
      ]);
      expect(
        timeline.audio.map(({ gainDb, timing, source }) => ({
          gainDb,
          timing,
          role: source.role,
        })),
      ).toEqual([
        { gainDb: 0, timing: { startMs: 0, endMs: 6000 }, role: "voiceover" },
        { gainDb: -12, timing: { startMs: 0, endMs: 6000 }, role: "music" },
      ]);
    },
  );

  it("composes four distinct treatments for one request", async () => {
    const composed: RenderTimeline[] = [];
    for (const formatKey of formatKeys) {
      const recorder = recordingPort(formatKey);
      await renderFormat(storyInput(formatKey), recorder.port);
      expect(recorder.composed).toHaveLength(1);
      composed.push(recorder.composed[0]);
    }
    const shape = (timeline: RenderTimeline) =>
      JSON.stringify(
        timeline.layers.map((layer) => ({
          role: layer.kind === "caption" ? "caption" : layer.source.role,
          timing: layer.timing,
        })),
      );
    expect(new Set(composed.map(shape)).size).toBe(4);
    expect(
      new Set(composed.map((timeline) => timeline.compositionKey)).size,
    ).toBe(4);
  });

  it("accepts the exact slug when the request is padded", async () => {
    const recorder = recordingPort("comic");
    await renderFormat(
      { ...storyInput("comic"), formatKey: " comic " },
      recorder.port,
    );
    expect(recorder.composed[0].formatKey).toBe("comic");
    expect(recorder.composed[0].compositionKey).toBe(
      formatMetadata.comic.compositionKey,
    );
  });

  it("retimes a copy instead of the request it was given", async () => {
    const recorder = recordingPort("zack-d");
    const input = storyInput("zack-d");
    const requested = structuredClone(input);

    await renderFormat(input, recorder.port);

    expect(input).toEqual(requested);
    expect(captionsOf(recorder.composed[0])[1].timing).toEqual({
      startMs: 2000,
      endMs: 2400,
    });
  });
});

const comicCapability = capabilityFor("comic");

/** A capability read back from configuration can arrive without its pin. */
const unpinnedCapability = {
  formatKey: "comic",
  mime: "video/mp4",
  effectIds: ["caption-overlay", "scene-transition"],
} as unknown as RenderCapability;

const oneScene = [{ assetId: assetId(1), version: 1, role: "scene" }];
const secondScene = [{ assetId: assetId(2), version: 1, role: "scene" }];
const narration = { assetId: assetId(11), version: 3, role: "voiceover" };
const secondNarration = {
  assetId: assetId(12),
  version: 1,
  role: "voiceover",
};
const nineScenes = Array.from({ length: 9 }, (_, index) => ({
  assetId: assetId(index + 1),
  version: 1,
  role: "scene",
}));

type Rejection = Readonly<{
  name: string;
  input: RenderInput;
  code: string;
  port: () => Recorder;
}>;

const rejections: readonly Rejection[] = [
  {
    name: "a format another module owns",
    input: storyInput("claymation"),
    code: "UNSUPPORTED_FORMAT",
    port: () => recordingPort("comic"),
  },
  {
    name: "a port that does not serve the slug",
    input: storyInput("zack-d"),
    code: "UNSUPPORTED_FORMAT",
    port: () => recordingPort("comic"),
  },
  {
    name: "a port pinned to another revision of the composition",
    input: storyInput("comic"),
    code: "INVALID_CAPABILITY",
    port: () =>
      recordingPort("comic", {
        capability: {
          ...comicCapability,
          compositionKey: "comic:panel-grid@2",
        },
      }),
  },
  {
    name: "a port that renders the slug as a still",
    input: storyInput("comic"),
    code: "INVALID_CAPABILITY",
    port: () =>
      recordingPort("comic", {
        capability: { ...comicCapability, mime: "image/png" },
      }),
  },
  {
    name: "a capability pinned to no composition",
    input: storyInput("comic"),
    code: "INVALID_CAPABILITY",
    port: () => recordingPort("comic", { capability: unpinnedCapability }),
  },
  {
    name: "a capability that omits an approved effect",
    input: storyInput("comic"),
    code: "MISSING_CAPABILITY",
    port: () =>
      recordingPort("comic", {
        capability: { ...comicCapability, effectIds: ["scene-transition"] },
      }),
  },
  {
    name: "a bound adapter that omits an approved effect",
    input: storyInput("comic"),
    code: "MISSING_CAPABILITY",
    port: () => recordingPort("comic", { effectIds: ["scene-transition"] }),
  },
  {
    name: "a request without authorized narration",
    input: storyInput("comic", {
      sources: storySources.filter((source) => source.role !== "voiceover"),
    }),
    code: "MISSING_LAYER",
    port: () => recordingPort("comic"),
  },
  {
    name: "a request with two narration tracks",
    input: storyInput("comic", {
      sources: [...storySources, secondNarration],
    }),
    code: "INVALID_ROLE",
    port: () => recordingPort("comic"),
  },
  {
    name: "a request with one scene to cut between",
    input: storyInput("comic", { sources: [...oneScene, narration] }),
    code: "MISSING_LAYER",
    port: () => recordingPort("comic"),
  },
  {
    name: "a multi-cut slug with two scenes",
    input: storyInput("zack-d", {
      sources: [...oneScene, ...secondScene, narration],
    }),
    code: "MISSING_LAYER",
    port: () => recordingPort("zack-d"),
  },
  {
    name: "a request without narration cues",
    input: storyInput("comic", { captions: [] }),
    code: "MISSING_LAYER",
    port: () => recordingPort("comic"),
  },
  {
    name: "a duration too short for its cuts",
    input: storyInput("zack-d", {
      sources: [...nineScenes, narration],
      durationMs: 1000,
    }),
    code: "INVALID_DURATION",
    port: () => recordingPort("zack-d"),
  },
];

describe("specialized story format rejections", () => {
  it.each(rejections)("rejects $name before any work", async (entry) => {
    const recorder = entry.port();

    const rejected = await caught(renderFormat(entry.input, recorder.port));

    expect(rejected).toBeInstanceOf(RenderContractError);
    expect(rejected).toMatchObject({ code: entry.code });
    expect(recorder.resolved).toEqual([]);
    expect(recorder.composed).toEqual([]);
    expect(recorder.effects).toEqual([]);
  });
});

describe("specialized story format source drift", () => {
  it.each([
    {
      name: "a newer pinned version",
      resolve: (source: RenderSource): RenderResolvedSource => ({
        ...source,
        version: source.version + 1,
        mime: sourceMime(source.role),
        byteLength: 2048,
      }),
      code: "INVALID_VERSION",
    },
    {
      name: "a re-roled pin",
      resolve: (source: RenderSource): RenderResolvedSource => ({
        ...source,
        role: source.role === "scene" ? "overlay" : source.role,
        mime: "video/mp4",
        byteLength: 2048,
      }),
      code: "INVALID_ROLE",
    },
  ])("rejects $name before effects or composition", async (entry) => {
    const recorder = recordingPort("comic", { resolve: entry.resolve });

    const rejected = await caught(
      renderFormat(storyInput("comic"), recorder.port),
    );

    expect(rejected).toMatchObject({ code: entry.code });
    expect(recorder.resolved.length).toBeGreaterThan(0);
    expect(recorder.effects).toEqual([]);
    expect(recorder.composed).toEqual([]);
  });

  it("rejects composed bytes that contradict the container", async () => {
    const recorder = recordingPort("comic", {
      compose: () => ({ bytes: new Uint8Array([1]), mime: "image/png" }),
    });

    await expect(
      renderFormat(storyInput("comic"), recorder.port),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
    expect(recorder.composed).toHaveLength(1);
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

function localSource(
  index: number,
  role: RenderSourceRole,
  mime: RenderSourceMime,
  bytes: Uint8Array,
): LocalRenderSource {
  return {
    assetId: assetId(index),
    version: 2,
    role,
    mime,
    byteLength: bytes.byteLength,
    bytes,
  };
}

function still(color: string) {
  return ffmpeg([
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
  ]);
}

function tone() {
  const wav = ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=2",
    "-f",
    "wav",
  ]);
  // A pipe is not seekable, so finalize both RIFF chunk lengths.
  const data = wav.indexOf("data") + 4;
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - data - 4, data);
  return wav;
}

function frames(bytes: Uint8Array) {
  return ffmpeg(
    ["-i", "pipe:0", "-vf", "scale=8:8", "-pix_fmt", "rgb24", "-f", "rawvideo"],
    bytes,
  );
}

function pixel(rgb: Buffer, frame: number) {
  const offset = (frame * 64 + 36) * 3;
  return Array.from(rgb.subarray(offset, offset + 3)).map((channel) =>
    channel > 180 ? 255 : channel < 50 ? 0 : channel,
  );
}

function captionBand(bytes: Uint8Array) {
  return ffmpeg(
    [
      "-i",
      "pipe:0",
      "-vf",
      "crop=720:120:0:1160",
      "-pix_fmt",
      "gray",
      "-f",
      "rawvideo",
    ],
    bytes,
  );
}

describe("specialized story format local sample", () => {
  it("decodes the cuts and ends the caption at the shot boundary", async () => {
    const red = localSource(1, "scene", "image/png", still("red"));
    const blue = localSource(2, "scene", "image/png", still("blue"));
    const voice = localSource(3, "voiceover", "audio/wav", tone());
    const sources = [red, blue, voice];
    const inner = createLocalRenderPort({
      capabilities: formatCapabilities,
      sources,
    });
    const composed: RenderTimeline[] = [];
    const port: RenderPort = {
      capabilities: () => inner.capabilities(),
      resolve: (source) => inner.resolve(source),
      async compose(timeline) {
        composed.push(timeline);
        return inner.compose(timeline);
      },
    };
    const input: RenderInput = {
      formatKey: "studio-ghibli",
      prompt: "A single lamp stays lit",
      durationMs: 1000,
      sources: sources.map(({ assetId: id, version, role }) => ({
        assetId: id,
        version,
        role,
      })),
      captions: [{ startMs: 600, endMs: 950, text: "Folded streets" }],
    };

    const output = await renderFormat(input, port);

    expect(output.mime).toBe("video/mp4");
    expect(composed).toHaveLength(1);
    // Leave the final shot its minimum 320 ms even on a one-second render.
    expect(scenesOf(composed[0]).map((entry) => entry.timing)).toEqual([
      { startMs: 0, endMs: 680 },
      { startMs: 680, endMs: 1000 },
    ]);
    expect(captionsOf(composed[0]).map((entry) => entry.timing)).toEqual([
      { startMs: 0, endMs: 680 },
    ]);
    const rgb = frames(output.bytes);
    expect(rgb.length).toBe(30 * 64 * 3);
    expect([5, 20].map((frame) => pixel(rgb, frame))).toEqual([
      [255, 0, 0],
      [255, 0, 0],
    ]);
    expect([21, 29].map((frame) => pixel(rgb, frame))).toEqual([
      [0, 0, 255],
      [0, 0, 255],
    ]);
    const band = captionBand(output.bytes);
    const lit = (frame: number) =>
      band
        .subarray(frame * 720 * 120, (frame + 1) * 720 * 120)
        .some((value) => value > 180);
    expect([2, 20, 21, 29].map(lit)).toEqual([true, true, false, false]);
  });
});
