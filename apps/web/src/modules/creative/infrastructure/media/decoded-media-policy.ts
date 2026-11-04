import type { MediaInspection } from "../../application/media-service";
export const MAX_MEDIA_BYTES = 104_857_600;
export const PROCESS_TIMEOUT_MS = 15_000;
export const MAX_OUTPUT = 64 * 1024;
const CODEC_WHITELIST =
  "h264,hevc,mpeg4,mjpeg,aac,mp3,mp3float,alac,ac3,opus,vorbis,pcm_s16le,pcm_s24le,pcm_f32le";
export const MEDIA_MIMES = [
  "image/png",
  "image/webp",
  "image/jpeg",
  "video/quicktime",
  "video/mp4",
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/ogg",
  "audio/webm",
] as const;
export type DecoderProgram = "identify" | "convert" | "ffprobe" | "ffmpeg";
export function assertMediaInput(byteLength: number, hintedMime: string) {
  if (
    !Number.isSafeInteger(byteLength) ||
    byteLength < 1 ||
    byteLength > MAX_MEDIA_BYTES ||
    !MEDIA_MIMES.includes(hintedMime as (typeof MEDIA_MIMES)[number])
  )
    throw new Error("Media input is invalid.");
}
function assertSafeInspection(value: MediaInspection) {
  if (
    typeof value.width !== "number" ||
    typeof value.height !== "number" ||
    !Number.isSafeInteger(value.width) ||
    !Number.isSafeInteger(value.height) ||
    value.width < 1 ||
    value.height < 1 ||
    value.width > 8192 ||
    value.height > 8192 ||
    value.width * value.height > 40_000_000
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

export async function inspectDecodedMediaPolicy(
  byteLength: number,
  hintedMime: string,
  run: (program: DecoderProgram, args: string[]) => Promise<{ stdout: string }>,
): Promise<MediaInspection> {
  assertMediaInput(byteLength, hintedMime);
  if (hintedMime.startsWith("image/")) {
    const coder =
      hintedMime === "image/png"
        ? "PNG"
        : hintedMime === "image/webp"
          ? "WEBP"
          : "JPEG";
    const { stdout } = await run("identify", [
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
    ]);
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
    await run("convert", [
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
    ]);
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
  const { stdout } = await run("ffprobe", [
    "-v",
    "error",
    ...common,
    "-show_entries",
    "format=format_name,duration:stream=codec_type,codec_name,width,height",
    "-of",
    "json",
    "/input/media",
  ]);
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
  await run("ffmpeg", [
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
    ...(isAudio ? ["-map", "0:a:0"] : ["-map", "0:v:0", "-map", "0:a?"]),
    "-threads",
    "1",
    "-f",
    "null",
    "-",
  ]);
  return value;
}
