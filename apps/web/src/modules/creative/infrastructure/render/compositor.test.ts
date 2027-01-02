import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type RenderCapability,
  type RenderEffectAdapter,
  type RenderInput,
  type RenderSourceMime,
  type RenderSourceRole,
  render,
} from "../../domain/render-contract";
import {
  createLocalRenderPort,
  type LocalRenderSource,
  type LocalScene,
} from "./compositor";

const capabilities: RenderCapability[] = [
  { formatKey: "still", compositionKey: "single", mime: "image/png" },
  {
    formatKey: "clip",
    compositionKey: "timed",
    mime: "video/mp4",
    effectIds: ["scene-transition", "caption-overlay"],
  },
];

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

function image(id: number, color: string, role: RenderSourceRole = "scene") {
  return source(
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

function input(sources: LocalRenderSource[], durationMs = 1000): RenderInput {
  return {
    formatKey: durationMs ? "clip" : "still",
    prompt: "test",
    durationMs,
    captions: [],
    sources: sources.map(({ assetId, version, role }) => ({
      assetId,
      version,
      role,
    })),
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

describe("bounded local render port", () => {
  let scratch: string;
  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "compositor-test-"));
    vi.stubEnv("TMPDIR", scratch);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    const remaining = await readdir(scratch);
    await rm(scratch, { recursive: true, force: true });
    expect(remaining).toEqual([]);
  });

  function cardRenderer() {
    const sources = [image(1, "black")];
    const card = {
      formatKey: "wall-of-text",
      compositionKey: "wall-of-text:text-raster",
      mime: "image/png",
    } as const;
    const port = createLocalRenderPort({ capabilities: [card], sources });
    const draw = async (prompt: string) => {
      const out = await render(
        { ...input(sources, 0), formatKey: card.formatKey, prompt },
        port,
      );
      expect(out.mime).toBe("image/png");
      return ffmpeg(
        ["-i", "pipe:0", "-pix_fmt", "gray", "-f", "rawvideo"],
        out.bytes,
      );
    };
    return draw;
  }

  it("renders a literal text card without turning it into a movie", async () => {
    const draw = cardRenderer();
    const pixels = await draw("%{bogus}':;[v0],\\$\nSecond line");
    expect(pixels.length).toBe(720 * 1280);
    expect(pixels.some((value) => value > 200)).toBe(true);
    expect(pixels.equals(await draw("Changed prompt"))).toBe(false);
    const lines = await draw("First\nSecond\nThird");
    expect((await draw("First\fSecond\vThird")).equals(lines)).toBe(true);
    await expect(draw("unsafe\0text")).rejects.toMatchObject({
      code: "INVALID_PROMPT",
    });
  });

  it("uses covered accents and supplementary letters and rejects missing glyphs", async () => {
    const draw = cardRenderer();
    expect((await draw("𝚂𝙰𝙻𝙴")).equals(await draw("𝚆𝙴𝙴𝙺"))).toBe(false);
    expect((await draw("Café ".repeat(326))).some((value) => value > 200)).toBe(
      true,
    );
    await expect(draw("missing \u{20000}")).rejects.toMatchObject({
      code: "INVALID_PROMPT",
    });
  });

  it("distinguishes Han and Hangul glyphs or refuses to draw missing characters", async () => {
    const draw = cardRenderer();
    if (!existsSync("/usr/share/fonts/opentype/unifont/unifont.otf")) {
      await expect(draw("日本語")).rejects.toMatchObject({
        code: "INVALID_PROMPT",
      });
      return;
    }
    expect(
      (await draw(`朝 ${"word ".repeat(326)}`)).some((value) => value > 200),
    ).toBe(true);
    expect((await draw("日本語")).equals(await draw("你好嗎"))).toBe(false);
    expect((await draw("한글")).equals(await draw("서울"))).toBe(false);
  });

  async function composite(
    settings: Partial<
      Pick<LocalScene, "placement" | "visibleSpans" | "fadeOutMs">
    >[],
  ) {
    const sources = [image(1, "red"), image(2, "blue")].slice(
      0,
      settings.length,
    );
    const port = createLocalRenderPort({ capabilities, sources });
    const layers: LocalScene[] = sources.map(
      ({ bytes: _, ...source }, layer) => ({
        kind: "scene",
        layer,
        source,
        timing: { startMs: 0, endMs: 1000 },
        ...settings[layer],
      }),
    );
    const out = await port.compose({
      formatKey: "clip",
      compositionKey: "timed",
      mime: "video/mp4",
      durationMs: 1000,
      prompt: "layout",
      layers,
      audio: [],
    });
    return frames(out.bytes);
  }

  it("keeps both opaque speakers visible and the corner inset off the demo center", async () => {
    const split = await composite([
      { placement: "left" },
      { placement: "right" },
    ]);
    const at = (rgb: Buffer, x: number, y: number) => {
      const off = (y * 8 + x) * 3;
      return [rgb[off], rgb[off + 2]];
    };
    const [left, right] = [at(split, 1, 4), at(split, 6, 4)];
    expect(left[0]).toBeGreaterThan(210);
    expect(right[1]).toBeGreaterThan(210);
    const corner = await composite([{}, { placement: "bottom-right" }]);
    expect(at(corner, 3, 5)[0]).toBeGreaterThan(210);
    expect(at(corner, 6, 5)[1]).toBeGreaterThan(180);
  });

  it("switches back to each speaker across four timed turns", async () => {
    const rgb = await composite([
      {
        visibleSpans: [
          { startMs: 0, endMs: 250 },
          { startMs: 500, endMs: 750 },
        ],
      },
      {
        visibleSpans: [
          { startMs: 250, endMs: 500 },
          { startMs: 750, endMs: 1000 },
        ],
      },
    ]);
    expect([7, 8, 14, 15, 22, 23].map((frame) => pixel(rgb, frame))).toEqual([
      red,
      blue,
      blue,
      red,
      red,
      blue,
    ]);
  });

  it("fades a held frame over its outgoing transition", async () => {
    const rgb = await composite([{ fadeOutMs: 400 }]);
    const channel = (n: number) => rgb[(n * 64 + 36) * 3];
    expect(channel(17)).toBeGreaterThan(220);
    expect(channel(24)).toBeLessThan(170);
    expect(channel(24)).toBeGreaterThan(80);
    expect(channel(29)).toBeLessThan(45);
  });

  it("fades only the departing speaker, including a held still", async () => {
    const rgb = await composite([
      { placement: "left" },
      { placement: "right", fadeOutMs: 400 },
    ]);
    const left = (n: number) => rgb[(n * 64 + 33) * 3];
    const right = (n: number) => rgb[(n * 64 + 38) * 3 + 2];
    expect(left(17)).toBeGreaterThan(210);
    expect(left(29)).toBeGreaterThan(210);
    expect(right(17)).toBeGreaterThan(210);
    expect(right(29)).toBeLessThan(45);
  });

  it("rejects unsupported layout instructions before starting the encoder", async () => {
    for (const invalid of [
      { placement: "other" as "left" },
      { fadeOutMs: 1001 },
      {
        visibleSpans: [
          { startMs: 50, endMs: 90 },
          { startMs: 60, endMs: 100 },
        ],
      },
    ]) {
      await expect(composite([invalid])).rejects.toMatchObject({
        name: "RenderContractError",
      });
    }
  });

  it("owns the pinned bytes and outputs a single decoded PNG", async () => {
    const sources = [image(1, "red")];
    const port = createLocalRenderPort({ capabilities, sources });
    sources[0].bytes.fill(0);
    const output = await render(input(sources, 0), port);
    expect(output.mime).toBe("image/png");
    const rgb = frames(output.bytes);
    expect(rgb.length).toBe(64 * 3);
    expect(pixel(rgb, 0)).toEqual(red);
  });

  it("fits anamorphic clips by display aspect ratio in both containers", async () => {
    const clip = source(
      1,
      "scene",
      "video/mp4",
      ffmpeg([
        "-f",
        "lavfi",
        "-i",
        "color=red:s=72x128:r=30:d=2,setsar=2/1",
        "-c:v",
        "libx264",
        "-movflags",
        "frag_keyframe+empty_moov",
        "-f",
        "mp4",
      ]),
    );
    for (const duration of [0, 1000]) {
      const port = createLocalRenderPort({ capabilities, sources: [clip] });
      const out = await render(input([clip], duration), port);
      const rgb = frames(out.bytes);
      expect(rgb.length).toBe((duration ? 30 : 1) * 64 * 3);
      // 72x128 at SAR 2:1 fills the middle 640 rows of a 720x1280 canvas.
      const redAt = (row: number) => rgb[(row * 8 + 4) * 3];
      expect(redAt(0)).toBeLessThan(30);
      expect(redAt(3)).toBeGreaterThan(210);
      expect(redAt(7)).toBeLessThan(30);
    }
  });

  it("keeps a partial final frame and cuts exactly at frame 111", async () => {
    const sources = [image(1, "red"), image(2, "blue")];
    const effects: RenderEffectAdapter = {
      effectIds: ["scene-transition"],
      async apply({ timeline }) {
        return {
          ...timeline,
          layers: timeline.layers.map((layer, index) => ({
            ...layer,
            timing:
              index === 0
                ? { startMs: 0, endMs: 3700 }
                : { startMs: 3700, endMs: 3710 },
          })),
        };
      },
    };
    const out = await render(
      input(sources, 3710),
      createLocalRenderPort({ capabilities, sources, effects }),
    );
    const rgb = frames(out.bytes);
    expect(rgb.length).toBe(112 * 64 * 3);
    expect(pixel(rgb, 110)).toEqual(red);
    expect(pixel(rgb, 111)).toEqual(blue);
  });

  it("preserves transparency when stacking WebP over JPEG", async () => {
    const jpeg = ffmpeg([
      "-f",
      "lavfi",
      "-i",
      "color=red:s=72x128",
      "-frames:v",
      "1",
      "-c:v",
      "mjpeg",
      "-f",
      "image2pipe",
    ]);
    const webp = ffmpeg([
      "-f",
      "lavfi",
      "-i",
      "color=blue@0.5:s=72x128,format=yuva420p",
      "-frames:v",
      "1",
      "-c:v",
      "libwebp",
      "-f",
      "webp",
    ]);
    const sources = [
      source(1, "scene", "image/jpeg", jpeg),
      source(2, "brand", "image/webp", webp),
    ];
    const output = await render(
      input(sources, 0),
      createLocalRenderPort({ capabilities, sources }),
    );
    const [r, g, b] = pixel(frames(output.bytes), 0);
    expect(g).toBe(0);
    for (const channel of [r, b]) {
      expect(channel).toBeGreaterThan(110);
      expect(channel).toBeLessThan(145);
    }
  });

  it("plays a moving clip from its own start and stacks overlay then brand on the supplied spans", async () => {
    const movie = source(
      2,
      "scene",
      "video/mp4",
      ffmpeg([
        "-f",
        "lavfi",
        "-i",
        "color=blue:s=72x128:r=30:d=0.2",
        "-f",
        "lavfi",
        "-i",
        "color=yellow:s=72x128:r=30:d=0.2",
        "-filter_complex",
        "[0:v][1:v]concat=n=2:v=1:a=0",
        "-c:v",
        "libx264",
        "-movflags",
        "frag_keyframe+empty_moov",
        "-f",
        "mp4",
      ]),
    );
    const sources = [
      image(3, "white", "brand"),
      image(1, "red"),
      movie,
      image(4, "lime", "overlay"),
    ];
    const effects: RenderEffectAdapter = {
      effectIds: ["scene-transition"],
      async apply({ timeline }) {
        const spans = [
          [0, 300],
          [300, 1000],
          [600, 900],
          [700, 800],
        ];
        return {
          ...timeline,
          layers: timeline.layers.map((layer, index) => ({
            ...layer,
            timing: { startMs: spans[index][0], endMs: spans[index][1] },
          })),
        };
      },
    };
    const output = await render(
      input(sources),
      createLocalRenderPort({ capabilities, sources, effects }),
    );
    expect(output.mime).toBe("video/mp4");
    const rgb = frames(output.bytes);
    expect(rgb.length).toBe(30 * 64 * 3);
    const yellow = [255, 255, 0];
    const green = [0, 255, 0];
    expect(
      [0, 8, 9, 14, 15, 18, 21, 24, 27, 29].map((i) => pixel(rgb, i)),
    ).toEqual([
      red,
      red,
      blue,
      blue,
      yellow,
      green,
      [255, 255, 255],
      green,
      yellow,
      yellow,
    ]);
  });

  it("draws literal caption text only inside its half-open cue", async () => {
    const sources = [image(1, "black")];
    const effects: RenderEffectAdapter = {
      effectIds: ["caption-overlay"],
      async apply({ timeline }) {
        return timeline;
      },
    };
    const port = createLocalRenderPort({ capabilities, sources, effects });
    const output = await render(
      {
        ...input(sources),
        captions: [{ startMs: 200, endMs: 700, text: "%{bogus}':;[v0],\\$" }],
      },
      port,
    );
    const grayscale = ffmpeg(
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
      output.bytes,
    );
    const lit = (i: number) =>
      grayscale
        .subarray(i * 720 * 120, (i + 1) * 720 * 120)
        .some((value) => value > 180);
    expect([5, 6, 20, 21].map(lit)).toEqual([false, true, true, false]);
  });

  it("centres the notes card cues over a landscape overlay and keeps lead and tail in the band", async () => {
    const card = source(
      3,
      "overlay",
      "image/png",
      ffmpeg([
        "-f",
        "lavfi",
        "-i",
        "color=navy:s=160x90",
        "-frames:v",
        "1",
        "-c:v",
        "png",
        "-f",
        "image2pipe",
      ]),
    );
    const sources = [image(1, "black"), card];
    const notes = {
      formatKey: "notes-green-screen",
      compositionKey: "notes-green-screen:presenter+notes-beats",
      mime: "video/mp4",
    } as const;
    const port = createLocalRenderPort({
      capabilities: [notes],
      sources,
    });
    const scenes: LocalScene[] = sources.map(({ bytes: _, ...pin }, index) => ({
      kind: "scene",
      layer: index,
      source: pin,
      timing:
        index === 1
          ? { startMs: 200, endMs: 800 }
          : { startMs: 0, endMs: 1000 },
    }));
    const cues = [
      { startMs: 0, endMs: 200, text: "Lead in" },
      {
        startMs: 200,
        endMs: 800,
        text: Array(12).fill("Visible note").join("\n"),
      },
      { startMs: 800, endMs: 1000, text: "Tail out" },
    ];
    const out = await port.compose({
      ...notes,
      durationMs: 1000,
      prompt: "notes",
      layers: [
        ...scenes,
        ...cues.map(({ startMs, endMs, text }, index) => ({
          kind: "caption" as const,
          layer: scenes.length + index,
          timing: { startMs, endMs },
          text,
        })),
      ],
      audio: [],
    });
    const strip = (top: number) =>
      ffmpeg(
        [
          "-i",
          "pipe:0",
          "-vf",
          `crop=720:120:0:${top}`,
          "-pix_fmt",
          "gray",
          "-f",
          "rawvideo",
        ],
        out.bytes,
      );
    const lit = (rgb: Buffer, frame: number) =>
      rgb
        .subarray(frame * 720 * 120, (frame + 1) * 720 * 120)
        .some((value) => value > 180);
    const center = strip(580);
    const band = strip(1160);
    // The card is revealed from 200 ms to 800 ms, so frame 12 is the note and
    // frames 3 and 27 are the ordinary lead and tail cues.
    expect([3, 12, 27].map((frame) => lit(center, frame))).toEqual([
      false,
      true,
      false,
    ]);
    expect([3, 12, 27].map((frame) => lit(band, frame))).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("mixes only the supplied tone intervals, applies the music gain and pads silence", async () => {
    const tone = (hz: number) => {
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
    };
    const sources = [
      image(1, "red"),
      source(2, "voiceover", "audio/wav", tone(500)),
      source(
        3,
        "music",
        "audio/mpeg",
        ffmpeg(["-i", "pipe:0", "-f", "mp3"], tone(1200)),
      ),
    ];
    const effects: RenderEffectAdapter = {
      effectIds: ["caption-overlay"],
      async apply({ timeline }) {
        return {
          ...timeline,
          audio: timeline.audio.map((track) => ({
            ...track,
            timing:
              track.track === 0
                ? { startMs: 100, endMs: 600 }
                : { startMs: 300, endMs: 800 },
          })),
        };
      },
    };
    const output = await render(
      {
        ...input(sources),
        captions: [{ startMs: 0, endMs: 100, text: "test" }],
      },
      createLocalRenderPort({ capabilities, sources, effects }),
    );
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
    expect(pcm.length / 4).toBeGreaterThanOrEqual(48000);
    expect(pcm.length / 4).toBeLessThan(48000 + 1024);
    // Measure each tone over a 50 ms window, away from AAC frame boundaries.
    function amplitude(ms: number, hz: number) {
      let sin = 0,
        cos = 0;
      for (let i = 0; i < 2400; i++) {
        const sample = pcm.readFloatLE(4 * (ms * 48 + i));
        const angle = (2 * Math.PI * hz * i) / 48000;
        sin += sample * Math.sin(angle);
        cos += sample * Math.cos(angle);
      }
      return Math.hypot(sin, cos) / 1200;
    }
    expect(amplitude(0, 500)).toBeLessThan(0.002);
    expect(amplitude(200, 500)).toBeGreaterThan(0.09);
    expect(amplitude(200, 1200)).toBeLessThan(0.002);
    expect(amplitude(400, 1200) / amplitude(400, 500)).toBeCloseTo(0.25, 1);
    expect(amplitude(700, 500)).toBeLessThan(0.002);
    expect(amplitude(700, 1200)).toBeGreaterThan(0.02);
    expect(amplitude(900, 1200)).toBeLessThan(0.002);
  });

  it("resolves uppercase source UUIDs through the render contract", async () => {
    const sources = [
      { ...image(1, "red"), assetId: "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE" },
    ];
    const port = createLocalRenderPort({ capabilities, sources });
    const output = await render(input(sources, 0), port);
    expect(pixel(frames(output.bytes), 0)).toEqual(red);
  });

  it("rejects source UUIDs that differ only by case", () => {
    const upper = {
      ...image(1, "red"),
      assetId: "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE",
    };
    const lower = { ...upper, assetId: upper.assetId.toLowerCase() };
    expect(() =>
      createLocalRenderPort({ capabilities, sources: [upper, lower] }),
    ).toThrow(/source/);
  });

  it("rejects missing, stale, re-roled or incorrectly measured pins", async () => {
    const pin = image(1, "red");
    const request = input([pin]);
    for (const sources of [
      [],
      [{ ...pin, version: 3 }],
      [{ ...pin, role: "brand" as const }],
    ]) {
      await expect(
        render(request, createLocalRenderPort({ capabilities, sources })),
      ).rejects.toMatchObject({ code: "UNRESOLVED_SOURCE" });
    }
    for (const sources of [
      [pin, pin],
      Array.from({ length: 13 }, (_, i) => ({ ...pin, assetId: String(i) })),
      [{ ...pin, byteLength: 1 }],
      [{ ...pin, role: "music" as const }],
      [{ ...pin, bytes: new Uint8Array(), byteLength: 0 }],
    ]) {
      expect(() => createLocalRenderPort({ capabilities, sources })).toThrow(
        /source/,
      );
    }
  });

  it("rejects unbounded caption or gain values from an effect before encoding", async () => {
    const sources = [
      image(1, "red"),
      source(2, "voiceover", "audio/wav", new Uint8Array([1])),
    ];
    const request = {
      ...input(sources),
      captions: [{ startMs: 0, endMs: 500, text: "ok" }],
    };
    for (const text of ["x".repeat(501), "hidden\0suffix", "ok"]) {
      const effects: RenderEffectAdapter = {
        effectIds: ["caption-overlay"],
        async apply({ timeline }) {
          return {
            ...timeline,
            layers: timeline.layers.map((layer) =>
              layer.kind === "caption" ? { ...layer, text } : layer,
            ),
            audio: timeline.audio.map((track) => ({
              ...track,
              gainDb: Number.NaN,
            })),
          };
        },
      };
      await expect(
        render(
          request,
          createLocalRenderPort({ capabilities, sources, effects }),
        ),
      ).rejects.toMatchObject({
        code: text === "ok" ? "UNRESOLVED_SOURCE" : "INVALID_CAPTION",
      });
    }
  });

  it("rejects malformed bytes and false MIME declarations", async () => {
    const pin = image(1, "red");
    for (const bad of [
      source(
        1,
        "scene",
        "image/png",
        Buffer.from("https://invalid.example/bad"),
      ),
      source(1, "scene", "image/png", pin.bytes.slice(0, 40)),
      source(1, "scene", "image/jpeg", pin.bytes),
      source(1, "scene", "video/mp4", pin.bytes),
    ]) {
      const port = createLocalRenderPort({ capabilities, sources: [bad] });
      await expect(render(input([bad]), port)).rejects.toThrow();
    }
  });

  it("terminates a real encoder at its deadline and removes its workspace", async () => {
    const sources = [image(1, "blue")];
    const port = createLocalRenderPort({ capabilities, sources, timeoutMs: 1 });
    await expect(render(input(sources, 60000), port)).rejects.toThrow(
      "timed out",
    );
    expect(() =>
      createLocalRenderPort({ capabilities, sources, timeoutMs: Infinity }),
    ).toThrow(/timeout/);
  });
});
