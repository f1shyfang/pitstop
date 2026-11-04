import {
  assembleBrandPrompt,
  PROVIDER_INPUT_JSON_MAX,
  PROVIDER_INPUT_STRING_MAX,
} from "./brand-context";
import {
  isPinnedBrandReferenceModel,
  PINNED_BRAND_REFERENCE_MODEL_KEY,
  PINNED_BRAND_REFERENCE_MODEL_VERSION,
  validateProviderReferenceImage,
} from "./brand-image-reference";
import type {
  GenerationProvider,
  ProviderArtifactDownload,
  ProviderCapability,
  ProviderJobSnapshot,
  ProviderOperation,
  ProviderSubmitInput,
} from "./contracts";
import { downloadReplicateArtifact } from "./replicate-artifact";

const API_ORIGIN = "https://api.replicate.com/v1";
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_OUTPUT_URLS = 20;

export type ReplicateModelConfig = {
  /** Product-facing stable model key. It is not interpolated into a URL. */
  key: string;
  operation: ProviderOperation;
  /** Immutable Replicate version hash. */
  version: string;
  /** Replicate model input field to which Creative's prompt is mapped. */
  promptField?: string;
  /** Only explicitly listed model-specific options can reach the provider. */
  allowedOptionKeys?: readonly string[];
  /** Explicit opt-in; only the named pinned image model can enable this. */
  allowBrandReference?: boolean;
};

export type ReplicateProviderConfig = {
  apiToken?: string;
  models?: readonly ReplicateModelConfig[];
  /** Requires an approved operator reconciliation procedure before enabling submit. */
  manualUncertaintyReconciliation?: boolean;
  requestTimeoutMs?: number;
  maxArtifactBytes?: number;
  fetch?: typeof fetch;
};

/**
 * Replicate HTTP prediction adapter. It only exposes configured immutable model
 * versions and never accepts an API origin or arbitrary provider URL from callers.
 */
export class ReplicateGenerationProvider implements GenerationProvider {
  readonly id = "replicate";
  private readonly token: string | undefined;
  private readonly manualUncertaintyReconciliation: boolean;
  private readonly configuredModels: readonly ReplicateModelConfig[];
  private readonly timeoutMs: number;
  private readonly maxArtifactBytes: number | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(config: ReplicateProviderConfig) {
    this.token = config.apiToken?.trim() || undefined;
    this.manualUncertaintyReconciliation =
      config.manualUncertaintyReconciliation === true;
    this.configuredModels = (config.models ?? []).filter(isValidModelConfig);
    this.timeoutMs = clampTimeout(config.requestTimeoutMs);
    this.maxArtifactBytes = config.maxArtifactBytes;
    this.fetchImpl = config.fetch ?? fetch;
  }

  capabilities(): readonly ProviderCapability[] {
    if (!this.token || !this.manualUncertaintyReconciliation) return [];
    return this.configuredModels.map((model) => ({
      provider: this.id,
      model: model.key,
      operation: model.operation,
    }));
  }

  preflight(input: ProviderSubmitInput) {
    if (!this.token) return { ok: false, errorCode: "PROVIDER_NOT_CONFIGURED" };
    if (!this.manualUncertaintyReconciliation)
      return { ok: false, errorCode: "MANUAL_RECONCILIATION_NOT_ENABLED" };
    const model = this.configuredModels.find(
      (entry) =>
        entry.key === input.model && entry.operation === input.operation,
    );
    if (!model) return { ok: false, errorCode: "MODEL_NOT_CONFIGURED" };
    if (input.brandReferenceImage && !isPinnedBrandReferenceModel(model))
      return { ok: false, errorCode: "BRAND_REFERENCE_UNSUPPORTED" };
    const prompt = assembleBrandPrompt(input.prompt, input.brandContext);
    if (
      !isBoundedText(input.clientReference, 200) ||
      !isBoundedText(prompt, PROVIDER_INPUT_STRING_MAX)
    )
      return { ok: false, errorCode: "INVALID_PROVIDER_INPUT" };
    const modelOptions: Record<string, unknown> = { ...(input.options ?? {}) };
    if (isPinnedBrandReferenceModel(model)) {
      const publicRatio = Object.hasOwn(modelOptions, "aspectRatio");
      const providerRatio = Object.hasOwn(modelOptions, "aspect_ratio");
      if (
        (publicRatio && providerRatio) ||
        Object.keys(modelOptions).some(
          (key) => !["aspectRatio", "aspect_ratio", "seed"].includes(key),
        )
      )
        return { ok: false, errorCode: "INVALID_PROVIDER_INPUT" };
      const ratio = publicRatio
        ? modelOptions.aspectRatio
        : modelOptions.aspect_ratio;
      if (
        ratio !== undefined &&
        !["9:16", "1:1", "16:9"].includes(String(ratio))
      )
        return { ok: false, errorCode: "INVALID_PROVIDER_INPUT" };
      if (
        modelOptions.seed !== undefined &&
        (!Number.isSafeInteger(modelOptions.seed) ||
          Number(modelOptions.seed) < 0 ||
          Number(modelOptions.seed) > 2_147_483_647)
      )
        return { ok: false, errorCode: "INVALID_PROVIDER_INPUT" };
      if (publicRatio) {
        modelOptions.aspect_ratio = modelOptions.aspectRatio;
        delete modelOptions.aspectRatio;
      }
    }
    const promptField = model.promptField ?? "prompt";
    if (
      Object.hasOwn(modelOptions, promptField) ||
      Object.hasOwn(modelOptions, "input_image")
    )
      return { ok: false, errorCode: "INVALID_PROVIDER_INPUT" };
    const inputBody: Record<string, unknown> = {
      ...modelOptions,
      [promptField]: prompt,
    };
    if (
      !isSafeOptions(
        inputBody,
        new Set([...(model.allowedOptionKeys ?? []), promptField]),
      )
    )
      return { ok: false, errorCode: "INVALID_PROVIDER_INPUT" };
    if (input.brandReferenceImage) {
      const validated = validateProviderReferenceImage(
        input.brandReferenceImage,
      );
      if (!validated)
        return { ok: false, errorCode: "INVALID_BRAND_REFERENCE_IMAGE" };
    }
    return { ok: true, modelVersion: model.version };
  }

  async submit(input: ProviderSubmitInput): Promise<ProviderJobSnapshot> {
    if (!this.token)
      return snapshot("unknown", undefined, "PROVIDER_NOT_CONFIGURED");
    if (!this.manualUncertaintyReconciliation)
      return snapshot(
        "unknown",
        undefined,
        "MANUAL_RECONCILIATION_NOT_ENABLED",
      );
    const model = this.configuredModels.find(
      (entry) =>
        entry.key === input.model && entry.operation === input.operation,
    );
    if (!model) return snapshot("unknown", undefined, "MODEL_NOT_CONFIGURED");
    if (input.brandReferenceImage && !isPinnedBrandReferenceModel(model))
      return snapshot("failed", undefined, "BRAND_REFERENCE_UNSUPPORTED");
    const prompt = assembleBrandPrompt(input.prompt, input.brandContext);
    if (
      !isBoundedText(input.clientReference, 200) ||
      !isBoundedText(prompt, PROVIDER_INPUT_STRING_MAX)
    ) {
      return snapshot("failed", undefined, "INVALID_PROVIDER_INPUT");
    }

    const modelOptions: Record<string, unknown> = { ...(input.options ?? {}) };
    if (isPinnedBrandReferenceModel(model)) {
      const hasPublicAspectRatio = Object.hasOwn(modelOptions, "aspectRatio");
      const hasProviderAspectRatio = Object.hasOwn(
        modelOptions,
        "aspect_ratio",
      );
      if (
        (hasPublicAspectRatio && hasProviderAspectRatio) ||
        Object.keys(modelOptions).some(
          (key) =>
            key !== "aspectRatio" && key !== "aspect_ratio" && key !== "seed",
        )
      )
        return snapshot("failed", undefined, "INVALID_PROVIDER_INPUT");
      const aspectRatio = hasPublicAspectRatio
        ? modelOptions.aspectRatio
        : modelOptions.aspect_ratio;
      if (
        aspectRatio !== undefined &&
        aspectRatio !== "9:16" &&
        aspectRatio !== "1:1" &&
        aspectRatio !== "16:9"
      )
        return snapshot("failed", undefined, "INVALID_PROVIDER_INPUT");
      if (
        modelOptions.seed !== undefined &&
        (!Number.isSafeInteger(modelOptions.seed) ||
          Number(modelOptions.seed) < 0 ||
          Number(modelOptions.seed) > 2_147_483_647)
      )
        return snapshot("failed", undefined, "INVALID_PROVIDER_INPUT");
      if (hasPublicAspectRatio) {
        modelOptions.aspect_ratio = modelOptions.aspectRatio;
        delete modelOptions.aspectRatio;
      }
    }
    const inputBody: Record<string, unknown> = { ...modelOptions };
    const promptField = model.promptField ?? "prompt";
    if (
      Object.hasOwn(modelOptions, promptField) ||
      Object.hasOwn(modelOptions, "input_image")
    )
      return snapshot("failed", undefined, "INVALID_PROVIDER_INPUT");
    inputBody[promptField] = prompt;
    if (
      !isSafeOptions(
        inputBody,
        new Set([...(model.allowedOptionKeys ?? []), promptField]),
      )
    )
      return snapshot("failed", undefined, "INVALID_PROVIDER_INPUT");

    if (input.brandReferenceImage) {
      const validated = validateProviderReferenceImage(
        input.brandReferenceImage,
      );
      if (!validated)
        return snapshot("failed", undefined, "INVALID_BRAND_REFERENCE_IMAGE");
      // Reference media has a separate bound from the textual prompt/options.
      inputBody.input_image = validated.dataUri;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${API_ORIGIN}/predictions`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(this.effectiveTimeout(input.timeoutMs)),
        headers: this.headers(),
        body: JSON.stringify({ version: model.version, input: inputBody }),
      });
    } catch {
      return snapshot("unknown", undefined, "SUBMIT_OUTCOME_UNKNOWN");
    }

    if (!response.ok) {
      if (
        response.status === 408 ||
        response.status === 429 ||
        response.status >= 500
      ) {
        return snapshot(
          "unknown",
          undefined,
          "SUBMIT_OUTCOME_UNKNOWN",
          retryAfter(response),
        );
      }
      return snapshot("failed", undefined, "PROVIDER_REJECTED_REQUEST");
    }

    const body = await readJson(response);
    if (!body || typeof body.id !== "string" || body.id.length > 200) {
      return snapshot("unknown", undefined, "SUBMIT_RESPONSE_UNREADABLE");
    }
    return mapPrediction(body, model.version);
  }

  async get(
    _clientReference: string,
    providerJobId?: string,
    timeoutMs?: number,
    expected?: { model: string; modelVersion: string },
  ): Promise<ProviderJobSnapshot> {
    if (!this.token)
      return snapshot("unknown", providerJobId, "PROVIDER_NOT_CONFIGURED");
    if (!isProviderJobId(providerJobId)) {
      // Replicate does not document lookup by caller-supplied client reference.
      return snapshot(
        "unknown",
        undefined,
        "LOOKUP_BY_CLIENT_REFERENCE_UNSUPPORTED",
      );
    }
    if (
      expected &&
      !this.configuredModels.some(
        (entry) =>
          entry.key === expected.model &&
          entry.version === expected.modelVersion,
      )
    )
      return snapshot("unknown", providerJobId, "MODEL_VERSION_NOT_CONFIGURED");
    return this.requestPrediction(
      providerJobId,
      "GET",
      timeoutMs,
      providerJobId,
      expected?.modelVersion,
    );
  }

  async cancel(
    _clientReference: string,
    providerJobId?: string,
    timeoutMs?: number,
  ): Promise<ProviderJobSnapshot> {
    if (!this.token)
      return snapshot("unknown", providerJobId, "PROVIDER_NOT_CONFIGURED");
    if (!isProviderJobId(providerJobId)) {
      return snapshot(
        "unknown",
        undefined,
        "LOOKUP_BY_CLIENT_REFERENCE_UNSUPPORTED",
      );
    }
    return this.requestPrediction(`${providerJobId}/cancel`, "POST", timeoutMs);
  }

  /** Replicate outputs require bearer auth and still need caller-side byte verification. */
  downloadArtifact(
    url: string,
    timeoutMs?: number,
  ): Promise<ProviderArtifactDownload> {
    if (!this.token) throw new Error("PROVIDER_NOT_CONFIGURED");
    return downloadReplicateArtifact({
      url,
      token: this.token,
      fetch: this.fetchImpl,
      timeoutMs: this.effectiveTimeout(timeoutMs),
      maxBytes: this.maxArtifactBytes,
    });
  }

  private async requestPrediction(
    path: string,
    method: "GET" | "POST",
    timeoutMs?: number,
    expectedId?: string,
    expectedVersion?: string,
  ): Promise<ProviderJobSnapshot> {
    try {
      const response = await this.fetchImpl(
        `${API_ORIGIN}/predictions/${path}`,
        {
          method,
          redirect: "error",
          signal: AbortSignal.timeout(this.effectiveTimeout(timeoutMs)),
          headers: this.headers(),
        },
      );
      if (!response.ok) {
        return snapshot(
          "unknown",
          path.split("/")[0],
          "PROVIDER_LOOKUP_UNAVAILABLE",
          retryAfter(response),
        );
      }
      const body = await readJson(response);
      return body
        ? mapPrediction(body, expectedVersion, expectedId)
        : snapshot("unknown", undefined, "PROVIDER_RESPONSE_UNREADABLE");
    } catch {
      return snapshot(
        "unknown",
        path.split("/")[0],
        "PROVIDER_LOOKUP_UNAVAILABLE",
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
      Authorization: `Bearer ${this.token}`,
      "Content-Type": "application/json",
      "User-Agent": "creative-production/1.0",
    };
  }
}

export function createReplicateProviderFromEnv(
  env: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
): ReplicateGenerationProvider {
  const models: ReplicateModelConfig[] = [];
  const imageVersion = env.CREATIVE_REPLICATE_IMAGE_VERSION?.trim();
  const videoVersion = env.CREATIVE_REPLICATE_VIDEO_VERSION?.trim();
  if (imageVersion) {
    models.push({
      key: "replicate-image",
      operation: "image",
      version: imageVersion,
      allowedOptionKeys: parseCsv(env.CREATIVE_REPLICATE_IMAGE_OPTION_KEYS),
    });
  }
  if (videoVersion) {
    models.push({
      key: "replicate-video",
      operation: "video",
      version: videoVersion,
      allowedOptionKeys: parseCsv(env.CREATIVE_REPLICATE_VIDEO_OPTION_KEYS),
    });
  }
  if (
    env.CREATIVE_REPLICATE_BRAND_REFERENCE_ENABLED === "enabled" &&
    env.REPLICATE_API_TOKEN?.trim() &&
    env.CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION === "enabled"
  ) {
    models.push({
      key: PINNED_BRAND_REFERENCE_MODEL_KEY,
      operation: "image",
      version: PINNED_BRAND_REFERENCE_MODEL_VERSION,
      allowedOptionKeys: ["aspect_ratio", "seed"],
      allowBrandReference: true,
    });
  }
  return new ReplicateGenerationProvider({
    apiToken: env.REPLICATE_API_TOKEN,
    manualUncertaintyReconciliation:
      env.CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION === "enabled",
    models,
    fetch: fetchImpl,
  });
}

async function readJson(
  response: Response,
): Promise<Record<string, unknown> | undefined> {
  const contentLength = Number(response.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_RESPONSE_BYTES)
    return undefined;
  try {
    let text: string;
    if (response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let totalBytes = 0;
      let output = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > MAX_RESPONSE_BYTES) {
          await reader.cancel();
          return undefined;
        }
        output += decoder.decode(value, { stream: true });
      }
      text = output + decoder.decode();
    } else {
      text = await response.text();
      if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES)
        return undefined;
    }
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function mapPrediction(
  body: Record<string, unknown>,
  expectedVersion?: string,
  expectedId?: string,
): ProviderJobSnapshot {
  const id =
    typeof body.id === "string" && body.id.length <= 200 ? body.id : undefined;
  const status = body.status;
  const version = typeof body.version === "string" ? body.version : undefined;
  if (
    !isProviderJobId(id) ||
    (expectedId && id !== expectedId) ||
    (expectedVersion !== undefined &&
      version !== undefined &&
      version !== expectedVersion)
  )
    return snapshot("unknown", id, "PROVIDER_ID_OR_VERSION_MISMATCH");
  const observation =
    expectedVersion && version === expectedVersion
      ? {
          authenticated: true as const,
          modelVersion: expectedVersion,
          responseId: id,
          observedAt: new Date().toISOString(),
        }
      : undefined;
  const observed = (value: ProviderJobSnapshot): ProviderJobSnapshot =>
    observation ? { ...value, verifiedObservation: observation } : value;
  if (status === "starting") return observed(snapshot("accepted", id));
  if (status === "processing") return observed(snapshot("running", id));
  if (status === "succeeded") {
    const outputs = extractHttpsOutputs(body.output);
    return observed({
      ...snapshot("succeeded", id, undefined, undefined, outputs.urls),
      outputCount: outputs.count,
    });
  }
  if (status === "failed")
    return observed(snapshot("failed", id, "PROVIDER_GENERATION_FAILED"));
  if (status === "canceled") return observed(snapshot("canceled", id));
  return snapshot("unknown", id, "PROVIDER_STATUS_UNRECOGNIZED");
}

function extractHttpsOutputs(value: unknown): {
  urls: string[];
  count: number;
} {
  const urls: string[] = [];
  const uniqueUrls = new Set<string>();
  let count = 0;
  const visit = (item: unknown, depth: number): void => {
    if (depth > 8) return;
    if (typeof item === "string") {
      count += 1;
      try {
        const url = new URL(item);
        if (
          url.protocol === "https:" &&
          url.username === "" &&
          url.password === ""
        ) {
          const canonical = url.toString();
          if (!uniqueUrls.has(canonical) && urls.length < MAX_OUTPUT_URLS) {
            uniqueUrls.add(canonical);
            urls.push(canonical);
          }
        }
      } catch {}
    } else if (Array.isArray(item)) {
      for (const child of item) visit(child, depth + 1);
    } else if (item && typeof item === "object") {
      for (const child of Object.values(item as Record<string, unknown>))
        visit(child, depth + 1);
    }
  };
  visit(value, 0);
  return { urls, count };
}

function snapshot(
  state: ProviderJobSnapshot["status"],
  providerJobId?: string,
  errorCode?: string,
  retryAfterMs?: number,
  outputUrls: string[] = [],
): ProviderJobSnapshot {
  return {
    provider: "replicate",
    status: state,
    ...(providerJobId ? { providerJobId } : {}),
    outputUrls,
    ...(errorCode ? { errorCode } : {}),
    ...(retryAfterMs ? { retryAfterMs } : {}),
  };
}

function isValidModelConfig(value: ReplicateModelConfig): boolean {
  return Boolean(
    value &&
      /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(value.key) &&
      (value.operation === "image" || value.operation === "video") &&
      /^[a-f0-9]{64}$/i.test(value.version) &&
      (value.allowBrandReference !== true ||
        isPinnedBrandReferenceModel(value)) &&
      (!value.promptField ||
        /^[a-z][a-z0-9_]{0,79}$/i.test(value.promptField)) &&
      (value.allowedOptionKeys ?? []).every(
        (key) =>
          /^[a-z][a-z0-9_]{0,79}$/i.test(key) &&
          key !== (value.promptField ?? "prompt"),
      ),
  );
}

function isSafeOptions(
  value: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
): value is Record<string, string | number | boolean | null> {
  if (Object.keys(value).length > 80) return false;
  for (const [key, item] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9_]{0,79}$/i.test(key) || !allowedKeys.has(key))
      return false;
    if (item !== null && !["string", "number", "boolean"].includes(typeof item))
      return false;
    if (typeof item === "string" && item.length > PROVIDER_INPUT_STRING_MAX)
      return false;
    if (typeof item === "number" && !Number.isFinite(item)) return false;
  }
  return JSON.stringify(value).length <= PROVIDER_INPUT_JSON_MAX;
}

function parseCsv(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function isBoundedText(value: unknown, max: number): value is string {
  return (
    typeof value === "string" && value.trim().length > 0 && value.length <= max
  );
}

function isProviderJobId(value: string | undefined): value is string {
  return typeof value === "string" && /^[a-z0-9-]{8,200}$/i.test(value);
}

function retryAfter(response: Response): number | undefined {
  const raw = response.headers.get("retry-after");
  if (!raw) return undefined;
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(seconds * 1_000, 60_000)
    : undefined;
}

function clampTimeout(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(1_000, Math.min(20_000, Math.floor(value)))
    : 20_000;
}
