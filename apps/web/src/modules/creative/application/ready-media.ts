import type { CreativeTransaction } from "../domain/contracts";
import type { MediaInspection, UploadContext } from "./media-service";

export type ReadyMediaPurpose =
  | "pronunciation_audio"
  | "demo_video"
  | "image"
  | "video";
const IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const VIDEO_MIMES = new Set(["video/mp4", "video/quicktime"]);
const AUDIO_MIMES = new Set([
  "audio/mpeg",
  "audio/mp4",
  "audio/wav",
  "audio/ogg",
  "audio/webm",
]);
export type ReadyMediaReference = {
  mediaId: string;
  version: number;
  context: UploadContext;
  purpose: ReadyMediaPurpose;
  mime: MediaInspection["mime"];
  bytes: number;
  checksumSha256: string;
  objectKey: string;
  objectVersion: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
};

/** Resolve an already Identity-scoped media reference in the caller's AppTx. */
export async function resolveReadyMediaReference(
  tx: CreativeTransaction,
  input: {
    workspaceId: string;
    mediaId: string;
    version: number;
    purpose: ReadyMediaPurpose;
  },
): Promise<ReadyMediaReference | null> {
  const [row] = await tx.unsafe<{
    id: string;
    version: number;
    context: UploadContext;
    mime: MediaInspection["mime"] | null;
    byte_size: number | string | null;
    checksum_sha256: string | null;
    object_key: string;
    storage_version: string | null;
    width: number | null;
    height: number | null;
    duration_ms: number | null;
  }>(
    `SELECT id, version, context, mime, byte_size, checksum_sha256, object_key, storage_version, width, height, duration_ms
       FROM creative_media
      WHERE workspace_id = $1 AND id = $2 AND version = $3 AND status = 'ready'
        AND upload_state = 'complete' AND quota_state = 'committed'`,
    [input.workspaceId, input.mediaId, input.version],
  );
  if (
    !row ||
    !row.mime ||
    row.byte_size === null ||
    !row.checksum_sha256 ||
    !row.storage_version ||
    !Number.isSafeInteger(input.version) ||
    input.version < 1 ||
    !Number.isSafeInteger(Number(row.version)) ||
    Number(row.version) !== input.version
  )
    return null;
  const bytes = Number(row.byte_size);
  if (!Number.isSafeInteger(bytes) || bytes < 1) return null;
  const validDimensions =
    Number.isSafeInteger(row.width) &&
    Number.isSafeInteger(row.height) &&
    Number(row.width) > 0 &&
    Number(row.height) > 0 &&
    Number(row.width) <= 4096 &&
    Number(row.height) <= 4096 &&
    Number(row.width) * Number(row.height) <= 40_000_000;
  if (input.purpose === "pronunciation_audio") {
    if (
      row.context !== "pronunciation_audio" ||
      !AUDIO_MIMES.has(row.mime) ||
      bytes > 10_485_760 ||
      !Number.isSafeInteger(row.duration_ms) ||
      Number(row.duration_ms) < 1 ||
      Number(row.duration_ms) > 60_000
    )
      return null;
  } else if (input.purpose === "demo_video") {
    if (
      row.context !== "demo_video" ||
      !VIDEO_MIMES.has(row.mime) ||
      bytes > 104_857_600 ||
      !validDimensions ||
      !Number.isSafeInteger(row.duration_ms) ||
      Number(row.duration_ms) < 1 ||
      Number(row.duration_ms) > 30_000
    )
      return null;
  } else if (input.purpose === "image") {
    if (!IMAGE_MIMES.has(row.mime) || bytes > 10_485_760 || !validDimensions)
      return null;
  } else {
    const maxDurationMs =
      row.context === "library"
        ? 180_000
        : row.context === "demo_video"
          ? 30_000
          : 600_000;
    if (
      !VIDEO_MIMES.has(row.mime) ||
      bytes > 52_428_800 ||
      !validDimensions ||
      !Number.isSafeInteger(row.duration_ms) ||
      Number(row.duration_ms) < 1 ||
      Number(row.duration_ms) > maxDurationMs
    )
      return null;
  }
  return {
    mediaId: row.id,
    version: Number(row.version),
    context: row.context,
    purpose: input.purpose,
    mime: row.mime,
    bytes,
    checksumSha256: row.checksum_sha256,
    objectKey: row.object_key,
    objectVersion: row.storage_version,
    width: row.width,
    height: row.height,
    durationMs: row.duration_ms,
  };
}
