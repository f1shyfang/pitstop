import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type {
  MediaInspection,
  MediaProbePort,
} from "../../application/media-service";

const execFileAsync = promisify(execFile);
const MAX_MEDIA_BYTES = 104_857_600;
const PROCESS_TIMEOUT_MS = 15_000;
const MAX_OUTPUT = 64 * 1024;
const CODEC_WHITELIST =
  "h264,hevc,mpeg4,mjpeg,aac,mp3,alac,ac3,opus,vorbis,pcm_s16le,pcm_s24le,pcm_f32le";
const SAFE_ENV = { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" };

function sandboxArgs(
  bwrapPath: string,
  program: string,
  args: string[],
  filename?: string,
) {
  return [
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
    "/etc/ImageMagick-6",
    "/etc/ImageMagick-6",
    "--dev",
    "/dev",
    "--proc",
    "/proc",
    "--tmpfs",
    "/tmp",
    ...(filename ? ["--ro-bind", filename, "/input/media"] : []),
    "--",
    program,
    ...args,
  ];
}

function sandboxCanRun(
  config: { bwrapPath: string; prlimitPath: string },
  program: string,
  args: string[],
) {
  const result = spawnSync(
    config.prlimitPath,
    [
      "--cpu=2",
      "--as=1073741824",
      "--nproc=4",
      "--nofile=64",
      "--",
      config.bwrapPath,
      ...sandboxArgs(config.bwrapPath, program, args),
    ],
    {
      timeout: 3_000,
      stdio: "ignore",
      env: SAFE_ENV as unknown as NodeJS.ProcessEnv,
    },
  );
  return result.status === 0 && !result.error;
}

function assertSafeInspection(value: MediaInspection) {
  if (
    !Number.isSafeInteger(value.width) ||
    !Number.isSafeInteger(value.height) ||
    value.width! < 1 ||
    value.height! < 1 ||
    value.width! > 8192 ||
    value.height! > 8192 ||
    value.width! * value.height! > 40_000_000
  )
    throw new Error(
      "Media dimensions are invalid or exceed the processing limit.",
    );
  if (
    value.durationMs !== undefined &&
    (!Number.isSafeInteger(value.durationMs) ||
      value.durationMs < 1 ||
      value.durationMs > 600_000)
  )
    throw new Error(
      "Media duration is invalid or exceeds the processing limit.",
    );
}

type ProbeConfig = {
  ffprobePath?: string;
  ffmpegPath?: string;
  identifyPath?: string;
  convertPath?: string;
  bwrapPath?: string;
  prlimitPath?: string;
};

function resolvedConfig(config: ProbeConfig) {
  const ffprobePath =
    config.ffprobePath ??
    process.env.CREATIVE_FFPROBE_PATH ??
    "/usr/bin/ffprobe";
  const ffmpegPath =
    config.ffmpegPath ?? process.env.CREATIVE_FFMPEG_PATH ?? "/usr/bin/ffmpeg";
  const identifyPath =
    config.identifyPath ??
    process.env.CREATIVE_IDENTIFY_PATH ??
    "/usr/bin/identify";
  const convertPath =
    config.convertPath ??
    process.env.CREATIVE_CONVERT_PATH ??
    "/usr/bin/convert";
  const bwrapPath =
    config.bwrapPath ?? process.env.CREATIVE_BWRAP_PATH ?? "/usr/bin/bwrap";
  const prlimitPath =
    config.prlimitPath ??
    process.env.CREATIVE_PRLIMIT_PATH ??
    "/usr/bin/prlimit";
  return {
    ffprobePath,
    ffmpegPath,
    identifyPath,
    convertPath,
    bwrapPath,
    prlimitPath,
  };
}

export function isDecodedMediaProbeAvailable(config: ProbeConfig = {}) {
  const paths = resolvedConfig(config);
  const sandbox = {
    bwrapPath: paths.bwrapPath,
    prlimitPath: paths.prlimitPath,
  };
  return (
    sandboxCanRun(sandbox, "/usr/bin/true", []) &&
    sandboxCanRun(sandbox, paths.ffprobePath, ["-version"]) &&
    sandboxCanRun(sandbox, paths.ffmpegPath, ["-version"]) &&
    sandboxCanRun(sandbox, paths.identifyPath, ["-version"]) &&
    sandboxCanRun(sandbox, paths.convertPath, ["-version"])
  );
}

export function createDecodedMediaProbe(
  config: ProbeConfig = {},
): MediaProbePort {
  const {
    ffprobePath,
    ffmpegPath,
    identifyPath,
    convertPath,
    bwrapPath,
    prlimitPath,
  } = resolvedConfig(config);
  if (
    !isDecodedMediaProbeAvailable({
      ffprobePath,
      ffmpegPath,
      identifyPath,
      convertPath,
      bwrapPath,
      prlimitPath,
    })
  )
    throw new Error(
      "Media validation requires working decoders in a network and process-isolated sandbox.",
    );
  const run = async (program: string, args: string[], filename: string) => {
    return execFileAsync(
      prlimitPath,
      [
        "--cpu=10",
        "--as=1073741824",
        "--nproc=2",
        "--nofile=64",
        "--fsize=268435456",
        "--",
        bwrapPath,
        ...sandboxArgs(bwrapPath, program, args, filename),
      ],
      {
        timeout: PROCESS_TIMEOUT_MS,
        maxBuffer: MAX_OUTPUT,
        windowsHide: true,
        env: SAFE_ENV as unknown as NodeJS.ProcessEnv,
      },
    );
  };

  return {
    async inspect(bytes, hintedMime) {
      if (
        !(bytes instanceof Uint8Array) ||
        bytes.byteLength < 1 ||
        bytes.byteLength > MAX_MEDIA_BYTES
      )
        throw new Error("Media bytes exceed the probe limit.");
      const dir = await mkdtemp(join(tmpdir(), "creative-media-"));
      try {
        const ext =
          hintedMime === "image/png"
            ? "png"
            : hintedMime === "image/webp"
              ? "webp"
              : hintedMime === "image/jpeg"
                ? "jpg"
                : hintedMime === "video/quicktime"
                  ? "mov"
                  : hintedMime === "video/mp4"
                    ? "mp4"
                    : hintedMime === "audio/mpeg"
                      ? "mp3"
                      : hintedMime === "audio/mp4"
                        ? "m4a"
                        : hintedMime === "audio/wav"
                          ? "wav"
                          : hintedMime === "audio/ogg"
                            ? "ogg"
                            : "webm";
        const path = join(dir, `input.${ext}`);
        await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
        if (hintedMime.startsWith("image/")) {
          const coder =
            hintedMime === "image/png"
              ? "PNG"
              : hintedMime === "image/webp"
                ? "WEBP"
                : "JPEG";
          const { stdout } = await run(
            identifyPath,
            [
              "-limit",
              "memory",
              "64MiB",
              "-limit",
              "map",
              "128MiB",
              "-limit",
              "disk",
              "256MiB",
              "-limit",
              "time",
              "10",
              "-limit",
              "thread",
              "1",
              "-format",
              "%m %w %h",
              `${coder}:/input/media`,
            ],
            path,
          );
          const [format, widthText, heightText] = stdout.trim().split(/\s+/);
          const mimeByFormat: Record<string, MediaInspection["mime"]> = {
            JPEG: "image/jpeg",
            PNG: "image/png",
            WEBP: "image/webp",
          };
          const mime = format ? mimeByFormat[format.toUpperCase()] : undefined;
          if (!mime || mime !== hintedMime)
            throw new Error("Image container does not match its media type.");
          const result: MediaInspection = {
            kind: "image",
            mime,
            width: Number(widthText),
            height: Number(heightText),
          };
          assertSafeInspection(result);
          await run(
            convertPath,
            [
              "-limit",
              "memory",
              "64MiB",
              "-limit",
              "map",
              "128MiB",
              "-limit",
              "disk",
              "256MiB",
              "-limit",
              "time",
              "10",
              "-limit",
              "thread",
              "1",
              `${coder}:/input/media`,
              "-alpha",
              "off",
              "-depth",
              "8",
              "null:",
            ],
            path,
          );
          return result;
        }
        const common = [
          "-protocol_whitelist",
          "file",
          "-format_whitelist",
          "mov,mp4,m4a,3gp,3g2,mj2,mp3,wav,ogg,webm,matroska",
          "-codec_whitelist",
          CODEC_WHITELIST,
        ];
        const { stdout } = await run(
          ffprobePath,
          [
            "-v",
            "error",
            ...common,
            "-show_entries",
            "format=format_name,duration:stream=codec_type,codec_name,width,height",
            "-of",
            "json",
            "/input/media",
          ],
          path,
        );
        const result = JSON.parse(stdout) as {
          format?: { format_name?: string; duration?: string };
          streams?: Array<{
            codec_type?: string;
            codec_name?: string;
            width?: number;
            height?: number;
          }>;
        };
        const format = result.format?.format_name ?? "";
        const streams = result.streams ?? [];
        const audioStreams = streams.filter(
          (stream) => stream.codec_type === "audio",
        );
        const videoStreams = streams.filter(
          (stream) => stream.codec_type === "video",
        );
        const isAudio = hintedMime.startsWith("audio/");
        if (
          isAudio &&
          (audioStreams.length !== 1 ||
            videoStreams.length !== 0 ||
            streams.some((stream) => stream.codec_type !== "audio"))
        )
          throw new Error(
            "Pronunciation files must contain one audio stream and no video stream.",
          );
        if (
          !isAudio &&
          (videoStreams.length !== 1 ||
            streams.some(
              (stream) => !["video", "audio"].includes(stream.codec_type ?? ""),
            ))
        )
          throw new Error("Video container has unsupported streams.");
        const stream = isAudio ? audioStreams[0] : videoStreams[0];
        if (!stream)
          throw new Error("Media contains no expected audio/video stream.");
        const codecsAllowed: Record<string, string[]> = {
          "audio/mpeg": ["mp3"],
          "audio/mp4": ["aac"],
          "audio/wav": ["pcm_s16le", "pcm_s24le", "pcm_f32le"],
          "audio/ogg": ["opus", "vorbis"],
          "audio/webm": ["opus", "vorbis"],
          "video/mp4": ["h264", "hevc", "mpeg4", "mjpeg"],
          "video/quicktime": ["h264", "hevc", "mpeg4", "mjpeg"],
        };
        if (!codecsAllowed[hintedMime]?.includes(stream.codec_name ?? ""))
          throw new Error("Media codec is not supported.");
        if (isAudio && hintedMime === "audio/mpeg" && !format.includes("mp3"))
          throw new Error("Audio container does not match its media type.");
        if (isAudio && hintedMime === "audio/wav" && !format.includes("wav"))
          throw new Error("Audio container does not match its media type.");
        if (isAudio && hintedMime === "audio/ogg" && !format.includes("ogg"))
          throw new Error("Audio container does not match its media type.");
        if (
          isAudio &&
          hintedMime === "audio/webm" &&
          !format.includes("matroska") &&
          !format.includes("webm")
        )
          throw new Error("Audio container does not match its media type.");
        if (isAudio && hintedMime === "audio/mp4" && !format.includes("mov"))
          throw new Error("Audio container does not match its media type.");
        if (
          !isAudio &&
          !format.split(",").some((name) => ["mov", "mp4"].includes(name))
        )
          throw new Error("Video container does not match its media type.");
        const durationMs = Math.round(Number(result.format?.duration) * 1000);
        const value: MediaInspection = {
          kind: isAudio ? "audio" : "video",
          mime: hintedMime as MediaInspection["mime"],
          ...(isAudio ? {} : { width: stream.width, height: stream.height }),
          durationMs,
        };
        if (isAudio) {
          if (
            !Number.isSafeInteger(durationMs) ||
            durationMs < 1 ||
            durationMs > 60_000
          )
            throw new Error("Audio duration must be 60 seconds or less.");
        } else assertSafeInspection(value);
        await run(
          ffmpegPath,
          [
            "-nostdin",
            "-v",
            "error",
            "-xerror",
            "-threads",
            "1",
            ...common,
            "-i",
            "/input/media",
            ...(isAudio ? ["-map", "0:a:0"] : ["-map", "0:v:0"]),
            "-f",
            "null",
            "-",
          ],
          path,
        );
        return value;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
