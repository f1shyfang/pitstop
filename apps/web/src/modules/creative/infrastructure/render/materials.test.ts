import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  RenderCapability,
  RenderEffectAdapter,
  RenderEffectId,
  RenderInput,
  RenderOutput,
  RenderPort,
  RenderResolvedSource,
  RenderSource,
  RenderSourceMime,
  RenderSourceRole,
  RenderTimeline,
  RenderTiming,
} from "../../domain/render-contract";
import { createLocalRenderPort, type LocalRenderSource } from "./compositor";
import {
  formatKeys,
  type MaterialFormatKey,
  type MaterialSceneLayer,
  materialCapability,
  materialShotPlan,
  materialTreatments,
  renderFormat,
} from "./materials";

function assetId(group: number, index: number) {
  const tail = String(index).padStart(12, "0");
  return `${group}0000000-0000-4000-8000-${tail}`;
}

function pinnedSource(source: RenderSource): RenderResolvedSource {
  const audio = source.role === "voiceover" || source.role === "music";
  return {
    ...source,
    mime: audio ? "audio/mpeg" : "video/mp4",
    byteLength: 4096,
  };
}

type Recorder = {
  port: RenderPort;
  resolved: RenderSource[];
  timelines: RenderTimeline[];
};

function createRecordingPort(
  options: {
    capabilities?: readonly RenderCapability[];
    resolve?: (source: RenderSource) => RenderResolvedSource;
    effects?: RenderEffectAdapter;
  } = {},
): Recorder {
  const resolved: RenderSource[] = [];
  const timelines: RenderTimeline[] = [];
  const port: RenderPort = {
    capabilities: () =>
      options.capabilities ?? formatKeys.map(materialCapability),
    async resolve(source) {
      resolved.push(source);
      return options.resolve?.(source) ?? pinnedSource(source);
    },
    async compose(timeline) {
      timelines.push(timeline);
      const bytes = new Uint8Array([timeline.layers.length]);
      return { mime: timeline.mime, bytes };
    },
    ...(options.effects ? { effects: options.effects } : {}),
  };
  return { port, resolved, timelines };
}

function materialInput(
  formatKey: MaterialFormatKey,
  durationMs: number,
  options: { music?: boolean; brand?: boolean } = {},
): RenderInput {
  const shots = materialTreatments[formatKey].shotWeights.length;
  const step = Math.floor(durationMs / shots);
  return {
    formatKey,
    prompt: `  ${formatKey} launch beat  `,
    durationMs,
    sources: [
      ...Array.from({ length: shots }, (_, index) => ({
        assetId: assetId(1, index + 1),
        version: 2,
        role: "scene",
      })),
      { assetId: assetId(2, 1), version: 1, role: "voiceover" },
      ...(options.music === false
        ? []
        : [{ assetId: assetId(3, 1), version: 3, role: "music" }]),
      ...(options.brand
        ? [{ assetId: assetId(4, 1), version: 1, role: "brand" }]
        : []),
    ],
    captions: Array.from({ length: shots }, (_, index) => ({
      startMs: index * step,
      endMs: index === shots - 1 ? durationMs : (index + 1) * step,
      text: `  Shot ${index + 1}  `,
    })),
  };
}

function caught(run: Promise<RenderOutput>) {
  return run.then(
    () => {
      throw new Error("expected the render to be rejected");
    },
    (error: unknown) => error,
  );
}

/** A request frozen at every level, so any in-place edit throws. */
function frozenRequest(input: RenderInput): RenderInput {
  return Object.freeze({
    ...input,
    sources: Object.freeze(
      input.sources.map((source) => Object.freeze({ ...source })),
    ),
    captions: Object.freeze(
      input.captions.map((caption) => Object.freeze({ ...caption })),
    ),
  });
}

/** Independent shot boundaries for a 4,000 ms render, one row per slug. */
const boundaries: Record<MaterialFormatKey, readonly number[]> = {
  claymation: [0, 500, 1500, 3000, 4000],
  lego: [0, 800, 1600, 3200, 4000],
  barbie: [0, 2000, 3000, 4000],
  felt: [0, 500, 1500, 2000, 3500, 4000],
};

type Rhythm = { transitionMs: number; cueInsetMs: number };

const rhythm: Record<MaterialFormatKey, Rhythm> = {
  claymation: { transitionMs: 120, cueInsetMs: 60 },
  lego: { transitionMs: 90, cueInsetMs: 40 },
  barbie: { transitionMs: 260, cueInsetMs: 140 },
  felt: { transitionMs: 80, cueInsetMs: 50 },
};

function starts(bounds: readonly number[]) {
  return bounds.slice(0, -1);
}

function ends(bounds: readonly number[]) {
  return bounds.slice(1);
}

function startsOf(timings: readonly RenderTiming[]) {
  return timings.map((timing) => timing.startMs);
}

function endsOf(timings: readonly RenderTiming[]) {
  return timings.map((timing) => timing.endMs);
}

/** The compositor rounds a boundary up to the next whole 30 fps frame index. */
function frameAtOrAfter(ms: number) {
  return Math.ceil((ms * 30) / 1000);
}

describe("stop-motion material formats", () => {
  for (const formatKey of formatKeys) {
    it(`composes ${formatKey} shots, cues and audio`, async () => {
      const input = materialInput(formatKey, 4000);
      const bounds = boundaries[formatKey];
      const recorder = createRecordingPort();

      const output = await renderFormat(input, recorder.port);

      expect(output.mime).toBe("video/mp4");
      expect(output.bytes.byteLength).toBeGreaterThan(0);
      expect(recorder.resolved).toEqual(
        input.sources.map(({ assetId, version, role }) => ({
          assetId,
          version,
          role,
        })),
      );
      expect(recorder.timelines).toHaveLength(1);
      const [timeline] = recorder.timelines;
      expect(timeline.formatKey).toBe(formatKey);
      expect(timeline.compositionKey).toBe(
        materialTreatments[formatKey].compositionKey,
      );
      expect(timeline.prompt).toBe(`${formatKey} launch beat`);
      expect(timeline.layers.map((layer) => layer.layer)).toEqual(
        timeline.layers.map((_, index) => index),
      );

      const scenes = timeline.layers.flatMap((layer) =>
        layer.kind === "scene" && layer.source.role === "scene"
          ? [layer.timing]
          : [],
      );
      expect(startsOf(scenes)).toEqual(starts(bounds));
      expect(endsOf(scenes)).toEqual(ends(bounds));

      const cues = timeline.layers.flatMap((layer) =>
        layer.kind === "caption" ? [layer.timing] : [],
      );
      const texts = timeline.layers.flatMap((layer) =>
        layer.kind === "caption" ? [layer.text] : [],
      );
      const inset = rhythm[formatKey].cueInsetMs;
      expect(startsOf(cues)).toEqual(starts(bounds).map((ms) => ms + inset));
      expect(endsOf(cues)).toEqual(
        ends(bounds).map((ms) => ms - rhythm[formatKey].transitionMs),
      );
      expect(texts).toEqual(
        input.captions.map((caption) => caption.text.trim()),
      );

      expect(timeline.audio).toEqual([
        {
          kind: "audio",
          track: 0,
          timing: { startMs: 0, endMs: 4000 },
          gainDb: 0,
          source: {
            assetId: assetId(2, 1),
            version: 1,
            role: "voiceover",
            mime: "audio/mpeg",
            byteLength: 4096,
          },
        },
        {
          kind: "audio",
          track: 1,
          timing: { startMs: ends(bounds)[0], endMs: 4000 },
          gainDb: -12,
          source: {
            assetId: assetId(3, 1),
            version: 3,
            role: "music",
            mime: "audio/mpeg",
            byteLength: 4096,
          },
        },
      ]);
    });

    it(`times ${formatKey} shots, transitions and cue windows`, () => {
      const bounds = boundaries[formatKey];
      const { transitionMs, cueInsetMs } = rhythm[formatKey];
      const plan = materialShotPlan(formatKey, 4000);
      const shots = plan.map((shot) => shot.timing);
      const transitions = plan.map((shot) => shot.transition);
      const cues = plan.map((shot) => shot.cue);

      expect(plan.map((shot) => shot.index)).toEqual(
        starts(bounds).map((_, index) => index),
      );
      expect(startsOf(shots)).toEqual(starts(bounds));
      expect(endsOf(shots)).toEqual(ends(bounds));
      expect(startsOf(transitions)).toEqual(
        ends(bounds).map((ms) => ms - transitionMs),
      );
      expect(endsOf(transitions)).toEqual(ends(bounds));
      expect(startsOf(cues)).toEqual(
        starts(bounds).map((ms) => ms + cueInsetMs),
      );
      expect(endsOf(cues)).toEqual(ends(bounds).map((ms) => ms - transitionMs));
      expect(plan[0].timing.startMs).toBe(0);
      expect(plan[plan.length - 1].timing.endMs).toBe(4000);
    });

    it(`forwards each ${formatKey} shot transition as fade metadata`, async () => {
      const recorder = createRecordingPort();
      const request = materialInput(formatKey, 4000, { brand: true });
      const plan = materialShotPlan(formatKey, 4000);

      await renderFormat(request, recorder.port);

      const [timeline] = recorder.timelines;
      const visual = timeline.layers.flatMap((layer) =>
        layer.kind === "scene" ? [layer as MaterialSceneLayer] : [],
      );
      const shots = visual.filter((layer) => layer.source.role === "scene");
      expect(shots.map((layer) => layer.fadeOutMs)).toEqual(
        plan.map((shot) => shot.transition.endMs - shot.transition.startMs),
      );
      // The brand layer holds the same transition the shots end on, and no fade
      // is longer than the layer that carries it.
      const brand = visual.filter((layer) => layer.source.role === "brand");
      expect(brand).toHaveLength(1);
      expect(brand[0].fadeOutMs).toBe(rhythm[formatKey].transitionMs);
      for (const layer of visual) {
        expect(Number.isSafeInteger(layer.fadeOutMs)).toBe(true);
        expect(layer.fadeOutMs).toBe(rhythm[formatKey].transitionMs);
        expect(layer.fadeOutMs).toBeLessThanOrEqual(
          layer.timing.endMs - layer.timing.startMs,
        );
      }
    });
  }

  it("keeps the four material treatments distinct", () => {
    const signatures = formatKeys.map((formatKey) => {
      const treatment = materialTreatments[formatKey];
      const plan = materialShotPlan(formatKey, 6000);
      return {
        compositionKey: treatment.compositionKey,
        surface: treatment.surface,
        transitionMs: treatment.transitionMs,
        cueInsetMs: treatment.cueInsetMs,
        spans: JSON.stringify(endsOf(plan.map((shot) => shot.timing))),
      };
    });
    for (const key of [
      "compositionKey",
      "surface",
      "transitionMs",
      "cueInsetMs",
      "spans",
    ] as const) {
      const values = signatures.map((signature) => signature[key]);
      expect(new Set(values).size).toBe(4);
    }
  });

  it("rejects a slug it does not own first", async () => {
    for (const formatKey of [
      "Claymation",
      " claymation",
      "claymation ",
      "paper-cutout",
      "",
    ]) {
      const recorder = createRecordingPort();
      const request = { ...materialInput("claymation", 4000), formatKey };
      const error = await caught(renderFormat(request, recorder.port));
      expect(error).toMatchObject({
        name: "RenderContractError",
        code: "UNSUPPORTED_FORMAT",
      });
      expect(recorder.resolved).toEqual([]);
      expect(recorder.timelines).toEqual([]);
    }
  });

  it("rejects a request that omits a required shot, role or cue", async () => {
    type Case = {
      name: string;
      code: string;
      build: (input: RenderInput) => RenderInput;
    };
    const failures: readonly Case[] = [
      {
        name: "a blank script",
        code: "INVALID_PROMPT",
        build: (input) => ({ ...input, prompt: "   " }),
      },
      {
        name: "an unpinned version",
        code: "INVALID_VERSION",
        build: (input) => ({
          ...input,
          sources: input.sources.map((source, index) =>
            index === 0 ? { ...source, version: 0 } : source,
          ),
        }),
      },
      {
        name: "an unknown role",
        code: "INVALID_ROLE",
        build: (input) => ({
          ...input,
          sources: input.sources.map((source, index) =>
            index === 0 ? { ...source, role: "actor" } : source,
          ),
        }),
      },
      {
        name: "a duplicate asset",
        code: "DUPLICATE_SOURCE",
        build: (input) => ({
          ...input,
          sources: [
            ...input.sources,
            { assetId: input.sources[0].assetId, version: 2, role: "brand" },
          ],
        }),
      },
      {
        name: "a missing shot",
        code: "MISSING_LAYER",
        build: (input) => ({
          ...input,
          sources: input.sources.filter((_, index) => index !== 0),
        }),
      },
      {
        name: "an extra shot",
        code: "INVALID_SOURCE",
        build: (input) => ({
          ...input,
          sources: [
            ...input.sources,
            { assetId: assetId(1, 9), version: 1, role: "scene" },
          ],
        }),
      },
      {
        name: "no narration",
        code: "MISSING_LAYER",
        build: (input) => {
          const sources = input.sources.filter((s) => s.role !== "voiceover");
          return { ...input, sources };
        },
      },
      {
        name: "two narration tracks",
        code: "INVALID_ROLE",
        build: (input) => ({
          ...input,
          sources: [
            ...input.sources,
            { assetId: assetId(2, 2), version: 1, role: "voiceover" },
          ],
        }),
      },
      {
        name: "two music beds",
        code: "INVALID_ROLE",
        build: (input) => ({
          ...input,
          sources: [
            ...input.sources,
            { assetId: assetId(3, 2), version: 1, role: "music" },
          ],
        }),
      },
      {
        name: "no cues",
        code: "MISSING_LAYER",
        build: (input) => ({ ...input, captions: [] }),
      },
      {
        name: "an extra cue",
        code: "INVALID_CAPTION",
        build: (input) => ({
          ...input,
          captions: [
            ...input.captions.slice(0, -1),
            { startMs: 3000, endMs: 3500, text: "extra" },
            { startMs: 3500, endMs: 4000, text: "last" },
          ],
        }),
      },
    ];

    for (const { name, code, build } of failures) {
      const recorder = createRecordingPort();
      const request = build(materialInput("claymation", 4000));
      const error = await caught(renderFormat(request, recorder.port));
      expect(error, name).toMatchObject({
        code,
        name: "RenderContractError",
      });
      expect(recorder.resolved, name).toEqual([]);
      expect(recorder.timelines, name).toEqual([]);
    }
  });

  it("rejects a duration the material cannot time", async () => {
    const failures = [
      { name: "too brief", formatKey: "claymation", durationMs: 900 },
      { name: "too long", formatKey: "lego", durationMs: 60_001 },
      { name: "fractional", formatKey: "felt", durationMs: 4000.5 },
      {
        name: "no time before the clay transition",
        formatKey: "claymation",
        durationMs: 1440,
      },
      { name: "barbie reveal", formatKey: "barbie", durationMs: 1000 },
    ] as const;

    for (const { name, formatKey, durationMs } of failures) {
      const recorder = createRecordingPort();
      const request = materialInput(formatKey, durationMs);
      const error = await caught(renderFormat(request, recorder.port));
      expect(error, name).toMatchObject({
        code: "INVALID_DURATION",
        name: "RenderContractError",
      });
      expect(recorder.resolved, name).toEqual([]);
      expect(recorder.timelines, name).toEqual([]);
    }
  });

  it("rejects a cue window that holds no 30 fps frame", async () => {
    // A cue whose rounded start and end land on the same frame never draws:
    // felt at 1,100 ms insets the first cue to [50, 57) and both round to frame
    // two, so that duration is refused instead of losing its caption.
    const empty = [
      { formatKey: "felt", durationMs: 1100, cue: [50, 57] },
      { formatKey: "claymation", durationMs: 1450, cue: [60, 61] },
      { formatKey: "barbie", durationMs: 1610, cue: [945, 947] },
    ] as const;

    for (const { formatKey, durationMs, cue } of empty) {
      expect(frameAtOrAfter(cue[0]), String(durationMs)).toBe(
        frameAtOrAfter(cue[1]),
      );
      let planned: unknown;
      try {
        planned = materialShotPlan(formatKey, durationMs);
      } catch (error) {
        planned = error;
      }
      expect(planned, String(durationMs)).toMatchObject({
        code: "INVALID_DURATION",
        name: "RenderContractError",
      });

      const recorder = createRecordingPort();
      const error = await caught(
        renderFormat(materialInput(formatKey, durationMs), recorder.port),
      );
      expect(error, String(durationMs)).toMatchObject({
        code: "INVALID_DURATION",
        name: "RenderContractError",
      });
      expect(recorder.resolved, String(durationMs)).toEqual([]);
      expect(recorder.timelines, String(durationMs)).toEqual([]);
    }

    // The same rhythm one frame better keeps a frame in every cue.
    for (const shot of materialShotPlan("felt", 1200)) {
      expect(frameAtOrAfter(shot.cue.startMs)).toBeLessThan(
        frameAtOrAfter(shot.cue.endMs),
      );
    }
  });

  it("reapplies cue windows after a delegated scene transition", async () => {
    const seen: RenderEffectId[] = [];
    const effects: RenderEffectAdapter = {
      effectIds: ["caption-overlay", "scene-transition"],
      async apply({ effectId, timeline }) {
        seen.push(effectId);
        // The reviewed reproduction: every cue stretched over the whole video.
        return {
          ...timeline,
          layers: timeline.layers.map((layer) =>
            layer.kind === "caption"
              ? { ...layer, timing: { startMs: 0, endMs: timeline.durationMs } }
              : layer,
          ),
        };
      },
    };
    const recorder = createRecordingPort({ effects });
    const input = materialInput("lego", 4000);

    const output = await renderFormat(input, recorder.port);

    expect(output.bytes.byteLength).toBeGreaterThan(0);
    expect(seen).toEqual(["caption-overlay", "scene-transition"]);
    const [timeline] = recorder.timelines;
    const plan = materialShotPlan("lego", 4000);
    const cues = timeline.layers.flatMap((layer) =>
      layer.kind === "caption"
        ? [{ timing: layer.timing, text: layer.text }]
        : [],
    );
    expect(cues.map((cue) => cue.timing)).toEqual(plan.map((shot) => shot.cue));
    expect(cues.map((cue) => cue.text)).toEqual(
      input.captions.map((caption) => caption.text.trim()),
    );
    for (const [index, cue] of cues.entries()) {
      expect(cue.timing.startMs).toBeGreaterThanOrEqual(
        plan[index].timing.startMs,
      );
      expect(cue.timing.endMs).toBeLessThanOrEqual(plan[index].timing.endMs);
    }
  });

  it("requires a pinned capability and both effects", async () => {
    type Case = {
      name: string;
      code: string;
      capabilities: readonly RenderCapability[];
    };
    const capability = materialCapability("lego");
    const failures: readonly Case[] = [
      { name: "no capability", code: "UNSUPPORTED_FORMAT", capabilities: [] },
      {
        name: "a foreign composition",
        code: "MISSING_CAPABILITY",
        capabilities: [{ ...capability, compositionKey: "lego:borrowed" }],
      },
      {
        name: "a composition that is not text",
        code: "INVALID_CAPABILITY",
        capabilities: [
          { ...capability, compositionKey: undefined as unknown as string },
        ],
      },
      {
        name: "a blank composition",
        code: "INVALID_CAPABILITY",
        capabilities: [{ ...capability, compositionKey: "  " }],
      },
      {
        name: "unapproved effects",
        code: "MISSING_CAPABILITY",
        capabilities: [
          {
            formatKey: "lego",
            compositionKey: materialTreatments.lego.compositionKey,
            mime: "video/mp4",
          },
        ],
      },
      {
        name: "a still container",
        code: "INVALID_CAPABILITY",
        capabilities: [{ ...capability, mime: "image/png" }],
      },
      {
        name: "two capabilities",
        code: "INVALID_CAPABILITY",
        capabilities: [capability, capability],
      },
    ];

    for (const { name, code, capabilities } of failures) {
      const recorder = createRecordingPort({ capabilities });
      const request = materialInput("lego", 4000);
      const error = await caught(renderFormat(request, recorder.port));
      expect(error, name).toMatchObject({
        code,
        name: "RenderContractError",
      });
      expect(recorder.resolved, name).toEqual([]);
      expect(recorder.timelines, name).toEqual([]);
    }
  });

  it("rejects stale, re-roled and empty pins before composing", async () => {
    type Case = {
      name: string;
      code: string;
      resolve: (source: RenderSource) => RenderResolvedSource;
    };
    const failures: readonly Case[] = [
      {
        name: "a newer version",
        code: "INVALID_VERSION",
        resolve: (source) => ({
          ...pinnedSource(source),
          version: source.version + 1,
        }),
      },
      {
        name: "a different asset",
        code: "UNRESOLVED_SOURCE",
        resolve: (source) => ({
          ...pinnedSource(source),
          assetId: assetId(9, 1),
        }),
      },
      {
        name: "a different role",
        code: "INVALID_ROLE",
        resolve: (source) => ({ ...pinnedSource(source), role: "music" }),
      },
      {
        name: "an empty source",
        code: "UNRESOLVED_SOURCE",
        resolve: (source) => ({ ...pinnedSource(source), byteLength: 0 }),
      },
    ];

    for (const { name, code, resolve } of failures) {
      const recorder = createRecordingPort({ resolve });
      const request = materialInput("felt", 4000);
      const error = await caught(renderFormat(request, recorder.port));
      expect(error, name).toMatchObject({
        code,
        name: "RenderContractError",
      });
      expect(recorder.resolved, name).toHaveLength(1);
      expect(recorder.timelines, name).toEqual([]);
    }
  });

  it("keeps an approved port edit under the treatment", async () => {
    const seen: RenderEffectId[] = [];
    const effects: RenderEffectAdapter = {
      effectIds: ["caption-overlay", "scene-transition"],
      async apply({ effectId, timeline }) {
        seen.push(effectId);
        return {
          ...timeline,
          layers: timeline.layers.map((layer) =>
            layer.kind === "caption"
              ? { ...layer, text: layer.text.toUpperCase() }
              : layer,
          ),
        };
      },
    };
    const recorder = createRecordingPort({ effects });
    const input = materialInput("felt", 4000);

    await renderFormat(input, recorder.port);

    expect(seen).toEqual(["caption-overlay", "scene-transition"]);
    const [timeline] = recorder.timelines;
    const scenes = timeline.layers.flatMap((layer) =>
      layer.kind === "scene" ? [layer.timing] : [],
    );
    expect(startsOf(scenes)).toEqual(starts(boundaries.felt));
    expect(endsOf(scenes)).toEqual(ends(boundaries.felt));
    const cues = timeline.layers.flatMap((layer) =>
      layer.kind === "caption" ? [layer.timing] : [],
    );
    const inset = rhythm.felt.cueInsetMs;
    expect(startsOf(cues)).toEqual(
      starts(boundaries.felt).map((ms) => ms + inset),
    );
    expect(endsOf(cues)).toEqual(
      ends(boundaries.felt).map((ms) => ms - rhythm.felt.transitionMs),
    );
    const texts = timeline.layers.flatMap((layer) =>
      layer.kind === "caption" ? [layer.text] : [],
    );
    expect(texts).toEqual(
      input.captions.map((caption) => caption.text.trim().toUpperCase()),
    );
  });

  it("rejects an approved edit that changes the requested duration", async () => {
    // Out-of-budget and fractional lengths must not be planned as if they were
    // the request: the violation is the changed duration, not the slug's timing.
    for (const durationMs of [5000, 250, 4_000_000, 4000.5]) {
      const effects: RenderEffectAdapter = {
        effectIds: ["caption-overlay", "scene-transition"],
        async apply({ timeline }) {
          return { ...timeline, durationMs };
        },
      };
      const recorder = createRecordingPort({ effects });
      const request = materialInput("felt", 4000);

      const error = await caught(renderFormat(request, recorder.port));

      expect(error, String(durationMs)).toMatchObject({
        name: "RenderContractError",
        code: "INVALID_TIMING",
      });
      expect(recorder.timelines, String(durationMs)).toEqual([]);
    }
  });

  it("leaves the caller's request exactly as it was supplied", async () => {
    const supplied = materialInput("felt", 4000);
    const request = frozenRequest(supplied);
    const recorder = createRecordingPort();

    await renderFormat(request, recorder.port);

    expect(request).toEqual(supplied);
    expect(recorder.timelines).toHaveLength(1);
  });

  it("lays the brand over the shot rhythm and under the cues", async () => {
    const recorder = createRecordingPort();
    const request = materialInput("claymation", 4000, { brand: true });

    await renderFormat(request, recorder.port);

    const [timeline] = recorder.timelines;
    expect(
      timeline.layers.map((layer) =>
        layer.kind === "caption" ? "caption" : layer.source.role,
      ),
    ).toEqual([
      "scene",
      "scene",
      "scene",
      "scene",
      "brand",
      "caption",
      "caption",
      "caption",
      "caption",
    ]);
    const brand = timeline.layers[4];
    if (brand.kind !== "scene") throw new Error("expected a brand layer");
    expect(brand.timing).toEqual({ startMs: 0, endMs: 4000 });
  });

  it("carries narration alone when no music bed is supplied", async () => {
    const recorder = createRecordingPort();
    const request = materialInput("barbie", 4000, { music: false });

    await renderFormat(request, recorder.port);

    const [timeline] = recorder.timelines;
    expect(timeline.audio).toEqual([
      {
        kind: "audio",
        track: 0,
        timing: { startMs: 0, endMs: 4000 },
        gainDb: 0,
        source: {
          assetId: assetId(2, 1),
          version: 1,
          role: "voiceover",
          mime: "audio/mpeg",
          byteLength: 4096,
        },
      },
    ]);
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

function png(width: number, height: number, color: string) {
  return ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `color=${color}:s=${width}x${height}`,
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

function localSource(
  id: string,
  version: number,
  role: RenderSourceRole,
  mime: RenderSourceMime,
  bytes: Uint8Array,
): LocalRenderSource {
  return {
    assetId: id,
    version,
    role,
    mime,
    byteLength: bytes.byteLength,
    bytes,
  };
}

/** Independent shot spans and colours for a 1,800 ms Lego build. */
const legoSample = {
  durationMs: 1800,
  shots: [
    { color: "red", span: [0, 360], rgb: [255, 0, 0] },
    { color: "lime", span: [360, 720], rgb: [0, 255, 0] },
    { color: "blue", span: [720, 1440], rgb: [0, 0, 255] },
    { color: "yellow", span: [1440, 1800], rgb: [255, 255, 0] },
  ],
} as const;

describe("stop-motion local sample", () => {
  let scratch: string;
  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "materials-test-"));
    vi.stubEnv("TMPDIR", scratch);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    const remaining = await readdir(scratch);
    await rm(scratch, { recursive: true, force: true });
    expect(remaining).toEqual([]);
  });

  it("decodes a lego build with narration and the music bed", async () => {
    const scenes = legoSample.shots.map(({ color }, index) =>
      localSource(
        assetId(1, index + 1),
        2,
        "scene",
        "image/png",
        png(72, 128, color),
      ),
    );
    const voiceover = localSource(
      assetId(2, 1),
      1,
      "voiceover",
      "audio/wav",
      tone(500),
    );
    const music = localSource(
      assetId(3, 1),
      3,
      "music",
      "audio/wav",
      tone(1200),
    );
    const sources = [...scenes, voiceover, music];
    const step = Math.floor(legoSample.durationMs / scenes.length);
    const request: RenderInput = {
      formatKey: "lego",
      prompt: "brick build beat",
      durationMs: legoSample.durationMs,
      sources: [
        ...scenes.map((source) => ({
          assetId: source.assetId,
          version: source.version,
          role: source.role,
        })),
        { assetId: assetId(2, 1), version: 1, role: "voiceover" },
        { assetId: assetId(3, 1), version: 3, role: "music" },
      ],
      captions: legoSample.shots.map((_, index) => ({
        startMs: index * step,
        endMs:
          index === scenes.length - 1
            ? legoSample.durationMs
            : (index + 1) * step,
        text: `Brick ${index + 1}`,
      })),
    };

    const output = await renderFormat(
      request,
      createLocalRenderPort({
        capabilities: [materialCapability("lego")],
        sources,
      }),
    );

    expect(output.mime).toBe("video/mp4");
    const plan = materialShotPlan("lego", legoSample.durationMs);
    expect(endsOf(plan.map((shot) => shot.timing))).toEqual(
      legoSample.shots.map(({ span }) => span[1]),
    );

    const rgb = frames(output.bytes);
    expect(rgb.length).toBe(54 * 64 * 3);
    // First shot ends at 360 ms. Its red channel fades before the next shot.
    const redAt = (frame: number) => rgb[(frame * 64 + 36) * 3];
    expect(redAt(7)).toBeGreaterThan(200);
    expect(redAt(10)).toBeLessThan(175);
    expect(redAt(10)).toBeGreaterThan(30);
    expect(
      legoSample.shots.map(({ span }) => {
        const midMs = (span[0] + span[1]) / 2;
        return pixel(rgb, Math.floor((midMs * 30) / 1000));
      }),
    ).toEqual(legoSample.shots.map(({ rgb }) => [...rgb]));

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
    expect(pcm.length / 4).toBeGreaterThanOrEqual(48000 * 1.8);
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
    // Narration opens alone, the bed enters with shot two, both run on.
    expect(amplitude(100, 500)).toBeGreaterThan(0.09);
    expect(amplitude(100, 1200)).toBeLessThan(0.002);
    expect(amplitude(600, 500)).toBeGreaterThan(0.09);
    expect(amplitude(600, 1200)).toBeGreaterThan(0.02);
    expect(amplitude(1700, 500)).toBeGreaterThan(0.09);
    expect(amplitude(1700, 1200)).toBeGreaterThan(0.02);
  }, 30_000);
});
