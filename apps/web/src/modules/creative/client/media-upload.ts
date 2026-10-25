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

export async function uploadCreativeMedia(
  api: CreativeWorkspaceApi,
  file: File,
  context: CreativeUploadContext,
  onState?: (state: CreativeUploadState) => void,
): Promise<CreativeMediaRecord> {
  const assertCurrentScope = () => {
    if (api.signal?.aborted || api.isCurrent?.() === false) {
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

  onState?.({ status: "uploading", progress: 0 });
  assertCurrentScope();
  const session = await api.request<{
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
  }>("/api/workspaces/:workspaceId/creative/media/uploads", {
    method: "POST",
    body: JSON.stringify({ context, declaredBytes: file.size }),
  });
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
    session.uploadToken.length > 1_024 ||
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
  // Part URLs are pinned to one configured storage origin, which may differ
  // from the app origin. They are short lived and never receive app cookies.
  const storageOrigin = configuredStorageOrigin.origin;
  for (const part of session.parts) {
    const destination = new URL(part.url);
    if (
      destination.protocol !== "https:" ||
      destination.username ||
      destination.password ||
      destination.origin !== storageOrigin ||
      !part.headers ||
      typeof part.headers !== "object" ||
      Array.isArray(part.headers) ||
      Object.keys(part.headers).length > 16 ||
      Object.entries(part.headers).some(
        ([key, value]) =>
          key.toLowerCase() !== "content-type" ||
          typeof value !== "string" ||
          value.toLowerCase() !== "application/octet-stream",
      )
    ) {
      throw new Error("The secure multipart upload destination is invalid.");
    }
    const start = (part.partNumber - 1) * session.partSize;
    assertCurrentScope();
    const uploaded = await fetch(destination.toString(), {
      method: "PUT",
      body: file.slice(start, Math.min(start + session.partSize, file.size)),
      headers: part.headers,
      credentials: "omit",
      redirect: "error",
      signal: api.signal,
    });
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
  const result = await api.request<{ media: CreativeMediaRecord }>(
    `/api/workspaces/:workspaceId/creative/media/${encodeURIComponent(session.uploadId)}/finalize`,
    {
      method: "POST",
      body: JSON.stringify({
        uploadToken: session.uploadToken,
        parts: manifest,
      }),
    },
  );
  const media = result.media;
  if (media?.status !== "ready") {
    throw new Error(
      "The upload is still being verified and is not ready to use.",
    );
  }
  onState?.({ status: "ready", asset: toCreativeReadyAssetRef(media) });
  return media;
}

/** State-oriented export for consumers that keep an upload attached to a draft. */
export async function uploadCreativeMediaWithState(
  api: CreativeWorkspaceApi,
  file: File,
  context: CreativeUploadContext,
  onState?: (state: CreativeUploadState) => void,
): Promise<CreativeUploadState> {
  let state: CreativeUploadState = { status: "uploading", progress: 0 };
  onState?.(state);
  try {
    await uploadCreativeMedia(api, file, context, (next) => {
      state = next;
      onState?.(next);
    });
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
