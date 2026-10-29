import type { CreativeTransaction } from "../domain/contracts";
import type { MediaInspection, UploadContext } from "./media-service";

export type ReadyMediaPurpose =
  | "pronunciation_audio"
  | "demo_video"
  | "image"
  | "video";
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
    !row.storage_version
  )
    return null;
  const bytes = Number(row.byte_size);
  if (input.purpose === "pronunciation_audio") {
    if (
      row.context !== "pronunciation_audio" ||
      !row.mime.startsWith("audio/") ||
      bytes > 10_485_760 ||
      !row.duration_ms ||
      row.duration_ms > 60_000
    )
      return null;
  } else if (input.purpose === "demo_video") {
    if (
      row.context !== "demo_video" ||
      !["video/mp4", "video/quicktime"].includes(row.mime) ||
      bytes > 104_857_600 ||
      !row.duration_ms ||
      row.duration_ms > 30_000
    )
      return null;
  } else if (input.purpose === "image") {
    if (!row.mime.startsWith("image/") || bytes > 10_485_760) return null;
  } else if (
    !row.mime.startsWith("video/") ||
    bytes > 52_428_800 ||
    !row.duration_ms ||
    row.duration_ms > 600_000
  )
    return null;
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
