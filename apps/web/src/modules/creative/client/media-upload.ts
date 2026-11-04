import { MAX_MEDIA_UPLOAD_TOKEN_LENGTH } from "../domain/media-upload-policy";
import type { CreativeWorkspaceApi } from "./workspace-scope";

export type CreativeUploadContext =
  | "library"
  | "composer"
  | "custom"
  | "ai_reference"
  | "persona_base"
  | "product_image"
  | "slideshow_member"
  | "demo_video"
  | "pronunciation_audio";

export type CreativeMediaRecord = {
  id: string;
  context: CreativeUploadContext;
  mimeType: string;
  bytes: number;
  mediaType: "image" | "video" | "audio";
  status: "staging" | "validating" | "ready" | "rejected" | "archived";
  version: number;
  width?: number;
  height?: number;
  durationMs?: number;
  checksumSha256?: string;
  createdAt?: string;
};

export type CreativeReadyAssetRef = {
  assetId: string;
  version: string;
  status: "ready";
};

export type CreativeUploadState =
  | { status: "uploading"; progress: number }
  | { status: "processing" }
  | { status: "failed"; code: string }
  | { status: "ready"; asset: CreativeReadyAssetRef };

export function toCreativeReadyAssetRef(
  media: CreativeMediaRecord,
): CreativeReadyAssetRef {
  if (
    media.status !== "ready" ||
    !Number.isSafeInteger(media.version) ||
    media.version < 1
  ) {
    throw new Error("Only verified ready media can be attached.");
  }
  return { assetId: media.id, version: String(media.version), status: "ready" };
}

const MULTIPART_CHUNK_BYTES = 8_388_608;

// File objects represent one selected-file upload intent. The server scopes
// this UUID by authenticated actor/workspace; retries with the retained File
// reuse it, while selecting a new File creates a new intent.
type UploadIntent = { key: string; owner: CreativeWorkspaceApi };
const uploadIntentKeys = new WeakMap<
  object,
  WeakMap<File, Map<CreativeUploadContext, UploadIntent>>
>();

function getUploadIntentKey(
  scope: object,
  api: CreativeWorkspaceApi,
  file: File,
  context: CreativeUploadContext,
) {
  let files = uploadIntentKeys.get(scope);
  let contexts = files?.get(file);
  const existing = contexts?.get(context);
  if (existing) {
    existing.owner = api;
    return existing.key;
  }
  const createId = globalThis.crypto?.randomUUID;
  if (typeof createId !== "function")
    throw new Error("Secure upload idempotency keys are unavailable.");
  const key = createId.call(globalThis.crypto);
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      key,
    )
  )
    throw new Error("Secure upload idempotency keys are unavailable.");
  contexts ??= new Map();
  contexts.set(context, { key, owner: api });
  files ??= new WeakMap();
  files.set(file, contexts);
  uploadIntentKeys.set(scope, files);
  return key;
}

function clearUploadIntentKey(
  scope: object,
  api: CreativeWorkspaceApi,
  file: File,
  context: CreativeUploadContext,
  key: string | undefined,
) {
  if (!key) return;
  const files = uploadIntentKeys.get(scope);
  const contexts = files?.get(file);
  const intent = contexts?.get(context);
  if (!contexts || !intent || intent.key !== key || intent.owner !== api)
    return;
  contexts.delete(context);
  if (contexts.size === 0) files?.delete(file);
}

export async function uploadCreativeMedia(
  api: CreativeWorkspaceApi,
  file: File,
  context: CreativeUploadContext,
  onState?: (state: CreativeUploadState) => void,
  intentScope?: object,
): Promise<CreativeMediaRecord> {
  const scope = intentScope ?? api;
  let activeIntentKey: string | undefined;
  const assertCurrentScope = () => {
    if (api.signal?.aborted || api.isCurrent?.() === false) {
      clearUploadIntentKey(scope, api, file, context, activeIntentKey);
      throw new DOMException("Workspace context changed.", "AbortError");
    }
  };
  const image = /^image\/(jpeg|png|webp)$/i.test(file.type);
  const video = /^video\/(mp4|quicktime)$/i.test(file.type);
  const audio =
    context === "pronunciation_audio" && /^audio\//i.test(file.type);
  const imageContext =
    context !== "library" &&
    context !== "composer" &&
    context !== "custom" &&
    context !== "demo_video" &&
    context !== "pronunciation_audio";
  if (
    (!image && !video && !audio) ||
    (imageContext && !image) ||
    (context === "demo_video" && !video) ||
    (context === "pronunciation_audio" && !audio)
  ) {
    throw new Error(
      context === "demo_video"
        ? "Choose an MP4 or MOV video."
        : context === "pronunciation_audio"
          ? "Choose a supported audio recording."
          : "Choose a JPG, PNG, WebP image, MP4, or MOV video supported for this upload.",
    );
  }
  const maxBytes =
    context === "demo_video"
      ? 104_857_600
      : audio || image
        ? 10_485_760
        : 52_428_800;
  if (file.size < 1 || file.size > maxBytes) {
    throw new Error(
      audio
        ? "Audio recordings must be 10 MiB or smaller."
        : context === "demo_video"
          ? "Demo videos must be 100 MiB or smaller."
          : image
            ? "Images must be 10 MiB or smaller."
            : "Videos must be 50 MiB or smaller.",
    );
  }
  activeIntentKey = getUploadIntentKey(scope, api, file, context);

  onState?.({ status: "uploading", progress: 0 });
  assertCurrentScope();
  type UploadSession = {
    uploadId: string;
    uploadToken: string;
    storageOrigin: string;
    partSize: number;
    expectedParts: number;
    parts: {
      partNumber: number;
      url: string;
      headers?: Record<string, string>;
    }[];
    expiresAt: string;
  };
  type BeginUploadResult =
    | ({ status: "uploading" } & UploadSession)
    | { status: "ready"; media: CreativeMediaRecord }
    | UploadSession;
  let result: BeginUploadResult;
  const beginUpload = (key: string) =>
    api.request<BeginUploadResult>(
      "/api/workspaces/:workspaceId/creative/media/uploads",
      {
        method: "POST",
        headers: { "Idempotency-Key": key },
        body: JSON.stringify({ context, declaredBytes: file.size }),
      },
    );
  for (let attempt = 0; ; attempt += 1) {
    try {
      result = await beginUpload(activeIntentKey);
      break;
    } catch (error) {
      assertCurrentScope();
      // Only confirmed terminal cleanup permits a new intent. Timeouts and
      // pending reconciliation retain the key to avoid duplicate quota holds.
      const ended =
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "UPLOAD_SESSION_ENDED";
      if (ended)
        clearUploadIntentKey(scope, api, file, context, activeIntentKey);
      if (!ended || attempt > 0) throw error;
      activeIntentKey = getUploadIntentKey(scope, api, file, context);
    }
  }
  assertCurrentScope();
  if ("status" in result && result.status === "ready") {
    const media = result.media;
    if (media?.status !== "ready") {
      throw new Error("The existing upload is not ready to use.");
    }
    const asset = toCreativeReadyAssetRef(media);
    onState?.({ status: "ready", asset });
    clearUploadIntentKey(scope, api, file, context, activeIntentKey);
    return media;
  }
  if ("status" in result && result.status !== "uploading") {
    throw new Error("The secure multipart upload session is invalid.");
  }
  const session = result as UploadSession;
  const requiredPartCount = Math.ceil(file.size / MULTIPART_CHUNK_BYTES);
  let configuredStorageOrigin: URL | undefined;
  try {
    configuredStorageOrigin = new URL(session.storageOrigin);
  } catch {
    throw new Error("The secure multipart upload session is invalid.");
  }
  if (
    typeof session.uploadToken !== "string" ||
    session.uploadToken.length < 32 ||
    session.uploadToken.length > MAX_MEDIA_UPLOAD_TOKEN_LENGTH ||
    configuredStorageOrigin.protocol !== "https:" ||
    configuredStorageOrigin.username !== "" ||
    configuredStorageOrigin.password !== "" ||
    configuredStorageOrigin.pathname !== "/" ||
    configuredStorageOrigin.search !== "" ||
    configuredStorageOrigin.hash !== "" ||
    configuredStorageOrigin.origin !== session.storageOrigin ||
    session.partSize !== MULTIPART_CHUNK_BYTES ||
    session.expectedParts !== requiredPartCount ||
    !Array.isArray(session.parts) ||
    session.parts.length !== requiredPartCount ||
    session.parts.some(
      (part, index) =>
        part.partNumber !== index + 1 ||
        typeof part.url !== "string" ||
        !part.url.startsWith("https://"),
    )
  ) {
    throw new Error("The secure multipart upload session is invalid.");
  }
  const manifest: { partNumber: number; etag: string }[] = [];
  const storageOrigin = configuredStorageOrigin.origin;
  for (const part of session.parts) {
    const destination = new URL(part.url);
    const start = (part.partNumber - 1) * session.partSize;
    const partBytes = Math.min(session.partSize, file.size - start);
    const declaredHeaders =
      part.headers &&
      typeof part.headers === "object" &&
      !Array.isArray(part.headers)
        ? Object.entries(part.headers)
        : [];
    const normalizedNames = declaredHeaders.map(([key]) => key.toLowerCase());
    const contentType = declaredHeaders.find(
      ([key]) => key.toLowerCase() === "content-type",
    )?.[1];
    const signedLength = declaredHeaders.find(
      ([key]) => key.toLowerCase() === "content-length",
    )?.[1];
    if (
      destination.protocol !== "https:" ||
      destination.username ||
      destination.password ||
      destination.origin !== storageOrigin ||
      declaredHeaders.length < 1 ||
      declaredHeaders.length > 2 ||
      new Set(normalizedNames).size !== declaredHeaders.length ||
      !normalizedNames.includes("content-type") ||
      normalizedNames.some(
        (name) => name !== "content-type" && name !== "content-length",
      ) ||
      typeof contentType !== "string" ||
      contentType.toLowerCase() !== "application/octet-stream" ||
      (signedLength !== undefined &&
        (typeof signedLength !== "string" ||
          signedLength !== String(partBytes)))
    ) {
      throw new Error("The secure multipart upload destination is invalid.");
    }
    assertCurrentScope();
    let uploaded: Response;
    try {
      uploaded = await fetch(destination.toString(), {
        method: "PUT",
        body: file.slice(start, start + partBytes),
        // Browsers forbid setting Content-Length; the Blob body supplies the
        // exact signed length while the application sends only Content-Type.
        headers: { "Content-Type": contentType },
        credentials: "omit",
        redirect: "error",
        signal: api.signal,
      });
    } catch (error) {
      assertCurrentScope();
      throw error;
    }
    assertCurrentScope();
    const etag = uploaded.headers.get("etag");
    if (!uploaded.ok || !etag || etag.length > 512 || /[\r\n]/.test(etag)) {
      throw new Error("A media upload part could not be verified. Try again.");
    }
    manifest.push({ partNumber: part.partNumber, etag });
    onState?.({
      status: "uploading",
      progress: manifest.length / requiredPartCount,
    });
  }
  onState?.({ status: "processing" });
  assertCurrentScope();
  let finalized: { media: CreativeMediaRecord };
  try {
    finalized = await api.request<{ media: CreativeMediaRecord }>(
      `/api/workspaces/:workspaceId/creative/media/${encodeURIComponent(session.uploadId)}/finalize`,
      {
        method: "POST",
        body: JSON.stringify({
          uploadToken: session.uploadToken,
          parts: manifest,
        }),
      },
    );
  } catch (error) {
    assertCurrentScope();
    throw error;
  }
  assertCurrentScope();
  const media = finalized.media;
  if (media?.status !== "ready") {
    throw new Error(
      "The upload is still being verified and is not ready to use.",
    );
  }
  const asset = toCreativeReadyAssetRef(media);
  onState?.({ status: "ready", asset });
  clearUploadIntentKey(scope, api, file, context, activeIntentKey);
  return media;
}

/** State-oriented export for consumers that keep an upload attached to a draft. */
export async function uploadCreativeMediaWithState(
  api: CreativeWorkspaceApi,
  file: File,
  context: CreativeUploadContext,
  onState?: (state: CreativeUploadState) => void,
  intentScope?: object,
): Promise<CreativeUploadState> {
  let state: CreativeUploadState = { status: "uploading", progress: 0 };
  onState?.(state);
  try {
    await uploadCreativeMedia(
      api,
      file,
      context,
      (next) => {
        state = next;
        onState?.(next);
      },
      intentScope,
    );
    return state;
  } catch (error) {
    const candidate =
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "UPLOAD_FAILED";
    state = {
      status: "failed",
      code: /^[A-Z0-9_]{1,64}$/.test(candidate) ? candidate : "UPLOAD_FAILED",
    };
    onState?.(state);
    return state;
  }
}
