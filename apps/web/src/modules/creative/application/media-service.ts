import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import { z } from "zod";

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
  resume?(input: {
    workspaceId: string;
    uploadId: string;
    objectKey: string;
    multipartUploadId: string;
    context: UploadContext;
    declaredBytes: number;
    expiresAt: Date;
    partSize: number;
    expectedParts: number;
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
    budget?: Readonly<{ deadlineAtMs: number; signal?: AbortSignal }>;
  }): Promise<MediaRangeRead>;
  readRangeImmutable(input: {
    workspaceId: string;
    objectKey: string;
    objectVersion: string;
    start: number;
    endExclusive: number;
    maxBytes: number;
    expectedChecksumSha256: string;
    budget?: Readonly<{ deadlineAtMs: number; signal?: AbortSignal }>;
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
  createIntentOnce?(input: {
    workspaceId: string;
    actorId: string;
    uploadId: string;
    objectKey: string;
    context: UploadContext;
    declaredBytes: number;
    reservationKey: string;
    expiresAt: Date;
  }): Promise<boolean>;
  claimResume?(input: {
    workspaceId: string;
    uploadId: string;
    expectedUploadTokenHash: string;
    leaseToken: string;
    leaseUntil: Date;
  }): Promise<MediaRecoveryLease | null>;
  persistResume?(input: {
    workspaceId: string;
    uploadId: string;
    lease: MediaRecoveryLease;
    expectedUploadTokenHash: string;
    uploadTokenHash: string;
    multipartUploadId: string;
    partSize: number;
    expectedParts: number;
  }): Promise<void>;
  assertFinalizeLease?(input: {
    workspaceId: string;
    uploadId: string;
    lease: MediaRecoveryLease;
  }): Promise<void>;
  assertCleanupLease?(input: {
    workspaceId: string;
    uploadId: string;
    lease: MediaRecoveryLease;
  }): Promise<void>;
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
    uploadState?: string;
    quotaState?: string;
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
    forMessage?: boolean;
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

export type StoredMediaUpload = NonNullable<
  Awaited<ReturnType<MediaUploadRepository["getStaging"]>>
>;

export class MediaValidationError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "MediaValidationError";
  }
}

type FinalizeProgress =
  | { phase: "before_completion" }
  | { phase: "completion_unknown" }
  | { phase: "sealed"; objectVersion: string }
  | { phase: "quota_commit_unknown"; objectVersion: string }
  | { phase: "quota_committed"; objectVersion: string };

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

export function deriveStableMediaUploadId(
  workspaceId: string,
  actorId: string,
  idempotencyKey: string,
): string {
  return stableMediaCommandId(
    "creative-media-upload-v1",
    workspaceId,
    actorId,
    idempotencyKey,
  );
}

export function deriveStableMediaSetId(
  workspaceId: string,
  actorId: string,
  idempotencyKey: string,
): string {
  return stableMediaCommandId(
    "creative-set-create-v1",
    workspaceId.toLowerCase(),
    actorId.toLowerCase(),
    idempotencyKey.toLowerCase(),
  );
}

export function deriveStablePersonaId(
  workspaceId: string,
  actorId: string,
  idempotencyKey: string,
): string {
  return stableMediaCommandId(
    "creative-persona-create-v1",
    workspaceId.toLowerCase(),
    actorId.toLowerCase(),
    idempotencyKey.toLowerCase(),
  );
}

function stableMediaCommandId(
  domain: string,
  workspaceId: string,
  actorId: string,
  idempotencyKey: string,
) {
  const digest = createHash("sha256")
    .update(domain)
    .update("\\0")
    .update(workspaceId)
    .update("\\0")
    .update(actorId)
    .update("\\0")
    .update(idempotencyKey)
    .digest();
  const bytes = Buffer.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const mediaCursor = z.object({
  createdAt: z.iso.datetime(),
  id: z.string().uuid(),
});
export type MediaCursor = z.infer<typeof mediaCursor>;

export function decodeMediaCursor(value?: string): MediaCursor | undefined {
  if (value === undefined) return undefined;
  try {
    if (value.length > 1024 || !/^[a-zA-Z0-9_-]+$/.test(value))
      throw new Error("Invalid cursor encoding");
    return mediaCursor.parse(
      JSON.parse(Buffer.from(value, "base64url").toString("utf8")),
    );
  } catch {
    throw new MediaValidationError(
      "invalid_cursor",
      "Media page cursor is invalid.",
    );
  }
}

export function mediaPage<T extends MediaCursor>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  const nextCursor =
    rows.length > limit && last
      ? Buffer.from(
          JSON.stringify({ createdAt: last.createdAt, id: last.id }),
        ).toString("base64url")
      : null;
  return { items, nextCursor };
}

export function createMediaService(dependencies: {
  repository: MediaUploadRepository;
  storage: PrivateObjectStoragePort;
  quota: MediaQuotaPort;
  probe: MediaProbePort;
  now?: () => Date;
  createId?: () => string;
  digest?: (bytes: Uint8Array) => Promise<string>;
  commitVerified?: (input: {
    stored: StoredMediaUpload;
    reservationId: string;
    byteSize: number;
    mime: MediaInspection["mime"];
    checksumSha256: string;
    width?: number;
    height?: number;
    durationMs?: number;
    storageVersion: string;
    lease: MediaRecoveryLease;
  }) => Promise<StoredMediaUpload>;
  verifyReady?: (input: {
    workspaceId: string;
    uploadId: string;
    expected: StoredMediaUpload;
  }) => Promise<StoredMediaUpload>;
  completeCleanup?: (input: {
    stored: StoredMediaUpload;
    reservationId: string;
    lease: MediaRecoveryLease;
  }) => Promise<void>;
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
      forMessage?: boolean;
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
      const rows = await dependencies.repository.listReady({
        workspaceId: input.workspaceId,
        limit: limit + 1,
        cursor: decodeMediaCursor(input.cursor),
        search: search || undefined,
        context: input.context,
        forMessage: input.forMessage,
      });
      const page = mediaPage(rows, limit);
      return { media: page.items, nextCursor: page.nextCursor };
    },

    async prepareUploadIntent(input: {
      workspaceId: string;
      actorId: string;
      context: UploadContext;
      declaredBytes: number;
      idempotencyKey: string;
    }) {
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          input.idempotencyKey,
        )
      )
        throw new MediaValidationError(
          "invalid_idempotency_key",
          "Upload retry key is invalid.",
        );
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
      )
        throw new MediaValidationError(
          "invalid_context",
          "This upload context is not supported.",
        );
      if (
        !Number.isSafeInteger(input.declaredBytes) ||
        input.declaredBytes <= 0
      )
        throw new MediaValidationError(
          "invalid_size",
          "Select a non-empty file.",
        );
      const maxBytes =
        IMAGE_CONTEXTS.has(input.context) || AUDIO_CONTEXTS.has(input.context)
          ? MAX_IMAGE_BYTES
          : input.context === "demo_video"
            ? MAX_DEMO_VIDEO_BYTES
            : MAX_VIDEO_BYTES;
      if (input.declaredBytes > maxBytes)
        throw new MediaValidationError(
          "size_limit",
          "This file exceeds its media type size limit.",
        );

      const uploadId = deriveStableMediaUploadId(
        input.workspaceId,
        input.actorId,
        input.idempotencyKey.toLowerCase(),
      );
      const reservationKey = `creative:upload:${uploadId}`;
      const objectKey = dependencies.storage.uploadKey({
        workspaceId: input.workspaceId,
        uploadId,
      });
      const expiresAt = new Date(now().getTime() + 15 * 60_000);
      if (!dependencies.repository.createIntentOnce)
        throw new MediaValidationError(
          "upload_unavailable",
          "Private media upload is not configured.",
        );
      const created = await dependencies.repository.createIntentOnce({
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        uploadId,
        objectKey,
        context: input.context,
        declaredBytes: input.declaredBytes,
        reservationKey,
        expiresAt,
      });
      if (!created) {
        const existing = await dependencies.repository.getStaging({
          workspaceId: input.workspaceId,
          uploadId,
        });
        if (!existing)
          throw new MediaValidationError(
            "upload_session_pending",
            "This upload session needs reconciliation before it can be retried.",
          );
        if (
          existing.actorId !== input.actorId ||
          existing.context !== input.context ||
          existing.declaredBytes !== input.declaredBytes ||
          existing.objectKey !== objectKey
        )
          throw new MediaValidationError(
            "idempotency_conflict",
            "This upload retry key was already used for different file details.",
          );
        if (!existing.reservationId)
          throw new MediaValidationError(
            "upload_session_pending",
            "This upload session needs reconciliation before it can be retried.",
          );
        return {
          state: "existing" as const,
          uploadId,
          reservationKey,
          objectKey,
          expiresAt: existing.expiresAt,
          existing,
        };
      }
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
      return {
        state: "created" as const,
        uploadId,
        reservationKey,
        objectKey,
        expiresAt,
        existing: null,
      };
    },

    async beginUpload(_input: {
      workspaceId: string;
      actorId: string;
      context: UploadContext;
      declaredBytes: number;
    }) {
      throw new MediaValidationError(
        "upload_unavailable",
        "Uploads must be prepared inside an authorized workspace transaction.",
      );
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
      const commitVerified = dependencies.commitVerified;
      const verifyReady = dependencies.verifyReady;
      const completeCleanup = dependencies.completeCleanup;
      if (!commitVerified || !verifyReady || !completeCleanup)
        throw new MediaValidationError(
          "upload_unavailable",
          "Private media upload is not configured.",
        );
      if (stored.status === "ready")
        return verifyReady({
          workspaceId: input.workspaceId,
          uploadId: input.uploadId,
          expected: stored,
        });
      if (!stored.reservationId)
        throw new MediaValidationError(
          "upload_session_pending",
          "This upload session needs reconciliation before it can be finalized.",
        );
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
        if (latest?.status === "ready")
          return verifyReady({
            workspaceId: input.workspaceId,
            uploadId: input.uploadId,
            expected: latest,
          });
        throw new MediaValidationError(
          "finalize_in_progress",
          "This upload is already being verified.",
        );
      }
      let progress: FinalizeProgress = { phase: "before_completion" };
      try {
        progress = { phase: "completion_unknown" };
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
        progress = { phase: "sealed", objectVersion: sealed.objectVersion };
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
        progress = {
          phase: "quota_commit_unknown",
          objectVersion: sealed.objectVersion,
        };
        const ready = await commitVerified({
          stored,
          reservationId: stored.reservationId,
          byteSize: bytes.byteLength,
          mime: inspected.mime,
          checksumSha256,
          width: inspected.width,
          height: inspected.height,
          durationMs: inspected.durationMs,
          storageVersion: sealed.objectVersion,
          lease,
        });
        progress = {
          phase: "quota_committed",
          objectVersion: sealed.objectVersion,
        };
        return ready;
      } catch (error) {
        const outcomeUnknown =
          progress.phase === "quota_commit_unknown" ||
          progress.phase === "quota_committed" ||
          (progress.phase === "completion_unknown" &&
            !(error instanceof MediaValidationError));
        if (outcomeUnknown) throw error;
        const code =
          error instanceof MediaValidationError
            ? error.code
            : "verification_failed";
        const objectVersion =
          progress.phase === "sealed" ||
          progress.phase === "quota_commit_unknown" ||
          progress.phase === "quota_committed"
            ? progress.objectVersion
            : undefined;
        await dependencies.repository.markCleanupPending({
          workspaceId: input.workspaceId,
          uploadId: input.uploadId,
          code,
          storageVersion: objectVersion,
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
                objectVersion: objectVersion ?? null,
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
                      objectVersion: objectVersion ?? null,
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
            objectVersion,
            multipartUploadId: stored.multipartUploadId,
          });
          if (deleteIntent && removal.providerRequestId)
            await dependencies.repository.recordEffectReceipt({
              ...deleteIntent,
              providerRequestId: removal.providerRequestId,
              outcome: "deleted",
            });
          if (stored.reservationId && deleteIntent && removal.providerRequestId)
            await completeCleanup({
              stored,
              reservationId: stored.reservationId,
              lease,
            });
        } catch {}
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
