import "server-only";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  inspectMediaBytes,
  type MediaInspection,
} from "../../application/media-service";
import {
  type RenderCapability,
  RenderContractError,
  type RenderEffectAdapter,
  type RenderPort,
  type RenderResolvedSource,
  type RenderScene,
  type RenderSource,
  type RenderSourceMime,
  type RenderTimeline,
  type RenderTiming,
  renderLimits,
  renderSourceRoles,
} from "../../domain/render-contract";

const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const MAX_OUTPUT = 64 * 1024;
const PROCESS_TIMEOUT_MS = 15_000;

export type LocalRenderSource = RenderResolvedSource & {
  readonly bytes: Uint8Array;
};

const formats: Record<RenderSourceMime, [demuxer: string, codecs: string]> = {
  "image/png": ["png_pipe", "png"],
  "image/jpeg": ["jpeg_pipe", "mjpeg"],
  "image/webp": ["webp_pipe", "webp"],
  "video/mp4": [
    "mov",
    "h264,hevc,mpeg4,mjpeg,aac,mp3,mp3float,alac,ac3,opus,vorbis",
  ],
  "audio/mpeg": ["mp3", "mp3,mp3float"],
  "audio/wav": ["wav", "pcm_s16le,pcm_s24le,pcm_f32le"],
};

// Force the same local demuxer and decoder limits for inspection and composition.
function inputOptions(mime: RenderSourceMime) {
  const [format, codecs] = formats[mime];
  return [
    "-threads",
    "1",
    "-max_pixels",
    "40000000",
    "-protocol_whitelist",
    "file",
    "-codec_whitelist",
    codecs,
    "-f",
    format,
  ];
}

function inspectStreams(
  stdout: string,
  mime: RenderSourceMime,
): MediaInspection {
  const { streams, format } = JSON.parse(stdout) as {
    streams: { codec_type: string; width?: number; height?: number }[];
    format: { duration?: string };
  };
  const durationMs = Math.round(Number(format.duration) * 1000);
  if (mime.startsWith("audio/")) {
    if (streams.length !== 1 || streams[0].codec_type !== "audio")
      invalidSource();
    return { kind: "audio", mime, durationMs };
  }
  const visuals = streams.filter((stream) => stream.codec_type === "video");
  if (
    visuals.length !== 1 ||
    streams.some(
      (stream) =>
        stream.codec_type !== "video" && stream.codec_type !== "audio",
    )
  )
    invalidSource();
  const { width, height } = visuals[0];
  if (mime === "video/mp4")
    return { kind: "video", mime, width, height, durationMs };
  return { kind: "image", mime, width, height };
}

const maxAudioTracks = 2;
const fps = 30;
const runFile = promisify(execFile);

function invalidSource(): never {
  throw new RenderContractError(
    "UNRESOLVED_SOURCE",
    "Invalid local render source.",
  );
}

function sourceKey(assetId: string) {
  if (typeof assetId !== "string") invalidSource();
  return assetId.toLowerCase();
}

// Own a bounded snapshot. Neither the timeline nor the effect adapter sees bytes.
function snapshot(sources: readonly LocalRenderSource[]) {
  const pins = new Map<string, LocalRenderSource>();
  let total = 0;
  if (sources.length > renderLimits.maxVisualSources + maxAudioTracks)
    invalidSource();
  for (const source of sources) {
    const assetId = sourceKey(source.assetId);
    const { version, role, mime, byteLength, bytes } = source;
    if (
      pins.has(assetId) ||
      !Number.isSafeInteger(version) ||
      version < 1 ||
      typeof role !== "string" ||
      typeof mime !== "string" ||
      !Object.hasOwn(renderSourceRoles, role) ||
      !Object.hasOwn(formats, mime) ||
      (renderSourceRoles[role] === "audio") !== mime.startsWith("audio/") ||
      !(bytes instanceof Uint8Array) ||
      byteLength !== bytes.byteLength ||
      byteLength < 1 ||
      total + byteLength > MAX_MEDIA_BYTES
    )
      invalidSource();
    total += byteLength;
    pins.set(assetId, {
      assetId,
      version,
      role,
      mime,
      byteLength,
      bytes: Uint8Array.from(bytes),
    });
  }
  return (pin: RenderSource) => {
    const source = pins.get(sourceKey(pin.assetId));
    if (!source || source.version !== pin.version || source.role !== pin.role)
      invalidSource();
    return source;
  };
}

function validateTiming({ startMs, endMs }: RenderTiming, duration: number) {
  if (
    !Number.isSafeInteger(startMs) ||
    !Number.isSafeInteger(endMs) ||
    startMs < 0 ||
    endMs > duration ||
    startMs > endMs ||
    (duration > 0 && startMs === endMs)
  ) {
    throw new RenderContractError(
      "INVALID_TIMING",
      "Invalid local layer timing.",
    );
  }
}

// Integer indices keep exact millisecond boundaries independent of FFmpeg's
// floating-point timestamp calculations. The first frame is numbered zero.
function frameAtOrAfter(ms: number) {
  return Math.ceil((ms * fps) / 1000);
}

function frameRange({ startMs, endMs }: RenderTiming) {
  return `gte(round(t*${fps}),${frameAtOrAfter(startMs)})*lt(round(t*${fps}),${frameAtOrAfter(endMs)})`;
}

// Layout instructions are carried on a visual layer so asset pins stay intact.
// Never splice caller-supplied filter expressions into the graph.
export type LocalScene = RenderScene & {
  readonly placement?: "left" | "right" | "bottom-right";
  readonly visibleSpans?: readonly RenderTiming[];
  readonly fadeOutMs?: number;
};

function boxFor(placement: LocalScene["placement"]) {
  switch (placement) {
    case undefined:
      return { width: 720, height: 1280, x: "(W-w)/2", y: "(H-h)/2" };
    case "left":
    case "right":
      return {
        width: 360,
        height: 1280,
        x: placement === "left" ? "(360-w)/2" : "360+(360-w)/2",
        y: "(H-h)/2",
      };
    case "bottom-right":
      return { width: 240, height: 420, x: "W-w-24", y: "H-h-152" };
    default:
      return invalidSource();
  }
}

function visualFilters(layer: LocalScene, input: number, durationMs: number) {
  const { width, height, x, y } = boxFor(layer.placement);
  const { timing, visibleSpans, fadeOutMs, layer: index } = layer;
  const still = durationMs === 0;
  const spans = visibleSpans === undefined ? [timing] : visibleSpans;
  if (
    !Array.isArray(spans) ||
    spans.length === 0 ||
    spans.length > renderLimits.maxCaptions ||
    (still && visibleSpans !== undefined)
  )
    invalidSource();
  let previous = 0;
  const ranges: string[] = [];
  for (const span of spans) {
    if (!span || span.startMs < previous) invalidSource();
    validateTiming(span, durationMs);
    previous = span.endMs;
    ranges.push(frameRange(span));
  }
  // A returning speaker uses one continuous clip clock, including hidden turns.
  const start = frameAtOrAfter(spans[0].startMs);
  const clock =
    layer.source.mime === "video/mp4" && !still
      ? `setpts=PTS-STARTPTS,fps=${fps}:round=up,setpts=PTS+${start},`
      : "";
  const scale = `scale=w='max(2,2*round(min(${width},${height}*dar)/2))':h='max(2,2*round(min(${height},${width}/dar)/2))',setsar=1`;
  const gate = still ? "" : `:enable='${ranges.join("+")}'`;
  let visual = clock + scale;
  if (fadeOutMs !== undefined) {
    if (
      visibleSpans !== undefined ||
      !Number.isSafeInteger(fadeOutMs) ||
      fadeOutMs <= 0 ||
      fadeOutMs > timing.endMs - timing.startMs ||
      layer.source.role !== "scene"
    )
      invalidSource();
    const from = frameAtOrAfter(timing.endMs - fadeOutMs);
    const until = frameAtOrAfter(timing.endMs);
    if (from >= until) invalidSource();
    // Hold the local source through its last tick and fade before overlay.
    // Shifting the source afterwards keeps the fade relative to its own start.
    const count = until - start;
    visual = [
      "setpts=PTS-STARTPTS",
      `fps=${fps}:round=up`,
      scale,
      `tpad=stop_mode=clone:stop=${count}`,
      `trim=end_frame=${count}`,
      `fade=t=out:s=${from - start}:n=${until - from}`,
      `setpts=PTS+${start}`,
    ].join(",");
  }
  return [
    `[${input}:v:0]${visual}[p${input}]`,
    `[v${index}][p${input}]overlay=x=${x}:y=${y}:repeatlast=1${gate}[v${index + 1}]`,
  ];
}

const latinFont = "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf";
const unicodeFont = "/usr/share/fonts/opentype/unifont/unifont.otf";

// Query only the worker's fixed font files. No prompt text is passed to
// fontconfig. A font must cover the entire card, including mixed scripts.
async function cardText(
  prompt: string,
  query: (font: string) => Promise<string>,
) {
  if (
    typeof prompt !== "string" ||
    !prompt.trim() ||
    prompt.includes("\0") ||
    prompt.length > renderLimits.maxPromptChars
  )
    throw new RenderContractError("INVALID_PROMPT", "Invalid still text.");
  const text = prompt
    .replace(/\r\n?|[\v\f\u2028\u2029]/g, "\n")
    .replaceAll("\t", "    ");
  const points = new Set(
    Array.from(text.replaceAll("\n", ""), (c) => c.codePointAt(0) ?? -1),
  );
  for (const font of [latinFont, unicodeFont]) {
    const available = await stat(font).catch(() => null);
    if (!available?.isFile()) continue;
    if (
      font === latinFont &&
      [...points].every((point) => point >= 32 && point <= 126)
    )
      return wrapCard(text, font);
    const missing = new Set(points);
    const charset = await query(font);
    for (const range of charset.trim().split(/\s+/)) {
      const [first, last = first] = range
        .split("-")
        .map((value) => Number.parseInt(value, 16));
      for (const point of missing) {
        if (point >= first && point <= last) missing.delete(point);
      }
      if (!missing.size) break;
    }
    if (!missing.size) return wrapCard(text, font);
  }
  throw new RenderContractError(
    "INVALID_PROMPT",
    "No installed card font covers this text.",
  );
}

function wrapCard(text: string, font: string) {
  // DejaVu Sans Mono advances about 0.60 em. GNU Unifont uses half
  // width for Latin and full width for CJK. Reserve a full cell if unsure.
  const advance = (char: string) =>
    font === latinFont
      ? 0.62
      : /[\p{ASCII}\p{Script=Latin}]/u.test(char)
        ? 0.5
        : 1;
  const paragraphs = text.split("\n").map((line) => Array.from(line));
  for (const size of [44, 36, 28, 22, 18]) {
    const limit = 640 / size;
    const lines: string[] = [];
    for (const chars of paragraphs) {
      let start = 0;
      while (start < chars.length) {
        let end = start;
        let width = 0;
        let space = -1;
        while (end < chars.length) {
          if (chars[end] === " ") space = end;
          width += advance(chars[end]);
          if (width > limit) break;
          end++;
        }
        if (end === chars.length) break;
        if (space > start) end = space;
        lines.push(chars.slice(start, end).join(""));
        start = end + Number(chars[end] === " ");
      }
      lines.push(chars.slice(start).join(""));
    }
    if (lines.length * (size * 1.3 + 6) <= 1160)
      return { font, size, text: lines.join("\n") };
  }
  throw new RenderContractError(
    "INVALID_PROMPT",
    "The text cannot fit a portrait card.",
  );
}

// Fit the presenter's wrapped lines in the middle 320px of a 720×1280
// canvas. Reserve extra height for descenders, spacing and the outline.
function noteFontSize(text: string) {
  const lines = text.split(/\r\n?|[\n\v\f]/).length;
  const size = Math.min(36, Math.floor((316 / lines - 1) / 1.3));
  if (size < 9) {
    throw new RenderContractError(
      "INVALID_CAPTION",
      "Too many lines on the notes card.",
    );
  }
  return size;
}

function plan(timeline: RenderTimeline, lookup: ReturnType<typeof snapshot>) {
  const { layers, audio, durationMs, mime } = timeline;
  const still = mime === "image/png";
  if (
    !Number.isSafeInteger(durationMs) ||
    (still
      ? durationMs !== 0 || audio.length > 0
      : durationMs < renderLimits.minVideoDurationMs ||
        durationMs > renderLimits.maxVideoDurationMs)
  ) {
    throw new RenderContractError(
      "INVALID_DURATION",
      "Invalid local render duration.",
    );
  }
  if (
    layers.length > renderLimits.maxVisualSources + renderLimits.maxCaptions ||
    audio.length > maxAudioTracks
  )
    invalidSource();

  const inputs: LocalRenderSource[] = [];
  const captions: string[] = [];
  const filters = [
    `color=black:s=720x1280:r=${fps}:d=${still ? 1 : durationMs / 1000}[v0]`,
  ];
  const used = new Set<string>();
  function addInput(pin: RenderResolvedSource, kind: "visual" | "audio") {
    const source = lookup(pin);
    if (
      pin.mime !== source.mime ||
      pin.byteLength !== source.byteLength ||
      renderSourceRoles[source.role] !== kind ||
      used.has(source.assetId)
    )
      invalidSource();
    used.add(source.assetId);
    return inputs.push(source) - 1;
  }

  // `notes-green-screen` reveals its single notes card between the lead and
  // the tail. The card is the timeline's overlay scene, so a cue wholly inside
  // that window is prewrapped script notes.
  const notesWindow =
    timeline.formatKey === "notes-green-screen"
      ? layers.find(
          (entry) => entry.kind === "scene" && entry.source.role === "overlay",
        )?.timing
      : undefined;

  for (const [index, layer] of layers.entries()) {
    const { timing } = layer;
    if (layer.layer !== index) invalidSource();
    validateTiming(timing, durationMs);
    if (layer.kind === "caption") {
      const { text } = layer;
      if (
        still ||
        captions.length >= renderLimits.maxCaptions ||
        typeof text !== "string" ||
        !text.trim() ||
        text.length > renderLimits.maxCaptionChars ||
        text.includes("\0")
      ) {
        throw new RenderContractError(
          "INVALID_CAPTION",
          "Invalid local caption.",
        );
      }
      // The caption is never parsed as filter syntax or a drawtext expression.
      const notes =
        notesWindow !== undefined &&
        timing.startMs >= notesWindow.startMs &&
        timing.endMs <= notesWindow.endMs;
      const size = notes ? noteFontSize(text) : 36;
      const y = notes ? "(h-th)/2" : "h-th-80";
      filters.push(
        `[v${index}]drawtext=fontfile=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf:` +
          `textfile=/input/c${captions.length}:expansion=none:fontsize=${size}:fontcolor=white:` +
          `borderw=2:x=(w-tw)/2:y=${y}:enable='${frameRange(timing)}'[v${index + 1}]`,
      );
      captions.push(text);
    } else {
      if (captions.length || inputs.length >= renderLimits.maxVisualSources)
        invalidSource();
      const i = addInput(layer.source, "visual");
      filters.push(...visualFilters(layer, i, durationMs));
    }
  }
  if (!inputs.length) invalidSource();
  const tracks = audio.map(({ source, gainDb, timing, track }, index) => {
    validateTiming(timing, durationMs);
    if (
      track !== index ||
      !Number.isFinite(gainDb) ||
      gainDb < -96 ||
      gainDb > 12
    )
      invalidSource();
    const i = addInput(source, "audio");
    const length = (timing.endMs - timing.startMs) / 1000;
    filters.push(
      `[${i}:a:0]aresample=48000,asetpts=N/SR/TB,atrim=duration=${length},` +
        `volume=${gainDb}dB,adelay=${timing.startMs}:all=1[a${index}]`,
    );
    return `[a${index}]`;
  });
  // FFmpeg 7.1 can emit missing timestamps on delayed, padded audio.
  // Count samples (including delay silence) before trimming to the timeline.
  if (tracks.length)
    filters.push(
      `${tracks.join("")}amix=inputs=${tracks.length}:normalize=0,apad,asetpts=N/SR/TB,atrim=duration=${durationMs / 1000}[mix]`,
    );

  // A longer secondary input can keep overlay running beyond the canvas.
  // Trim by frame index so a partial last frame survives and audio has its own end.
  const visual = `[v${layers.length}]`;
  const isCard = still && timeline.formatKey === "wall-of-text";
  const prompt = timeline.prompt;
  if (!still)
    filters.push(`${visual}trim=end_frame=${frameAtOrAfter(durationMs)}[out]`);

  async function prepare(query: (font: string) => Promise<string>) {
    if (isCard) {
      const card = await cardText(prompt, query);
      filters.push(
        `${visual}drawtext=fontfile=${card.font}:textfile=/input/c0:expansion=none:fontsize=${card.size}:line_spacing=6:fontcolor=white:borderw=3:bordercolor=black:x=(w-tw)/2:y=(h-th)/2[card]`,
      );
      captions.push(card.text);
    }
    const args = [
      "-nostdin",
      "-v",
      "error",
      "-xerror",
      "-filter_complex_threads",
      "1",
      ...inputs.flatMap(({ mime }, index) => [
        ...inputOptions(mime),
        "-i",
        `/input/s${index}`,
      ]),
      "-filter_complex",
      filters.join(";"),
      "-map",
      isCard ? "[card]" : still ? visual : "[out]",
      ...(tracks.length
        ? ["-map", "[mix]", "-c:a", "aac", "-b:a", "128k"]
        : ["-an"]),
      "-map_metadata",
      "-1",
      "-map_chapters",
      "-1",
      "-threads",
      "1",
      ...(still
        ? ["-frames:v", "1", "-c:v", "png", "-f", "image2", "-update", "1"]
        : [
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-pix_fmt",
            "yuv420p",
            "-maxrate",
            "8M",
            "-bufsize",
            "16M",
            "-movflags",
            "+faststart",
            "-f",
            "mp4",
          ]),
      "/output/render",
    ];
    return { captions, args };
  }
  return { inputs, prepare };
}

async function encode(job: ReturnType<typeof plan>, timeoutMs: number) {
  const dir = await mkdtemp(join(tmpdir(), "creative-render-"));
  const inputDir = join(dir, "input");
  const outputDir = join(dir, "output");
  const deadline = performance.now() + 2 * PROCESS_TIMEOUT_MS;
  async function run(
    program: "ffmpeg" | "ffprobe" | "fc-query",
    args: string[],
    file?: string,
  ) {
    const timeout = Math.min(
      file ? PROCESS_TIMEOUT_MS : timeoutMs,
      Math.floor(deadline - performance.now()),
    );
    if (timeout < 1) throw new Error("Local render timed out.");
    try {
      return await runFile(
        "/usr/bin/prlimit",
        [
          "--cpu=15",
          "--as=1073741824",
          "--nofile=64",
          `--fsize=${MAX_MEDIA_BYTES}`,
          "--",
          "/usr/bin/bwrap",
          "--unshare-net",
          "--unshare-pid",
          "--new-session",
          "--die-with-parent",
          "--clearenv",
          "--setenv",
          "LANG",
          "C",
          // Keep glibc's per-thread arenas within the address-space limit.
          "--setenv",
          "MALLOC_ARENA_MAX",
          "2",
          ...[
            "/usr",
            "/lib",
            "/lib64",
            "/etc/ld.so.cache",
            "/etc/alternatives",
          ].flatMap((path) => ["--ro-bind", path, path]),
          "--dev",
          "/dev",
          "--proc",
          "/proc",
          "--tmpfs",
          "/tmp",
          ...(file
            ? ["--ro-bind", file, "/input/media"]
            : [
                "--ro-bind",
                inputDir,
                "/input",
                "--bind",
                outputDir,
                "/output",
              ]),
          "--",
          `/usr/bin/${program}`,
          ...args,
        ],
        {
          timeout,
          killSignal: "SIGKILL",
          maxBuffer: MAX_OUTPUT,
          env: { LANG: "C", NODE_ENV: "production" },
        },
      );
    } catch (error) {
      if ((error as { killed?: boolean }).killed)
        throw new Error("Local render timed out.");
      throw new RenderContractError(
        "INVALID_OUTPUT",
        "Local media processing failed.",
      );
    }
  }
  try {
    await mkdir(inputDir);
    await mkdir(outputDir);
    const { captions, args } = await job.prepare(async (font) => {
      const { stdout } = await run("fc-query", ["--format=%{charset}", font]);
      return stdout;
    });
    const options = { mode: 0o600, flag: "wx" };
    for (const [index, { bytes, mime }] of job.inputs.entries()) {
      const path = join(inputDir, `s${index}`);
      await writeFile(path, bytes, options);
      // Reuse the upload signature and dimension checks. Only audio uses
      // the audio-specific inspection policy. No upload or storage is involved.
      const context = mime.startsWith("audio/")
        ? "pronunciation_audio"
        : "composer";
      await inspectMediaBytes(bytes, context, {
        async inspect(_, detected) {
          if (detected !== mime) invalidSource();
          const { stdout } = await run(
            "ffprobe",
            [
              "-v",
              "error",
              ...inputOptions(mime),
              "-show_entries",
              "stream=codec_type,width,height:format=duration",
              "-of",
              "json",
              "/input/media",
            ],
            path,
          );
          return inspectStreams(stdout, mime);
        },
      });
      // Reject truncated or empty streams even if the damaged portion is
      // outside the visible span or the layer would be covered by another.
      await run(
        "ffmpeg",
        [
          "-nostdin",
          "-v",
          "error",
          "-xerror",
          "-abort_on",
          "empty_output_stream",
          ...inputOptions(mime),
          "-i",
          "/input/media",
          "-map",
          mime.startsWith("audio/") ? "0:a:0" : "0:v:0",
          "-threads",
          "1",
          "-filter_threads",
          "1",
          "-f",
          "null",
          "-",
        ],
        path,
      );
    }
    for (const [index, text] of captions.entries()) {
      await writeFile(join(inputDir, `c${index}`), text, options);
    }
    await run("ffmpeg", args);
    const output = join(outputDir, "render");
    const { size } = await stat(output);
    if (!size || size > MAX_MEDIA_BYTES)
      throw new RenderContractError(
        "INVALID_OUTPUT",
        "Invalid local output size.",
      );
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Bind already-resolved bytes for one render. The caller supplies approved effects. */
export function createLocalRenderPort({
  capabilities,
  sources,
  effects,
  timeoutMs = PROCESS_TIMEOUT_MS,
}: {
  capabilities: readonly RenderCapability[];
  sources: readonly LocalRenderSource[];
  effects?: RenderEffectAdapter;
  /** May only shorten the encoder timeout. */
  timeoutMs?: number;
}): RenderPort {
  if (
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > PROCESS_TIMEOUT_MS
  ) {
    throw new RangeError("Invalid encoder timeout.");
  }
  const lookup = snapshot(sources);
  return {
    capabilities: () => capabilities,
    effects,
    async resolve(pin) {
      const { assetId, version, role, mime, byteLength } = lookup(pin);
      return { assetId, version, role, mime, byteLength };
    },
    async compose(timeline) {
      if (
        (timeline.mime !== "image/png" && timeline.mime !== "video/mp4") ||
        !capabilities.some(
          (c) =>
            c.formatKey === timeline.formatKey &&
            c.compositionKey.trim() === timeline.compositionKey &&
            c.mime === timeline.mime,
        )
      ) {
        throw new RenderContractError(
          "INVALID_CAPABILITY",
          "Unknown local composition.",
        );
      }
      const job = plan(timeline, lookup);
      return { mime: timeline.mime, bytes: await encode(job, timeoutMs) };
    },
  };
}
