import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  type RenderTiming,
  renderSourceRoles,
} from "../../domain/render-contract";
import { createLocalRenderPort, type LocalRenderSource } from "./compositor";
import {
  formatCompositions,
  formatKeys,
  renderFormat,
  type TakesDirection,
  type TakesFormatKey,
  type TakesPlacedScene,
  type TakesPlacement,
  type TakesSpeaker,
  type TakesVisualRole,
} from "./takes";

const assets = {
  monologue: "10000000-0000-4000-8000-000000000001",
  takeOne: "10000000-0000-4000-8000-000000000002",
  takeTwo: "10000000-0000-4000-8000-000000000003",
  takeThree: "10000000-0000-4000-8000-000000000004",
  driver: "10000000-0000-4000-8000-000000000005",
  passenger: "10000000-0000-4000-8000-000000000006",
  board: "10000000-0000-4000-8000-000000000007",
  voice: "10000000-0000-4000-8000-000000000008",
  music: "10000000-0000-4000-8000-000000000009",
  brand: "10000000-0000-4000-8000-00000000000a",
};

const localAssets = {
  first: "20000000-0000-4000-8000-000000000001",
  second: "20000000-0000-4000-8000-000000000002",
  third: "20000000-0000-4000-8000-000000000003",
  driver: "20000000-0000-4000-8000-000000000004",
  passenger: "20000000-0000-4000-8000-000000000005",
  voice: "20000000-0000-4000-8000-000000000006",
};

function source(
  assetId: string,
  role: RenderSourceRole,
  version = 1,
): RenderInput["sources"][number] {
  return { assetId, version, role };
}

type Fixture = Readonly<{ input: RenderInput; direction: TakesDirection }>;

const fixtures: Readonly<Record<TakesFormatKey, Fixture>> = {
  yapper: {
    input: {
      formatKey: "yapper",
      prompt: "  talking to the front camera  ",
      durationMs: 12_000,
      sources: [
        source(assets.monologue, "scene", 3),
        source(assets.voice, "voiceover"),
        source(assets.brand, "brand", 2),
      ],
      captions: [
        { startMs: 0, endMs: 5_000, text: "I shipped the thing" },
        { startMs: 5_000, endMs: 12_000, text: "and ten strangers tried it" },
      ],
    },
    direction: {},
  },
  "three-takes": {
    input: {
      formatKey: "three-takes",
      prompt: "Beginner, intermediate, expert",
      durationMs: 9_000,
      sources: [
        source(assets.takeOne, "scene"),
        source(assets.takeTwo, "scene"),
        source(assets.takeThree, "scene", 2),
        source(assets.voice, "voiceover"),
      ],
      captions: [
        { startMs: 0, endMs: 3_000, text: "I just started" },
        { startMs: 3_000, endMs: 6_000, text: "I ship every week" },
        { startMs: 6_000, endMs: 9_000, text: "I ship for users" },
      ],
    },
    direction: {},
  },
  "two-people-car": {
    input: {
      formatKey: "two-people-car",
      prompt: "Two friends on a drive",
      durationMs: 20_000,
      sources: [
        source(assets.driver, "scene", 4),
        source(assets.passenger, "overlay"),
        source(assets.voice, "voiceover", 2),
        source(assets.music, "music"),
      ],
      captions: [
        { startMs: 0, endMs: 11_000, text: "I cannot find my first customer" },
        { startMs: 11_000, endMs: 20_000, text: "That is what this fixes" },
      ],
    },
    direction: { speakers: { driver: "scene", passenger: "overlay" } },
  },
  "whiteboard-explainer": {
    input: {
      formatKey: "whiteboard-explainer",
      prompt: "Draw the funnel, then the leak",
      durationMs: 18_000,
      sources: [
        source(assets.board, "scene"),
        source(assets.voice, "voiceover"),
      ],
      captions: [
        { startMs: 0, endMs: 6_000, text: "Step one: the traffic" },
        { startMs: 6_000, endMs: 12_000, text: "Step two: the signup" },
        { startMs: 12_000, endMs: 18_000, text: "Step three: the leak" },
      ],
    },
    direction: { stages: 3 },
  },
};

type Expectation = Readonly<{
  roles: readonly string[];
  visuals: readonly RenderTiming[];
  audio: readonly (readonly [RenderSourceRole, number])[];
  effects: readonly RenderEffectId[];
}>;

const expectations: Readonly<Record<TakesFormatKey, Expectation>> = {
  yapper: {
    roles: ["scene", "brand", "caption", "caption"],
    visuals: [
      { startMs: 0, endMs: 12_000 },
      { startMs: 0, endMs: 12_000 },
    ],
    audio: [["voiceover", 0]],
    effects: ["caption-overlay"],
  },
  "three-takes": {
    roles: ["scene", "scene", "scene", "caption", "caption", "caption"],
    visuals: [
      { startMs: 0, endMs: 3_000 },
      { startMs: 3_000, endMs: 6_000 },
      { startMs: 6_000, endMs: 9_000 },
    ],
    audio: [["voiceover", 0]],
    effects: ["caption-overlay", "scene-transition"],
  },
  "two-people-car": {
    roles: ["scene", "overlay", "caption", "caption"],
    visuals: [
      { startMs: 0, endMs: 20_000 },
      { startMs: 0, endMs: 20_000 },
    ],
    audio: [
      ["voiceover", 0],
      ["music", -12],
    ],
    effects: ["caption-overlay"],
  },
  "whiteboard-explainer": {
    roles: ["scene", "caption", "caption", "caption"],
    visuals: [{ startMs: 0, endMs: 18_000 }],
    audio: [["voiceover", 0]],
    effects: ["caption-overlay"],
  },
};

function capabilityFor(
  key: TakesFormatKey,
  overrides: Partial<RenderCapability> = {},
): RenderCapability {
  return {
    formatKey: overrides.formatKey ?? key,
    compositionKey: overrides.compositionKey ?? formatCompositions[key],
    mime: overrides.mime ?? "video/mp4",
    effectIds: overrides.effectIds ?? ["caption-overlay", "scene-transition"],
  };
}

function recordingPort({
  capabilities,
  resolve,
  compose,
}: {
  capabilities: readonly RenderCapability[];
  resolve?: (pin: RenderSource) => RenderResolvedSource;
  compose?: (timeline: RenderTimeline) => RenderOutput;
}) {
  const resolved: RenderSource[] = [];
  const composed: RenderTimeline[] = [];
  const effects: RenderEffectId[] = [];
  const adapter: RenderEffectAdapter = {
    effectIds: ["caption-overlay", "scene-transition"],
    async apply({ effectId, timeline }) {
      effects.push(effectId);
      return timeline;
    },
  };
  const port: RenderPort = {
    capabilities: () => capabilities,
    effects: adapter,
    async resolve(pin) {
      resolved.push(pin);
      const pinned = resolve?.(pin);
      if (pinned) return pinned;
      const kind =
        renderSourceRoles[pin.role] === "audio" ? "audio/mpeg" : "video/mp4";
      return { ...pin, mime: kind, byteLength: 4096 };
    },
    async compose(timeline) {
      composed.push(timeline);
      const output = compose?.(timeline);
      if (output) return output;
      return {
        bytes: new Uint8Array([timeline.layers.length, 1]),
        mime: timeline.mime,
      };
    },
  };
  return { port, resolved, composed, effects };
}

function layerRoles(timeline: RenderTimeline): string[] {
  return timeline.layers.map((layer) =>
    layer.kind === "caption" ? "caption" : layer.source.role,
  );
}

function visualTimings(timeline: RenderTimeline): RenderTiming[] {
  return timeline.layers.flatMap((layer) =>
    layer.kind === "scene" ? [layer.timing] : [],
  );
}

function caught(run: Promise<RenderOutput>) {
  return run.catch((error) => error);
}

describe("camera-led house format direction", () => {
  it("renders exactly the four pinned slugs and compositions", () => {
    expect(formatKeys).toEqual([
      "yapper",
      "three-takes",
      "two-people-car",
      "whiteboard-explainer",
    ]);
    expect(formatCompositions).toEqual({
      yapper: "yapper:monologue-captions",
      "three-takes": "three-takes:sequential-takes",
      "two-people-car": "two-people-car:split-dialogue",
      "whiteboard-explainer": "whiteboard-explainer:progressive-diagram",
    });
  });

  it.each(formatKeys)("renders %s with its pinned composition", async (key) => {
    const fixture = fixtures[key];
    const expected = expectations[key];
    const recorded = recordingPort({ capabilities: [capabilityFor(key)] });

    const output = await renderFormat(
      fixture.input,
      recorded.port,
      fixture.direction,
    );

    expect(output.mime).toBe("video/mp4");
    expect(output.bytes.byteLength).toBeGreaterThan(0);
    expect(recorded.resolved).toEqual(fixture.input.sources);
    expect(recorded.composed).toHaveLength(1);
    const timeline = recorded.composed[0];
    expect(timeline.formatKey).toBe(key);
    expect(timeline.compositionKey).toBe(formatCompositions[key]);
    expect(timeline.prompt).toBe(fixture.input.prompt.trim());
    expect(timeline.durationMs).toBe(fixture.input.durationMs);
    expect(layerRoles(timeline)).toEqual(expected.roles);
    expect(visualTimings(timeline)).toEqual(expected.visuals);
    const audio = timeline.audio.map((track) => [
      track.source.role,
      track.gainDb,
    ]);
    expect(audio).toEqual(expected.audio);
    expect(timeline.layers.at(-1)).toMatchObject({ kind: "caption" });
    expect(recorded.effects).toEqual(expected.effects);
  });

  it("accepts the exact slug and prompt with surrounding space", async () => {
    const recorded = recordingPort({ capabilities: [capabilityFor("yapper")] });

    await renderFormat(
      { ...fixtures.yapper.input, formatKey: " yapper " },
      recorded.port,
    );

    expect(recorded.composed[0].formatKey).toBe("yapper");
    expect(recorded.composed[0].prompt).toBe("talking to the front camera");
  });
});

type Rejection = Readonly<{
  name: string;
  key: TakesFormatKey;
  input?: RenderInput;
  direction?: TakesDirection;
  capabilities?: readonly RenderCapability[];
  code: RenderContractErrorCode;
}>;

const monologue = fixtures.yapper.input;
const takes = fixtures["three-takes"].input;
const car = fixtures["two-people-car"].input;
const board = fixtures["whiteboard-explainer"].input;

const rejections: readonly Rejection[] = [
  {
    name: "an unknown slug",
    key: "yapper",
    input: { ...monologue, formatKey: "podcast" },
    code: "UNSUPPORTED_FORMAT",
  },
  {
    name: "a differently cased slug",
    key: "yapper",
    input: { ...monologue, formatKey: "Yapper" },
    code: "UNSUPPORTED_FORMAT",
  },
  {
    name: "a look with no bound capability",
    key: "yapper",
    capabilities: [],
    code: "MISSING_CAPABILITY",
  },
  {
    name: "another look's capability",
    key: "yapper",
    capabilities: [capabilityFor("three-takes")],
    code: "MISSING_CAPABILITY",
  },
  {
    name: "two capabilities for one look",
    key: "yapper",
    capabilities: [
      capabilityFor("yapper"),
      capabilityFor("yapper", { compositionKey: "yapper:alternate" }),
    ],
    code: "INVALID_CAPABILITY",
  },
  {
    name: "a look composed elsewhere",
    key: "yapper",
    capabilities: [capabilityFor("yapper", { compositionKey: "yapper:other" })],
    code: "INVALID_CAPABILITY",
  },
  {
    name: "a still container for a camera look",
    key: "yapper",
    capabilities: [capabilityFor("yapper", { mime: "image/png" })],
    code: "INVALID_CAPABILITY",
  },
  {
    name: "a capability without the caption effect",
    key: "yapper",
    capabilities: [
      capabilityFor("yapper", { effectIds: ["scene-transition"] }),
    ],
    code: "MISSING_CAPABILITY",
  },
  {
    name: "a monologue shorter than one beat",
    key: "yapper",
    input: { ...monologue, durationMs: 4_000 },
    code: "INVALID_DURATION",
  },
  {
    name: "a monologue past the contract ceiling",
    key: "yapper",
    input: { ...monologue, durationMs: 60_001 },
    code: "INVALID_DURATION",
  },
  {
    name: "a fractional duration",
    key: "yapper",
    input: { ...monologue, durationMs: 12_000.5 },
    code: "INVALID_DURATION",
  },
  {
    name: "a yapper cut in two",
    key: "yapper",
    input: {
      ...monologue,
      sources: [
        source(assets.monologue, "scene", 3),
        source(assets.takeOne, "scene"),
        source(assets.voice, "voiceover"),
      ],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a yapper with an overlay",
    key: "yapper",
    input: {
      ...monologue,
      sources: [...monologue.sources, source(assets.passenger, "overlay")],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a look without a voice track",
    key: "yapper",
    input: {
      ...monologue,
      sources: [
        source(assets.monologue, "scene", 3),
        source(assets.brand, "brand", 2),
      ],
    },
    code: "MISSING_LAYER",
  },
  {
    name: "a look with two voice tracks",
    key: "yapper",
    input: {
      ...monologue,
      sources: [...monologue.sources, source(assets.music, "voiceover")],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "two brand layers",
    key: "yapper",
    input: {
      ...monologue,
      sources: [...monologue.sources, source(assets.takeOne, "brand")],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "an unbounded source role",
    key: "yapper",
    input: {
      ...monologue,
      sources: [
        source(assets.monologue, "narrator" as RenderSourceRole),
        source(assets.voice, "voiceover"),
      ],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a monologue with a gap between cues",
    key: "yapper",
    input: {
      ...monologue,
      captions: [
        { startMs: 0, endMs: 5_000, text: "I shipped it" },
        { startMs: 6_000, endMs: 12_000, text: "and strangers tried it" },
      ],
    },
    code: "INVALID_TIMING",
  },
  {
    name: "a monologue that starts mid-sentence",
    key: "yapper",
    input: {
      ...monologue,
      captions: [{ startMs: 1_000, endMs: 12_000, text: "half a thought" }],
    },
    code: "INVALID_TIMING",
  },
  {
    name: "a monologue whose cues stop early",
    key: "yapper",
    input: {
      ...monologue,
      captions: [{ startMs: 0, endMs: 11_000, text: "one long line" }],
    },
    code: "INVALID_TIMING",
  },
  {
    name: "a blank prompt",
    key: "yapper",
    input: { ...monologue, prompt: "   " },
    code: "INVALID_PROMPT",
  },
  {
    name: "a stage count for a monologue",
    key: "yapper",
    direction: { stages: 3 },
    code: "INVALID_CAPTION",
  },
  {
    name: "a speaker split for a monologue",
    key: "yapper",
    direction: { speakers: { driver: "scene", passenger: "overlay" } },
    code: "INVALID_ROLE",
  },
  {
    name: "two takes instead of three",
    key: "three-takes",
    input: {
      ...takes,
      sources: [
        source(assets.takeOne, "scene"),
        source(assets.takeTwo, "scene"),
        source(assets.voice, "voiceover"),
      ],
    },
    code: "MISSING_LAYER",
  },
  {
    name: "four takes",
    key: "three-takes",
    input: {
      ...takes,
      sources: [...takes.sources, source(assets.board, "scene")],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "one cue for three takes",
    key: "three-takes",
    input: {
      ...takes,
      captions: [{ startMs: 0, endMs: 9_000, text: "one voice" }],
    },
    code: "INVALID_CAPTION",
  },
  {
    name: "a cue that crosses a take boundary",
    key: "three-takes",
    input: {
      ...takes,
      captions: [
        { startMs: 0, endMs: 4_000, text: "I just started" },
        { startMs: 4_000, endMs: 6_000, text: "I ship weekly" },
        { startMs: 6_000, endMs: 9_000, text: "I ship what users asked for" },
      ],
    },
    code: "INVALID_TIMING",
  },
  {
    name: "a car conversation pinned as two scenes",
    key: "two-people-car",
    input: {
      ...car,
      sources: [
        source(assets.driver, "scene", 4),
        source(assets.passenger, "scene"),
        source(assets.voice, "voiceover", 2),
      ],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a car conversation with one cue",
    key: "two-people-car",
    input: {
      ...car,
      captions: [{ startMs: 0, endMs: 20_000, text: "one long exchange" }],
    },
    code: "INVALID_CAPTION",
  },
  {
    name: "a car conversation whose speakers share a layer",
    key: "two-people-car",
    direction: { speakers: { driver: "scene", passenger: "scene" } },
    code: "INVALID_ROLE",
  },
  {
    name: "a speaker placed in no known layer",
    key: "two-people-car",
    direction: {
      speakers: { driver: "scene", passenger: "camera" as "overlay" },
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a whiteboard with one stage",
    key: "whiteboard-explainer",
    direction: { stages: 1 },
    code: "INVALID_CAPTION",
  },
  {
    name: "a whiteboard whose stages outnumber its cues",
    key: "whiteboard-explainer",
    direction: { stages: 4 },
    code: "INVALID_CAPTION",
  },
  {
    name: "a whiteboard with seven stages",
    key: "whiteboard-explainer",
    direction: { stages: 7 },
    code: "INVALID_CAPTION",
  },
  {
    name: "a whiteboard with a fractional stage count",
    key: "whiteboard-explainer",
    direction: { stages: 2.5 },
    code: "INVALID_CAPTION",
  },
  {
    name: "a speaker split for a whiteboard",
    key: "whiteboard-explainer",
    direction: {
      stages: 3,
      speakers: { driver: "scene", passenger: "overlay" },
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a whiteboard shorter than its reveal",
    key: "whiteboard-explainer",
    input: { ...board, durationMs: 14_999 },
    code: "INVALID_DURATION",
  },
  {
    name: "a diagram whose cues leave a gap",
    key: "whiteboard-explainer",
    input: {
      ...board,
      captions: [
        { startMs: 0, endMs: 6_000, text: "Step one: the traffic" },
        { startMs: 7_000, endMs: 12_000, text: "Step two: the signup" },
        { startMs: 12_000, endMs: 18_000, text: "Step three: the leak" },
      ],
    },
    code: "INVALID_TIMING",
  },
  {
    name: "a source with no asset ID",
    key: "yapper",
    input: {
      ...monologue,
      sources: [
        null as unknown as RenderInput["sources"][number],
        source(assets.voice, "voiceover"),
      ],
    },
    code: "INVALID_SOURCE",
  },
  {
    name: "a cue with no span",
    key: "yapper",
    input: {
      ...monologue,
      captions: [null as unknown as RenderInput["captions"][number]],
    },
    code: "INVALID_TIMING",
  },
  {
    name: "three takes without its transition effect",
    key: "three-takes",
    capabilities: [
      capabilityFor("three-takes", { effectIds: ["caption-overlay"] }),
    ],
    code: "MISSING_CAPABILITY",
  },
];

describe("camera-led house format rejections", () => {
  it.each(rejections)("rejects $name before any work", async (entry) => {
    const capabilities = entry.capabilities ?? [capabilityFor(entry.key)];
    const recorded = recordingPort({ capabilities });

    const rejected = await caught(
      renderFormat(
        entry.input ?? fixtures[entry.key].input,
        recorded.port,
        entry.direction ?? fixtures[entry.key].direction,
      ),
    );

    expect(rejected).toBeInstanceOf(RenderContractError);
    expect(rejected).toMatchObject({ code: entry.code });
    expect(recorded.resolved).toEqual([]);
    expect(recorded.composed).toEqual([]);
    expect(recorded.effects).toEqual([]);
  });

  it("rejects a car conversation without a speaker mapping", async () => {
    const recorded = recordingPort({
      capabilities: [capabilityFor("two-people-car")],
    });

    const rejected = await caught(renderFormat(car, recorded.port));

    expect(rejected).toMatchObject({ code: "MISSING_LAYER" });
    expect(recorded.resolved).toEqual([]);
    expect(recorded.composed).toEqual([]);
  });

  it("rejects a whiteboard without its diagram stages", async () => {
    const recorded = recordingPort({
      capabilities: [capabilityFor("whiteboard-explainer")],
    });

    const rejected = await caught(renderFormat(board, recorded.port));

    expect(rejected).toMatchObject({ code: "MISSING_LAYER" });
    expect(recorded.resolved).toEqual([]);
    expect(recorded.composed).toEqual([]);
  });
});

describe("camera-led house format request binding", () => {
  it("composes the validated request when the caller edits it", async () => {
    const request = {
      formatKey: monologue.formatKey,
      prompt: monologue.prompt,
      durationMs: monologue.durationMs,
      sources: [...monologue.sources],
      captions: monologue.captions.map((cue) => ({ ...cue })),
    };
    const recorded = recordingPort({
      capabilities: [capabilityFor("yapper")],
      resolve: (pin) => {
        request.prompt = "  ";
        request.captions.length = 0;
        request.captions.push({ startMs: 5_000, endMs: 6_000, text: "swap" });
        request.sources.push(source(assets.music, "music"));
        return {
          ...pin,
          mime: pin.role === "voiceover" ? "audio/mpeg" : "video/mp4",
          byteLength: 4096,
        };
      },
    });

    const output = await renderFormat(request, recorded.port);

    expect(output.mime).toBe("video/mp4");
    // The port did edit the caller's own request after it was validated.
    expect(request.captions).toHaveLength(1);
    expect(recorded.composed).toHaveLength(1);
    const timeline = recorded.composed[0];
    expect(timeline.prompt).toBe("talking to the front camera");
    expect(layerRoles(timeline)).toEqual(expectations.yapper.roles);
    expect(
      timeline.layers.flatMap((layer) =>
        layer.kind === "caption" ? [layer.timing] : [],
      ),
    ).toEqual(
      monologue.captions.map(({ startMs, endMs }) => ({ startMs, endMs })),
    );
  });
});

/** Each composed visual's side of the split, keyed by the pinned asset. */
function placements(
  timeline: RenderTimeline,
): Record<string, TakesPlacement | undefined> {
  const byAsset: Record<string, TakesPlacement | undefined> = {};
  for (const layer of timeline.layers) {
    if (layer.kind !== "scene") continue;
    byAsset[layer.source.assetId] = (layer as TakesPlacedScene).placement;
  }
  return byAsset;
}

const splits: readonly {
  name: string;
  speakers: Readonly<Record<TakesSpeaker, TakesVisualRole>>;
  sources: RenderInput["sources"];
}[] = [
  {
    name: "the driver in the scene layer",
    speakers: { driver: "scene", passenger: "overlay" },
    sources: [
      source(assets.driver, "scene", 4),
      source(assets.passenger, "overlay"),
      source(assets.voice, "voiceover", 2),
      source(assets.music, "music"),
    ],
  },
  {
    name: "the driver in the overlay layer",
    speakers: { driver: "overlay", passenger: "scene" },
    sources: [
      source(assets.passenger, "scene"),
      source(assets.driver, "overlay", 4),
      source(assets.voice, "voiceover", 2),
      source(assets.music, "music"),
    ],
  },
];

describe("camera-led car speaker placement", () => {
  it.each(splits)(
    "composes the driver left and the passenger right with $name",
    async ({ speakers, sources }) => {
      const recorded = recordingPort({
        capabilities: [capabilityFor("two-people-car")],
      });

      const output = await renderFormat({ ...car, sources }, recorded.port, {
        speakers,
      });

      expect(output.mime).toBe("video/mp4");
      expect(recorded.composed).toHaveLength(1);
      const timeline = recorded.composed[0];
      // The side follows the speaker, not the layer: the driver holds the left
      // half whichever layer their pin was stacked in.
      expect(placements(timeline)).toEqual({
        [assets.driver]: "left",
        [assets.passenger]: "right",
      });
      expect(layerRoles(timeline)).toEqual(
        expectations["two-people-car"].roles,
      );
      expect(visualTimings(timeline)).toEqual(
        expectations["two-people-car"].visuals,
      );
    },
  );

  it("composes the two mappings of one request differently", async () => {
    const forwards = recordingPort({
      capabilities: [capabilityFor("two-people-car")],
    });
    const backwards = recordingPort({
      capabilities: [capabilityFor("two-people-car")],
    });

    await renderFormat(car, forwards.port, {
      speakers: { driver: "scene", passenger: "overlay" },
    });
    await renderFormat(car, backwards.port, {
      speakers: { driver: "overlay", passenger: "scene" },
    });

    expect(placements(forwards.composed[0])).toEqual({
      [assets.driver]: "left",
      [assets.passenger]: "right",
    });
    // The mapping is carried, not discarded: the layer the caller declares for
    // the driver keeps the left half even though the pins did not move.
    expect(placements(backwards.composed[0])).toEqual({
      [assets.driver]: "right",
      [assets.passenger]: "left",
    });
  });

  it("keeps the validated split when the caller edits it during resolution", async () => {
    const direction: { speakers: Record<TakesSpeaker, TakesVisualRole> } = {
      speakers: { driver: "scene", passenger: "overlay" },
    };
    const recorded = recordingPort({
      capabilities: [capabilityFor("two-people-car")],
      resolve: (pin) => {
        direction.speakers.driver = "overlay";
        direction.speakers.passenger = "scene";
        const kind =
          renderSourceRoles[pin.role] === "audio" ? "audio/mpeg" : "video/mp4";
        return { ...pin, mime: kind, byteLength: 4096 };
      },
    });

    await renderFormat(car, recorded.port, direction);

    // The port did edit the caller's own mapping after it was validated.
    expect(direction.speakers).toEqual({
      driver: "overlay",
      passenger: "scene",
    });
    expect(placements(recorded.composed[0])).toEqual({
      [assets.driver]: "left",
      [assets.passenger]: "right",
    });
  });

  it.each(["yapper", "three-takes", "whiteboard-explainer"] as const)(
    "leaves %s visuals without a car placement",
    async (key) => {
      const recorded = recordingPort({ capabilities: [capabilityFor(key)] });
      const fixture = fixtures[key];

      await renderFormat(fixture.input, recorded.port, fixture.direction);

      const scenes = recorded.composed[0].layers.filter(
        (layer) => layer.kind === "scene",
      );
      expect(scenes).not.toHaveLength(0);
      expect(scenes.some((layer) => "placement" in layer)).toBe(false);
    },
  );
});

type Drift = Readonly<{
  name: string;
  resolve: (pin: RenderSource) => RenderResolvedSource;
  code: RenderContractErrorCode;
}>;

const drifts: readonly Drift[] = [
  {
    name: "a newer version",
    resolve: (pin) => ({
      ...pin,
      version: pin.version + 1,
      mime: "video/mp4",
      byteLength: 4096,
    }),
    code: "INVALID_VERSION",
  },
  {
    name: "another asset",
    resolve: (pin) => ({
      ...pin,
      assetId: assets.music,
      mime: "video/mp4",
      byteLength: 4096,
    }),
    code: "UNRESOLVED_SOURCE",
  },
  {
    name: "another role",
    resolve: (pin) => ({
      ...pin,
      role: "overlay",
      mime: "video/mp4",
      byteLength: 4096,
    }),
    code: "INVALID_ROLE",
  },
  {
    name: "an audio container for the shot",
    resolve: (pin) => ({ ...pin, mime: "audio/mpeg", byteLength: 4096 }),
    code: "UNRESOLVED_SOURCE",
  },
  {
    name: "an unmeasured pin",
    resolve: (pin) => ({ ...pin, mime: "video/mp4", byteLength: 0 }),
    code: "UNRESOLVED_SOURCE",
  },
];

describe("camera-led house format source drift", () => {
  it.each(drifts)("rejects $name at the first pin", async (drift) => {
    const recorded = recordingPort({
      capabilities: [capabilityFor("yapper")],
      resolve: drift.resolve,
    });

    const rejected = await caught(renderFormat(monologue, recorded.port));

    expect(rejected).toBeInstanceOf(RenderContractError);
    expect(rejected).toMatchObject({ code: drift.code });
    expect(recorded.resolved).toEqual([source(assets.monologue, "scene", 3)]);
    expect(recorded.composed).toEqual([]);
    expect(recorded.effects).toEqual([]);
  });

  it("rejects a port that composes another look", async () => {
    const recorded = recordingPort({
      capabilities: [capabilityFor("yapper")],
      compose: (timeline) => ({
        bytes: new Uint8Array([1]),
        mime: timeline.mime === "video/mp4" ? "image/png" : "video/mp4",
      }),
    });

    const rejected = await caught(renderFormat(monologue, recorded.port));

    expect(rejected).toMatchObject({ code: "INVALID_OUTPUT" });
  });

  it("rejects a stale voice pin after the shot resolves", async () => {
    const recorded = recordingPort({
      capabilities: [capabilityFor("yapper")],
      resolve: (pin) => ({
        ...pin,
        version: pin.role === "voiceover" ? pin.version + 1 : pin.version,
        mime: pin.role === "voiceover" ? "audio/mpeg" : "video/mp4",
        byteLength: 4096,
      }),
    });

    const rejected = await caught(renderFormat(monologue, recorded.port));

    expect(rejected).toMatchObject({ code: "INVALID_VERSION" });
    expect(recorded.resolved).toEqual([
      source(assets.monologue, "scene", 3),
      source(assets.voice, "voiceover"),
    ]);
    expect(recorded.composed).toEqual([]);
    expect(recorded.effects).toEqual([]);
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
  assetId: string,
  role: RenderSourceRole,
  mime: RenderSourceMime,
  bytes: Uint8Array,
): LocalRenderSource {
  return {
    assetId,
    version: 1,
    role,
    mime,
    byteLength: bytes.byteLength,
    bytes,
  };
}

function still(
  assetId: string,
  color: string,
  role: RenderSourceRole = "scene",
  size = "72x128",
) {
  return localSource(
    assetId,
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

function voice(assetId: string, hz: number) {
  const wav = ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${hz}:sample_rate=48000:duration=8`,
    "-f",
    "wav",
  ]);
  // A pipe is not seekable. Finalize both RIFF chunk lengths for strict decoding.
  const data = wav.indexOf("data") + 4;
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - data - 4, data);
  return localSource(assetId, "voiceover", "audio/wav", wav);
}

function pin({ assetId, version, role }: LocalRenderSource) {
  return { assetId, version, role };
}

function localEffects(): RenderEffectAdapter {
  return {
    effectIds: ["caption-overlay", "scene-transition"],
    async apply({ timeline }) {
      return timeline;
    },
  };
}

const red = [255, 0, 0];
const green = [0, 255, 0];
const blue = [0, 0, 255];

function frames(bytes: Uint8Array) {
  return ffmpeg(
    ["-i", "pipe:0", "-vf", "scale=8:8", "-pix_fmt", "rgb24", "-f", "rawvideo"],
    bytes,
  );
}

function pixel(rgb: Buffer, frame: number, x = 4, y = 4) {
  const offset = (frame * 64 + y * 8 + x) * 3;
  return Array.from(rgb.subarray(offset, offset + 3)).map((channel) =>
    channel > 180 ? 255 : channel < 50 ? 0 : channel,
  );
}

function amplitude(bytes: Uint8Array, ms: number, hz: number) {
  const pcm = ffmpeg(
    ["-i", "pipe:0", "-ac", "1", "-ar", "48000", "-f", "f32le"],
    bytes,
  );
  let sin = 0;
  let cos = 0;
  for (let i = 0; i < 2400; i += 1) {
    const sample = pcm.readFloatLE(4 * (ms * 48 + i));
    const angle = (2 * Math.PI * hz * i) / 48000;
    sin += sample * Math.sin(angle);
    cos += sample * Math.cos(angle);
  }
  return Math.hypot(sin, cos) / 1200;
}

describe("decoded local house samples", () => {
  let scratch: string;
  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "takes-test-"));
    vi.stubEnv("TMPDIR", scratch);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    const remaining = await readdir(scratch);
    await rm(scratch, { recursive: true, force: true });
    expect(remaining).toEqual([]);
  });

  it("decodes a yapper as one continuous take over its voice", async () => {
    const sources = [
      still(localAssets.first, "red"),
      voice(localAssets.voice, 500),
    ];
    const port = createLocalRenderPort({
      capabilities: [capabilityFor("yapper")],
      sources,
      effects: localEffects(),
    });

    const output = await renderFormat(
      {
        formatKey: "yapper",
        prompt: "front camera",
        durationMs: 5_000,
        sources: sources.map(pin),
        captions: [{ startMs: 0, endMs: 5_000, text: "one take" }],
      },
      port,
    );

    expect(output.mime).toBe("video/mp4");
    const rgb = frames(output.bytes);
    expect(rgb.length).toBeGreaterThanOrEqual(150 * 64 * 3);
    expect([pixel(rgb, 0), pixel(rgb, 149)]).toEqual([red, red]);
    expect(amplitude(output.bytes, 1_000, 500)).toBeGreaterThan(0.1);
  });

  it("decodes ordered three-takes thirds with one cue each", async () => {
    const sources = [
      still(localAssets.first, "red"),
      still(localAssets.second, "lime"),
      still(localAssets.third, "blue"),
      voice(localAssets.voice, 500),
    ];
    const port = createLocalRenderPort({
      capabilities: [capabilityFor("three-takes")],
      sources,
      effects: localEffects(),
    });

    const output = await renderFormat(
      {
        formatKey: "three-takes",
        prompt: "beginner, intermediate, expert",
        durationMs: 6_000,
        sources: sources.map(pin),
        captions: [
          { startMs: 0, endMs: 2_000, text: "take one" },
          { startMs: 2_000, endMs: 4_000, text: "take two" },
          { startMs: 4_000, endMs: 6_000, text: "take three" },
        ],
      },
      port,
    );

    const rgb = frames(output.bytes);
    expect(rgb.length).toBeGreaterThanOrEqual(180 * 64 * 3);
    expect([pixel(rgb, 10), pixel(rgb, 70), pixel(rgb, 130)]).toEqual([
      red,
      green,
      blue,
    ]);
    expect(amplitude(output.bytes, 1_000, 500)).toBeGreaterThan(0.1);
  });

  it("decodes the car split with two speakers held at once", async () => {
    const sources = [
      still(localAssets.driver, "red"),
      still(localAssets.passenger, "blue", "overlay"),
      voice(localAssets.voice, 500),
    ];
    const port = createLocalRenderPort({
      capabilities: [capabilityFor("two-people-car")],
      sources,
      effects: localEffects(),
    });

    const output = await renderFormat(
      {
        formatKey: "two-people-car",
        prompt: "two friends on a drive",
        durationMs: 8_000,
        sources: sources.map(pin),
        captions: [
          { startMs: 0, endMs: 4_000, text: "I cannot find a customer" },
          { startMs: 4_000, endMs: 8_000, text: "this fixes it" },
        ],
      },
      port,
      { speakers: { driver: "scene", passenger: "overlay" } },
    );

    const rgb = frames(output.bytes);
    expect(rgb.length).toBeGreaterThanOrEqual(240 * 64 * 3);
    expect([pixel(rgb, 40, 1), pixel(rgb, 40, 6)]).toEqual([red, blue]);
    expect([pixel(rgb, 200, 1), pixel(rgb, 200, 6)]).toEqual([red, blue]);
    expect(amplitude(output.bytes, 1_000, 500)).toBeGreaterThan(0.1);
  });
});
