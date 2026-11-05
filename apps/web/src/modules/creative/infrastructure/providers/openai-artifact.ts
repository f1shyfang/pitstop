import type { ProviderArtifactDownload } from "./contracts";
import {
  OPENAI_BRAND_IMAGE_MODEL_VERSION,
  OPENAI_BRAND_IMAGE_RESPONSES_MODEL,
} from "./openai-brand-image-reference";

const API_ORIGIN = "https://api.openai.com/v1";
const MAX_RESPONSE_BYTES = 14 * 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/**
 * Resolve only provider-created OpenAI response handles. The fragment carries
 * the originating job reference because URL fragments are not sent upstream.
 */
export async function downloadOpenAIArtifact(input: {
  url: string;
  apiKey: string;
  fetch: typeof fetch;
  timeoutMs: number;
  maxBytes?: number;
}): Promise<ProviderArtifactDownload> {
  const handle = parseHandle(input.url);
  const maxBytes = clampMaxBytes(input.maxBytes);
  let response: Response;
  try {
    response = await input.fetch(
      `${API_ORIGIN}/responses/${handle.responseId}`,
      {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(input.timeoutMs),
        headers: {
          Authorization: `Bearer ${input.apiKey}`,
          "Content-Type": "application/json",
          "User-Agent": "creative-production/1.0",
        },
      },
    );
  } catch {
    throw new Error("PROVIDER_OUTPUT_FETCH_FAILED");
  }
  if (!response.ok) throw new Error("PROVIDER_OUTPUT_FETCH_FAILED");
  const body = await readJson(response);
  if (
    !body ||
    body.id !== handle.responseId ||
    body.status !== "completed" ||
    body.model !== handle.responsesModel ||
    body.background !== true ||
    body.store !== true ||
    body.max_output_tokens !== 512 ||
    body.max_tool_calls !== 1 ||
    !hasForcedImageToolChoice(body.tool_choice) ||
    !isRecord(body.metadata) ||
    body.metadata.creative_client_reference !== handle.clientReference ||
    body.metadata.creative_model_version !== OPENAI_BRAND_IMAGE_MODEL_VERSION ||
    !hasPinnedImageTool(
      body.tools,
      body.metadata.creative_action,
      body.metadata.creative_size,
    )
  )
    throw new Error("PROVIDER_OUTPUT_IDENTITY_MISMATCH");

  const calls = Array.isArray(body.output)
    ? body.output.filter(
        (item): item is Record<string, unknown> =>
          isRecord(item) && item.type === "image_generation_call",
      )
    : [];
  if (calls.length !== 1) throw new Error("PROVIDER_OUTPUT_COUNT_INVALID");
  const item = calls[0];
  if (
    item.id !== handle.imageId ||
    item.status !== "completed" ||
    item.action !== body.metadata.creative_action ||
    typeof item.result !== "string"
  )
    throw new Error("PROVIDER_OUTPUT_IDENTITY_MISMATCH");

  const bytes = decodeBoundedBase64(
    item.result,
    Math.min(maxBytes, MAX_IMAGE_BYTES),
  );
  return { bytes, contentType: "image/jpeg" };
}

function parseHandle(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("PROVIDER_OUTPUT_URL_INVALID");
  }
  const match = /^\/v1\/responses\/(resp_[A-Za-z0-9_-]{1,200})$/.exec(
    url.pathname,
  );
  if (
    url.protocol !== "https:" ||
    url.hostname !== "api.openai.com" ||
    url.port !== "" ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    !match
  )
    throw new Error("PROVIDER_OUTPUT_URL_NOT_ALLOWED");
  const params = new URLSearchParams(url.hash.slice(1));
  const imageId = params.get("image");
  const responsesModel = params.get("model");
  const encodedClient = params.get("client");
  if (
    [...params.keys()].sort().join(",") !== "client,image,model" ||
    !imageId ||
    !/^ig_[A-Za-z0-9_-]{1,200}$/.test(imageId) ||
    responsesModel !== OPENAI_BRAND_IMAGE_RESPONSES_MODEL ||
    !encodedClient
  )
    throw new Error("PROVIDER_OUTPUT_URL_INVALID");
  const clientReference = decodeBase64Url(encodedClient);
  if (!/^[A-Za-z0-9:._-]{1,200}$/.test(clientReference))
    throw new Error("PROVIDER_OUTPUT_URL_INVALID");
  return { responseId: match[1], imageId, responsesModel, clientReference };
}

function decodeBase64Url(value: string): string {
  if (!/^[A-Za-z0-9_-]{1,300}$/.test(value))
    throw new Error("PROVIDER_OUTPUT_URL_INVALID");
  try {
    const bytes = Buffer.from(value, "base64url");
    if (bytes.toString("base64url") !== value)
      throw new Error("invalid encoding");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("PROVIDER_OUTPUT_URL_INVALID");
  }
}

function decodeBoundedBase64(value: string, maxBytes: number): Uint8Array {
  if (
    value.length === 0 ||
    value.length > Math.ceil(maxBytes / 3) * 4 ||
    value.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(value)
  )
    throw new Error("PROVIDER_OUTPUT_TOO_LARGE_OR_INVALID");
  const decoded = Buffer.from(value, "base64");
  if (
    decoded.byteLength === 0 ||
    decoded.byteLength > maxBytes ||
    decoded.toString("base64") !== value
  )
    throw new Error("PROVIDER_OUTPUT_TOO_LARGE_OR_INVALID");
  return new Uint8Array(decoded);
}

async function readJson(
  response: Response,
): Promise<Record<string, unknown> | undefined> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    throw new Error("PROVIDER_OUTPUT_TOO_LARGE");
  }
  if (!response.body) throw new Error("PROVIDER_OUTPUT_EMPTY");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error("PROVIDER_OUTPUT_TOO_LARGE");
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } catch (error) {
    if (error instanceof Error && error.message === "PROVIDER_OUTPUT_TOO_LARGE")
      throw error;
    throw new Error("PROVIDER_OUTPUT_FETCH_FAILED");
  }
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function clampMaxBytes(value: number | undefined) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1, Math.min(MAX_IMAGE_BYTES, Math.floor(value)))
    : MAX_IMAGE_BYTES;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function hasPinnedImageTool(value: unknown, action: unknown, size: unknown) {
  if (!Array.isArray(value) || value.length !== 1) return false;
  const tool = value[0];
  return Boolean(
    isRecord(tool) &&
      tool.type === "image_generation" &&
      tool.model === OPENAI_BRAND_IMAGE_MODEL_VERSION &&
      (tool.action === undefined ||
        tool.action === null ||
        tool.action === action) &&
      (action === "generate" || action === "edit") &&
      tool.quality === "low" &&
      tool.size === size &&
      size === "1024x1024" &&
      tool.output_format === "jpeg",
  );
}

function hasForcedImageToolChoice(value: unknown) {
  return isRecord(value) && value.type === "image_generation";
}
