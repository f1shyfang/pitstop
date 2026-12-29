import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type RenderCapability,
  type RenderContractErrorCode,
  type RenderInput,
  type RenderOutput,
  type RenderPort,
  type RenderResolvedSource,
  type RenderSource,
  type RenderSourceInput,
  type RenderSourceMime,
  type RenderTimeline,
  renderSourceRoles,
} from "../../domain/render-contract";
import { createLocalRenderPort, type LocalRenderSource } from "./compositor";
import {
  formatKeys,
  renderFormat,
  type SlideshowSlide,
  slideshowCompositionKey,
} from "./slides";

const firstSlide = "10000000-0000-4000-8000-000000000001";
const secondSlide = "20000000-0000-4000-8000-000000000002";
const thirdSlide = "30000000-0000-4000-8000-000000000003";
const caseFoldedSlide = "abcdef00-0000-4000-8000-00000000000a";
const overlayAsset = "40000000-0000-4000-8000-000000000004";
const voiceoverAsset = "50000000-0000-4000-8000-000000000005";
const musicAsset = "60000000-0000-4000-8000-000000000006";

const slideshowCapability: RenderCapability = {
  formatKey: "slideshow",
  compositionKey: slideshowCompositionKey,
  mime: "video/mp4",
  effectIds: ["caption-overlay", "scene-transition"],
};

const savedSlides: readonly SlideshowSlide[] = [
  { assetId: firstSlide, version: 2, durationMs: 2000 },
  { assetId: secondSlide, version: 1, durationMs: 1000 },
];

type Recording = {
  port: RenderPort;
  resolved: RenderSource[];
  composed: RenderTimeline[];
};

function recordingPort(
  options: {
    capabilities?: readonly RenderCapability[];
    resolve?: (source: RenderSource) => RenderResolvedSource;
    compose?: (timeline: RenderTimeline) => RenderOutput;
  } = {},
): Recording {
  const resolved: RenderSource[] = [];
  const composed: RenderTimeline[] = [];
  const port: RenderPort = {
    capabilities: () => options.capabilities ?? [slideshowCapability],
    async resolve(source) {
      resolved.push(source);
      const settled = options.resolve?.(source);
      if (settled) return settled;
      const mime: RenderSourceMime =
        renderSourceRoles[source.role] === "audio" ? "audio/wav" : "image/png";
      return { ...source, mime, byteLength: 2048 };
    },
    async compose(timeline) {
      composed.push(timeline);
      return (
        options.compose?.(timeline) ?? {
          bytes: new Uint8Array([1, 2, 3]),
          mime: timeline.mime,
        }
      );
    },
  };
  return { port, resolved, composed };
}

function request(overrides: Partial<RenderInput> = {}): RenderInput {
  return {
    formatKey: "slideshow",
    prompt: "  Café terrace at dusk  ",
    durationMs: 3000,
    sources: [
      { assetId: musicAsset, version: 3, role: "music" },
      { assetId: secondSlide, version: 1, role: "scene" },
      { assetId: overlayAsset, version: 1, role: "overlay" },
      { assetId: firstSlide, version: 2, role: "scene" },
      { assetId: voiceoverAsset, version: 2, role: "voiceover" },
    ],
    captions: [
      { startMs: 0, endMs: 2000, text: "  First slide  " },
      { startMs: 2000, endMs: 3000, text: "Second slide" },
    ],
    ...overrides,
  };
}

function layerKey(layer: RenderTimeline["layers"][number]) {
  const span = `${layer.timing.startMs}-${layer.timing.endMs}`;
  return layer.kind === "scene"
    ? `${layer.source.role}:${layer.source.assetId}:${span}`
    : `caption:${layer.text}:${span}`;
}

describe("slideshow renderer", () => {
  it("composes only its own slug and leaves a foreign format untouched", async () => {
    const recording = recordingPort();
    await expect(
      renderFormat(request({ formatKey: "wall-of-text" }), recording.port, {
        slides: savedSlides,
      }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    expect(formatKeys).toEqual(["slideshow"]);
    expect(recording.resolved).toEqual([]);
    expect(recording.composed).toEqual([]);
  });

  it("keeps the saved order, each slide duration, the cues and the authorized audio mix", async () => {
    const recording = recordingPort();
    const output = await renderFormat(request(), recording.port, {
      slides: savedSlides,
    });

    expect(output.mime).toBe("video/mp4");
    expect(Array.from(output.bytes)).toEqual([1, 2, 3]);
    expect(recording.resolved).toEqual([
      { assetId: firstSlide, version: 2, role: "scene" },
      { assetId: secondSlide, version: 1, role: "scene" },
      { assetId: musicAsset, version: 3, role: "music" },
      { assetId: overlayAsset, version: 1, role: "overlay" },
      { assetId: voiceoverAsset, version: 2, role: "voiceover" },
    ]);
    const timeline = recording.composed[0];
    expect(timeline.prompt).toBe("Café terrace at dusk");
    expect(timeline.layers.map(layerKey)).toEqual([
      `scene:${firstSlide}:0-2000`,
      `scene:${secondSlide}:2000-3000`,
      `overlay:${overlayAsset}:0-3000`,
      "caption:First slide:0-2000",
      "caption:Second slide:2000-3000",
    ]);
    expect(
      timeline.audio.map(
        (track) =>
          `${track.source.role}:${track.gainDb}:${track.timing.startMs}-${track.timing.endMs}`,
      ),
    ).toEqual(["music:-12:0-3000", "voiceover:0:0-3000"]);
  });

  it("rejects a duplicate pin before the capability is read, the order rebuilt or a source resolved", async () => {
    const recording = recordingPort();
    const consulted: RenderCapability[][] = [];
    const port: RenderPort = {
      ...recording.port,
      capabilities: () => {
        consulted.push([slideshowCapability]);
        return [slideshowCapability];
      },
    };
    const slides: readonly SlideshowSlide[] = [
      { assetId: firstSlide, version: 1, durationMs: 2000 },
      { assetId: secondSlide, version: 1, durationMs: 1000 },
    ];

    await expect(
      renderFormat(
        request({
          sources: [
            { assetId: firstSlide, version: 99, role: "scene" },
            { assetId: firstSlide, version: 1, role: "scene" },
            { assetId: secondSlide, version: 1, role: "scene" },
          ],
        }),
        port,
        { slides },
      ),
    ).rejects.toMatchObject({ code: "DUPLICATE_SOURCE" });

    expect(consulted).toEqual([]);
    expect(recording.resolved).toEqual([]);
    expect(recording.composed).toEqual([]);
  });

  it("rejects a malformed source entry before the capability is read or a source is resolved", async () => {
    const malformed: readonly (readonly RenderSourceInput[])[] = [
      [...request().sources, null as unknown as RenderSourceInput],
      [
        ...request().sources,
        {
          assetId: 42,
          version: 1,
          role: "scene",
        } as unknown as RenderSourceInput,
      ],
    ];
    for (const sources of malformed) {
      const recording = recordingPort();
      const consulted: RenderCapability[][] = [];
      const port: RenderPort = {
        ...recording.port,
        capabilities: () => {
          consulted.push([slideshowCapability]);
          return [slideshowCapability];
        },
      };
      await expect(
        renderFormat(request({ sources }), port, { slides: savedSlides }),
      ).rejects.toMatchObject({
        name: "RenderContractError",
        code: "INVALID_SOURCE",
      });
      expect(consulted).toEqual([]);
      expect(recording.resolved).toEqual([]);
      expect(recording.composed).toEqual([]);
    }
  });

  it("rejects a port that resolves a stale version or a moving slide", async () => {
    const still = (source: RenderSource) =>
      source.role === "scene" ? "image/png" : "audio/wav";
    const cases: readonly [Recording, RenderContractErrorCode][] = [
      [
        recordingPort({
          resolve: (source) => ({
            ...source,
            version: source.version + 1,
            mime: still(source),
            byteLength: 10,
          }),
        }),
        "INVALID_VERSION",
      ],
      [
        recordingPort({
          resolve: (source) => ({
            ...source,
            mime: source.role === "scene" ? "video/mp4" : "audio/wav",
            byteLength: 10,
          }),
        }),
        "UNRESOLVED_SOURCE",
      ],
    ];
    for (const [port, code] of cases) {
      await expect(
        renderFormat(request(), port.port, { slides: savedSlides }),
      ).rejects.toMatchObject({ code });
      expect(port.composed).toEqual([]);
    }
  });

  it("rejects a capability that drifts after approval", async () => {
    const recording = recordingPort();
    let calls = 0;
    const port: RenderPort = {
      ...recording.port,
      capabilities: () => {
        calls += 1;
        return calls === 1
          ? [slideshowCapability]
          : [{ ...slideshowCapability, compositionKey: "slideshow:other" }];
      },
    };
    await expect(
      renderFormat(request(), port, { slides: savedSlides }),
    ).rejects.toMatchObject({ code: "INVALID_CAPABILITY" });
    expect(recording.composed).toEqual([]);
  });

  it("composes the checked cues when the caller mutates them in flight", async () => {
    const captions = [
      { startMs: 0, endMs: 2000, text: "  First slide  " },
      { startMs: 2000, endMs: 3000, text: "Second slide" },
    ];
    const recording = recordingPort();
    const port: RenderPort = {
      ...recording.port,
      async resolve(pin) {
        captions[0] = { ...captions[0], text: "Tampered" };
        return recording.port.resolve(pin);
      },
    };

    const output = await renderFormat(request({ captions }), port, {
      slides: savedSlides,
    });

    expect(Array.from(output.bytes)).toEqual([1, 2, 3]);
    expect(captions[0].text).toBe("Tampered");
    const composed: string[] = [];
    for (const layer of recording.composed[0].layers) {
      if (layer.kind === "caption") composed.push(layer.text);
    }
    expect(composed).toEqual(["First slide", "Second slide"]);
  });
});

const selectionRejections: readonly {
  name: string;
  code: RenderContractErrorCode;
  request: RenderInput;
  slides: readonly SlideshowSlide[];
}[] = [
  {
    name: "a saved slide the request omits",
    code: "INVALID_SOURCE",
    request: request({
      sources: [
        { assetId: secondSlide, version: 1, role: "scene" },
        { assetId: musicAsset, version: 3, role: "music" },
      ],
    }),
    slides: savedSlides,
  },
  {
    name: "a scene outside the saved set",
    code: "INVALID_SOURCE",
    request: request({
      sources: [
        ...request().sources,
        { assetId: thirdSlide, version: 1, role: "scene" },
      ],
    }),
    slides: savedSlides,
  },
  {
    name: "a slide selected with another role",
    code: "INVALID_ROLE",
    request: request({
      sources: [
        { assetId: firstSlide, version: 2, role: "overlay" },
        { assetId: secondSlide, version: 1, role: "scene" },
      ],
    }),
    slides: savedSlides,
  },
  {
    name: "a request without the scene layer",
    code: "MISSING_LAYER",
    request: request({
      sources: [
        { assetId: firstSlide, version: 2, role: "overlay" },
        { assetId: musicAsset, version: 3, role: "music" },
      ],
    }),
    slides: savedSlides,
  },
  {
    name: "a stale saved version",
    code: "INVALID_VERSION",
    request: request({
      sources: [
        { assetId: firstSlide, version: 3, role: "scene" },
        { assetId: secondSlide, version: 1, role: "scene" },
      ],
    }),
    slides: savedSlides,
  },
  {
    name: "a duplicate scene pin at another version of the saved slide",
    code: "DUPLICATE_SOURCE",
    // The last pin of `firstSlide` matches the selection, so the old rebuild
    // accepted this request and dropped the version 99 selection instead.
    request: request({
      sources: [
        { assetId: firstSlide, version: 99, role: "scene" },
        { assetId: secondSlide, version: 1, role: "scene" },
        { assetId: firstSlide, version: 1, role: "scene" },
        { assetId: musicAsset, version: 3, role: "music" },
      ],
    }),
    slides: [
      { assetId: firstSlide, version: 1, durationMs: 2000 },
      { assetId: secondSlide, version: 1, durationMs: 1000 },
    ],
  },
  {
    name: "a case-folded duplicate scene pin",
    code: "DUPLICATE_SOURCE",
    request: request({
      sources: [
        { assetId: caseFoldedSlide.toUpperCase(), version: 2, role: "scene" },
        { assetId: firstSlide, version: 2, role: "scene" },
        { assetId: caseFoldedSlide, version: 2, role: "scene" },
      ],
    }),
    slides: [
      { assetId: caseFoldedSlide, version: 2, durationMs: 2000 },
      { assetId: firstSlide, version: 2, durationMs: 1000 },
    ],
  },
  {
    name: "one asset pinned as both a slide and an overlay",
    code: "DUPLICATE_SOURCE",
    request: request({
      sources: [
        { assetId: firstSlide, version: 2, role: "scene" },
        { assetId: secondSlide, version: 1, role: "scene" },
        { assetId: firstSlide, version: 2, role: "overlay" },
      ],
    }),
    slides: savedSlides,
  },
  {
    name: "a duplicated slide",
    code: "DUPLICATE_SOURCE",
    request: request(),
    slides: [
      { assetId: firstSlide, version: 2, durationMs: 1000 },
      { assetId: firstSlide, version: 2, durationMs: 1000 },
      { assetId: secondSlide, version: 1, durationMs: 1000 },
    ],
  },
  {
    name: "an empty saved set",
    code: "INVALID_SOURCE",
    request: request(),
    slides: [],
  },
  {
    name: "saved durations that do not fill the render",
    code: "INVALID_DURATION",
    request: request(),
    slides: [
      { assetId: firstSlide, version: 2, durationMs: 2000 },
      { assetId: secondSlide, version: 1, durationMs: 500 },
    ],
  },
  {
    name: "a slide without a whole positive duration",
    code: "INVALID_DURATION",
    request: request(),
    slides: [
      { assetId: firstSlide, version: 2, durationMs: 0 },
      { assetId: secondSlide, version: 1, durationMs: 3000 },
    ],
  },
  {
    name: "more slides than the composition accepts",
    code: "INVALID_SOURCE",
    request: request(),
    slides: Array.from({ length: 11 }, (_, index) => ({
      assetId: `70000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      version: 1,
      durationMs: 300,
    })),
  },
  {
    name: "a caption cue across a slide cut",
    code: "INVALID_TIMING",
    request: request({
      captions: [{ startMs: 1500, endMs: 2500, text: "Across the cut" }],
    }),
    slides: savedSlides,
  },
];

describe("slideshow selection rejections", () => {
  for (const rejection of selectionRejections) {
    it(`rejects ${rejection.name} before any source is resolved`, async () => {
      const recording = recordingPort();
      await expect(
        renderFormat(rejection.request, recording.port, {
          slides: rejection.slides,
        }),
      ).rejects.toMatchObject({ code: rejection.code });
      expect(recording.resolved).toEqual([]);
      expect(recording.composed).toEqual([]);
    });
  }
});

const capabilityRejections: readonly {
  name: string;
  code: RenderContractErrorCode;
  capabilities: readonly RenderCapability[];
}[] = [
  {
    name: "an absent slideshow capability",
    code: "UNSUPPORTED_FORMAT",
    capabilities: [],
  },
  {
    name: "another composition key",
    code: "INVALID_CAPABILITY",
    capabilities: [
      { ...slideshowCapability, compositionKey: "slideshow:other" },
    ],
  },
  {
    name: "another container",
    code: "INVALID_CAPABILITY",
    capabilities: [{ ...slideshowCapability, mime: "image/png" }],
  },
  {
    name: "a capability that omits caption overlap",
    code: "MISSING_CAPABILITY",
    capabilities: [{ ...slideshowCapability, effectIds: ["scene-transition"] }],
  },
  {
    // A misconfigured port may hand the renderer values outside its union.
    name: "a capability without a composition key",
    code: "INVALID_CAPABILITY",
    capabilities: [
      {
        ...slideshowCapability,
        compositionKey: undefined as unknown as string,
      },
    ],
  },
];

describe("slideshow capability rejections", () => {
  for (const rejection of capabilityRejections) {
    it(`rejects ${rejection.name} before any effect runs`, async () => {
      const recording = recordingPort({ capabilities: rejection.capabilities });
      await expect(
        renderFormat(request(), recording.port, { slides: savedSlides }),
      ).rejects.toMatchObject({ code: rejection.code });
      expect(recording.resolved).toEqual([]);
      expect(recording.composed).toEqual([]);
    });
  }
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

function slide(assetId: string, color: string): LocalRenderSource {
  const bytes = ffmpeg([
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
  return {
    assetId,
    version: 1,
    role: "scene",
    mime: "image/png",
    byteLength: bytes.byteLength,
    bytes,
  };
}

function tone(assetId: string, hz: number): LocalRenderSource {
  const bytes = ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${hz}:sample_rate=48000:duration=2`,
    "-f",
    "wav",
  ]);
  // A pipe is not seekable. Finalize both RIFF chunk lengths for strict decoding.
  const data = bytes.indexOf("data") + 4;
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.writeUInt32LE(bytes.length - data - 4, data);
  return {
    assetId,
    version: 1,
    role: "music",
    mime: "audio/wav",
    byteLength: bytes.byteLength,
    bytes,
  };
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

const red = [255, 0, 0];
const blue = [0, 0, 255];
const lime = [0, 255, 0];

describe("slideshow local composition", () => {
  let scratch: string;
  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "slides-test-"));
    vi.stubEnv("TMPDIR", scratch);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    const remaining = await readdir(scratch);
    await rm(scratch, { recursive: true, force: true });
    expect(remaining).toEqual([]);
  });

  it("decodes the saved slide spans, its cue and its mixed tone", async () => {
    const slides: readonly SlideshowSlide[] = [
      { assetId: firstSlide, version: 1, durationMs: 1000 },
      { assetId: secondSlide, version: 1, durationMs: 1500 },
      { assetId: thirdSlide, version: 1, durationMs: 500 },
    ];
    const sources: LocalRenderSource[] = [
      slide(firstSlide, "red"),
      slide(secondSlide, "blue"),
      slide(thirdSlide, "lime"),
      tone(musicAsset, 500),
    ];
    const port = createLocalRenderPort({
      capabilities: [slideshowCapability],
      sources,
    });

    const output = await renderFormat(
      request({
        durationMs: 3000,
        // Listed out of saved order: the decoded spans must follow the set.
        sources: [
          { assetId: thirdSlide, version: 1, role: "scene" },
          { assetId: musicAsset, version: 1, role: "music" },
          { assetId: firstSlide, version: 1, role: "scene" },
          { assetId: secondSlide, version: 1, role: "scene" },
        ],
        captions: [{ startMs: 200, endMs: 900, text: "Slide one" }],
      }),
      port,
      { slides },
    );

    expect(output.mime).toBe("video/mp4");
    const rgb = frames(output.bytes);
    expect(rgb.length).toBe(90 * 64 * 3);
    expect([10, 45, 80].map((frame) => pixel(rgb, frame))).toEqual([
      red,
      blue,
      lime,
    ]);

    const caption = ffmpeg(
      [
        "-i",
        "pipe:0",
        "-vf",
        "crop=720:120:0:1160",
        "-frames:v",
        "31",
        "-pix_fmt",
        "gray",
        "-f",
        "rawvideo",
      ],
      output.bytes,
    );
    const lit = (frame: number) =>
      caption
        .subarray(frame * 720 * 120, (frame + 1) * 720 * 120)
        .some((value) => value > 180);
    expect([2, 8, 20, 30].map(lit)).toEqual([false, true, true, false]);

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
    function amplitude(ms: number, hz: number) {
      let sin = 0;
      let cos = 0;
      for (let i = 0; i < 2400; i++) {
        const sample = pcm.readFloatLE(4 * (ms * 48 + i));
        const angle = (2 * Math.PI * hz * i) / 48000;
        sin += sample * Math.sin(angle);
        cos += sample * Math.cos(angle);
      }
      return Math.hypot(sin, cos) / 1200;
    }
    expect(pcm.length / 4).toBeGreaterThanOrEqual(144000);
    expect(amplitude(1500, 500)).toBeGreaterThan(0.01);
    expect(amplitude(1500, 900)).toBeLessThan(0.005);
  }, 60_000);
});
