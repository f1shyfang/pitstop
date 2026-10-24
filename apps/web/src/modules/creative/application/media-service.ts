import { Buffer } from "node:buffer";

export type UploadContext =
  | "library"
  | "composer"
  | "custom"
  | "ai_reference"
  | "persona_base"
  | "product_image"
  | "slideshow_member"
  | "demo_video";

export const MAX_IMAGE_BYTES = 10_485_760;
export const MAX_VIDEO_BYTES = 52_428_800;
const IMAGE_CONTEXTS = new Set<UploadContext>([
  "ai_reference",
  "persona_base",
  "product_image",
  "slideshow_member",
]);
const VIDEO_CONTEXTS = new Set<UploadContext>(["demo_video"]);

export type MediaKind = "image" | "video";
export type MediaInspection = {
  kind: MediaKind;
  mime: "image/jpeg" | "image/png" | "image/webp" | "video/mp4" | "video/quicktime";
  width?: number;
  height?: number;
  durationMs?: number;
};

export interface MediaQuotaPort {
  reserve(input: { workspaceId: string; actorId: string; bytes: number; reservationKey: string }): Promise<{ id: string }>;
  commit(reservationId: string, actualBytes: number): Promise<void>;
  release(reservationId: string): Promise<void>;
}

export interface PrivateObjectStoragePort {
  begin(input: { workspaceId: string; uploadId: string; context: UploadContext; expiresAt: Date }): Promise<{ objectKey: string; uploadUrl: string; uploadToken: string; uploadHeaders: Record<string, string> }>;
  readForVerification(input: { workspaceId: string; objectKey: string; uploadToken: string }): Promise<Uint8Array>;
  remove(input: { workspaceId: string; objectKey: string }): Promise<void>;
  issueRead(input: { workspaceId: string; objectKey: string; ttlSeconds: number }): Promise<string>;
}

export interface MediaProbePort {
  inspect(bytes: Uint8Array, hintedMime: MediaInspection["mime"]): Promise<MediaInspection>;
}

export interface MediaUploadRepository {
  createStaging(input: {
    workspaceId: string;
    actorId: string;
    uploadId: string;
    objectKey: string;
    context: UploadContext;
    declaredBytes: number;
    reservationId: string;
    expiresAt: Date;
  }): Promise<void>;
  getStaging(input: { workspaceId: string; uploadId: string }): Promise<{
    objectKey: string;
    context: UploadContext;
    declaredBytes: number;
    reservationId: string;
    expiresAt: Date;
    status: "staging" | "validating" | "ready" | "rejected" | "archived";
    byteSize?: number;
    mime?: string;
    checksumSha256?: string;
    width?: number;
    height?: number;
    durationMs?: number;
  } | null>;
  claimFinalize(input: { workspaceId: string; uploadId: string }): Promise<boolean>;
  markReady(input: {
    workspaceId: string;
    uploadId: string;
    byteSize: number;
    mime: MediaInspection["mime"];
    checksumSha256: string;
    width?: number;
    height?: number;
    durationMs?: number;
  }): Promise<void>;
  markRejected(input: { workspaceId: string; uploadId: string; code: string }): Promise<void>;
  listReady(input: { workspaceId: string; limit: number; cursor?: { createdAt: string; id: string }; search?: string }): Promise<Array<{
    id: string;
    context: UploadContext;
    byteSize: number;
    mime: string;
    checksumSha256: string;
    width: number | null;
    height: number | null;
    durationMs: number | null;
    version: number;
    createdAt: string;
  }>>;
}

export class MediaValidationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "MediaValidationError";
  }
}

function sniff(bytes: Uint8Array): MediaInspection["mime"] | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)) return "image/png";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" && String.fromCharCode(...bytes.slice(8, 12)) === "WEBP") return "image/webp";
  if (bytes.length >= 12 && String.fromCharCode(...bytes.slice(4, 8)) === "ftyp") {
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    if (brand === "qt  ") return "video/quicktime";
    if (["isom", "iso2", "mp41", "mp42", "M4V ", "avc1"].includes(brand)) return "video/mp4";
  }
  return null;
}

function kindFor(mime: string): MediaKind {
  return mime.startsWith("image/") ? "image" : "video";
}

export function createMediaService(dependencies: {
  repository: MediaUploadRepository;
  storage: PrivateObjectStoragePort;
  quota: MediaQuotaPort;
  probe: MediaProbePort;
  now?: () => Date;
  createId?: () => string;
  digest?: (bytes: Uint8Array) => Promise<string>;
}) {
  const now = dependencies.now ?? (() => new Date());
  const createId = dependencies.createId ?? (() => crypto.randomUUID());
  const digest = dependencies.digest ?? (async (bytes) => {
    const hash = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer);
    return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  });

  return {
    async listReady(input: { workspaceId: string; limit?: number; cursor?: string; search?: string }) {
      const limit = input.limit ?? 24;
      const search = input.search?.trim() ?? "";
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || search.length > 200) {
        throw new MediaValidationError("invalid_list", "Media list query is invalid.");
      }
      let cursor: { createdAt: string; id: string } | undefined;
      if (input.cursor) {
        try {
          const decoded = JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8")) as Record<string, unknown>;
          if (typeof decoded.createdAt !== "string" || !Number.isFinite(Date.parse(decoded.createdAt)) || typeof decoded.id !== "string" || !/^[0-9a-f-]{36}$/i.test(decoded.id)) throw new Error("invalid cursor");
          cursor = { createdAt: decoded.createdAt, id: decoded.id };
        } catch {
          throw new MediaValidationError("invalid_cursor", "Media page cursor is invalid.");
        }
      }
      const rows = await dependencies.repository.listReady({ workspaceId: input.workspaceId, limit: limit + 1, cursor, search: search || undefined });
      const hasMore = rows.length > limit;
      const media = rows.slice(0, limit);
      const last = media.at(-1);
      const nextCursor = hasMore && last ? Buffer.from(JSON.stringify({ createdAt: last.createdAt, id: last.id })).toString("base64url") : null;
      return { media, nextCursor };
    },

    async beginUpload(input: {
      workspaceId: string;
      actorId: string;
      context: UploadContext;
      declaredBytes: number;
    }) {
      if (!["library", "composer", "custom", "ai_reference", "persona_base", "product_image", "slideshow_member", "demo_video"].includes(input.context)) {
        throw new MediaValidationError("invalid_context", "This upload context is not supported.");
      }
      if (!Number.isSafeInteger(input.declaredBytes) || input.declaredBytes <= 0) {
        throw new MediaValidationError("invalid_size", "Select a non-empty file.");
      }
      const maxBytes = IMAGE_CONTEXTS.has(input.context) ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
      if (input.declaredBytes > maxBytes) {
        throw new MediaValidationError("size_limit", IMAGE_CONTEXTS.has(input.context) ? "Images must be 10 MiB or smaller." : "Uploads must be 50 MiB or smaller.");
      }
      const uploadId = createId();
      const expiresAt = new Date(now().getTime() + 15 * 60_000);
      const reservation = await dependencies.quota.reserve({
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        bytes: input.declaredBytes,
        reservationKey: `creative:upload:${uploadId}`,
      });
      let session: Awaited<ReturnType<PrivateObjectStoragePort["begin"]>> | undefined;
      try {
        session = await dependencies.storage.begin({
          workspaceId: input.workspaceId,
          uploadId,
          context: input.context,
          expiresAt,
        });
        await dependencies.repository.createStaging({
          ...input,
          uploadId,
          objectKey: session.objectKey,
          reservationId: reservation.id,
          expiresAt,
        });
        return { uploadId, uploadUrl: session.uploadUrl, uploadHeaders: session.uploadHeaders, uploadToken: session.uploadToken, expiresAt: expiresAt.toISOString() };
      } catch (error) {
        // A failed DB insert must not leave an untracked private object behind.
        // Keep the quota reservation if deletion cannot be confirmed; a durable
        // cleanup reconciler can release it after the object is gone.
        if (session) {
          try {
            await dependencies.storage.remove({ workspaceId: input.workspaceId, objectKey: session.objectKey });
            await dependencies.quota.release(reservation.id);
          } catch {
            // The original failure is the useful error. Reservation remains held.
          }
        } else {
          await dependencies.quota.release(reservation.id);
        }
        throw error;
      }
    },

    async finalizeUpload(input: { workspaceId: string; uploadId: string; uploadToken: string }) {
      const stored = await dependencies.repository.getStaging({ workspaceId: input.workspaceId, uploadId: input.uploadId });
      if (!stored) throw new MediaValidationError("not_found", "Upload not found.");
      if (stored.status === "ready") return stored;
      if (stored.status !== "staging" || stored.expiresAt <= now()) {
        throw new MediaValidationError("not_finalizable", "This upload session has expired or is already being checked.");
      }
      if (!(await dependencies.repository.claimFinalize({ workspaceId: input.workspaceId, uploadId: input.uploadId }))) {
        const latest = await dependencies.repository.getStaging({ workspaceId: input.workspaceId, uploadId: input.uploadId });
        if (latest?.status === "ready") return latest;
        throw new MediaValidationError("finalize_in_progress", "This upload is already being verified.");
      }
      let reservationCommitStarted = false;
      try {
        const bytes = await dependencies.storage.readForVerification({
          workspaceId: input.workspaceId,
          objectKey: stored.objectKey,
          uploadToken: input.uploadToken,
        });
        if (bytes.byteLength !== stored.declaredBytes) throw new MediaValidationError("size_mismatch", "The uploaded file size does not match the upload request.");
        const detectedMime = sniff(bytes);
        if (!detectedMime) throw new MediaValidationError("unsupported_media", "Use a supported JPG, PNG, WebP, MP4, or MOV file.");
        const kind = kindFor(detectedMime);
        const maxBytes = kind === "image" ? MAX_IMAGE_BYTES : MAX_VIDEO_BYTES;
        if (bytes.byteLength > maxBytes) throw new MediaValidationError("size_limit", "This file exceeds its media type size limit.");
        if (IMAGE_CONTEXTS.has(stored.context) && kind !== "image") throw new MediaValidationError("image_required", "This step only accepts images.");
        if (VIDEO_CONTEXTS.has(stored.context) && kind !== "video") throw new MediaValidationError("video_required", "This step only accepts MP4 or MOV videos.");
        const inspected = await dependencies.probe.inspect(bytes, detectedMime);
        if (inspected.kind !== kind || inspected.mime !== detectedMime) throw new MediaValidationError("content_mismatch", "The file content does not match its media container.");
        if (kind === "image" && (!Number.isSafeInteger(inspected.width) || !Number.isSafeInteger(inspected.height) || inspected.width! <= 0 || inspected.height! <= 0 || inspected.width! * inspected.height! > 40_000_000 || inspected.width! > 4096 || inspected.height! > 4096)) {
          throw new MediaValidationError("image_dimensions", "This image is too large to safely process.");
        }
        if (kind === "video" && (!Number.isSafeInteger(inspected.width) || !Number.isSafeInteger(inspected.height) || !Number.isSafeInteger(inspected.durationMs) || inspected.width! <= 0 || inspected.height! <= 0 || inspected.durationMs! <= 0 || inspected.width! > 4096 || inspected.height! > 4096 || inspected.durationMs! > 600_000)) {
          throw new MediaValidationError("video_dimensions", "This video is too long or too large to safely process.");
        }
        const checksumSha256 = await digest(bytes);
        // Commit quota before making verified bytes visible as ready.
        reservationCommitStarted = true;
        await dependencies.quota.commit(stored.reservationId, bytes.byteLength);
        await dependencies.repository.markReady({
          workspaceId: input.workspaceId,
          uploadId: input.uploadId,
          byteSize: bytes.byteLength,
          mime: inspected.mime,
          checksumSha256,
          width: inspected.width,
          height: inspected.height,
          durationMs: inspected.durationMs,
        });
        return await dependencies.repository.getStaging({ workspaceId: input.workspaceId, uploadId: input.uploadId });
      } catch (error) {
        // A DB error after quota commit leaves the row in `validating` for
        // reconciliation. Do not delete usable bytes or attempt to release a
        // committed reservation.
        if (reservationCommitStarted) throw error;
        const code = error instanceof MediaValidationError ? error.code : "verification_failed";
        await dependencies.repository.markRejected({ workspaceId: input.workspaceId, uploadId: input.uploadId, code });
        try {
          await dependencies.storage.remove({ workspaceId: input.workspaceId, objectKey: stored.objectKey });
          await dependencies.quota.release(stored.reservationId);
        } catch {
          // Never free quota while staged bytes may still exist.
        }
        throw error;
      }
    },

    async issueRead(input: { workspaceId: string; uploadId: string }) {
      const media = await dependencies.repository.getStaging(input);
      if (!media || media.status !== "ready") throw new MediaValidationError("not_ready", "Verified media is unavailable.");
      const url = await dependencies.storage.issueRead({ workspaceId: input.workspaceId, objectKey: media.objectKey, ttlSeconds: 120 });
      return { url, expiresInSeconds: 120 };
    },
  };
}

