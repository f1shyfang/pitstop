import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  type RenderCapability,
  RenderContractError,
  type RenderEffectAdapter,
  type RenderInput,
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
  hookDemoCapability,
  hookDemoCompositionKey,
  renderFormat,
} from "./stitch";

const assetId = (slot: number) =>
  `00000000-0000-4000-8000-${String(slot).padStart(12, "0")}`;

const hookClip = assetId(1);
const demoClip = assetId(2);
const brandLayer = assetId(3);
const narration = assetId(4);

const pin = (id: string, role: string, version = 2) => ({
  assetId: id,
  version,
  role,
});

const cut = { hookDurationMs: 5_000 };

type Pin = Readonly<{
  assetId: string;
  role: RenderSourceRole;
  mime: RenderSourceMime;
  version?: number;
}>;

const clips: readonly Pin[] = [
  { assetId: hookClip, role: "scene", mime: "video/mp4" },
  { assetId: demoClip, role: "scene", mime: "video/mp4" },
];

/** Bytes a stubbed port hands back for the timeline it was given. */
type Stub = (timeline: RenderTimeline) => Uint8Array;

type RecordingOptions = Readonly<{
  sources?: readonly Pin[];
  capabilities?: readonly RenderCapability[];
  bytes?: Stub;
  effects?: RenderEffectAdapter;
}>;

type Recording = Readonly<{
  resolved: RenderSource[];
  timelines: RenderTimeline[];
}>;

/** A port that records what the contract hands it and answers from fixtures. */
function recordingPort(options: RecordingOptions = {}) {
  const sources = options.sources ?? clips;
  const capabilities = options.capabilities ?? [hookDemoCapability];
  const bytes = options.bytes ?? delivered;
  const recording: Recording = { resolved: [], timelines: [] };
  const port: RenderPort = {
    capabilities: () => capabilities,
    effects: options.effects,
    async resolve(source) {
      recording.resolved.push(source);
      const match = sources.find((entry) => entry.assetId === source.assetId);
      if (!match) {
        throw new RenderContractError("UNRESOLVED_SOURCE", "Unstubbed pin.");
      }
      const resolved: RenderResolvedSource = {
        assetId: match.assetId,
        version: match.version ?? 2,
        role: match.role,
        mime: match.mime,
        byteLength: 12,
      };
      return resolved;
    },
    async compose(timeline) {
      recording.timelines.push(timeline);
      return { mime: timeline.mime, bytes: bytes(timeline) };
    },
  };
  return { port, recording };
}

function request(overrides: Partial<RenderInput> = {}): RenderInput {
  return {
    formatKey: "video-hook-and-demo",
    prompt: "Two approved clips, joined once.",
    durationMs: 15_000,
    sources: [
      { assetId: hookClip, version: 2, role: "scene" },
      { assetId: demoClip, version: 2, role: "scene" },
    ],
    captions: [],
    ...overrides,
  };
}

const ZERO = [0, 0, 0, 0];
const RESERVED = Array.from({ length: 12 }, () => 0);

function u32(value: number) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value);
  return Array.from(bytes);
}

function asciiBytes(text: string) {
  return Array.from(text, (char) => char.charCodeAt(0));
}

function box(type: string, ...parts: number[][]) {
  const body = parts.flat();
  return [...u32(body.length + 8), ...asciiBytes(type), ...body];
}

function mdhd(timescale: number, durationMs: number) {
  const ticks = Math.round((durationMs * timescale) / 1000);
  const language = u32(0x55c40000);
  const body = [ZERO, u32(0), u32(0), u32(timescale), u32(ticks), language];
  return box("mdhd", ...body);
}

function hdlr(handler: string) {
  return box("hdlr", ZERO, u32(0), asciiBytes(handler), RESERVED, [0]);
}

function track(handler: string, timescale: number, durationMs: number) {
  const media = box("mdia", mdhd(timescale, durationMs), hdlr(handler));
  return box("trak", media);
}

function container(...tracks: number[][]) {
  const header = box("mvhd", ZERO, u32(0), u32(0), u32(1000), u32(1));
  return Uint8Array.from([
    ...box("ftyp", asciiBytes("isom"), u32(512), asciiBytes("isomiso2")),
    ...box("moov", header, ...tracks),
  ]);
}

/** The container a stubbed port hands back for a timeline it composed. */
function delivered(timeline: RenderTimeline) {
  const video = track("vide", 1000, timeline.durationMs);
  if (timeline.audio.length === 0) return container(video);
  return container(video, track("soun", 48_000, timeline.durationMs));
}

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
    { input, timeout: 60_000, maxBuffer: 8 * 1024 * 1024 },
  );
}

function local(
  id: string,
  role: RenderSourceRole,
  mime: RenderSourceMime,
  bytes: Uint8Array,
): LocalRenderSource {
  return {
    assetId: id,
    version: 2,
    role,
    mime,
    byteLength: bytes.byteLength,
    bytes,
  };
}

function clip(id: string, color: string, seconds = 5) {
  return local(
    id,
    "scene",
    "video/mp4",
    ffmpeg([
      "-f",
      "lavfi",
      "-i",
      `color=${color}:s=72x128:r=30:d=${seconds}`,
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "frag_keyframe+empty_moov",
      "-f",
      "mp4",
    ]),
  );
}

/** One plain sine bed. A pipe is not seekable, so finalize both RIFF sizes. */
function tone(hz: number, seconds: number) {
  const wav = ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${hz}:sample_rate=48000:duration=${seconds}`,
    "-f",
    "wav",
  ]);
  const data = wav.indexOf("data") + 4;
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - data - 4, data);
  return wav;
}

function decodeFrames(bytes: Uint8Array) {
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

describe("video hook and demo composition", () => {
  it("joins every catalog slug once at the selected cut", async () => {
    for (const formatKey of formatKeys) {
      const { port, recording } = recordingPort();
      const output = await renderFormat(request({ formatKey }), port, cut);
      expect(output.mime).toBe("video/mp4");
      expect(recording.resolved.map((source) => source.assetId)).toEqual([
        hookClip,
        demoClip,
      ]);
      // One compose call carries the whole join: the clips are never rendered
      // separately and stitched by the caller.
      expect(recording.timelines).toHaveLength(1);
      const [timeline] = recording.timelines;
      expect(timeline.formatKey).toBe(formatKey);
      expect(timeline.compositionKey).toBe(hookDemoCompositionKey);
      expect(timeline.durationMs).toBe(15_000);
      expect(
        timeline.layers.flatMap((layer) =>
          layer.kind === "scene" ? [layer.source.assetId] : [],
        ),
      ).toEqual([hookClip, demoClip]);
      expect(timeline.layers.map((layer) => layer.timing)).toEqual([
        { startMs: 0, endMs: 5_000 },
        { startMs: 5_000, endMs: 15_000 },
      ]);
    }
  });

  it("keeps the brand layer, cues and audio bed on their contract timing", async () => {
    const { port, recording } = recordingPort({
      sources: [
        ...clips,
        { assetId: brandLayer, role: "brand", mime: "image/png" },
        { assetId: narration, role: "voiceover", mime: "audio/wav" },
      ],
    });
    await renderFormat(
      request({
        sources: [
          { assetId: hookClip, version: 2, role: "scene" },
          { assetId: demoClip, version: 2, role: "scene" },
          { assetId: brandLayer, version: 2, role: "brand" },
          { assetId: narration, version: 2, role: "voiceover" },
        ],
        captions: [
          { startMs: 200, endMs: 2_000, text: "the hook" },
          { startMs: 6_000, endMs: 9_000, text: "the demo" },
        ],
      }),
      port,
      cut,
    );
    const [timeline] = recording.timelines;
    expect(timeline.layers.map((layer) => layer.timing)).toEqual([
      { startMs: 0, endMs: 5_000 },
      { startMs: 5_000, endMs: 15_000 },
      { startMs: 0, endMs: 15_000 },
      { startMs: 200, endMs: 2_000 },
      { startMs: 6_000, endMs: 9_000 },
    ]);
    expect(
      timeline.layers.flatMap((layer) =>
        layer.kind === "caption" ? [layer.text] : [],
      ),
    ).toEqual(["the hook", "the demo"]);
    expect(timeline.audio).toHaveLength(1);
    expect(timeline.audio[0].timing).toEqual({ startMs: 0, endMs: 15_000 });
    expect(timeline.audio[0].gainDb).toBe(0);
  });

  it("joins the request's first clip as the hook when other roles come first", async () => {
    const { port, recording } = recordingPort({
      sources: [
        { assetId: brandLayer, role: "brand", mime: "image/png" },
        ...clips,
      ],
    });
    await renderFormat(
      request({
        sources: [
          { assetId: brandLayer, version: 2, role: "brand" },
          { assetId: hookClip, version: 2, role: "scene" },
          { assetId: demoClip, version: 2, role: "scene" },
        ],
      }),
      port,
      cut,
    );
    const [timeline] = recording.timelines;
    expect(
      timeline.layers.flatMap((layer) =>
        layer.kind === "scene" ? [layer.source.assetId] : [],
      ),
    ).toEqual([hookClip, demoClip, brandLayer]);
    expect(timeline.layers.map((layer) => layer.timing)).toEqual([
      { startMs: 0, endMs: 5_000 },
      { startMs: 5_000, endMs: 15_000 },
      { startMs: 0, endMs: 15_000 },
    ]);
  });

  it("rejects anything but exactly two approved clips before resolving", async () => {
    const cases: readonly (readonly [RenderInput["sources"], string])[] = [
      [[pin(hookClip, "scene")], "MISSING_LAYER"],
      [
        [
          pin(hookClip, "scene"),
          pin(demoClip, "scene"),
          pin(assetId(5), "scene"),
        ],
        "MISSING_LAYER",
      ],
      [[pin(hookClip, "scene"), pin(demoClip, "overlay")], "INVALID_ROLE"],
      [
        [
          pin(hookClip, "scene"),
          pin(demoClip, "scene"),
          pin(brandLayer, "brand"),
          pin(assetId(6), "brand"),
        ],
        "INVALID_ROLE",
      ],
      [[pin(narration, "voiceover")], "MISSING_LAYER"],
      [[pin(hookClip, "scene"), pin(demoClip, "music")], "MISSING_LAYER"],
    ];
    for (const [sources, code] of cases) {
      const { port, recording } = recordingPort();
      await expect(
        renderFormat(request({ sources }), port, cut),
      ).rejects.toMatchObject({ code });
      expect(recording.resolved).toEqual([]);
      expect(recording.timelines).toEqual([]);
    }
  });

  it("rejects output lengths and cuts outside the catalog", async () => {
    const cases: readonly (readonly [RenderInput, number, string])[] = [
      [request({ durationMs: 5_000 }), 1_000, "INVALID_DURATION"],
      [request({ durationMs: 10_000 }), 5_000, "INVALID_DURATION"],
      [request(), 0, "INVALID_TIMING"],
      [request(), 1_234, "INVALID_TIMING"],
      [request(), 5_000.5, "INVALID_TIMING"],
      [request(), 14_500, "INVALID_TIMING"],
      [request(), 31_000, "INVALID_TIMING"],
      [request({ durationMs: 60_000 }), 20_000, "INVALID_TIMING"],
    ];
    for (const [input, hookDurationMs, code] of cases) {
      const { port, recording } = recordingPort();
      await expect(
        renderFormat(input, port, { hookDurationMs }),
      ).rejects.toMatchObject({ code });
      expect(recording.resolved).toEqual([]);
    }
  });

  it("accepts the lengths and cuts the catalog allows", async () => {
    const allowed: readonly (readonly [number, number])[] = [
      [15_000, 1_000],
      [15_000, 5_000],
      [30_000, 1_000],
      [30_000, 29_000],
      [60_000, 30_000],
    ];
    for (const [durationMs, hookDurationMs] of allowed) {
      const { port, recording } = recordingPort();
      const output = await renderFormat(request({ durationMs }), port, {
        hookDurationMs,
      });
      expect(output.mime).toBe("video/mp4");
      const [timeline] = recording.timelines;
      expect(timeline.layers.map((layer) => layer.timing)).toEqual([
        { startMs: 0, endMs: hookDurationMs },
        { startMs: hookDurationMs, endMs: durationMs },
      ]);
    }
  });

  it("only renders through a port that authorizes the composition", async () => {
    const capability = (overrides: Partial<RenderCapability> = {}) => [
      { ...hookDemoCapability, ...overrides },
    ];
    const cases: readonly (readonly [RenderCapability[], string])[] = [
      [[], "UNSUPPORTED_FORMAT"],
      [capability({ mime: "image/png" }), "INVALID_CAPABILITY"],
      [capability({ compositionKey: "generic" }), "INVALID_CAPABILITY"],
      [capability({ effectIds: [] }), "MISSING_CAPABILITY"],
      [capability({ effectIds: ["scene-transition"] }), "MISSING_CAPABILITY"],
      [[hookDemoCapability, hookDemoCapability], "INVALID_CAPABILITY"],
    ];
    for (const [capabilities, code] of cases) {
      const { port, recording } = recordingPort({ capabilities });
      await expect(renderFormat(request(), port, cut)).rejects.toMatchObject({
        code,
      });
      expect(recording.resolved).toEqual([]);
      expect(recording.timelines).toEqual([]);
    }
    const other = recordingPort();
    await expect(
      renderFormat(request({ formatKey: "speaking-hook" }), other.port, cut),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    expect(other.recording.resolved).toEqual([]);
  });

  it("rejects a stale pin or a clip that cannot play its role", async () => {
    const stale = recordingPort({
      sources: [
        { assetId: hookClip, role: "scene", mime: "video/mp4", version: 3 },
        { assetId: demoClip, role: "scene", mime: "video/mp4" },
      ],
    });
    await expect(
      renderFormat(request(), stale.port, cut),
    ).rejects.toMatchObject({ code: "INVALID_VERSION" });
    expect(stale.recording.resolved).toHaveLength(1);
    expect(stale.recording.timelines).toEqual([]);

    const cases: readonly {
      sources: readonly Pin[];
      input: RenderInput;
      code: string;
    }[] = [
      {
        sources: [
          { assetId: hookClip, role: "scene", mime: "image/png" },
          { assetId: demoClip, role: "scene", mime: "video/mp4" },
        ],
        input: request(),
        code: "UNRESOLVED_SOURCE",
      },
      {
        sources: [
          ...clips,
          { assetId: brandLayer, role: "brand", mime: "video/mp4" },
        ],
        input: request({
          sources: [
            { assetId: hookClip, version: 2, role: "scene" },
            { assetId: demoClip, version: 2, role: "scene" },
            { assetId: brandLayer, version: 2, role: "brand" },
          ],
        }),
        code: "UNRESOLVED_SOURCE",
      },
      {
        sources: [
          { assetId: hookClip, role: "scene", mime: "video/mp4" },
          { assetId: demoClip, role: "brand", mime: "video/mp4" },
        ],
        input: request(),
        code: "INVALID_ROLE",
      },
    ];
    for (const { sources, input, code } of cases) {
      const { port, recording } = recordingPort({ sources });
      await expect(renderFormat(input, port, cut)).rejects.toMatchObject({
        code,
      });
      expect(recording.timelines).toEqual([]);
    }
  });

  it("rejects a caption cue that crosses the cut", async () => {
    const crossing = recordingPort();
    await expect(
      renderFormat(
        request({
          captions: [{ startMs: 4_000, endMs: 6_000, text: "straddles" }],
        }),
        crossing.port,
        cut,
      ),
    ).rejects.toMatchObject({ code: "INVALID_TIMING" });
    expect(crossing.recording.resolved).toEqual([]);

    const inside = recordingPort();
    await expect(
      renderFormat(
        request({
          captions: [{ startMs: 5_000, endMs: 6_000, text: "the demo" }],
        }),
        inside.port,
        cut,
      ),
    ).resolves.toMatchObject({ mime: "video/mp4" });
  });

  it("refuses a port treatment that breaks the bed or crosses the cut", async () => {
    const effects: readonly RenderEffectAdapter[] = [
      {
        effectIds: ["caption-overlay"],
        async apply({ timeline }) {
          return {
            ...timeline,
            audio: timeline.audio.map((track) => ({
              ...track,
              timing: { startMs: 0, endMs: 4_000 },
            })),
          };
        },
      },
      {
        effectIds: ["caption-overlay"],
        async apply({ timeline }) {
          return {
            ...timeline,
            layers: timeline.layers.map((layer) =>
              layer.kind === "caption"
                ? { ...layer, timing: { startMs: 4_500, endMs: 6_500 } }
                : layer,
            ),
          };
        },
      },
    ];
    const input = request({
      sources: [
        { assetId: hookClip, version: 2, role: "scene" },
        { assetId: demoClip, version: 2, role: "scene" },
        { assetId: narration, version: 2, role: "voiceover" },
      ],
      captions: [{ startMs: 200, endMs: 2_000, text: "the hook" }],
    });
    const sources: readonly Pin[] = [
      ...clips,
      { assetId: narration, role: "voiceover", mime: "audio/wav" },
    ];
    for (const adapter of effects) {
      const { port, recording } = recordingPort({ sources, effects: adapter });
      await expect(renderFormat(input, port, cut)).rejects.toMatchObject({
        code: "INVALID_TIMING",
      });
      expect(recording.timelines).toEqual([]);
    }
  });

  it("verifies the delivered container keeps one joined track and one bed", async () => {
    const input = request({
      sources: [
        { assetId: hookClip, version: 2, role: "scene" },
        { assetId: demoClip, version: 2, role: "scene" },
        { assetId: narration, version: 2, role: "voiceover" },
      ],
    });
    const sources: readonly Pin[] = [
      ...clips,
      { assetId: narration, role: "voiceover", mime: "audio/wav" },
    ];
    const rejected = async (bytes: Stub) => {
      const { port, recording } = recordingPort({ sources, bytes });
      await expect(renderFormat(input, port, cut)).rejects.toMatchObject({
        code: "INVALID_OUTPUT",
      });
      // The container check runs after the one compose call, never instead.
      expect(recording.timelines).toHaveLength(1);
    };
    await rejected((timeline) =>
      container(
        track("vide", 1000, timeline.durationMs),
        track("soun", 48_000, timeline.durationMs - 4_000),
      ),
    );
    await rejected((timeline) =>
      container(
        track("vide", 1000, timeline.durationMs),
        track("vide", 1000, timeline.durationMs),
        track("soun", 48_000, timeline.durationMs),
      ),
    );
    await rejected(() => container(track("vide", 1000, 5_000)));
    await rejected(() => Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]));

    const unexpected = recordingPort({
      bytes: (timeline) =>
        container(
          track("vide", 1000, timeline.durationMs),
          track("soun", 48_000, timeline.durationMs),
        ),
    });
    await expect(
      renderFormat(request(), unexpected.port, cut),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });

    const joined = recordingPort();
    await expect(
      renderFormat(request(), joined.port, cut),
    ).resolves.toMatchObject({ mime: "video/mp4" });
  });

  it("reads a delivered container that starts inside a larger buffer", async () => {
    // A port may hand back a view, so the box scan must honour its offset.
    const viewed = (bytes: Uint8Array) => {
      const backing = new Uint8Array(bytes.byteLength + 8);
      backing.set(bytes, 8);
      return backing.subarray(8);
    };
    const joined = recordingPort({
      bytes: (timeline) => viewed(delivered(timeline)),
    });
    await expect(
      renderFormat(request(), joined.port, cut),
    ).resolves.toMatchObject({ mime: "video/mp4" });

    const short = recordingPort({
      bytes: (timeline) =>
        viewed(container(track("vide", 1000, timeline.durationMs - 4_000))),
    });
    await expect(
      renderFormat(request(), short.port, cut),
    ).rejects.toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it("reports an unresolved pin when the port answers with nothing", async () => {
    let composed = false;
    const port: RenderPort = {
      capabilities: () => [hookDemoCapability],
      async resolve() {
        return undefined as unknown as RenderResolvedSource;
      },
      async compose() {
        composed = true;
        return { mime: "video/mp4", bytes: new Uint8Array([1]) };
      },
    };
    await expect(renderFormat(request(), port, cut)).rejects.toMatchObject({
      code: "UNRESOLVED_SOURCE",
    });
    expect(composed).toBe(false);
  });
});

describe("real local sample", { timeout: 120_000 }, () => {
  it("renders one joined and decodable hook and demo with an unbroken bed", async () => {
    const sources: readonly LocalRenderSource[] = [
      clip(hookClip, "red"),
      clip(demoClip, "blue"),
      local(narration, "voiceover", "audio/wav", tone(500, 15)),
    ];
    const output = await renderFormat(
      request({
        sources: [
          { assetId: hookClip, version: 2, role: "scene" },
          { assetId: demoClip, version: 2, role: "scene" },
          { assetId: narration, version: 2, role: "voiceover" },
        ],
        captions: [{ startMs: 6_000, endMs: 9_000, text: "the demo" }],
      }),
      createLocalRenderPort({ capabilities: [hookDemoCapability], sources }),
      cut,
    );
    expect(output.mime).toBe("video/mp4");

    // Both 72x128 clips are normalized onto the one 720x1280 canvas.
    const first = ffmpeg(
      [
        "-i",
        "pipe:0",
        "-vf",
        "select=eq(n\\,0)",
        "-pix_fmt",
        "rgb24",
        "-f",
        "rawvideo",
      ],
      output.bytes,
    );
    expect(first.length).toBe(720 * 1280 * 3);

    const rgb = decodeFrames(output.bytes);
    const count = rgb.length / (64 * 3);
    expect(count).toBeGreaterThanOrEqual(450);
    expect(count).toBeLessThanOrEqual(451);
    // Frame 150 is the first frame at the cut; 149 is the last of the hook.
    expect([1, 149].map((frame) => pixel(rgb, frame))).toEqual([red, red]);
    expect([150, count - 1].map((frame) => pixel(rgb, frame))).toEqual([
      blue,
      blue,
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
        "8000",
        "-f",
        "f32le",
      ],
      output.bytes,
    );
    const samples = pcm.length / 4;
    expect(samples / 8000).toBeGreaterThanOrEqual(14.9);
    const window = 800;
    const edge = 2 * window;
    let loudest = 0;
    let quietest = Number.POSITIVE_INFINITY;
    for (let start = edge; start + window <= samples - edge; start += window) {
      let squares = 0;
      for (let index = start; index < start + window; index += 1) {
        squares += pcm.readFloatLE(index * 4) ** 2;
      }
      const level = Math.sqrt(squares / window);
      loudest = Math.max(loudest, level);
      quietest = Math.min(quietest, level);
    }
    expect(loudest).toBeGreaterThan(0.05);
    expect(quietest).toBeGreaterThan(loudest * 0.2);

    // The cue belongs to the demo side of the join and is drawn there only:
    // frames 45, 179, 180, 181, 269 and 270.
    const panel = ffmpeg(
      [
        "-i",
        "pipe:0",
        "-vf",
        "crop=720:120:0:1160,select=eq(n\\,45)" +
          "+between(n\\,179\\,181)+between(n\\,269\\,270)",
        "-fps_mode",
        "passthrough",
        "-pix_fmt",
        "gray",
        "-f",
        "rawvideo",
      ],
      output.bytes,
    );
    const lit = (index: number) =>
      panel
        .subarray(index * 720 * 120, (index + 1) * 720 * 120)
        .some((value) => value > 180);
    expect([0, 1, 2, 3, 4, 5].map(lit)).toEqual([
      false,
      false,
      true,
      true,
      true,
      false,
    ]);
  });
});
