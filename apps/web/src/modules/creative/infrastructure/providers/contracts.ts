import type { ProviderBrandContext } from "./brand-context";

export type ProviderOperation = "image" | "video";

export type ProviderCapability = {
  provider: string;
  model: string;
  operation: ProviderOperation;
};

export type ProviderSubmitInput = {
  operation: ProviderOperation;
  model: string;
  clientReference: string;
  prompt: string;
  /** Immutable server-captured Brand text context. Media is deliberately excluded until supported. */
  brandContext?: ProviderBrandContext;
  /** Ephemeral server-materialized Brand image. Never read this from request JSON. */
  brandReferenceImage?: ProviderReferenceImage;
  /** Model-specific scalar settings resolved and validated by Creative. */
  options?: Record<string, unknown>;
  /** Remaining worker budget; adapters clamp it to their configured upper bound. */
  timeoutMs?: number;
};

/**
 * One transient, verified image reference for the narrowly pinned Brand model.
 * The server materializer is responsible for authorizing and reading the source
 * asset; the adapter rechecks this transport DTO before sending it upstream.
 */
export type ProviderReferenceImage = {
  assetId: string;
  version: string;
  mime: "image/jpeg" | "image/png" | "image/webp";
  dataUri: string;
};

export type ProviderJobState =
  | "accepted"
  | "running"
  | "succeeded"
  | "failed"
  | "canceled"
  | "unknown";

export type ProviderJobSnapshot = {
  provider: string;
  status: ProviderJobState;
  providerJobId?: string;
  /** HTTPS outputs only; caller must fetch through its allowlisted, bounded verifier. */
  outputUrls: string[];
  /** Raw valid HTTPS output occurrences before URL deduplication, when known. */
  outputCount?: number;
  /** Stable, non-sensitive machine code. Provider error bodies are never forwarded. */
  errorCode?: string;
  retryAfterMs?: number;
  /** Created by the authenticated provider adapter after ID/version validation. */
  verifiedObservation?: {
    authenticated: true;
    modelVersion: string;
    responseId: string;
    observedAt: string;
  };
};

export type ProviderArtifactDownload = {
  bytes: Uint8Array;
  contentType?: string;
};

/**
 * A provider adapter never decides whether to retry a submission. The worker owns
 * dispatch idempotency and must reconcile `unknown` before any further submit.
 */
export interface GenerationProvider {
  readonly id: string;
  capabilities(): readonly ProviderCapability[];
  preflight?(input: ProviderSubmitInput): {
    ok: boolean;
    modelVersion?: string;
    errorCode?: string;
  };
  submit(input: ProviderSubmitInput): Promise<ProviderJobSnapshot>;
  get(
    clientReference: string,
    providerJobId?: string,
    timeoutMs?: number,
    expected?: { model: string; modelVersion: string },
  ): Promise<ProviderJobSnapshot>;
  cancel(
    clientReference: string,
    providerJobId?: string,
    timeoutMs?: number,
  ): Promise<ProviderJobSnapshot>;
}
