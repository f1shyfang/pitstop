import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formats } from "@/components/fastlane/data";
import {
  type RenderCapability,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderOutput,
  type RenderPort,
  type RenderResolvedSource,
  type RenderSource,
  type RenderSourceMime,
  type RenderSourceRole,
  type RenderTimeline,
} from "../../domain/render-contract";
import { createLocalRenderPort, type LocalRenderSource } from "./compositor";
import {
  formatKeys,
  type ProductFormatKey,
  productFormatPlans,
  renderFormat,
} from "./product";

const ids = {
  first: "10000000-0000-4000-8000-000000000001",
  second: "20000000-0000-4000-8000-000000000002",
  third: "30000000-0000-4000-8000-000000000003",
  fourth: "40000000-0000-4000-8000-000000000004",
};

type Fixture = Readonly<{
  assetId: string;
  version: number;
  role: RenderSourceRole;
  mime: RenderSourceMime;
}>;

/** One controlled set of catalog roles per format. */
const fixtures: Readonly<Record<ProductFormatKey, readonly Fixture[]>> = {
  "talking-head-ugc": [
    { assetId: ids.first, version: 2, role: "scene", mime: "video/mp4" },
    { assetId: ids.second, version: 1, role: "voiceover", mime: "audio/wav" },
  ],
  "ugc-reaction": [
    { assetId: ids.first, version: 2, role: "scene", mime: "video/mp4" },
    { assetId: ids.second, version: 1, role: "scene", mime: "video/mp4" },
    { assetId: ids.third, version: 1, role: "voiceover", mime: "audio/mpeg" },
  ],
  "product-spokesperson": [
    { assetId: ids.first, version: 2, role: "scene", mime: "video/mp4" },
    { assetId: ids.second, version: 1, role: "overlay", mime: "image/png" },
    { assetId: ids.third, version: 1, role: "voiceover", mime: "audio/wav" },
  ],
  unboxing: [
    { assetId: ids.first, version: 2, role: "scene", mime: "image/jpeg" },
    { assetId: ids.second, version: 1, role: "scene", mime: "video/mp4" },
    { assetId: ids.third, version: 1, role: "overlay", mime: "image/webp" },
    { assetId: ids.fourth, version: 1, role: "voiceover", mime: "audio/wav" },
  ],
};

function pins(key: ProductFormatKey) {
  return fixtures[key].map(({ assetId, version, role }) => ({
    assetId,
    version,
    role,
  }));
}

function without(key: ProductFormatKey, role: RenderSourceRole) {
  return pins(key).filter((source) => source.role !== role);
}

const script = "Talking about the first messy launch.";

function request(
  key: ProductFormatKey,
  overrides: Partial<RenderInput> = {},
): RenderInput {
  return {
    formatKey: key,
    prompt: script,
    durationMs: 6_000,
    sources: pins(key),
    captions: [],
    ...overrides,
  };
}

function capability(key: ProductFormatKey): RenderCapability {
  const plan = productFormatPlans[key];
  return {
    formatKey: plan.formatKey,
    compositionKey: plan.compositionKey,
    mime: plan.mime,
    effectIds: ["caption-overlay", "scene-transition"],
  };
}

type Recording = Readonly<{
  port: RenderPort;
  resolved: RenderSource[];
  composed: RenderTimeline[];
  applied: RenderEffectId[];
}>;

/**
 * Records what the port is asked for. The default adapter is an approved
 * no-op cut: the domain contract still requires the port to declare and apply
 * it before the format may refine the take timing.
 */
function recordingPort(options: {
  key: ProductFormatKey;
  capability?: Partial<RenderCapability>;
  resolve?: (source: RenderSource) => RenderResolvedSource;
  compose?: (timeline: RenderTimeline) => RenderOutput;
  transform?: (timeline: RenderTimeline) => RenderTimeline;
  bind?: boolean;
}): Recording {
  const { key } = options;
  const resolved: RenderSource[] = [];
  const composed: RenderTimeline[] = [];
  const applied: RenderEffectId[] = [];
  const effects: RenderEffectAdapter = {
    effectIds: ["caption-overlay", "scene-transition"],
    async apply({ effectId, timeline }) {
      applied.push(effectId);
      return options.transform ? options.transform(timeline) : timeline;
    },
  };
  const port: RenderPort = {
    capabilities: () => [{ ...capability(key), ...options.capability }],
    async resolve(source) {
      resolved.push(source);
      if (options.resolve) return options.resolve(source);
      const fixture = fixtures[key].find(
        (entry) => entry.assetId === source.assetId,
      );
      if (!fixture) throw new Error("Unknown render fixture.");
      return { ...source, mime: fixture.mime, byteLength: 4096 };
    },
    async compose(timeline) {
      composed.push(timeline);
      if (options.compose) return options.compose(timeline);
      return {
        mime: "video/mp4",
        bytes: new Uint8Array([timeline.layers.length, 1]),
      };
    },
    ...(options.bind === false ? {} : { effects }),
  };
  return { port, resolved, composed, applied };
}

function caught(run: Promise<RenderOutput>) {
  return run.catch((error: unknown) => error);
}

type Placed = { role: string; timing: { startMs: number; endMs: number } };

/** The composition each format declares for its 6,000 ms default request. */
const expectedLayers: Readonly<Record<ProductFormatKey, readonly Placed[]>> = {
  "talking-head-ugc": [{ role: "scene", timing: { startMs: 0, endMs: 6_000 } }],
  "ugc-reaction": [
    { role: "scene", timing: { startMs: 0, endMs: 2_400 } },
    { role: "scene", timing: { startMs: 2_400, endMs: 6_000 } },
  ],
  "product-spokesperson": [
    { role: "scene", timing: { startMs: 0, endMs: 6_000 } },
    { role: "overlay", timing: { startMs: 0, endMs: 6_000 } },
  ],
  unboxing: [
    { role: "scene", timing: { startMs: 0, endMs: 2_400 } },
    { role: "scene", timing: { startMs: 2_400, endMs: 6_000 } },
    { role: "overlay", timing: { startMs: 2_400, endMs: 6_000 } },
  ],
};

describe("product format entry point", () => {
  it("composes only the four slugs the catalog declares", () => {
    expect(formatKeys).toEqual([
      "talking-head-ugc",
      "ugc-reaction",
      "product-spokesperson",
      "unboxing",
    ]);
    for (const key of formatKeys) {
      const entry = formats.find((format) => format.slug === key);
      expect(entry).toBeDefined();
      expect(Boolean(entry?.needs)).toBe(
        Boolean(productFormatPlans[key].product),
      );
      expect(productFormatPlans[key].voiceover.role).toBe("voiceover");
      expect(productFormatPlans[key].takes.length).toBeGreaterThan(0);
    }
  });
});

describe("product format composition", () => {
  it.each(formatKeys)("cuts %s on its catalog roles", async (key) => {
    const recording = recordingPort({ key });
    const plan = productFormatPlans[key];

    const output = await renderFormat(request(key), recording.port);

    expect(recording.resolved.map(({ role }) => role)).toEqual(
      fixtures[key].map(({ role }) => role),
    );
    expect(recording.resolved.map(({ assetId }) => assetId)).toEqual(
      fixtures[key].map(({ assetId }) => assetId),
    );
    expect(recording.resolved.map(({ version }) => version)).toEqual(
      fixtures[key].map(({ version }) => version),
    );
    expect(recording.composed).toHaveLength(1);
    const [timeline] = recording.composed;
    expect(timeline.formatKey).toBe(key);
    expect(timeline.prompt).toBe(script);
    expect(timeline.compositionKey).toBe(plan.compositionKey);
    expect(timeline.mime).toBe("video/mp4");
    expect(
      timeline.layers.map((layer) => ({
        role: layer.kind === "caption" ? "caption" : layer.source.role,
        timing: layer.timing,
      })),
    ).toEqual(expectedLayers[key]);
    expect(
      timeline.audio.map(({ track, gainDb, timing, source }) => ({
        track,
        gainDb,
        timing,
        role: source.role,
      })),
    ).toEqual([
      {
        track: 0,
        gainDb: 0,
        timing: { startMs: 0, endMs: 6_000 },
        role: "voiceover",
      },
    ]);
    expect(recording.applied).toEqual([...plan.effects]);
    expect(output.mime).toBe("video/mp4");
    expect(Array.from(output.bytes)).toEqual([timeline.layers.length, 1]);
  });

  it("keeps reaction cues on their own side of the answer", async () => {
    const recording = recordingPort({ key: "ugc-reaction" });

    await renderFormat(
      request("ugc-reaction", {
        captions: [
          { startMs: 0, endMs: 2_000, text: "They said it could not ship." },
          { startMs: 2_400, endMs: 5_000, text: "So we shipped it." },
        ],
      }),
      recording.port,
    );

    const [timeline] = recording.composed;
    expect(timeline.layers.map((layer) => layer.kind)).toEqual([
      "scene",
      "scene",
      "caption",
      "caption",
    ]);
    expect(timeline.layers.map(({ timing }) => timing)).toEqual([
      { startMs: 0, endMs: 2_400 },
      { startMs: 2_400, endMs: 6_000 },
      { startMs: 0, endMs: 2_000 },
      { startMs: 2_400, endMs: 5_000 },
    ]);
    expect(recording.applied).toEqual(["caption-overlay", "scene-transition"]);
  });

  it("composes the request it validated, not later edits", async () => {
    const captions = [{ startMs: 0, endMs: 1_000, text: "Hook." }];
    const sources = pins("talking-head-ugc");
    const recording = recordingPort({
      key: "talking-head-ugc",
      resolve: (source) => {
        // A caller still holding the request edits it while pins resolve.
        captions[0].text = "x".repeat(900);
        captions[0].endMs = 5_000;
        sources[0].version = 9;
        return {
          ...source,
          mime: source.role === "voiceover" ? "audio/wav" : "video/mp4",
          byteLength: 4096,
        };
      },
    });

    await renderFormat(
      request("talking-head-ugc", { captions, sources }),
      recording.port,
    );

    expect(recording.resolved.map(({ version }) => version)).toEqual(
      fixtures["talking-head-ugc"].map(({ version }) => version),
    );
    const [timeline] = recording.composed;
    expect(
      timeline.layers.map((layer) =>
        layer.kind === "caption"
          ? { kind: layer.kind, timing: layer.timing, text: layer.text }
          : { kind: layer.kind, timing: layer.timing },
      ),
    ).toEqual([
      { kind: "scene", timing: { startMs: 0, endMs: 6_000 } },
      {
        kind: "caption",
        timing: { startMs: 0, endMs: 1_000 },
        text: "Hook.",
      },
    ]);
  });
});

type Rejection = {
  name: string;
  key: ProductFormatKey;
  input: RenderInput;
  code: RenderContractErrorCode;
};

const productKeys = formatKeys.filter((key) =>
  Boolean(productFormatPlans[key].product),
);

const requestRejections: readonly Rejection[] = [
  {
    name: "a format another module composes",
    key: "talking-head-ugc",
    input: request("talking-head-ugc", { formatKey: "slideshow" }),
    code: "UNSUPPORTED_FORMAT",
  },
  {
    name: "a talking head shorter than its take",
    key: "talking-head-ugc",
    input: request("talking-head-ugc", { durationMs: 4_000 }),
    code: "INVALID_DURATION",
  },
  {
    name: "an unboxing shorter than its sealed take",
    key: "unboxing",
    input: request("unboxing", { durationMs: 5_000 }),
    code: "INVALID_DURATION",
  },
  {
    name: "a reaction longer than one minute",
    key: "ugc-reaction",
    input: request("ugc-reaction", { durationMs: 60_001 }),
    code: "INVALID_DURATION",
  },
  {
    name: "a cue that crosses the claim and the answer",
    key: "ugc-reaction",
    input: request("ugc-reaction", {
      captions: [{ startMs: 2_000, endMs: 3_000, text: "Answered." }],
    }),
    code: "INVALID_TIMING",
  },
  {
    name: "a blank prompt",
    key: "product-spokesperson",
    input: request("product-spokesperson", { prompt: "  " }),
    code: "INVALID_PROMPT",
  },
  ...formatKeys.map((key) => ({
    name: `the ${key} presenter voice`,
    key,
    input: request(key, { sources: without(key, "voiceover") }),
    code: "MISSING_LAYER" as const,
  })),
  ...productKeys.map((key) => ({
    name: `the ${key} product close-up`,
    key,
    input: request(key, { sources: without(key, "overlay") }),
    code: "MISSING_LAYER" as const,
  })),
  {
    name: "a product close-up on a talking head",
    key: "talking-head-ugc",
    input: request("talking-head-ugc", {
      sources: [
        ...pins("talking-head-ugc"),
        { assetId: ids.third, version: 1, role: "overlay" },
      ],
    }),
    code: "INVALID_ROLE",
  },
  {
    name: "a third take on a reaction",
    key: "ugc-reaction",
    input: request("ugc-reaction", {
      sources: [
        ...pins("ugc-reaction"),
        { assetId: ids.fourth, version: 1, role: "scene" },
      ],
    }),
    code: "INVALID_ROLE",
  },
  {
    name: "a role no format carries",
    key: "unboxing",
    input: request("unboxing", {
      sources: [{ assetId: ids.first, version: 1, role: "narrator" }],
    }),
    code: "INVALID_ROLE",
  },
  {
    name: "the same take resolved twice",
    key: "product-spokesperson",
    input: request("product-spokesperson", {
      sources: [
        ...pins("product-spokesperson"),
        { assetId: ids.first, version: 1, role: "brand" },
      ],
    }),
    code: "DUPLICATE_SOURCE",
  },
];

describe("product format request rejections", () => {
  it.each(requestRejections)(
    "rejects $name before it resolves or composes",
    async (entry) => {
      const recording = recordingPort({ key: entry.key });

      const rejected = await caught(renderFormat(entry.input, recording.port));

      expect(rejected).toBeInstanceOf(RenderContractError);
      expect(rejected).toMatchObject({ code: entry.code });
      expect(recording.resolved).toEqual([]);
      expect(recording.composed).toEqual([]);
      expect(recording.applied).toEqual([]);
    },
  );

  it.each([
    {
      name: "another composition",
      key: "unboxing" as const,
      capability: { compositionKey: "unboxing:media-wall" },
      code: "INVALID_CAPABILITY" as const,
    },
    {
      name: "a still container",
      key: "product-spokesperson" as const,
      capability: { mime: "image/png" as const },
      code: "INVALID_CAPABILITY" as const,
    },
    {
      name: "no approved cut",
      key: "ugc-reaction" as const,
      capability: { effectIds: [] },
      code: "MISSING_CAPABILITY" as const,
    },
  ])("rejects a capability naming $name", async (entry) => {
    const recording = recordingPort({
      key: entry.key,
      capability: entry.capability,
    });

    const rejected = await caught(
      renderFormat(request(entry.key), recording.port),
    );

    expect(rejected).toMatchObject({ code: entry.code });
    expect(recording.resolved).toEqual([]);
    expect(recording.composed).toEqual([]);
  });

  it("requires an approved caption adapter before drawing a cue", async () => {
    const recording = recordingPort({
      key: "talking-head-ugc",
      capability: { effectIds: ["scene-transition"] },
    });

    const rejected = await caught(
      renderFormat(
        request("talking-head-ugc", {
          captions: [{ startMs: 0, endMs: 1_000, text: "Hook." }],
        }),
        recording.port,
      ),
    );

    expect(rejected).toMatchObject({ code: "MISSING_CAPABILITY" });
    expect(recording.resolved).toEqual([]);
    expect(recording.applied).toEqual([]);
  });

  it("rejects a port that does not advertise the format", async () => {
    const recording = recordingPort({ key: "talking-head-ugc" });

    const rejected = await caught(
      renderFormat(request("unboxing"), recording.port),
    );

    expect(rejected).toMatchObject({ code: "UNSUPPORTED_FORMAT" });
  });

  it("rejects a port with no approved cut adapter bound", async () => {
    const recording = recordingPort({ key: "ugc-reaction", bind: false });

    const rejected = await caught(
      renderFormat(request("ugc-reaction"), recording.port),
    );

    expect(rejected).toMatchObject({ code: "MISSING_CAPABILITY" });
    expect(recording.resolved).toEqual([]);
  });
});

describe("product format resolution", () => {
  it.each([
    {
      name: "a stale version",
      key: "ugc-reaction" as const,
      resolve: (source: RenderSource): RenderResolvedSource => ({
        ...source,
        version: source.version + 1,
        mime: "video/mp4",
        byteLength: 4096,
      }),
      code: "INVALID_VERSION" as const,
    },
    {
      name: "another asset",
      key: "product-spokesperson" as const,
      resolve: (source: RenderSource): RenderResolvedSource => ({
        ...source,
        assetId: ids.fourth,
        mime: "image/png",
        byteLength: 4096,
      }),
      code: "UNRESOLVED_SOURCE" as const,
    },
    {
      name: "another role",
      key: "unboxing" as const,
      resolve: (source: RenderSource): RenderResolvedSource => ({
        ...source,
        role: "brand",
        mime: "image/webp",
        byteLength: 4096,
      }),
      code: "INVALID_ROLE" as const,
    },
    {
      name: "a moving clip where the product close-up belongs",
      key: "product-spokesperson" as const,
      resolve: (source: RenderSource): RenderResolvedSource => ({
        ...source,
        mime: "video/mp4",
        byteLength: 4096,
      }),
      code: "UNRESOLVED_SOURCE" as const,
    },
    {
      name: "a sealed still where the reveal belongs",
      key: "unboxing" as const,
      resolve: (source: RenderSource): RenderResolvedSource => ({
        ...source,
        mime: "image/png",
        byteLength: 4096,
      }),
      code: "UNRESOLVED_SOURCE" as const,
    },
    {
      name: "an unmeasured source",
      key: "talking-head-ugc" as const,
      resolve: (source: RenderSource): RenderResolvedSource => ({
        ...source,
        mime: "video/mp4",
        byteLength: 0,
      }),
      code: "UNRESOLVED_SOURCE" as const,
    },
  ])("rejects $name at resolution", async (entry) => {
    const recording = recordingPort({
      key: entry.key,
      resolve: entry.resolve,
    });

    const rejected = await caught(
      renderFormat(request(entry.key), recording.port),
    );

    expect(rejected).toBeInstanceOf(RenderContractError);
    expect(rejected).toMatchObject({ code: entry.code });
    expect(recording.composed).toEqual([]);
  });

  it("rejects an approved effect that invents a layer", async () => {
    const recording = recordingPort({
      key: "ugc-reaction",
      transform: (timeline) => ({
        ...timeline,
        layers: [
          ...timeline.layers,
          {
            kind: "caption",
            layer: timeline.layers.length,
            timing: { startMs: 0, endMs: 500 },
            text: "invented",
          },
        ],
      }),
    });

    const rejected = await caught(
      renderFormat(request("ugc-reaction"), recording.port),
    );

    expect(rejected).toMatchObject({ code: "INVALID_CAPABILITY" });
    expect(recording.composed).toEqual([]);
  });

  it("rejects a port that returns another container", async () => {
    const recording = recordingPort({
      key: "talking-head-ugc",
      compose: () => ({ mime: "image/png", bytes: new Uint8Array([1]) }),
    });

    const rejected = await caught(
      renderFormat(request("talking-head-ugc"), recording.port),
    );

    expect(rejected).toMatchObject({ code: "INVALID_OUTPUT" });
    expect(recording.composed).toHaveLength(1);
  });
});

const red = [255, 0, 0];
const blue = [0, 0, 255];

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

/** A short synthetic colour clip, generated here and never committed. */
function clip(color: string) {
  return ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `color=${color}:s=72x128:r=30:d=2`,
    "-c:v",
    "libx264",
    "-movflags",
    "frag_keyframe+empty_moov",
    "-f",
    "mp4",
  ]);
}

function still(color: string, size = "72x128") {
  return ffmpeg([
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
  ]);
}

function tone(hz: number) {
  const wav = ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${hz}:sample_rate=48000:duration=2`,
    "-f",
    "wav",
  ]);
  // A pipe is not seekable. Finalize both RIFF chunk lengths for strict decoding.
  const data = wav.indexOf("data") + 4;
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - data - 4, data);
  return wav;
}

/** Decodes one frame and returns the middle pixel of an 8x8 region. */
function sample(bytes: Uint8Array, frame: number, x: number, y: number) {
  const rgb = ffmpeg(
    [
      "-i",
      "pipe:0",
      "-vf",
      `select=eq(n\\,${frame}),crop=8:8:${x}:${y}`,
      "-frames:v",
      "1",
      "-pix_fmt",
      "rgb24",
      "-f",
      "rawvideo",
    ],
    bytes,
  );
  const offset = 36 * 3;
  return [rgb[offset], rgb[offset + 1], rgb[offset + 2]].map((channel) =>
    channel > 180 ? 255 : channel < 50 ? 0 : channel,
  );
}

function localSource(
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

describe("product format decoded samples", () => {
  let scratch: string;
  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "product-render-"));
    vi.stubEnv("TMPDIR", scratch);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    const remaining = await readdir(scratch);
    await rm(scratch, { recursive: true, force: true });
    expect(remaining).toEqual([]);
  });

  it("decodes the claim and the answer on their own sides of the cut", async () => {
    const sources = [
      localSource(1, "scene", "video/mp4", clip("red")),
      localSource(2, "scene", "video/mp4", clip("blue")),
      localSource(3, "voiceover", "audio/wav", tone(440)),
    ];
    const cut: RenderEffectAdapter = {
      effectIds: ["scene-transition"],
      async apply({ timeline }) {
        return timeline;
      },
    };
    const port = createLocalRenderPort({
      capabilities: [capability("ugc-reaction")],
      sources,
      effects: cut,
    });

    const output = await renderFormat(
      {
        formatKey: "ugc-reaction",
        prompt: "They said it could not ship.",
        durationMs: 4_000,
        sources: sources.map(({ assetId, version, role }) => ({
          assetId,
          version,
          role,
        })),
        captions: [],
      },
      port,
    );

    expect(output.mime).toBe("video/mp4");
    // 2/5 of 4,000 ms is 1,600 ms: frame 47 still claims, frame 52 answers.
    expect(sample(output.bytes, 20, 356, 636)).toEqual(red);
    expect(sample(output.bytes, 47, 356, 636)).toEqual(red);
    expect(sample(output.bytes, 52, 356, 636)).toEqual(blue);
    expect(sample(output.bytes, 100, 356, 636)).toEqual(blue);
  }, 90_000);

  it("decodes the product close-up stacked over the presenter", async () => {
    const sources = [
      localSource(1, "scene", "video/mp4", clip("red")),
      localSource(2, "overlay", "image/png", still("blue", "288x128")),
      localSource(3, "voiceover", "audio/wav", tone(440)),
    ];
    const port = createLocalRenderPort({
      capabilities: [capability("product-spokesperson")],
      sources,
    });

    const output = await renderFormat(
      {
        formatKey: "product-spokesperson",
        prompt: "Holding the thing that fixed it.",
        durationMs: 4_000,
        sources: sources.map(({ assetId, version, role }) => ({
          assetId,
          version,
          role,
        })),
        captions: [],
      },
      port,
    );

    expect(output.mime).toBe("video/mp4");
    // The 288x128 close-up scales to 720x320 in the middle of the frame.
    expect(sample(output.bytes, 20, 356, 80)).toEqual(red);
    expect(sample(output.bytes, 20, 356, 640)).toEqual(blue);
    expect(sample(output.bytes, 110, 356, 80)).toEqual(red);
    expect(sample(output.bytes, 110, 356, 640)).toEqual(blue);
  }, 90_000);
});
