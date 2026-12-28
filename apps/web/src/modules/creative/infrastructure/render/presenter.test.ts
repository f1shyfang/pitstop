import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formats } from "@/components/fastlane/data";
import {
  type RenderCapability,
  type RenderCaptionInput,
  RenderContractError,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderOutput,
  type RenderPort,
  type RenderResolvedSource,
  type RenderSource,
  type RenderSourceInput,
  type RenderSourceMime,
  type RenderSourceRole,
  type RenderTimeline,
  type RenderTiming,
  renderSourceRoles,
} from "../../domain/render-contract";
import { createLocalRenderPort, type LocalRenderSource } from "./compositor";
import {
  formatCapabilities,
  formatKeys,
  type PresenterDirection,
  type PresenterFormatKey,
  renderFormat,
} from "./presenter";

function ref(
  index: number,
  role: RenderSourceRole,
  version = 2,
): RenderSourceInput {
  return {
    assetId: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    version,
    role,
  };
}

function request(
  formatKey: string,
  sources: readonly RenderSourceInput[],
  overrides: Partial<RenderInput> = {},
): RenderInput {
  return {
    formatKey,
    prompt: "Presenter script",
    durationMs: 4_000,
    sources,
    captions: [],
    ...overrides,
  };
}

function sourceMime(role: RenderSourceRole): RenderSourceMime {
  return renderSourceRoles[role] === "audio" ? "audio/wav" : "video/mp4";
}

/** Settles a render into its error so a code can be asserted. */
async function rejection(run: Promise<RenderOutput>) {
  return run.then(
    () => undefined,
    (error: unknown) => error,
  );
}

type RecordingOptions = {
  capabilities?: readonly RenderCapability[];
  resolve?: (source: RenderSource) => RenderResolvedSource;
  effects?: boolean;
  transform?: (timeline: RenderTimeline) => RenderTimeline;
  output?: RenderOutput;
};

/** Records every port call and answers with fixed bytes. */
function recording(options: RecordingOptions = {}) {
  const resolved: RenderSource[] = [];
  const composed: RenderTimeline[] = [];
  const effects: RenderEffectId[] = [];
  const adapter: RenderEffectAdapter = {
    effectIds: ["caption-overlay", "scene-transition"],
    async apply({ effectId, timeline }) {
      effects.push(effectId);
      return options.transform?.(timeline) ?? timeline;
    },
  };
  const port: RenderPort = {
    capabilities: () => options.capabilities ?? formatCapabilities,
    async resolve(source) {
      resolved.push(source);
      const custom = options.resolve?.(source);
      if (custom) return custom;
      const mime = sourceMime(source.role);
      return { ...source, mime, byteLength: 4096 };
    },
    async compose(timeline) {
      composed.push(timeline);
      if (options.output) return options.output;
      return {
        bytes: new Uint8Array([timeline.layers.length]),
        mime: timeline.mime,
      };
    },
    ...(options.effects === false ? {} : { effects: adapter }),
  };
  return { port, resolved, composed, effects };
}

type Example = {
  key: PresenterFormatKey;
  composition: string;
  direction: PresenterDirection;
  durationMs: number;
  sources: readonly RenderSourceInput[];
  captions: readonly RenderCaptionInput[];
  roles: readonly string[];
  scenes: readonly (readonly [number, number])[];
  person: RenderTiming;
  brand?: RenderTiming;
  /** Ordered [`role`, `gainDb`, `startMs`, `endMs`] for each track. */
  audio: readonly (readonly [RenderSourceRole, number, number, number])[];
  effects: readonly RenderEffectId[];
};

const examples: readonly Example[] = [
  {
    key: "street-interview",
    composition: "street-interview:interviewer+respondent",
    direction: { formatKey: "street-interview", questionMs: 2_000 },
    durationMs: 5_000,
    sources: [
      ref(1, "scene", 3),
      ref(2, "overlay"),
      ref(3, "voiceover"),
      ref(4, "music"),
      ref(5, "brand"),
    ],
    captions: [
      { startMs: 0, endMs: 1_500, text: "Do you ship?" },
      { startMs: 2_000, endMs: 4_000, text: "Every day." },
    ],
    roles: ["scene", "overlay", "brand", "caption", "caption"],
    scenes: [[0, 5_000]],
    person: { startMs: 0, endMs: 2_000 },
    brand: { startMs: 0, endMs: 5_000 },
    audio: [
      ["voiceover", 0, 0, 5_000],
      ["music", -12, 0, 5_000],
    ],
    effects: ["caption-overlay"],
  },
  {
    key: "notes-green-screen",
    composition: "notes-green-screen:presenter+notes-beats",
    direction: {
      formatKey: "notes-green-screen",
      notes: ["Cut the price", "Ship on Friday"],
      leadMs: 1_000,
    },
    durationMs: 6_000,
    sources: [ref(1, "scene"), ref(2, "overlay"), ref(3, "voiceover")],
    // The reveal runs from the 1,000 ms lead to the 1,000 ms tail, and two
    // notes split it into 2,000 ms beats. These authored cues repeat the notes
    // exactly, which is the only authored text the card accepts.
    captions: [
      { startMs: 1_000, endMs: 3_000, text: "Cut the price" },
      { startMs: 3_000, endMs: 5_000, text: "Ship on Friday" },
    ],
    roles: ["scene", "overlay", "caption", "caption"],
    scenes: [[0, 6_000]],
    person: { startMs: 1_000, endMs: 5_000 },
    audio: [["voiceover", 0, 0, 6_000]],
    effects: ["caption-overlay"],
  },
  {
    key: "speaking-hook",
    composition: "speaking-hook:hook+silent-demo",
    direction: { formatKey: "speaking-hook", hookMs: 1_500 },
    durationMs: 4_000,
    sources: [
      ref(1, "scene"),
      ref(2, "scene", 7),
      ref(3, "overlay"),
      ref(4, "voiceover"),
      ref(5, "brand"),
    ],
    captions: [
      { startMs: 0, endMs: 1_000, text: "Hook" },
      { startMs: 1_500, endMs: 3_900, text: "Demo" },
    ],
    roles: ["scene", "scene", "overlay", "brand", "caption", "caption"],
    // The demo scenes play only after the hook, so the frame the viewer sees
    // when the speaker steps aside is the demo's own first frame.
    scenes: [
      [1_500, 2_750],
      [2_750, 4_000],
    ],
    person: { startMs: 0, endMs: 1_500 },
    brand: { startMs: 0, endMs: 4_000 },
    audio: [["voiceover", 0, 0, 1_500]],
    effects: ["caption-overlay", "scene-transition"],
  },
  {
    key: "talking-head-green-screen",
    composition: "talking-head-green-screen:demo+avatar-tail",
    direction: { formatKey: "talking-head-green-screen", insetMs: 2_000 },
    durationMs: 6_000,
    sources: [ref(1, "scene"), ref(2, "overlay"), ref(3, "voiceover")],
    captions: [
      { startMs: 0, endMs: 3_000, text: "Demo" },
      { startMs: 4_000, endMs: 5_500, text: "Avatar" },
    ],
    roles: ["scene", "overlay", "caption", "caption"],
    scenes: [[0, 6_000]],
    person: { startMs: 4_000, endMs: 6_000 },
    audio: [["voiceover", 0, 0, 6_000]],
    effects: ["caption-overlay"],
  },
];

function visualLayer(timeline: RenderTimeline, role: RenderSourceRole) {
  for (const layer of timeline.layers) {
    if (layer.kind === "scene" && layer.source.role === role) return layer;
  }
  return undefined;
}

function sceneWindows(timeline: RenderTimeline) {
  const windows: [number, number][] = [];
  for (const layer of timeline.layers) {
    if (layer.kind === "scene" && layer.source.role === "scene") {
      windows.push([layer.timing.startMs, layer.timing.endMs]);
    }
  }
  return windows;
}

function captionCues(timeline: RenderTimeline) {
  const cues: { startMs: number; endMs: number; text: string }[] = [];
  for (const layer of timeline.layers) {
    if (layer.kind === "caption") {
      cues.push({
        startMs: layer.timing.startMs,
        endMs: layer.timing.endMs,
        text: layer.text,
      });
    }
  }
  return cues;
}

function cueWindow(cue: { startMs: number; endMs: number }) {
  return [cue.startMs, cue.endMs];
}

function audioTracks(timeline: RenderTimeline) {
  const tracks: [RenderSourceRole, number, number, number][] = [];
  for (const track of timeline.audio) {
    tracks.push([
      track.source.role,
      track.gainDb,
      track.timing.startMs,
      track.timing.endMs,
    ]);
  }
  return tracks;
}

describe("presenter formats", () => {
  for (const example of examples) {
    it(`composes ${example.key} with its own windows`, async () => {
      const { port, resolved, composed, effects } = recording();
      const output = await renderFormat(
        request(example.key, example.sources, {
          durationMs: example.durationMs,
          captions: example.captions,
        }),
        port,
        example.direction,
      );

      expect(resolved).toEqual(example.sources);
      expect(effects).toEqual(example.effects);
      expect(composed).toHaveLength(1);
      const [timeline] = composed;
      expect(timeline.formatKey).toBe(example.key);
      expect(timeline.compositionKey).toBe(example.composition);
      expect(timeline.mime).toBe("video/mp4");
      expect(output.mime).toBe("video/mp4");
      expect(output.bytes.byteLength).toBeGreaterThan(0);

      const roles = timeline.layers.map((layer) =>
        layer.kind === "caption" ? "caption" : layer.source.role,
      );
      expect(roles).toEqual(example.roles);
      expect(sceneWindows(timeline)).toEqual(example.scenes);
      expect(captionCues(timeline)).toEqual(example.captions);
      expect(audioTracks(timeline)).toEqual(example.audio);
      expect(visualLayer(timeline, "overlay")?.timing).toEqual(example.person);
      expect(visualLayer(timeline, "brand")?.timing).toEqual(example.brand);
    });
  }
});

describe("speaking hook demo window", () => {
  const speaker = [
    ref(1, "scene"),
    ref(2, "scene", 7),
    ref(3, "overlay"),
    ref(4, "voiceover"),
    ref(5, "brand"),
  ];

  it("tiles the demo scenes after the hook and keeps the rest", async () => {
    const { port, composed } = recording();
    await renderFormat(
      request("speaking-hook", speaker, {
        durationMs: 5_000,
        captions: [{ startMs: 1_500, endMs: 4_500, text: "Demo" }],
      }),
      port,
      { formatKey: "speaking-hook", hookMs: 1_500 },
    );

    const [timeline] = composed;
    // Nothing of the demo plays behind the hook, and the demo pins tile the
    // remaining window in order without a gap, so playback starts at the cut.
    expect(sceneWindows(timeline)).toEqual([
      [1_500, 3_250],
      [3_250, 5_000],
    ]);
    // The speaker, the brand mark, the narration and the cues are untouched.
    expect(visualLayer(timeline, "overlay")?.timing).toEqual({
      startMs: 0,
      endMs: 1_500,
    });
    expect(visualLayer(timeline, "brand")?.timing).toEqual({
      startMs: 0,
      endMs: 5_000,
    });
    expect(audioTracks(timeline)).toEqual([["voiceover", 0, 0, 1_500]]);
    expect(captionCues(timeline)).toEqual([
      { startMs: 1_500, endMs: 4_500, text: "Demo" },
    ]);
  });

  it("starts a single demo pin at the hook cut", async () => {
    const { port, composed } = recording();
    const sources = [ref(1, "scene"), ref(3, "overlay"), ref(4, "voiceover")];
    await renderFormat(
      request("speaking-hook", sources, { durationMs: 4_000 }),
      port,
      { formatKey: "speaking-hook", hookMs: 1_000 },
    );
    expect(sceneWindows(composed[0])).toEqual([[1_000, 4_000]]);
    expect(visualLayer(composed[0], "overlay")?.timing).toEqual({
      startMs: 0,
      endMs: 1_000,
    });
    expect(audioTracks(composed[0])).toEqual([["voiceover", 0, 0, 1_000]]);
  });
});

describe("presenter policy rejections", () => {
  const presenter = [ref(1, "scene"), ref(2, "overlay"), ref(3, "voiceover")];
  const base = request("street-interview", presenter);
  const interview: PresenterDirection = {
    formatKey: "street-interview",
    questionMs: 1_000,
  };

  it("rejects unknown slugs and foreign directions", async () => {
    const { port, resolved, composed, effects } = recording();
    const unknown = await rejection(
      renderFormat({ ...base, formatKey: "podcast" }, port, interview),
    );
    expect(unknown).toMatchObject({ code: "UNSUPPORTED_FORMAT" });
    const foreign = await rejection(
      renderFormat(base, port, {
        formatKey: "notes-green-screen",
        notes: ["One"],
        leadMs: 0,
      }),
    );
    expect(foreign).toMatchObject({ code: "INVALID_CAPABILITY" });
    expect(resolved).toEqual([]);
    expect(composed).toEqual([]);
    expect(effects).toEqual([]);
  });

  it("rejects ports that are not pinned to the composition", async () => {
    const without = formatCapabilities.filter(
      (entry) => entry.formatKey !== "street-interview",
    );
    const otherComposition = formatCapabilities.map((entry) =>
      entry.formatKey === "street-interview"
        ? { ...entry, compositionKey: "street-interview:other" }
        : entry,
    );
    const otherContainer = formatCapabilities.map((entry) =>
      entry.formatKey === "street-interview"
        ? { ...entry, mime: "image/png" as const }
        : entry,
    );
    const duplicated = [...formatCapabilities, formatCapabilities[0]];
    const cases = [
      { capabilities: without, code: "UNSUPPORTED_FORMAT" },
      { capabilities: otherComposition, code: "INVALID_CAPABILITY" },
      { capabilities: otherContainer, code: "INVALID_CAPABILITY" },
      { capabilities: duplicated, code: "INVALID_CAPABILITY" },
    ];
    for (const example of cases) {
      const { port, resolved, composed } = recording({
        capabilities: example.capabilities,
      });
      const denied = await rejection(renderFormat(base, port, interview));
      expect(denied).toMatchObject({ code: example.code });
      expect(resolved).toEqual([]);
      expect(composed).toEqual([]);
    }
  });

  it("rejects missing person, demo and voice roles", async () => {
    const cases: readonly {
      formatKey: string;
      sources: readonly RenderSourceInput[];
      direction: PresenterDirection;
    }[] = [
      {
        formatKey: "street-interview",
        sources: [ref(1, "scene"), ref(3, "voiceover")],
        direction: interview,
      },
      {
        formatKey: "street-interview",
        sources: [ref(1, "scene"), ref(2, "overlay")],
        direction: interview,
      },
      {
        formatKey: "notes-green-screen",
        sources: [ref(1, "scene"), ref(3, "voiceover")],
        direction: {
          formatKey: "notes-green-screen",
          notes: ["One"],
          leadMs: 0,
        },
      },
      {
        formatKey: "notes-green-screen",
        sources: [ref(1, "scene"), ref(5, "scene"), ...presenter.slice(1)],
        direction: {
          formatKey: "notes-green-screen",
          notes: ["One"],
          leadMs: 0,
        },
      },
      {
        formatKey: "speaking-hook",
        sources: [ref(2, "overlay"), ref(3, "voiceover")],
        direction: { formatKey: "speaking-hook", hookMs: 1_000 },
      },
      {
        formatKey: "talking-head-green-screen",
        sources: [ref(1, "scene"), ref(2, "overlay")],
        direction: { formatKey: "talking-head-green-screen", insetMs: 1_000 },
      },
    ];
    for (const example of cases) {
      const { port, resolved, composed, effects } = recording();
      const denied = await rejection(
        renderFormat(
          request(example.formatKey, example.sources),
          port,
          example.direction,
        ),
      );
      expect(denied).toMatchObject({ code: "INVALID_ROLE" });
      expect(resolved).toEqual([]);
      expect(composed).toEqual([]);
      expect(effects).toEqual([]);
    }
  });

  it("rejects stale, substituted or re-roled pins", async () => {
    const pins: readonly {
      resolve: (source: RenderSource) => RenderResolvedSource;
      code: string;
    }[] = [
      {
        resolve: (source) => ({
          ...source,
          mime: "video/mp4",
          byteLength: 8,
          version: source.version + 1,
        }),
        code: "INVALID_VERSION",
      },
      {
        resolve: (source) => ({
          ...source,
          mime: "video/mp4",
          byteLength: 8,
          assetId: ref(99, "scene").assetId,
        }),
        code: "UNRESOLVED_SOURCE",
      },
      {
        resolve: (source) => ({
          ...source,
          role: "brand",
          mime: "video/mp4",
          byteLength: 8,
        }),
        code: "INVALID_ROLE",
      },
    ];
    for (const pin of pins) {
      const { port, composed, effects } = recording({ resolve: pin.resolve });
      const denied = await rejection(renderFormat(base, port, interview));
      expect(denied).toMatchObject({ code: pin.code });
      expect(composed).toEqual([]);
      expect(effects).toEqual([]);
    }

    const missing = recording({
      resolve: () => {
        throw new RenderContractError("UNRESOLVED_SOURCE", "Pin is gone.");
      },
    });
    const gone = await rejection(renderFormat(base, missing.port, interview));
    expect(gone).toMatchObject({ code: "UNRESOLVED_SOURCE" });
    expect(missing.composed).toEqual([]);

    const stale = recording();
    const stalePin = await rejection(
      renderFormat(
        request("street-interview", [
          ref(1, "scene", 0),
          ref(2, "overlay"),
          ref(3, "voiceover"),
        ]),
        stale.port,
        interview,
      ),
    );
    expect(stalePin).toMatchObject({ code: "INVALID_VERSION" });
    expect(stale.resolved).toEqual([]);
  });

  it("rejects direction windows with no room for the other half", async () => {
    const cases: readonly {
      formatKey: string;
      direction: PresenterDirection;
      durationMs: number;
    }[] = [
      {
        formatKey: "street-interview",
        direction: { formatKey: "street-interview", questionMs: 500 },
        durationMs: 4_000,
      },
      {
        formatKey: "street-interview",
        direction: { formatKey: "street-interview", questionMs: 3_500 },
        durationMs: 4_000,
      },
      {
        formatKey: "speaking-hook",
        direction: { formatKey: "speaking-hook", hookMs: 3_500 },
        durationMs: 4_000,
      },
      {
        formatKey: "talking-head-green-screen",
        direction: { formatKey: "talking-head-green-screen", insetMs: 3_000 },
        durationMs: 4_000,
      },
      {
        formatKey: "notes-green-screen",
        direction: {
          formatKey: "notes-green-screen",
          notes: ["One"],
          leadMs: 1_500,
        },
        durationMs: 4_000,
      },
      {
        formatKey: "notes-green-screen",
        direction: {
          formatKey: "notes-green-screen",
          notes: Array.from({ length: 20 }, () => "Note"),
          leadMs: 0,
        },
        durationMs: 1_000,
      },
      {
        formatKey: "street-interview",
        direction: { formatKey: "street-interview", questionMs: 1_000 },
        durationMs: 900,
      },
      {
        formatKey: "street-interview",
        direction: { formatKey: "street-interview", questionMs: 1_000 },
        durationMs: 4_000.5,
      },
    ];
    for (const example of cases) {
      const { port, resolved } = recording();
      const denied = await rejection(
        renderFormat(
          request(example.formatKey, presenter, {
            durationMs: example.durationMs,
          }),
          port,
          example.direction,
        ),
      );
      expect(denied).toMatchObject({ code: "INVALID_DURATION" });
      expect(resolved).toEqual([]);
    }
  });

  it("rejects script notes that are not a note list", async () => {
    const notes: readonly string[][] = [
      [],
      Array.from({ length: 21 }, () => "Note"),
      [" "],
      ["x".repeat(201)],
      ["hidden\0note"],
    ];
    for (const script of notes) {
      const { port, resolved } = recording();
      const denied = await rejection(
        renderFormat(
          request("notes-green-screen", presenter, { durationMs: 6_000 }),
          port,
          { formatKey: "notes-green-screen", notes: script, leadMs: 0 },
        ),
      );
      expect(denied).toMatchObject({ code: "INVALID_PROMPT" });
      expect(resolved).toEqual([]);
    }
  });

  it("rejects a still stand-in for a catalogued demo video", async () => {
    const demos: readonly {
      formatKey: string;
      direction: PresenterDirection;
    }[] = [
      {
        formatKey: "speaking-hook",
        direction: { formatKey: "speaking-hook", hookMs: 1_000 },
      },
      {
        formatKey: "talking-head-green-screen",
        direction: { formatKey: "talking-head-green-screen", insetMs: 1_000 },
      },
    ];
    for (const demo of demos) {
      const { port, composed } = recording({
        resolve: (source) => ({
          ...source,
          mime: source.role === "scene" ? "image/png" : "audio/wav",
          byteLength: 16,
        }),
      });
      const denied = await rejection(
        renderFormat(request(demo.formatKey, presenter), port, demo.direction),
      );
      expect(denied).toMatchObject({
        code: "INVALID_SOURCE",
        message: "This format needs a demo video.",
      });
      expect(composed).toEqual([]);
    }
  });

  it("rejects caption cues that straddle a presenter cut", async () => {
    const cases: readonly {
      formatKey: string;
      direction: PresenterDirection;
      durationMs: number;
      cut: number;
      /** A cue that stops at the cut; the card accepts none over itself. */
      clear?: RenderCaptionInput;
    }[] = [
      {
        formatKey: "street-interview",
        direction: { formatKey: "street-interview", questionMs: 1_000 },
        durationMs: 4_000,
        cut: 1_000,
      },
      {
        formatKey: "notes-green-screen",
        direction: {
          formatKey: "notes-green-screen",
          notes: ["One", "Two"],
          leadMs: 500,
        },
        durationMs: 4_000,
        cut: 2_000,
        clear: { startMs: 0, endMs: 500, text: "Lead" },
      },
      {
        formatKey: "speaking-hook",
        direction: { formatKey: "speaking-hook", hookMs: 1_000 },
        durationMs: 4_000,
        cut: 1_000,
      },
      {
        formatKey: "talking-head-green-screen",
        direction: { formatKey: "talking-head-green-screen", insetMs: 1_000 },
        durationMs: 4_000,
        cut: 3_000,
      },
    ];
    for (const example of cases) {
      const straddling = recording();
      const denied = await rejection(
        renderFormat(
          request(example.formatKey, presenter, {
            durationMs: example.durationMs,
            captions: [
              {
                startMs: example.cut - 400,
                endMs: example.cut + 400,
                text: "Cut",
              },
            ],
          }),
          straddling.port,
          example.direction,
        ),
      );
      expect(denied).toMatchObject({ code: "INVALID_CAPTION" });
      expect(straddling.resolved).toEqual([]);
      expect(straddling.composed).toEqual([]);
      expect(straddling.effects).toEqual([]);

      const clear = recording();
      const accepted = await renderFormat(
        request(example.formatKey, presenter, {
          durationMs: example.durationMs,
          captions: [
            example.clear ?? {
              startMs: example.cut - 400,
              endMs: example.cut,
              text: "Cut",
            },
          ],
        }),
        clear.port,
        example.direction,
      );
      expect(accepted.mime).toBe("video/mp4");
      expect(clear.effects).toEqual(["caption-overlay"]);
      expect(clear.composed).toHaveLength(1);
    }
  });

  it("re-checks the cuts against the cues that reach composition", async () => {
    const captions: RenderCaptionInput[] = [
      { startMs: 0, endMs: 500, text: "Question" },
    ];
    // A caller that keeps editing its cue list after the request was accepted
    // must still not put a cue across the presenter cut.
    const edited = recording({
      resolve: (source) => {
        captions[0] = { startMs: 0, endMs: 1_500, text: "Question" };
        return { ...source, mime: sourceMime(source.role), byteLength: 4096 };
      },
    });
    const denied = await rejection(
      renderFormat(
        request("street-interview", presenter, { captions }),
        edited.port,
        interview,
      ),
    );
    expect(denied).toMatchObject({
      code: "INVALID_CAPTION",
      message: "A caption cue may not straddle a presenter cut.",
    });
    expect(edited.composed).toEqual([]);
  });

  it("refuses an approved caption effect that stretches a cue across a cut", async () => {
    const stretched = recording({
      transform: (timeline) => ({
        ...timeline,
        layers: timeline.layers.map((layer) =>
          layer.kind === "caption"
            ? { ...layer, timing: { startMs: 0, endMs: 1_500 } }
            : layer,
        ),
      }),
    });
    const denied = await rejection(
      renderFormat(
        request("street-interview", presenter, {
          captions: [{ startMs: 0, endMs: 500, text: "Question" }],
        }),
        stretched.port,
        interview,
      ),
    );
    expect(denied).toMatchObject({ code: "INVALID_CAPTION" });
    expect(stretched.effects).toEqual(["caption-overlay"]);
    expect(stretched.composed).toEqual([]);
  });

  it("keeps the format window when an approved effect re-times the person", async () => {
    const widened = recording({
      transform: (timeline) => ({
        ...timeline,
        layers: timeline.layers.map((layer) =>
          layer.kind === "scene" && layer.source.role === "overlay"
            ? { ...layer, timing: { startMs: 0, endMs: timeline.durationMs } }
            : layer,
        ),
      }),
    });
    const output = await renderFormat(
      request("street-interview", presenter, {
        captions: [{ startMs: 1_000, endMs: 2_000, text: "Answer" }],
      }),
      widened.port,
      interview,
    );
    expect(output.mime).toBe("video/mp4");
    expect(widened.effects).toEqual(["caption-overlay"]);
    expect(widened.composed).toHaveLength(1);
    expect(visualLayer(widened.composed[0], "overlay")?.timing).toEqual({
      startMs: 0,
      endMs: 1_000,
    });
  });

  it("requires an approved caption adapter before resolving", async () => {
    const { port, resolved, composed } = recording({ effects: false });
    const denied = await rejection(
      renderFormat(
        request("street-interview", presenter, {
          captions: [{ startMs: 0, endMs: 500, text: "Text" }],
        }),
        port,
        interview,
      ),
    );
    expect(denied).toMatchObject({ code: "MISSING_CAPABILITY" });
    expect(resolved).toEqual([]);
    expect(composed).toEqual([]);
  });

  it("rejects ports that answer with another container", async () => {
    for (const output of [
      { bytes: new Uint8Array([7]), mime: "image/png" as const },
      { bytes: new Uint8Array(), mime: "video/mp4" as const },
    ]) {
      const { port } = recording({ output });
      const denied = await rejection(
        renderFormat(request("talking-head-green-screen", presenter), port, {
          formatKey: "talking-head-green-screen",
          insetMs: 1_000,
        }),
      );
      expect(denied).toMatchObject({ code: "INVALID_OUTPUT" });
    }
  });
});

describe("notes green screen script", () => {
  const presenter = [ref(1, "scene"), ref(2, "overlay"), ref(3, "voiceover")];
  const direction: PresenterDirection = {
    formatKey: "notes-green-screen",
    notes: ["Cut the price", "Ship on Friday"],
    leadMs: 1_000,
  };

  it("shows each script note on the card for its own beat", async () => {
    const { port, composed, effects } = recording();
    const output = await renderFormat(
      request("notes-green-screen", presenter, { durationMs: 6_000 }),
      port,
      direction,
    );

    expect(output.mime).toBe("video/mp4");
    expect(effects).toEqual(["caption-overlay"]);
    const [timeline] = composed;
    expect(captionCues(timeline)).toEqual([
      { startMs: 1_000, endMs: 3_000, text: "Cut the price" },
      { startMs: 3_000, endMs: 5_000, text: "Ship on Friday" },
    ]);
    // The card is revealed over the beats and nowhere else, so no note can
    // appear in the presenter lead or the tail.
    expect(visualLayer(timeline, "overlay")?.timing).toEqual({
      startMs: 1_000,
      endMs: 5_000,
    });
  });

  it("composes the supplied note text, not just the note count", async () => {
    const first = recording();
    await renderFormat(
      request("notes-green-screen", presenter, { durationMs: 6_000 }),
      first.port,
      direction,
    );
    const second = recording();
    await renderFormat(
      request("notes-green-screen", presenter, { durationMs: 6_000 }),
      second.port,
      {
        formatKey: "notes-green-screen",
        notes: [" Hold ", "Ship Monday"],
        leadMs: 1_000,
      },
    );

    expect(captionCues(first.composed[0]).map((cue) => cue.text)).toEqual([
      "Cut the price",
      "Ship on Friday",
    ]);
    expect(captionCues(second.composed[0]).map((cue) => cue.text)).toEqual([
      "Hold",
      "Ship Monday",
    ]);
    // Same note count, same beats, different words.
    expect(captionCues(second.composed[0]).map(cueWindow)).toEqual(
      captionCues(first.composed[0]).map(cueWindow),
    );
  });

  it("wraps a long script note to the caption line width", async () => {
    const note =
      "Ship on Friday and drop the price for every new customer before the launch";
    const { port, composed } = recording();
    await renderFormat(
      request("notes-green-screen", presenter, { durationMs: 6_000 }),
      port,
      { formatKey: "notes-green-screen", notes: [note], leadMs: 1_000 },
    );

    const [cue] = captionCues(composed[0]);
    expect(cueWindow(cue)).toEqual([1_000, 5_000]);
    const lines = cue.text.split("\n");
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.length).toBeLessThanOrEqual(4);
    // A caption line fits 17 wide glyphs, and these are all narrow ones.
    for (const line of lines) {
      expect(Array.from(line).length).toBeLessThanOrEqual(34);
    }
    // Wrapping only moves the line breaks: every word still reaches the card.
    expect(cue.text.replace(/\s+/g, " ")).toBe(note);
  });

  it("breaks a token that is wider than one caption line", async () => {
    const note = "https://example.com/pricing/enterprise?plan=annual&ref=notes";
    const { port, composed } = recording();
    await renderFormat(
      request("notes-green-screen", presenter, { durationMs: 6_000 }),
      port,
      { formatKey: "notes-green-screen", notes: [note], leadMs: 1_000 },
    );

    const lines = captionCues(composed[0])[0].text.split("\n");
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.length).toBeLessThanOrEqual(4);
    // The token is broken at the line width: nothing is dropped or padded.
    expect(lines.join("")).toBe(note);
    for (const line of lines) {
      expect(Array.from(line).length).toBeLessThanOrEqual(34);
    }
  });

  it("accepts an authored cue that repeats the note", async () => {
    const note =
      "Ship on Friday and drop the price for every new customer before the launch";
    const { port, composed } = recording();
    await renderFormat(
      request("notes-green-screen", presenter, {
        durationMs: 6_000,
        captions: [{ startMs: 1_000, endMs: 5_000, text: note }],
      }),
      port,
      { formatKey: "notes-green-screen", notes: [note], leadMs: 1_000 },
    );

    // One beat, one cue: the authored copy is the same note, wrapped or not.
    const cues = captionCues(composed[0]);
    expect(cues).toHaveLength(1);
    expect(cueWindow(cues[0])).toEqual([1_000, 5_000]);
    expect(cues[0].text.split("\n").length).toBeGreaterThan(1);
  });

  it("keeps a combining accent attached when wrapping a long token", async () => {
    const note = `${"W".repeat(16)}e\u0301clair`;
    const { port, composed } = recording();
    await renderFormat(
      request("notes-green-screen", presenter, { durationMs: 6_000 }),
      port,
      { formatKey: "notes-green-screen", notes: [note], leadMs: 1_000 },
    );
    const [cue] = captionCues(composed[0]);
    expect(cue.text).toContain("\n");
    expect(cue.text).toContain("e\u0301");
    expect(cue.text.replaceAll("\n", "")).toBe(note);
  });

  it("keeps a maximum-length token once even with an authored duplicate", async () => {
    const note = "W".repeat(200);
    const { port, composed } = recording();
    await renderFormat(
      request("notes-green-screen", presenter, {
        durationMs: 6_000,
        captions: [{ startMs: 1_000, endMs: 5_000, text: note }],
      }),
      port,
      { formatKey: "notes-green-screen", notes: [note], leadMs: 1_000 },
    );
    const cues = captionCues(composed[0]);
    expect(cues).toHaveLength(1);
    expect(cues[0].text.split("\n").join("")).toBe(note);
    expect(cues[0].text.split("\n").every((line) => line.length <= 17)).toBe(
      true,
    );
  });

  it("rejects an effect that swaps the script after wrapping", async () => {
    const { port, composed } = recording({
      transform: (timeline) => ({
        ...timeline,
        layers: timeline.layers.map((layer) =>
          layer.kind === "caption"
            ? { ...layer, text: "Different note" }
            : layer,
        ),
      }),
    });
    await expect(
      renderFormat(
        request("notes-green-screen", presenter, { durationMs: 6_000 }),
        port,
        direction,
      ),
    ).rejects.toMatchObject({ code: "INVALID_CAPTION" });
    expect(composed).toEqual([]);
  });

  it("keeps authored lead and tail cues and repeats no note twice", async () => {
    const { port, composed } = recording();
    await renderFormat(
      request("notes-green-screen", presenter, {
        durationMs: 6_000,
        captions: [
          { startMs: 0, endMs: 500, text: "Presenter" },
          { startMs: 1_000, endMs: 3_000, text: "Cut the price" },
          { startMs: 5_000, endMs: 5_500, text: "Outro" },
        ],
      }),
      port,
      direction,
    );

    expect(captionCues(composed[0])).toEqual([
      { startMs: 0, endMs: 500, text: "Presenter" },
      { startMs: 1_000, endMs: 3_000, text: "Cut the price" },
      { startMs: 3_000, endMs: 5_000, text: "Ship on Friday" },
      { startMs: 5_000, endMs: 5_500, text: "Outro" },
    ]);
  });

  it("rejects a cue that disagrees with the note on the card", async () => {
    const cues: readonly RenderCaptionInput[] = [
      // Inside the first beat but not the beat itself.
      { startMs: 1_000, endMs: 2_000, text: "Cut the price" },
      // The right beat, different words.
      { startMs: 1_000, endMs: 3_000, text: "Cut prices" },
      // The second beat's words stacked on the first beat.
      { startMs: 1_000, endMs: 3_000, text: "Ship on Friday" },
    ];
    for (const cue of cues) {
      const { port, resolved, composed, effects } = recording();
      const denied = await rejection(
        renderFormat(
          request("notes-green-screen", presenter, {
            durationMs: 6_000,
            captions: [cue],
          }),
          port,
          direction,
        ),
      );
      expect(denied).toMatchObject({
        code: "INVALID_CAPTION",
        message: "A caption cue over the notes card must match a script note.",
      });
      expect(resolved).toEqual([]);
      expect(composed).toEqual([]);
      expect(effects).toEqual([]);
    }
  });

  it("leaves the other presenter formats' cues untouched", async () => {
    const { port, composed } = recording();
    await renderFormat(
      request("street-interview", presenter, {
        captions: [{ startMs: 0, endMs: 500, text: "Do you ship?" }],
      }),
      port,
      { formatKey: "street-interview", questionMs: 1_000 },
    );
    expect(captionCues(composed[0])).toEqual([
      { startMs: 0, endMs: 500, text: "Do you ship?" },
    ]);
  });
});

describe("presenter catalogue contract", () => {
  it("keeps its format keys and demo prerequisites aligned with the catalogue", () => {
    for (const formatKey of formatKeys) {
      const matches = formats.filter((format) => format.slug === formatKey);
      expect(matches).toHaveLength(1);
    }
    const demo = formats
      .filter((format) =>
        (formatKeys as readonly string[]).includes(format.slug),
      )
      .filter((format) => format.needs === "a demo video")
      .map((format) => format.slug);
    expect(demo).toEqual(["speaking-hook", "talking-head-green-screen"]);
  });
});

const fps = 30;
const red = [255, 0, 0];
const blue = [0, 0, 255];
const lime = [0, 255, 0];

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
    assetId: ref(index, role).assetId,
    version: 1,
    role,
    mime,
    byteLength: bytes.byteLength,
    bytes,
  };
}

function still(
  index: number,
  role: RenderSourceRole,
  color: string,
  size = "72x128",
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
  return localSource(index, role, "image/png", bytes);
}

function clip(
  index: number,
  role: RenderSourceRole,
  color: string,
): LocalRenderSource {
  const bytes = ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `color=${color}:s=72x128:r=30:d=0.2`,
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "frag_keyframe+empty_moov",
    "-f",
    "mp4",
  ]);
  return localSource(index, role, "video/mp4", bytes);
}

/** A demo whose frames change over time: red until 600 ms, then lime. */
function movingClip(index: number, role: RenderSourceRole): LocalRenderSource {
  const bytes = ffmpeg([
    "-f",
    "lavfi",
    "-i",
    "color=0xff0000:s=72x128:r=30:d=0.6",
    "-f",
    "lavfi",
    "-i",
    "color=0x00ff00:s=72x128:r=30:d=0.6",
    "-filter_complex",
    "[0:v][1:v]concat=n=2:v=1:a=0",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "frag_keyframe+empty_moov",
    "-f",
    "mp4",
  ]);
  return localSource(index, role, "video/mp4", bytes);
}

function tone(index: number, role: RenderSourceRole, hz: number) {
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
  return localSource(index, role, "audio/wav", wav);
}

function pins(sources: readonly LocalRenderSource[]): RenderSourceInput[] {
  return sources.map(({ assetId, version, role }) => ({
    assetId,
    version,
    role,
  }));
}

/**
 * The local compositor draws caption layers itself, so the caption effect only
 * has to be declared for the contract to reach composition.
 */
const captionOverlay: RenderEffectAdapter = {
  effectIds: ["caption-overlay"],
  async apply({ timeline }) {
    return timeline;
  },
};

function frames(bytes: Uint8Array) {
  return ffmpeg(
    ["-i", "pipe:0", "-vf", "scale=8:8", "-pix_fmt", "rgb24", "-f", "rawvideo"],
    bytes,
  );
}

/** Center pixel of one decoded frame, snapped to the fixture colours. */
function pixel(rgb: Buffer, frame: number, x = 4, y = 4) {
  const offset = (frame * 64 + y * 8 + x) * 3;
  return Array.from(rgb.subarray(offset, offset + 3)).map((channel) =>
    channel > 180 ? 255 : channel < 50 ? 0 : channel,
  );
}

/** Lit bounding box of one decoded frame, in canvas pixels. */
type InkBox = { left: number; right: number; top: number; bottom: number };

/**
 * One grayscale plane of the composed output. Caption checks read the picture
 * itself, so the decoded buffer has to hold whole frames.
 */
function gray(filter: string, bytes: Uint8Array) {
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
      "-i",
      "pipe:0",
      "-vf",
      filter,
      "-pix_fmt",
      "gray",
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    { input: bytes, timeout: 5000, maxBuffer: 32 * 1024 * 1024 },
  );
}

/** White ink over the centered landscape card, relative to its video band. */
function captionBox(bytes: Uint8Array) {
  const width = 720;
  const height = 404;
  const band = gray(`crop=${width}:${height}:0:438`, bytes);
  const size = width * height;
  const boxes: InkBox[] = [];
  for (let offset = 0; offset + size <= band.length; offset += size) {
    let left = width;
    let right = -1;
    let top = height;
    let bottom = -1;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (band[offset + y * width + x] > 180) {
          if (x < left) left = x;
          if (x > right) right = x;
          if (y < top) top = y;
          if (y > bottom) bottom = y;
        }
      }
    }
    boxes.push({ left, right, top, bottom });
  }
  return boxes;
}

/** Amplitude of one tone over a 50 ms window, away from AAC frame boundaries. */
function amplitude(pcm: Buffer, ms: number, hz: number) {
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

describe("presenter formats compose locally", () => {
  let scratch: string;
  beforeEach(async () => {
    scratch = await mkdtemp(join(tmpdir(), "presenter-test-"));
    vi.stubEnv("TMPDIR", scratch);
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    const remaining = await readdir(scratch);
    await rm(scratch, { recursive: true, force: true });
    expect(remaining).toEqual([]);
  });

  it("cuts from the interviewer to the response at the question window", async () => {
    const sources = [
      still(1, "scene", "red"),
      still(2, "overlay", "blue"),
      tone(3, "voiceover", 500),
    ];
    const output = await renderFormat(
      request("street-interview", pins(sources), { durationMs: 2_000 }),
      createLocalRenderPort({ capabilities: formatCapabilities, sources }),
      { formatKey: "street-interview", questionMs: 1_000 },
    );
    const rgb = frames(output.bytes);
    expect(rgb.length).toBe(2 * fps * 64 * 3);
    expect([2, 20, 40, 58].map((frame) => pixel(rgb, frame))).toEqual([
      blue,
      blue,
      red,
      red,
    ]);
  });

  it("keeps the notes card out of the presenter lead and tail", async () => {
    const sources = [
      still(1, "scene", "red"),
      still(2, "overlay", "blue"),
      tone(3, "voiceover", 500),
    ];
    const output = await renderFormat(
      request("notes-green-screen", pins(sources), { durationMs: 2_000 }),
      createLocalRenderPort({
        capabilities: formatCapabilities,
        sources,
        effects: captionOverlay,
      }),
      {
        formatKey: "notes-green-screen",
        notes: ["Drop the price"],
        leadMs: 500,
      },
    );
    const rgb = frames(output.bytes);
    expect(rgb.length).toBe(2 * fps * 64 * 3);
    expect([2, 20, 30, 52].map((frame) => pixel(rgb, frame))).toEqual([
      red,
      blue,
      blue,
      red,
    ]);
  });

  it("draws the script note over the card only while its beat runs", async () => {
    const sources = [
      still(1, "scene", "red"),
      still(2, "overlay", "blue", "128x72"),
      tone(3, "voiceover", 500),
    ];
    const output = await renderFormat(
      request("notes-green-screen", pins(sources), { durationMs: 2_000 }),
      createLocalRenderPort({
        capabilities: formatCapabilities,
        sources,
        effects: captionOverlay,
      }),
      {
        formatKey: "notes-green-screen",
        notes: ["Ship on Friday and drop the price", "Now"],
        leadMs: 500,
      },
    );
    const boxes = captionBox(output.bytes);
    expect(boxes).toHaveLength(2 * fps);
    expect([4, 50].map((frame) => boxes[frame].right)).toEqual([-1, -1]);
    const height = (frame: number) => boxes[frame].bottom - boxes[frame].top;
    expect(height(35)).toBeGreaterThan(0);
    expect(height(20)).toBeGreaterThan(height(35));
    for (const frame of [20, 35]) {
      const { top, bottom } = boxes[frame];
      expect(Math.abs((top + bottom) / 2 - 202)).toBeLessThan(20);
    }
  });

  it("stops narration at the hook cut and keeps the demo running", async () => {
    const sources = [
      clip(1, "scene", "red"),
      still(2, "overlay", "blue"),
      tone(3, "voiceover", 500),
    ];
    const output = await renderFormat(
      request("speaking-hook", pins(sources), { durationMs: 2_000 }),
      createLocalRenderPort({ capabilities: formatCapabilities, sources }),
      { formatKey: "speaking-hook", hookMs: 1_000 },
    );
    const rgb = frames(output.bytes);
    expect(rgb.length).toBe(2 * fps * 64 * 3);
    expect([2, 20, 40, 58].map((frame) => pixel(rgb, frame))).toEqual([
      blue,
      blue,
      red,
      red,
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
    expect(pcm.length / 4).toBeGreaterThanOrEqual(96000);
    expect(pcm.length / 4).toBeLessThan(96000 + 1024);
    expect(amplitude(pcm, 200, 500)).toBeGreaterThan(0.05);
    expect(amplitude(pcm, 1_600, 500)).toBeLessThan(0.005);
  });

  it("insets the avatar over the demo for the closing tail", async () => {
    const sources = [
      clip(1, "scene", "red"),
      still(2, "overlay", "blue"),
      tone(3, "voiceover", 500),
    ];
    const output = await renderFormat(
      request("talking-head-green-screen", pins(sources), {
        durationMs: 2_000,
      }),
      createLocalRenderPort({ capabilities: formatCapabilities, sources }),
      { formatKey: "talking-head-green-screen", insetMs: 1_000 },
    );
    const rgb = frames(output.bytes);
    expect(rgb.length).toBe(2 * fps * 64 * 3);
    expect([2, 20, 40, 58].map((frame) => pixel(rgb, frame, 3, 4))).toEqual([
      red,
      red,
      red,
      red,
    ]);
    expect([2, 20, 40, 58].map((frame) => pixel(rgb, frame, 6, 5))).toEqual([
      red,
      red,
      blue,
      blue,
    ]);
  });

  it("starts the demo playback clock after the speaking hook", async () => {
    const sources = [
      movingClip(1, "scene"),
      still(2, "overlay", "blue"),
      tone(3, "voiceover", 500),
    ];
    const output = await renderFormat(
      request("speaking-hook", pins(sources), { durationMs: 2_000 }),
      createLocalRenderPort({ capabilities: formatCapabilities, sources }),
      { formatKey: "speaking-hook", hookMs: 1_000 },
    );
    const rgb = frames(output.bytes);
    expect(rgb.length).toBe(2 * fps * 64 * 3);
    // The speaker covers the hook, and the first demo frame after the cut is
    // the demo's own opening frame rather than its middle: the demo clock
    // starts at the cut instead of running on behind the speaker.
    expect([10, 34, 56].map((frame) => pixel(rgb, frame))).toEqual([
      blue,
      red,
      lime,
    ]);
  });

  it("keeps a wrapped script note inside the frame edges", async () => {
    const note =
      "Ship on Friday and drop the price for every new customer before the launch";
    const sources = [
      still(1, "scene", "red"),
      still(2, "overlay", "blue", "128x72"),
      tone(3, "voiceover", 500),
    ];
    const output = await renderFormat(
      request("notes-green-screen", pins(sources), { durationMs: 2_000 }),
      createLocalRenderPort({
        capabilities: formatCapabilities,
        sources,
        effects: captionOverlay,
      }),
      { formatKey: "notes-green-screen", notes: [note], leadMs: 500 },
    );
    const boxes = captionBox(output.bytes);
    expect(boxes).toHaveLength(2 * fps);
    // Nothing shows a note in the presenter lead or the tail.
    expect([4, 50].map((frame) => boxes[frame].right)).toEqual([-1, -1]);
    const beat = boxes[20];
    // The note is on screen, wrapped onto more than one line, and every line
    // stays clear of both edges: no word is cut off by the canvas.
    expect(beat.right).toBeGreaterThanOrEqual(beat.left);
    expect(beat.left).toBeGreaterThanOrEqual(8);
    expect(beat.right).toBeLessThanOrEqual(711);
    expect(beat.bottom - beat.top).toBeGreaterThanOrEqual(70);
    expect(beat.top).toBeGreaterThan(0);
    expect(beat.bottom).toBeLessThan(403);
  });
});
