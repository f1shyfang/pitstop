import "server-only";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const INSTAGRAM_NORMALIZATION_POLICY = "creative-instagram-h264-copy-v1";
export const INSTAGRAM_COPY_MAX_BYTES = 52_428_800;
export type InstagramNormalizationBudget = Readonly<{
  signal: AbortSignal;
  remaining(): number;
}>;
export type InstagramTechnicalFacts = Readonly<{
  protocol: "creative_instagram_technical_v1";
  policy: typeof INSTAGRAM_NORMALIZATION_POLICY;
  sourceSha256: string;
  outputSha256: string;
  byteSize: number;
  width: 720;
  height: 1280;
  durationMs: number;
  frameRateNumerator: 30;
  frameRateDenominator: 1;
  videoCodec: "h264";
  pixelFormat: "yuv420p";
  progressive: true;
  closedGop: true;
  bitrateMode: "trusted_encoder_crf_vbr";
  videoMaxBitrate: 8_000_000;
  audioCodec: "aac";
  audioSampleRate: 48_000;
  audioChannels: 2;
  audioTargetBitrate: 128_000;
  frontMoov: true;
  noEditLists: true;
  encoderBinarySha256: string;
  encoderVersion: string;
  commandDigest: string;
}>;
export type NormalizedInstagramOutput = Readonly<{
  readonly kind: "instagram_normalized_output";
}>;
const outputs = new WeakMap<
  object,
  { bytes: Uint8Array; facts: InstagramTechnicalFacts }
>();
const sha = (bytes: Uint8Array | string) =>
  createHash("sha256").update(bytes).digest("hex");
const SAFE_ENV = { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" };

function fail(): never {
  throw new Error("instagram_normalization_unavailable");
}
function mp4Layout(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let moov = -1,
    mdat = -1,
    count = 0;
  function boxes(start: number, end: number, depth: number) {
    if (depth > 8) fail();
    for (let offset = start; offset < end; ) {
      if (++count > 20_000 || offset + 8 > end) fail();
      const short = view.getUint32(offset),
        type = Buffer.from(bytes.subarray(offset + 4, offset + 8)).toString(
          "ascii",
        );
      let size = short,
        header = 8;
      if (short === 1) {
        if (offset + 16 > end) fail();
        const large = view.getBigUint64(offset + 8);
        if (large > BigInt(Number.MAX_SAFE_INTEGER)) fail();
        size = Number(large);
        header = 16;
      } else if (short === 0) size = end - offset;
      if (size < header || offset + size > end) fail();
      if (type === "edts" || type === "elst") fail();
      if (depth === 0 && type === "moov") {
        if (moov !== -1) fail();
        moov = offset;
      }
      if (depth === 0 && type === "mdat") {
        if (mdat !== -1) fail();
        mdat = offset;
      }
      if (["moov", "trak", "mdia", "minf", "stbl"].includes(type))
        boxes(offset + header, offset + size, depth + 1);
      offset += size;
    }
  }
  boxes(0, bytes.byteLength, 0);
  if (moov < 0 || mdat < 0 || moov > mdat) fail();
}

async function run(
  program: "ffmpeg" | "ffprobe",
  args: string[],
  input: string,
  outputDir: string,
  budget: InstagramNormalizationBudget,
) {
  const timeoutMs = Math.min(30_000, budget.remaining());
  const sandbox = [
    "--unshare-net",
    "--unshare-pid",
    "--new-session",
    "--die-with-parent",
    "--clearenv",
    "--setenv",
    "PATH",
    SAFE_ENV.PATH,
    "--setenv",
    "LANG",
    "C",
    "--setenv",
    "LC_ALL",
    "C",
    "--ro-bind",
    "/usr",
    "/usr",
    "--ro-bind",
    "/lib",
    "/lib",
    "--ro-bind",
    "/lib64",
    "/lib64",
    "--ro-bind",
    "/bin",
    "/bin",
    "--dir",
    "/etc",
    "--ro-bind",
    "/etc/ld.so.cache",
    "/etc/ld.so.cache",
    "--ro-bind",
    "/etc/alternatives",
    "/etc/alternatives",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    "--ro-bind",
    input,
    "/input/media",
    "--bind",
    outputDir,
    "/output",
    "--",
    `/usr/bin/${program}`,
    ...args,
  ];
  return new Promise<string>((resolve, reject) => {
    const child = spawn(
      "/usr/bin/prlimit",
      [
        "--cpu=30",
        "--as=1073741824",
        "--nproc=1024",
        "--nofile=64",
        `--fsize=${INSTAGRAM_COPY_MAX_BYTES}`,
        "--",
        "/usr/bin/bwrap",
        ...sandbox,
      ],
      {
        env: SAFE_ENV as unknown as NodeJS.ProcessEnv,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "",
      stderr = "",
      stdoutSize = 0,
      stderrSize = 0,
      ended = false;
    const finish = (error?: Error) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      budget.signal.removeEventListener("abort", aborted);
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ESRCH")
            error = new Error("instagram_encoder_cleanup_failed");
        }
      }
      child.stdout.destroy();
      child.stderr.destroy();
      if (error) reject(error);
      else {
        try {
          budget.remaining();
          resolve(stdout);
        } catch (e) {
          reject(e);
        }
      }
    };
    const aborted = () => finish(new Error("instagram_normalization_aborted"));
    const timer = setTimeout(aborted, timeoutMs);
    budget.signal.addEventListener("abort", aborted, { once: true });
    if (budget.signal.aborted) aborted();
    child.stdout.on("data", (value: Buffer) => {
      stdoutSize += value.byteLength;
      if (stdoutSize > 65_536)
        finish(new Error("instagram_encoder_output_limit"));
      else stdout += value.toString("utf8");
    });
    child.stderr.on("data", (value: Buffer) => {
      stderrSize += value.byteLength;
      stderr += value.toString("utf8");
      if (stderrSize > 65_536)
        finish(new Error("instagram_encoder_output_limit"));
    });
    child.on("error", () => finish(new Error("instagram_encoder_unavailable")));
    child.on("close", (code) =>
      finish(
        code === 0
          ? undefined
          : new Error("instagram_encoder_rejected", {
              cause: new Error(stderr),
            }),
      ),
    );
  });
}

export async function normalizeInstagramVideo(
  source: Uint8Array,
  budget: InstagramNormalizationBudget,
): Promise<NormalizedInstagramOutput> {
  if (
    !(source instanceof Uint8Array) ||
    source.byteLength < 1 ||
    source.byteLength > INSTAGRAM_COPY_MAX_BYTES
  )
    fail();
  const owned = Uint8Array.from(source),
    sourceSha256 = sha(owned);
  budget.remaining();
  const dir = await mkdtemp(join(tmpdir(), "creative-instagram-copy-"));
  try {
    const input = join(dir, "input");
    const outputDir = join(dir, "output");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(outputDir, { mode: 0o700 });
    await writeFile(input, owned, { flag: "wx", mode: 0o600 });
    const common = [
      "-protocol_whitelist",
      "file",
      "-format_whitelist",
      "mov,mp4,m4a,3gp,3g2,mj2,webm,matroska",
      "-codec_whitelist",
      "h264,hevc,mpeg4,mjpeg,aac,mp3,opus,vorbis",
    ];
    const inputProbe = JSON.parse(
      await run(
        "ffprobe",
        [
          "-v",
          "error",
          ...common,
          "-show_entries",
          "format=duration:stream=codec_type",
          "-of",
          "json",
          "/input/media",
        ],
        input,
        outputDir,
        budget,
      ),
    );
    const streams: Array<{ codec_type?: string }> = inputProbe.streams ?? [];
    const duration = Number(inputProbe.format?.duration);
    if (
      !Number.isFinite(duration) ||
      duration < 3 ||
      duration > 180 ||
      streams.filter((s) => s.codec_type === "video").length !== 1 ||
      streams.filter((s) => s.codec_type === "audio").length > 1 ||
      streams.some((s) => !["video", "audio"].includes(s.codec_type ?? ""))
    )
      fail();
    const hasAudio = streams.some((s) => s.codec_type === "audio");
    const args = [
      "-nostdin",
      "-v",
      "error",
      "-xerror",
      "-threads",
      "1",
      "-filter_threads",
      "1",
      "-filter_complex_threads",
      "1",
      ...common,
      "-i",
      "/input/media",
      ...(!hasAudio
        ? [
            "-f",
            "lavfi",
            "-i",
            "anullsrc=channel_layout=stereo:sample_rate=48000",
          ]
        : []),
      "-map",
      "0:v:0",
      "-map",
      hasAudio ? "0:a:0" : "1:a:0",
      "-map_metadata",
      "-1",
      "-map_chapters",
      "-1",
      "-vf",
      "scale=720:1280:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=720:1280:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p",
      "-c:v",
      "libx264",
      "-preset",
      "fast",
      "-crf",
      "23",
      "-maxrate",
      "8000000",
      "-bufsize",
      "16000000",
      "-g",
      "30",
      "-keyint_min",
      "30",
      "-sc_threshold",
      "0",
      "-bf",
      "0",
      "-flags:v",
      "+cgop+bitexact",
      "-x264-params",
      "open-gop=0:force-cfr=1",
      "-threads",
      "1",
      "-c:a",
      "aac",
      "-b:a",
      "128000",
      "-ar",
      "48000",
      "-ac",
      "2",
      "-fflags",
      "+bitexact",
      "-shortest",
      "-movflags",
      "+faststart",
      "-use_editlist",
      "0",
      "-f",
      "mp4",
      "-n",
      "/output/video.mp4",
    ];
    await run("ffmpeg", args, input, outputDir, budget);
    const filename = join(outputDir, "video.mp4"),
      info = await stat(filename);
    if (!info.isFile() || info.size < 1 || info.size > INSTAGRAM_COPY_MAX_BYTES)
      fail();
    const bytes = Uint8Array.from(await readFile(filename));
    mp4Layout(bytes);
    const probeArgs = [
      "-v",
      "error",
      "-protocol_whitelist",
      "file",
      "-format_whitelist",
      "mov,mp4,m4a,3gp,3g2,mj2",
      "-show_entries",
      "format=duration,bit_rate:stream=codec_type,codec_name,width,height,pix_fmt,field_order,r_frame_rate,sample_rate,channels",
      "-of",
      "json",
      "/output/video.mp4",
    ];
    const post = JSON.parse(
      await run("ffprobe", probeArgs, input, outputDir, budget),
    );
    const video = post.streams?.filter(
        (s: { codec_type?: string }) => s.codec_type === "video",
      ),
      audio = post.streams?.filter(
        (s: { codec_type?: string }) => s.codec_type === "audio",
      );
    const durationMs = Math.round(Number(post.format?.duration) * 1000);
    if (
      video?.length !== 1 ||
      audio?.length !== 1 ||
      post.streams.length !== 2 ||
      video[0].codec_name !== "h264" ||
      video[0].width !== 720 ||
      video[0].height !== 1280 ||
      video[0].pix_fmt !== "yuv420p" ||
      video[0].field_order !== "progressive" ||
      video[0].r_frame_rate !== "30/1" ||
      audio[0].codec_name !== "aac" ||
      audio[0].sample_rate !== "48000" ||
      audio[0].channels !== 2 ||
      !Number.isSafeInteger(durationMs) ||
      durationMs < 3000 ||
      durationMs > 180_100 ||
      !(Number(post.format?.bit_rate) <= 9_000_000)
    )
      fail();
    await run(
      "ffmpeg",
      [
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-threads",
        "1",
        "-protocol_whitelist",
        "file",
        "-format_whitelist",
        "mov,mp4,m4a,3gp,3g2,mj2",
        "-codec_whitelist",
        "h264,aac",
        "-i",
        "/output/video.mp4",
        "-map",
        "0:v:0",
        "-map",
        "0:a:0",
        "-threads",
        "1",
        "-f",
        "null",
        "-",
      ],
      input,
      outputDir,
      budget,
    );
    const encoderVersion = (
      await run("ffmpeg", ["-version"], input, outputDir, budget)
    ).split("\n")[0];
    const facts: InstagramTechnicalFacts = Object.freeze({
      protocol: "creative_instagram_technical_v1",
      policy: INSTAGRAM_NORMALIZATION_POLICY,
      sourceSha256,
      outputSha256: sha(bytes),
      byteSize: bytes.byteLength,
      width: 720,
      height: 1280,
      durationMs,
      frameRateNumerator: 30,
      frameRateDenominator: 1,
      videoCodec: "h264",
      pixelFormat: "yuv420p",
      progressive: true,
      closedGop: true,
      bitrateMode: "trusted_encoder_crf_vbr",
      videoMaxBitrate: 8_000_000,
      audioCodec: "aac",
      audioSampleRate: 48_000,
      audioChannels: 2,
      audioTargetBitrate: 128_000,
      frontMoov: true,
      noEditLists: true,
      encoderBinarySha256: sha(await readFile("/usr/bin/ffmpeg")),
      encoderVersion,
      commandDigest: sha(
        JSON.stringify({
          policy: INSTAGRAM_NORMALIZATION_POLICY,
          args,
          probeArgs,
        }),
      ),
    });
    budget.remaining();
    const handle = Object.freeze({
      kind: "instagram_normalized_output" as const,
    });
    outputs.set(handle, { bytes, facts });
    return handle;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export function readNormalizedInstagramOutput(
  handle: NormalizedInstagramOutput,
) {
  const value = outputs.get(handle);
  if (!value) fail();
  return { bytes: Uint8Array.from(value.bytes), facts: value.facts };
}
export function closeNormalizedInstagramOutput(
  handle: NormalizedInstagramOutput,
) {
  outputs.delete(handle);
}
