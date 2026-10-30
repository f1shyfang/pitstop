import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import {
  identityMemberships,
  identityWorkspaces,
} from "@/modules/identity/infrastructure/schema";
import type { Obligation } from "../application/ports";
import type {
  Acceptance,
  Context,
  Disposition,
  Draft,
  GenerationFingerprint,
  Slot,
  TextRevision,
  ValidationIdentity,
  ValidationResult,
} from "../domain/model";
import {
  canonicalValidationIdentity,
  checkGenerationShape,
  completionDecision,
  generationFingerprint,
  slotsForMode,
} from "../domain/policies";
import {
  acceptanceSchema,
  contextReviewIdentitySchema,
  contextSchema,
  draftSchema,
  generationFingerprintSchema,
  generationOutputSchema,
  generationRequestPayloadSchema,
  generationStagingPayloadSchema,
  providerEvidenceSchema,
  semanticReviewSchema,
  textRevisionSchema,
  validationIdentitySchema,
  validationResultSchema,
} from "../domain/schemas";
import {
  outboundAcceptances,
  outboundAttempts,
  outboundContextConflicts,
  outboundContexts,
  outboundDrafts,
  outboundJobs,
  outboundObligations,
  outboundSelections,
  outboundStaging,
  outboundTextRevisions,
  outboundValidations,
} from "./schema";

type Lease = Readonly<{
  workspaceId: string;
  jobId: string;
  fence: number;
  leaseToken: string;
}>;
type ActiveVersions = Readonly<{
  generatorVersion: string;
  validatorVersion: string;
}>;
type ProviderEvidence = {
  requestKey: string;
  providerRequestId?: string;
  modelVersion: string;
  settingsVersion: string;
};
type GenerationOutput = ReturnType<typeof generationOutputSchema.parse>;
type Work =
  | {
      kind: "generation";
      draft: Draft;
      context: Context;
      fingerprint: GenerationFingerprint;
      operation: "whole_set" | "slot";
      requestedSlots: readonly Slot[];
      precedingTexts: readonly string[];
      promptVersion: string;
      schemaVersion: string;
    }
  | { kind: "context_review"; context: Context; contentDigest: string }
  | {
      kind: "validation";
      validationId: string;
      draft: Draft;
      context: Context;
      identity: ValidationIdentity;
      text: string;
      precedingTexts: readonly string[];
    };

function parse<T>(
  schema: {
    safeParse(value: unknown): { success: true; data: T } | { success: false };
  },
  value: unknown,
  message: string,
): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new IdentityError("INTERNAL_ERROR", message);
  return result.data;
}
function validationDigest(identity: ValidationIdentity) {
  return createHash("sha256")
    .update(canonicalValidationIdentity(identity))
    .digest("hex");
}
function contextDigest(context: Context) {
  return createHash("sha256").update(JSON.stringify(context)).digest("hex");
}

export function outboundWorkerPersistence(
  tx: AppTx,
  lease: Lease,
  activeVersions?: ActiveVersions,
) {
  async function lockWorkspace() {
    await tx.execute(
      sql`select id from identity_workspaces where id=${lease.workspaceId} for update`,
    );
  }
  async function hasInitiatorAccess(actorId: string) {
    const [workspace] = await tx
      .select({ ownerUserId: identityWorkspaces.ownerUserId })
      .from(identityWorkspaces)
      .where(eq(identityWorkspaces.id, lease.workspaceId))
      .limit(1);
    const [membership] = await tx
      .select({ userId: identityMemberships.userId })
      .from(identityMemberships)
      .where(
        and(
          eq(identityMemberships.workspaceId, lease.workspaceId),
          eq(identityMemberships.userId, actorId),
        ),
      )
      .limit(1);
    return Boolean(workspace && membership);
  }
  async function leasedJob(
    allowed: readonly string[] = ["running", "settling"],
  ) {
    const [job] = await tx
      .select()
      .from(outboundJobs)
      .where(
        and(
          eq(outboundJobs.workspaceId, lease.workspaceId),
          eq(outboundJobs.id, lease.jobId),
          eq(outboundJobs.fence, lease.fence),
          eq(outboundJobs.leaseToken, lease.leaseToken),
          inArray(outboundJobs.state, [...allowed]),
          sql`${outboundJobs.leaseUntil} > now()`,
        ),
      )
      .for("update")
      .limit(1);
    if (!job) throw new IdentityError("CONFLICT", "Worker lease is stale.");
    return job;
  }
  async function finishStaleValidation(
    validationId: string,
    disposition: "discard_obsolete_text" | "discard_obsolete_context",
  ) {
    const [savedValidation] = await tx
      .update(outboundValidations)
      .set({ status: "unavailable", result: null })
      .where(
        and(
          eq(outboundValidations.workspaceId, lease.workspaceId),
          eq(outboundValidations.id, validationId),
          eq(outboundValidations.status, "pending"),
        ),
      )
      .returning({ id: outboundValidations.id });
    const [finishedJob] = await tx
      .update(outboundJobs)
      .set({
        state: "cancelled",
        fence: sql`${outboundJobs.fence}+1`,
        disposition,
        leaseToken: null,
        leaseUntil: null,
      })
      .where(
        and(
          eq(outboundJobs.workspaceId, lease.workspaceId),
          eq(outboundJobs.id, lease.jobId),
          eq(outboundJobs.fence, lease.fence),
          eq(outboundJobs.leaseToken, lease.leaseToken),
          eq(outboundJobs.state, "running"),
        ),
      )
      .returning({ id: outboundJobs.id });
    if (!savedValidation || !finishedJob)
      throw new IdentityError(
        "CONFLICT",
        "Stale validation completion was fenced.",
      );
    return { persisted: false, stale: true } as const;
  }
  async function readContext(id: string): Promise<Context> {
    const [row] = await tx
      .select()
      .from(outboundContexts)
      .where(
        and(
          eq(outboundContexts.workspaceId, lease.workspaceId),
          eq(outboundContexts.id, id),
        ),
      )
      .limit(1);
    if (!row) throw new IdentityError("NOT_FOUND", "Resource not found.");
    const value = parse(
      contextSchema,
      row.snapshot,
      "Saved context is unavailable.",
    );
    if (
      value.id !== row.id ||
      value.workspaceId !== lease.workspaceId ||
      value.prospectId !== row.prospectId ||
      value.reviewVersion !== row.reviewVersion ||
      value.status !== row.status ||
      value.confirmedReviewVersion !== row.confirmedReviewVersion
    )
      throw new IdentityError(
        "INTERNAL_ERROR",
        "Saved context is unavailable.",
      );
    return value;
  }
  async function readDraft(id: string): Promise<Draft> {
    const [row] = await tx
      .select()
      .from(outboundDrafts)
      .where(
        and(
          eq(outboundDrafts.workspaceId, lease.workspaceId),
          eq(outboundDrafts.id, id),
        ),
      )
      .limit(1);
    if (!row) throw new IdentityError("NOT_FOUND", "Resource not found.");
    const selections = await tx
      .select()
      .from(outboundSelections)
      .where(
        and(
          eq(outboundSelections.workspaceId, lease.workspaceId),
          eq(outboundSelections.draftId, id),
        ),
      );
    const selected: Partial<Record<Slot, TextRevision>> = {};
    for (const selection of selections) {
      const [revision] = await tx
        .select()
        .from(outboundTextRevisions)
        .where(
          and(
            eq(outboundTextRevisions.workspaceId, lease.workspaceId),
            eq(outboundTextRevisions.id, selection.revisionId),
          ),
        )
        .limit(1);
      if (!revision)
        throw new IdentityError(
          "INTERNAL_ERROR",
          "Saved draft is unavailable.",
        );
      const parsedRevision = parse(
        textRevisionSchema,
        {
          id: revision.id,
          candidateId: revision.candidateId,
          draftId: revision.draftId,
          slot: revision.slot,
          text: revision.text,
        },
        "Saved text revision is unavailable.",
      );
      selected[parsedRevision.slot] = parsedRevision;
    }
    const acceptedRows = await tx
      .select()
      .from(outboundAcceptances)
      .where(
        and(
          eq(outboundAcceptances.workspaceId, lease.workspaceId),
          eq(outboundAcceptances.draftId, id),
          eq(outboundAcceptances.active, true),
        ),
      );
    const acceptances: Partial<Record<Slot, Acceptance>> = {};
    for (const item of acceptedRows) {
      const parsedAcceptance = parse(
        acceptanceSchema,
        {
          id: item.id,
          identity: item.identity,
          validationId: item.validationId,
          acknowledgedWarningIds: item.acknowledgedWarningIds,
        },
        "Saved acceptance is unavailable.",
      );
      acceptances[parsedAcceptance.identity.slot] = parsedAcceptance;
    }
    return parse(
      draftSchema,
      {
        id: row.id,
        workspaceId: lease.workspaceId,
        prospectId: row.prospectId,
        mode: row.mode,
        version: row.version,
        contextId: row.contextId,
        contextEpoch: row.contextEpoch,
        selected,
        acceptances,
      },
      "Saved draft is unavailable.",
    );
  }
  async function workFor(
    job: Awaited<ReturnType<typeof leasedJob>>,
  ): Promise<Work> {
    if (job.kind === "generation") {
      const [staging] = await tx
        .select()
        .from(outboundStaging)
        .where(
          and(
            eq(outboundStaging.workspaceId, lease.workspaceId),
            eq(outboundStaging.jobId, job.id),
          ),
        )
        .limit(1);
      if (!staging?.fingerprint)
        throw new IdentityError(
          "INTERNAL_ERROR",
          "Generation request is unavailable.",
        );
      const fingerprint = parse(
        generationFingerprintSchema,
        staging.fingerprint,
        "Generation request is unavailable.",
      );
      const payload = staging.payload as unknown;
      const request = parse(
        generationRequestPayloadSchema,
        payload,
        "Generation request is unavailable.",
      );
      if (request.kind !== "generation_request")
        throw new IdentityError(
          "CONFLICT",
          "Generation result is already staged.",
        );
      const [draft, context] = await Promise.all([
        readDraft(fingerprint.draftId),
        readContext(fingerprint.contextId),
      ]);
      if (
        staging.draftId !== draft.id ||
        staging.contextId !== context.id ||
        draft.contextEpoch !== fingerprint.contextEpoch ||
        draft.contextId !== context.id
      )
        throw new IdentityError("CONFLICT", "Generation inputs are stale.");
      if (
        context.status !== "clear" ||
        context.confirmedReviewVersion !== context.reviewVersion ||
        context.conflicts.length
      )
        throw new IdentityError(
          "CONFLICT",
          "Generation context is not confirmed.",
        );
      return {
        kind: "generation",
        draft,
        context,
        fingerprint,
        operation: request.operation,
        requestedSlots:
          request.operation === "whole_set" &&
          draft.mode === "connection_request"
            ? ["note", "note", "note"]
            : fingerprint.slots,
        precedingTexts: request.precedingTexts,
        promptVersion: request.promptVersion,
        schemaVersion: request.schemaVersion,
      };
    }
    if (job.kind === "context_review") {
      const [validation] = await tx
        .select()
        .from(outboundValidations)
        .where(
          and(
            eq(outboundValidations.workspaceId, lease.workspaceId),
            eq(outboundValidations.id, job.requestId),
          ),
        )
        .limit(1);
      if (!validation || validation.draftId !== null)
        throw new IdentityError("NOT_FOUND", "Review request not found.");
      const identity = parse(
        contextReviewIdentitySchema,
        validation.identity,
        "Review request is unavailable.",
      );
      if (identity.contextId !== validation.contextId)
        throw new IdentityError(
          "INTERNAL_ERROR",
          "Review request is unavailable.",
        );
      const context = await readContext(identity.contextId);
      if (
        identity.digest !==
        (
          await tx
            .select({ digest: outboundContexts.digest })
            .from(outboundContexts)
            .where(
              and(
                eq(outboundContexts.workspaceId, lease.workspaceId),
                eq(outboundContexts.id, context.id),
              ),
            )
            .limit(1)
        )[0]?.digest
      )
        throw new IdentityError(
          "CONFLICT",
          "Context changed after review was requested.",
        );
      return {
        kind: "context_review",
        context,
        contentDigest: identity.digest,
      };
    }
    if (job.kind === "validation") {
      const [validation] = await tx
        .select()
        .from(outboundValidations)
        .where(
          and(
            eq(outboundValidations.workspaceId, lease.workspaceId),
            eq(outboundValidations.id, job.requestId),
          ),
        )
        .limit(1);
      if (!validation?.draftId)
        throw new IdentityError("NOT_FOUND", "Validation request not found.");
      const identity = parse(
        validationIdentitySchema,
        validation.identity,
        "Validation request is unavailable.",
      );
      const [draft, context, revisionRows] = await Promise.all([
        readDraft(identity.draftId),
        readContext(identity.contextId),
        tx
          .select()
          .from(outboundTextRevisions)
          .where(
            and(
              eq(outboundTextRevisions.workspaceId, lease.workspaceId),
              inArray(outboundTextRevisions.id, [
                identity.textRevisionId,
                ...identity.precedingRevisionIds,
              ]),
            ),
          ),
      ]);
      const textById = new Map(
        revisionRows.map((revision) => [revision.id, revision.text]),
      );
      const text = textById.get(identity.textRevisionId);
      if (
        text === undefined ||
        identity.precedingRevisionIds.some((id) => !textById.has(id))
      )
        throw new IdentityError("NOT_FOUND", "Validation revision not found.");
      return {
        kind: "validation",
        validationId: validation.id,
        draft,
        context,
        identity,
        text,
        precedingTexts: identity.precedingRevisionIds.map(
          (id) => textById.get(id) as string,
        ),
      };
    }
    throw new IdentityError(
      "INTERNAL_ERROR",
      "Worker job kind is unavailable.",
    );
  }

  return {
    async loadWork(): Promise<Work> {
      const job = await leasedJob(["running"]);
      return workFor(job);
    },

    async saveProviderEvidence(attemptKey: string, evidence: ProviderEvidence) {
      await lockWorkspace();
      await leasedJob(["running"]);
      const parsedEvidence = parse(
        providerEvidenceSchema,
        evidence,
        "Provider evidence is invalid.",
      );
      const [updated] = await tx
        .update(outboundAttempts)
        .set({ providerEvidence: parsedEvidence, state: "dispatched" })
        .where(
          and(
            eq(outboundAttempts.workspaceId, lease.workspaceId),
            eq(outboundAttempts.jobId, lease.jobId),
            eq(outboundAttempts.fence, lease.fence),
            eq(outboundAttempts.attemptKey, attemptKey),
            inArray(outboundAttempts.state, ["prepared", "dispatched"]),
          ),
        )
        .returning({ id: outboundAttempts.id });
      if (!updated)
        throw new IdentityError("CONFLICT", "Provider attempt is stale.");
    },

    async bindSuccessfulProviderEvidence(attemptKey: string) {
      await lockWorkspace();
      const job = await leasedJob(["running"]);
      if (job.kind !== "generation")
        throw new IdentityError("VALIDATION_ERROR", "Job is not a generation.");
      const [attempt] = await tx
        .select()
        .from(outboundAttempts)
        .where(
          and(
            eq(outboundAttempts.workspaceId, lease.workspaceId),
            eq(outboundAttempts.jobId, job.id),
            eq(outboundAttempts.fence, lease.fence),
            eq(outboundAttempts.attemptKey, attemptKey),
            eq(outboundAttempts.state, "succeeded"),
          ),
        )
        .limit(1);
      if (!attempt?.providerEvidence)
        throw new IdentityError(
          "CONFLICT",
          "Successful provider evidence is unavailable.",
        );
      const [obligation] = await tx
        .update(outboundObligations)
        .set({ providerEvidenceId: attempt.id, fence: lease.fence })
        .where(
          and(
            eq(outboundObligations.workspaceId, lease.workspaceId),
            eq(outboundObligations.jobId, job.id),
            eq(outboundObligations.state, "reserved"),
            sql`${outboundObligations.publishedAt} is null`,
          ),
        )
        .returning({ id: outboundObligations.id });
      if (!obligation)
        throw new IdentityError(
          "CONFLICT",
          "Generation obligation is unavailable.",
        );
    },

    async getObligation(): Promise<Obligation> {
      const job = await leasedJob(["running", "settling"]);
      const [row] = await tx
        .select()
        .from(outboundObligations)
        .where(
          and(
            eq(outboundObligations.workspaceId, lease.workspaceId),
            eq(outboundObligations.jobId, job.id),
          ),
        )
        .limit(1);
      if (!row)
        throw new IdentityError(
          "NOT_FOUND",
          "Generation obligation not found.",
        );
      return {
        id: row.id,
        generationRequestId: row.requestId,
        workspaceId: row.workspaceId,
        quoteId: row.quoteId,
        reservationId: row.reservationId,
        quotedAmount: row.quotedAmount.toString(),
        policyVersion: row.policyVersion,
        publication: row.publishedAt ? "published" : "unpublished",
        discardReason: row.disposition === "publish" ? null : row.disposition,
        fence: row.fence,
      };
    },

    async beginSettlement() {
      await lockWorkspace();
      const job = await leasedJob(["running"]);
      if (job.kind !== "generation")
        throw new IdentityError("VALIDATION_ERROR", "Job is not a generation.");
      const [staging] = await tx
        .select()
        .from(outboundStaging)
        .where(
          and(
            eq(outboundStaging.workspaceId, lease.workspaceId),
            eq(outboundStaging.jobId, job.id),
          ),
        )
        .limit(1);
      if (!staging)
        throw new IdentityError("CONFLICT", "Generation output is not staged.");
      parse(
        generationStagingPayloadSchema,
        staging.payload,
        "Staged generation is unavailable.",
      );
      const [obligation] = await tx
        .select()
        .from(outboundObligations)
        .where(
          and(
            eq(outboundObligations.workspaceId, lease.workspaceId),
            eq(outboundObligations.jobId, job.id),
            eq(outboundObligations.state, "reserved"),
          ),
        )
        .limit(1);
      if (!obligation)
        throw new IdentityError(
          "CONFLICT",
          "Generation reservation is unavailable.",
        );
      const [updated] = await tx
        .update(outboundJobs)
        .set({ state: "settling" })
        .where(
          and(
            eq(outboundJobs.workspaceId, lease.workspaceId),
            eq(outboundJobs.id, job.id),
            eq(outboundJobs.fence, lease.fence),
            eq(outboundJobs.leaseToken, lease.leaseToken),
            eq(outboundJobs.state, "running"),
          ),
        )
        .returning({ id: outboundJobs.id });
      if (!updated)
        throw new IdentityError(
          "CONFLICT",
          "Generation settlement was fenced.",
        );
    },

    async markUndeliverable(disposition: Exclude<Disposition, "publish">) {
      await lockWorkspace();
      const job = await leasedJob(["running", "settling"]);
      if (job.kind !== "generation")
        throw new IdentityError("VALIDATION_ERROR", "Job is not a generation.");
      const [obligation] = await tx
        .update(outboundObligations)
        .set({ disposition })
        .where(
          and(
            eq(outboundObligations.workspaceId, lease.workspaceId),
            eq(outboundObligations.jobId, job.id),
            sql`${outboundObligations.publishedAt} is null`,
            inArray(outboundObligations.state, [
              "reserved",
              "settle_unknown",
              "debited",
              "released",
              "reversed",
            ]),
          ),
        )
        .returning({ id: outboundObligations.id });
      const [updatedJob] = await tx
        .update(outboundJobs)
        .set({ disposition })
        .where(
          and(
            eq(outboundJobs.workspaceId, lease.workspaceId),
            eq(outboundJobs.id, job.id),
            eq(outboundJobs.fence, lease.fence),
            eq(outboundJobs.leaseToken, lease.leaseToken),
            inArray(outboundJobs.state, ["running", "settling"]),
          ),
        )
        .returning({ id: outboundJobs.id });
      if (!obligation || !updatedJob)
        throw new IdentityError(
          "CONFLICT",
          "Generation disposition was fenced.",
        );
    },

    async stageGeneration(
      output: GenerationOutput,
      evidence: ProviderEvidence,
    ) {
      await lockWorkspace();
      const job = await leasedJob(["running"]);
      if (job.kind !== "generation")
        throw new IdentityError("VALIDATION_ERROR", "Job is not a generation.");
      const work = await workFor(job);
      if (work.kind !== "generation")
        throw new IdentityError(
          "INTERNAL_ERROR",
          "Generation request is unavailable.",
        );
      if (
        activeVersions &&
        work.fingerprint.generatorVersion !== activeVersions.generatorVersion
      )
        throw new IdentityError(
          "CONFLICT",
          "Generation model version changed.",
        );
      const parsedOutput = parse(
        generationOutputSchema,
        output,
        "Provider output is invalid.",
      );
      const parsedEvidence = parse(
        providerEvidenceSchema,
        evidence,
        "Provider evidence is invalid.",
      );
      checkGenerationShape(
        work.draft.mode,
        parsedOutput.candidates,
        work.context,
        work.operation === "slot" ? work.fingerprint.slots[0] : undefined,
      );
      const payload = {
        kind: "generation_staging" as const,
        request: {
          kind: "generation_request" as const,
          operation: work.operation,
          promptVersion: work.promptVersion,
          schemaVersion: work.schemaVersion,
          precedingTexts: work.precedingTexts,
        },
        result: { ...parsedOutput, evidence: parsedEvidence },
      };
      parse(
        generationStagingPayloadSchema,
        payload,
        "Provider staging is invalid.",
      );
      const [updated] = await tx
        .update(outboundStaging)
        .set({ payload })
        .where(
          and(
            eq(outboundStaging.workspaceId, lease.workspaceId),
            eq(outboundStaging.jobId, lease.jobId),
            sql`${outboundStaging.fingerprint} = ${JSON.stringify(work.fingerprint)}::jsonb`,
          ),
        )
        .returning({ id: outboundStaging.id });
      if (!updated)
        throw new IdentityError("CONFLICT", "Generation staging is stale.");
    },

    async readStagedGeneration() {
      const job = await leasedJob(["running", "settling"]);
      if (job.kind !== "generation")
        throw new IdentityError("VALIDATION_ERROR", "Job is not a generation.");
      const [staging] = await tx
        .select()
        .from(outboundStaging)
        .where(
          and(
            eq(outboundStaging.workspaceId, lease.workspaceId),
            eq(outboundStaging.jobId, lease.jobId),
          ),
        )
        .limit(1);
      if (!staging) return null;
      if (
        staging.payload &&
        typeof staging.payload === "object" &&
        !Array.isArray(staging.payload) &&
        (staging.payload as { kind?: unknown }).kind === "generation_request"
      )
        return null;
      const payload = parse(
        generationStagingPayloadSchema,
        staging.payload,
        "Staged generation is unavailable.",
      );
      return {
        fingerprint: parse(
          generationFingerprintSchema,
          staging.fingerprint,
          "Staged generation is unavailable.",
        ),
        request: payload.request,
        ...payload.result,
      };
    },

    /** Apply late generation conflicts before Billing settlement. */
    async blockStagedGenerationConflicts(): Promise<
      Exclude<Disposition, "publish" | "failed" | "blocked"> | "blocked" | null
    > {
      await lockWorkspace();
      const job = await leasedJob(["running", "settling"]);
      if (job.kind !== "generation" || !job.draftId)
        throw new IdentityError("VALIDATION_ERROR", "Job is not a generation.");
      const staged = await this.readStagedGeneration();
      if (
        activeVersions &&
        staged &&
        staged.fingerprint.generatorVersion !== activeVersions.generatorVersion
      )
        return "discard_obsolete_text";
      if (!staged || !staged.conflicts.length) return null;
      if (!(await hasInitiatorAccess(job.actorId)))
        return "discard_access_revoked";
      const draft = await readDraft(job.draftId);
      const context = await readContext(draft.contextId);
      const currentFingerprint = generationFingerprint(
        draft,
        context,
        staged.fingerprint.generatorVersion,
        staged.fingerprint.slots,
      );
      if (
        JSON.stringify(currentFingerprint) !==
          JSON.stringify(staged.fingerprint) ||
        context.status !== "clear" ||
        context.confirmedReviewVersion !== context.reviewVersion
      )
        return "discard_obsolete_context";
      const parsedConflicts = parse(
        generationOutputSchema.shape.conflicts,
        staged.conflicts,
        "Generation conflicts are invalid.",
      );
      const knownFacts = new Set(context.facts.map((fact) => fact.id));
      if (
        parsedConflicts.some((item) =>
          item.factIds.some((id) => !knownFacts.has(id)),
        )
      )
        throw new IdentityError(
          "INTERNAL_ERROR",
          "Generation conflict references unknown facts.",
        );
      const blocked: Context = {
        ...context,
        reviewVersion: context.reviewVersion + 1,
        status: "blocked",
        confirmedReviewVersion: null,
        conflicts: parsedConflicts,
        reviewFindings: [],
      };
      const [savedContext] = await tx
        .update(outboundContexts)
        .set({
          snapshot: blocked,
          reviewVersion: blocked.reviewVersion,
          status: "blocked",
          confirmedReviewVersion: null,
          digest: contextDigest(blocked),
        })
        .where(
          and(
            eq(outboundContexts.workspaceId, lease.workspaceId),
            eq(outboundContexts.id, context.id),
            eq(outboundContexts.reviewVersion, context.reviewVersion),
          ),
        )
        .returning({ id: outboundContexts.id });
      if (!savedContext) return "discard_obsolete_context";
      await tx.insert(outboundContextConflicts).values(
        parsedConflicts.map((item) => ({
          workspaceId: lease.workspaceId,
          actorId: job.actorId,
          prospectId: context.prospectId,
          contextId: context.id,
          reviewVersion: blocked.reviewVersion,
          factIds: item.factIds,
          reason: item.reason,
        })),
      );

      const affectedValidations = await tx
        .select({ id: outboundValidations.id })
        .from(outboundValidations)
        .where(
          and(
            eq(outboundValidations.workspaceId, lease.workspaceId),
            eq(outboundValidations.contextId, context.id),
            eq(outboundValidations.status, "pending"),
          ),
        );
      if (affectedValidations.length) {
        const validationIds = affectedValidations.map((row) => row.id);
        await tx
          .update(outboundValidations)
          .set({ status: "unavailable" })
          .where(inArray(outboundValidations.id, validationIds));
        await tx
          .update(outboundJobs)
          .set({
            state: "cancelled",
            fence: sql`${outboundJobs.fence} + 1`,
            leaseToken: null,
            leaseUntil: null,
            disposition: "blocked",
          })
          .where(
            and(
              eq(outboundJobs.workspaceId, lease.workspaceId),
              inArray(outboundJobs.requestId, validationIds),
              ne(outboundJobs.id, lease.jobId),
              inArray(outboundJobs.state, ["queued", "running"]),
            ),
          );
      }
      await tx
        .update(outboundAcceptances)
        .set({ active: false, invalidatedAt: new Date() })
        .where(
          and(
            eq(outboundAcceptances.workspaceId, lease.workspaceId),
            eq(outboundAcceptances.contextId, context.id),
            eq(outboundAcceptances.active, true),
          ),
        );
      return "blocked";
    },

    async completeContextReview(input: {
      conflicts: readonly {
        id: string;
        factIds: readonly string[];
        reason: string;
      }[];
      findings: readonly {
        id: string;
        code: string;
        severity: "blocking" | "advisory";
        message: string;
        factIds?: readonly string[];
      }[];
      mappings: readonly { claim: string; factIds: readonly string[] }[];
    }) {
      await lockWorkspace();
      const job = await leasedJob(["running"]);
      if (job.kind !== "context_review")
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Job is not a context review.",
        );
      const work = await workFor(job);
      if (work.kind !== "context_review")
        throw new IdentityError(
          "INTERNAL_ERROR",
          "Review request is unavailable.",
        );
      const parsed = parse(
        semanticReviewSchema,
        input,
        "Review result is invalid.",
      );
      const parsedConflicts = parsed.conflicts;
      const known = new Set(work.context.facts.map((fact) => fact.id));
      if (
        parsedConflicts.some((item) =>
          item.factIds.some((id) => !known.has(id)),
        ) ||
        parsed.findings.some((item) =>
          item.factIds?.some((id) => !known.has(id)),
        ) ||
        parsed.mappings.some((item) =>
          item.factIds.some((id) => !known.has(id)),
        )
      )
        throw new IdentityError(
          "INTERNAL_ERROR",
          "Review result references unknown context facts.",
        );
      const [validation] = await tx
        .select()
        .from(outboundValidations)
        .where(
          and(
            eq(outboundValidations.workspaceId, lease.workspaceId),
            eq(outboundValidations.id, job.requestId),
          ),
        )
        .limit(1);
      if (validation?.status !== "pending")
        throw new IdentityError(
          "CONFLICT",
          "Review request is no longer current.",
        );
      const reviewIdentity = parse(
        contextReviewIdentitySchema,
        validation.identity,
        "Review request is unavailable.",
      );
      if (
        activeVersions &&
        reviewIdentity.reviewerVersion !== activeVersions.validatorVersion
      )
        return this.completeContextReviewUnavailable();
      if (!(await hasInitiatorAccess(job.actorId)))
        throw new IdentityError("NOT_FOUND", "Resource not found.");
      const changed =
        work.context.status === "clear" ||
        work.context.confirmedReviewVersion !== null;
      const blocked =
        parsedConflicts.length > 0 ||
        parsed.findings.some((finding) => finding.severity === "blocking");
      const nextVersion =
        work.context.reviewVersion + (changed && blocked ? 1 : 0);
      const updated: Context = {
        ...work.context,
        reviewVersion: nextVersion,
        reviewerVersion: reviewIdentity.reviewerVersion,
        status: blocked ? "blocked" : "clear",
        confirmedReviewVersion: null,
        conflicts: parsedConflicts,
        reviewFindings: parsed.findings,
      };
      const [persisted] = await tx
        .update(outboundContexts)
        .set({
          snapshot: updated,
          reviewVersion: updated.reviewVersion,
          status: updated.status,
          confirmedReviewVersion: null,
        })
        .where(
          and(
            eq(outboundContexts.workspaceId, lease.workspaceId),
            eq(outboundContexts.id, updated.id),
            eq(outboundContexts.reviewVersion, work.context.reviewVersion),
            eq(outboundContexts.digest, work.contentDigest),
          ),
        )
        .returning({ id: outboundContexts.id });
      if (!persisted)
        throw new IdentityError("CONFLICT", "Context changed during review.");
      if (parsedConflicts.length)
        await tx.insert(outboundContextConflicts).values(
          parsedConflicts.map((item) => ({
            workspaceId: lease.workspaceId,
            actorId: job.actorId,
            prospectId: updated.prospectId,
            contextId: updated.id,
            reviewVersion: updated.reviewVersion,
            factIds: item.factIds,
            reason: item.reason,
          })),
        );
      const [savedValidation] = await tx
        .update(outboundValidations)
        .set({ status: blocked ? "block" : "pass" })
        .where(
          and(
            eq(outboundValidations.workspaceId, lease.workspaceId),
            eq(outboundValidations.id, job.requestId),
            eq(outboundValidations.status, "pending"),
          ),
        )
        .returning({ id: outboundValidations.id });
      const [savedJob] = await tx
        .update(outboundJobs)
        .set({
          state: blocked ? "blocked" : "succeeded",
          leaseToken: null,
          leaseUntil: null,
        })
        .where(
          and(
            eq(outboundJobs.workspaceId, lease.workspaceId),
            eq(outboundJobs.id, lease.jobId),
            eq(outboundJobs.fence, lease.fence),
            eq(outboundJobs.leaseToken, lease.leaseToken),
          ),
        )
        .returning({ id: outboundJobs.id });
      if (!savedValidation || !savedJob)
        throw new IdentityError("CONFLICT", "Review completion was fenced.");
      return updated;
    },

    async completeContextReviewUnavailable() {
      await lockWorkspace();
      const job = await leasedJob(["running"]);
      if (job.kind !== "context_review")
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Job is not a context review.",
        );
      const work = await workFor(job);
      if (work.kind !== "context_review")
        throw new IdentityError(
          "INTERNAL_ERROR",
          "Review request is unavailable.",
        );
      if (!(await hasInitiatorAccess(job.actorId)))
        throw new IdentityError("NOT_FOUND", "Resource not found.");
      const [validation] = await tx
        .select()
        .from(outboundValidations)
        .where(
          and(
            eq(outboundValidations.workspaceId, lease.workspaceId),
            eq(outboundValidations.id, job.requestId),
            eq(outboundValidations.status, "pending"),
          ),
        )
        .limit(1);
      if (!validation)
        throw new IdentityError(
          "CONFLICT",
          "Review request is no longer current.",
        );
      const unavailable: Context = {
        ...work.context,
        status: "unavailable",
        confirmedReviewVersion: null,
        reviewFindings: [],
      };
      const [savedContext] = await tx
        .update(outboundContexts)
        .set({
          snapshot: unavailable,
          status: "unavailable",
          confirmedReviewVersion: null,
        })
        .where(
          and(
            eq(outboundContexts.workspaceId, lease.workspaceId),
            eq(outboundContexts.id, unavailable.id),
            eq(outboundContexts.reviewVersion, unavailable.reviewVersion),
            eq(outboundContexts.digest, work.contentDigest),
          ),
        )
        .returning({ id: outboundContexts.id });
      const [savedValidation] = await tx
        .update(outboundValidations)
        .set({ status: "unavailable" })
        .where(
          and(
            eq(outboundValidations.workspaceId, lease.workspaceId),
            eq(outboundValidations.id, job.requestId),
            eq(outboundValidations.status, "pending"),
          ),
        )
        .returning({ id: outboundValidations.id });
      const [savedJob] = await tx
        .update(outboundJobs)
        .set({ state: "failed", leaseToken: null, leaseUntil: null })
        .where(
          and(
            eq(outboundJobs.workspaceId, lease.workspaceId),
            eq(outboundJobs.id, lease.jobId),
            eq(outboundJobs.fence, lease.fence),
            eq(outboundJobs.leaseToken, lease.leaseToken),
          ),
        )
        .returning({ id: outboundJobs.id });
      if (!savedContext || !savedValidation || !savedJob)
        throw new IdentityError("CONFLICT", "Review completion was fenced.");
      return unavailable;
    },

    async completeValidation(
      value: ValidationResult,
      conflicts: readonly {
        id: string;
        factIds: readonly string[];
        reason: string;
      }[] = [],
    ) {
      await lockWorkspace();
      const job = await leasedJob(["running"]);
      if (job.kind !== "validation")
        throw new IdentityError("VALIDATION_ERROR", "Job is not a validation.");
      const result = parse(
        validationResultSchema,
        value,
        "Validation result is invalid.",
      );
      const [row] = await tx
        .select()
        .from(outboundValidations)
        .where(
          and(
            eq(outboundValidations.workspaceId, lease.workspaceId),
            eq(outboundValidations.id, job.requestId),
          ),
        )
        .limit(1);
      if (!row?.draftId || row.status !== "pending")
        throw new IdentityError(
          "CONFLICT",
          "Validation request is no longer current.",
        );
      if (result.id !== row.id)
        throw new IdentityError(
          "CONFLICT",
          "Validation result ID does not match its request.",
        );
      const identity = parse(
        validationIdentitySchema,
        row.identity,
        "Validation identity is unavailable.",
      );
      if (
        activeVersions &&
        identity.validatorVersion !== activeVersions.validatorVersion
      )
        return finishStaleValidation(row.id, "discard_obsolete_text");
      if (
        canonicalValidationIdentity(identity) !==
          canonicalValidationIdentity(result.identity) ||
        validationDigest(identity) !== row.identityDigest
      )
        throw new IdentityError(
          "CONFLICT",
          "Validation result does not match its request.",
        );
      if (!(await hasInitiatorAccess(job.actorId)))
        throw new IdentityError("NOT_FOUND", "Resource not found.");
      const parsedConflicts = parse(
        generationOutputSchema.shape.conflicts,
        conflicts,
        "Validation conflicts are invalid.",
      );
      if (parsedConflicts.length) {
        const context = await readContext(identity.contextId);
        const known = new Set(context.facts.map((fact) => fact.id));
        if (
          parsedConflicts.some((item) =>
            item.factIds.some((factId) => !known.has(factId)),
          )
        )
          throw new IdentityError(
            "INTERNAL_ERROR",
            "Validation conflict references unknown context facts.",
          );
        if (context.reviewVersion !== identity.contextReviewVersion)
          return finishStaleValidation(row.id, "discard_obsolete_context");
        const blocked: Context = {
          ...context,
          reviewVersion: context.reviewVersion + 1,
          status: "blocked",
          confirmedReviewVersion: null,
          conflicts: parsedConflicts,
        };
        const [blockedContext] = await tx
          .update(outboundContexts)
          .set({
            snapshot: blocked,
            reviewVersion: blocked.reviewVersion,
            status: "blocked",
            confirmedReviewVersion: null,
            digest: contextDigest(blocked),
          })
          .where(
            and(
              eq(outboundContexts.workspaceId, lease.workspaceId),
              eq(outboundContexts.id, context.id),
              eq(outboundContexts.reviewVersion, identity.contextReviewVersion),
            ),
          )
          .returning({ id: outboundContexts.id });
        if (!blockedContext)
          return finishStaleValidation(row.id, "discard_obsolete_context");
        await tx.insert(outboundContextConflicts).values(
          parsedConflicts.map((item) => ({
            workspaceId: lease.workspaceId,
            actorId: job.actorId,
            prospectId: context.prospectId,
            contextId: context.id,
            reviewVersion: blocked.reviewVersion,
            factIds: item.factIds,
            reason: item.reason,
          })),
        );
        const blockingResult: ValidationResult = {
          ...result,
          status: "block",
          findings: [
            ...result.findings,
            ...parsedConflicts.map((item) => ({
              id: `context-conflict:${item.id}`,
              code: "CONTEXT_CONFLICT",
              severity: "blocking" as const,
              message:
                "Resolve conflicting context before accepting this message.",
              factIds: [...item.factIds],
            })),
          ],
        };
        const [savedConflictResult] = await tx
          .update(outboundValidations)
          .set({ status: "block", result: blockingResult })
          .where(
            and(
              eq(outboundValidations.workspaceId, lease.workspaceId),
              eq(outboundValidations.id, row.id),
              eq(outboundValidations.status, "pending"),
            ),
          )
          .returning({ id: outboundValidations.id });
        const [finishedConflictJob] = await tx
          .update(outboundJobs)
          .set({ state: "blocked", leaseToken: null, leaseUntil: null })
          .where(
            and(
              eq(outboundJobs.workspaceId, lease.workspaceId),
              eq(outboundJobs.id, lease.jobId),
              eq(outboundJobs.fence, lease.fence),
              eq(outboundJobs.leaseToken, lease.leaseToken),
            ),
          )
          .returning({ id: outboundJobs.id });
        if (!savedConflictResult || !finishedConflictJob)
          throw new IdentityError(
            "CONFLICT",
            "Validation completion was fenced.",
          );
        return { persisted: true, stale: false };
      }
      const draft = await readDraft(identity.draftId);
      const context = await readContext(identity.contextId);
      const currentRevision = draft.selected[identity.slot];
      const currentPreceding = slotsForMode(draft.mode)
        .slice(0, slotsForMode(draft.mode).indexOf(identity.slot))
        .map((slot) => draft.selected[slot]?.id);
      if (
        draft.contextId !== identity.contextId ||
        context.reviewVersion !== identity.contextReviewVersion
      )
        return finishStaleValidation(row.id, "discard_obsolete_context");
      if (
        currentRevision?.id !== identity.textRevisionId ||
        currentPreceding.some(
          (id, i) => id !== identity.precedingRevisionIds[i],
        )
      )
        return finishStaleValidation(row.id, "discard_obsolete_text");
      const [saved] = await tx
        .update(outboundValidations)
        .set({ status: result.status, result })
        .where(
          and(
            eq(outboundValidations.workspaceId, lease.workspaceId),
            eq(outboundValidations.id, row.id),
            eq(outboundValidations.status, "pending"),
          ),
        )
        .returning({ id: outboundValidations.id });
      const [finished] = await tx
        .update(outboundJobs)
        .set({
          state:
            result.status === "pass" || result.status === "block"
              ? result.status === "block"
                ? "blocked"
                : "succeeded"
              : "failed",
          leaseToken: null,
          leaseUntil: null,
        })
        .where(
          and(
            eq(outboundJobs.workspaceId, lease.workspaceId),
            eq(outboundJobs.id, lease.jobId),
            eq(outboundJobs.fence, lease.fence),
            eq(outboundJobs.leaseToken, lease.leaseToken),
          ),
        )
        .returning({ id: outboundJobs.id });
      if (!saved || !finished)
        throw new IdentityError(
          "CONFLICT",
          "Validation completion was fenced.",
        );
      return { persisted: true, stale: false };
    },

    async publishCandidates() {
      await lockWorkspace();
      const job = await leasedJob(["settling"]);
      if (job.kind !== "generation" || !job.draftId)
        throw new IdentityError("VALIDATION_ERROR", "Job is not a generation.");
      const staged = await this.readStagedGeneration();
      if (!staged)
        return {
          published: false,
          disposition: "failed" as const,
          reason: "staging_missing",
        };
      const [obligation] = await tx
        .select()
        .from(outboundObligations)
        .where(
          and(
            eq(outboundObligations.workspaceId, lease.workspaceId),
            eq(outboundObligations.jobId, job.id),
          ),
        )
        .limit(1);
      if (
        obligation?.state !== "debited" ||
        obligation.disposition !== "publish"
      )
        return {
          published: false,
          disposition: "publish" as const,
          reason: "settlement_pending",
        };
      const [workspace] = await tx
        .select({ ownerUserId: identityWorkspaces.ownerUserId })
        .from(identityWorkspaces)
        .where(eq(identityWorkspaces.id, lease.workspaceId))
        .limit(1);
      const [membership] = await tx
        .select({ userId: identityMemberships.userId })
        .from(identityMemberships)
        .where(
          and(
            eq(identityMemberships.workspaceId, lease.workspaceId),
            eq(identityMemberships.userId, job.actorId),
          ),
        )
        .limit(1);
      if (!workspace || !membership)
        return {
          published: false,
          disposition: "discard_access_revoked" as const,
          reason: "initiator_access_revoked",
        };
      const draft = await readDraft(job.draftId);
      const context = await readContext(draft.contextId);
      const [staging] = await tx
        .select()
        .from(outboundStaging)
        .where(
          and(
            eq(outboundStaging.workspaceId, lease.workspaceId),
            eq(outboundStaging.jobId, job.id),
          ),
        )
        .limit(1);
      if (!staging?.fingerprint)
        return {
          published: false,
          disposition: "failed" as const,
          reason: "staging_missing",
        };
      const fingerprint = parse(
        generationFingerprintSchema,
        staging.fingerprint,
        "Generation fingerprint is unavailable.",
      );
      if (
        activeVersions &&
        fingerprint.generatorVersion !== activeVersions.generatorVersion
      )
        return {
          published: false,
          disposition: "discard_obsolete_text" as const,
          reason: "generator_version_changed",
        };
      const current = generationFingerprint(
        draft,
        context,
        fingerprint.generatorVersion,
        fingerprint.slots,
      );
      const decision = completionDecision({
        captured: fingerprint,
        current,
        deleted: false,
        access: true,
        conflict: context.status !== "clear" || context.conflicts.length > 0,
        outputValid: true,
        billing: "debited",
      });
      if (decision.disposition !== "publish")
        return {
          published: false,
          disposition: decision.disposition,
          reason: "generation_dependencies_changed",
        };
      const payload = parse(
        generationStagingPayloadSchema,
        staging.payload,
        "Staged generation is unavailable.",
      );
      if (payload.result.conflicts.length) {
        const bumped: Context = {
          ...context,
          reviewVersion: context.reviewVersion + 1,
          status: "blocked",
          confirmedReviewVersion: null,
          conflicts: payload.result.conflicts,
        };
        await tx
          .update(outboundContexts)
          .set({
            snapshot: bumped,
            reviewVersion: bumped.reviewVersion,
            status: "blocked",
            confirmedReviewVersion: null,
          })
          .where(
            and(
              eq(outboundContexts.workspaceId, lease.workspaceId),
              eq(outboundContexts.id, context.id),
              eq(outboundContexts.reviewVersion, context.reviewVersion),
            ),
          );
        await tx.insert(outboundContextConflicts).values(
          payload.result.conflicts.map((item) => ({
            workspaceId: lease.workspaceId,
            actorId: job.actorId,
            prospectId: context.prospectId,
            contextId: context.id,
            reviewVersion: bumped.reviewVersion,
            factIds: item.factIds,
            reason: item.reason,
          })),
        );
        return {
          published: false,
          disposition: "blocked" as const,
          reason: "generation_found_context_conflict",
        };
      }
      const candidates = payload.result.candidates;
      checkGenerationShape(
        draft.mode,
        candidates,
        context,
        staged.request.operation === "slot" ? fingerprint.slots[0] : undefined,
      );
      const selectedSlots = new Set(Object.keys(draft.selected) as Slot[]);
      for (const candidate of candidates) {
        const candidateId = randomUUID();
        const revisionId = randomUUID();
        await tx.insert((await import("./schema")).outboundCandidates).values({
          workspaceId: lease.workspaceId,
          actorId: job.actorId,
          id: candidateId,
          draftId: draft.id,
          slot: candidate.slot,
        });
        await tx.insert(outboundTextRevisions).values({
          workspaceId: lease.workspaceId,
          actorId: job.actorId,
          id: revisionId,
          draftId: draft.id,
          candidateId,
          slot: candidate.slot,
          text: candidate.text,
          codePointCount: [...candidate.text].length,
          provenance: "generated",
        });
        if (!selectedSlots.has(candidate.slot)) {
          await tx
            .insert(outboundSelections)
            .values({
              workspaceId: lease.workspaceId,
              actorId: job.actorId,
              draftId: draft.id,
              slot: candidate.slot,
              revisionId,
            })
            .onConflictDoNothing();
          selectedSlots.add(candidate.slot);
        }
      }
      await tx
        .update(outboundDrafts)
        .set({ version: sql`${outboundDrafts.version}+1` })
        .where(
          and(
            eq(outboundDrafts.workspaceId, lease.workspaceId),
            eq(outboundDrafts.id, draft.id),
            eq(outboundDrafts.version, draft.version),
          ),
        );
      const [publishedObligation] = await tx
        .update(outboundObligations)
        .set({ publishedAt: new Date(), disposition: "publish" })
        .where(
          and(
            eq(outboundObligations.workspaceId, lease.workspaceId),
            eq(outboundObligations.id, obligation.id),
            eq(outboundObligations.state, "debited"),
            sql`${outboundObligations.publishedAt} is null`,
          ),
        )
        .returning({ id: outboundObligations.id });
      const [finishedJob] = await tx
        .update(outboundJobs)
        .set({
          state: "succeeded",
          disposition: "publish",
          leaseToken: null,
          leaseUntil: null,
        })
        .where(
          and(
            eq(outboundJobs.workspaceId, lease.workspaceId),
            eq(outboundJobs.id, job.id),
            eq(outboundJobs.fence, lease.fence),
            eq(outboundJobs.leaseToken, lease.leaseToken),
            eq(outboundJobs.state, "settling"),
          ),
        )
        .returning({ id: outboundJobs.id });
      if (!publishedObligation || !finishedJob)
        throw new IdentityError(
          "CONFLICT",
          "Generation publication was fenced.",
        );
      await tx
        .delete(outboundStaging)
        .where(
          and(
            eq(outboundStaging.workspaceId, lease.workspaceId),
            eq(outboundStaging.jobId, job.id),
          ),
        );
      return {
        published: true,
        disposition: "publish" as const,
        revisionCount: candidates.length,
      };
    },

    async finishDiscardedGeneration(
      disposition: Exclude<Disposition, "publish">,
    ) {
      await lockWorkspace();
      const job = await leasedJob(["settling"]);
      if (job.kind !== "generation")
        throw new IdentityError("VALIDATION_ERROR", "Job is not a generation.");
      const terminalState =
        disposition === "blocked"
          ? "blocked"
          : disposition === "failed"
            ? "failed"
            : "cancelled";
      const [obligation] = await tx
        .select()
        .from(outboundObligations)
        .where(
          and(
            eq(outboundObligations.workspaceId, lease.workspaceId),
            eq(outboundObligations.jobId, job.id),
            inArray(outboundObligations.state, ["released", "reversed"]),
            sql`${outboundObligations.publishedAt} is null`,
          ),
        )
        .limit(1);
      if (!obligation)
        throw new IdentityError(
          "CONFLICT",
          "Financial cleanup is not confirmed.",
        );
      const [savedObligation] = await tx
        .update(outboundObligations)
        .set({
          disposition,
          cleanupUpdatedAt: new Date(),
        })
        .where(
          and(
            eq(outboundObligations.workspaceId, lease.workspaceId),
            eq(outboundObligations.id, obligation.id),
            inArray(outboundObligations.state, ["released", "reversed"]),
            sql`${outboundObligations.publishedAt} is null`,
          ),
        )
        .returning({ id: outboundObligations.id });
      const [savedJob] = await tx
        .update(outboundJobs)
        .set({
          state: terminalState,
          disposition,
          leaseToken: null,
          leaseUntil: null,
        })
        .where(
          and(
            eq(outboundJobs.workspaceId, lease.workspaceId),
            eq(outboundJobs.id, job.id),
            eq(outboundJobs.fence, lease.fence),
            eq(outboundJobs.leaseToken, lease.leaseToken),
            eq(outboundJobs.state, "settling"),
          ),
        )
        .returning({ id: outboundJobs.id });
      if (!savedObligation || !savedJob)
        throw new IdentityError("CONFLICT", "Generation cleanup was fenced.");
      await tx
        .delete(outboundStaging)
        .where(
          and(
            eq(outboundStaging.workspaceId, lease.workspaceId),
            eq(outboundStaging.jobId, job.id),
          ),
        );
      return { state: terminalState, disposition };
    },

    async discardStaging(disposition: Exclude<Disposition, "publish">) {
      await lockWorkspace();
      const job = await leasedJob(["running", "settling"]);
      await tx
        .delete(outboundStaging)
        .where(
          and(
            eq(outboundStaging.workspaceId, lease.workspaceId),
            eq(outboundStaging.jobId, job.id),
          ),
        );
      await tx
        .update(outboundJobs)
        .set({ disposition })
        .where(
          and(
            eq(outboundJobs.workspaceId, lease.workspaceId),
            eq(outboundJobs.id, job.id),
            eq(outboundJobs.fence, lease.fence),
            eq(outboundJobs.leaseToken, lease.leaseToken),
          ),
        );
    },
  };
}
