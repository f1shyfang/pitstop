import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, gt, inArray, lte } from "drizzle-orm";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  decideAdmission,
  generationLimits,
  validationLimits,
} from "../domain/execution";
import type { Slot, ValidationIdentity } from "../domain/model";
import {
  canonicalContextReviewIdentity,
  canonicalValidationIdentity,
  generationFingerprint,
  precedingRevisions,
  providerContext,
  slotsForMode,
  validationIdentity,
} from "../domain/policies";
import { validationIdentitySchema } from "../domain/schemas";
import { outboundContentRepository } from "../infrastructure/content-repository";
import { requestBodyDigest } from "../infrastructure/persistence";
import {
  outboundContexts,
  outboundJobs,
  outboundReceipts,
  outboundStaging,
  outboundUsage,
  outboundValidations,
} from "../infrastructure/schema";
import type {
  BillingPort,
  Clock,
  GenerationQuote,
  IdSource,
  Obligation,
  Scope,
} from "./ports";

type Operation = "whole_set" | "slot";
type RunnerConfig = Readonly<{
  generationEnabled: boolean;
  generatorVersion: string;
  promptVersion: string;
  schemaVersion: string;
  reviewerVersion: string;
  validatorVersion: string;
}>;
type Dependencies = Readonly<{
  billing: BillingPort<AppTx>;
  clock: Clock;
  ids?: IdSource;
  config: RunnerConfig;
}>;
const defaultIds: IdSource = { next: randomUUID };
const MINUTE = 60_000;
const JOB_DEADLINE = 120_000;
const receiptOperation = "outbound.generation";

type ReviewAdmission = Readonly<{
  jobId: string;
  validationId: string;
  cycle: number;
  state: string;
  reused: boolean;
  result?: unknown;
  retryAfterMs?: number;
}>;

async function jobForValidation(
  tx: AppTx,
  workspaceId: string,
  requestId: string,
  cycle: number,
) {
  const [job] = await tx
    .select({ id: outboundJobs.id, state: outboundJobs.state })
    .from(outboundJobs)
    .where(
      and(
        eq(outboundJobs.workspaceId, workspaceId),
        eq(outboundJobs.requestId, requestId),
        eq(outboundJobs.cycle, cycle),
      ),
    )
    .limit(1);
  return job;
}

function scopeOf(context: WorkspaceContext): Scope {
  return {
    workspaceId: context.workspaceId,
    actorId: context.actor.userId,
  };
}

function identityDigest(identity: ValidationIdentity): string {
  return createHash("sha256")
    .update(canonicalValidationIdentity(identity))
    .digest("hex");
}

function rateLimit(retryAfterMs: number): never {
  throw new IdentityError(
    "RATE_LIMITED",
    "Outbound work is temporarily rate limited.",
    429,
    {
      retryAfterMs: String(retryAfterMs),
    },
  );
}

async function decideWorkspaceAdmission(
  tx: AppTx,
  scope: Scope,
  kind: "validation" | "generation",
  identity: string,
  now: Date,
  retryCycle?: Readonly<{ expectedFailedCycle: number; requestId: string }>,
) {
  const nowMs = now.getTime();
  const usage = await tx
    .select({
      jobId: outboundUsage.jobId,
      cycle: outboundUsage.cycle,
      createdAt: outboundUsage.createdAt,
    })
    .from(outboundUsage)
    .where(
      and(
        eq(outboundUsage.workspaceId, scope.workspaceId),
        eq(outboundUsage.kind, kind),
        gt(outboundUsage.createdAt, new Date(nowMs - MINUTE)),
        lte(outboundUsage.createdAt, now),
      ),
    );
  const active = await tx
    .select({
      id: outboundJobs.id,
      requestId: outboundJobs.requestId,
      leaseUntil: outboundJobs.leaseUntil,
      deadline: outboundJobs.deadline,
      kind: outboundJobs.kind,
    })
    .from(outboundJobs)
    .where(
      and(
        eq(outboundJobs.workspaceId, scope.workspaceId),
        inArray(outboundJobs.state, ["queued", "running", "settling"]),
        kind === "validation"
          ? inArray(outboundJobs.kind, ["validation", "context_review"])
          : eq(outboundJobs.kind, "generation"),
      ),
    );
  let retryJobIds = new Set<string>();
  if (retryCycle) {
    const retryJobs = await tx
      .select({ id: outboundJobs.id })
      .from(outboundJobs)
      .where(
        and(
          eq(outboundJobs.workspaceId, scope.workspaceId),
          eq(outboundJobs.requestId, retryCycle.requestId),
        ),
      );
    retryJobIds = new Set(retryJobs.map((row) => row.id));
  }
  const events = usage.map((row) => ({
    at: row.createdAt.getTime(),
    identity: retryJobIds.has(row.jobId) && row.cycle > 1 ? identity : "",
    retry: retryJobIds.has(row.jobId) && row.cycle > 1,
  }));
  const decision = decideAdmission({
    now: nowMs,
    kind: kind === "generation" ? "generation" : "claim_review",
    identity,
    ...(retryCycle
      ? {
          existing: {
            jobId: retryCycle.requestId,
            cycle: retryCycle.expectedFailedCycle,
            status: "infrastructure_failed" as const,
          },
        }
      : {}),
    events,
    heldSlots: active.map((row) => ({
      jobId: row.id,
      releaseNotBefore: (row.leaseUntil ?? row.deadline).getTime(),
    })),
    limits: kind === "generation" ? generationLimits : validationLimits,
    ...(retryCycle
      ? {
          explicitRetry: {
            expectedFailedCycle: retryCycle.expectedFailedCycle,
          },
        }
      : {}),
  });
  if (decision.action === "rate_limited") rateLimit(decision.retryAfterMs);
  return decision;
}

async function createReviewJob(input: {
  tx: AppTx;
  scope: Scope;
  prospectId: string;
  requestId: string;
  draftId?: string;
  kind: "context_review" | "validation";
  cycle: number;
  now: Date;
}) {
  const [job] = await input.tx
    .insert(outboundJobs)
    .values({
      ...input.scope,
      prospectId: input.prospectId,
      draftId: input.draftId ?? null,
      requestId: input.requestId,
      kind: input.kind,
      state: "queued",
      cycle: input.cycle,
      attemptCount: 0,
      fence: 0,
      deadline: new Date(input.now.getTime() + JOB_DEADLINE),
      availableAt: input.now,
    })
    .returning({
      id: outboundJobs.id,
      cycle: outboundJobs.cycle,
      state: outboundJobs.state,
    });
  if (!job)
    throw new IdentityError("INTERNAL_ERROR", "Outbound job admission failed.");
  await input.tx.insert(outboundUsage).values({
    ...input.scope,
    createdAt: input.now,
    jobId: job.id,
    kind: "validation",
    cycle: input.cycle,
  });
  return job;
}

export function createOutboundAdmission(dependencies: Dependencies) {
  const ids = dependencies.ids ?? defaultIds;
  function content(tx: AppTx, context: WorkspaceContext) {
    return outboundContentRepository(tx, context, async () => {
      throw new Error(
        "Read-only outbound content access cannot create receipts.",
      );
    });
  }

  async function requestValidation(
    tx: AppTx,
    context: WorkspaceContext,
    draftId: string,
    slot: Slot,
    rawIdentity: unknown,
    retryExpectedCycle?: number,
  ): Promise<ReviewAdmission> {
    const identity = validationIdentitySchema.parse(rawIdentity);
    const repo = content(tx, context);
    const [draft, savedContext] = await Promise.all([
      repo.readDraft(draftId),
      repo.readContext(identity.contextId),
    ]);
    if (savedContext.prospectId !== draft.prospectId)
      throw conflict("Draft and context belong to different prospects.");
    const currentIdentity = validationIdentity(
      draft,
      savedContext,
      slot,
      dependencies.config.validatorVersion,
    );
    if (
      canonicalValidationIdentity(identity) !==
      canonicalValidationIdentity(currentIdentity)
    )
      throw conflict(
        "Validation identity does not match the current text and context.",
      );
    const scope = scopeOf(context);
    const digest = identityDigest(identity);
    const [existing] = await tx
      .select()
      .from(outboundValidations)
      .where(
        and(
          eq(outboundValidations.workspaceId, scope.workspaceId),
          eq(outboundValidations.identityDigest, digest),
        ),
      )
      .limit(1);
    if (
      existing?.result &&
      (existing.status === "pass" || existing.status === "block")
    ) {
      const completedJob = await jobForValidation(
        tx,
        scope.workspaceId,
        existing.id,
        existing.cycle,
      );
      return {
        jobId: completedJob?.id ?? existing.id,
        validationId: existing.id,
        cycle: existing.cycle,
        state: existing.status,
        reused: true,
        result: existing.result,
      };
    }
    if (existing?.status === "pending") {
      const [activeJob] = await tx
        .select()
        .from(outboundJobs)
        .where(
          and(
            eq(outboundJobs.workspaceId, scope.workspaceId),
            eq(outboundJobs.requestId, existing.id),
            eq(outboundJobs.cycle, existing.cycle),
            inArray(outboundJobs.state, ["queued", "running", "settling"]),
          ),
        )
        .limit(1);
      if (activeJob)
        return {
          jobId: activeJob.id,
          validationId: existing.id,
          cycle: activeJob.cycle,
          state: activeJob.state,
          reused: true,
        };
    }
    if (existing?.status === "unavailable" && retryExpectedCycle === undefined)
      throw conflict("Validation is unavailable. Use the retry action.");
    if (existing && existing.status !== "unavailable")
      throw conflict("Validation request is no longer current.");
    if (
      retryExpectedCycle !== undefined &&
      (!existing ||
        existing.cycle !== retryExpectedCycle ||
        existing.status !== "unavailable")
    )
      throw conflict(
        "Only the current failed validation cycle can be retried.",
      );
    const now = dependencies.clock.now();
    const admission = await decideWorkspaceAdmission(
      tx,
      scope,
      "validation",
      digest,
      now,
      existing
        ? { expectedFailedCycle: retryExpectedCycle!, requestId: existing.id }
        : undefined,
    );
    if (existing && admission.action !== "admit")
      throw conflict("The failed validation cycle cannot be retried yet.");
    const cycle = existing ? existing.cycle + 1 : 1;
    let validationId: string;
    if (existing) {
      validationId = existing.id;
      await tx
        .update(outboundValidations)
        .set({ cycle, status: "pending", result: null })
        .where(
          and(
            eq(outboundValidations.workspaceId, scope.workspaceId),
            eq(outboundValidations.id, existing.id),
            eq(outboundValidations.cycle, existing.cycle),
            eq(outboundValidations.status, "unavailable"),
          ),
        );
    } else {
      validationId = ids.next();
      await tx.insert(outboundValidations).values({
        ...scope,
        id: validationId,
        prospectId: draft.prospectId,
        draftId,
        contextId: identity.contextId,
        slot,
        revisionId: identity.textRevisionId,
        identityDigest: digest,
        identity,
        cycle,
        status: "pending",
        result: null,
      });
    }
    const job = await createReviewJob({
      tx,
      scope,
      prospectId: draft.prospectId,
      requestId: validationId,
      draftId,
      kind: "validation",
      cycle,
      now,
    });
    if (admission.action === "attach")
      throw conflict("Validation admission unexpectedly attached a duplicate.");
    return {
      jobId: job.id,
      validationId,
      cycle,
      state: job.state,
      reused: false,
    };
  }

  async function contextReview(
    tx: AppTx,
    context: WorkspaceContext,
    contextId: string,
    expectedReviewVersion: number,
  ): Promise<ReviewAdmission> {
    const repo = content(tx, context);
    const snapshot = await repo.readContext(contextId);
    if (snapshot.reviewVersion !== expectedReviewVersion)
      throw conflict("Context changed. Reload before requesting review.");
    const scope = scopeOf(context);
    const [row] = await tx
      .select({ digest: outboundContexts.digest })
      .from(outboundContexts)
      .where(
        and(
          eq(outboundContexts.workspaceId, scope.workspaceId),
          eq(outboundContexts.id, contextId),
        ),
      )
      .limit(1);
    if (!row) throw notFound();
    const identity = {
      contextId,
      digest: row.digest,
      reviewerVersion: dependencies.config.reviewerVersion,
    };
    const identityKey = canonicalContextReviewIdentity(
      snapshot,
      row.digest,
      dependencies.config.reviewerVersion,
    );
    const digest = createHash("sha256").update(identityKey).digest("hex");
    const [existing] = await tx
      .select()
      .from(outboundValidations)
      .where(
        and(
          eq(outboundValidations.workspaceId, scope.workspaceId),
          eq(outboundValidations.identityDigest, digest),
        ),
      )
      .limit(1);
    if (existing?.status === "pass" || existing?.status === "block") {
      const completedJob = await jobForValidation(
        tx,
        scope.workspaceId,
        existing.id,
        existing.cycle,
      );
      return {
        jobId: completedJob?.id ?? existing.id,
        validationId: existing.id,
        cycle: existing.cycle,
        state: existing.status,
        reused: true,
      };
    }
    if (existing?.status === "pending") {
      const [activeJob] = await tx
        .select()
        .from(outboundJobs)
        .where(
          and(
            eq(outboundJobs.workspaceId, scope.workspaceId),
            eq(outboundJobs.requestId, existing.id),
            inArray(outboundJobs.state, ["queued", "running", "settling"]),
          ),
        )
        .orderBy(asc(outboundJobs.cycle))
        .limit(1);
      if (activeJob)
        return {
          jobId: activeJob.id,
          validationId: existing.id,
          cycle: activeJob.cycle,
          state: activeJob.state,
          reused: true,
        };
    }
    const now = dependencies.clock.now();
    if (existing && existing.status !== "unavailable")
      throw conflict("Context review request is no longer current.");
    const admission = await decideWorkspaceAdmission(
      tx,
      scope,
      "validation",
      digest,
      now,
      existing
        ? { expectedFailedCycle: existing.cycle, requestId: existing.id }
        : undefined,
    );
    if (existing && admission.action !== "admit")
      throw conflict("The failed context review cannot be retried yet.");
    const cycle = existing ? existing.cycle + 1 : 1;
    const validationId = existing?.id ?? ids.next();
    if (existing) {
      await tx
        .update(outboundValidations)
        .set({ cycle, status: "pending", result: null })
        .where(
          and(
            eq(outboundValidations.workspaceId, scope.workspaceId),
            eq(outboundValidations.id, existing.id),
            eq(outboundValidations.cycle, existing.cycle),
            eq(outboundValidations.status, "unavailable"),
          ),
        );
    } else {
      await tx.insert(outboundValidations).values({
        ...scope,
        id: validationId,
        prospectId: snapshot.prospectId,
        draftId: null,
        contextId,
        slot: null,
        revisionId: null,
        identityDigest: digest,
        identity,
        cycle,
        status: "pending",
        result: null,
      });
    }
    const job = await createReviewJob({
      tx,
      scope,
      prospectId: snapshot.prospectId,
      requestId: validationId,
      kind: "context_review",
      cycle,
      now,
    });
    return {
      jobId: job.id,
      validationId,
      cycle,
      state: job.state,
      reused: false,
    };
  }

  async function retry(
    tx: AppTx,
    context: WorkspaceContext,
    validationId: string,
    expectedCycle: number,
  ): Promise<ReviewAdmission> {
    const scope = scopeOf(context);
    const [row] = await tx
      .select()
      .from(outboundValidations)
      .where(
        and(
          eq(outboundValidations.workspaceId, scope.workspaceId),
          eq(outboundValidations.id, validationId),
        ),
      )
      .limit(1);
    if (!row || !row.draftId || row.cycle !== expectedCycle) throw notFound();
    if (row.status === "pending") {
      const [activeJob] = await tx
        .select()
        .from(outboundJobs)
        .where(
          and(
            eq(outboundJobs.workspaceId, scope.workspaceId),
            eq(outboundJobs.requestId, validationId),
            eq(outboundJobs.cycle, expectedCycle),
            inArray(outboundJobs.state, ["queued", "running", "settling"]),
          ),
        )
        .limit(1);
      if (activeJob)
        return {
          jobId: activeJob.id,
          validationId,
          cycle: activeJob.cycle,
          state: activeJob.state,
          reused: true,
        };
    }
    const identity = validationIdentitySchema.parse(row.identity);
    return requestValidation(
      tx,
      context,
      row.draftId,
      identity.slot,
      identity,
      expectedCycle,
    );
  }

  async function quote(
    tx: AppTx,
    context: WorkspaceContext,
    input: {
      mode: "connection_request" | "existing_connection";
      operation: Operation;
    },
  ): Promise<GenerationQuote> {
    if (!dependencies.config.generationEnabled)
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "Generation is unavailable.",
        503,
      );
    const quote = await dependencies.billing.quote(
      tx,
      scopeOf(context),
      input.mode,
      input.operation,
    );
    if (
      !quote.entitled ||
      quote.workspaceId !== context.workspaceId ||
      quote.mode !== input.mode ||
      quote.operation !== input.operation
    )
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "Generation is unavailable.",
        503,
      );
    return quote;
  }

  async function generation(
    tx: AppTx,
    context: WorkspaceContext,
    draftId: string,
    input: {
      requestKey: string;
      expectedVersion: number;
      operation: Operation;
      slot?: Slot;
      contextId: string;
      quoteToken: string;
    },
  ) {
    if (!dependencies.config.generationEnabled)
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "Generation is unavailable.",
        503,
      );
    const scope = scopeOf(context);
    const requestBody = { draftId, ...input };
    const requestDigest = requestBodyDigest(requestBody);
    const [priorReceipt] = await tx
      .select()
      .from(outboundReceipts)
      .where(
        and(
          eq(outboundReceipts.workspaceId, scope.workspaceId),
          eq(outboundReceipts.actorId, scope.actorId),
          eq(outboundReceipts.operation, receiptOperation),
          eq(outboundReceipts.requestKey, input.requestKey),
        ),
      )
      .limit(1);
    if (priorReceipt) {
      if (priorReceipt.bodyDigest !== requestDigest)
        throw conflict("This request key was used for different input.");
      const [priorJob] = await tx
        .select()
        .from(outboundJobs)
        .where(
          and(
            eq(outboundJobs.workspaceId, scope.workspaceId),
            eq(outboundJobs.id, priorReceipt.resourceId),
          ),
        )
        .limit(1);
      if (!priorJob) throw notFound();
      return { id: priorJob.id, state: priorJob.state, replayed: true };
    }
    const repo = content(tx, context);
    const [draft, capturedContext] = await Promise.all([
      repo.readDraft(draftId),
      repo.readContext(input.contextId),
    ]);
    if (draft.version !== input.expectedVersion)
      throw conflict("Draft changed. Reload before generating.");
    if (
      draft.contextId !== capturedContext.id ||
      draft.prospectId !== capturedContext.prospectId
    )
      throw conflict("Draft and context belong to different prospects.");
    const quote = await dependencies.billing.readQuote(
      tx,
      scope,
      input.quoteToken,
    );
    if (
      quote.workspaceId !== scope.workspaceId ||
      quote.mode !== draft.mode ||
      quote.operation !== input.operation ||
      quote.expiresAt <= dependencies.clock.now() ||
      !quote.entitled
    )
      throw conflict(
        "Quote expired or does not match this generation request.",
      );
    let requested: readonly Slot[];
    if (input.operation === "whole_set") {
      if (input.slot)
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Whole-set requests cannot select a slot.",
        );
      requested = slotsForMode(draft.mode);
    } else {
      if (!input.slot || !slotsForMode(draft.mode).includes(input.slot))
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Choose a slot for selective generation.",
        );
      requested = [input.slot];
    }
    const fingerprint = generationFingerprint(
      draft,
      capturedContext,
      dependencies.config.generatorVersion,
      requested,
    );
    const preceding =
      requested.length === 1
        ? precedingRevisions(draft, requested[0]).map(
            (revision) => revision.text,
          )
        : [];
    providerContext(capturedContext);
    const now = dependencies.clock.now();
    await decideWorkspaceAdmission(
      tx,
      scope,
      "generation",
      input.requestKey,
      now,
    );
    const [job] = await tx
      .insert(outboundJobs)
      .values({
        ...scope,
        prospectId: draft.prospectId,
        draftId,
        requestId: input.requestKey,
        kind: "generation",
        state: "queued",
        cycle: 1,
        attemptCount: 0,
        fence: 0,
        deadline: new Date(now.getTime() + JOB_DEADLINE),
        availableAt: now,
      })
      .returning({ id: outboundJobs.id, state: outboundJobs.state });
    if (!job)
      throw new IdentityError("INTERNAL_ERROR", "Generation admission failed.");
    const obligation = await dependencies.billing.reserve(
      tx,
      scope,
      quote,
      input.requestKey,
      `${input.requestKey}:reserve`,
    );
    assertObligationMatches(quote, obligation, input.requestKey, scope);
    await tx.insert(outboundStaging).values({
      ...scope,
      prospectId: draft.prospectId,
      draftId,
      jobId: job.id,
      contextId: capturedContext.id,
      fingerprint,
      payload: {
        kind: "generation_request",
        operation: input.operation,
        promptVersion: dependencies.config.promptVersion,
        schemaVersion: dependencies.config.schemaVersion,
        precedingTexts: preceding,
      },
    });
    await tx.insert(outboundUsage).values({
      ...scope,
      createdAt: now,
      jobId: job.id,
      kind: "generation",
      cycle: 1,
    });
    await tx.insert(outboundReceipts).values({
      ...scope,
      operation: receiptOperation,
      requestKey: input.requestKey,
      bodyDigest: requestDigest,
      resourceId: job.id,
      resourceKind: "generation_job",
    });
    return { id: job.id, state: job.state, replayed: false };
  }

  return {
    contextReview,
    validation: requestValidation,
    retry,
    quote,
    generation,
  };
}

function assertObligationMatches(
  quote: GenerationQuote,
  obligation: Obligation,
  requestId: string,
  scope: Scope,
) {
  let amount: bigint;
  try {
    amount = BigInt(quote.amount);
  } catch {
    throw new IdentityError(
      "INTERNAL_ERROR",
      "Billing quote amount is invalid.",
    );
  }
  if (
    obligation.generationRequestId !== requestId ||
    obligation.workspaceId !== scope.workspaceId ||
    obligation.quoteId !== quote.quoteId ||
    obligation.policyVersion !== quote.policyVersion ||
    BigInt(obligation.quotedAmount) !== amount
  )
    throw new IdentityError(
      "INTERNAL_ERROR",
      "Billing reservation does not match its quote.",
    );
}
