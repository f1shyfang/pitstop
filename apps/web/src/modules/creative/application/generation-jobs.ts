import { z } from "zod";
import { hashCreativeInput } from "./creative-service";
import type {
  GenerationProvider,
  ProviderJobSnapshot,
} from "../infrastructure/providers/contracts";
import type { CreativeTransaction } from "../domain/contracts";

export const generationRequestSchema = z
  .object({
    operation: z.enum(["image", "video", "persona_base", "persona_training"]),
    creativeId: z.string().uuid().optional(),
    variantId: z.string().uuid().optional(),
    personaId: z.string().uuid().optional(),
    formatKey: z.string().trim().min(1).max(120),
    modeKey: z.enum(["ai:image", "ai:video", "video", "slideshow"]),
    model: z.string().trim().min(1).max(120),
    prompt: z.string().trim().min(1).max(10_000),
    options: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).default({}),
    scriptRevisionId: z.string().uuid().optional(),
    brandRef: z.record(z.string(), z.unknown()).optional(),
    briefRef: z.record(z.string(), z.unknown()).optional(),
    inspiration: z.array(z.object({
      sourceId: z.string().min(1).max(200),
      version: z.string().min(1).max(100),
      provenance: z.record(z.string(), z.unknown()),
      permission: z.string().min(1).max(100),
    }).strict()).max(10).default([]),
    media: z.array(z.object({ assetId: z.string().uuid(), version: z.number().int().positive() }).strict()).max(10).default([]),
    sets: z.array(z.object({
      setId: z.string().uuid(),
      version: z.number().int().positive(),
      members: z.array(z.object({ assetId: z.string().uuid(), version: z.number().int().positive() }).strict()).max(100),
    }).strict()).max(10).default([]),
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
  }): Promise<{ canonicalInput: Record<string, unknown>; authorizedSources: Record<string, unknown> }>;
  revalidateBeforeDispatch(input: { workspaceId: string; actorId: string; snapshot: Record<string, unknown> }): Promise<boolean>;
}

export interface GenerationCapabilityPort {
  resolve(input: { workspaceId: string; operation: GenerationRequest["operation"]; formatKey: string; modeKey: GenerationRequest["modeKey"]; model: string }): Promise<{ enabled: boolean; version: string; reason?: string }>;
}

export interface GenerationBillingPort {
  quote(input: { workspaceId: string; actorId: string; operation: string; inputHash: string; snapshot: Record<string, unknown>; capabilityVersion: string }): Promise<{ quoteId: string; price: Record<string, unknown>; expiresAt: Date }>;
  reserve(input: { workspaceId: string; actorId: string; quoteId: string; idempotencyKey: string }): Promise<{ status: "reserved" | "denied" | "unknown"; reservationId?: string; reasonCode?: string }>;
  capture(input: { workspaceId: string; reservationId: string; idempotencyKey: string }): Promise<"captured" | "unknown" | "failed">;
  release(input: { workspaceId: string; reservationId: string; idempotencyKey: string }): Promise<"released" | "unknown" | "failed">;
  lookup(input: { workspaceId: string; idempotencyKey: string }): Promise<{ status: "reserved" | "captured" | "released" | "not_found" | "unknown"; reservationId?: string }>;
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
  getDueWork(limit: number): Promise<GenerationWorkItem[]>;
  claimWork(input: { workId: string; leaseToken: string; leaseUntil: Date }): Promise<boolean>;
  finishWork(input: { workId: string; leaseToken: string }): Promise<void>;
  rescheduleWork(input: { workId: string; leaseToken: string; delayMs: number; errorCode: string }): Promise<void>;
  getJob(jobId: string): Promise<GenerationJob | null>;
  markReserved(input: { jobId: string; reservationId: string; leaseToken: string }): Promise<void>;
  markReserveUnknown(input: { jobId: string; leaseToken: string }): Promise<void>;
  markProvider(input: { jobId: string; leaseToken: string; externalId?: string; state: "submitting" | "running" | "reconciling" | "failed_definitive" }): Promise<void>;
  markVerifiedAndQueueCapture(input: { jobId: string; leaseToken: string; manifest: Record<string, unknown> }): Promise<void>;
  markCaptured(input: { jobId: string; leaseToken: string }): Promise<void>;
  markReleased(input: { jobId: string; leaseToken: string }): Promise<void>;
  markSettlementUnknown(input: { jobId: string; leaseToken: string }): Promise<void>;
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
};

export type GenerationWorkItem = {
  id: string;
  workspaceId: string;
  jobId: string;
  kind: "reserve" | "dispatch" | "capture" | "release" | "reconcile";
};

export interface OutputMaterializer {
  verifyAndStore(input: { workspaceId: string; jobId: string; provider: GenerationProvider; outputUrls: string[] }): Promise<Record<string, unknown>>;
}

export class GenerationUnavailableError extends Error {
  constructor(message = "Generation is not configured.") { super(message); this.name = "GenerationUnavailableError"; }
}

export class GenerationConflictError extends Error {
  constructor(message: string) { super(message); this.name = "GenerationConflictError"; }
}

export function createGenerationService(dependencies: {
  repository: GenerationRepository;
  access: GenerationAccessPort;
  capabilities: GenerationCapabilityPort;
  billing: GenerationBillingPort;
  now?: () => Date;
}) {
  const now = dependencies.now ?? (() => new Date());
  return {
    async prepareQuote(input: { tx: CreativeTransaction; workspaceId: string; actorId: string; request: GenerationRequest }) {
      if (input.request.operation === "persona_training") {
        throw new GenerationUnavailableError("Persona training is not enabled until its reviewed training adapter and settlement workflow are connected.");
      }
      const capability = await dependencies.capabilities.resolve({
        workspaceId: input.workspaceId,
        operation: input.request.operation,
        formatKey: input.request.formatKey,
        modeKey: input.request.modeKey,
        model: input.request.model,
      });
      if (!capability.enabled) throw new GenerationUnavailableError(capability.reason ?? "This format is not available.");
      const resolved = await dependencies.access.resolveAndAuthorize({ ...input, request: input.request });
      const snapshot = { ...resolved.canonicalInput, references: resolved.authorizedSources };
      const inputHash = hashCreativeInput(snapshot);
      return { workspaceId: input.workspaceId, actorId: input.actorId, request: input.request, snapshot, inputHash, capabilityVersion: capability.version };
    },

    async issueQuote(prepared: {
      workspaceId: string; actorId: string; request: GenerationRequest; snapshot: Record<string, unknown>; inputHash: string; capabilityVersion: string;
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

    async persistQuote(tx: CreativeTransaction, issued: {
      prepared: { workspaceId: string; actorId: string; request: GenerationRequest; snapshot: Record<string, unknown>; inputHash: string; capabilityVersion: string };
      billingQuote: { quoteId: string; price: Record<string, unknown>; expiresAt: Date };
    }) {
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
      return { quoteId: saved.id, price: billingQuote.price, expiresAt: billingQuote.expiresAt.toISOString(), inputHash: prepared.inputHash };
    },

    async approve(input: { tx: CreativeTransaction; workspaceId: string; actorId: string; quoteId: string; approved: boolean; idempotencyKey: string }) {
      if (!input.approved) throw new GenerationUnavailableError("Explicit approval is required before generation.");
      if (input.idempotencyKey.trim().length < 8 || input.idempotencyKey.length > 200) throw new GenerationUnavailableError("A valid Idempotency-Key is required.");
      const requestHash = hashCreativeInput({ quoteId: input.quoteId, approved: true });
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
  };
}

export function createGenerationRunner(dependencies: {
  repository: GenerationRepository;
  billing: GenerationBillingPort;
  access: GenerationAccessPort;
  providerFor: (job: GenerationJob) => GenerationProvider | null;
  materializer: OutputMaterializer;
  createLeaseToken?: () => string;
  now?: () => Date;
}) {
  const now = dependencies.now ?? (() => new Date());
  const leaseToken = dependencies.createLeaseToken ?? (() => crypto.randomUUID());
  return {
    async runBatch(limit = 10) {
      const due = await dependencies.repository.getDueWork(Math.max(1, Math.min(20, limit)));
      const deadline = Date.now() + 28_000;
      let completed = 0;
      let claimedCount = 0;
      for (const work of due) {
        if (Date.now() >= deadline) break;
        const token = leaseToken();
        const claimed = await dependencies.repository.claimWork({ workId: work.id, leaseToken: token, leaseUntil: new Date(now().getTime() + 35_000) });
        if (!claimed) continue;
        claimedCount += 1;
        try {
          await processWork(work, token);
          await dependencies.repository.finishWork({ workId: work.id, leaseToken: token });
          completed += 1;
        } catch (error) {
          const code = error instanceof Error ? error.name.slice(0, 80) : "worker_error";
          await dependencies.repository.rescheduleWork({ workId: work.id, leaseToken: token, delayMs: 15_000, errorCode: code });
        }
      }
      return { claimed: claimedCount, completed };
    },
  };

  async function processWork(work: GenerationWorkItem, token: string) {
    const job = await dependencies.repository.getJob(work.jobId);
    if (!job) throw new GenerationUnavailableError("Job not found.");
    if (work.kind === "reserve") {
      const result = await dependencies.billing.reserve({ workspaceId: job.workspaceId, actorId: job.actorId, quoteId: job.billingQuoteId, idempotencyKey: `creative:${job.id}:reserve` });
      if (result.status === "unknown") {
        await dependencies.repository.markReserveUnknown({ jobId: job.id, leaseToken: token });
        return;
      }
      if (result.status !== "reserved" || !result.reservationId) {
        await dependencies.repository.markProvider({ jobId: job.id, leaseToken: token, state: "failed_definitive" });
        return;
      }
      await dependencies.repository.markReserved({ jobId: job.id, reservationId: result.reservationId, leaseToken: token });
      return;
    }
    if (work.kind === "reconcile" && job.executionState === "output_verified") {
      if (!job.reservationId) throw new GenerationUnavailableError("Reserved credit is missing.");
      const key = `creative:${job.id}:capture`;
      const outcome = await dependencies.billing.lookup({ workspaceId: job.workspaceId, idempotencyKey: key });
      if (outcome.status === "captured") {
        await dependencies.repository.markCaptured({ jobId: job.id, leaseToken: token });
        return;
      }
      if (outcome.status === "unknown" || outcome.status === "released") {
        await dependencies.repository.markSettlementUnknown({ jobId: job.id, leaseToken: token });
        throw new GenerationUnavailableError("Capture outcome remains unresolved.");
      }
      const result = await dependencies.billing.capture({ workspaceId: job.workspaceId, reservationId: job.reservationId, idempotencyKey: key });
      if (result === "captured") await dependencies.repository.markCaptured({ jobId: job.id, leaseToken: token });
      else await dependencies.repository.markSettlementUnknown({ jobId: job.id, leaseToken: token });
      return;
    }
    if (work.kind === "reconcile" && (job.executionState === "failed_definitive" || job.executionState === "cancelled_confirmed")) {
      if (!job.reservationId) return;
      const key = `creative:${job.id}:release`;
      const outcome = await dependencies.billing.lookup({ workspaceId: job.workspaceId, idempotencyKey: key });
      if (outcome.status === "released") {
        await dependencies.repository.markReleased({ jobId: job.id, leaseToken: token });
        return;
      }
      if (outcome.status === "unknown" || outcome.status === "captured") {
        await dependencies.repository.markSettlementUnknown({ jobId: job.id, leaseToken: token });
        throw new GenerationUnavailableError("Release outcome remains unresolved.");
      }
      const result = await dependencies.billing.release({ workspaceId: job.workspaceId, reservationId: job.reservationId, idempotencyKey: key });
      if (result === "released") await dependencies.repository.markReleased({ jobId: job.id, leaseToken: token });
      else await dependencies.repository.markSettlementUnknown({ jobId: job.id, leaseToken: token });
      return;
    }
    if (work.kind === "reconcile" && !job.reservationId && job.executionState === "reservation_pending") {
      const key = `creative:${job.id}:reserve`;
      const outcome = await dependencies.billing.lookup({ workspaceId: job.workspaceId, idempotencyKey: key });
      if (outcome.status === "reserved" && outcome.reservationId) {
        await dependencies.repository.markReserved({ jobId: job.id, reservationId: outcome.reservationId, leaseToken: token });
        return;
      }
      if (outcome.status === "unknown" || outcome.status === "captured" || outcome.status === "released") {
        await dependencies.repository.markReserveUnknown({ jobId: job.id, leaseToken: token });
        throw new GenerationUnavailableError("Credit reservation outcome remains unresolved.");
      }
      const reserve = await dependencies.billing.reserve({ workspaceId: job.workspaceId, actorId: job.actorId, quoteId: job.billingQuoteId, idempotencyKey: key });
      if (reserve.status === "reserved" && reserve.reservationId) {
        await dependencies.repository.markReserved({ jobId: job.id, reservationId: reserve.reservationId, leaseToken: token });
      } else if (reserve.status === "unknown") {
        await dependencies.repository.markReserveUnknown({ jobId: job.id, leaseToken: token });
        throw new GenerationUnavailableError("Credit reservation outcome remains unresolved.");
      } else {
        await dependencies.repository.markProvider({ jobId: job.id, leaseToken: token, state: "failed_definitive" });
      }
      return;
    }
    if (work.kind === "dispatch" || work.kind === "reconcile") {
      const firstSubmission = job.executionState === "queued";
      if (firstSubmission && !(await dependencies.access.revalidateBeforeDispatch({ workspaceId: job.workspaceId, actorId: job.actorId, snapshot: job.inputSnapshot }))) {
        await dependencies.repository.markProvider({ jobId: job.id, leaseToken: token, state: "failed_definitive" });
        if (job.reservationId) {
          const result = await dependencies.billing.release({ workspaceId: job.workspaceId, reservationId: job.reservationId, idempotencyKey: `creative:${job.id}:release` });
          if (result === "released") await dependencies.repository.markReleased({ jobId: job.id, leaseToken: token });
          else await dependencies.repository.markSettlementUnknown({ jobId: job.id, leaseToken: token });
        }
        return;
      }
      const provider = dependencies.providerFor(job);
      if (!provider) throw new GenerationUnavailableError("No configured provider supports this operation.");
      const request = job.inputSnapshot;
      if (firstSubmission) {
        // Persist intent before the network call. A crash or timeout afterwards
        // is reconciled by stable client reference; it is never blindly retried.
        await dependencies.repository.markProvider({ jobId: job.id, leaseToken: token, state: "submitting" });
      }
      let snapshot: ProviderJobSnapshot;
      if (firstSubmission) {
        try {
          snapshot = await provider.submit({
            operation: job.operation === "image" || job.operation === "persona_base" || request.modeKey === "ai:image" ? "image" : "video",
            model: String(request.model ?? ""),
            prompt: String(request.prompt ?? ""),
            options: (request.options ?? {}) as Record<string, string | number | boolean | null>,
            clientReference: job.providerClientRef,
          });
        } catch (error) {
          await dependencies.repository.markProvider({ jobId: job.id, leaseToken: token, state: "reconciling" });
          throw error;
        }
      } else {
        snapshot = await provider.get(job.providerClientRef, job.providerExternalId ?? undefined);
      }
      if (snapshot.status === "accepted" || snapshot.status === "running") {
        await dependencies.repository.markProvider({ jobId: job.id, leaseToken: token, externalId: snapshot.providerJobId, state: "running" });
        throw new GenerationUnavailableError("Provider job remains in progress.");
      }
      if (snapshot.status === "unknown") {
        await dependencies.repository.markProvider({ jobId: job.id, leaseToken: token, externalId: snapshot.providerJobId, state: "reconciling" });
        throw new GenerationUnavailableError("Provider outcome is unknown; reconciling before retry.");
      }
      if (snapshot.status === "failed" || snapshot.status === "canceled") {
        await dependencies.repository.markProvider({ jobId: job.id, leaseToken: token, externalId: snapshot.providerJobId, state: "failed_definitive" });
        if (job.reservationId) {
          const result = await dependencies.billing.release({ workspaceId: job.workspaceId, reservationId: job.reservationId, idempotencyKey: `creative:${job.id}:release` });
          if (result === "released") await dependencies.repository.markReleased({ jobId: job.id, leaseToken: token });
          else await dependencies.repository.markSettlementUnknown({ jobId: job.id, leaseToken: token });
        }
        return;
      }
      const manifest = await dependencies.materializer.verifyAndStore({ workspaceId: job.workspaceId, jobId: job.id, provider, outputUrls: snapshot.outputUrls });
      await dependencies.repository.markVerifiedAndQueueCapture({ jobId: job.id, leaseToken: token, manifest });
      return;
    }
    if (work.kind === "capture") {
      if (!job.reservationId) throw new GenerationUnavailableError("Reserved credit is missing.");
      const result = await dependencies.billing.capture({ workspaceId: job.workspaceId, reservationId: job.reservationId, idempotencyKey: `creative:${job.id}:capture` });
      if (result === "captured") await dependencies.repository.markCaptured({ jobId: job.id, leaseToken: token });
      else await dependencies.repository.markSettlementUnknown({ jobId: job.id, leaseToken: token });
      return;
    }
    if (work.kind === "release") {
      if (!job.reservationId) return;
      const result = await dependencies.billing.release({ workspaceId: job.workspaceId, reservationId: job.reservationId, idempotencyKey: `creative:${job.id}:release` });
      if (result === "released") await dependencies.repository.markReleased({ jobId: job.id, leaseToken: token });
      else await dependencies.repository.markSettlementUnknown({ jobId: job.id, leaseToken: token });
    }
  }
}
