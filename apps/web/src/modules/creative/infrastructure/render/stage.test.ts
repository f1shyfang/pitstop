import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  type RenderAudioRole,
  type RenderCapability,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderLayer,
  type RenderOutput,
  type RenderPort,
  type RenderResolvedSource,
  type RenderSource,
  type RenderSourceMime,
  type RenderSourceRole,
  type RenderTimeline,
  renderAudioGainDb,
} from "../../domain/render-contract";
import { createLocalRenderPort, type LocalRenderSource } from "./compositor";
import {
  formatKeys,
  renderFormat,
  type StageFormatKey,
  stageCapabilities,
  stageLayout,
} from "./stage";

const asset = (index: number) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

const captureAsset = asset(1);
const presenterAsset = asset(2);
const appMarkAsset = asset(3);
const bedAsset = asset(4);
const voiceAsset = asset(5);
const deskAsset = asset(6);
const chyronAsset = asset(7);
const studioMarkAsset = asset(8);
const anchorAsset = asset(9);
const newsBedAsset = asset(10);
const stageAsset = asset(11);
const slideAsset = asset(12);
const eventMarkAsset = asset(13);
const speakerAsset = asset(14);
const guestAsset = asset(15);
const hostAsset = asset(16);
const titleAsset = asset(17);
const dialogueAsset = asset(18);
const themeAsset = asset(19);

type Cue = Readonly<{ startMs: number; endMs: number; text: string }>;
type Span = Readonly<{ startMs: number; endMs: number }>;
type Pin = Readonly<{
  assetId: string;
  version: number;
  role: RenderSourceRole;
}>;

type Scenario = Readonly<{
  formatKey: StageFormatKey;
  compositionKey: string;
  durationMs: number;
  /** Request sources in a deliberately scrambled order. */
  sources: readonly Pin[];
  /** Asset IDs in composition order: scenes, then overlay, then brand. */
  layers: readonly string[];
  /** Roles in composition order. */
  roles: readonly RenderSourceRole[];
  /** Slot names in composition order. */
  slots: readonly string[];
  /** Authorised audio roles in request order. */
  audio: readonly RenderSourceRole[];
  /** Speaker turn spans in delivery order. */
  turns: readonly Span[];
  captions: readonly Cue[];
  effectIds: readonly RenderEffectId[];
}>;

const scenarios: readonly Scenario[] = [
  {
    formatKey: "green-screen-mobile-app",
    compositionKey: "green-screen-mobile-app:capture+presenter",
    durationMs: 3_000,
    sources: [
      { assetId: bedAsset, version: 3, role: "music" },
      { assetId: presenterAsset, version: 2, role: "overlay" },
      { assetId: captureAsset, version: 5, role: "scene" },
      { assetId: appMarkAsset, version: 1, role: "brand" },
      { assetId: voiceAsset, version: 4, role: "voiceover" },
    ],
    layers: [captureAsset, presenterAsset, appMarkAsset],
    roles: ["scene", "overlay", "brand"],
    slots: ["capture", "presenter", "app-mark"],
    audio: ["music", "voiceover"],
    turns: [{ startMs: 0, endMs: 3_000 }],
    captions: [],
    effectIds: [],
  },
  {
    formatKey: "news-anchor",
    compositionKey: "news-anchor:desk+chyron",
    durationMs: 5_000,
    sources: [
      { assetId: studioMarkAsset, version: 2, role: "brand" },
      { assetId: newsBedAsset, version: 1, role: "music" },
      { assetId: deskAsset, version: 4, role: "scene" },
      { assetId: anchorAsset, version: 3, role: "voiceover" },
      { assetId: chyronAsset, version: 5, role: "overlay" },
    ],
    layers: [deskAsset, chyronAsset, studioMarkAsset],
    roles: ["scene", "overlay", "brand"],
    slots: ["desk", "chyron", "studio-mark"],
    audio: ["music", "voiceover"],
    turns: [{ startMs: 0, endMs: 5_000 }],
    captions: [{ startMs: 0, endMs: 2_000, text: "Tonight's top story" }],
    effectIds: ["caption-overlay"],
  },
  {
    formatKey: "ted-talk",
    compositionKey: "ted-talk:stage+idea",
    durationMs: 6_000,
    sources: [
      { assetId: eventMarkAsset, version: 2, role: "brand" },
      { assetId: stageAsset, version: 1, role: "scene" },
      { assetId: slideAsset, version: 3, role: "overlay" },
      { assetId: speakerAsset, version: 4, role: "voiceover" },
    ],
    layers: [stageAsset, slideAsset, eventMarkAsset],
    roles: ["scene", "overlay", "brand"],
    slots: ["stage", "slide", "event-mark"],
    audio: ["voiceover"],
    turns: [{ startMs: 0, endMs: 6_000 }],
    captions: [],
    effectIds: [],
  },
  {
    formatKey: "podcast",
    compositionKey: "podcast:host-guest-turns",
    durationMs: 4_000,
    sources: [
      { assetId: guestAsset, version: 2, role: "scene" },
      { assetId: themeAsset, version: 1, role: "music" },
      { assetId: hostAsset, version: 5, role: "scene" },
      { assetId: dialogueAsset, version: 3, role: "voiceover" },
      { assetId: titleAsset, version: 4, role: "brand" },
    ],
    layers: [guestAsset, hostAsset, titleAsset],
    roles: ["scene", "scene", "brand"],
    slots: ["opening", "answering", "title"],
    audio: ["music", "voiceover"],
    turns: [
      { startMs: 0, endMs: 2_000 },
      { startMs: 2_000, endMs: 4_000 },
    ],
    captions: [
      { startMs: 0, endMs: 1_800, text: "Welcome to the show" },
      { startMs: 2_000, endMs: 3_900, text: "Thanks for having me" },
    ],
    effectIds: ["caption-overlay", "scene-transition"],
  },
];

function scenarioFor(formatKey: StageFormatKey): Scenario {
  const scenario = scenarios.find((entry) => entry.formatKey === formatKey);
  if (!scenario) throw new Error(`No scenario for ${formatKey}.`);
  return scenario;
}

const greenScreen = scenarioFor("green-screen-mobile-app");
const newsAnchor = scenarioFor("news-anchor");
const tedTalk = scenarioFor("ted-talk");
const podcast = scenarioFor("podcast");

function requestFor(
  scenario: Scenario,
  overrides: Partial<RenderInput> = {},
): RenderInput {
  return {
    formatKey: scenario.formatKey,
    prompt: "A controlled stage fixture",
    durationMs: scenario.durationMs,
    sources: scenario.sources,
    captions: scenario.captions,
    ...overrides,
  };
}

/** The same request, owned by the test so it can be rewritten mid-render. */
function mutableRequest(scenario: Scenario) {
  const request = requestFor(scenario);
  return {
    formatKey: request.formatKey,
    prompt: request.prompt,
    durationMs: request.durationMs,
    sources: request.sources.map(({ assetId, version, role }) => ({
      assetId,
      version,
      role,
    })),
    captions: request.captions.map(({ startMs, endMs, text }) => ({
      startMs,
      endMs,
      text,
    })),
  };
}

const mimeByRole: Record<RenderSourceRole, RenderSourceMime> = {
  scene: "image/png",
  overlay: "image/png",
  brand: "image/png",
  voiceover: "audio/wav",
  music: "audio/mpeg",
};

function resolution(pin: RenderSource): RenderResolvedSource {
  return { ...pin, mime: mimeByRole[pin.role], byteLength: 4_096 };
}

function createRecordingPort(
  options: {
    capabilities?: readonly RenderCapability[];
    resolve?: (pin: RenderSource) => RenderResolvedSource;
    compose?: (timeline: RenderTimeline) => RenderOutput;
    effects?: RenderEffectAdapter;
  } = {},
) {
  const pins: RenderSource[] = [];
  const timelines: RenderTimeline[] = [];
  const port: RenderPort = {
    capabilities: () => options.capabilities ?? stageCapabilities(),
    async resolve(pin) {
      pins.push(pin);
      return options.resolve ? options.resolve(pin) : resolution(pin);
    },
    async compose(timeline) {
      timelines.push(timeline);
      if (options.compose) return options.compose(timeline);
      return { bytes: Uint8Array.of(1, 2), mime: timeline.mime };
    },
    ...(options.effects ? { effects: options.effects } : {}),
  };
  return { port, pins, timelines };
}

function createEffectAdapter(
  effectIds: readonly RenderEffectId[],
  transform?: (timeline: RenderTimeline) => RenderTimeline,
) {
  const applied: RenderEffectId[] = [];
  const adapter: RenderEffectAdapter = {
    effectIds,
    async apply({ effectId, timeline }) {
      applied.push(effectId);
      return transform ? transform(timeline) : timeline;
    },
  };
  return { adapter, applied };
}

function visualsOf(timeline: RenderTimeline) {
  return timeline.layers.flatMap((layer) =>
    layer.kind === "scene" ? [layer] : [],
  );
}

function cueTextOf(timeline: RenderTimeline) {
  return timeline.layers.flatMap((layer) =>
    layer.kind === "caption" ? [layer.text] : [],
  );
}

function captionLayersOf(timeline: RenderTimeline) {
  return timeline.layers.flatMap((layer) =>
    layer.kind === "caption" ? [layer] : [],
  );
}

function spanOf(layer: { timing: Span }) {
  return { startMs: layer.timing.startMs, endMs: layer.timing.endMs };
}

describe("stage formats", () => {
  for (const formatKey of formatKeys) {
    it(`binds ${formatKey} to its own composition`, async () => {
      const scenario = scenarioFor(formatKey);
      const { adapter, applied } = createEffectAdapter(scenario.effectIds);
      const recorded = createRecordingPort({ effects: adapter });
      const input = requestFor(scenario);
      const output = await renderFormat(input, recorded.port);
      expect(output.mime).toBe("video/mp4");
      expect(recorded.pins).toEqual([...scenario.sources]);
      expect(recorded.timelines).toHaveLength(1);
      const [timeline] = recorded.timelines;
      expect(timeline.formatKey).toBe(formatKey);
      expect(timeline.compositionKey).toBe(scenario.compositionKey);
      expect(timeline.durationMs).toBe(scenario.durationMs);
      const layout = stageLayout(input);
      expect(layout.compositionKey).toBe(scenario.compositionKey);
      expect(layout.layers.map((layer) => layer.slot)).toEqual([
        ...scenario.slots,
      ]);
      expect(layout.layers.map((layer) => layer.role)).toEqual([
        ...scenario.roles,
      ]);
      expect(layout.layers.map((layer) => layer.assetId)).toEqual([
        ...scenario.layers,
      ]);
      expect(layout.audio.map((layer) => layer.role)).toEqual([
        ...scenario.audio,
      ]);
      expect(layout.cues).toEqual(
        scenario.captions.map(({ startMs, endMs }) => ({ startMs, endMs })),
      );
      const visuals = visualsOf(timeline);
      expect(visuals.map((layer) => layer.source.assetId)).toEqual([
        ...scenario.layers,
      ]);
      expect(visuals.map((layer) => layer.source.role)).toEqual([
        ...scenario.roles,
      ]);
      expect(
        visuals.filter((layer) => layer.source.role === "scene").map(spanOf),
      ).toEqual([...scenario.turns]);
      for (const layer of visuals.filter(
        (layer) => layer.source.role !== "scene",
      )) {
        expect(spanOf(layer)).toEqual({
          startMs: 0,
          endMs: timeline.durationMs,
        });
      }
      expect(cueTextOf(timeline)).toEqual(
        scenario.captions.map((cue) => cue.text),
      );
      expect(
        timeline.audio.map((track) => ({
          role: track.source.role,
          assetId: track.source.assetId,
          gainDb: track.gainDb,
        })),
      ).toEqual(
        layout.audio.map((binding) => ({
          role: binding.role,
          assetId: binding.assetId,
          gainDb: renderAudioGainDb[binding.role as RenderAudioRole],
        })),
      );
      expect(applied).toEqual([...scenario.effectIds]);
    });
  }

  it("rejects a format it does not own before touching the port", async () => {
    const recorded = createRecordingPort();
    for (const formatKey of ["baby-podcast", "slideshow", " podcast"]) {
      await expect(
        renderFormat(requestFor(podcast, { formatKey }), recorded.port),
      ).rejects.toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    }
    expect(recorded.pins).toEqual([]);
    expect(recorded.timelines).toEqual([]);
  });

  it("rejects a request that leaves a required stage role empty", async () => {
    const cases: readonly (readonly [Scenario, RenderSourceRole])[] = [
      [greenScreen, "overlay"],
      [newsAnchor, "music"],
      [tedTalk, "brand"],
      [podcast, "scene"],
    ];
    for (const [scenario, role] of cases) {
      const { adapter, applied } = createEffectAdapter([
        "caption-overlay",
        "scene-transition",
      ]);
      const recorded = createRecordingPort({ effects: adapter });
      const sources = scenario.sources.filter((source) => source.role !== role);
      await expect(
        renderFormat(requestFor(scenario, { sources }), recorded.port),
      ).rejects.toMatchObject({ code: "MISSING_LAYER" });
      expect(applied).toEqual([]);
      expect(recorded.pins).toEqual([]);
      expect(recorded.timelines).toEqual([]);
    }
  });

  it("rejects a role the format does not stage", async () => {
    const recorded = createRecordingPort();
    const overlay = [
      ...podcast.sources,
      { assetId: slideAsset, version: 1, role: "overlay" as const },
    ];
    await expect(
      renderFormat(requestFor(podcast, { sources: overlay }), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_ROLE" });
    const narrator = [
      ...greenScreen.sources,
      { assetId: asset(90), version: 1, role: "narrator" as const },
    ];
    await expect(
      renderFormat(
        requestFor(greenScreen, { sources: narrator }),
        recorded.port,
      ),
    ).rejects.toMatchObject({ code: "INVALID_ROLE" });
    expect(recorded.pins).toEqual([]);
  });

  it("rejects a second source for a single-slot role", async () => {
    const recorded = createRecordingPort();
    const sources = [
      ...greenScreen.sources,
      { assetId: asset(91), version: 1, role: "voiceover" as const },
    ];
    await expect(
      renderFormat(requestFor(greenScreen, { sources }), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_ROLE" });
    expect(recorded.pins).toEqual([]);
  });

  it("rejects more scene turns than the composition holds", async () => {
    const recorded = createRecordingPort();
    const extra = [
      ...greenScreen.sources,
      { assetId: asset(92), version: 1, role: "scene" as const },
    ];
    await expect(
      renderFormat(requestFor(greenScreen, { sources: extra }), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_SOURCE" });
    const third = [
      ...podcast.sources,
      { assetId: asset(93), version: 1, role: "scene" as const },
    ];
    await expect(
      renderFormat(requestFor(podcast, { sources: third }), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_SOURCE" });
    expect(recorded.pins).toEqual([]);
  });

  it("holds each format to its own duration window", async () => {
    const cases: readonly (readonly [Scenario, number])[] = [
      [greenScreen, 30_100],
      [newsAnchor, 4_999],
      [tedTalk, 4_999],
      [podcast, 2_999],
    ];
    for (const [scenario, durationMs] of cases) {
      const recorded = createRecordingPort();
      await expect(
        renderFormat(requestFor(scenario, { durationMs }), recorded.port),
      ).rejects.toMatchObject({ code: "INVALID_DURATION" });
      expect(recorded.pins).toEqual([]);
    }
  });

  it("requires the podcast dialogue captions", async () => {
    const recorded = createRecordingPort();
    await expect(
      renderFormat(requestFor(podcast, { captions: [] }), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_CAPTION" });
    expect(recorded.pins).toEqual([]);
  });

  it("refuses a port that does not serve the format", async () => {
    const recorded = createRecordingPort({ capabilities: [] });
    await expect(
      renderFormat(requestFor(tedTalk), recorded.port),
    ).rejects.toMatchObject({ code: "MISSING_CAPABILITY" });
    expect(recorded.pins).toEqual([]);
  });

  it("refuses a port that composes the format differently", async () => {
    const capabilities: RenderCapability[] = [];
    for (const capability of stageCapabilities()) {
      if (capability.formatKey === "ted-talk") {
        capabilities.push({ ...capability, compositionKey: "ted-talk:other" });
        continue;
      }
      capabilities.push(capability);
    }
    const recorded = createRecordingPort({ capabilities });
    await expect(
      renderFormat(requestFor(tedTalk), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_CAPABILITY" });
    expect(recorded.pins).toEqual([]);
  });

  it("refuses two capabilities for one format", async () => {
    const capabilities: RenderCapability[] = [...stageCapabilities()];
    capabilities.push({
      formatKey: greenScreen.formatKey,
      compositionKey: "green-screen-mobile-app:other",
      mime: "video/mp4",
    });
    const recorded = createRecordingPort({ capabilities });
    await expect(
      renderFormat(requestFor(greenScreen), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_CAPABILITY" });
  });

  it("refuses a still container for a staged video", async () => {
    const capabilities: RenderCapability[] = [];
    for (const capability of stageCapabilities()) {
      capabilities.push({ ...capability, mime: "image/png" });
    }
    const recorded = createRecordingPort({ capabilities });
    await expect(
      renderFormat(requestFor(tedTalk), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_CAPABILITY" });
    expect(recorded.pins).toEqual([]);
  });

  it("rejects a port that resolves a stale or re-roled pin", async () => {
    const stale = createRecordingPort({
      resolve: (pin) => ({ ...resolution(pin), version: pin.version + 1 }),
    });
    await expect(
      renderFormat(requestFor(tedTalk), stale.port),
    ).rejects.toMatchObject({ code: "INVALID_VERSION" });
    const reRoled = createRecordingPort({
      resolve: (pin) => ({ ...resolution(pin), role: "music" }),
    });
    await expect(
      renderFormat(requestFor(tedTalk), reRoled.port),
    ).rejects.toMatchObject({ code: "INVALID_ROLE" });
    expect(stale.timelines).toEqual([]);
    expect(reRoled.timelines).toEqual([]);
  });

  it("does not draw cues without an approved adapter", async () => {
    const recorded = createRecordingPort();
    await expect(
      renderFormat(requestFor(podcast), recorded.port),
    ).rejects.toMatchObject({ code: "MISSING_CAPABILITY" });
    expect(recorded.pins).toEqual([]);
  });

  it("keeps the validated cues when the caller rewrites them", async () => {
    const input = mutableRequest(podcast);
    const { captions } = input;
    const { adapter } = createEffectAdapter(podcast.effectIds);
    const recorded = createRecordingPort({
      effects: adapter,
      resolve: (pin) => {
        // A caller that reuses its request while the pins resolve.
        captions[0].text = "Rewritten after validation";
        if (captions.length === podcast.captions.length) {
          captions.push({ startMs: 3_900, endMs: 4_000, text: "Late cue" });
        }
        return resolution(pin);
      },
    });
    const output = await renderFormat(input, recorded.port);
    expect(output.mime).toBe("video/mp4");
    const [timeline] = recorded.timelines;
    const cueLayers = timeline.layers.filter(
      (layer) => layer.kind === "caption",
    );
    expect(cueTextOf(timeline)).toEqual(
      podcast.captions.map((cue) => cue.text),
    );
    expect(cueLayers.map(spanOf)).toEqual(
      podcast.captions.map(({ startMs, endMs }) => ({ startMs, endMs })),
    );
  });

  it("keeps the validated duration when the caller rewrites it", async () => {
    const input = mutableRequest(tedTalk);
    const recorded = createRecordingPort({
      resolve: (pin) => {
        input.durationMs = 20_000;
        return resolution(pin);
      },
    });
    await renderFormat(input, recorded.port);
    const [timeline] = recorded.timelines;
    expect(timeline.durationMs).toBe(tedTalk.durationMs);
    expect(visualsOf(timeline).map(spanOf)).toEqual(
      tedTalk.layers.map(() => ({ startMs: 0, endMs: tedTalk.durationMs })),
    );
  });
});

describe("staged timelines", () => {
  it("accepts an approved adapter restating the speaker turns", async () => {
    const spans = new Map<string, Span>([
      [guestAsset, { startMs: 0, endMs: 1_500 }],
      [hostAsset, { startMs: 1_500, endMs: 4_000 }],
    ]);
    const restate = (timeline: RenderTimeline): RenderTimeline => {
      const layers = timeline.layers.map((layer) => {
        if (layer.kind !== "scene") return layer;
        const span = spans.get(layer.source.assetId);
        return span ? { ...layer, timing: span } : layer;
      });
      return { ...timeline, layers };
    };
    const { adapter } = createEffectAdapter(podcast.effectIds, restate);
    const recorded = createRecordingPort({ effects: adapter });
    await renderFormat(requestFor(podcast), recorded.port);
    const [timeline] = recorded.timelines;
    expect(
      visualsOf(timeline)
        .filter((layer) => layer.source.role === "scene")
        .map(spanOf),
    ).toEqual(Array.from(spans.values()));
  });

  it("rejects an adapter that opens a gap between the turns", async () => {
    const gap = (timeline: RenderTimeline): RenderTimeline => {
      const layers = timeline.layers.map((layer) => {
        if (layer.kind !== "scene") return layer;
        if (layer.source.assetId !== hostAsset) return layer;
        return { ...layer, timing: { startMs: 2_500, endMs: 4_000 } };
      });
      return { ...timeline, layers };
    };
    const { adapter } = createEffectAdapter(podcast.effectIds, gap);
    const recorded = createRecordingPort({ effects: adapter });
    await expect(
      renderFormat(requestFor(podcast), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_TIMING" });
    expect(recorded.timelines).toEqual([]);
  });

  it("rejects an adapter that reseats a pinned track", async () => {
    const reseat = (timeline: RenderTimeline): RenderTimeline => {
      const audio = timeline.audio.map((track) => {
        if (track.source.role !== "voiceover") return track;
        return { ...track, source: { ...track.source, assetId: themeAsset } };
      });
      return { ...timeline, audio };
    };
    const { adapter } = createEffectAdapter(podcast.effectIds, reseat);
    const recorded = createRecordingPort({ effects: adapter });
    await expect(
      renderFormat(requestFor(podcast), recorded.port),
    ).rejects.toMatchObject({ code: "UNRESOLVED_SOURCE" });
    expect(recorded.timelines).toEqual([]);
  });

  it("rejects an adapter that changes the authorised mix", async () => {
    const remix = (timeline: RenderTimeline): RenderTimeline => {
      const audio = timeline.audio.map((track) => {
        if (track.source.role !== "music") return track;
        return { ...track, gainDb: 0 };
      });
      return { ...timeline, audio };
    };
    const { adapter } = createEffectAdapter(podcast.effectIds, remix);
    const recorded = createRecordingPort({ effects: adapter });
    await expect(
      renderFormat(requestFor(podcast), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_ROLE" });
    expect(recorded.timelines).toEqual([]);
  });

  it("rejects an adapter that drops a caption cue", async () => {
    const dropCues = (timeline: RenderTimeline): RenderTimeline => {
      const layers: RenderLayer[] = [];
      for (const layer of timeline.layers) {
        if (layer.kind === "caption") continue;
        layers.push({ ...layer, layer: layers.length });
      }
      return { ...timeline, layers };
    };
    const { adapter } = createEffectAdapter(podcast.effectIds, dropCues);
    const recorded = createRecordingPort({ effects: adapter });
    await expect(
      renderFormat(requestFor(podcast), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_CAPTION" });
    expect(recorded.timelines).toEqual([]);
  });

  it("rejects an adapter that adds a caption cue", async () => {
    let added = false;
    const addCue = (timeline: RenderTimeline): RenderTimeline => {
      if (added) return timeline;
      added = true;
      const layers: RenderLayer[] = [...timeline.layers];
      layers.push({
        kind: "caption",
        layer: layers.length,
        timing: { startMs: 3_950, endMs: 4_000 },
        text: "One more line",
      });
      return { ...timeline, layers };
    };
    const { adapter } = createEffectAdapter(podcast.effectIds, addCue);
    const recorded = createRecordingPort({ effects: adapter });
    await expect(
      renderFormat(requestFor(podcast), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_CAPTION" });
    expect(recorded.timelines).toEqual([]);
  });

  it("accepts an approved adapter restating the caption cues", async () => {
    const restated = [
      { text: " Welcome to the show ", timing: { startMs: 0, endMs: 1_750 } },
      {
        text: "Thanks for having me",
        timing: { startMs: 2_000, endMs: 3_950 },
      },
    ];
    const restate = (timeline: RenderTimeline): RenderTimeline => {
      let cue = 0;
      const layers = timeline.layers.map((layer) => {
        if (layer.kind !== "caption") return layer;
        const next = restated.at(cue);
        cue += 1;
        return next ? { ...layer, ...next } : layer;
      });
      return { ...timeline, layers };
    };
    const { adapter } = createEffectAdapter(podcast.effectIds, restate);
    const recorded = createRecordingPort({ effects: adapter });
    await renderFormat(requestFor(podcast), recorded.port);
    const [timeline] = recorded.timelines;
    expect(captionLayersOf(timeline).map(spanOf)).toEqual(
      restated.map((cue) => cue.timing),
    );
    expect(cueTextOf(timeline)).toEqual(restated.map((cue) => cue.text));
  });

  it("rejects an adapter that replaces the cues with one spanning line", async () => {
    const openingLine = podcast.captions[0].text;
    const substitute = (timeline: RenderTimeline): RenderTimeline => {
      const layers = timeline.layers.map((layer) =>
        layer.kind === "caption"
          ? {
              ...layer,
              text: openingLine,
              timing: { startMs: 0, endMs: timeline.durationMs },
            }
          : layer,
      );
      return { ...timeline, layers };
    };
    const { adapter } = createEffectAdapter(podcast.effectIds, substitute);
    const recorded = createRecordingPort({ effects: adapter });
    await expect(
      renderFormat(requestFor(podcast), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_CAPTION" });
    expect(recorded.timelines).toEqual([]);
  });

  it("rejects an adapter that swaps the caption order", async () => {
    // The podcast request approves two effects, so the swap happens once.
    let swapped = false;
    const swap = (timeline: RenderTimeline): RenderTimeline => {
      if (swapped) return timeline;
      swapped = true;
      const texts = cueTextOf(timeline).reverse();
      let index = 0;
      const layers = timeline.layers.map((layer) => {
        if (layer.kind !== "caption") return layer;
        const text = texts.at(index);
        index += 1;
        return text === undefined ? layer : { ...layer, text };
      });
      return { ...timeline, layers };
    };
    const { adapter } = createEffectAdapter(podcast.effectIds, swap);
    const recorded = createRecordingPort({ effects: adapter });
    await expect(
      renderFormat(requestFor(podcast), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_CAPTION" });
    expect(recorded.timelines).toEqual([]);
  });

  it("rejects an adapter that rewrites the only news cue", async () => {
    const rewrite = (timeline: RenderTimeline): RenderTimeline => {
      const layers = timeline.layers.map((layer) =>
        layer.kind === "caption"
          ? { ...layer, text: "Tonight's other story" }
          : layer,
      );
      return { ...timeline, layers };
    };
    const { adapter } = createEffectAdapter(newsAnchor.effectIds, rewrite);
    const recorded = createRecordingPort({ effects: adapter });
    await expect(
      renderFormat(requestFor(newsAnchor), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_CAPTION" });
    expect(recorded.timelines).toEqual([]);
  });

  it("rejects an adapter that lets the caption cues overlap", async () => {
    const widen = (timeline: RenderTimeline): RenderTimeline => {
      const layers = timeline.layers.map((layer) =>
        layer.kind === "caption" && layer.timing.startMs === 0
          ? { ...layer, timing: { startMs: 0, endMs: timeline.durationMs } }
          : layer,
      );
      return { ...timeline, layers };
    };
    const { adapter } = createEffectAdapter(podcast.effectIds, widen);
    const recorded = createRecordingPort({ effects: adapter });
    await expect(
      renderFormat(requestFor(podcast), recorded.port),
    ).rejects.toMatchObject({ code: "INVALID_TIMING" });
    expect(recorded.timelines).toEqual([]);
  });

  it("refuses an approved effect dropping the presenter", async () => {
    const input = requestFor(greenScreen, {
      captions: [{ startMs: 0, endMs: 1_000, text: "Open the app" }],
    });
    const dropPresenter = (timeline: RenderTimeline): RenderTimeline => {
      const layers: RenderLayer[] = [];
      for (const layer of timeline.layers) {
        if (layer.kind === "scene" && layer.source.assetId === presenterAsset) {
          continue;
        }
        layers.push({ ...layer, layer: layers.length });
      }
      return { ...timeline, layers };
    };
    const { adapter, applied } = createEffectAdapter(
      ["caption-overlay"],
      dropPresenter,
    );
    const recorded = createRecordingPort({ effects: adapter });
    // The pinned source set is contract-owned, so losing a required role here
    // can only ever surface as a source failure, never as a shorter render.
    await expect(renderFormat(input, recorded.port)).rejects.toMatchObject({
      code: "UNRESOLVED_SOURCE",
    });
    expect(applied).toEqual(["caption-overlay"]);
    expect(recorded.timelines).toEqual([]);
  });
});

function ffmpeg(args: string[], input?: Uint8Array): Buffer {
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

function image(
  index: number,
  size: string,
  color: string,
  role: RenderSourceRole,
  version: number,
): LocalRenderSource {
  const bytes = ffmpeg([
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
  return {
    assetId: asset(index),
    version,
    role,
    mime: "image/png",
    byteLength: bytes.byteLength,
    bytes,
  };
}

function tone(hz: number): LocalRenderSource {
  const wav = ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${hz}:sample_rate=48000:duration=2`,
    "-f",
    "wav",
  ]);
  // A pipe is not seekable, so finalise both RIFF chunk lengths.
  const data = wav.indexOf("data") + 4;
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - data - 4, data);
  return {
    assetId: voiceAsset,
    version: 4,
    role: "voiceover",
    mime: "audio/wav",
    byteLength: wav.byteLength,
    bytes: wav,
  };
}

function frames(bytes: Uint8Array): Buffer {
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

function amplitude(pcm: Buffer, ms: number, hz: number) {
  let sin = 0;
  let cos = 0;
  for (let i = 0; i < 2_400; i += 1) {
    const sample = pcm.readFloatLE(4 * (ms * 48 + i));
    const angle = (2 * Math.PI * hz * i) / 48_000;
    sin += sample * Math.sin(angle);
    cos += sample * Math.cos(angle);
  }
  return Math.hypot(sin, cos) / 1_200;
}

const red = [255, 0, 0];
const lime = [0, 255, 0];

describe("stage fixture on a local port", () => {
  it("decodes the capture under the presenter", async () => {
    const sources = [
      image(1, "72x128", "red", "scene", 5),
      image(2, "72x72", "lime", "overlay", 2),
      tone(500),
    ];
    const port = createLocalRenderPort({
      capabilities: stageCapabilities(),
      sources,
    });
    const output = await renderFormat(
      {
        formatKey: "green-screen-mobile-app",
        prompt: "A capture with a presenter",
        durationMs: 3_000,
        sources,
        captions: [],
      },
      port,
    );
    expect(output.mime).toBe("video/mp4");
    const rgb = frames(output.bytes);
    const count = rgb.length / 192;
    expect(count).toBeGreaterThanOrEqual(89);
    expect(count).toBeLessThanOrEqual(91);
    for (const frame of [0, Math.floor(count / 2), count - 1]) {
      expect(pixel(rgb, frame, 4)).toEqual(red);
      expect(pixel(rgb, frame, 36)).toEqual(lime);
    }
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
    expect(amplitude(pcm, 1_000, 500)).toBeGreaterThan(0.09);
  });
});
