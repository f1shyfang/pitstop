import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formats } from "@/components/fastlane/data";
import {
  approvedRenderEffects,
  type RenderCapability,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderPort,
  type RenderSource,
  type RenderSourceMime,
  type RenderSourceRole,
  type RenderTimeline,
} from "../../domain/render-contract";
import { createLocalRenderPort, type LocalRenderSource } from "./compositor";
import {
  type CharacterSwapAdapter,
  type CharacterSwapAdapterInput,
  type CharacterSwapRequest,
  type CharacterSwapResult,
  type CharacterSwapSubject,
  type CharacterSwapWindow,
  formatKeys,
  renderFormat,
} from "./swap";

const clipAsset = "10000000-0000-4000-8000-000000000001";
const spareClipAsset = "10000000-0000-4000-8000-000000000011";
const subjectAsset = "20000000-0000-4000-8000-000000000002";

const red = [255, 0, 0];
const blue = [0, 0, 255];
const yellow = [255, 255, 0];

const subjectPin = {
  assetId: subjectAsset,
  version: 5,
  role: "overlay",
} as const;

const capabilities: readonly RenderCapability[] = [
  {
    formatKey: "character-swap",
    compositionKey: "character-swap:window-replacement",
    mime: "video/mp4",
    effectIds: ["caption-overlay", "scene-transition"],
  },
];

type LibraryEntry = Readonly<{
  version: number;
  role: RenderSourceRole;
  mime: RenderSourceMime;
}>;

function library(
  overrides: Record<string, LibraryEntry> = {},
): Record<string, LibraryEntry> {
  return {
    [clipAsset]: { version: 2, role: "scene", mime: "video/mp4" },
    [subjectAsset]: { version: 5, role: "overlay", mime: "image/png" },
    ...overrides,
  };
}

/** A port that resolves only authorized pins and records every call. */
function createRecordingPort(
  assets: Record<string, LibraryEntry>,
  { effects = true }: { effects?: boolean } = {},
) {
  const resolved: RenderSource[] = [];
  const composed: RenderTimeline[] = [];
  const applied: RenderEffectId[] = [];
  const effectAdapter: RenderEffectAdapter | undefined = effects
    ? {
        effectIds: approvedRenderEffects,
        async apply({ effectId, timeline }) {
          applied.push(effectId);
          return timeline;
        },
      }
    : undefined;
  const port: RenderPort = {
    capabilities: () => capabilities,
    async resolve(pin) {
      resolved.push({ ...pin });
      const entry = assets[pin.assetId];
      if (!entry) {
        throw new RenderContractError("UNRESOLVED_SOURCE", "Unknown asset.");
      }
      return {
        assetId: pin.assetId,
        version: entry.version,
        role: entry.role,
        mime: entry.mime,
        byteLength: 4096,
      };
    },
    async compose(timeline) {
      composed.push(timeline);
      return {
        mime: timeline.mime,
        bytes: Uint8Array.of(timeline.layers.length, timeline.audio.length),
      };
    },
    ...(effectAdapter ? { effects: effectAdapter } : {}),
  };
  return { port, resolved, composed, applied };
}

const pinnedSubject: CharacterSwapSubject = { ...subjectPin };

function swapRequest(
  overrides: Partial<CharacterSwapRequest> = {},
): CharacterSwapRequest {
  return { subject: pinnedSubject, ...overrides };
}

function swapInput(overrides: Partial<RenderInput> = {}): RenderInput {
  return {
    formatKey: "character-swap",
    prompt: "  Swap the performer for the reference subject  ",
    durationMs: 4000,
    captions: [],
    sources: [{ assetId: clipAsset, version: 2, role: "scene" }],
    ...overrides,
  };
}

/** A replacement adapter that echoes the pins it was handed. */
function swappingAdapter(overrides: Readonly<Record<string, unknown>> = {}) {
  const calls: CharacterSwapAdapterInput[] = [];
  const adapter: CharacterSwapAdapter = {
    async swap(input) {
      calls.push(input);
      return {
        bytes: Uint8Array.of(5, 1),
        mime: "video/mp4",
        durationMs: input.durationMs,
        clip: input.clip,
        subject: input.subject,
        ...overrides,
      } as unknown as CharacterSwapResult;
    },
  };
  return { adapter, calls };
}

function caught(run: Promise<unknown>) {
  return run.catch((error) => error);
}

type SwapCase = readonly [
  name: string,
  input: RenderInput,
  request: CharacterSwapRequest,
  code: RenderContractErrorCode,
];

type Drift = readonly [
  name: string,
  overrides: Readonly<Record<string, unknown>>,
  code: RenderContractErrorCode,
];

describe("character-swap", () => {
  it("owns exactly the character-swap catalog entry", () => {
    expect(formatKeys).toEqual(["character-swap"]);
    const format = formats.find((entry) => entry.slug === formatKeys[0]);
    expect(format?.name).toBe("Character Swap");
    expect(format?.needs).toMatch(/video/i);
  });

  it("authorizes both pinned revisions before replacing", async () => {
    const { port, resolved, composed } = createRecordingPort(library());
    const { adapter, calls } = swappingAdapter();
    const output = await renderFormat(
      swapInput(),
      port,
      swapRequest({ adapter }),
    );
    expect(output).toEqual({ bytes: Uint8Array.of(5, 1), mime: "video/mp4" });
    // The subject reference is authorized first, then the clip twice: once
    // by this module and once by the render contract itself.
    expect(resolved).toEqual([
      { assetId: subjectAsset, version: 5, role: "overlay" },
      { assetId: clipAsset, version: 2, role: "scene" },
      { assetId: clipAsset, version: 2, role: "scene" },
    ]);
    expect(composed).toHaveLength(1);
    expect(composed[0].formatKey).toBe("character-swap");
    expect(composed[0].layers).toMatchObject([
      {
        kind: "scene",
        layer: 0,
        timing: { startMs: 0, endMs: 4000 },
        source: { assetId: clipAsset, version: 2 },
      },
    ]);
    expect(calls).toEqual([
      {
        clip: { assetId: clipAsset, version: 2 },
        subject: { assetId: subjectAsset, version: 5 },
        window: { startMs: 0, endMs: 4000 },
        durationMs: 4000,
        prompt: "Swap the performer for the reference subject",
        baseline: { bytes: Uint8Array.of(1, 0), mime: "video/mp4" },
      },
    ]);
  });

  it("keeps the authorized request when the record is mutated", async () => {
    const { port, composed } = createRecordingPort(library());
    const { adapter, calls } = swappingAdapter();
    const input = swapInput();
    // A caller that keeps mutating its own record cannot change what was
    // authorized: composition and the adapter both see the snapshot.
    const mutating: RenderPort = {
      ...port,
      async resolve(pin) {
        const mutable = input as { prompt: string; durationMs: number };
        mutable.prompt = "tampered";
        mutable.durationMs = 2000;
        (input.sources[0] as { version: number }).version = 3;
        return port.resolve(pin);
      },
    };
    const output = await renderFormat(
      input,
      mutating,
      swapRequest({ adapter }),
    );
    expect(output).toEqual({ bytes: Uint8Array.of(5, 1), mime: "video/mp4" });
    expect(composed[0].durationMs).toBe(4000);
    expect(composed[0].layers).toMatchObject([
      { kind: "scene", source: { assetId: clipAsset, version: 2 } },
    ]);
    expect(calls[0]).toMatchObject({
      durationMs: 4000,
      prompt: "Swap the performer for the reference subject",
      clip: { assetId: clipAsset, version: 2 },
    });
  });

  it("composes approved cues before the replacement", async () => {
    const { port, composed, applied } = createRecordingPort(library());
    const { adapter, calls } = swappingAdapter();
    const output = await renderFormat(
      swapInput({
        captions: [{ startMs: 500, endMs: 1500, text: " new lead " }],
      }),
      port,
      swapRequest({ adapter, window: { startMs: 1000, endMs: 2000 } }),
    );
    expect(output.bytes).toEqual(Uint8Array.of(5, 1));
    expect(applied).toEqual(["caption-overlay"]);
    expect(composed[0].layers.map((layer) => layer.kind)).toEqual([
      "scene",
      "caption",
    ]);
    expect(composed[0].layers[1]).toMatchObject({
      layer: 1,
      timing: { startMs: 500, endMs: 1500 },
      text: "new lead",
    });
    expect(calls[0].window).toEqual({ startMs: 1000, endMs: 2000 });
  });

  it("rejects bad requests before any port work", async () => {
    const { adapter } = swappingAdapter();
    const audioSubject = {
      assetId: subjectAsset,
      version: 5,
      role: "music",
    } as unknown as CharacterSwapSubject;
    const cases: readonly SwapCase[] = [
      [
        "another slug",
        swapInput({ formatKey: "slideshow" }),
        swapRequest({ adapter }),
        "UNSUPPORTED_FORMAT",
      ],
      [
        "no clip role",
        swapInput({
          sources: [{ assetId: spareClipAsset, version: 1, role: "overlay" }],
        }),
        swapRequest({ adapter }),
        "MISSING_LAYER",
      ],
      [
        "two clips",
        swapInput({
          sources: [
            { assetId: clipAsset, version: 2, role: "scene" },
            { assetId: spareClipAsset, version: 1, role: "scene" },
          ],
        }),
        swapRequest({ adapter }),
        "INVALID_ROLE",
      ],
      [
        "the clip as its own subject",
        swapInput(),
        swapRequest({
          adapter,
          subject: { assetId: clipAsset, version: 2, role: "scene" },
        }),
        "DUPLICATE_SOURCE",
      ],
      [
        "the subject reference as a source",
        swapInput({
          sources: [
            { assetId: clipAsset, version: 2, role: "scene" },
            { assetId: subjectAsset, version: 5, role: "overlay" },
          ],
        }),
        swapRequest({ adapter }),
        "DUPLICATE_SOURCE",
      ],
      [
        "a still duration",
        swapInput({ durationMs: 0 }),
        swapRequest({ adapter }),
        "INVALID_DURATION",
      ],
      [
        "an unpinned subject asset",
        swapInput(),
        swapRequest({
          adapter,
          subject: { assetId: "subject", version: 5, role: "overlay" },
        }),
        "INVALID_SOURCE",
      ],
      [
        "an unpinned subject revision",
        swapInput(),
        swapRequest({
          adapter,
          subject: { assetId: subjectAsset, version: 0, role: "overlay" },
        }),
        "INVALID_VERSION",
      ],
      [
        "an audio subject role",
        swapInput(),
        swapRequest({ adapter, subject: audioSubject }),
        "INVALID_ROLE",
      ],
      [
        "an unpinned clip revision",
        swapInput({
          sources: [{ assetId: clipAsset, version: 0, role: "scene" }],
        }),
        swapRequest({ adapter }),
        "INVALID_VERSION",
      ],
    ];
    for (const [name, input, request, code] of cases) {
      const { port, resolved, composed } = createRecordingPort(library());
      const attempt = renderFormat(input, port, request);
      expect(await caught(attempt), name).toMatchObject({ code });
      expect(resolved, name).toEqual([]);
      expect(composed, name).toEqual([]);
    }
  });

  it("fails closed without an approved replacement adapter", async () => {
    const { port, resolved, composed } = createRecordingPort(library());
    const attempt = renderFormat(swapInput(), port, swapRequest());
    const error = await caught(attempt);
    expect(error).toMatchObject({ code: "MISSING_CAPABILITY" });
    expect(String(error)).toMatch(/replacement adapter/i);
    expect(resolved).toEqual([]);
    expect(composed).toEqual([]);
  });

  it("never bypasses an unapproved cue effect", async () => {
    const { port, composed, applied } = createRecordingPort(library(), {
      effects: false,
    });
    const { adapter, calls } = swappingAdapter();
    const attempt = renderFormat(
      swapInput({ captions: [{ startMs: 0, endMs: 500, text: "cue" }] }),
      port,
      swapRequest({ adapter }),
    );
    const error = await caught(attempt);
    expect(error).toMatchObject({ code: "MISSING_CAPABILITY" });
    expect(String(error)).toMatch(/caption-overlay/);
    expect(applied).toEqual([]);
    expect(composed).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("rejects stale or re-roled pins before composing", async () => {
    const { adapter } = swappingAdapter();
    const staleSubject = createRecordingPort(library());
    const staleAttempt = renderFormat(
      swapInput(),
      staleSubject.port,
      swapRequest({
        adapter,
        subject: { assetId: subjectAsset, version: 4, role: "overlay" },
      }),
    );
    const staleSubjectError = await caught(staleAttempt);
    expect(staleSubjectError).toMatchObject({ code: "INVALID_VERSION" });
    expect(staleSubject.composed).toEqual([]);

    const staleClipAssets = library({
      [clipAsset]: { version: 3, role: "scene", mime: "video/mp4" },
    });
    const staleClip = createRecordingPort(staleClipAssets);
    const staleClipAttempt = renderFormat(
      swapInput(),
      staleClip.port,
      swapRequest({ adapter }),
    );
    expect(await caught(staleClipAttempt)).toMatchObject({
      code: "INVALID_VERSION",
    });
    expect(staleClip.applied).toEqual([]);
    expect(staleClip.composed).toEqual([]);

    const reRoledAssets = library({
      [clipAsset]: { version: 2, role: "overlay", mime: "video/mp4" },
    });
    const reRoledClip = createRecordingPort(reRoledAssets);
    const reRoledAttempt = renderFormat(
      swapInput(),
      reRoledClip.port,
      swapRequest({ adapter }),
    );
    expect(await caught(reRoledAttempt)).toMatchObject({
      code: "INVALID_ROLE",
    });
    expect(reRoledClip.composed).toEqual([]);

    const audioSubjectAssets = library({
      [subjectAsset]: { version: 5, role: "overlay", mime: "audio/wav" },
    });
    const audioSubject = createRecordingPort(audioSubjectAssets);
    const audioAttempt = renderFormat(
      swapInput(),
      audioSubject.port,
      swapRequest({ adapter }),
    );
    expect(await caught(audioAttempt)).toMatchObject({
      code: "INVALID_ROLE",
    });
    expect(audioSubject.composed).toEqual([]);

    const stillClipAssets = library({
      [clipAsset]: { version: 2, role: "scene", mime: "image/png" },
    });
    const stillClip = createRecordingPort(stillClipAssets);
    const stillAttempt = renderFormat(
      swapInput(),
      stillClip.port,
      swapRequest({ adapter }),
    );
    expect(await caught(stillAttempt)).toMatchObject({
      code: "INVALID_SOURCE",
    });
    expect(stillClip.composed).toEqual([]);
  });

  it("rejects a replacement window outside the clip", async () => {
    const { adapter } = swappingAdapter();
    const windows: CharacterSwapWindow[] = [
      { startMs: 0, endMs: 4001 },
      { startMs: 3000, endMs: 2000 },
      { startMs: -1, endMs: 1000 },
      { startMs: 500, endMs: 500 },
      { startMs: 0.5, endMs: 1000 },
    ];
    for (const window of windows) {
      const { port, resolved } = createRecordingPort(library());
      const attempt = renderFormat(
        swapInput(),
        port,
        swapRequest({ adapter, window }),
      );
      expect(await caught(attempt)).toMatchObject({ code: "INVALID_TIMING" });
      expect(resolved).toEqual([]);
    }
  });

  it("rejects a drifted replacement result", async () => {
    const drifts: readonly Drift[] = [
      ["a longer clip", { durationMs: 4001 }, "INVALID_OUTPUT"],
      ["an unmeasured clip", { durationMs: Number.NaN }, "INVALID_OUTPUT"],
      ["a still", { mime: "image/png" }, "INVALID_OUTPUT"],
      ["no bytes", { bytes: new Uint8Array() }, "INVALID_OUTPUT"],
      ["not bytes", { bytes: "clip" }, "INVALID_OUTPUT"],
      [
        "a stale clip revision",
        { clip: { assetId: clipAsset, version: 3 } },
        "INVALID_VERSION",
      ],
      [
        "a stale subject revision",
        { subject: { assetId: subjectAsset, version: 4 } },
        "INVALID_VERSION",
      ],
      [
        "another subject",
        { subject: { assetId: spareClipAsset, version: 5 } },
        "UNRESOLVED_SOURCE",
      ],
    ];
    for (const [name, overrides, code] of drifts) {
      const { port } = createRecordingPort(library());
      const { adapter } = swappingAdapter(overrides);
      const attempt = renderFormat(swapInput(), port, swapRequest({ adapter }));
      expect(await caught(attempt), name).toMatchObject({ code });
    }
    // The same pins in another spelling are the same authorized revisions.
    const { port } = createRecordingPort(library());
    const { adapter } = swappingAdapter({
      clip: { assetId: clipAsset.toUpperCase(), version: 2 },
    });
    const accepted = await renderFormat(
      swapInput(),
      port,
      swapRequest({ adapter }),
    );
    expect(accepted).toEqual({ bytes: Uint8Array.of(5, 1), mime: "video/mp4" });
  });

  describe("with decoded local media", () => {
    let scratch: string;
    beforeEach(async () => {
      scratch = await mkdtemp(join(tmpdir(), "swap-test-"));
      vi.stubEnv("TMPDIR", scratch);
    });
    afterEach(async () => {
      vi.unstubAllEnvs();
      const remaining = await readdir(scratch);
      await rm(scratch, { recursive: true, force: true });
      expect(remaining).toEqual([]);
    });

    it("replaces only the authorized window of a clip", async () => {
      const original = localSource(
        1,
        "scene",
        "video/mp4",
        ffmpeg([
          "-f",
          "lavfi",
          "-i",
          "color=blue:s=72x128:r=30:d=0.5",
          "-f",
          "lavfi",
          "-i",
          "color=yellow:s=72x128:r=30:d=0.5",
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
      const reference = localSource(
        2,
        "overlay",
        "image/png",
        ffmpeg([
          "-f",
          "lavfi",
          "-i",
          "color=lime:s=72x128",
          "-frames:v",
          "1",
          "-c:v",
          "png",
          "-f",
          "image2pipe",
        ]),
      );
      const inner = createLocalRenderPort({
        capabilities,
        sources: [original, reference],
      });
      const resolved: RenderSource[] = [];
      const port: RenderPort = {
        capabilities: () => inner.capabilities(),
        async resolve(pin) {
          resolved.push({ ...pin });
          return inner.resolve(pin);
        },
        compose: (timeline) => inner.compose(timeline),
      };
      const request: CharacterSwapRequest = {
        subject: {
          assetId: reference.assetId,
          version: reference.version,
          role: "overlay",
        },
        window: { startMs: 200, endMs: 400 },
        adapter: {
          async swap({ baseline, clip, subject, window, durationMs }) {
            const start = window.startMs / 1000;
            const end = window.endMs / 1000;
            const bytes = ffmpeg(
              [
                "-i",
                "pipe:0",
                "-vf",
                `drawbox=x=0:y=0:w=iw:h=ih:color=red:t=fill:enable='gte(t,${start})*lt(t,${end})'`,
                "-c:v",
                "libx264",
                "-preset",
                "ultrafast",
                "-pix_fmt",
                "yuv420p",
                "-movflags",
                "frag_keyframe+empty_moov",
                "-f",
                "mp4",
              ],
              baseline.bytes,
            );
            return { bytes, mime: "video/mp4", durationMs, clip, subject };
          },
        },
      };
      const sources = [
        {
          assetId: original.assetId,
          version: original.version,
          role: "scene",
        },
      ];
      const output = await renderFormat(
        swapInput({ durationMs: 1000, sources }),
        port,
        request,
      );
      expect(output.mime).toBe("video/mp4");
      const rgb = frames(output.bytes);
      expect(rgb.length / (8 * 8 * 3)).toBe(30);
      expect([0, 3, 9, 15, 27].map((frame) => pixel(rgb, frame))).toEqual([
        blue,
        blue,
        red,
        yellow,
        yellow,
      ]);
      expect(resolved).toEqual([
        { assetId: reference.assetId, version: 2, role: "overlay" },
        { assetId: original.assetId, version: 2, role: "scene" },
        { assetId: original.assetId, version: 2, role: "scene" },
      ]);
    });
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

function frames(bytes: Uint8Array): Buffer {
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
