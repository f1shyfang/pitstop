/** Application boundary for immutable generation output storage. */
export type GeneratedOutputMime =
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "video/mp4"
  | "video/quicktime";

export type GeneratedOutputWrite = {
  workspaceId: string;
  jobId: string;
  bytes: Uint8Array;
  mime: GeneratedOutputMime;
  checksumSha256: string;
  /** Durable, unique write-attempt identity persisted before the provider call. */
  writeAttemptKey: string;
};

export type GeneratedOutputDelete = {
  workspaceId: string;
  jobId: string;
  writeAttemptKey: string;
  objectKey: string;
  objectVersion: string;
};

export type GeneratedOutputPutReceipt = {
  objectKey: string;
  objectVersion: string;
  byteSize: number;
  checksumSha256: string;
  requestId: string;
};

export type GeneratedOutputDeleteReceipt = {
  deleted: true;
  requestId: string;
};

export interface GeneratedOutputStoragePort {
  /** Stable key for the exact workspace, job and pre-persisted write attempt. */
  keyForAttempt(input: {
    workspaceId: string;
    jobId: string;
    writeAttemptKey: string;
  }): string;
  put(input: GeneratedOutputWrite): Promise<GeneratedOutputPutReceipt>;
  /** Permanently deletes only the exact acknowledged, scoped output identity.
   * Providers without addressable physical versions must authenticate the
   * identity token and verify stored bytes before deletion. Callers must prove
   * the persisted write attempt is quiescent before invoking delete.
   */
  delete(input: GeneratedOutputDelete): Promise<GeneratedOutputDeleteReceipt>;
}

export class GeneratedOutputStorageValidationError extends Error {
  readonly kind = "validation" as const;

  constructor(message: string) {
    super(message);
    this.name = "GeneratedOutputStorageValidationError";
  }
}

/** A provider command may have taken effect, so the attempt must remain held. */
export class GeneratedOutputStorageUnknownError extends Error {
  readonly kind = "unknown" as const;

  constructor(
    message: string,
    readonly details: {
      operation: "put" | "delete";
      workspaceId: string;
      jobId: string;
      writeAttemptKey: string;
      objectKey: string;
      requestId?: string;
    },
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "GeneratedOutputStorageUnknownError";
  }
}

export class GeneratedOutputStorageCapabilityError extends Error {
  readonly kind = "capability" as const;
  readonly code = "GENERATION_STORAGE_VERSIONING_UNAVAILABLE" as const;

  constructor(message: string) {
    super(message);
    this.name = "GeneratedOutputStorageCapabilityError";
  }
}
