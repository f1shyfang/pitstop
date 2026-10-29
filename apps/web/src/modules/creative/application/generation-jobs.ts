import { z } from "zod";
import { formats as studioFormats } from "@/components/fastlane/data";
import type { CreativeTransaction } from "../domain/contracts";
import { validateGenerationFormatInput } from "../domain/format-input";
import type {
  GenerationProvider,
  ProviderJobSnapshot,
} from "../infrastructure/providers/contracts";
import { hashCreativeInput } from "./creative-service";

const knownFormatKeys = new Set(
  studioFormats.map((format) => format.slug.split("?")[0]),
);
const formatKeySchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((key) => knownFormatKeys.has(key), "Unknown creative format.");
const versionedRefSchema = z
  .object({
    id: z.string().min(1).max(200),
    version: z.string().min(1).max(100),
  })
  .strict();
const generationOptionsSchema = z
  .object({
    aspectRatio: z.enum(["9:16", "1:1", "16:9"]).optional(),
    durationSeconds: z
      .union([z.literal(15), z.literal(30), z.literal(60)])
      .optional(),
    language: z.enum(["en", "es", "fr", "de"]).optional(),
    captionStyle: z
      .enum(["Classic", "Outline", "Yellow Pop", "Off"])
      .optional(),
    mentionBrand: z.boolean().optional(),
    seed: z.number().int().min(0).max(2_147_483_647).optional(),
  })
  .strict();

export const generationRequestSchema = z
  .object({
    operation: z.enum(["image", "video", "persona_base", "persona_training"]),
    creativeId: z.string().uuid().optional(),
    variantId: z.string().uuid().optional(),
    personaId: z.string().uuid().optional(),
    formatKey: formatKeySchema,
    modeKey: z.enum(["ai:image", "ai:video", "video", "slideshow"]),
    model: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(10_000),
    options: generationOptionsSchema.default({}),
    scriptRevisionId: z.string().uuid().optional(),
    annotationRevisionId: z.string().uuid().optional(),
    brandRef: versionedRefSchema.optional(),
    briefRef: versionedRefSchema.optional(),
    inspiration: z
      .array(
        z
          .object({
            sourceId: z.string().min(1).max(200),
            version: z.string().min(1).max(100),
          })
          .strict(),
      )
      .max(10)
      .default([]),
    media: z
      .array(
        z
          .object({
            assetId: z.string().uuid(),
            version: z.number().int().positive(),
          })
          .strict(),
      )
      .max(10)
      .default([]),
    sets: z
      .array(
        z
          .object({
            setId: z.string().uuid(),
            version: z.number().int().positive(),
            members: z
              .array(
                z
                  .object({
                    assetId: z.string().uuid(),
                    version: z.number().int().positive(),
                  })
                  .strict(),
              )
              .max(100),
          })
          .strict(),
      )
      .max(10)
      .default([]),
  })
  .strict();

export type GenerationRequest = z.infer<typeof generationRequestSchema>;
export type ResolvedGeneration = GenerationRequest & {
  canonicalInput: Record<string, unknown>;
  inputHash: string;
  capabilityVersion: string;
  authorizedSources: Record<string, unknown>;
};

export interface GenerationAccessPort {
  /** Returns the complete server-normalized input, authorized reference versions and immutable provenance. */
  resolveAndAuthorize(input: {
    tx: CreativeTransaction;
    workspaceId: string;
    actorId: string;
    request: GenerationRequest;
  }): Promise<{
    canonicalInput: Record<string, unknown>;
    authorizedSources: Record<string, unknown>;
  }>;
  revalidateBeforeDispatch(input: {
    workspaceId: string;
    actorId: string;
    snapshot: Record<string, unknown>;
  }): Promise<boolean>;
}

export interface GenerationCapabilityPort {
  resolve(input: {
    workspaceId: string;
    operation: GenerationRequest["operation"];
    formatKey: string;
    modeKey: GenerationRequest["modeKey"];
    model: string;
  }): Promise<{ enabled: boolean; version: string; reason?: string }>;
  list?(): Promise<
    Array<{
      formatKey: string;
      modeKey: string;
      available: boolean;
      reason?: string;
      models: Array<{
        id: string;
        label: string;
        operation: "image" | "video";
      }>;
      options: string[];
    }>
  >;
}

export interface GenerationBillingPort {
  quote(input: {
    workspaceId: string;
    actorId: string;
    operation: string;
    inputHash: string;
    snapshot: Record<string, unknown>;
    capabilityVersion: string;
  }): Promise<{
    quoteId: string;
    price: Record<string, unknown>;
    expiresAt: Date;
  }>;
  reserve(input: {
    workspaceId: string;
    actorId: string;
    quoteId: string;
    idempotencyKey: string;
  }): Promise<{
    status: "reserved" | "denied" | "unknown";
    reservationId?: string;
    reasonCode?: string;
  }>;
  capture(input: {
    workspaceId: string;
    reservationId: string;
    idempotencyKey: string;
  }): Promise<"captured" | "unknown" | "failed">;
  release(input: {
    workspaceId: string;
    reservationId: string;
    idempotencyKey: string;
  }): Promise<"released" | "unknown" | "failed">;
  lookup(input: { workspaceId: string; idempotencyKey: string }): Promise<{
    status: "reserved" | "captured" | "released" | "not_found" | "unknown";
    reservationId?: string;
  }>;
}

export interface GenerationRepository {
  saveQuote(input: {
    tx: CreativeTransaction;
    workspaceId: string;
    actorId: string;
    operation: string;
    snapshot: Record<string, unknown>;
    inputHash: string;
    capabilityVersion: string;
    billingQuoteId: string;
    price: Record<string, unknown>;
    expiresAt: Date;
  }): Promise<{ id: string }>;
  consumeQuoteAndEnqueue(input: {
    tx: CreativeTransaction;
    workspaceId: string;
    actorId: string;
    quoteId: string;
    idempotencyKey: string;
    requestHash: string;
    approvedAt: Date;
  }): Promise<{ jobId: string; state: string; reused: boolean }>;
  getJobForWorkspace(input: {
    tx: CreativeTransaction;
    workspaceId: string;
    actorId: string;
    jobId: string;
  }): Promise<GenerationJob | null>;
  cancelQueuedJob(input: {
    tx: CreativeTransaction;
    workspaceId: string;
    actorId: string;
    jobId: string;
  }): Promise<{ id: string; executionState: string; settlementState: string }>;
  getDueWork(limit: number): Promise<GenerationWorkItem[]>;
  claimWork(input: {
    workId: string;
    leaseToken: string;
    leaseUntil: Date;
  }): Promise<boolean>;
  finishWork(input: { workId: string; leaseToken: string }): Promise<void>;
  rescheduleWork(input: {
    workId: string;
    leaseToken: string;
    delayMs: number;
    errorCode: string;
  }): Promise<void>;
  getJob(jobId: string): Promise<GenerationJob | null>;
  getClaimedJob?(input: {
    jobId: string;
    leaseToken: string;
  }): Promise<GenerationJob | null>;
  markReserveIntent(input: {
    jobId: string;
    leaseToken: string;
  }): Promise<void>;
  markReserveDenied(input: {
    jobId: string;
    leaseToken: string;
  }): Promise<void>;
  markReserved(input: {
    jobId: string;
    reservationId: string;
    leaseToken: string;
  }): Promise<void>;
  markReserveUnknown(input: {
    jobId: string;
    leaseToken: string;
  }): Promise<void>;
  markProvider(input: {
    jobId: string;
    leaseToken: string;
    externalId?: string;
    state: "submitting" | "running" | "reconciling" | "failed_definitive";
  }): Promise<void>;
  markVerifiedAndQueueCapture(input: {
    jobId: string;
    leaseToken: string;
    manifest: Record<string, unknown>;
  }): Promise<void>;
  recordMaterializationIntent(input: {
    jobId: string;
    leaseToken: string;
    index: number;
    intent: Record<string, unknown>;
  }): Promise<void>;
  recordMaterializedOutput(input: {
    jobId: string;
    leaseToken: string;
    index: number;
    objectKey: string;
    objectVersion: string;
  }): Promise<void>;
  markOutputFailed(input: {
    jobId: string;
    leaseToken: string;
    errorCode: string;
  }): Promise<void>;
  markOutputQuotaIntent(input: {
    jobId: string;
    leaseToken: string;
    reservationKey: string;
    reserveBytes: number;
  }): Promise<void>;
  setOutputQuotaState(input: {
    jobId: string;
    leaseToken: string;
    state:
      | "reserved"
      | "unknown"
      | "commit_pending"
      | "committed"
      | "release_pending"
      | "released";
    reservationId?: string;
  }): Promise<void>;
  markCaptured(input: { jobId: string; leaseToken: string }): Promise<void>;
  markReleased(input: { jobId: string; leaseToken: string }): Promise<void>;
  markSettlementUnknown(input: {
    jobId: string;
    leaseToken: string;
  }): Promise<void>;
}

export type GenerationJob = {
  id: string;
  workspaceId: string;
  actorId: string;
  quoteId: string;
  billingQuoteId: string;
  operation: string;
  inputSnapshot: Record<string, unknown>;
  inputHash: string;
  providerKey: string | null;
  providerClientRef: string;
  providerExternalId: string | null;
  reservationId: string | null;
  executionState: string;
  settlementState: string;
  resultManifest: Record<string, unknown> | null;
  materializationIntents?: Record<string, Record<string, unknown>>;
  reserveIntentAt?: Date | string | null;
  runnerAuthority?: "member" | "reconciliation";
  outputQuotaReservationId?: string | null;
  outputQuotaKey?: string | null;
  outputQuotaBytes?: number | null;
  outputQuotaState?: string;
};

export type GenerationWorkItem = {
  id: string;
  workspaceId: string;
  jobId: string;
  kind:
    | "reserve"
    | "dispatch"
    | "capture"
    | "release"
    | "reconcile"
    | "cleanup";
};

export interface OutputMaterializer {
  verifyAndStore(input: {
    workspaceId: string;
    actorId: string;
    jobId: string;
    operation: "image" | "video";
    provider: GenerationProvider;
    outputUrls: string[];
    outputQuotaReservationId: string;
    outputQuotaKey: string;
    deadlineAt?: number;
    recordIntent(index: number, intent: Record<string, unknown>): Promise<void>;
    recordStored(
      index: number,
      objectKey: string,
      objectVersion: string,
    ): Promise<void>;
    recordQuotaState(state: "commit_pending" | "committed"): Promise<void>;
  }): Promise<Record<string, unknown>>;
  cleanup?(input: {
    workspaceId: string;
    jobId: string;
    intents: Record<string, Record<string, unknown>>;
    outputQuotaReservationId?: string;
    outputQuotaKey?: string;
    outputQuotaState: string;
    recordIntent(index: number, intent: Record<string, unknown>): Promise<void>;
    recordQuotaState(state: "release_pending" | "released"): Promise<void>;
  }): Promise<void>;
  issueRead?(input: {
    workspaceId: string;
    manifest: Record<string, unknown>;
    ttlSeconds: number;
  }): Promise<Array<Record<string, unknown>>>;
}

export class GenerationUnavailableError extends Error {
  constructor(message = "Generation is not configured.") {
    super(message);
    this.name = "GenerationUnavailableError";
  }
}

export class GenerationConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GenerationConflictError";
  }
}

export class GenerationValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GenerationValidationError";
  }
}

export class OutputVerificationError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "OutputVerificationError";
  }
}

export function createGenerationService(dependencies: {
  repository: GenerationRepository;
  access: GenerationAccessPort;
  capabilities: GenerationCapabilityPort;
  billing: GenerationBillingPort;
  outputMaterializer?: OutputMaterializer;
  now?: () => Date;
}) {
  const now = dependencies.now ?? (() => new Date());
  return {
    async listCapabilities() {
      return dependencies.capabilities.list?.() ?? [];
    },
    async prepareQuote(input: {
      tx: CreativeTransaction;
      workspaceId: string;
      actorId: string;
      request: GenerationRequest;
    }) {
      if (input.request.operation === "persona_training") {
        throw new GenerationUnavailableError(
          "Persona training is not enabled until its reviewed training adapter and settlement workflow are connected.",
        );
      }
      const formatInput = validateGenerationFormatInput({
        formatKey: input.request.formatKey,
        modeKey: input.request.modeKey,
        operation:
          input.request.operation === "persona_base"
            ? "image"
            : input.request.operation,
        prompt: input.request.prompt,
        options: input.request.options,
        media: input.request.media,
        sets: input.request.sets,
      });
      if (!formatInput.ok)
        throw new GenerationValidationError(formatInput.error.message);
      const normalizedRequest: GenerationRequest = {
        ...input.request,
        formatKey: formatInput.value.formatKey,
        modeKey: formatInput.value.modeKey,
        prompt: formatInput.value.prompt,
        options: formatInput.value.options,
      };
      const capability = await dependencies.capabilities.resolve({
        workspaceId: input.workspaceId,
        operation: input.request.operation,
        formatKey: formatInput.value.formatKey,
        modeKey: formatInput.value.modeKey,
        model: input.request.model,
      });
      if (!capability.enabled)
        throw new GenerationUnavailableError(
          capability.reason ?? "This format is not available.",
        );
      const resolved = await dependencies.access.resolveAndAuthorize({
        ...input,
        request: normalizedRequest,
      });
      if (normalizedRequest.variantId) {
        const annotationRevisionId =
          resolved.canonicalInput.annotationRevisionId;
        if (
          typeof annotationRevisionId !== "string" ||
          !z.string().uuid().safeParse(annotationRevisionId).success
        ) {
          throw new GenerationValidationError(
            "The selected variant has no exact annotation revision in the quote snapshot.",
          );
        }
        if (
          normalizedRequest.annotationRevisionId &&
          normalizedRequest.annotationRevisionId !== annotationRevisionId
        ) {
          throw new GenerationConflictError(
            "The selected annotation revision changed; reload before quoting.",
          );
        }
      }
      const snapshot = {
        ...resolved.canonicalInput,
        references: resolved.authorizedSources,
      };
      const inputHash = hashCreativeInput(snapshot);
      return {
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        request: normalizedRequest,
        snapshot,
        inputHash,
        capabilityVersion: capability.version,
      };
    },

    async issueQuote(prepared: {
      workspaceId: string;
      actorId: string;
      request: GenerationRequest;
      snapshot: Record<string, unknown>;
      inputHash: string;
      capabilityVersion: string;
    }) {
      const billingQuote = await dependencies.billing.quote({
        workspaceId: prepared.workspaceId,
        actorId: prepared.actorId,
        operation: prepared.request.operation,
        inputHash: prepared.inputHash,
        snapshot: prepared.snapshot,
        capabilityVersion: prepared.capabilityVersion,
      });
      return { prepared, billingQuote };
    },

    async persistQuote(
      tx: CreativeTransaction,
      issued: {
        prepared: {
          workspaceId: string;
          actorId: string;
          request: GenerationRequest;
          snapshot: Record<string, unknown>;
          inputHash: string;
          capabilityVersion: string;
        };
        billingQuote: {
          quoteId: string;
          price: Record<string, unknown>;
          expiresAt: Date;
        };
      },
    ) {
      const { prepared, billingQuote } = issued;
      const saved = await dependencies.repository.saveQuote({
        tx,
        workspaceId: prepared.workspaceId,
        actorId: prepared.actorId,
        operation: prepared.request.operation,
        snapshot: prepared.snapshot,
        inputHash: prepared.inputHash,
        capabilityVersion: prepared.capabilityVersion,
        billingQuoteId: billingQuote.quoteId,
        price: billingQuote.price,
        expiresAt: billingQuote.expiresAt,
      });
      return {
        quoteId: saved.id,
        price: billingQuote.price,
        expiresAt: billingQuote.expiresAt.toISOString(),
        inputHash: prepared.inputHash,
      };
    },

    async approve(input: {
      tx: CreativeTransaction;
      workspaceId: string;
      actorId: string;
      quoteId: string;
      approved: boolean;
      idempotencyKey: string;
    }) {
      if (!input.approved)
        throw new GenerationUnavailableError(
          "Explicit approval is required before generation.",
        );
      if (
        input.idempotencyKey.trim().length < 8 ||
        input.idempotencyKey.length > 200
      )
        throw new GenerationUnavailableError(
          "A valid Idempotency-Key is required.",
        );
      const requestHash = hashCreativeInput({
        quoteId: input.quoteId,
        approved: true,
      });
      return dependencies.repository.consumeQuoteAndEnqueue({
        tx: input.tx,
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        quoteId: input.quoteId,
        idempotencyKey: input.idempotencyKey,
        requestHash,
        approvedAt: now(),
      });
    },

    async getJob(input: {
      tx: CreativeTransaction;
      workspaceId: string;
      actorId: string;
      jobId: string;
    }) {
      return dependencies.repository.getJobForWorkspace(input);
    },

    async issueJobOutputs(job: GenerationJob) {
      if (
        job.executionState !== "output_verified" ||
        job.settlementState !== "captured" ||
        !job.resultManifest ||
        !dependencies.outputMaterializer?.issueRead
      )
        return [];
      return dependencies.outputMaterializer.issueRead({
        workspaceId: job.workspaceId,
        manifest: job.resultManifest,
        ttlSeconds: 300,
      });
    },

    async cancelQueuedJob(input: {
      tx: CreativeTransaction;
      workspaceId: string;
      actorId: string;
      jobId: string;
    }) {
      return dependencies.repository.cancelQueuedJob(input);
    },
  };
}

export function createGenerationRunner(dependencies: {
  repository: GenerationRepository;
  billing: GenerationBillingPort;
  outputQuota?: import("./media-service").MediaQuotaPort;
  access: GenerationAccessPort;
  providerFor: (job: GenerationJob) => GenerationProvider | null;
  materializer: OutputMaterializer;
  createLeaseToken?: () => string;
  now?: () => Date;
}) {
  const now = dependencies.now ?? (() => new Date());
  const leaseToken =
    dependencies.createLeaseToken ?? (() => crypto.randomUUID());
  return {
    async runBatch(limit = 10) {
      const due = await dependencies.repository.getDueWork(
        Math.max(1, Math.min(20, limit)),
      );
      const deadline = Date.now() + 30_000;
      let completed = 0;
      let claimedCount = 0;
      for (const work of due) {
        if (Date.now() >= deadline) break;
        const token = leaseToken();
        const claimed = await dependencies.repository.claimWork({
          workId: work.id,
          leaseToken: token,
          leaseUntil: new Date(now().getTime() + 35_000),
        });
        if (!claimed) continue;
        claimedCount += 1;
        try {
          await processWork(work, token, deadline);
          await dependencies.repository.finishWork({
            workId: work.id,
            leaseToken: token,
          });
          completed += 1;
        } catch (error) {
          const code =
            error instanceof Error ? error.name.slice(0, 80) : "worker_error";
          await dependencies.repository.rescheduleWork({
            workId: work.id,
            leaseToken: token,
            delayMs: 15_000,
            errorCode: code,
          });
        }
      }
      return { claimed: claimedCount, completed };
    },
  };

  async function processWork(
    work: GenerationWorkItem,
    token: string,
    deadlineAt: number,
  ) {
    const job = dependencies.repository.getClaimedJob
      ? await dependencies.repository.getClaimedJob({
          jobId: work.jobId,
          leaseToken: token,
        })
      : await dependencies.repository.getJob(work.jobId);
    if (!job) throw new GenerationUnavailableError("Job not found.");
    if (work.kind === "cleanup") {
      if (!dependencies.materializer.cleanup)
        throw new GenerationUnavailableError(
          "Creative output cleanup is not configured.",
        );
      await dependencies.materializer.cleanup({
        workspaceId: job.workspaceId,
        jobId: job.id,
        intents: job.materializationIntents ?? {},
        outputQuotaReservationId: job.outputQuotaReservationId ?? undefined,
        outputQuotaKey: job.outputQuotaKey ?? undefined,
        outputQuotaState: job.outputQuotaState ?? "none",
        recordIntent: (index, intent) =>
          dependencies.repository.recordMaterializationIntent({
            jobId: job.id,
            leaseToken: token,
            index,
            intent,
          }),
        recordQuotaState: (state) =>
          dependencies.repository.setOutputQuotaState({
            jobId: job.id,
            leaseToken: token,
            state,
          }),
      });
      return;
    }
    // The database state is authoritative. A stale dispatch/reserve row must
    // never bypass settlement recovery after a terminal transition.
    if (job.executionState === "output_verified") {
      if (job.settlementState === "captured") return;
      await settleCapture(job, token);
      return;
    }
    if (
      job.executionState === "failed_definitive" ||
      job.executionState === "cancelled_confirmed"
    ) {
      if (
        job.reservationId &&
        job.settlementState !== "released" &&
        job.settlementState !== "none"
      ) {
        await settleRelease(job, token);
      }
      return;
    }
    if (
      work.kind === "reserve" &&
      job.reservationId &&
      job.settlementState === "reserved"
    )
      return;
    if (work.kind === "reserve") {
      if (job.runnerAuthority === "reconciliation") {
        const outcome = await dependencies.billing.lookup({
          workspaceId: job.workspaceId,
          idempotencyKey: `creative:${job.id}:reserve`,
        });
        if (outcome.status === "reserved" && outcome.reservationId)
          await dependencies.repository.markReserved({
            jobId: job.id,
            reservationId: outcome.reservationId,
            leaseToken: token,
          });
        else if (outcome.status === "unknown") {
          await dependencies.repository.markReserveUnknown({
            jobId: job.id,
            leaseToken: token,
          });
          throw new GenerationUnavailableError(
            "Credit reservation outcome remains unresolved.",
          );
        } else if (outcome.status === "not_found") {
          await dependencies.repository.markReserveDenied({
            jobId: job.id,
            leaseToken: token,
          });
        } else {
          await dependencies.repository.markReserveUnknown({
            jobId: job.id,
            leaseToken: token,
          });
          throw new GenerationUnavailableError(
            "Credit reservation outcome remains unresolved.",
          );
        }
        return;
      }
      await dependencies.repository.markReserveIntent({
        jobId: job.id,
        leaseToken: token,
      });
      const result = await dependencies.billing.reserve({
        workspaceId: job.workspaceId,
        actorId: job.actorId,
        quoteId: job.billingQuoteId,
        idempotencyKey: `creative:${job.id}:reserve`,
      });
      if (result.status === "unknown") {
        await dependencies.repository.markReserveUnknown({
          jobId: job.id,
          leaseToken: token,
        });
        return;
      }
      if (result.status !== "reserved" || !result.reservationId) {
        if (result.status === "denied")
          await dependencies.repository.markReserveDenied({
            jobId: job.id,
            leaseToken: token,
          });
        else {
          await dependencies.repository.markReserveUnknown({
            jobId: job.id,
            leaseToken: token,
          });
          throw new GenerationUnavailableError(
            "Credit reservation outcome remains unresolved.",
          );
        }
        return;
      }
      await dependencies.repository.markReserved({
        jobId: job.id,
        reservationId: result.reservationId,
        leaseToken: token,
      });
      return;
    }
    if (
      work.kind === "reconcile" &&
      (job.executionState === "failed_definitive" ||
        job.executionState === "cancelled_confirmed")
    ) {
      await settleRelease(job, token);
      return;
    }
    if (
      work.kind === "reconcile" &&
      !job.reservationId &&
      job.executionState === "reservation_pending"
    ) {
      const key = `creative:${job.id}:reserve`;
      const outcome = await dependencies.billing.lookup({
        workspaceId: job.workspaceId,
        idempotencyKey: key,
      });
      if (outcome.status === "reserved" && outcome.reservationId) {
        await dependencies.repository.markReserved({
          jobId: job.id,
          reservationId: outcome.reservationId,
          leaseToken: token,
        });
        return;
      }
      if (
        outcome.status === "unknown" ||
        outcome.status === "captured" ||
        outcome.status === "released"
      ) {
        await dependencies.repository.markReserveUnknown({
          jobId: job.id,
          leaseToken: token,
        });
        throw new GenerationUnavailableError(
          "Credit reservation outcome remains unresolved.",
        );
      }
      if (job.runnerAuthority === "reconciliation") {
        if (outcome.status === "not_found") {
          await dependencies.repository.markReserveDenied({
            jobId: job.id,
            leaseToken: token,
          });
          return;
        }
        await dependencies.repository.markReserveUnknown({
          jobId: job.id,
          leaseToken: token,
        });
        throw new GenerationUnavailableError(
          "Credit reservation outcome remains unresolved.",
        );
      }
      const reserve = await dependencies.billing.reserve({
        workspaceId: job.workspaceId,
        actorId: job.actorId,
        quoteId: job.billingQuoteId,
        idempotencyKey: key,
      });
      if (reserve.status === "reserved" && reserve.reservationId) {
        await dependencies.repository.markReserved({
          jobId: job.id,
          reservationId: reserve.reservationId,
          leaseToken: token,
        });
      } else if (reserve.status === "unknown") {
        await dependencies.repository.markReserveUnknown({
          jobId: job.id,
          leaseToken: token,
        });
        throw new GenerationUnavailableError(
          "Credit reservation outcome remains unresolved.",
        );
      } else {
        await dependencies.repository.markProvider({
          jobId: job.id,
          leaseToken: token,
          state: "failed_definitive",
        });
      }
      return;
    }
    if (work.kind === "dispatch" || work.kind === "reconcile") {
      const firstSubmission = job.executionState === "queued";
      if (firstSubmission && job.runnerAuthority === "reconciliation") {
        await dependencies.repository.markProvider({
          jobId: job.id,
          leaseToken: token,
          state: "failed_definitive",
        });
        return;
      }
      if (
        firstSubmission &&
        !(await dependencies.access.revalidateBeforeDispatch({
          workspaceId: job.workspaceId,
          actorId: job.actorId,
          snapshot: job.inputSnapshot,
        }))
      ) {
        await dependencies.repository.markProvider({
          jobId: job.id,
          leaseToken: token,
          state: "failed_definitive",
        });
        return;
      }
      if (firstSubmission && !(await ensureOutputQuota(job, token))) return;
      const provider = dependencies.providerFor(job);
      if (!provider)
        throw new GenerationUnavailableError(
          "No configured provider supports this operation.",
        );
      const request = job.inputSnapshot;
      if (firstSubmission) {
        // Persist intent before the network call. A crash or timeout afterwards
        // is reconciled by stable client reference; it is never blindly retried.
        await dependencies.repository.markProvider({
          jobId: job.id,
          leaseToken: token,
          state: "submitting",
        });
      }
      let snapshot: ProviderJobSnapshot;
      if (firstSubmission) {
        try {
          snapshot = await provider.submit({
            operation:
              job.operation === "image" ||
              job.operation === "persona_base" ||
              request.modeKey === "ai:image"
                ? "image"
                : "video",
            model: String(request.model ?? ""),
            prompt: String(request.prompt ?? ""),
            options: (request.options ?? {}) as Record<
              string,
              string | number | boolean | null
            >,
            clientReference: job.providerClientRef,
            timeoutMs: remainingProviderBudget(deadlineAt),
          });
        } catch (error) {
          await dependencies.repository.markProvider({
            jobId: job.id,
            leaseToken: token,
            state: "reconciling",
          });
          throw error;
        }
      } else {
        snapshot = await provider.get(
          job.providerClientRef,
          job.providerExternalId ?? undefined,
          remainingProviderBudget(deadlineAt),
        );
      }
      if (snapshot.status === "accepted" || snapshot.status === "running") {
        await dependencies.repository.markProvider({
          jobId: job.id,
          leaseToken: token,
          externalId: snapshot.providerJobId,
          state: "running",
        });
        throw new GenerationUnavailableError(
          "Provider job remains in progress.",
        );
      }
      if (snapshot.status === "unknown") {
        await dependencies.repository.markProvider({
          jobId: job.id,
          leaseToken: token,
          externalId: snapshot.providerJobId,
          state: "reconciling",
        });
        throw new GenerationUnavailableError(
          "Provider outcome is unknown; reconciling before retry.",
        );
      }
      if (snapshot.status === "failed" || snapshot.status === "canceled") {
        await dependencies.repository.markProvider({
          jobId: job.id,
          leaseToken: token,
          externalId: snapshot.providerJobId,
          state: "failed_definitive",
        });
        return;
      }
      const operation =
        job.operation === "persona_base" || request.modeKey === "ai:image"
          ? "image"
          : "video";
      let manifest: Record<string, unknown>;
      try {
        manifest = await dependencies.materializer.verifyAndStore({
          workspaceId: job.workspaceId,
          actorId: job.actorId,
          jobId: job.id,
          operation,
          provider,
          outputUrls: snapshot.outputUrls,
          outputQuotaReservationId: job.outputQuotaReservationId!,
          outputQuotaKey: job.outputQuotaKey!,
          deadlineAt,
          recordIntent: (index, intent) =>
            dependencies.repository.recordMaterializationIntent({
              jobId: job.id,
              leaseToken: token,
              index,
              intent,
            }),
          recordStored: (index, objectKey, objectVersion) =>
            dependencies.repository.recordMaterializedOutput({
              jobId: job.id,
              leaseToken: token,
              index,
              objectKey,
              objectVersion,
            }),
          recordQuotaState: (state) =>
            dependencies.repository.setOutputQuotaState({
              jobId: job.id,
              leaseToken: token,
              state,
            }),
        });
      } catch (error) {
        if (error instanceof OutputVerificationError) {
          await dependencies.repository.markOutputFailed({
            jobId: job.id,
            leaseToken: token,
            errorCode: error.code,
          });
          return;
        }
        throw error;
      }
      await dependencies.repository.markVerifiedAndQueueCapture({
        jobId: job.id,
        leaseToken: token,
        manifest,
      });
      return;
    }
    if (work.kind === "capture") {
      await settleCapture(job, token);
      return;
    }
    if (work.kind === "release") {
      await settleRelease(job, token);
    }
  }

  async function settleCapture(job: GenerationJob, token: string) {
    if (!job.reservationId)
      throw new GenerationUnavailableError("Reserved credit is missing.");
    const key = `creative:${job.id}:capture`;
    if (job.settlementState === "reconciling") {
      const outcome = await dependencies.billing.lookup({
        workspaceId: job.workspaceId,
        idempotencyKey: key,
      });
      if (outcome.status === "captured") {
        await dependencies.repository.markCaptured({
          jobId: job.id,
          leaseToken: token,
        });
        return;
      }
      if (outcome.status === "unknown" || outcome.status === "released") {
        await dependencies.repository.markSettlementUnknown({
          jobId: job.id,
          leaseToken: token,
        });
        throw new GenerationUnavailableError(
          "Capture outcome remains unresolved.",
        );
      }
    }
    const result = await dependencies.billing.capture({
      workspaceId: job.workspaceId,
      reservationId: job.reservationId,
      idempotencyKey: key,
    });
    if (result === "captured")
      await dependencies.repository.markCaptured({
        jobId: job.id,
        leaseToken: token,
      });
    else
      await dependencies.repository.markSettlementUnknown({
        jobId: job.id,
        leaseToken: token,
      });
  }

  async function settleRelease(job: GenerationJob, token: string) {
    if (!job.reservationId) return;
    const key = `creative:${job.id}:release`;
    if (job.settlementState === "reconciling") {
      const outcome = await dependencies.billing.lookup({
        workspaceId: job.workspaceId,
        idempotencyKey: key,
      });
      if (outcome.status === "released") {
        await dependencies.repository.markReleased({
          jobId: job.id,
          leaseToken: token,
        });
        return;
      }
      if (outcome.status === "unknown" || outcome.status === "captured") {
        await dependencies.repository.markSettlementUnknown({
          jobId: job.id,
          leaseToken: token,
        });
        throw new GenerationUnavailableError(
          "Release outcome remains unresolved.",
        );
      }
    }
    const result = await dependencies.billing.release({
      workspaceId: job.workspaceId,
      reservationId: job.reservationId,
      idempotencyKey: key,
    });
    if (result === "released")
      await dependencies.repository.markReleased({
        jobId: job.id,
        leaseToken: token,
      });
    else
      await dependencies.repository.markSettlementUnknown({
        jobId: job.id,
        leaseToken: token,
      });
  }

  async function ensureOutputQuota(
    job: GenerationJob,
    token: string,
  ): Promise<boolean> {
    const quota = dependencies.outputQuota;
    if (!quota)
      throw new GenerationUnavailableError(
        "Generated-output byte quota is not configured.",
      );
    const reserveBytes =
      (job.operation === "image" || job.operation === "persona_base"
        ? 10
        : 10) *
      (job.operation === "image" || job.operation === "persona_base"
        ? 10_485_760
        : 52_428_800);
    const reservationKey = `creative:output:${job.id}`;
    if (!job.outputQuotaKey) {
      if (job.runnerAuthority === "reconciliation") {
        await dependencies.repository.markProvider({
          jobId: job.id,
          leaseToken: token,
          state: "failed_definitive",
        });
        return false;
      }
      await dependencies.repository.markOutputQuotaIntent({
        jobId: job.id,
        leaseToken: token,
        reservationKey,
        reserveBytes,
      });
      job.outputQuotaKey = reservationKey;
      job.outputQuotaBytes = reserveBytes;
      job.outputQuotaState = "reserve_pending";
    }
    const outcome = await quota.lookup({
      workspaceId: job.workspaceId,
      reservationId: job.outputQuotaReservationId ?? undefined,
      reservationKey: job.outputQuotaKey,
    });
    if (
      (outcome.state === "held" || outcome.state === "committed") &&
      outcome.reservationId
    ) {
      job.outputQuotaReservationId = outcome.reservationId;
      const state: "reserved" | "committed" =
        outcome.state === "held" ? "reserved" : "committed";
      job.outputQuotaState = state;
      await dependencies.repository.setOutputQuotaState({
        jobId: job.id,
        leaseToken: token,
        state,
        reservationId: outcome.reservationId,
      });
      return true;
    }
    if (
      outcome.state === "absent" &&
      job.runnerAuthority !== "reconciliation"
    ) {
      try {
        const reserved = await quota.reserve({
          workspaceId: job.workspaceId,
          actorId: job.actorId,
          bytes: reserveBytes,
          reservationKey: job.outputQuotaKey,
        });
        job.outputQuotaReservationId = reserved.id;
        job.outputQuotaState = "reserved";
        await dependencies.repository.setOutputQuotaState({
          jobId: job.id,
          leaseToken: token,
          state: "reserved",
          reservationId: reserved.id,
        });
        return true;
      } catch (error) {
        await dependencies.repository.setOutputQuotaState({
          jobId: job.id,
          leaseToken: token,
          state: "unknown",
        });
        throw error;
      }
    }
    if (
      outcome.state === "absent" &&
      job.runnerAuthority === "reconciliation"
    ) {
      await dependencies.repository.markProvider({
        jobId: job.id,
        leaseToken: token,
        state: "failed_definitive",
      });
      return false;
    }
    await dependencies.repository.setOutputQuotaState({
      jobId: job.id,
      leaseToken: token,
      state: "unknown",
    });
    throw new GenerationUnavailableError(
      "Generated-output quota outcome remains unresolved.",
    );
  }

  function remainingProviderBudget(deadlineAt: number) {
    const remaining = deadlineAt - Date.now() - 2_000;
    if (remaining < 1_000)
      throw new GenerationUnavailableError(
        "Runner invocation is near its time limit.",
      );
    return remaining;
  }
}
