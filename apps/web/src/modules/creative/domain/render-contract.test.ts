import { describe, expect, it } from "vitest";
import {
  approvedRenderEffects,
  type RenderCapability,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderMime,
  type RenderOutput,
  type RenderPort,
  type RenderResolvedSource,
  type RenderSource,
  type RenderTimeline,
  render,
  renderSourceRoles,
} from "./render-contract";

const sceneAsset = "10000000-0000-4000-8000-000000000001";
const secondSceneAsset = "20000000-0000-4000-8000-000000000002";
const brandAsset = "30000000-0000-4000-8000-000000000003";
const musicAsset = "40000000-0000-4000-8000-000000000004";
const voiceoverAsset = "50000000-0000-4000-8000-000000000005";

const slideshowCapability: RenderCapability = {
  formatKey: "slideshow",
  compositionKey: "slideshow:ordered-images+typography",
  mime: "video/mp4",
  effectIds: ["caption-overlay", "scene-transition"],
};

const wallOfTextCapability: RenderCapability = {
  formatKey: "wall-of-text",
  compositionKey: "wall-of-text:text-raster",
  mime: "image/png",
};

const slideshowInput: RenderInput = {
  formatKey: "slideshow",
  prompt: "  Café terrace at dusk  ",
  durationMs: 15_000,
  sources: [
    { assetId: sceneAsset, version: 2, role: "scene" },
    { assetId: secondSceneAsset, version: 1, role: "scene" },
    { assetId: musicAsset, version: 3, role: "music" },
  ],
  captions: [
    { startMs: 0, endMs: 4000, text: "  First line  " },
    { startMs: 4000, endMs: 9000, text: "Second line" },
  ],
};

const stillInput: RenderInput = {
  formatKey: "wall-of-text",
  prompt: "Take a seat.",
  durationMs: 0,
  sources: [
    { assetId: sceneAsset, version: 1, role: "scene" },
    { assetId: brandAsset, version: 1, role: "brand" },
  ],
  captions: [],
};

type EffectCall = { effectId: RenderEffectId; timeline: RenderTimeline };

type PortOptions = {
  capabilities: readonly RenderCapability[];
  resolve?: (source: RenderSource) => RenderResolvedSource;
  compose?: (timeline: RenderTimeline) => RenderOutput;
  effects?: RenderEffectAdapter;
};

function createRenderPort(options: PortOptions) {
  const resolvedCalls: RenderSource[] = [];
  const composedCalls: RenderTimeline[] = [];
  const port: RenderPort = {
    capabilities: () => options.capabilities,
    async resolve(source) {
      resolvedCalls.push(source);
      const resolved = options.resolve?.(source);
      if (resolved) return resolved;
      const kind = renderSourceRoles[source.role];
      const mime = kind === "audio" ? "audio/mpeg" : "video/mp4";
      return { ...source, mime, byteLength: 4096 };
    },
    async compose(timeline) {
      composedCalls.push(timeline);
      const composed = options.compose?.(timeline);
      if (composed) return composed;
      const bytes = new Uint8Array([timeline.layers.length, 1]);
      return { bytes, mime: timeline.mime };
    },
    ...(options.effects ? { effects: options.effects } : {}),
  };
  return { port, resolvedCalls, composedCalls };
}

function createEffectAdapter(
  effectIds: readonly RenderEffectId[] = approvedRenderEffects,
  transform?: (timeline: RenderTimeline) => RenderTimeline,
) {
  const calls: EffectCall[] = [];
  const adapter: RenderEffectAdapter = {
    effectIds,
    async apply({ effectId, timeline }) {
      calls.push({ effectId, timeline });
      if (!transform) return timeline;
      return transform(timeline);
    },
  };
  return { adapter, calls };
}

function caught(run: Promise<RenderOutput>) {
  return run.catch((error) => error);
}

describe("creative render contract", () => {
  it("resolves a mixed-case UUID using its canonical spelling", async () => {
    const { port, resolvedCalls } = createRenderPort({
      capabilities: [wallOfTextCapability],
    });
    const assetId = "abcdefab-0000-4000-8000-000000000001";
    await render(
      {
        ...stillInput,
        sources: [
          { assetId: assetId.toUpperCase(), version: 1, role: "scene" },
        ],
      },
      port,
    );
    expect(resolvedCalls).toEqual([{ assetId, version: 1, role: "scene" }]);
  });

  it("composes ordered scenes, captions and an audio bed", async () => {
    const effects = createEffectAdapter();
    const { port, resolvedCalls, composedCalls } = createRenderPort({
      capabilities: [slideshowCapability],
      effects: effects.adapter,
    });

    const output = await render(slideshowInput, port);

    expect(output.mime).toBe("video/mp4");
    expect(output.bytes.byteLength).toBeGreaterThan(0);
    expect(resolvedCalls).toEqual([
      { assetId: sceneAsset, version: 2, role: "scene" },
      { assetId: secondSceneAsset, version: 1, role: "scene" },
      { assetId: musicAsset, version: 3, role: "music" },
    ]);
    const timeline = composedCalls[0];
    expect(timeline.formatKey).toBe("slideshow");
    expect(timeline.compositionKey).toBe(slideshowCapability.compositionKey);
    expect(timeline.prompt).toBe("Café terrace at dusk");
    expect(timeline.durationMs).toBe(15_000);
    expect(timeline.layers).toEqual([
      {
        kind: "scene",
        layer: 0,
        timing: { startMs: 0, endMs: 7500 },
        source: {
          assetId: sceneAsset,
          version: 2,
          role: "scene",
          mime: "video/mp4",
          byteLength: 4096,
        },
      },
      {
        kind: "scene",
        layer: 1,
        timing: { startMs: 7500, endMs: 15_000 },
        source: {
          assetId: secondSceneAsset,
          version: 1,
          role: "scene",
          mime: "video/mp4",
          byteLength: 4096,
        },
      },
      {
        kind: "caption",
        layer: 2,
        timing: { startMs: 0, endMs: 4000 },
        text: "First line",
      },
      {
        kind: "caption",
        layer: 3,
        timing: { startMs: 4000, endMs: 9000 },
        text: "Second line",
      },
    ]);
    expect(timeline.audio).toEqual([
      {
        kind: "audio",
        track: 0,
        timing: { startMs: 0, endMs: 15_000 },
        gainDb: -12,
        source: {
          assetId: musicAsset,
          version: 3,
          role: "music",
          mime: "audio/mpeg",
          byteLength: 4096,
        },
      },
    ]);
    const applied = effects.calls.map((call) => call.effectId);
    expect(applied).toEqual(["caption-overlay", "scene-transition"]);
    expect(composedCalls[0]).toBe(effects.calls[1].timeline);
  });

  it("stacks overlay and brand above a scene", async () => {
    const { port, composedCalls } = createRenderPort({
      capabilities: [{ ...slideshowCapability, effectIds: [] }],
    });

    await render(
      {
        formatKey: "slideshow",
        prompt: "One clip",
        durationMs: 5000,
        sources: [
          { assetId: brandAsset, version: 1, role: "brand" },
          { assetId: voiceoverAsset, version: 1, role: "voiceover" },
          { assetId: sceneAsset, version: 4, role: "scene" },
        ],
        captions: [],
      },
      port,
    );

    const timeline = composedCalls[0];
    const roles: string[] = [];
    for (const layer of timeline.layers) {
      const role = layer.kind === "scene" ? layer.source.role : layer.kind;
      roles.push(role);
    }
    expect(roles).toEqual(["scene", "brand"]);
    expect(timeline.layers.map(({ layer }) => layer)).toEqual([0, 1]);
    expect(timeline.audio[0].gainDb).toBe(0);
    expect(timeline.audio[0].source.assetId).toBe(voiceoverAsset);
  });

  it("renders a still without duration or audio", async () => {
    const effects = createEffectAdapter();
    const { port, composedCalls } = createRenderPort({
      capabilities: [wallOfTextCapability],
      resolve: (source) => ({
        ...source,
        mime: "image/png",
        byteLength: 12_000,
      }),
      compose: () => ({
        bytes: new Uint8Array([137, 80, 78, 71]),
        mime: "image/png",
      }),
      effects: effects.adapter,
    });

    const output = await render(stillInput, port);

    expect(output.mime).toBe("image/png");
    expect(output.bytes.byteLength).toBe(4);
    const timeline = composedCalls[0];
    expect(timeline.audio).toEqual([]);
    expect(timeline.layers.map(({ timing }) => timing)).toEqual([
      { startMs: 0, endMs: 0 },
      { startMs: 0, endMs: 0 },
    ]);
    expect(effects.calls).toEqual([]);
  });
});

type RejectionCase = {
  name: string;
  capability: RenderCapability;
  input: RenderInput;
  code: RenderContractErrorCode;
};

const tooManyVisualSources = Array.from({ length: 11 }, (_, index) => ({
  assetId: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
  version: 1,
  role: "scene",
}));

const tooManyCaptions = Array.from({ length: 101 }, (_, index) => ({
  startMs: index * 100,
  endMs: index * 100 + 100,
  text: `Cue ${index + 1}`,
}));

const rejections: readonly RejectionCase[] = [
  {
    name: "an undeclared format",
    capability: slideshowCapability,
    input: { ...slideshowInput, formatKey: "imaginary-format" },
    code: "UNSUPPORTED_FORMAT",
  },
  {
    name: "an empty prompt",
    capability: slideshowCapability,
    input: { ...slideshowInput, prompt: "   " },
    code: "INVALID_PROMPT",
  },
  {
    name: "an oversized prompt",
    capability: slideshowCapability,
    input: { ...slideshowInput, prompt: "a".repeat(10_001) },
    code: "INVALID_PROMPT",
  },
  {
    name: "a video shorter than one second",
    capability: slideshowCapability,
    input: { ...slideshowInput, durationMs: 999 },
    code: "INVALID_DURATION",
  },
  {
    name: "a video longer than one minute",
    capability: slideshowCapability,
    input: { ...slideshowInput, durationMs: 60_001 },
    code: "INVALID_DURATION",
  },
  {
    name: "a fractional duration",
    capability: slideshowCapability,
    input: { ...slideshowInput, durationMs: 1500.5 },
    code: "INVALID_DURATION",
  },
  {
    name: "a still with an output duration",
    capability: wallOfTextCapability,
    input: {
      ...stillInput,
      sources: [{ assetId: sceneAsset, version: 1, role: "scene" }],
      durationMs: 15_000,
    },
    code: "INVALID_DURATION",
  },
  {
    name: "an unpinned source version",
    capability: slideshowCapability,
    input: {
      ...slideshowInput,
      sources: [{ assetId: sceneAsset, version: 0, role: "scene" }],
    },
    code: "INVALID_VERSION",
  },
  {
    name: "a fractional source version",
    capability: slideshowCapability,
    input: {
      ...slideshowInput,
      sources: [{ assetId: sceneAsset, version: 1.5, role: "scene" }],
    },
    code: "INVALID_VERSION",
  },
  {
    name: "an unknown role",
    capability: slideshowCapability,
    input: {
      ...slideshowInput,
      sources: [{ assetId: sceneAsset, version: 1, role: "narrator" }],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a repeated single-layer role",
    capability: slideshowCapability,
    input: {
      ...slideshowInput,
      sources: [
        { assetId: sceneAsset, version: 1, role: "scene" },
        { assetId: brandAsset, version: 1, role: "brand" },
        { assetId: secondSceneAsset, version: 1, role: "brand" },
      ],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "an audio role on a still",
    capability: wallOfTextCapability,
    input: {
      ...stillInput,
      sources: [
        { assetId: sceneAsset, version: 1, role: "scene" },
        { assetId: voiceoverAsset, version: 1, role: "voiceover" },
      ],
    },
    code: "INVALID_ROLE",
  },
  {
    name: "a malformed asset ID",
    capability: slideshowCapability,
    input: {
      ...slideshowInput,
      sources: [{ assetId: "not-an-asset", version: 1, role: "scene" }],
    },
    code: "INVALID_SOURCE",
  },
  {
    name: "too many visual sources",
    capability: slideshowCapability,
    input: { ...slideshowInput, sources: tooManyVisualSources },
    code: "INVALID_SOURCE",
  },
  {
    name: "a repeated asset",
    capability: slideshowCapability,
    input: {
      ...slideshowInput,
      sources: [
        { assetId: sceneAsset, version: 1, role: "scene" },
        { assetId: sceneAsset, version: 2, role: "overlay" },
      ],
    },
    code: "DUPLICATE_SOURCE",
  },
  {
    name: "duplicate source UUID in a different case",
    capability: slideshowCapability,
    input: {
      ...slideshowInput,
      sources: [
        {
          assetId: "abcdefab-0000-4000-8000-000000000001",
          version: 1,
          role: "scene",
        },
        {
          assetId: "ABCDEFAB-0000-4000-8000-000000000001",
          version: 2,
          role: "overlay",
        },
      ],
    },
    code: "DUPLICATE_SOURCE",
  },
  {
    name: "audio without a visual layer",
    capability: slideshowCapability,
    input: {
      ...slideshowInput,
      sources: [{ assetId: musicAsset, version: 1, role: "music" }],
    },
    code: "MISSING_LAYER",
  },
  {
    name: "a caption past the render duration",
    capability: slideshowCapability,
    input: {
      ...slideshowInput,
      sources: [{ assetId: sceneAsset, version: 1, role: "scene" }],
      captions: [{ startMs: 14_000, endMs: 15_001, text: "Late" }],
    },
    code: "INVALID_TIMING",
  },
  {
    name: "overlapping caption cues",
    capability: slideshowCapability,
    input: {
      ...slideshowInput,
      sources: [{ assetId: sceneAsset, version: 1, role: "scene" }],
      captions: [
        { startMs: 0, endMs: 6000, text: "First" },
        { startMs: 5000, endMs: 9000, text: "Second" },
      ],
    },
    code: "INVALID_TIMING",
  },
  {
    name: "a caption on a still",
    capability: wallOfTextCapability,
    input: {
      ...stillInput,
      captions: [{ startMs: 0, endMs: 1000, text: "Spoken" }],
    },
    code: "INVALID_TIMING",
  },
  {
    name: "blank caption text",
    capability: slideshowCapability,
    input: {
      ...slideshowInput,
      captions: [{ startMs: 0, endMs: 1000, text: "  " }],
    },
    code: "INVALID_CAPTION",
  },
  {
    name: "more caption cues than the bound allows",
    capability: slideshowCapability,
    input: {
      ...slideshowInput,
      sources: [{ assetId: sceneAsset, version: 1, role: "scene" }],
      captions: tooManyCaptions,
    },
    code: "INVALID_CAPTION",
  },
];

type CapabilityCase = { name: string; capability: RenderCapability };

const missingEffectCapabilities: readonly CapabilityCase[] = [
  {
    name: "a capability that does not approve the caption effect",
    capability: { ...slideshowCapability, effectIds: ["scene-transition"] },
  },
  {
    name: "a capability that approves no effects",
    capability: { ...slideshowCapability, effectIds: [] },
  },
];

// A misconfigured port may hand the contract values outside its own unions.
const invalidCapabilities: readonly CapabilityCase[] = [
  {
    name: "an unbounded output container",
    capability: { ...slideshowCapability, mime: "video/webm" as RenderMime },
  },
  {
    name: "an empty composition key",
    capability: { ...slideshowCapability, compositionKey: "  " },
  },
  {
    name: "an unapproved declared effect",
    capability: {
      ...slideshowCapability,
      effectIds: ["sparkles" as RenderEffectId],
    },
  },
];

describe("creative render contract request rejections", () => {
  it.each(rejections)("rejects $name before any work", async (entry) => {
    const effects = createEffectAdapter();
    const { port, resolvedCalls, composedCalls } = createRenderPort({
      capabilities: [entry.capability],
      effects: effects.adapter,
    });

    const rejected = await caught(render(entry.input, port));

    expect(rejected).toBeInstanceOf(RenderContractError);
    expect(rejected).toMatchObject({ code: entry.code });
    expect(resolvedCalls).toEqual([]);
    expect(composedCalls).toEqual([]);
    expect(effects.calls).toEqual([]);
  });

  it.each(missingEffectCapabilities)(
    "rejects $name without resolving",
    async (entry) => {
      const effects = createEffectAdapter();
      const { port, resolvedCalls, composedCalls } = createRenderPort({
        capabilities: [entry.capability],
        effects: effects.adapter,
      });

      const rejected = await caught(render(slideshowInput, port));

      expect(rejected).toMatchObject({ code: "MISSING_CAPABILITY" });
      expect(resolvedCalls).toEqual([]);
      expect(composedCalls).toEqual([]);
      expect(effects.calls).toEqual([]);
    },
  );

  it("rejects a required effect with no approved adapter bound", async () => {
    const { port, resolvedCalls, composedCalls } = createRenderPort({
      capabilities: [slideshowCapability],
    });

    const rejected = await caught(render(slideshowInput, port));

    expect(rejected).toMatchObject({ code: "MISSING_CAPABILITY" });
    expect(resolvedCalls).toEqual([]);
    expect(composedCalls).toEqual([]);
  });

  it.each(invalidCapabilities)(
    "rejects a capability declaring $name",
    async (entry) => {
      const effects = createEffectAdapter();
      const { port, resolvedCalls } = createRenderPort({
        capabilities: [entry.capability],
        effects: effects.adapter,
      });

      const rejected = await caught(render(slideshowInput, port));

      expect(rejected).toMatchObject({ code: "INVALID_CAPABILITY" });
      expect(resolvedCalls).toEqual([]);
    },
  );

  it("rejects two capabilities claiming one format", async () => {
    const duplicate = { ...slideshowCapability, compositionKey: "second" };
    const { port } = createRenderPort({
      capabilities: [slideshowCapability, duplicate],
    });

    const rejected = await caught(render(slideshowInput, port));

    expect(rejected).toMatchObject({ code: "INVALID_CAPABILITY" });
  });
});

type ResolveCase = {
  name: string;
  resolve: (source: RenderSource) => RenderResolvedSource;
  code: RenderContractErrorCode;
};

const resolveDrift: readonly ResolveCase[] = [
  {
    name: "another pinned version",
    resolve: (source) => ({
      ...source,
      version: source.version + 1,
      mime: "video/mp4",
      byteLength: 4096,
    }),
    code: "INVALID_VERSION",
  },
  {
    name: "another asset",
    resolve: (source) => ({
      ...source,
      assetId: brandAsset,
      mime: "video/mp4",
      byteLength: 4096,
    }),
    code: "UNRESOLVED_SOURCE",
  },
  {
    name: "another role",
    resolve: (source) => ({
      ...source,
      role: "overlay",
      mime: "video/mp4",
      byteLength: 4096,
    }),
    code: "INVALID_ROLE",
  },
  {
    name: "an incompatible container",
    resolve: (source) => ({
      ...source,
      mime: "audio/wav",
      byteLength: 4096,
    }),
    code: "UNRESOLVED_SOURCE",
  },
  {
    name: "an unmeasured source",
    resolve: (source) => ({
      ...source,
      mime: "video/mp4",
      byteLength: 0,
    }),
    code: "UNRESOLVED_SOURCE",
  },
];

type ComposeCase = { name: string; compose: () => RenderOutput };

const badOutputs: readonly ComposeCase[] = [
  {
    name: "an unexpected output container",
    compose: () => ({ bytes: new Uint8Array([1, 2, 3]), mime: "image/png" }),
  },
  {
    name: "no output bytes",
    compose: () => ({ bytes: new Uint8Array(0), mime: "video/mp4" }),
  },
];

describe("creative render contract port checks", () => {
  it.each(resolveDrift)("rejects $name", async (entry) => {
    const { port, composedCalls } = createRenderPort({
      capabilities: [slideshowCapability],
      effects: createEffectAdapter().adapter,
      resolve: entry.resolve,
    });

    const rejected = await caught(render(slideshowInput, port));

    expect(rejected).toBeInstanceOf(RenderContractError);
    expect(rejected).toMatchObject({ code: entry.code });
    expect(composedCalls).toEqual([]);
  });

  it.each([
    ["duration", "INVALID_TIMING"],
    ["composition", "INVALID_CAPABILITY"],
    ["revision", "UNRESOLVED_SOURCE"],
  ])("rejects an effect that changes the pinned %s", async (field, code) => {
    const effects = createEffectAdapter(approvedRenderEffects, (timeline) => {
      if (field === "duration") return { ...timeline, durationMs: 99000 };
      if (field === "composition")
        return { ...timeline, compositionKey: "other" };
      return {
        ...timeline,
        layers: timeline.layers.map((layer) =>
          layer.kind === "scene"
            ? {
                ...layer,
                source: { ...layer.source, version: layer.source.version + 1 },
              }
            : layer,
        ),
      };
    });
    const { port, composedCalls } = createRenderPort({
      capabilities: [slideshowCapability],
      effects: effects.adapter,
    });
    await expect(render(slideshowInput, port)).rejects.toMatchObject({ code });
    expect(composedCalls).toEqual([]);
  });

  const stacked: RenderInput = {
    ...slideshowInput,
    sources: [
      { assetId: sceneAsset, version: 1, role: "overlay" },
      { assetId: brandAsset, version: 1, role: "brand" },
    ],
  };

  it.each([
    { name: "a delayed start", start: 100, end: 8000, next: 8000 },
    { name: "an internal gap", start: 0, end: 7999, next: 8000 },
  ])(
    "rejects $name in visual coverage even with captions",
    async ({ start, end, next }) => {
      const effects = createEffectAdapter(
        approvedRenderEffects,
        (timeline) => ({
          ...timeline,
          layers: timeline.layers.map((layer, i) =>
            layer.kind === "caption"
              ? layer
              : {
                  ...layer,
                  timing:
                    i === 0
                      ? { startMs: start, endMs: end }
                      : { startMs: next, endMs: timeline.durationMs },
                },
          ),
        }),
      );
      const { port, composedCalls } = createRenderPort({
        capabilities: [slideshowCapability],
        effects: effects.adapter,
      });
      await expect(render(stacked, port)).rejects.toMatchObject({
        code: "INVALID_TIMING",
      });
      expect(composedCalls).toEqual([]);
    },
  );

  it("measures continuous visual coverage independently of stacking order", async () => {
    const effects = createEffectAdapter(approvedRenderEffects, (timeline) => ({
      ...timeline,
      layers: timeline.layers.map((layer, i) =>
        layer.kind === "caption"
          ? layer
          : {
              ...layer,
              timing:
                i === 0
                  ? { startMs: 7000, endMs: 15000 }
                  : { startMs: 0, endMs: 8000 },
            },
      ),
    }));
    const { port, composedCalls } = createRenderPort({
      capabilities: [slideshowCapability],
      effects: effects.adapter,
    });
    await render(stacked, port);
    expect(
      composedCalls[0].layers.map((layer) => layer.timing.startMs),
    ).toEqual([7000, 0, 0, 4000]);
  });

  it.each(["indexes", "stack"])(
    "rejects an adapter that swaps caption and visual %s",
    async (change) => {
      const effects = createEffectAdapter(approvedRenderEffects, (timeline) => {
        const [first, second, caption, last] = timeline.layers;
        const layers =
          change === "indexes"
            ? [{ ...first, layer: 2 }, second, { ...caption, layer: 0 }, last]
            : [{ ...caption, layer: 0 }, first, second, last].map(
                (item, layer) => ({ ...item, layer }),
              );
        return { ...timeline, layers };
      });
      const { port, composedCalls } = createRenderPort({
        capabilities: [slideshowCapability],
        effects: effects.adapter,
      });
      await expect(render(slideshowInput, port)).rejects.toMatchObject({
        code: "INVALID_TIMING",
      });
      expect(effects.calls).toHaveLength(1);
      expect(composedCalls).toEqual([]);
    },
  );

  it("rejects an adapter that breaks layer bounds", async () => {
    const effects = createEffectAdapter(approvedRenderEffects, (timeline) => {
      const layers = timeline.layers.map((layer) => ({
        ...layer,
        timing: { startMs: layer.timing.startMs, endMs: 15_001 },
      }));
      return { ...timeline, layers };
    });
    const { port, composedCalls } = createRenderPort({
      capabilities: [slideshowCapability],
      effects: effects.adapter,
    });

    const rejected = await caught(render(slideshowInput, port));

    expect(rejected).toMatchObject({ code: "INVALID_TIMING" });
    expect(composedCalls).toEqual([]);
  });

  it.each(badOutputs)("rejects $name from the port", async (entry) => {
    const { port, composedCalls } = createRenderPort({
      capabilities: [slideshowCapability],
      effects: createEffectAdapter().adapter,
      compose: entry.compose,
    });

    const rejected = await caught(render(slideshowInput, port));

    expect(rejected).toMatchObject({ code: "INVALID_OUTPUT" });
    expect(composedCalls).toHaveLength(1);
  });
});
