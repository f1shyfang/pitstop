import { execFileSync } from "node:child_process";
import { beforeAll, describe, expect, it } from "vitest";
import {
  type RenderCapability,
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
  renderSourceRoles,
} from "../../domain/render-contract";
import { createLocalRenderPort, type LocalRenderSource } from "./compositor";
import {
  formatKeys,
  motionCapability,
  motionEffects,
  motionPlan,
  motionSpec,
  renderFormat,
} from "./motion";

function asset(index: number) {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

const panelOne = asset(1);
const panelTwo = asset(2);
const panelThree = asset(3);
const backdropOne = asset(4);
const backdropTwo = asset(5);
const presenterAsset = asset(6);
const singer = asset(7);
const mark = asset(8);
const drawingVoice = asset(9);
const songVoice = asset(10);
const storyOne = asset(11);
const storyTwo = asset(12);
const storyThree = asset(13);
const narration = asset(14);
const score = asset(15);

const extraOverlay = { assetId: asset(30), version: 1, role: "overlay" };
const extraMusic = { assetId: asset(31), version: 1, role: "music" };

function scenesFrom(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    assetId: asset(40 + index),
    version: 1,
    role: "scene" as const,
  }));
}

type Calls = {
  capabilities: number;
  resolved: RenderSource[];
  composed: RenderTimeline[];
  applied: RenderEffectId[];
};

type EffectCall = { effectId: RenderEffectId; timeline: RenderTimeline };

function resolvePin(source: RenderSource): RenderResolvedSource {
  const audio = renderSourceRoles[source.role] === "audio";
  const mime = audio ? "audio/wav" : "image/png";
  return { ...source, mime, byteLength: 2048 };
}

/**
 * Recording port: it answers capabilities, pins and composition, and never
 * touches storage or a provider. Any format or plan rejection must leave every
 * counter at zero.
 */
function createPort(options: {
  input: RenderInput;
  capabilities?: readonly RenderCapability[];
  effects?: RenderEffectAdapter | null;
  resolve?: (source: RenderSource) => RenderResolvedSource;
  compose?: (timeline: RenderTimeline) => RenderOutput;
}) {
  const calls: Calls = {
    capabilities: 0,
    resolved: [],
    composed: [],
    applied: [],
  };
  const given =
    options.effects === undefined
      ? motionEffects(options.input)
      : options.effects;
  const effects = given
    ? {
        effectIds: given.effectIds,
        async apply(call: EffectCall) {
          calls.applied.push(call.effectId);
          return given.apply(call);
        },
      }
    : undefined;
  const port: RenderPort = {
    capabilities: () => {
      calls.capabilities += 1;
      if (options.capabilities) return options.capabilities;
      return [motionCapability(options.input.formatKey)];
    },
    async resolve(source) {
      calls.resolved.push(source);
      return (options.resolve ?? resolvePin)(source);
    },
    async compose(timeline) {
      calls.composed.push(timeline);
      if (options.compose) return options.compose(timeline);
      return {
        bytes: Uint8Array.from([timeline.layers.length, 1]),
        mime: "video/mp4",
      };
    },
    ...(effects ? { effects } : {}),
  };
  return { port, calls };
}

const chalkboardInput: RenderInput = {
  formatKey: "chalkboard",
  prompt: "  Draw the launch checklist  ",
  durationMs: 3_000,
  sources: [
    { assetId: panelOne, version: 2, role: "scene" },
    { assetId: panelTwo, version: 2, role: "scene" },
    { assetId: panelThree, version: 1, role: "scene" },
    { assetId: drawingVoice, version: 1, role: "voiceover" },
  ],
  captions: [
    { startMs: 0, endMs: 900, text: "  One board  " },
    { startMs: 900, endMs: 2_000, text: "Two boards" },
    { startMs: 2_000, endMs: 3_000, text: "Three boards" },
  ],
};

const singingAdInput: RenderInput = {
  formatKey: "singing-ad",
  prompt: "Sing the launch song",
  durationMs: 6_000,
  sources: [
    { assetId: singer, version: 1, role: "scene" },
    { assetId: songVoice, version: 3, role: "voiceover" },
  ],
  captions: [
    { startMs: 0, endMs: 2_000, text: "Verse one" },
    { startMs: 2_000, endMs: 4_000, text: "Verse two" },
    { startMs: 4_000, endMs: 6_000, text: "Hook" },
  ],
};

const pixarInput: RenderInput = {
  formatKey: "pixar",
  prompt: "Three beats of the launch story",
  durationMs: 3_000,
  sources: [
    { assetId: storyOne, version: 1, role: "scene" },
    { assetId: storyTwo, version: 1, role: "scene" },
    { assetId: storyThree, version: 1, role: "scene" },
    { assetId: narration, version: 2, role: "voiceover" },
    { assetId: score, version: 1, role: "music" },
  ],
  captions: [{ startMs: 0, endMs: 1_500, text: "It starts small" }],
};

const greenScreenInput: RenderInput = {
  formatKey: "pixar-green-screen",
  prompt: "Explain over the launch scenes",
  durationMs: 2_000,
  sources: [
    { assetId: backdropOne, version: 1, role: "scene" },
    { assetId: backdropTwo, version: 2, role: "scene" },
    { assetId: presenterAsset, version: 1, role: "overlay" },
    { assetId: mark, version: 1, role: "brand" },
    { assetId: narration, version: 1, role: "voiceover" },
  ],
  captions: [],
};

type FormatCase = {
  formatKey: string;
  input: RenderInput;
  layers: string[];
  spans: [number, number][];
  audio: { role: string; gainDb: number }[];
  applied: RenderEffectId[];
};

const motionCases: FormatCase[] = [
  {
    formatKey: "chalkboard",
    input: chalkboardInput,
    layers: ["scene", "scene", "scene", "caption", "caption", "caption"],
    spans: [
      [0, 900],
      [900, 2_000],
      [2_000, 3_000],
      [0, 900],
      [900, 2_000],
      [2_000, 3_000],
    ],
    audio: [{ role: "voiceover", gainDb: 0 }],
    applied: ["caption-overlay", "scene-transition"],
  },
  {
    formatKey: "singing-ad",
    input: singingAdInput,
    layers: ["scene", "caption", "caption", "caption"],
    spans: [
      [0, 6_000],
      [0, 2_000],
      [2_000, 4_000],
      [4_000, 6_000],
    ],
    audio: [{ role: "voiceover", gainDb: 0 }],
    applied: ["caption-overlay"],
  },
  {
    formatKey: "pixar",
    input: pixarInput,
    layers: ["scene", "scene", "scene", "caption"],
    spans: [
      [0, 1_000],
      [1_000, 2_000],
      [2_000, 3_000],
      [0, 1_500],
    ],
    audio: [
      { role: "voiceover", gainDb: 0 },
      { role: "music", gainDb: -12 },
    ],
    applied: ["caption-overlay", "scene-transition"],
  },
  {
    formatKey: "pixar-green-screen",
    input: greenScreenInput,
    layers: ["scene", "scene", "overlay", "brand"],
    spans: [
      [0, 1_000],
      [1_000, 2_000],
      [0, 2_000],
      [0, 2_000],
    ],
    audio: [{ role: "voiceover", gainDb: 0 }],
    applied: ["scene-transition"],
  },
];

function pinsOf(input: RenderInput) {
  return input.sources.map(({ assetId, version, role }) => ({
    assetId,
    version,
    role,
  }));
}

describe("motion format plan", () => {
  it("labels the exact slugs from the creative catalog", () => {
    const labels = formatKeys.map((key) => motionSpec(key).label);
    expect(labels).toEqual([
      "Chalkboard",
      "Singing Ad",
      "Pixar",
      "Pixar Green Screen",
    ]);
    expect(motionCapability("chalkboard").compositionKey).toBe(
      "chalkboard:chalk-beats",
    );
    expect(motionCapability("chalkboard").effectIds).toEqual([
      "caption-overlay",
      "scene-transition",
    ]);
  });

  it("fixes chalk panels on their spoken beats", () => {
    const plan = motionPlan(chalkboardInput);
    const stages = plan.stages.map(({ role, timing }) => [
      role,
      timing.startMs,
      timing.endMs,
    ]);
    expect(stages).toEqual([
      ["scene", 0, 900],
      ["scene", 900, 2_000],
      ["scene", 2_000, 3_000],
    ]);
    expect(plan.captions.map(({ text }) => text)).toEqual([
      "One board",
      "Two boards",
      "Three boards",
    ]);
    expect(plan.audio).toEqual([
      {
        role: "voiceover",
        assetId: drawingVoice,
        version: 1,
        gainDb: 0,
        timing: { startMs: 0, endMs: 3_000 },
      },
    ]);
    expect(plan.compositionKey).toBe("chalkboard:chalk-beats");
    expect(plan.effectIds).toEqual(["caption-overlay", "scene-transition"]);
  });

  it("declares only the effects a request needs", () => {
    expect(motionEffects(chalkboardInput).effectIds).toEqual([
      "caption-overlay",
      "scene-transition",
    ]);
    expect(motionEffects(singingAdInput).effectIds).toEqual([
      "caption-overlay",
    ]);
    expect(motionEffects(pixarInput).effectIds).toEqual([
      "caption-overlay",
      "scene-transition",
    ]);
    expect(motionEffects(greenScreenInput).effectIds).toEqual([
      "scene-transition",
    ]);
  });

  it("keeps one role and effect policy across requests", async () => {
    const spec = motionSpec("chalkboard");
    (spec.allowedRoles as RenderSourceRole[]).push("overlay");
    (spec.effectIds as RenderEffectId[]).pop();
    const input: RenderInput = {
      ...chalkboardInput,
      sources: [...chalkboardInput.sources, extraOverlay],
    };
    const { port, calls } = createPort({ input, effects: null });

    await expect(renderFormat(input, port)).rejects.toMatchObject({
      code: "INVALID_ROLE",
    });
    expect(calls.capabilities).toBe(0);
    expect(motionCapability("chalkboard").effectIds).toEqual([
      "caption-overlay",
      "scene-transition",
    ]);
  });
});

describe("motion format composition", () => {
  it.each(motionCases)(
    "composes $formatKey with ordered, timed layers",
    async (entry) => {
      const { port, calls } = createPort({ input: entry.input });

      const output = await renderFormat(entry.input, port);

      expect(output.mime).toBe("video/mp4");
      expect(output.bytes.byteLength).toBeGreaterThan(0);
      const timeline = calls.composed[0];
      expect(timeline.formatKey).toBe(entry.formatKey);
      expect(timeline.durationMs).toBe(entry.input.durationMs);
      expect(timeline.prompt).toBe(entry.input.prompt.trim());
      const roles = timeline.layers.map((layer) =>
        layer.kind === "caption" ? "caption" : layer.source.role,
      );
      expect(roles).toEqual(entry.layers);
      const spans = timeline.layers.map(({ timing }) => [
        timing.startMs,
        timing.endMs,
      ]);
      expect(spans).toEqual(entry.spans);
      const tracks = timeline.audio.map(({ source, gainDb }) => ({
        role: source.role,
        gainDb,
      }));
      expect(tracks).toEqual(entry.audio);
      expect(calls.applied).toEqual(entry.applied);
      expect(calls.resolved).toEqual(pinsOf(entry.input));
    },
  );

  it("draws chalkboard panels in the order they were authored", async () => {
    const authored = [chalkboardInput.sources[2], chalkboardInput.sources[1]];
    const input: RenderInput = {
      ...chalkboardInput,
      sources: [
        ...authored,
        chalkboardInput.sources[0],
        chalkboardInput.sources[3],
      ],
    };
    const { port, calls } = createPort({ input });

    await renderFormat(input, port);

    const drawn = calls.composed[0].layers.map((layer) =>
      layer.kind === "scene" ? layer.source.assetId : "caption",
    );
    expect(drawn).toEqual([
      panelThree,
      panelTwo,
      panelOne,
      "caption",
      "caption",
      "caption",
    ]);
  });

  it("keeps plan metadata out of the prompt and the asset IDs", async () => {
    const { port, calls } = createPort({ input: greenScreenInput });

    await renderFormat(greenScreenInput, port);

    const timeline = calls.composed[0];
    expect(timeline.prompt).toBe("Explain over the launch scenes");
    expect(calls.resolved.map(({ assetId }) => assetId)).toEqual([
      backdropOne,
      backdropTwo,
      presenterAsset,
      mark,
      narration,
    ]);
  });
});

type RejectionCase = { name: string; input: RenderInput; code: string };

const rejections: RejectionCase[] = [
  {
    name: "a catalog slug outside the motion set",
    input: { ...chalkboardInput, formatKey: "claymation" },
    code: "UNSUPPORTED_FORMAT",
  },
  {
    name: "an unknown format key",
    input: { ...chalkboardInput, formatKey: "not-a-format" },
    code: "UNSUPPORTED_FORMAT",
  },
  {
    name: "a chalkboard shorter than its minimum",
    input: { ...chalkboardInput, durationMs: 1_000 },
    code: "INVALID_DURATION",
  },
  {
    name: "a chalkboard without a voiceover",
    input: {
      ...chalkboardInput,
      sources: chalkboardInput.sources.slice(0, 3),
    },
    code: "MISSING_LAYER",
  },
  {
    name: "a chalkboard with a single panel",
    input: {
      ...chalkboardInput,
      sources: [chalkboardInput.sources[0], chalkboardInput.sources[3]],
      captions: [{ startMs: 0, endMs: 3_000, text: "One" }],
    },
    code: "MISSING_LAYER",
  },
  {
    name: "a chalkboard overlay layer",
    input: {
      ...chalkboardInput,
      sources: [...chalkboardInput.sources, extraOverlay],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a chalkboard music bed",
    input: {
      ...chalkboardInput,
      sources: [...chalkboardInput.sources, extraMusic],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a chalkboard without cues",
    input: { ...chalkboardInput, captions: [] },
    code: "INVALID_CAPTION",
  },
  {
    name: "chalkboard cues with a gap",
    input: {
      ...chalkboardInput,
      captions: [
        { startMs: 0, endMs: 900, text: "One" },
        { startMs: 1_000, endMs: 2_000, text: "Two" },
        { startMs: 2_000, endMs: 3_000, text: "Three" },
      ],
    },
    code: "INVALID_TIMING",
  },
  {
    name: "chalkboard cues that end before the duration",
    input: {
      ...chalkboardInput,
      captions: [
        { startMs: 0, endMs: 900, text: "One" },
        { startMs: 900, endMs: 2_000, text: "Two" },
        { startMs: 2_000, endMs: 2_800, text: "Three" },
      ],
    },
    code: "INVALID_TIMING",
  },
  {
    name: "two chalk panels behind three cues",
    input: {
      ...chalkboardInput,
      sources: [
        chalkboardInput.sources[0],
        chalkboardInput.sources[1],
        chalkboardInput.sources[3],
      ],
    },
    code: "INVALID_TIMING",
  },
  {
    name: "an unpinned chalkboard version",
    input: {
      ...chalkboardInput,
      sources: [
        { assetId: panelOne, version: 0, role: "scene" },
        ...chalkboardInput.sources.slice(1),
      ],
    },
    code: "INVALID_VERSION",
  },
  {
    name: "an unknown chalkboard role",
    input: {
      ...chalkboardInput,
      sources: [
        ...chalkboardInput.sources.slice(0, 3),
        { assetId: drawingVoice, version: 1, role: "narrator" },
      ],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a singing ad with two characters",
    input: {
      ...singingAdInput,
      sources: [
        ...singingAdInput.sources,
        { assetId: backdropOne, version: 1, role: "scene" },
      ],
    },
    code: "INVALID_SOURCE",
  },
  {
    name: "a singing ad with one lyric",
    input: {
      ...singingAdInput,
      captions: [{ startMs: 0, endMs: 6_000, text: "Hook" }],
    },
    code: "INVALID_CAPTION",
  },
  {
    name: "a singing ad shorter than its minimum",
    input: { ...singingAdInput, durationMs: 3_000, captions: [] },
    code: "INVALID_DURATION",
  },
  {
    name: "a singing ad music bed",
    input: {
      ...singingAdInput,
      sources: [...singingAdInput.sources, extraMusic],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a pixar cut with one scene",
    input: { ...pixarInput, sources: pixarInput.sources.slice(0, 1) },
    code: "MISSING_LAYER",
  },
  {
    name: "a pixar overlay layer",
    input: { ...pixarInput, sources: [...pixarInput.sources, extraOverlay] },
    code: "INVALID_ROLE",
  },
  {
    name: "a green screen without a presenter",
    input: {
      ...greenScreenInput,
      sources: greenScreenInput.sources.slice(0, 2),
    },
    code: "MISSING_LAYER",
  },
  {
    name: "a green screen with one background",
    input: {
      ...greenScreenInput,
      sources: [
        greenScreenInput.sources[0],
        greenScreenInput.sources[2],
        greenScreenInput.sources[4],
      ],
    },
    code: "MISSING_LAYER",
  },
  {
    name: "a green screen with two presenters",
    input: {
      ...greenScreenInput,
      sources: [...greenScreenInput.sources, extraOverlay],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a green screen music bed",
    input: {
      ...greenScreenInput,
      sources: [...greenScreenInput.sources, extraMusic],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a green screen with too many backgrounds",
    input: {
      ...greenScreenInput,
      sources: [
        ...scenesFrom(9),
        greenScreenInput.sources[2],
        greenScreenInput.sources[4],
      ],
    },
    code: "INVALID_SOURCE",
  },
];

describe("motion format rejections", () => {
  it.each(rejections)("rejects $name before any work", async (entry) => {
    const { port, calls } = createPort({ input: entry.input, effects: null });

    await expect(renderFormat(entry.input, port)).rejects.toMatchObject({
      code: entry.code,
    });
    expect(calls.capabilities).toBe(0);
    expect(calls.resolved).toEqual([]);
    expect(calls.composed).toEqual([]);
  });

  it("rejects a stale pinned version before composing", async () => {
    const { port, calls } = createPort({
      input: chalkboardInput,
      resolve: (source) => ({
        ...resolvePin(source),
        version: source.version + 1,
      }),
    });

    await expect(renderFormat(chalkboardInput, port)).rejects.toMatchObject({
      code: "INVALID_VERSION",
    });
    expect(calls.composed).toEqual([]);
  });

  it("rejects a resolver that substitutes another asset", async () => {
    const { port, calls } = createPort({
      input: chalkboardInput,
      resolve: (source) => ({ ...resolvePin(source), assetId: asset(99) }),
    });

    await expect(renderFormat(chalkboardInput, port)).rejects.toMatchObject({
      code: "UNRESOLVED_SOURCE",
    });
    expect(calls.composed).toEqual([]);
  });

  it("rejects a request whose capability approves no effects", async () => {
    const { port, calls } = createPort({
      input: pixarInput,
      capabilities: [{ ...motionCapability("pixar"), effectIds: [] }],
      effects: null,
    });

    await expect(renderFormat(pixarInput, port)).rejects.toMatchObject({
      code: "MISSING_CAPABILITY",
    });
    expect(calls.resolved).toEqual([]);
  });

  it("rejects a port bound to another composition key", async () => {
    const { port, calls } = createPort({
      input: pixarInput,
      capabilities: [
        { ...motionCapability("pixar"), compositionKey: "wrong-composition" },
      ],
    });

    await expect(renderFormat(pixarInput, port)).rejects.toMatchObject({
      code: "INVALID_CAPABILITY",
    });
    expect(calls.capabilities).toBe(1);
    expect(calls.composed).toEqual([]);
  });

  it("rejects a capability pinned to another format's composition", async () => {
    const { port, calls } = createPort({
      input: greenScreenInput,
      capabilities: [
        {
          ...motionCapability("pixar-green-screen"),
          compositionKey: "pixar:scene-motion",
        },
      ],
    });

    await expect(renderFormat(greenScreenInput, port)).rejects.toMatchObject({
      code: "INVALID_CAPABILITY",
    });
    expect(calls.composed).toEqual([]);
  });

  it("rejects a port with no approved adapter bound", async () => {
    const { port, calls } = createPort({
      input: chalkboardInput,
      effects: null,
    });

    await expect(renderFormat(chalkboardInput, port)).rejects.toMatchObject({
      code: "MISSING_CAPABILITY",
    });
    expect(calls.resolved).toEqual([]);
  });

  it("rejects an adapter that stages nothing", async () => {
    const { port, calls } = createPort({
      input: chalkboardInput,
      effects: {
        effectIds: ["caption-overlay", "scene-transition"],
        async apply({ timeline }) {
          return timeline;
        },
      },
    });

    await expect(renderFormat(chalkboardInput, port)).rejects.toMatchObject({
      code: "INVALID_TIMING",
    });
    expect(calls.composed).toEqual([]);
  });

  it("rejects an adapter that ignores the spoken beats", async () => {
    const honest = motionEffects(chalkboardInput);
    const { port, calls } = createPort({
      input: chalkboardInput,
      effects: {
        effectIds: honest.effectIds,
        async apply({ effectId, timeline }) {
          const staged = await honest.apply({ effectId, timeline });
          return {
            ...staged,
            layers: staged.layers.map((layer, index) =>
              layer.kind === "scene"
                ? {
                    ...layer,
                    timing: {
                      startMs: index * 1_000,
                      endMs: (index + 1) * 1_000,
                    },
                  }
                : layer,
            ),
          };
        },
      },
    });

    await expect(renderFormat(chalkboardInput, port)).rejects.toMatchObject({
      code: "INVALID_TIMING",
    });
    expect(calls.composed).toEqual([]);
  });

  it("stages only the timeline it planned", async () => {
    const adapter = motionEffects(chalkboardInput);
    const storyPin = resolvePin({
      assetId: storyOne,
      version: 1,
      role: "scene",
    });
    const story: RenderTimeline = {
      formatKey: "pixar",
      compositionKey: "pixar:scene-motion",
      mime: "video/mp4",
      prompt: pixarInput.prompt,
      durationMs: pixarInput.durationMs,
      layers: [
        {
          kind: "scene",
          layer: 0,
          timing: { startMs: 0, endMs: 1_500 },
          source: storyPin,
        },
      ],
      audio: [],
    };

    await expect(
      adapter.apply({ effectId: "caption-overlay", timeline: story }),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    await expect(
      adapter.apply({
        effectId: "caption-overlay",
        timeline: { ...story, formatKey: "chalkboard", durationMs: 5_000 },
      }),
    ).rejects.toMatchObject({ code: "INVALID_DURATION" });
  });

  it("rejects a staged timeline that rewrites the request", async () => {
    const honest = motionEffects(pixarInput);
    const { port, calls } = createPort({
      input: pixarInput,
      effects: {
        effectIds: honest.effectIds,
        async apply({ effectId, timeline }) {
          const staged = await honest.apply({ effectId, timeline });
          return { ...staged, prompt: "A different film" };
        },
      },
    });

    await expect(renderFormat(pixarInput, port)).rejects.toMatchObject({
      code: "INVALID_PROMPT",
    });
    expect(calls.composed).toEqual([]);
  });

  it("fails closed when the request changes mid-render", async () => {
    const cues = chalkboardInput.captions.map((cue) => ({ ...cue }));
    const input: RenderInput = { ...chalkboardInput, captions: cues };
    const { port, calls } = createPort({
      input,
      resolve: (source) => {
        cues[0].text = "Rewritten while resolving";
        return resolvePin(source);
      },
    });

    await expect(renderFormat(input, port)).rejects.toMatchObject({
      code: "INVALID_CAPTION",
    });
    expect(calls.composed).toEqual([]);
  });

  it("rejects empty composed bytes", async () => {
    const { port, calls } = createPort({
      input: singingAdInput,
      compose: () => ({ bytes: new Uint8Array(0), mime: "video/mp4" }),
    });

    await expect(renderFormat(singingAdInput, port)).rejects.toMatchObject({
      code: "INVALID_OUTPUT",
    });
    expect(calls.composed).toHaveLength(1);
  });
});

// Every fixture below is synthesized locally: single-colour panels, one plain
// white figure on a transparent border, and a plain sine tone. No external
// asset, celebrity or copyrighted work is involved.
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
    { input, timeout: 5_000, maxBuffer: 4 * 1024 * 1024 },
  );
}

function localSource(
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

function panel(id: string, color: string) {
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
  return localSource(id, "scene", "image/png", bytes);
}

// A white original figure inside a transparent border, so the backgrounds
// behind it stay measurable in the composed frames.
function presenter(id: string) {
  const bytes = ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "color=c=black:s=72x128:r=1",
    "-vf",
    "drawbox=x=12:y=24:w=48:h=80:color=white:t=fill," +
      "format=rgba,colorkey=0x000000:0.01:0.0",
    "-frames:v",
    "1",
    "-c:v",
    "png",
    "-f",
    "image2pipe",
  ]);
  return localSource(id, "overlay", "image/png", bytes);
}

function tone(id: string, hz: number) {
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
  return localSource(id, "voiceover", "audio/wav", wav);
}

function frames(bytes: Uint8Array) {
  return ffmpeg(
    ["-i", "pipe:0", "-vf", "scale=8:8", "-pix_fmt", "rgb24", "-f", "rawvideo"],
    bytes,
  );
}

function pixel(rgb: Buffer, frame: number, index: number) {
  const offset = (frame * 64 + index) * 3;
  return Array.from(rgb.subarray(offset, offset + 3)).map((channel) =>
    channel > 180 ? 255 : channel < 50 ? 0 : channel,
  );
}

function rms(pcm: Buffer, startSample: number, samples: number) {
  let sum = 0;
  for (let index = 0; index < samples; index += 1) {
    const value = pcm.readFloatLE(4 * (startSample + index));
    sum += value * value;
  }
  return Math.sqrt(sum / samples);
}

const red = [255, 0, 0];
const blue = [0, 0, 255];
const lime = [0, 255, 0];
const magenta = [255, 0, 255];
const yellow = [255, 255, 0];
const white = [255, 255, 255];

type Fixtures = {
  chalkOne: LocalRenderSource;
  chalkTwo: LocalRenderSource;
  chalkThree: LocalRenderSource;
  backdropMagenta: LocalRenderSource;
  backdropYellow: LocalRenderSource;
  presenter: LocalRenderSource;
  voice: LocalRenderSource;
};

let fixtures: Fixtures;

function pinOf({ assetId, version, role }: LocalRenderSource) {
  return { assetId, version, role };
}

describe("motion formats through the local compositor", () => {
  beforeAll(() => {
    fixtures = {
      chalkOne: panel(panelOne, "red"),
      chalkTwo: panel(panelTwo, "blue"),
      chalkThree: panel(panelThree, "lime"),
      backdropMagenta: panel(backdropOne, "magenta"),
      backdropYellow: panel(backdropTwo, "yellow"),
      presenter: presenter(presenterAsset),
      voice: tone(drawingVoice, 500),
    };
  });

  it("draws each chalk panel on its spoken beat", async () => {
    const panels = [fixtures.chalkOne, fixtures.chalkTwo, fixtures.chalkThree];
    const input: RenderInput = {
      formatKey: "chalkboard",
      prompt: "Chalk the launch checklist",
      durationMs: 2_000,
      sources: [...panels.map(pinOf), pinOf(fixtures.voice)],
      captions: [
        { startMs: 0, endMs: 700, text: "One" },
        { startMs: 700, endMs: 1_400, text: "Two" },
        { startMs: 1_400, endMs: 2_000, text: "Three" },
      ],
    };

    const output = await renderFormat(
      input,
      createLocalRenderPort({
        capabilities: [motionCapability("chalkboard")],
        sources: [...panels, fixtures.voice],
        effects: motionEffects(input),
      }),
    );

    expect(output.mime).toBe("video/mp4");
    const rgb = frames(output.bytes);
    const at = (ms: number) => pixel(rgb, Math.floor((ms * 30) / 1_000), 36);
    expect([200, 800, 1_000, 1_600, 1_800].map(at)).toEqual([
      red,
      blue,
      blue,
      lime,
      lime,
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
    expect(pcm.length).toBeGreaterThanOrEqual(96_000 * 4);
    // FFmpeg sine has peak 1/8. Its RMS is peak / sqrt(2), with AAC rounding.
    expect(rms(pcm, 12_000, 4_800)).toBeCloseTo(1 / (8 * Math.SQRT2), 2);
  });

  it("keeps one presenter over changing backgrounds", async () => {
    const input: RenderInput = {
      formatKey: "pixar-green-screen",
      prompt: "Explain over the launch scenes",
      durationMs: 2_000,
      sources: [
        pinOf(fixtures.backdropMagenta),
        pinOf(fixtures.backdropYellow),
        pinOf(fixtures.presenter),
        pinOf(fixtures.voice),
      ],
      captions: [],
    };

    const output = await renderFormat(
      input,
      createLocalRenderPort({
        capabilities: [motionCapability("pixar-green-screen")],
        sources: [
          fixtures.backdropMagenta,
          fixtures.backdropYellow,
          fixtures.presenter,
          fixtures.voice,
        ],
        effects: motionEffects(input),
      }),
    );

    expect(output.mime).toBe("video/mp4");
    const rgb = frames(output.bytes);
    const at = (ms: number, index: number) =>
      pixel(rgb, Math.floor((ms * 30) / 1_000), index);
    expect([at(200, 4), at(200, 36)]).toEqual([magenta, white]);
    expect([at(1_700, 4), at(1_700, 36)]).toEqual([yellow, white]);
  });
});
