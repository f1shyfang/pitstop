import { Buffer } from "node:buffer";

export type UploadContext =
  | "library"
  | "composer"
  | "custom"
  | "ai_reference"
  | "persona_base"
  | "product_image"
  | "slideshow_member"
  | "demo_video"
  | "pronunciation_audio"
  | "generated_output";
// Generated outputs are server-created only; client upload contexts stay enumerated in the handler.

export const MAX_IMAGE_BYTES = 10_485_760;
export const MAX_VIDEO_BYTES = 52_428_800;
export const MAX_DEMO_VIDEO_BYTES = 104_857_600;
export const MAX_LIBRARY_VIDEO_DURATION_MS = 180_000;
const MAX_OTHER_VIDEO_DURATION_MS = 600_000;
const IMAGE_CONTEXTS = new Set<UploadContext>([
  "ai_reference",
  "persona_base",
  "product_image",
  "slideshow_member",
]);
const VIDEO_CONTEXTS = new Set<UploadContext>(["demo_video"]);
const AUDIO_CONTEXTS = new Set<UploadContext>(["pronunciation_audio"]);

export type MediaKind = "image" | "video" | "audio";
export type MediaInspection = {
  kind: MediaKind;
  mime:
    | "image/jpeg"
    | "image/png"
    | "image/webp"
    | "video/mp4"
    | "video/quicktime"
    | "audio/mpeg"
    | "audio/mp4"
    | "audio/wav"
    | "audio/ogg"
    | "audio/webm";
  width?: number;
  height?: number;
  durationMs?: number;
};
export type MultipartPart = { partNumber: number; etag: string };
export type SignedMultipartPart = {
  partNumber: number;
  url: string;
  headers: Record<string, string>;
};
export type MediaRecoveryLease = {
  token: string;
  fence: number;
  leaseUntil: Date;
};
export type MediaRangeRead = {
  bytes: Uint8Array;
  start: number;
  endInclusive: number;
  totalBytes: number;
  objectVersion: string;
  checksumSha256: string;
};
export type RecoverableMediaUpload = {
  workspaceId: string;
  actorId: string;
  id: string;
  objectKey: string;
  context: UploadContext;
  declaredBytes: number;
  reservationId: string | null;
  reservationKey: string;
  quotaState: string;
  uploadState: string;
  multipartState: string;
  multipartUploadId?: string;
  partSize: number;
  expectedParts: number;
  status: string;
  expiresAt: Date;
  storageVersion?: string;
  byteSize?: number;
  mime?: MediaInspection["mime"];
  checksumSha256?: string;
  width?: number;
  height?: number;
  durationMs?: number;
  recoveryLeaseToken?: string;
  recoveryLeaseUntil?: Date;
  recoveryFence?: number;
};

export interface MediaQuotaPort {
  reserve(input: {
    workspaceId: string;
    actorId: string;
    bytes: number;
    reservationKey: string;
  }): Promise<{ id: string }>;
  commit(reservationId: string, actualBytes: number): Promise<void>;
  release(reservationId: string): Promise<void>;
  lookup(input: {
    workspaceId: string;
    reservationId?: string;
    reservationKey: string;
  }): Promise<{
    state: "held" | "committed" | "released" | "deleted" | "absent" | "unknown";
    reservationId?: string;
    actualBytes?: string;
  }>;
}

export interface PrivateObjectStoragePort {
  uploadKey(input: { workspaceId: string; uploadId: string }): string;
  begin(input: {
    workspaceId: string;
    uploadId: string;
    context: UploadContext;
    declaredBytes: number;
    expiresAt: Date;
  }): Promise<{
    objectKey: string;
    multipartUploadId: string;
    partSize: number;
    expectedParts: number;
    parts: SignedMultipartPart[];
    storageOrigin: string;
    uploadToken: string;
    uploadTokenHash: string;
  }>;
  /** Verifies S3 ListParts and completes only from the server. */
  sealAndReadForVerification(input: {
    workspaceId: string;
    uploadId: string;
    objectKey: string;
    multipartUploadId: string;
    uploadToken: string;
    parts: MultipartPart[];
    maxBytes: number;
  }): Promise<{ bytes: Uint8Array; objectVersion: string }>;
  remove(input: {
    workspaceId: string;
    objectKey: string;
    objectVersion?: string;
    multipartUploadId?: string;
  }): Promise<{ providerRequestId?: string }>;
  issueRead(input: {
    workspaceId: string;
    objectKey: string;
    objectVersion: string;
    ttlSeconds: number;
  }): Promise<string>;
  putImmutable(input: {
    workspaceId: string;
    bytes: Uint8Array;
    contentType: string;
    idempotencyKey?: string;
  }): Promise<{ objectKey: string; objectVersion: string }>;
  immutableKey(input: { workspaceId: string; idempotencyKey: string }): string;
  readImmutable(input: {
    workspaceId: string;
    objectKey: string;
    objectVersion: string;
    maxBytes: number;
  }): Promise<Uint8Array>;
  readRange(input: {
    workspaceId: string;
    objectKey: string;
    objectVersion: string;
    start: number;
    endInclusive: number;
    maxBytes: number;
    expectedChecksumSha256: string;
  }): Promise<MediaRangeRead>;
  readRangeImmutable(input: {
    workspaceId: string;
    objectKey: string;
    objectVersion: string;
    start: number;
    endExclusive: number;
    maxBytes: number;
    expectedChecksumSha256: string;
  }): Promise<MediaRangeRead>;
  recoverMultipart(input: {
    workspaceId: string;
    uploadId: string;
    objectKey: string;
    multipartUploadId?: string;
    declaredBytes: number;
    partSize: number;
    expectedParts: number;
    maxBytes: number;
  }): Promise<
    | { state: "complete"; bytes: Uint8Array; objectVersion: string }
    | { state: "incomplete" }
  >;
}

export interface MediaProbePort {
  inspect(
    bytes: Uint8Array,
    hintedMime: MediaInspection["mime"],
  ): Promise<MediaInspection>;
}

export interface MediaUploadRepository {
  createIntent(input: {
    workspaceId: string;
    actorId: string;
    uploadId: string;
    objectKey: string;
    context: UploadContext;
    declaredBytes: number;
    reservationKey: string;
    expiresAt: Date;
  }): Promise<void>;
  markReserved(input: {
    workspaceId: string;
    uploadId: string;
    reservationId: string;
  }): Promise<void>;
  markMultipartCreating(input: {
    workspaceId: string;
    uploadId: string;
  }): Promise<void>;
  markUploadStaging(input: {
    workspaceId: string;
    uploadId: string;
    uploadTokenHash: string;
    multipartUploadId: string;
    partSize: number;
    expectedParts: number;
  }): Promise<void>;
  createStaging(input: {
    workspaceId: string;
    actorId: string;
    uploadId: string;
    objectKey: string;
    context: UploadContext;
    declaredBytes: number;
    reservationId: string;
    reservationKey?: string;
    uploadState?: string;
    quotaState?: string;
    uploadTokenHash?: string;
    multipartUploadId?: string;
    multipartState?: string;
    partSize?: number;
    expectedParts?: number;
    expiresAt: Date;
  }): Promise<void>;
  getStaging(input: { workspaceId: string; uploadId: string }): Promise<{
    id: string;
    actorId?: string;
    objectKey: string;
    context: UploadContext;
    declaredBytes: number;
    reservationId: string | null;
    uploadTokenHash?: string;
    multipartUploadId?: string;
    multipartState?: string;
    partSize?: number;
    expectedParts?: number;
    expiresAt: Date;
    status: "staging" | "validating" | "ready" | "rejected" | "archived";
    version: number;
    storageVersion?: string;
    byteSize?: number;
    mime?: string;
    checksumSha256?: string;
    width?: number;
    height?: number;
    durationMs?: number;
  } | null>;
  getReadyForAccess(input: {
    workspaceId: string;
    uploadId: string;
    expectedVersion: number;
  }): Promise<{
    id: string;
    objectKey: string;
    context: UploadContext;
    status: "ready";
    version: number;
    storageVersion: string;
    byteSize: number;
    mime: string;
  } | null>;
  claimFinalize(input: {
    workspaceId: string;
    uploadId: string;
    uploadTokenHash: string;
    leaseToken: string;
    leaseUntil: Date;
  }): Promise<MediaRecoveryLease | null>;
  releaseFinalizeClaim(input: {
    workspaceId: string;
    uploadId: string;
    lease: MediaRecoveryLease;
  }): Promise<void>;
  markReady(input: {
    workspaceId: string;
    uploadId: string;
    byteSize: number;
    mime: MediaInspection["mime"];
    checksumSha256: string;
    width?: number;
    height?: number;
    durationMs?: number;
    storageVersion: string;
    lease?: MediaRecoveryLease;
  }): Promise<void>;
  recordVerified(input: {
    workspaceId: string;
    uploadId: string;
    byteSize: number;
    mime: MediaInspection["mime"];
    checksumSha256: string;
    width?: number;
    height?: number;
    durationMs?: number;
    storageVersion: string;
    lease?: MediaRecoveryLease;
  }): Promise<void>;
  markCleanupPending(input: {
    workspaceId: string;
    uploadId: string;
    code: string;
    storageVersion?: string;
    lease?: MediaRecoveryLease;
  }): Promise<void>;
  markQuotaState(input: {
    workspaceId: string;
    uploadId: string;
    state: "committed" | "released" | "deleted" | "unknown";
    lease?: MediaRecoveryLease;
  }): Promise<void>;
  finishCleanup(input: {
    workspaceId: string;
    uploadId: string;
    state: "released" | "committed" | "deleted" | "unknown";
    lease?: MediaRecoveryLease;
  }): Promise<void>;
  recordEffectIntent(input: {
    workspaceId: string;
    actorId: string;
    uploadId: string;
    effectKind: "delete";
    reservationKey: string;
    objectKey: string;
    objectVersion: string | null;
    multipartUploadId?: string;
    commandBindingSha256: string;
    lease: MediaRecoveryLease;
  }): Promise<{
    id: string;
    outcome: "intent" | "unknown" | "deleted";
    providerRequestId?: string;
  }>;
  recordEffectReceipt(input: {
    workspaceId: string;
    actorId: string;
    uploadId: string;
    effectKind: "delete";
    reservationKey: string;
    objectKey: string;
    objectVersion: string | null;
    multipartUploadId?: string;
    commandBindingSha256: string;
    providerRequestId: string;
    outcome: "deleted";
    lease: MediaRecoveryLease;
  }): Promise<void>;
  registerVerifiedOutput(input: {
    workspaceId: string;
    actorId: string;
    assetId: string;
    sourceJobId: string;
    objectKey: string;
    objectVersion: string;
    bytes: number;
    mime: MediaInspection["mime"];
    checksumSha256: string;
    width?: number;
    height?: number;
    durationMs?: number;
    reservationId: string;
  }): Promise<{
    id: string;
    version: number;
    status: "ready";
    context: "generated_output";
  }>;
  listRecoverable(input: { limit: number }): Promise<RecoverableMediaUpload[]>;
  markRejected(input: {
    workspaceId: string;
    uploadId: string;
    code: string;
  }): Promise<void>;
  listReady(input: {
    workspaceId: string;
    limit: number;
    cursor?: { createdAt: string; id: string };
    search?: string;
    context?: UploadContext;
  }): Promise<
    Array<{
      id: string;
      status: "ready";
      context: UploadContext;
      byteSize: number;
      mime: string;
      checksumSha256: string;
      width: number | null;
      height: number | null;
      durationMs: number | null;
      version: number;
      createdAt: string;
    }>
  >;
}

export class MediaValidationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "MediaValidationError";
  }
}

function sniff(bytes: Uint8Array): MediaInspection["mime"] | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  )
    return "image/jpeg";
  if (
    bytes.length >= 8 &&
    [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)
  )
    return "image/png";
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
  )
    return "image/webp";
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(4, 8)) === "ftyp"
  ) {
    const brand = String.fromCharCode(...bytes.slice(8, 12));
    if (brand === "qt  ") return "video/quicktime";
    if (["M4A ", "M4B ", "F4A "].includes(brand)) return "audio/mp4";
    if (["isom", "iso2", "mp41", "mp42", "M4V ", "avc1"].includes(brand))
      return "video/mp4";
  }
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.slice(8, 12)) === "WAVE"
  )
    return "audio/wav";
  if (bytes.length >= 4 && String.fromCharCode(...bytes.slice(0, 4)) === "OggS")
    return "audio/ogg";
  if (bytes.length >= 3 && String.fromCharCode(...bytes.slice(0, 3)) === "ID3")
    return "audio/mpeg";
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0)
    return "audio/mpeg";
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  )
    return "audio/webm";
  return null;
}

function kindFor(mime: string): MediaKind {
  return mime.startsWith("image/")
    ? "image"
    : mime.startsWith("audio/")
      ? "audio"
      : "video";
}

export async function inspectMediaBytes(
  bytes: Uint8Array,
  context: UploadContext,
  probe: MediaProbePort,
): Promise<MediaInspection> {
  if (!Number.isSafeInteger(bytes.byteLength) || bytes.byteLength < 1)
    throw new MediaValidationError(
      "invalid_size",
      "Select a non-empty media file.",
    );
  const detectedMime = sniff(bytes);
  if (!detectedMime)
    throw new MediaValidationError(
      "unsupported_media",
      "Use a supported JPG, PNG, WebP, MP4, MOV, MP3, M4A, WAV, OGG, or WebM file.",
    );
  const kind = kindFor(detectedMime);
  const maxBytes =
    kind === "image" || kind === "audio"
      ? MAX_IMAGE_BYTES
      : context === "demo_video"
        ? MAX_DEMO_VIDEO_BYTES
        : MAX_VIDEO_BYTES;
  if (bytes.byteLength > maxBytes)
    throw new MediaValidationError(
      "size_limit",
      "This file exceeds its media type size limit.",
    );
  if (IMAGE_CONTEXTS.has(context) && kind !== "image")
    throw new MediaValidationError(
      "image_required",
      "This step only accepts images.",
    );
  if (VIDEO_CONTEXTS.has(context) && kind !== "video")
    throw new MediaValidationError(
      "video_required",
      "This step only accepts MP4 or MOV videos.",
    );
  if (AUDIO_CONTEXTS.has(context) && kind !== "audio")
    throw new MediaValidationError(
      "audio_required",
      "This step only accepts supported audio files.",
    );
  if (kind === "audio" && !AUDIO_CONTEXTS.has(context))
    throw new MediaValidationError(
      "audio_context_required",
      "Audio references must use the pronunciation audio upload step.",
    );
  const inspected = await probe.inspect(bytes, detectedMime);
  if (inspected.kind !== kind || inspected.mime !== detectedMime)
    throw new MediaValidationError(
      "content_mismatch",
      "The file content does not match its media container.",
    );
  if (
    kind === "image" &&
    (!Number.isSafeInteger(inspected.width) ||
      !Number.isSafeInteger(inspected.height) ||
      inspected.width! <= 0 ||
      inspected.height! <= 0 ||
      inspected.width! * inspected.height! > 40_000_000 ||
      inspected.width! > 4096 ||
      inspected.height! > 4096)
  ) {
    throw new MediaValidationError(
      "image_dimensions",
      "This image is too large to safely process.",
    );
  }
  if (
    kind === "video" &&
    (!Number.isSafeInteger(inspected.width) ||
      !Number.isSafeInteger(inspected.height) ||
      !Number.isSafeInteger(inspected.durationMs) ||
      inspected.width! <= 0 ||
      inspected.height! <= 0 ||
      inspected.durationMs! <= 0 ||
      inspected.width! > 4096 ||
      inspected.height! > 4096 ||
      inspected.durationMs! > 600_000)
  ) {
    throw new MediaValidationError(
      "video_dimensions",
      "This video is too long or too large to safely process.",
    );
  }
  const maxDuration =
    context === "demo_video"
      ? 30_000
      : context === "library"
        ? MAX_LIBRARY_VIDEO_DURATION_MS
        : MAX_OTHER_VIDEO_DURATION_MS;
  if (kind === "video" && inspected.durationMs! > maxDuration)
    throw new MediaValidationError(
      "video_duration",
      `This video must be ${maxDuration === 30_000 ? "30 seconds" : maxDuration === MAX_LIBRARY_VIDEO_DURATION_MS ? "180 seconds" : "10 minutes"} or shorter.`,
    );
  if (
    kind === "audio" &&
    (!Number.isSafeInteger(inspected.durationMs) ||
      inspected.durationMs! <= 0 ||
      inspected.durationMs! > 60_000)
  )
    throw new MediaValidationError(
      "audio_duration",
      "Audio must be 60 seconds or shorter.",
    );
  return inspected;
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
  const digest =
    dependencies.digest ??
    (async (bytes) => {
      const hash = await crypto.subtle.digest(
        "SHA-256",
        new Uint8Array(bytes).buffer,
      );
      return Array.from(new Uint8Array(hash), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    });

  return {
    async listReady(input: {
      workspaceId: string;
      limit?: number;
      cursor?: string;
      search?: string;
      context?: UploadContext;
    }) {
      const limit = input.limit ?? 24;
      const search = input.search?.trim() ?? "";
      if (
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > 100 ||
        search.length > 200
      ) {
        throw new MediaValidationError(
          "invalid_list",
          "Media list query is invalid.",
        );
      }
      let cursor: { createdAt: string; id: string } | undefined;
      if (input.cursor) {
        try {
          const decoded = JSON.parse(
            Buffer.from(input.cursor, "base64url").toString("utf8"),
          ) as Record<string, unknown>;
          if (
            typeof decoded.createdAt !== "string" ||
            !Number.isFinite(Date.parse(decoded.createdAt)) ||
            typeof decoded.id !== "string" ||
            !/^[0-9a-f-]{36}$/i.test(decoded.id)
          )
            throw new Error("invalid cursor");
          cursor = { createdAt: decoded.createdAt, id: decoded.id };
        } catch {
          throw new MediaValidationError(
            "invalid_cursor",
            "Media page cursor is invalid.",
          );
        }
      }
      const rows = await dependencies.repository.listReady({
        workspaceId: input.workspaceId,
        limit: limit + 1,
        cursor,
        search: search || undefined,
        context: input.context,
      });
      const hasMore = rows.length > limit;
      const media = rows.slice(0, limit);
      const last = media.at(-1);
      const nextCursor =
        hasMore && last
          ? Buffer.from(
              JSON.stringify({ createdAt: last.createdAt, id: last.id }),
            ).toString("base64url")
          : null;
      return { media, nextCursor };
    },

    async beginUpload(input: {
      workspaceId: string;
      actorId: string;
      context: UploadContext;
      declaredBytes: number;
    }) {
      if (
        ![
          "library",
          "composer",
          "custom",
          "ai_reference",
          "persona_base",
          "product_image",
          "slideshow_member",
          "demo_video",
          "pronunciation_audio",
        ].includes(input.context)
      ) {
        throw new MediaValidationError(
          "invalid_context",
          "This upload context is not supported.",
        );
      }
      if (
        !Number.isSafeInteger(input.declaredBytes) ||
        input.declaredBytes <= 0
      ) {
        throw new MediaValidationError(
          "invalid_size",
          "Select a non-empty file.",
        );
      }
      const maxBytes =
        IMAGE_CONTEXTS.has(input.context) || AUDIO_CONTEXTS.has(input.context)
          ? MAX_IMAGE_BYTES
          : input.context === "demo_video"
            ? MAX_DEMO_VIDEO_BYTES
            : MAX_VIDEO_BYTES;
      if (input.declaredBytes > maxBytes) {
        throw new MediaValidationError(
          "size_limit",
          IMAGE_CONTEXTS.has(input.context) || AUDIO_CONTEXTS.has(input.context)
            ? "Images and audio must be 10 MiB or smaller."
            : input.context === "demo_video"
              ? "Demo videos must be 100 MiB or smaller."
              : "Videos must be 50 MiB or smaller.",
        );
      }
      const uploadId = createId();
      const expiresAt = new Date(now().getTime() + 15 * 60_000);
      const reservationKey = `creative:upload:${uploadId}`;
      const objectKey = dependencies.storage.uploadKey({
        workspaceId: input.workspaceId,
        uploadId,
      });
      await dependencies.repository.createIntent({
        ...input,
        uploadId,
        objectKey,
        reservationKey,
        expiresAt,
      });
      const reservation = await dependencies.quota.reserve({
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        bytes: input.declaredBytes,
        reservationKey,
      });
      await dependencies.repository.markReserved({
        workspaceId: input.workspaceId,
        uploadId,
        reservationId: reservation.id,
      });
      let session:
        | Awaited<ReturnType<PrivateObjectStoragePort["begin"]>>
        | undefined;
      try {
        await dependencies.repository.markMultipartCreating({
          workspaceId: input.workspaceId,
          uploadId,
        });
        session = await dependencies.storage.begin({
          workspaceId: input.workspaceId,
          uploadId,
          context: input.context,
          declaredBytes: input.declaredBytes,
          expiresAt,
        });
        if (session.objectKey !== objectKey)
          throw new Error(
            "Storage upload key does not match its durable intent.",
          );
        await dependencies.repository.markUploadStaging({
          workspaceId: input.workspaceId,
          uploadId,
          uploadTokenHash: session.uploadTokenHash,
          multipartUploadId: session.multipartUploadId,
          partSize: session.partSize,
          expectedParts: session.expectedParts,
        });
        return {
          uploadId,
          partSize: session.partSize,
          expectedParts: session.expectedParts,
          parts: session.parts,
          storageOrigin: session.storageOrigin,
          uploadToken: session.uploadToken,
          expiresAt: expiresAt.toISOString(),
        };
      } catch (error) {
        // A failed DB insert must not leave an untracked private object behind.
        // Keep the quota reservation if deletion cannot be confirmed; a durable
        // cleanup reconciler can release it after the object is gone.
        // The initializing row remains durable. Reconciliation checks the
        // quota outcome and removes any staged object before releasing bytes.
        throw error;
      }
    },

    async finalizeUpload(input: {
      workspaceId: string;
      uploadId: string;
      uploadToken: string;
      parts: MultipartPart[];
    }) {
      const stored = await dependencies.repository.getStaging({
        workspaceId: input.workspaceId,
        uploadId: input.uploadId,
      });
      if (!stored)
        throw new MediaValidationError("not_found", "Upload not found.");
      if (stored.status === "ready") return stored;
      const tokenHash = await digest(
        new TextEncoder().encode(input.uploadToken),
      );
      if (!stored.uploadTokenHash || tokenHash !== stored.uploadTokenHash)
        throw new MediaValidationError("not_found", "Upload not found.");
      if (
        stored.status !== "staging" ||
        stored.expiresAt <= now() ||
        !stored.multipartUploadId
      ) {
        throw new MediaValidationError(
          "not_finalizable",
          "This upload session has expired or is already being checked.",
        );
      }
      if (
        !Number.isSafeInteger(stored.expectedParts) ||
        stored.expectedParts! < 1 ||
        !Array.isArray(input.parts) ||
        input.parts.length !== stored.expectedParts ||
        input.parts.some(
          (part, index) =>
            !Number.isSafeInteger(part.partNumber) ||
            part.partNumber !== index + 1 ||
            typeof part.etag !== "string" ||
            !/^[\w+/=-]{8,128}$/.test(part.etag.replaceAll('"', "")),
        )
      )
        throw new MediaValidationError(
          "invalid_parts",
          "Uploaded part manifest is invalid.",
        );
      const lease = await dependencies.repository.claimFinalize({
        workspaceId: input.workspaceId,
        uploadId: input.uploadId,
        uploadTokenHash: tokenHash,
        leaseToken: createId(),
        leaseUntil: new Date(now().getTime() + 120_000),
      });
      if (!lease) {
        const latest = await dependencies.repository.getStaging({
          workspaceId: input.workspaceId,
          uploadId: input.uploadId,
        });
        if (latest?.status === "ready") return latest;
        throw new MediaValidationError(
          "finalize_in_progress",
          "This upload is already being verified.",
        );
      }
      let reservationCommitStarted = false;
      let multipartCompletionStarted = false;
      let sealedObjectVersion: string | undefined;
      try {
        multipartCompletionStarted = true;
        const sealed = await dependencies.storage.sealAndReadForVerification({
          workspaceId: input.workspaceId,
          uploadId: input.uploadId,
          objectKey: stored.objectKey,
          multipartUploadId: stored.multipartUploadId,
          uploadToken: input.uploadToken,
          parts: input.parts,
          maxBytes:
            IMAGE_CONTEXTS.has(stored.context) ||
            AUDIO_CONTEXTS.has(stored.context)
              ? MAX_IMAGE_BYTES
              : stored.context === "demo_video"
                ? MAX_DEMO_VIDEO_BYTES
                : MAX_VIDEO_BYTES,
        });
        multipartCompletionStarted = false;
        sealedObjectVersion = sealed.objectVersion;
        const bytes = sealed.bytes;
        if (bytes.byteLength !== stored.declaredBytes)
          throw new MediaValidationError(
            "size_mismatch",
            "The uploaded file size does not match the upload request.",
          );
        const inspected = await inspectMediaBytes(
          bytes,
          stored.context,
          dependencies.probe,
        );
        const checksumSha256 = await digest(bytes);
        await dependencies.repository.recordVerified({
          workspaceId: input.workspaceId,
          uploadId: input.uploadId,
          byteSize: bytes.byteLength,
          mime: inspected.mime,
          checksumSha256,
          width: inspected.width,
          height: inspected.height,
          durationMs: inspected.durationMs,
          storageVersion: sealed.objectVersion,
          lease,
        });
        // Commit quota before making verified bytes visible as ready.
        if (!stored.reservationId)
          throw new Error("Verified media has no persisted quota reservation.");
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
          storageVersion: sealed.objectVersion,
          lease,
        });
        return await dependencies.repository.getStaging({
          workspaceId: input.workspaceId,
          uploadId: input.uploadId,
        });
      } catch (error) {
        // A DB error after quota commit leaves the row in `validating` for
        // reconciliation. Do not delete usable bytes or attempt to release a
        // committed reservation.
        if (error instanceof MediaValidationError)
          multipartCompletionStarted = false;
        if (reservationCommitStarted || multipartCompletionStarted) throw error;
        const code =
          error instanceof MediaValidationError
            ? error.code
            : "verification_failed";
        await dependencies.repository.markCleanupPending({
          workspaceId: input.workspaceId,
          uploadId: input.uploadId,
          code,
          storageVersion: sealedObjectVersion,
          lease,
        });
        try {
          const deleteIntent = stored.actorId
            ? {
                workspaceId: input.workspaceId,
                actorId: stored.actorId,
                uploadId: input.uploadId,
                effectKind: "delete" as const,
                reservationKey: `creative:upload:${input.uploadId}`,
                objectKey: stored.objectKey,
                objectVersion: sealedObjectVersion ?? null,
                multipartUploadId: stored.multipartUploadId,
                commandBindingSha256: await digest(
                  new TextEncoder().encode(
                    JSON.stringify({
                      action: "delete",
                      workspaceId: input.workspaceId,
                      uploadId: input.uploadId,
                      actorId: stored.actorId,
                      reservationKey: `creative:upload:${input.uploadId}`,
                      objectKey: stored.objectKey,
                      objectVersion: sealedObjectVersion ?? null,
                      multipartUploadId: stored.multipartUploadId ?? null,
                    }),
                  ),
                ),
                lease,
              }
            : null;
          if (deleteIntent)
            await dependencies.repository.recordEffectIntent(deleteIntent);
          const removal = await dependencies.storage.remove({
            workspaceId: input.workspaceId,
            objectKey: stored.objectKey,
            objectVersion: sealedObjectVersion,
            multipartUploadId: stored.multipartUploadId,
          });
          if (deleteIntent && removal.providerRequestId)
            await dependencies.repository.recordEffectReceipt({
              ...deleteIntent,
              providerRequestId: removal.providerRequestId,
              outcome: "deleted",
            });
          if (stored.reservationId && deleteIntent && removal.providerRequestId)
            await dependencies.quota.release(stored.reservationId);
          const quotaState = await dependencies.quota.lookup({
            workspaceId: input.workspaceId,
            reservationId: stored.reservationId ?? undefined,
            reservationKey: `creative:upload:${input.uploadId}`,
          });
          if (
            quotaState.state === "released" ||
            quotaState.state === "absent"
          ) {
            await dependencies.repository.markQuotaState({
              workspaceId: input.workspaceId,
              uploadId: input.uploadId,
              state: "released",
              lease,
            });
            await dependencies.repository.finishCleanup({
              workspaceId: input.workspaceId,
              uploadId: input.uploadId,
              state: "released",
              lease,
            });
          }
        } catch {
          // Never free quota while staged bytes may still exist.
        }
        throw error;
      } finally {
        await dependencies.repository
          .releaseFinalizeClaim({
            workspaceId: input.workspaceId,
            uploadId: input.uploadId,
            lease,
          })
          .catch(() => {});
      }
    },

    async issueRead(input: {
      workspaceId: string;
      uploadId: string;
      expectedVersion: number;
    }) {
      const media = await dependencies.repository.getReadyForAccess({
        ...input,
        expectedVersion: input.expectedVersion,
      });
      if (
        !media ||
        media.version !== input.expectedVersion ||
        media.status !== "ready" ||
        !media.storageVersion
      )
        throw new MediaValidationError(
          "not_ready",
          "Verified media is unavailable.",
        );
      const url = await dependencies.storage.issueRead({
        workspaceId: input.workspaceId,
        objectKey: media.objectKey,
        objectVersion: media.storageVersion,
        ttlSeconds: 120,
      });
      return { url, expiresInSeconds: 120 };
    },
  };
}
