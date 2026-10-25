import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { MediaInspection, MediaProbePort } from "../../application/media-service";

const execFileAsync = promisify(execFile);
const MAX_MEDIA_BYTES = 104_857_600;
const PROCESS_TIMEOUT_MS = 15_000;
const MAX_OUTPUT = 64 * 1024;

function assertSafeInspection(value: MediaInspection) {
  if (!Number.isSafeInteger(value.width) || !Number.isSafeInteger(value.height) || value.width! < 1 || value.height! < 1 || value.width! > 8192 || value.height! > 8192 || value.width! * value.height! > 40_000_000) throw new Error("Media dimensions are invalid or exceed the processing limit.");
  if (value.durationMs !== undefined && (!Number.isSafeInteger(value.durationMs) || value.durationMs < 1 || value.durationMs > 600_000)) throw new Error("Media duration is invalid or exceeds the processing limit.");
}

export function createDecodedMediaProbe(config: { ffprobePath?: string; ffmpegPath?: string; identifyPath?: string; convertPath?: string } = {}): MediaProbePort {
  const ffprobePath = config.ffprobePath ?? process.env.CREATIVE_FFPROBE_PATH ?? "/usr/bin/ffprobe";
  const ffmpegPath = config.ffmpegPath ?? process.env.CREATIVE_FFMPEG_PATH ?? "/usr/bin/ffmpeg";
  const identifyPath = config.identifyPath ?? process.env.CREATIVE_IDENTIFY_PATH ?? "/usr/bin/identify";
  const convertPath = config.convertPath ?? process.env.CREATIVE_CONVERT_PATH ?? "/usr/bin/convert";
  return {
    async inspect(bytes, hintedMime) {
      if (!(bytes instanceof Uint8Array) || bytes.byteLength < 1 || bytes.byteLength > MAX_MEDIA_BYTES) throw new Error("Media bytes exceed the probe limit.");
      const dir = await mkdtemp(join(tmpdir(), "creative-media-"));
      try {
        const ext = hintedMime === "image/png" ? "png" : hintedMime === "image/webp" ? "webp" : hintedMime === "image/jpeg" ? "jpg" : hintedMime === "video/quicktime" ? "mov" : hintedMime === "video/mp4" ? "mp4" : hintedMime === "audio/mpeg" ? "mp3" : hintedMime === "audio/mp4" ? "m4a" : hintedMime === "audio/wav" ? "wav" : hintedMime === "audio/ogg" ? "ogg" : "webm";
        const path = join(dir, `input.${ext}`);
        await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
        if (hintedMime.startsWith("image/")) {
          const { stdout } = await execFileAsync(identifyPath, ["-limit", "memory", "64MiB", "-limit", "map", "128MiB", "-format", "%m %w %h", path], { timeout: PROCESS_TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true });
          const [format, widthText, heightText] = stdout.trim().split(/\s+/);
          const mimeByFormat: Record<string, MediaInspection["mime"]> = { JPEG: "image/jpeg", PNG: "image/png", WEBP: "image/webp" };
          const mime = format ? mimeByFormat[format.toUpperCase()] : undefined;
          if (!mime || mime !== hintedMime) throw new Error("Image container does not match its declared media type.");
          const width = Number(widthText);
          const height = Number(heightText);
          const result: MediaInspection = { kind: "image", mime, width, height };
          assertSafeInspection(result);
          await execFileAsync(convertPath, ["-limit", "memory", "64MiB", "-limit", "map", "128MiB", path, "-alpha", "off", "-depth", "8", "null:"], { timeout: PROCESS_TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true });
          return result;
        }
        const { stdout } = await execFileAsync(ffprobePath, ["-v", "error", "-show_entries", "format=format_name,duration:stream=codec_type,width,height", "-of", "json", path], { timeout: PROCESS_TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true });
        const result = JSON.parse(stdout) as { format?: { format_name?: string; duration?: string }; streams?: Array<{ codec_type?: string; width?: number; height?: number }> };
        const format = result.format?.format_name ?? "";
        const audio = result.streams?.find((stream) => stream.codec_type === "audio");
        const video = result.streams?.find((stream) => stream.codec_type === "video");
        const isAudio = hintedMime.startsWith("audio/");
        const stream = isAudio ? audio : video;
        if (!stream) throw new Error("Media contains no expected audio/video stream.");
        if (isAudio && hintedMime === "audio/mpeg" && !format.includes("mp3")) throw new Error("Audio container does not match its media type.");
        if (isAudio && hintedMime === "audio/wav" && !format.includes("wav")) throw new Error("Audio container does not match its media type.");
        if (isAudio && hintedMime === "audio/ogg" && !format.includes("ogg")) throw new Error("Audio container does not match its media type.");
        if (isAudio && hintedMime === "audio/webm" && !format.includes("matroska") && !format.includes("webm")) throw new Error("Audio container does not match its media type.");
        if (isAudio && hintedMime === "audio/mp4" && !format.includes("mov")) throw new Error("Audio container does not match its media type.");
        if (!isAudio && !format.split(",").some((name) => ["mov", "mp4"].includes(name))) throw new Error("Video container does not match its media type.");
        const durationMs = Math.round(Number(result.format?.duration) * 1000);
        const value: MediaInspection = {
          kind: isAudio ? "audio" : "video",
          mime: hintedMime as MediaInspection["mime"],
          width: stream.width,
          height: stream.height,
          durationMs,
        };
        if (isAudio) {
          if (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > 60_000) throw new Error("Audio duration must be 60 seconds or less.");
        } else assertSafeInspection(value);
        await execFileAsync(ffmpegPath, ["-v", "error", "-xerror", "-threads", "1", "-i", path, ...(isAudio ? ["-map", "0:a:0"] : ["-map", "0:v:0"]), "-f", "null", "-"], { timeout: PROCESS_TIMEOUT_MS, maxBuffer: MAX_OUTPUT, windowsHide: true });
        return value;
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
