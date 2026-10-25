import type { ProviderArtifactDownload } from "./contracts";
import { downloadReplicateArtifact } from "./replicate-artifact";

const API_ORIGIN = "https://api.replicate.com/v1";
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_INPUT_BYTES = 64 * 1024;

export type TrainingStatus =
  | "accepted"
  | "running"
  | "succeeded"
  | "failed"
  | "canceled"
  | "unknown";

export type TrainingCapability = {
  provider: "replicate";
  model: string;
  destination: string;
};

export type TrainingSubmitInput = {
  model: string;
  clientReference: string;
  /**
   * HTTPS archive URL created from verified, authorized workspace media by the
   * storage/input integration. This adapter never creates or hosts the dataset.
   */
  datasetUrl: string;
  /** Model-specific scalar fields only; dataset field is set by the adapter. */
  options?: Record<string, unknown>;
};

export type TrainingSnapshot = {
  provider: "replicate";
  status: TrainingStatus;
  trainingId?: string;
  /** Replicate training output.version; caller still validates the destination/version. */
  trainedVersionId?: string;
  /** HTTPS artifact candidates; caller must verify and persist them before readiness. */
  artifactUrls: string[];
  errorCode?: string;
  retryAfterMs?: number;
};

export interface PersonaTrainingProvider {
  capabilities(): readonly TrainingCapability[];
  submit(input: TrainingSubmitInput): Promise<TrainingSnapshot>;
  get(clientReference: string, trainingId?: string): Promise<TrainingSnapshot>;
  cancel(
    clientReference: string,
    trainingId?: string,
  ): Promise<TrainingSnapshot>;
}

export type ReplicateTrainingModelConfig = {
  key: string;
  modelOwner: string;
  modelName: string;
  modelVersion: string;
  destinationOwner: string;
  destinationName: string;
  trainingDataField: string;
  /** Only explicitly listed model-specific scalar fields can reach the provider. */
  allowedOptionKeys?: readonly string[];
};

export type ReplicateTrainingProviderConfig = {
  apiToken?: string;
  models?: readonly ReplicateTrainingModelConfig[];
  /** Requires an approved operator reconciliation procedure before enabling submit. */
  manualUncertaintyReconciliation?: boolean;
  /** Exact HTTPS origins for provider-fetchable dataset URLs from owned storage. */
  allowedDatasetOrigins?: readonly string[];
  requestTimeoutMs?: number;
  maxArtifactBytes?: number;
  fetch?: typeof fetch;
};

export class ReplicateTrainingProvider implements PersonaTrainingProvider {
  private readonly token: string | undefined;
  private readonly manualUncertaintyReconciliation: boolean;
  private readonly models: readonly ReplicateTrainingModelConfig[];
  private readonly datasetOrigins: ReadonlySet<string>;
  private readonly timeoutMs: number;
  private readonly maxArtifactBytes: number | undefined;
  private readonly fetchImpl: typeof fetch;

  constructor(config: ReplicateTrainingProviderConfig) {
    this.token = config.apiToken?.trim() || undefined;
    this.manualUncertaintyReconciliation =
      config.manualUncertaintyReconciliation === true;
    this.models = (config.models ?? []).filter(isValidModel);
    this.datasetOrigins = new Set(
      (config.allowedDatasetOrigins ?? []).flatMap(normalizeOrigin),
    );
    this.timeoutMs = clampTimeout(config.requestTimeoutMs);
    this.maxArtifactBytes = config.maxArtifactBytes;
    this.fetchImpl = config.fetch ?? fetch;
  }

  capabilities(): readonly TrainingCapability[] {
    if (
      !this.token ||
      !this.manualUncertaintyReconciliation ||
      this.datasetOrigins.size === 0
    )
      return [];
    return this.models.map((model) => ({
      provider: "replicate",
      model: model.key,
      destination: `${model.destinationOwner}/${model.destinationName}`,
    }));
  }

  async submit(input: TrainingSubmitInput): Promise<TrainingSnapshot> {
    if (!this.token)
      return trainingSnapshot("unknown", undefined, "PROVIDER_NOT_CONFIGURED");
    if (!this.manualUncertaintyReconciliation)
      return trainingSnapshot(
        "unknown",
        undefined,
        "MANUAL_RECONCILIATION_NOT_ENABLED",
      );
    const model = this.models.find((entry) => entry.key === input.model);
    if (!model)
      return trainingSnapshot(
        "unknown",
        undefined,
        "TRAINING_MODEL_NOT_CONFIGURED",
      );
    if (
      !isBoundedText(input.clientReference, 200) ||
      !this.isAllowedDatasetUrl(input.datasetUrl)
    ) {
      return trainingSnapshot("failed", undefined, "INVALID_TRAINING_INPUT");
    }
    const trainingInput: Record<string, unknown> = { ...(input.options ?? {}) };
    trainingInput[model.trainingDataField] = input.datasetUrl;
    if (
      !isSafeOptions(
        trainingInput,
        new Set([...(model.allowedOptionKeys ?? []), model.trainingDataField]),
      )
    )
      return trainingSnapshot("failed", undefined, "INVALID_TRAINING_INPUT");

    const path = `/models/${model.modelOwner}/${model.modelName}/versions/${model.modelVersion}/trainings`;
    let response: Response;
    try {
      response = await this.fetchImpl(`${API_ORIGIN}${path}`, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: this.headers(),
        body: JSON.stringify({
          destination: `${model.destinationOwner}/${model.destinationName}`,
          input: trainingInput,
        }),
      });
    } catch {
      return trainingSnapshot(
        "unknown",
        undefined,
        "TRAINING_SUBMIT_OUTCOME_UNKNOWN",
      );
    }

    if (!response.ok) {
      if (
        response.status === 408 ||
        response.status === 429 ||
        response.status >= 500
      ) {
        return trainingSnapshot(
          "unknown",
          undefined,
          "TRAINING_SUBMIT_OUTCOME_UNKNOWN",
          retryAfter(response),
        );
      }
      return trainingSnapshot(
        "failed",
        undefined,
        "PROVIDER_REJECTED_TRAINING_REQUEST",
      );
    }

    const body = await readJson(response);
    if (!body || typeof body.id !== "string" || body.id.length > 200) {
      return trainingSnapshot(
        "unknown",
        undefined,
        "TRAINING_SUBMIT_RESPONSE_UNREADABLE",
      );
    }
    return mapTraining(body);
  }

  async get(
    _clientReference: string,
    trainingId?: string,
  ): Promise<TrainingSnapshot> {
    if (!this.token)
      return trainingSnapshot("unknown", trainingId, "PROVIDER_NOT_CONFIGURED");
    if (!isProviderId(trainingId)) {
      return trainingSnapshot(
        "unknown",
        undefined,
        "LOOKUP_BY_CLIENT_REFERENCE_UNSUPPORTED",
      );
    }
    return this.requestTraining(trainingId, "GET");
  }

  async cancel(
    _clientReference: string,
    trainingId?: string,
  ): Promise<TrainingSnapshot> {
    if (!this.token)
      return trainingSnapshot("unknown", trainingId, "PROVIDER_NOT_CONFIGURED");
    if (!isProviderId(trainingId)) {
      return trainingSnapshot(
        "unknown",
        undefined,
        "LOOKUP_BY_CLIENT_REFERENCE_UNSUPPORTED",
      );
    }
    return this.requestTraining(`${trainingId}/cancel`, "POST");
  }

  /** Replicate weight files require bearer auth and still need caller-side verification. */
  downloadArtifact(url: string): Promise<ProviderArtifactDownload> {
    if (!this.token) throw new Error("PROVIDER_NOT_CONFIGURED");
    return downloadReplicateArtifact({
      url,
      token: this.token,
      fetch: this.fetchImpl,
      timeoutMs: this.timeoutMs,
      maxBytes: this.maxArtifactBytes,
    });
  }

  private isAllowedDatasetUrl(value: string): boolean {
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.username === "" &&
        url.password === "" &&
        url.hash === "" &&
        this.datasetOrigins.has(url.origin)
      );
    } catch {
      return false;
    }
  }

  private async requestTraining(
    path: string,
    method: "GET" | "POST",
  ): Promise<TrainingSnapshot> {
    try {
      const response = await this.fetchImpl(`${API_ORIGIN}/trainings/${path}`, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: this.headers(),
      });
      if (!response.ok) {
        return trainingSnapshot(
          "unknown",
          path.split("/")[0],
          "PROVIDER_TRAINING_LOOKUP_UNAVAILABLE",
          retryAfter(response),
        );
      }
      const body = await readJson(response);
      return body
        ? mapTraining(body)
        : trainingSnapshot(
            "unknown",
            undefined,
            "PROVIDER_RESPONSE_UNREADABLE",
          );
    } catch {
      return trainingSnapshot(
        "unknown",
        path.split("/")[0],
        "PROVIDER_TRAINING_LOOKUP_UNAVAILABLE",
      );
    }
  }

  private headers(): HeadersInit {
    return {
      Authorization: `Bearer ${this.token}`,
      "Content-Type": "application/json",
      "User-Agent": "creative-production/1.0",
    };
  }
}

export function createReplicateTrainingProviderFromEnv(
  env: Record<string, string | undefined> = process.env,
  fetchImpl?: typeof fetch,
): ReplicateTrainingProvider {
  const model: ReplicateTrainingModelConfig | undefined =
    env.CREATIVE_REPLICATE_TRAINING_MODEL_OWNER &&
    env.CREATIVE_REPLICATE_TRAINING_MODEL_NAME &&
    env.CREATIVE_REPLICATE_TRAINING_MODEL_VERSION &&
    env.CREATIVE_REPLICATE_TRAINING_DESTINATION_OWNER &&
    env.CREATIVE_REPLICATE_TRAINING_DESTINATION_NAME &&
    env.CREATIVE_REPLICATE_TRAINING_DATA_FIELD
      ? {
          key: "replicate-persona-training",
          modelOwner: env.CREATIVE_REPLICATE_TRAINING_MODEL_OWNER,
          modelName: env.CREATIVE_REPLICATE_TRAINING_MODEL_NAME,
          modelVersion: env.CREATIVE_REPLICATE_TRAINING_MODEL_VERSION,
          destinationOwner: env.CREATIVE_REPLICATE_TRAINING_DESTINATION_OWNER,
          destinationName: env.CREATIVE_REPLICATE_TRAINING_DESTINATION_NAME,
          trainingDataField: env.CREATIVE_REPLICATE_TRAINING_DATA_FIELD,
          allowedOptionKeys: parseCsv(
            env.CREATIVE_REPLICATE_TRAINING_OPTION_KEYS,
          ),
        }
      : undefined;
  const origins = (env.CREATIVE_REPLICATE_TRAINING_INPUT_ORIGINS ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
  return new ReplicateTrainingProvider({
    apiToken: env.REPLICATE_API_TOKEN,
    manualUncertaintyReconciliation:
      env.CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION === "enabled",
    models: model ? [model] : [],
    allowedDatasetOrigins: origins,
    fetch: fetchImpl,
  });
}

function mapTraining(body: Record<string, unknown>): TrainingSnapshot {
  const id =
    typeof body.id === "string" && body.id.length <= 200 ? body.id : undefined;
  const status = body.status;
  if (status === "starting") return trainingSnapshot("accepted", id);
  if (status === "processing") return trainingSnapshot("running", id);
  if (status === "succeeded") {
    const output =
      body.output && typeof body.output === "object"
        ? (body.output as Record<string, unknown>)
        : {};
    const trainedVersionId =
      typeof output.version === "string" &&
      /^[a-z0-9][a-z0-9_-]{0,79}\/[a-z0-9][a-z0-9_-]{0,79}:[a-f0-9]{64}$/i.test(
        output.version,
      )
        ? output.version
        : undefined;
    return trainingSnapshot(
      trainedVersionId ? "succeeded" : "unknown",
      id,
      trainedVersionId ? undefined : "TRAINING_ARTIFACT_ID_MISSING",
      undefined,
      trainedVersionId,
      collectHttpsUrls(output),
    );
  }
  if (status === "failed")
    return trainingSnapshot("failed", id, "PROVIDER_TRAINING_FAILED");
  if (status === "canceled") return trainingSnapshot("canceled", id);
  return trainingSnapshot(
    "unknown",
    id,
    "PROVIDER_TRAINING_STATUS_UNRECOGNIZED",
  );
}

function trainingSnapshot(
  status: TrainingStatus,
  trainingId?: string,
  errorCode?: string,
  retryAfterMs?: number,
  trainedVersionId?: string,
  artifactUrls: string[] = [],
): TrainingSnapshot {
  return {
    provider: "replicate",
    status,
    ...(trainingId ? { trainingId } : {}),
    ...(trainedVersionId ? { trainedVersionId } : {}),
    artifactUrls,
    ...(errorCode ? { errorCode } : {}),
    ...(retryAfterMs ? { retryAfterMs } : {}),
  };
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

function collectHttpsUrls(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const urls: string[] = [];
  for (const child of Object.values(value as Record<string, unknown>)) {
    if (typeof child !== "string") continue;
    try {
      const url = new URL(child);
      if (url.protocol === "https:" && !url.username && !url.password)
        urls.push(url.toString());
    } catch {
      // Model output metadata is not an artifact URL.
    }
  }
  return [...new Set(urls)].slice(0, 20);
}

function isValidModel(value: ReplicateTrainingModelConfig): boolean {
  const ownerOrName = /^[a-z0-9][a-z0-9_-]{0,79}$/i;
  return Boolean(
    value &&
      /^[a-z0-9][a-z0-9._-]{0,79}$/i.test(value.key) &&
      ownerOrName.test(value.modelOwner) &&
      ownerOrName.test(value.modelName) &&
      /^[a-f0-9]{64}$/i.test(value.modelVersion) &&
      ownerOrName.test(value.destinationOwner) &&
      ownerOrName.test(value.destinationName) &&
      /^[a-z][a-z0-9_]{0,79}$/i.test(value.trainingDataField) &&
      (value.allowedOptionKeys ?? []).every(
        (key) =>
          /^[a-z][a-z0-9_]{0,79}$/i.test(key) &&
          key !== value.trainingDataField,
      ),
  );
}

function normalizeOrigin(value: string): string[] {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.origin === value.replace(/\/$/, ""))
      return [url.origin];
  } catch {
    // Invalid origin configuration disables provider capability for this origin.
  }
  return [];
}

function isSafeOptions(
  value: Record<string, unknown>,
  allowedKeys: ReadonlySet<string>,
): boolean {
  if (Object.keys(value).length > 80) return false;
  for (const [key, item] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9_]{0,79}$/i.test(key) || !allowedKeys.has(key))
      return false;
    if (item !== null && !["string", "number", "boolean"].includes(typeof item))
      return false;
    if (typeof item === "string" && item.length > 8_000) return false;
    if (typeof item === "number" && !Number.isFinite(item)) return false;
  }
  return JSON.stringify(value).length <= MAX_INPUT_BYTES;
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

function isProviderId(value: string | undefined): value is string {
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
