import type { ProviderArtifactDownload } from "./contracts";

const MAX_ARTIFACT_BYTES = 100 * 1024 * 1024;
const MAX_ARTIFACT_LIMIT = 500 * 1024 * 1024;

/** Fetch only official Replicate output hosts and keep memory use bounded. */
export async function downloadReplicateArtifact(input: {
  url: string;
  token: string;
  fetch: typeof fetch;
  timeoutMs: number;
  maxBytes?: number;
}): Promise<ProviderArtifactDownload> {
  let url: URL;
  try {
    url = new URL(input.url);
  } catch {
    throw new Error("PROVIDER_OUTPUT_URL_INVALID");
  }
  if (
    url.protocol !== "https:" ||
    (url.hostname !== "replicate.delivery" &&
      !url.hostname.endsWith(".replicate.delivery")) ||
    url.username !== "" ||
    url.password !== "" ||
    url.port !== ""
  ) {
    throw new Error("PROVIDER_OUTPUT_URL_NOT_ALLOWED");
  }

  const maxBytes = clampMaxBytes(input.maxBytes);
  let response: Response;
  try {
    response = await input.fetch(url.toString(), {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(input.timeoutMs),
      headers: {
        Authorization: `Bearer ${input.token}`,
        "User-Agent": "creative-production/1.0",
      },
    });
  } catch {
    throw new Error("PROVIDER_OUTPUT_FETCH_FAILED");
  }
  if (!response.ok) throw new Error("PROVIDER_OUTPUT_FETCH_FAILED");

  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel();
    throw new Error("PROVIDER_OUTPUT_TOO_LARGE");
  }
  if (!response.body) throw new Error("PROVIDER_OUTPUT_EMPTY");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error("PROVIDER_OUTPUT_TOO_LARGE");
      }
      chunks.push(value);
    }
  } catch (error) {
    if (error instanceof Error && error.message === "PROVIDER_OUTPUT_TOO_LARGE")
      throw error;
    throw new Error("PROVIDER_OUTPUT_FETCH_FAILED");
  }
  if (totalBytes === 0) throw new Error("PROVIDER_OUTPUT_EMPTY");

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const contentType = response.headers
    .get("content-type")
    ?.split(";", 1)[0]
    ?.trim();
  return {
    bytes,
    ...(contentType ? { contentType } : {}),
  };
}

function clampMaxBytes(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.min(MAX_ARTIFACT_LIMIT, Math.floor(value)))
    : MAX_ARTIFACT_BYTES;
}
