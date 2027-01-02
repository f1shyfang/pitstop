import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { formats } from "@/components/fastlane/data";
import {
  type RenderCapability,
  RenderContractError,
  type RenderContractErrorCode,
  type RenderEffectAdapter,
  type RenderEffectId,
  type RenderInput,
  type RenderPort,
  type RenderResolvedSource,
  type RenderSource,
  type RenderSourceInput,
  type RenderSourceMime,
  type RenderSourceRole,
  type RenderTimeline,
  renderLimits,
  renderSourceRoles,
} from "../../domain/render-contract";
import { createLocalRenderPort, type LocalRenderSource } from "./compositor";
import {
  type DialogueDirection,
  type DialogueFormatKey,
  type DialogueLine,
  dialogueCapability,
  dialoguePresets,
  formatKeys,
  renderFormat,
} from "./dialogue";

const assets = {
  scene: "10000000-0000-4000-8000-000000000001",
  secondScene: "20000000-0000-4000-8000-000000000002",
  thirdScene: "30000000-0000-4000-8000-000000000003",
  overlay: "40000000-0000-4000-8000-000000000004",
  alternateOverlay: "40000000-0000-4000-8000-000000000014",
  voice: "50000000-0000-4000-8000-000000000005",
  music: "60000000-0000-4000-8000-000000000006",
};

const prompt = "A subject talks straight to camera.";
const rawPrompt = `  ${prompt}  `;

/**
 * A controlled fixture per slug: the roles the preset requires, pinned in a
 * mixed order so the contract, not this module, owns composition order.
 */
function fixture(key: DialogueFormatKey) {
  const preset = dialoguePresets[key];
  const durationMs = Math.max(preset.durationMs.min, 4_000);
  const sceneIds = [assets.scene, assets.secondScene, assets.thirdScene];
  const overlayIds = [assets.overlay, assets.alternateOverlay];
  const sceneCount = preset.roles.scenes.max;
  const overlayCount = preset.roles.overlays.max;
  const music: RenderSourceInput[] =
    preset.roles.music === "forbidden"
      ? []
      : [{ assetId: assets.music, version: 3, role: "music" }];
  const sources: RenderSourceInput[] = [
    ...music,
    ...overlayIds.slice(0, overlayCount).map((assetId) => ({
      assetId,
      version: 2,
      role: "overlay",
    })),
    { assetId: assets.voice, version: 5, role: "voiceover" },
    ...sceneIds.slice(0, sceneCount).map((assetId, index) => ({
      assetId,
      version: index + 1,
      role: "scene",
    })),
  ];
  const count = Math.min(preset.cues.max, Math.max(preset.cues.min, 3));
  const lines: DialogueLine[] = Array.from({ length: count }, (_, index) => ({
    speaker: preset.subjectSpeaks && index % 2 === 0 ? "subject" : "narrator",
    startMs: Math.floor((index * durationMs) / count),
    endMs: Math.floor(((index + 1) * durationMs) / count),
    text: `Cue ${index + 1}`,
  }));
  const input: RenderInput = {
    formatKey: key,
    prompt: rawPrompt,
    durationMs,
    sources,
    captions: [],
  };
  const direction: DialogueDirection = {
    subjectAssetId: assets.scene,
    voiceAssetId: assets.voice,
    lines,
  };
  return { input, direction, durationMs, lines, sources, preset };
}

type EffectCall = { effectId: RenderEffectId; timeline: RenderTimeline };

type Recorded = {
  resolved: RenderSource[];
  composed: RenderTimeline[];
  effects: EffectCall[];
};

function recordingPort(options: {
  capabilities: readonly RenderCapability[];
  resolve?: (source: RenderSource) => RenderResolvedSource;
  effectIds?: readonly RenderEffectId[];
}) {
  const recorded: Recorded = { resolved: [], composed: [], effects: [] };
  const effects: RenderEffectAdapter = {
    effectIds: options.effectIds ?? ["caption-overlay", "scene-transition"],
    async apply({ effectId, timeline }) {
      recorded.effects.push({ effectId, timeline });
      return timeline;
    },
  };
  const port: RenderPort = {
    capabilities: () => options.capabilities,
    async resolve(source) {
      recorded.resolved.push(source);
      if (options.resolve) return options.resolve(source);
      const mime: RenderSourceMime =
        renderSourceRoles[source.role] === "audio" ? "audio/mpeg" : "video/mp4";
      return { ...source, mime, byteLength: 4096 };
    },
    async compose(timeline) {
      recorded.composed.push(timeline);
      const bytes = new Uint8Array([timeline.layers.length, 1]);
      return { bytes, mime: timeline.mime };
    },
    effects,
  };
  return { port, recorded };
}

/** Renders a request through a recording port and keeps what it did. */
function attempt(
  input: RenderInput,
  direction: DialogueDirection,
  capabilities: readonly RenderCapability[] = [
    dialogueCapability(input.formatKey as DialogueFormatKey),
  ],
) {
  const { port, recorded } = recordingPort({ capabilities });
  return { output: renderFormat(input, port, direction), recorded };
}

async function rejection(
  label: string,
  output: Promise<unknown>,
  code: RenderContractErrorCode,
) {
  await expect(output, label).rejects.toMatchObject({ code });
}

function expectNoWork(recorded: Recorded, label: string) {
  expect(recorded, label).toEqual({ resolved: [], composed: [], effects: [] });
}

function withRole(input: RenderInput, source: RenderSourceInput) {
  return { ...input, sources: [...input.sources, source] };
}

function withoutRole(input: RenderInput, role: string) {
  const sources = input.sources.filter((entry) => entry.role !== role);
  return { ...input, sources };
}

function withDuration(input: RenderInput, durationMs: number) {
  return { ...input, durationMs };
}

function withDirection(
  direction: DialogueDirection,
  patch: Partial<DialogueDirection>,
): DialogueDirection {
  return { ...direction, ...patch };
}

function cue(
  speaker: string,
  startMs: number,
  endMs: number,
  text = "Line",
): DialogueLine {
  return { speaker, startMs, endMs, text };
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

function localImage(id: number, color: string) {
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

function localTone(id: number, hz: number) {
  const wav = ffmpeg([
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=${hz}:sample_rate=48000:duration=2`,
    "-f",
    "wav",
  ]);
  // A pipe is not seekable; finalize both RIFF chunk lengths for decoding.
  const data = wav.indexOf("data") + 4;
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(wav.length - data - 4, data);
  return localSource(id, "voiceover", "audio/wav", wav);
}

function pin(sources: readonly LocalRenderSource[]): RenderSourceInput[] {
  return sources.map(({ assetId, version, role }) => ({
    assetId,
    version,
    role,
  }));
}

function frames(bytes: Uint8Array) {
  const args = [
    "-i",
    "pipe:0",
    "-vf",
    "scale=8:8",
    "-pix_fmt",
    "rgb24",
    "-f",
    "rawvideo",
  ];
  return ffmpeg(args, bytes);
}

function pixel(rgb: Buffer, frame: number) {
  const offset = (frame * 64 + 36) * 3;
  return Array.from(rgb.subarray(offset, offset + 3)).map((channel) =>
    channel > 180 ? 255 : channel < 50 ? 0 : channel,
  );
}

function captionBandLit(bytes: Uint8Array, frame: number) {
  const args = [
    "-i",
    "pipe:0",
    "-vf",
    "crop=720:120:0:1160",
    "-frames:v",
    String(frame + 1),
    "-pix_fmt",
    "gray",
    "-f",
    "rawvideo",
  ];
  const gray = ffmpeg(args, bytes);
  const band = gray.subarray(frame * 720 * 120, (frame + 1) * 720 * 120);
  return band.some((value) => value > 180);
}

function audioPeak(bytes: Uint8Array) {
  const args = [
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
  ];
  const pcm = ffmpeg(args, bytes);
  let peak = 0;
  for (let index = 0; index < pcm.length / 4; index += 1) {
    peak = Math.max(peak, Math.abs(pcm.readFloatLE(4 * index)));
  }
  return peak;
}

describe("dialogue render formats", () => {
  it("pairs each slug with its catalog style, motion and audio", () => {
    expect(formatKeys).toEqual([
      "talking-objects",
      "talking-animals",
      "talking-puppet",
      "skeleton",
    ]);
    expect(
      formatKeys.map((key) => {
        const preset = dialoguePresets[key];
        return {
          style: preset.subjectStyle,
          motion: preset.motion,
          composition: preset.compositionKey,
          music: preset.roles.music,
          subjectSpeaks: preset.subjectSpeaks,
        };
      }),
    ).toEqual([
      {
        style: "object",
        motion: "locked-off",
        composition: "talking-objects:object-monologue",
        music: "optional",
        subjectSpeaks: true,
      },
      {
        style: "animal",
        motion: "walk-and-talk",
        composition: "talking-animals:day-in-life",
        music: "optional",
        subjectSpeaks: true,
      },
      {
        style: "puppet",
        motion: "marionette-stride",
        composition: "talking-puppet:errand-monologue",
        music: "required",
        subjectSpeaks: true,
      },
      {
        style: "skeleton",
        motion: "diagram-pan",
        composition: "skeleton:lesson-narration",
        music: "forbidden",
        subjectSpeaks: false,
      },
    ]);
    // A held subject shot cannot cut; only the animal is cut with its day.
    const sceneCeilings = formatKeys.map(
      (key) => dialoguePresets[key].roles.scenes.max,
    );
    expect(sceneCeilings).toEqual([1, 3, 1, 1]);
    const compositions = formatKeys.map(
      (key) => dialoguePresets[key].compositionKey,
    );
    expect(new Set(compositions).size).toBe(formatKeys.length);
    // Each slug is a real catalog format that renders from pinned sources, so
    // none of them may demand an upload of its own.
    const catalog = new Map(formats.map((format) => [format.slug, format]));
    for (const key of formatKeys) {
      expect(catalog.get(key), `catalog entry for ${key}`).toBeDefined();
      expect(catalog.get(key)?.needs, `${key} uploads`).toBeUndefined();
    }
  });

  for (const key of formatKeys) {
    it(`${key} composes its cues and voice`, async () => {
      const plan = fixture(key);
      const { output, recorded } = attempt(plan.input, plan.direction);
      const result = await output;

      expect(result.mime).toBe("video/mp4");
      expect(result.bytes.byteLength).toBeGreaterThan(0);
      const [timeline] = recorded.composed;
      expect(timeline.formatKey).toBe(key);
      expect(timeline.compositionKey).toBe(plan.preset.compositionKey);
      expect(timeline.mime).toBe("video/mp4");
      expect(timeline.prompt).toBe(prompt);
      expect(timeline.durationMs).toBe(plan.durationMs);

      const sceneCount = plan.preset.roles.scenes.max;
      const overlayCount = plan.preset.roles.overlays.max;
      const roles = timeline.layers.map((layer) =>
        layer.kind === "caption" ? "caption" : layer.source.role,
      );
      expect(roles).toEqual([
        ...Array.from({ length: sceneCount }, () => "scene"),
        ...Array.from({ length: overlayCount }, () => "overlay"),
        ...plan.lines.map(() => "caption"),
      ]);
      const indexes = timeline.layers.map(({ layer }) => layer);
      expect(indexes).toEqual(roles.map((_, index) => index));

      const scenes = timeline.layers.slice(0, sceneCount);
      const slices = Array.from({ length: sceneCount }, (_, index) => ({
        startMs: Math.floor((index * plan.durationMs) / sceneCount),
        endMs: Math.floor(((index + 1) * plan.durationMs) / sceneCount),
      }));
      expect(scenes.map(({ timing }) => timing)).toEqual(slices);

      const overlays = timeline.layers.slice(
        sceneCount,
        sceneCount + overlayCount,
      );
      const overlayRoles = overlays.map((layer) =>
        layer.kind === "scene" ? layer.source.role : "",
      );
      expect(overlayRoles).toEqual(
        Array.from({ length: overlayCount }, () => "overlay"),
      );
      expect(overlays.map(({ timing }) => timing)).toEqual(
        Array.from({ length: overlayCount }, () => ({
          startMs: 0,
          endMs: plan.durationMs,
        })),
      );

      const captions = timeline.layers.slice(sceneCount + overlayCount);
      const texts = captions.map((layer) =>
        layer.kind === "caption" ? layer.text : "",
      );
      expect(texts).toEqual(plan.lines.map(({ text }) => text));
      const timings = captions.map(({ timing }) => timing);
      expect(timings).toEqual(
        plan.lines.map(({ startMs, endMs }) => ({ startMs, endMs })),
      );

      const audioRoles = plan.sources.flatMap(({ role }) =>
        role === "music" || role === "voiceover" ? [role] : [],
      );
      const audio = timeline.audio.map(({ track, gainDb, source }) => ({
        track,
        role: source.role,
        gainDb,
      }));
      expect(audio).toEqual(
        audioRoles.map((role, index) => ({
          track: index,
          role,
          gainDb: role === "music" ? -12 : 0,
        })),
      );

      const resolved = plan.sources.map(({ assetId, version, role }) => ({
        assetId,
        version,
        role: role as RenderSourceRole,
      }));
      expect(recorded.resolved).toEqual(resolved);
      const applied = recorded.effects.map(({ effectId }) => effectId);
      const expectedEffects =
        sceneCount > 1
          ? ["caption-overlay", "scene-transition"]
          : ["caption-overlay"];
      expect(applied).toEqual(expectedEffects);
      expect(recorded.composed).toHaveLength(1);
    });
  }

  it("rejects a speaker no pinned source is mapped to", async () => {
    const plan = fixture("talking-objects");
    const unmapped = withDirection(plan.direction, {
      lines: plan.direction.lines.map((line, index) =>
        index === 1 ? { ...line, speaker: "bystander" } : line,
      ),
    });

    const { output, recorded } = attempt(plan.input, unmapped);
    const error = await output.catch((thrown) => thrown);

    expect(error).toBeInstanceOf(RenderContractError);
    expect(error).toMatchObject({ code: "INVALID_CAPTION" });
    expect(String(error)).toContain("bystander");
    expectNoWork(recorded, "unmapped speaker");
  });

  it("rejects roles, durations and capabilities the style denies", async () => {
    const objects = fixture("talking-objects");
    const skeleton = fixture("skeleton");
    const puppet = fixture("talking-puppet");
    const voice: RenderSourceInput = {
      assetId: assets.overlay,
      version: 1,
      role: "voiceover",
    };
    const scene: RenderSourceInput = {
      assetId: assets.secondScene,
      version: 1,
      role: "scene",
    };
    const callout: RenderSourceInput = {
      assetId: assets.thirdScene,
      version: 1,
      role: "overlay",
    };
    const music: RenderSourceInput = {
      assetId: assets.music,
      version: 1,
      role: "music",
    };
    const speaker: RenderSourceInput = {
      assetId: assets.overlay,
      version: 1,
      role: "speaker",
    };
    const unpinned = "90000000-0000-4000-8000-000000000009";
    const cases: {
      label: string;
      input: RenderInput;
      direction: DialogueDirection;
      capabilities?: readonly RenderCapability[];
      code: RenderContractErrorCode;
    }[] = [
      {
        label: "missing voiceover",
        input: withoutRole(objects.input, "voiceover"),
        direction: objects.direction,
        code: "INVALID_ROLE",
      },
      {
        label: "two voiceover tracks",
        input: withRole(objects.input, voice),
        direction: objects.direction,
        code: "INVALID_ROLE",
      },
      {
        label: "second scene on a held shot",
        input: withRole(objects.input, scene),
        direction: objects.direction,
        code: "INVALID_ROLE",
      },
      {
        label: "a callout on a held shot",
        input: withRole(objects.input, callout),
        direction: objects.direction,
        code: "INVALID_ROLE",
      },
      {
        label: "no subject scene",
        input: withoutRole(objects.input, "scene"),
        direction: objects.direction,
        code: "INVALID_ROLE",
      },
      {
        label: "unapproved source role",
        input: withRole(objects.input, speaker),
        direction: objects.direction,
        code: "INVALID_ROLE",
      },
      {
        label: "music over a narration",
        input: withRole(skeleton.input, music),
        direction: skeleton.direction,
        code: "INVALID_ROLE",
      },
      {
        label: "puppet errand without its bed",
        input: withoutRole(puppet.input, "music"),
        direction: puppet.direction,
        code: "INVALID_ROLE",
      },
      {
        label: "three diagram callouts",
        input: withRole(skeleton.input, callout),
        direction: skeleton.direction,
        code: "INVALID_ROLE",
      },
      {
        label: "duration below the style window",
        input: withDuration(objects.input, 1_000),
        direction: objects.direction,
        code: "INVALID_DURATION",
      },
      {
        label: "duration above the style window",
        input: withDuration(objects.input, 20_001),
        direction: objects.direction,
        code: "INVALID_DURATION",
      },
      {
        label: "a fractional duration",
        input: withDuration(objects.input, 4_000.5),
        direction: objects.direction,
        code: "INVALID_DURATION",
      },
      {
        label: "subject pinned by another role",
        input: objects.input,
        direction: withDirection(objects.direction, {
          subjectAssetId: assets.voice,
        }),
        code: "INVALID_ROLE",
      },
      {
        label: "voice pinned by another role",
        input: objects.input,
        direction: withDirection(objects.direction, {
          voiceAssetId: assets.scene,
        }),
        code: "INVALID_ROLE",
      },
      {
        label: "subject that is not pinned",
        input: objects.input,
        direction: withDirection(objects.direction, {
          subjectAssetId: unpinned,
        }),
        code: "INVALID_SOURCE",
      },
      {
        label: "foreign slug",
        input: { ...objects.input, formatKey: "lego" },
        direction: objects.direction,
        capabilities: [dialogueCapability("talking-objects")],
        code: "UNSUPPORTED_FORMAT",
      },
      {
        label: "composition the style does not pin",
        input: objects.input,
        direction: objects.direction,
        capabilities: [
          {
            ...dialogueCapability("talking-objects"),
            compositionKey: "skeleton:lesson-narration",
          },
        ],
        code: "INVALID_CAPABILITY",
      },
      {
        label: "still capability for a dialogue slug",
        input: objects.input,
        direction: objects.direction,
        capabilities: [
          { ...dialogueCapability("talking-objects"), mime: "image/png" },
        ],
        code: "INVALID_CAPABILITY",
      },
      {
        label: "two capabilities for one slug",
        input: objects.input,
        direction: objects.direction,
        capabilities: [
          dialogueCapability("talking-objects"),
          dialogueCapability("talking-objects"),
        ],
        code: "INVALID_CAPABILITY",
      },
      {
        label: "port without the slug",
        input: objects.input,
        direction: objects.direction,
        capabilities: [dialogueCapability("skeleton")],
        code: "UNSUPPORTED_FORMAT",
      },
    ];

    for (const { label, input, direction, capabilities, code } of cases) {
      const { output, recorded } = attempt(input, direction, capabilities);
      await rejection(label, output, code);
      expectNoWork(recorded, label);
    }
  });

  it("rejects cue tracks that do not tile the duration", async () => {
    const objects = fixture("talking-objects");
    const skeleton = fixture("skeleton");
    const missing = undefined as unknown as DialogueDirection;
    const noLines = undefined as unknown as DialogueDirection["lines"];
    const cases: {
      label: string;
      input: RenderInput;
      direction: DialogueDirection;
      code: RenderContractErrorCode;
    }[] = [
      {
        label: "cues that open late",
        input: objects.input,
        direction: withDirection(objects.direction, {
          lines: [
            cue("subject", 200, 1_333, "One"),
            cue("narrator", 1_333, 2_666, "Two"),
            cue("subject", 2_666, 4_000, "Three"),
          ],
        }),
        code: "INVALID_TIMING",
      },
      {
        label: "a gap between cues",
        input: objects.input,
        direction: withDirection(objects.direction, {
          lines: [
            cue("subject", 0, 1_333, "One"),
            cue("narrator", 1_433, 2_666, "Two"),
            cue("subject", 2_666, 4_000, "Three"),
          ],
        }),
        code: "INVALID_TIMING",
      },
      {
        label: "overlapping cues",
        input: objects.input,
        direction: withDirection(objects.direction, {
          lines: [
            cue("subject", 0, 1_333, "One"),
            cue("narrator", 1_233, 2_666, "Two"),
            cue("subject", 2_666, 4_000, "Three"),
          ],
        }),
        code: "INVALID_TIMING",
      },
      {
        label: "cues that stop early",
        input: objects.input,
        direction: withDirection(objects.direction, {
          lines: [
            cue("subject", 0, 1_333, "One"),
            cue("narrator", 1_333, 2_666, "Two"),
            cue("subject", 2_666, 3_900, "Three"),
          ],
        }),
        code: "INVALID_TIMING",
      },
      {
        label: "fractional cue timing",
        input: objects.input,
        direction: withDirection(objects.direction, {
          lines: [
            cue("subject", 0.5, 1_333, "One"),
            cue("narrator", 1_333, 2_666, "Two"),
            cue("subject", 2_666, 4_000, "Three"),
          ],
        }),
        code: "INVALID_TIMING",
      },
      {
        label: "a cue shorter than the style allows",
        input: objects.input,
        direction: withDirection(objects.direction, {
          lines: [
            cue("subject", 0, 100, "One"),
            cue("narrator", 100, 2_000, "Two"),
            cue("subject", 2_000, 4_000, "Three"),
          ],
        }),
        code: "INVALID_CAPTION",
      },
      {
        label: "too few cues for a lesson",
        input: skeleton.input,
        direction: withDirection(skeleton.direction, {
          lines: [
            cue("narrator", 0, 2_500, "One"),
            cue("narrator", 2_500, 5_000, "Two"),
          ],
        }),
        code: "INVALID_CAPTION",
      },
      {
        label: "too many cues for a monologue",
        input: objects.input,
        direction: withDirection(objects.direction, {
          lines: Array.from({ length: 7 }, () => cue("subject", 0, 4_000)),
        }),
        code: "INVALID_CAPTION",
      },
      {
        label: "a silent subject",
        input: objects.input,
        direction: withDirection(objects.direction, {
          lines: [
            cue("narrator", 0, 1_333, "One"),
            cue("narrator", 1_333, 2_666, "Two"),
            cue("narrator", 2_666, 4_000, "Three"),
          ],
        }),
        code: "INVALID_CAPTION",
      },
      {
        label: "blank cue text",
        input: objects.input,
        direction: withDirection(objects.direction, {
          lines: [
            cue("subject", 0, 1_333, "One"),
            cue("narrator", 1_333, 2_666, "   "),
            cue("subject", 2_666, 4_000, "Three"),
          ],
        }),
        code: "INVALID_CAPTION",
      },
      {
        label: "cues supplied without a speaker",
        input: {
          ...objects.input,
          captions: [{ startMs: 0, endMs: 500, text: "One" }],
        },
        direction: objects.direction,
        code: "INVALID_CAPTION",
      },
      {
        label: "no direction at all",
        input: objects.input,
        direction: missing,
        code: "INVALID_SOURCE",
      },
      {
        label: "lines that are not a list",
        input: objects.input,
        direction: withDirection(objects.direction, { lines: noLines }),
        code: "INVALID_CAPTION",
      },
    ];

    for (const { label, input, direction, code } of cases) {
      const { output, recorded } = attempt(input, direction);
      await rejection(label, output, code);
      expectNoWork(recorded, label);
    }
  });

  it("carries a cue at the caption bound and stops one character past it", async () => {
    const plan = fixture("talking-objects");
    const longest = "x".repeat(renderLimits.maxCaptionChars);
    const lines = (text: string): DialogueLine[] => [
      cue("subject", 0, 1_333, "One"),
      cue("narrator", 1_333, 2_666, text),
      cue("subject", 2_666, 4_000, "Three"),
    ];

    const accepted = attempt(
      plan.input,
      withDirection(plan.direction, { lines: lines(longest) }),
    );
    await accepted.output;
    const [timeline] = accepted.recorded.composed;
    expect(
      timeline.layers.flatMap((layer) =>
        layer.kind === "caption" ? [layer.text] : [],
      ),
    ).toEqual(["One", longest, "Three"]);

    const overlong = attempt(
      plan.input,
      withDirection(plan.direction, { lines: lines(`${longest}x`) }),
    );
    await rejection("overlong cue", overlong.output, "INVALID_CAPTION");
    expectNoWork(overlong.recorded, "overlong cue");
  });

  it("composes a monologue without its optional music bed", async () => {
    const plan = fixture("talking-objects");
    const { output, recorded } = attempt(
      withoutRole(plan.input, "music"),
      plan.direction,
    );
    await output;

    const [timeline] = recorded.composed;
    expect(
      timeline.layers.map((layer) =>
        layer.kind === "caption" ? layer.kind : layer.source.role,
      ),
    ).toEqual(["scene", "caption", "caption", "caption"]);
    expect(timeline.audio).toHaveLength(1);
    expect(timeline.audio[0].source.role).toBe("voiceover");
    expect(timeline.audio[0].gainDb).toBe(0);
  });

  it("rejects a stale subject pin after resolving the tracks ahead of it", async () => {
    const plan = fixture("talking-animals");
    const { port, recorded } = recordingPort({
      capabilities: [dialogueCapability("talking-animals")],
      resolve: (source) =>
        source.role === "scene"
          ? {
              ...source,
              version: source.version + 1,
              mime: "video/mp4",
              byteLength: 4096,
            }
          : {
              ...source,
              mime:
                renderSourceRoles[source.role] === "audio"
                  ? "audio/mpeg"
                  : "video/mp4",
              byteLength: 4096,
            },
    });

    const output = renderFormat(plan.input, port, plan.direction);
    await rejection("stale subject", output, "INVALID_VERSION");

    expect(recorded.resolved.map(({ role }) => role)).toEqual([
      "music",
      "voiceover",
      "scene",
    ]);
    expect(recorded.effects).toEqual([]);
    expect(recorded.composed).toEqual([]);
  });

  it("keeps the cues and pins it validated when the caller mutates its request", async () => {
    const plan = fixture("talking-puppet");
    const lines = plan.direction.lines.map((line) => ({ ...line }));
    const sources = [...plan.input.sources];
    const { output, recorded } = attempt(
      { ...plan.input, sources },
      withDirection(plan.direction, { lines }),
    );

    lines.splice(0, lines.length, cue("bystander", 0, 1, "Replaced"));
    sources.splice(0, sources.length);

    await output;
    const [timeline] = recorded.composed;
    expect(timeline.durationMs).toBe(plan.durationMs);
    expect(
      timeline.layers.flatMap((layer) =>
        layer.kind === "caption" ? [layer.text] : [],
      ),
    ).toEqual(plan.lines.map(({ text }) => text));
    expect(recorded.resolved).toHaveLength(plan.input.sources.length);
  });

  it("rejects a pin whose version, role or container drifted", async () => {
    const plan = fixture("talking-animals");
    const cases: [
      label: string,
      resolve: (source: RenderSource) => RenderResolvedSource,
      code: RenderContractErrorCode,
    ][] = [
      [
        "stale version",
        (source) => ({
          ...source,
          version: source.version + 1,
          mime: "video/mp4",
          byteLength: 4096,
        }),
        "INVALID_VERSION",
      ],
      [
        "re-roled pin",
        (source) => ({
          ...source,
          role: "brand",
          mime: "video/mp4",
          byteLength: 4096,
        }),
        "INVALID_ROLE",
      ],
      [
        "container that does not fit the role",
        (source) => ({
          ...source,
          mime:
            renderSourceRoles[source.role] === "audio"
              ? "video/mp4"
              : "audio/mpeg",
          byteLength: 4096,
        }),
        "UNRESOLVED_SOURCE",
      ],
    ];

    for (const [label, resolve, code] of cases) {
      const { port, recorded } = recordingPort({
        capabilities: [dialogueCapability("talking-animals")],
        resolve,
      });
      const output = renderFormat(plan.input, port, plan.direction);
      await rejection(label, output, code);
      expect(recorded.resolved, label).toHaveLength(1);
      expect(recorded.effects, label).toEqual([]);
      expect(recorded.composed, label).toEqual([]);
    }
  });

  it("does not bypass the effect approvals a port has not bound", async () => {
    const plan = fixture("talking-animals");
    const undeclared = recordingPort({
      capabilities: [
        { ...dialogueCapability("talking-animals"), effectIds: undefined },
      ],
    });
    const first = renderFormat(plan.input, undeclared.port, plan.direction);
    await rejection("undeclared", first, "MISSING_CAPABILITY");
    expect(undeclared.recorded.resolved).toEqual([]);

    const unadapted = recordingPort({
      capabilities: [dialogueCapability("talking-animals")],
      effectIds: ["caption-overlay"],
    });
    const second = renderFormat(plan.input, unadapted.port, plan.direction);
    await rejection("unadapted", second, "MISSING_CAPABILITY");
    expect(unadapted.recorded.resolved).toEqual([]);
    expect(unadapted.recorded.composed).toEqual([]);
  });

  it("decodes a local skeleton sample with narration and cues", async () => {
    const subject = localImage(1, "black");
    const voice = localTone(2, 440);
    const sources = [subject, voice];
    const direction: DialogueDirection = {
      subjectAssetId: subject.assetId,
      voiceAssetId: voice.assetId,
      lines: [
        cue("narrator", 0, 1_600, "The spine stacks."),
        cue("narrator", 1_600, 3_400, "Bones protect."),
        cue("narrator", 3_400, 5_000, "Joints move."),
      ],
    };
    const port = createLocalRenderPort({
      capabilities: [dialogueCapability("skeleton")],
      sources,
      effects: {
        effectIds: ["caption-overlay"],
        async apply({ timeline }) {
          return timeline;
        },
      },
    });

    const output = await renderFormat(
      {
        formatKey: "skeleton",
        prompt: "An educational skeleton lesson.",
        durationMs: 5_000,
        sources: pin(sources),
        captions: [],
      },
      port,
      direction,
    );

    expect(output.mime).toBe("video/mp4");
    expect(Buffer.from(output.bytes.subarray(4, 8)).toString()).toBe("ftyp");
    const rgb = frames(output.bytes);
    expect(rgb.length / (64 * 3)).toBeGreaterThanOrEqual(150);
    expect(pixel(rgb, 10)).toEqual([0, 0, 0]);
    expect(captionBandLit(output.bytes, 10)).toBe(true);
    expect(audioPeak(output.bytes)).toBeGreaterThan(0.05);
  }, 30_000);

  it("decodes a local talking-animals sample cut through its day", async () => {
    const red = localImage(1, "red");
    const blue = localImage(2, "blue");
    const lime = localImage(3, "lime");
    const voice = localTone(4, 500);
    const sources = [red, blue, lime, voice];
    const direction: DialogueDirection = {
      subjectAssetId: red.assetId,
      voiceAssetId: voice.assetId,
      lines: [
        cue("subject", 0, 1_500, "Kettle first."),
        cue("narrator", 1_500, 3_000, "Then the commute."),
      ],
    };
    const port = createLocalRenderPort({
      capabilities: [dialogueCapability("talking-animals")],
      sources,
      effects: {
        effectIds: ["caption-overlay", "scene-transition"],
        async apply({ timeline }) {
          return timeline;
        },
      },
    });

    const output = await renderFormat(
      {
        formatKey: "talking-animals",
        prompt: "An animal lives an ordinary day.",
        durationMs: 3_000,
        sources: pin(sources),
        captions: [],
      },
      port,
      direction,
    );

    const rgb = frames(output.bytes);
    expect(rgb.length / (64 * 3)).toBeGreaterThanOrEqual(90);
    const samples = [15, 45, 75].map((frame) => pixel(rgb, frame));
    expect(samples).toEqual([
      [255, 0, 0],
      [0, 0, 255],
      [0, 255, 0],
    ]);
    expect(captionBandLit(output.bytes, 5)).toBe(true);
    expect(audioPeak(output.bytes)).toBeGreaterThan(0.05);
  }, 30_000);
});
