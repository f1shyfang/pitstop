import {
  assembleBrandPrompt,
  PROVIDER_INPUT_STRING_MAX,
} from "./brand-context";
import {
  MAX_BRAND_REFERENCE_IMAGE_BYTES,
  validateProviderReferenceImage,
} from "./brand-image-reference";
import type {
  GenerationProvider,
  ProviderArtifactDownload,
  ProviderCapability,
  ProviderJobSnapshot,
  ProviderSubmitInput,
} from "./contracts";
import { downloadOpenAIArtifact } from "./openai-artifact";
import {
  OPENAI_BRAND_IMAGE_MODEL_KEY,
  OPENAI_BRAND_IMAGE_MODEL_VERSION,
  OPENAI_BRAND_IMAGE_RESPONSES_MODEL,
} from "./openai-brand-image-reference";

const API_ORIGIN = "https://api.openai.com/v1";
const MAX_RESPONSE_BYTES = 14 * 1024 * 1024;
const MAX_TIMEOUT_MS = 30_000;
const MAX_ARTIFACT_BYTES = 10 * 1024 * 1024;

export const OPENAI_BRAND_IMAGE_REFERENCE_MAX_BYTES =
  MAX_BRAND_REFERENCE_IMAGE_BYTES;

export type OpenAIGenerationProviderConfig = {
  apiKey?: string;
  /** Must be explicitly enabled after the operator accepts unknown-submit reconciliation. */
  manualUncertaintyReconciliation?: boolean;
  requestTimeoutMs?: number;
  maxArtifactBytes?: number;
  fetch?: typeof fetch;
};

/**
 * OpenAI Responses background image-generation adapter. Submit is deliberately
 * single-shot: transport ambiguity is returned as `unknown`, never retried here.
 */
export class OpenAIGenerationProvider implements GenerationProvider {
  readonly id = "openai";
  private readonly apiKey: string | undefined;
  private readonly manualUncertaintyReconciliation: boolean;
  private readonly timeoutMs: number;
  private readonly maxArtifactBytes: number | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(config: OpenAIGenerationProviderConfig) {
    this.apiKey = config.apiKey?.trim() || undefined;
    this.manualUncertaintyReconciliation =
      config.manualUncertaintyReconciliation === true;
    this.timeoutMs = clampTimeout(config.requestTimeoutMs);
    this.maxArtifactBytes = config.maxArtifactBytes;
    this.fetchImpl = config.fetch ?? fetch;
  }

  capabilities(): readonly ProviderCapability[] {
    if (!this.apiKey || !this.manualUncertaintyReconciliation) return [];
    return [
      {
        provider: this.id,
        model: OPENAI_BRAND_IMAGE_MODEL_KEY,
        operation: "image",
      },
    ];
  }

  preflight(input: ProviderSubmitInput) {
    const problem = validateInput(input, Boolean(this.apiKey));
    if (problem) return { ok: false, errorCode: problem };
    if (!this.manualUncertaintyReconciliation)
      return { ok: false, errorCode: "MANUAL_RECONCILIATION_NOT_ENABLED" };
    return { ok: true, modelVersion: OPENAI_BRAND_IMAGE_MODEL_VERSION };
  }

  async submit(input: ProviderSubmitInput): Promise<ProviderJobSnapshot> {
    if (!this.apiKey)
      return snapshot("unknown", undefined, "PROVIDER_NOT_CONFIGURED");
    if (!this.manualUncertaintyReconciliation)
      return snapshot(
        "unknown",
        undefined,
        "MANUAL_RECONCILIATION_NOT_ENABLED",
      );
    const problem = validateInput(input, true);
    if (problem) return snapshot("failed", undefined, problem);

    const prompt = assembleBrandPrompt(input.prompt, input.brandContext);
    const content: Record<string, unknown>[] = [
      { type: "input_text", text: prompt },
    ];
    const size = "1024x1024";
    if (input.brandReferenceImage) {
      const reference = validateProviderReferenceImage(
        input.brandReferenceImage,
      );
      if (!reference)
        return snapshot("failed", undefined, "INVALID_BRAND_REFERENCE_IMAGE");
      content.push({ type: "input_image", image_url: reference.dataUri });
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${API_ORIGIN}/responses`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(this.effectiveTimeout(input.timeoutMs)),
        headers: this.headers(),
        body: JSON.stringify({
          model: OPENAI_BRAND_IMAGE_RESPONSES_MODEL,
          input: [{ role: "user", content }],
          background: true,
          // Keep a durable response for reconciliation/materialization after a worker restart.
          store: true,
          max_output_tokens: 512,
          metadata: {
            creative_client_reference: input.clientReference,
            creative_model_version: OPENAI_BRAND_IMAGE_MODEL_VERSION,
            creative_action: input.brandReferenceImage ? "edit" : "generate",
            creative_size: size,
          },
          tools: [
            {
              type: "image_generation",
              model: OPENAI_BRAND_IMAGE_MODEL_VERSION,
              action: input.brandReferenceImage ? "edit" : "generate",
              quality: "low",
              size,
              output_format: "jpeg",
            },
          ],
          tool_choice: { type: "image_generation" },
          max_tool_calls: 1,
        }),
      });
    } catch {
      return snapshot("unknown", undefined, "SUBMIT_OUTCOME_UNKNOWN");
    }
    if (!response.ok) {
      if ([408, 429].includes(response.status) || response.status >= 500)
        return snapshot(
          "unknown",
          undefined,
          "SUBMIT_OUTCOME_UNKNOWN",
          retryAfter(response),
        );
      return snapshot("failed", undefined, "PROVIDER_REJECTED_REQUEST");
    }
    const body = await readJson(response);
    if (!body)
      return snapshot("unknown", undefined, "SUBMIT_RESPONSE_UNREADABLE");
    return mapResponse(body, input.clientReference);
  }

  async get(
    clientReference: string,
    providerJobId?: string,
    timeoutMs?: number,
    expected?: { model: string; modelVersion: string },
  ): Promise<ProviderJobSnapshot> {
    if (!this.apiKey)
      return snapshot("unknown", providerJobId, "PROVIDER_NOT_CONFIGURED");
    if (!isProviderJobId(providerJobId))
      return snapshot(
        "unknown",
        undefined,
        "LOOKUP_BY_CLIENT_REFERENCE_UNSUPPORTED",
      );
    if (expected && !isExpectedModel(expected))
      return snapshot("unknown", providerJobId, "MODEL_VERSION_NOT_CONFIGURED");
    return this.requestResponse(
      providerJobId,
      "GET",
      clientReference,
      timeoutMs,
    );
  }

  async cancel(
    clientReference: string,
    providerJobId?: string,
    timeoutMs?: number,
  ): Promise<ProviderJobSnapshot> {
    if (!this.apiKey)
      return snapshot("unknown", providerJobId, "PROVIDER_NOT_CONFIGURED");
    if (!isProviderJobId(providerJobId))
      return snapshot(
        "unknown",
        undefined,
        "LOOKUP_BY_CLIENT_REFERENCE_UNSUPPORTED",
      );
    return this.requestResponse(
      providerJobId,
      "POST",
      clientReference,
      timeoutMs,
      true,
    );
  }

  /** Download only a provider-generated opaque handle; arbitrary URLs are rejected. */
  downloadArtifact(
    url: string,
    timeoutMs?: number,
  ): Promise<ProviderArtifactDownload> {
    if (!this.apiKey) throw new Error("PROVIDER_NOT_CONFIGURED");
    return downloadOpenAIArtifact({
      url,
      apiKey: this.apiKey,
      fetch: this.fetchImpl,
      timeoutMs: this.effectiveTimeout(timeoutMs),
      maxBytes: Math.min(
        this.maxArtifactBytes ?? MAX_ARTIFACT_BYTES,
        MAX_ARTIFACT_BYTES,
      ),
    });
  }

  private async requestResponse(
    responseId: string,
    method: "GET" | "POST",
    clientReference: string,
    timeoutMs?: number,
    cancel = false,
  ): Promise<ProviderJobSnapshot> {
    if (!isClientReference(clientReference))
      return snapshot("unknown", responseId, "INVALID_PROVIDER_INPUT");
    try {
      const response = await this.fetchImpl(
        `${API_ORIGIN}/responses/${responseId}${cancel ? "/cancel" : ""}`,
        {
          method,
          redirect: "error",
          signal: AbortSignal.timeout(this.effectiveTimeout(timeoutMs)),
          headers: this.headers(),
          ...(cancel ? { body: "{}" } : {}),
        },
      );
      if (!response.ok)
        return snapshot(
          "unknown",
          responseId,
          cancel
            ? "PROVIDER_CANCEL_UNCONFIRMED"
            : "PROVIDER_LOOKUP_UNAVAILABLE",
          retryAfter(response),
        );
      const body = await readJson(response);
      return body
        ? mapResponse(body, clientReference, responseId)
        : snapshot("unknown", responseId, "PROVIDER_RESPONSE_UNREADABLE");
    } catch {
      return snapshot(
        "unknown",
        responseId,
        cancel ? "PROVIDER_CANCEL_UNCONFIRMED" : "PROVIDER_LOOKUP_UNAVAILABLE",
      );
    }
  }

  private effectiveTimeout(value?: number) {
    return typeof value === "number" && Number.isFinite(value)
      ? Math.max(1, Math.min(this.timeoutMs, Math.floor(value)))
      : this.timeoutMs;
  }

  private headers(): HeadersInit {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      "User-Agent": "creative-production/1.0",
    };
  }
}

export function createOpenAIProviderFromEnv(
  env: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
): OpenAIGenerationProvider {
  return new OpenAIGenerationProvider({
    apiKey: env.OPENAI_API_KEY,
    manualUncertaintyReconciliation:
      env.CREATIVE_OPENAI_MANUAL_UNCERTAINTY_RECONCILIATION === "enabled",
    fetch: fetchImpl,
  });
}

function validateInput(
  input: ProviderSubmitInput,
  configured: boolean,
): string | undefined {
  if (!configured) return "PROVIDER_NOT_CONFIGURED";
  if (
    input.operation !== "image" ||
    input.model !== OPENAI_BRAND_IMAGE_MODEL_KEY
  )
    return "MODEL_NOT_CONFIGURED";
  const prompt = assembleBrandPrompt(input.prompt, input.brandContext);
  if (
    !isClientReference(input.clientReference) ||
    typeof prompt !== "string" ||
    prompt.length === 0 ||
    prompt.length > PROVIDER_INPUT_STRING_MAX
  )
    return "INVALID_PROVIDER_INPUT";
  if (input.options && Object.keys(input.options).length > 0)
    return "INVALID_PROVIDER_INPUT";
  if (input.brandReferenceImage) {
    const reference = validateProviderReferenceImage(input.brandReferenceImage);
    if (
      !reference ||
      estimateBase64Bytes(reference.dataUri) >
        OPENAI_BRAND_IMAGE_REFERENCE_MAX_BYTES
    )
      return "INVALID_BRAND_REFERENCE_IMAGE";
  }
  return undefined;
}

function mapResponse(
  body: Record<string, unknown>,
  clientReference: string,
  expectedId?: string,
): ProviderJobSnapshot {
  const id = typeof body.id === "string" ? body.id : undefined;
  const metadata = isRecord(body.metadata) ? body.metadata : undefined;
  if (
    !isProviderJobId(id) ||
    (expectedId && id !== expectedId) ||
    body.model !== OPENAI_BRAND_IMAGE_RESPONSES_MODEL ||
    body.background !== true ||
    body.store !== true ||
    body.max_output_tokens !== 512 ||
    body.max_tool_calls !== 1 ||
    !hasForcedImageToolChoice(body.tool_choice) ||
    !metadata ||
    metadata.creative_client_reference !== clientReference ||
    metadata.creative_model_version !== OPENAI_BRAND_IMAGE_MODEL_VERSION ||
    !hasPinnedImageTool(
      body.tools,
      metadata.creative_action,
      metadata.creative_size,
    )
  )
    return snapshot(
      "unknown",
      isProviderJobId(id) ? id : undefined,
      "PROVIDER_ID_MODEL_OR_REFERENCE_MISMATCH",
    );

  const status = body.status;
  const imageCalls = getImageCalls(body.output);
  if (status === "queued") return observed("accepted", id);
  if (status === "in_progress") return observed("running", id);
  if (status === "canceled" || status === "cancelled")
    return observed("canceled", id);
  if (status === "failed" || status === "incomplete")
    return observed("failed", id, "PROVIDER_GENERATION_FAILED");
  if (status !== "completed")
    return snapshot("unknown", id, "PROVIDER_STATUS_UNRECOGNIZED");

  if (
    imageCalls.length === 1 &&
    imageCalls[0]?.action !== metadata.creative_action
  )
    return snapshot("unknown", id, "PROVIDER_OUTPUT_IDENTITY_MISMATCH");

  const urls =
    imageCalls.length === 1
      ? imageCalls
          .filter(
            (item) =>
              item.status === "completed" &&
              item.action === metadata.creative_action &&
              isImageItemId(item.id) &&
              typeof item.result === "string",
          )
          .map((item) =>
            createArtifactUrl(id, item.id as string, clientReference),
          )
      : [];
  const first = imageCalls[0];
  return {
    ...snapshot("succeeded", id, undefined, undefined, urls),
    outputCount: imageCalls.length,
    verifiedObservation: {
      authenticated: true,
      modelVersion: OPENAI_BRAND_IMAGE_MODEL_VERSION,
      responseId: id,
      observedAt: new Date().toISOString(),
    },
    ...(imageCalls.length === 1 && first?.status !== "completed"
      ? { errorCode: "PROVIDER_IMAGE_OUTPUT_INCOMPLETE" }
      : {}),
  };
}

function getImageCalls(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is Record<string, unknown> =>
      isRecord(item) && item.type === "image_generation_call",
  );
}

function hasPinnedImageTool(
  value: unknown,
  action: unknown,
  size: unknown,
): boolean {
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
      size === "1024x1024" &&
      tool.size === size &&
      tool.output_format === "jpeg",
  );
}

function hasForcedImageToolChoice(value: unknown) {
  return isRecord(value) && value.type === "image_generation";
}

function createArtifactUrl(
  responseId: string,
  itemId: string,
  clientReference: string,
) {
  const fragment = new URLSearchParams({
    image: itemId,
    model: OPENAI_BRAND_IMAGE_RESPONSES_MODEL,
    client: encodeBase64Url(clientReference),
  });
  return `${API_ORIGIN}/responses/${responseId}#${fragment.toString()}`;
}

async function readJson(
  response: Response,
): Promise<Record<string, unknown> | undefined> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES) {
    await response.body?.cancel();
    return undefined;
  }
  try {
    let text = "";
    if (response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          return undefined;
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } else {
      text = await response.text();
      if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES)
        return undefined;
    }
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

function snapshot(
  status: ProviderJobSnapshot["status"],
  providerJobId?: string,
  errorCode?: string,
  retryAfterMs?: number,
  outputUrls: string[] = [],
): ProviderJobSnapshot {
  return {
    provider: "openai",
    status,
    ...(providerJobId ? { providerJobId } : {}),
    outputUrls,
    ...(errorCode ? { errorCode } : {}),
    ...(retryAfterMs ? { retryAfterMs } : {}),
  };
}

function isExpectedModel(value: { model: string; modelVersion: string }) {
  return (
    value.model === OPENAI_BRAND_IMAGE_MODEL_KEY &&
    value.modelVersion === OPENAI_BRAND_IMAGE_MODEL_VERSION
  );
}

function isClientReference(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9:._-]{1,200}$/.test(value);
}

function isProviderJobId(value: unknown): value is string {
  return typeof value === "string" && /^resp_[A-Za-z0-9_-]{1,200}$/.test(value);
}

function isImageItemId(value: unknown): value is string {
  return typeof value === "string" && /^ig_[A-Za-z0-9_-]{1,200}$/.test(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function observed(
  status: ProviderJobSnapshot["status"],
  responseId: string,
  errorCode?: string,
): ProviderJobSnapshot {
  return {
    ...snapshot(status, responseId, errorCode),
    verifiedObservation: {
      authenticated: true,
      modelVersion: OPENAI_BRAND_IMAGE_MODEL_VERSION,
      responseId,
      observedAt: new Date().toISOString(),
    },
  };
}

function encodeBase64Url(value: string) {
  return Buffer.from(value, "utf8").toString("base64url");
}

function estimateBase64Bytes(dataUri: string) {
  const comma = dataUri.indexOf(",");
  return comma < 0
    ? Number.POSITIVE_INFINITY
    : Math.floor(((dataUri.length - comma - 1) * 3) / 4);
}

function clampTimeout(value: number | undefined) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1000, Math.min(MAX_TIMEOUT_MS, Math.floor(value)))
    : MAX_TIMEOUT_MS;
}

function retryAfter(response: Response): number | undefined {
  const value = Number(response.headers.get("retry-after"));
  return Number.isFinite(value) && value > 0
    ? Math.min(value * 1000, 60_000)
    : undefined;
}
