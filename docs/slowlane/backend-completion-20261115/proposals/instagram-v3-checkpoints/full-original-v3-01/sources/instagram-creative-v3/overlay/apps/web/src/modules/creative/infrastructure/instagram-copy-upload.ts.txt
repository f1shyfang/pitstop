import "server-only";
import type { InstagramCopyBudget } from "./instagram-copy-budget";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export type InternalMediaHandlers = Readonly<{
  uploads: { POST(request: Request): Promise<Response> };
  finalize: {
    POST(
      request: Request,
      context: { params: Promise<{ mediaId: string }> },
    ): Promise<Response>;
  };
}>;
const admissionFailures = new WeakSet<object>();
export function isInstagramCopyUploadAdmissionFailure(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && admissionFailures.has(error)
  );
}
function fail(): never {
  throw new Error("instagram_copy_upload_unproven");
}
function internalRequest(
  original: Request,
  url: string,
  body: unknown,
  key?: string,
) {
  const headers = new Headers(original.headers);
  headers.set("content-type", "application/json");
  headers.delete("content-length");
  if (key) headers.set("Idempotency-Key", key);
  else headers.delete("Idempotency-Key");
  return new Request(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: original.signal,
  });
}
export async function uploadInstagramCopy(input: {
  request: Request;
  workspaceId: string;
  requestKey: string;
  outputId: string;
  bytes: Uint8Array;
  handlers: InternalMediaHandlers;
  budget: InstagramCopyBudget;
  beforeExternal: () => Promise<void>;
}) {
  const { request, workspaceId, requestKey, outputId, handlers, budget } =
    input;
  if (!uuid.test(workspaceId) || !uuid.test(requestKey) || !uuid.test(outputId))
    fail();
  const bytes = Uint8Array.from(input.bytes),
    origin = new URL(request.url).origin;
  const base = `${origin}/api/workspaces/${workspaceId}/creative`;
  budget.remaining();
  const response = await handlers.uploads.POST(
    internalRequest(
      request,
      `${base}/uploads`,
      { context: "library", declaredBytes: bytes.byteLength },
      requestKey,
    ),
  );
  budget.remaining();
  if (!response.ok) {
    const failure = new Error("instagram_copy_upload_admission_failed", {
      cause: { status: response.status, body: await response.json() },
    });
    admissionFailures.add(failure);
    throw failure;
  }
  const envelope = await response.json(),
    data = envelope.data;
  if (data?.status === "ready") {
    if (data.media?.id !== outputId) fail();
    return data.media;
  }
  if (
    data?.status !== "uploading" ||
    data.uploadId !== outputId ||
    typeof data.storageOrigin !== "string" ||
    typeof data.uploadToken !== "string" ||
    !Number.isSafeInteger(data.partSize) ||
    data.partSize < 1 ||
    !Number.isSafeInteger(data.expectedParts) ||
    data.expectedParts !== Math.ceil(bytes.byteLength / data.partSize) ||
    !Array.isArray(data.parts) ||
    data.parts.length !== data.expectedParts
  )
    fail();
  const storageOrigin = new URL(data.storageOrigin);
  if (
    storageOrigin.protocol !== "https:" ||
    storageOrigin.origin !== data.storageOrigin ||
    storageOrigin.username ||
    storageOrigin.password
  )
    fail();
  const parts: Array<{ partNumber: number; etag: string }> = [];
  for (let i = 0; i < data.parts.length; i++) {
    const part = data.parts[i];
    if (
      part.partNumber !== i + 1 ||
      typeof part.url !== "string" ||
      !part.headers ||
      typeof part.headers !== "object" ||
      Array.isArray(part.headers)
    )
      fail();
    const url = new URL(part.url);
    if (
      url.protocol !== "https:" ||
      url.origin !== data.storageOrigin ||
      url.username ||
      url.password ||
      url.hash
    )
      fail();
    const headers = new Headers();
    for (const [name, value] of Object.entries(part.headers)) {
      if (
        typeof value !== "string" ||
        !["content-type", "content-length"].includes(name.toLowerCase())
      )
        fail();
      headers.set(name, value);
    }
    if (headers.get("content-type") !== "application/octet-stream") fail();
    const expectedLength =
      Math.min(bytes.byteLength, (i + 1) * data.partSize) - i * data.partSize;
    if (
      headers.has("content-length") &&
      headers.get("content-length") !== String(expectedLength)
    )
      fail();
    await input.beforeExternal();
    budget.remaining();
    const start = i * data.partSize,
      end = Math.min(bytes.byteLength, start + data.partSize);
    const result = await fetch(url, {
      method: "PUT",
      headers,
      body: new Blob([bytes.slice(start, end)]),
      redirect: "error",
      signal: budget.signal,
      cache: "no-store",
    });
    budget.remaining();
    const etag = result.headers.get("etag");
    if (!result.ok || !etag || !/^"?[\w+/=-]{8,128}"?$/.test(etag)) fail();
    parts.push({ partNumber: i + 1, etag });
  }
  await input.beforeExternal();
  budget.remaining();
  const completed = await handlers.finalize.POST(
    internalRequest(request, `${base}/media/${outputId}/finalize`, {
      uploadToken: data.uploadToken,
      parts,
    }),
    { params: Promise.resolve({ mediaId: outputId }) },
  );
  budget.remaining();
  if (!completed.ok)
    throw new Error("instagram_copy_finalize_unproven", {
      cause: { status: completed.status, body: await completed.json() },
    });
  const result = (await completed.json()).data?.media;
  if (result?.id !== outputId || result.status !== "ready") fail();
  return result;
}
