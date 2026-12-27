import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { bigint, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { ZodError, z } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { requireSocialReconciliationInTransaction } from "@/lib/jobs/social-reconciliation";
import {
  type SocialDeliveryReceipt,
  type SocialLateEvidenceLocator,
  type SocialOperationId,
  type SocialSettlementLocator,
  socialStageBudget,
} from "../application/ports";
import type {
  createSocialTextModel,
  ModelManifest,
  ModelOutcome,
  ResponseObservation,
} from "../infrastructure/ai";
import {
  appendRevision,
  loadRevision,
  saveGeneratedSet,
} from "../infrastructure/revision-repository";
import {
  socialAttemptReceipts as attempts,
  socialValidations,
} from "../infrastructure/schema";
import type { createSocialReceipts } from "../infrastructure/social-receipts";
import {
  attachReservation,
  type PreparationInput,
  type SocialWork,
  type StoredBinding,
} from "../infrastructure/source-repository";
import {
  assertContextIntegrity,
  assertLive,
  canonical,
  hash,
  reviewedExamples,
  validateCandidates,
} from "./context";
import {
  type Candidate,
  type Context,
  type ContextInput,
  type Example,
  type LiveContext,
  type Preparation,
  preparationSchema,
  SocialPostError,
  validationSchema,
} from "./contracts";
import { type SocialModelPins, socialModelIdentity } from "./model-identity";
import { assertRecoveryTarget, type Revision } from "./revisions";
import {
  type Finding,
  localChecks,
  modelFindings,
  validationSignature,
} from "./validation";

export type Purpose =
  | "prepare"
  | "recovery_prepare"
  | "full"
  | "refine"
  | "validate";
export type CheckState =
  | "pending"
  | "running"
  | "valid"
  | "blocked"
  | "unavailable"
  | "stale"
  | "cancelled";
export type AttemptOutcome =
  | "submission_intent"
  | "response"
  | "known_invalid_response"
  | "known_not_submitted"
  | "provider_unknown";
type StageEvidence =
  | "local_block"
  | "local_preflight_failure"
  | "recovery_exhausted"
  | "negative_preparation"
  | "context_too_large"
  | "retrieval_unavailable"
  | "insufficient_examples"
  | "late_evidence";
export type Operation = {
  id: string;
  version: number;
  purpose: Purpose;
  phase:
    | "queued"
    | "generating"
    | "validating"
    | "reconciliation_pending"
    | "completed"
    | "failed"
    | "cancelled"
    | "expired";
  deadline: number;
  lease: string;
  checks: Record<string, CheckState>;
  // Reasons outside the provider attempt ledger. Never store text or explanations here.
  stageEvidence?: Record<string, StageEvidence>;
  admitted: Array<{
    step: string;
    attempt: number;
    recovery: boolean;
    outcome: AttemptOutcome;
  }>;
};
function evidence(
  state: Operation,
  step: string,
  reason: StageEvidence,
): Operation {
  return {
    ...state,
    stageEvidence: { ...state.stageEvidence, [step]: reason },
  };
}
export const active = (o: Operation) =>
  !["completed", "failed", "cancelled", "expired"].includes(o.phase);
const limits = {
  prepare: { embedding: 1, generator: 0, checker: 1 },
  recovery_prepare: { embedding: 0, generator: 0, checker: 1 },
  full: { embedding: 0, generator: 1, checker: 3 },
  refine: { embedding: 0, generator: 1, checker: 1 },
  validate: { embedding: 0, generator: 0, checker: 1 },
} as const;
// A pure transition to commit inside the EXISTING runner's owner transaction.
// It does not claim jobs, invoke a provider, settle Billing, or persist a queue.
export function admitStep(
  o: Operation,
  input: {
    expectedVersion: number;
    lease: string;
    step: string;
    kind: "embedding" | "generator" | "checker";
    recovery: boolean;
    safeToRetry: boolean;
    now: number;
  },
): Operation {
  if (
    !active(o) ||
    o.version !== input.expectedVersion ||
    o.lease !== input.lease
  )
    throw new SocialPostError("STALE_OPERATION");
  if (!Number.isFinite(input.now) || input.now >= o.deadline)
    throw new SocialPostError("DEADLINE_EXCEEDED");
  const preparation =
    o.purpose === "prepare" || o.purpose === "recovery_prepare";
  if (
    input.kind === "checker" &&
    !preparation &&
    (o.phase !== "validating" ||
      !["pending", "running"].includes(
        o.checks[input.step.slice("checker:".length)],
      ))
  )
    throw new SocialPostError("INVALID_STAGE", 422);
  if (input.kind !== "checker" && o.phase !== "generating")
    throw new SocialPostError("INVALID_STAGE", 422);
  if (input.kind === "checker" && preparation && o.phase !== "generating")
    throw new SocialPostError("INVALID_STAGE", 422);
  const prior = o.admitted.filter((s) => s.step === input.step);
  if (
    input.recovery
      ? !input.safeToRetry ||
        prior.length !== 1 ||
        prior[0].recovery ||
        !["known_invalid_response", "known_not_submitted"].includes(
          prior[0].outcome,
        )
      : prior.length !== 0
  )
    throw new SocialPostError("UNSAFE_REDISPATCH");
  if (input.kind === "embedding" && input.recovery)
    throw new SocialPostError("ENVELOPE_EXHAUSTED");
  const kindOf = (step: string) => step.split(":")[0];
  if (kindOf(input.step) !== input.kind)
    throw new SocialPostError("INVALID_STAGE", 422);
  const matching = o.admitted.filter(
    (s) => kindOf(s.step) === input.kind && s.recovery === input.recovery,
  );
  const ceiling = input.recovery
    ? Math.min(1, limits[o.purpose][input.kind])
    : limits[o.purpose][input.kind];
  if (matching.length >= ceiling)
    throw new SocialPostError("ENVELOPE_EXHAUSTED");
  return {
    ...o,
    version: o.version + 1,
    admitted: [
      ...o.admitted,
      {
        step: input.step,
        attempt: prior.length + 1,
        recovery: input.recovery,
        outcome: "submission_intent",
      },
    ],
  };
}
export function recordAttemptOutcome(
  o: Operation,
  input: {
    step: string;
    attempt: number;
    outcome: Exclude<AttemptOutcome, "submission_intent">;
    expectedVersion: number;
    lease: string;
  },
): Operation {
  const step = o.admitted.find(
    (s) => s.step === input.step && s.attempt === input.attempt,
  );
  if (
    !active(o) ||
    o.version !== input.expectedVersion ||
    o.lease !== input.lease ||
    !step ||
    step.outcome !== "submission_intent"
  )
    throw new SocialPostError("STALE_ATTEMPT_RESULT");
  return {
    ...o,
    version: o.version + 1,
    admitted: o.admitted.map((s) =>
      s === step ? { ...s, outcome: input.outcome } : s,
    ),
  };
}
export function publishGenerated(
  o: Operation,
  revisionIds: string[],
  expectedVersion: number,
  lease: string,
  now: number,
): Operation {
  const expected = o.purpose === "full" ? 3 : o.purpose === "refine" ? 1 : 0;
  if (
    !expected ||
    o.phase !== "generating" ||
    o.version !== expectedVersion ||
    o.lease !== lease ||
    !Number.isFinite(now) ||
    now >= o.deadline ||
    revisionIds.length !== expected ||
    new Set(revisionIds).size !== expected ||
    !o.admitted.some(
      (s) => s.step.startsWith("generator:") && s.outcome === "response",
    )
  )
    throw new SocialPostError("INVALID_OUTPUT_PUBLICATION");
  return {
    ...o,
    phase: "validating",
    version: o.version + 1,
    checks: Object.fromEntries(
      revisionIds.map((id) => [id, "pending" as const]),
    ),
  };
}
export function terminate(
  o: Operation,
  command: "complete" | "cancel" | "expire",
  expectedVersion: number,
  now: number,
): Operation {
  if (o.version !== expectedVersion)
    throw new SocialPostError("STALE_OPERATION");
  if (!active(o)) return o;
  if (!Number.isFinite(now)) throw new SocialPostError("INVALID_CLOCK", 500);
  const checks = { ...o.checks };
  const preparation =
    o.purpose === "prepare" || o.purpose === "recovery_prepare";
  if (
    command === "complete" &&
    ((preparation
      ? !o.admitted.some(
          (s) => s.step.startsWith("checker:") && s.outcome === "response",
        )
      : !Object.keys(checks).length) ||
      Object.values(checks).some((s) =>
        ["pending", "running", "cancelled"].includes(s),
      ))
  )
    throw new SocialPostError("CHECKS_INCOMPLETE");
  if (command === "expire" && now < o.deadline)
    throw new SocialPostError("DEADLINE_NOT_REACHED");
  if (command === "complete" && now >= o.deadline)
    throw new SocialPostError("DEADLINE_EXCEEDED");
  for (const [id, state] of Object.entries(checks))
    if (state === "pending" || state === "running")
      checks[id] = command === "cancel" ? "cancelled" : "unavailable";
  return {
    ...o,
    version: o.version + 1,
    phase:
      command === "complete"
        ? "completed"
        : command === "cancel"
          ? "cancelled"
          : "expired",
    checks,
  };
}
export function commitCheck(
  o: Operation,
  revisionId: string,
  result: "valid" | "blocked" | "unavailable" | "stale",
  expectedVersion: number,
  lease: string,
  now: number,
): Operation {
  if (
    !active(o) ||
    !Number.isFinite(now) ||
    now >= o.deadline ||
    o.version !== expectedVersion ||
    o.lease !== lease ||
    !["pending", "running"].includes(o.checks[revisionId])
  )
    throw new SocialPostError("STALE_CHECK_RESULT");
  return {
    ...o,
    phase: "validating",
    version: o.version + 1,
    checks: { ...o.checks, [revisionId]: result },
  };
}

// Internal owner port. The actor is supplied by Identity, never serialized in
// the queue. Only an authenticated owner transaction can reconstruct the key.
type Scope = { actor: Actor; workspaceId: string };
type Request = Pick<ContextInput, "use" | "target"> & {
  operationId: string;
  purpose: Purpose;
  inputHash: string;
  contextId: string;
};
export type RequestKey = Scope & Request;
type Hold = { reservationId: string };
export interface SocialTextRunner {
  creative_text_runner(
    tx: AppTx,
    scope: Scope,
  ): Promise<readonly ContextInput["mode"][]>;
  admit(
    tx: AppTx,
    key: RequestKey,
    context: Context,
    hold: Hold,
  ): Promise<Operation>;
  lookup(tx: AppTx, key: RequestKey): Promise<Operation | null>;
}

type Model = ReturnType<typeof createSocialTextModel>;
type Work = SocialWork;
type Input = Context | PreparationInput;
type Examples = Omit<Example, "relevant">[];
type Source = {
  context: Input;
  live: LiveContext;
  work: Work;
  oldLive?: LiveContext;
  binding?: StoredBinding;
};
export interface SocialRetrievalStage {
  reserve(
    tx: AppTx,
    id: SocialOperationId,
    context: PreparationInput,
  ): Promise<string>;
  rank(
    tx: AppTx,
    id: SocialOperationId,
    context: PreparationInput,
    query: string,
    vector: number[],
    servedModelId: string,
  ): Promise<Examples>;
  recheck(
    tx: AppTx,
    id: SocialOperationId,
    context: PreparationInput,
    candidates: Examples,
  ): Promise<void>;
}
type Attempt = Operation["admitted"][number];
type Outcome = ModelOutcome<unknown> | { status: "known_not_submitted" };
type Shared = {
  db: Pick<AppDb, "transaction">;
  model: Model;
  pins?: SocialModelPins;
  authorize(tx: AppTx, id: SocialOperationId): Promise<Source>;
  now?: () => number;
};
type Reserve = {
  reserve(tx: AppTx, key: RequestKey, quoteId: string): Promise<Hold>;
};
type Lookup<K> = {
  lookup(tx: AppTx, key: K): Promise<(Hold & { state: string }) | null>;
};
// The pickup's interactive port still accepts a session-bound key. A durable
// worker may only use the stored locator, live owner authorization and receipts.
type Services = Shared &
  (
    | {
        receipts: Pick<
          ReturnType<typeof createSocialReceipts>,
          "recordAttempt" | "issue"
        >;
        billing: Reserve & Lookup<SocialOperationId>;
        retrieval?: SocialRetrievalStage;
        // A durable reconciler must commit via resolveLateSocialAttempt.
        // No raw provider result is accepted from this hook.
        reconcile?(id: SocialOperationId, version: number): Promise<void>;
      }
    | {
        receipts?: never;
        billing: Reserve & Lookup<RequestKey>;
        retrieval?: never;
        reconcile?(
          key: RequestKey,
          attempt: Attempt,
          lease: string,
        ): Promise<Outcome>;
      }
  );
type Validation = { signature: string; findings: Finding[] };
type Variant = Candidate & { revisionId: string; validation?: Validation };
type Result =
  | { variants: Variant[] }
  | { preparation: Preparation; candidates?: Examples }
  | { validation: Validation };
const jobs = pgTable("creative_social_text_operations", {
  workspaceId: uuid("workspace_id").notNull(),
  actorId: uuid("actor_id").notNull(),
  operationId: text("operation_id").notNull(),
  request: jsonb("request").$type<Request>().notNull(),
  reservationId: text("reservation_id").notNull(),
  setId: text("set_id"),
  state: jsonb("state").$type<Operation>().notNull(),
  leaseUntil: bigint("lease_until", { mode: "number" }),
  result: jsonb("result").$type<Result | Checkpoint>(),
  observations: jsonb("observations")
    .$type<
      Array<{ step: string; attempt: number; observation: ResponseObservation }>
    >()
    .notNull()
    .default([]),
});
type Job = typeof jobs.$inferSelect;

function requestOf(key: Request): Request {
  const { operationId, purpose, inputHash, contextId, use, target } = key;
  return { operationId, purpose, inputHash, contextId, use, target };
}

// Use the same server-built key for the quote, reservation and admission.
// The context signature covers the brief, subject, purpose grants, exact
// dependency revisions, mode, policy and model/stage-plan versions.
function signatureOf(input: Input) {
  if ("signature" in input) {
    assertContextIntegrity(input);
    return input.signature;
  }
  return hash(input);
}
function requestFor(
  id: SocialOperationId,
  context: Input,
  work: Work,
  manifest: ModelManifest,
  pins?: SocialModelPins,
): Request {
  const { operationId, workspaceId, actorId } = id;
  const { id: contextId, use, target } = context;
  const request = {
    operationId,
    purpose: work.purpose,
    contextId,
    use,
    target,
  };
  return {
    ...request,
    inputHash: hash({
      ...request,
      workspaceId,
      actorId,
      signature: signatureOf(context),
      work,
      // The signed policy names the hash format. Never attempt a second
      // comparison with the legacy manifest on verification failure.
      manifest: context.policyVersion.startsWith("v2@")
        ? socialModelIdentity(manifest, context.mode, pins)
        : manifest,
      plan: socialStageBudget(work.purpose, context.mode),
    }),
  };
}
export function socialTextKey(
  scope: Scope,
  operationId: string,
  context: Input,
  work: Work,
  manifest: ModelManifest,
  pins?: SocialModelPins,
): RequestKey {
  return {
    workspaceId: scope.workspaceId,
    actor: scope.actor,
    ...requestFor(
      {
        workspaceId: scope.workspaceId,
        actorId: scope.actor.userId,
        operationId,
      },
      context,
      work,
      manifest,
      pins,
    ),
  };
}
type Locator = SocialOperationId | RequestKey;
function locator(key: Locator): SocialOperationId {
  return {
    workspaceId: key.workspaceId,
    actorId: "actor" in key ? key.actor.userId : key.actorId,
    operationId: key.operationId,
  };
}
function identity(key: Locator) {
  const id = locator(key);
  return and(
    eq(jobs.workspaceId, id.workspaceId),
    eq(jobs.actorId, id.actorId),
    eq(jobs.operationId, id.operationId),
  );
}
async function read(tx: AppTx, key: Locator, lock = false) {
  const query = tx.select().from(jobs).where(identity(key));
  const [job] = await (lock ? query.for("update") : query);
  if (
    job &&
    "actor" in key &&
    canonical(job.request) !== canonical(requestOf(key))
  )
    throw new SocialPostError("IDEMPOTENCY_CONFLICT");
  return job;
}
function asConfirmed(input: Input) {
  if (!("signature" in input))
    throw new SocialPostError("CONTEXT_USE_MISMATCH");
  return input;
}
function examples(input: Input): Examples {
  return "candidates" in input
    ? [...input.candidates]
    : input.examples.map(({ relevant: _relevant, ...example }) => example);
}
// 0060 requires a preparation key even between the embedding and checker.
// Null is internal checkpoint state and is never returned to a caller.
type Checkpoint = { preparation: null; candidates: Examples };
async function safe<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof SocialPostError) throw error;
    throw new SocialPostError("TEXT_RUNNER_UNAVAILABLE", 503);
  }
}

function generating(purpose: Purpose) {
  return purpose === "full" || purpose === "refine";
}
function nextStep(
  state: Operation,
  source: Source,
  result: Result | Checkpoint | null,
) {
  if (state.phase === "validating") {
    const ids = Object.keys(state.checks);
    const revisionId =
      ids.find((id) => state.checks[id] === "running") ??
      ids.find((id) => state.checks[id] === "pending");
    const body =
      source.work.purpose === "validate"
        ? source.work.text
        : result && "variants" in result
          ? result.variants.find((v) => v.revisionId === revisionId)?.text
          : undefined;
    if (!revisionId || body === undefined)
      throw new SocialPostError("INVALID_STAGE");
    return {
      kind: "checker" as const,
      step: `checker:${revisionId}`,
      revisionId,
      body,
    };
  }
  if (
    state.purpose === "prepare" &&
    source.context.mode === "rag" &&
    "candidates" in source.context &&
    !result
  )
    return { kind: "embedding" as const, step: "embedding:query" };
  return generating(state.purpose)
    ? { kind: "generator" as const, step: `generator:${state.purpose}` }
    : { kind: "checker" as const, step: "checker:prepare" };
}
type Step = ReturnType<typeof nextStep>;

function checked(
  state: Operation,
  id: string,
  status: "blocked" | "valid" | "unavailable",
  now: number,
) {
  const next = commitCheck(state, id, status, state.version, state.lease, now);
  return Object.values(next.checks).includes("pending")
    ? next
    : terminate(next, "complete", next.version, now);
}

function attachValidation(
  job: Job,
  context: Context,
  step: Extract<Step, { revisionId: string }>,
  findings: Finding[],
) {
  const validation = {
    signature: validationSignature(
      context,
      step.body,
      context.modelManifestVersion,
    ),
    findings,
  };
  if (job.state.purpose === "validate") job.result = { validation };
  else if (job.result && "variants" in job.result) {
    job.result.variants = job.result.variants.map((v) =>
      v.revisionId === step.revisionId ? { ...v, validation } : v,
    );
  } else throw new SocialPostError("INVALID_STAGE");
}

function applyOutcome(
  job: Job,
  source: Source,
  step: Step,
  outcome: Outcome,
  now: number,
): Operation {
  const { context, work } = source;
  const current = job.state;
  const attempt = current.admitted.at(-1);
  if (!attempt || attempt.step !== step.step)
    throw new SocialPostError("STALE_ATTEMPT_RESULT");
  let negativePreparation = false;
  let status: AttemptOutcome =
    outcome.status === "invalid_response"
      ? "known_invalid_response"
      : outcome.status;
  if ("observation" in outcome)
    job.observations.push({
      step: attempt.step,
      attempt: attempt.attempt,
      observation: outcome.observation,
    });
  if (outcome.status === "response") {
    // Reconciliation is subject to the very same structural checks as dispatch.
    try {
      if (step.kind === "generator") {
        const candidates = validateCandidates(
          outcome.value,
          asConfirmed(context),
          work.purpose === "refine" ? work.refinement.slot : undefined,
        );
        job.result = {
          variants: candidates.map((v) => ({ ...v, revisionId: randomUUID() })),
        };
      } else if (step.revisionId) {
        const findings = modelFindings(
          asConfirmed(context),
          step.body,
          validationSchema.parse(outcome.value),
        );
        attachValidation(job, asConfirmed(context), step, findings);
      } else {
        const preparation = preparationSchema.parse(outcome.value);
        // Use the same relevance and diversity rules as preview. A valid
        // negative decision is distinct from an invalid checker response.
        try {
          reviewedExamples(preparation, examples(context), context);
        } catch (error) {
          if (
            !(
              error instanceof SocialPostError &&
              [
                "CONTEXT_CONFLICT",
                "RECOVERY_SCOPE_MISMATCH",
                "INSUFFICIENT_EXAMPLES",
              ].includes(error.code)
            )
          )
            throw error;
          negativePreparation = true;
        }
        job.result =
          "candidates" in context
            ? { preparation, candidates: examples(context) }
            : { preparation };
      }
    } catch (error) {
      // A local fault cannot establish that another submission is safe.
      if (
        !(error instanceof ZodError) &&
        !(error instanceof SocialPostError && error.status === 422)
      )
        throw error;
      status = "known_invalid_response";
    }
  }
  const state = recordAttemptOutcome(current, {
    step: attempt.step,
    attempt: attempt.attempt,
    outcome: status,
    expectedVersion: current.version,
    lease: current.lease,
  });
  if (status === "provider_unknown")
    return { ...state, phase: "reconciliation_pending" };
  if (status !== "response") {
    const exhausted =
      step.kind === "embedding" ||
      state.admitted.some(
        (a) => a.recovery && a.step.startsWith(`${step.kind}:`),
      );
    if (!exhausted)
      return step.revisionId
        ? {
            ...state,
            checks: { ...state.checks, [step.revisionId]: "pending" },
          }
        : state;
    const exhaustedState = evidence(state, step.step, "recovery_exhausted");
    if (step.revisionId && work.purpose !== "validate")
      return checked(exhaustedState, step.revisionId, "unavailable", now);
    return {
      ...exhaustedState,
      phase: "failed",
      checks: step.revisionId ? { [step.revisionId]: "unavailable" } : {},
    };
  }
  const result = job.result;
  if (!result) throw new SocialPostError("INVALID_OUTPUT_PUBLICATION");
  if ("preparation" in result)
    return terminate(
      negativePreparation
        ? evidence(state, step.step, "negative_preparation")
        : state,
      "complete",
      state.version,
      now,
    );
  if ("variants" in result && step.kind === "generator")
    return publishGenerated(
      state,
      result.variants.map((v) => v.revisionId),
      state.version,
      state.lease,
      now,
    );
  const validation =
    "validation" in result
      ? result.validation
      : result.variants.find((v) => v.revisionId === step.revisionId)
          ?.validation;
  if (!validation || !step.revisionId)
    throw new SocialPostError("INVALID_STAGE");
  return checked(
    state,
    step.revisionId,
    validation.findings.length ? "blocked" : "valid",
    now,
  );
}

async function dispatch(
  model: Model,
  source: Source,
  step: Step,
  signal: AbortSignal,
  query?: string,
): Promise<Outcome> {
  const { context, work } = source;
  if (step.kind === "embedding")
    return model.embedQuery(query ?? "", "allowed", signal);
  if (step.kind === "generator")
    return model.generate(
      asConfirmed(context),
      work.purpose === "refine" ? work.refinement : undefined,
      signal,
    );
  if (step.revisionId)
    return model.validate(asConfirmed(context), step.body, "allowed", signal);
  return model.prepare(preparationInput(context), signal);
}

function preparationInput(context: Input) {
  return {
    brief: context.brief,
    briefProcessing: context.briefProcessing,
    facts: context.facts,
    rules: context.rules,
    examples: examples(context),
  };
}

// Check all known inputs before reserving. RAG candidates and generated bodies
// are checked again once available, before recording the next submission intent.
function preflightInput(model: Model, { context, work }: Source) {
  switch (work.purpose) {
    case "full":
    case "refine":
      model.preflight.generate(
        asConfirmed(context),
        work.purpose === "refine" ? work.refinement : undefined,
      );
      return;
    case "validate": {
      const confirmed = asConfirmed(context);
      if (!localChecks(confirmed, work.text).length)
        model.preflight.validate(confirmed, work.text, work.processing);
      return;
    }
    default:
      model.preflight.prepare(preparationInput(context));
  }
}

function uncertain(state: Operation): Operation {
  return {
    ...state,
    phase: "reconciliation_pending",
    version: state.version + 1,
    admitted: state.admitted.map((a) =>
      a.outcome === "submission_intent"
        ? { ...a, outcome: "provider_unknown" }
        : a,
    ),
  };
}
function stop(state: Operation, command: "expire" | "cancel", now: number) {
  const fenced = state.admitted.some((a) => a.outcome === "submission_intent")
    ? uncertain(state)
    : state;
  return terminate(fenced, command, fenced.version, now);
}

// Persist the set and all checks together. Intermediate candidates remain in
// the private 0060 checkpoint until the last check commits.
async function publish(tx: AppTx, job: Job, source: Source, state: Operation) {
  const { work } = source;
  const { workspaceId, actorId, result } = job;
  if (!result || "preparation" in result) return;
  const context = asConfirmed(source.context);
  const checkerPolicy = context.modelManifestVersion;
  async function saveValidation(
    revisionId: string,
    text: string,
    record?: Validation,
  ) {
    const check = state.checks[revisionId];
    if (
      !["valid", "blocked", "unavailable"].includes(check) ||
      (!record && check !== "unavailable")
    )
      throw new SocialPostError("CHECKS_INCOMPLETE");
    await tx.insert(socialValidations).values({
      workspaceId,
      revisionId,
      validationId: randomUUID(),
      contextSignature: context.signature,
      checkerPolicy,
      state: check,
      signature:
        record?.signature ?? validationSignature(context, text, checkerPolicy),
      findings: record?.findings ?? [],
    });
  }
  if ("validation" in result) {
    if (work.purpose !== "validate") throw new SocialPostError("INVALID_STAGE");
    return saveValidation(work.revisionId, work.text, result.validation);
  }
  if (work.purpose !== "full" && work.purpose !== "refine")
    throw new SocialPostError("INVALID_STAGE");
  const rows = result.variants.map(
    (v): Revision => ({
      workspaceId,
      setId: work.setId,
      id: v.revisionId,
      variantId:
        work.purpose === "refine" ? work.variantId : `${work.setId}:${v.slot}`,
      parentId: work.purpose === "refine" ? work.revisionId : null,
      origin: "generated",
      context,
      body: v.text,
    }),
  );
  if (work.purpose === "full") await saveGeneratedSet(tx, actorId, rows);
  else {
    const { selection } = await loadRevision(
      tx,
      workspaceId,
      work.revisionId,
      true,
    );
    const next =
      selection.revisionId === work.revisionId
        ? {
            ...selection,
            version: selection.version + 1,
            revisionId: rows[0].id,
          }
        : selection;
    await appendRevision(tx, actorId, rows[0], next, selection.version);
  }
  for (const v of result.variants)
    await saveValidation(v.revisionId, v.text, v.validation);
}

function interactive(key: Locator) {
  if (!("actor" in key)) throw new SocialPostError("FORBIDDEN", 403);
  return key;
}
function sameOperation(
  id: SocialOperationId,
  source: Source,
  request: Request,
  hold?: string,
) {
  const binding = source.binding;
  if (
    !binding ||
    binding.workspaceId !== id.workspaceId ||
    binding.actorId !== id.actorId ||
    binding.operationId !== id.operationId ||
    binding.policyVersion !== source.context.policyVersion ||
    canonical(requestOf(binding)) !== canonical(request) ||
    (hold !== undefined && binding.reservationId !== hold)
  )
    throw new SocialPostError("IDEMPOTENCY_CONFLICT");
  return binding;
}

export type SocialLateChallenge = Readonly<
  SocialLateEvidenceLocator & {
    settlementPolicyVersion: string;
    step: string;
    attempt: number;
    requestedModelId: string;
  }
>;
type LateOutcome =
  | { status: "known_not_submitted" }
  | {
      status: "response" | "invalid_response";
      observation: ResponseObservation;
    };

function lateState(
  state: Operation,
  last: Attempt,
  status: LateOutcome["status"],
  now: number,
): Operation {
  const checks = { ...state.checks };
  for (const [id, value] of Object.entries(checks))
    if (value === "pending" || value === "running") checks[id] = "unavailable";
  return {
    ...evidence(state, last.step, "late_evidence"),
    checks,
    version: state.version + 1,
    phase: active(state)
      ? now >= state.deadline
        ? "expired"
        : "failed"
      : state.phase,
    admitted: state.admitted.map((a) =>
      a === last
        ? {
            ...a,
            outcome:
              status === "invalid_response" ? "known_invalid_response" : status,
          }
        : a,
    ),
  };
}

const providerId = z.string().regex(/^[\w.:/-]{1,200}$/);
const lateOutcome = z.union([
  z.strictObject({ status: z.literal("known_not_submitted") }),
  z.strictObject({
    status: z.enum(["response", "invalid_response"]),
    observation: z.strictObject({
      modelId: providerId,
      servedModelId: providerId,
      responseId: providerId,
      inputTokens: z.int32().nonnegative().nullable(),
      outputTokens: z.int32().nonnegative().nullable(),
    }),
  }),
]);

// Internal service port for historical settlement. The trusted verifier must
// independently authenticate a durable provider record, including its binding.
// Never pass request bodies, generated content or live model calls here. A null
// proof leaves the hold pending. Settle the returned receipt in this same
// transaction and abort on any error so the proof and ledger cannot diverge.
export async function resolveLateSocialAttempt(
  tx: AppTx,
  service: ServiceCapability,
  input: SocialSettlementLocator,
  receipts: Pick<
    ReturnType<typeof createSocialReceipts>,
    "lockEvidence" | "recordAttempt" | "issue"
  >,
  verify: (
    tx: AppTx,
    challenge: SocialLateChallenge,
  ) => Promise<{ binding: SocialLateChallenge; outcome: LateOutcome } | null>,
): Promise<SocialDeliveryReceipt | null> {
  const scope = await requireSocialReconciliationInTransaction(
    tx,
    service,
    input,
  );
  const receipt = await receipts.lockEvidence(tx, scope);
  const attemptId = receipt.attemptIds.at(-1);
  if (receipt.outcome !== "unknown" || !attemptId)
    throw new SocialPostError("SOCIAL_EVIDENCE_INVALID");
  const [job] = await tx
    .select({
      state: jobs.state,
      observations: jobs.observations,
      requestedModelId: attempts.requestedModelId,
    })
    .from(jobs)
    .innerJoin(
      attempts,
      and(
        eq(attempts.workspaceId, jobs.workspaceId),
        eq(attempts.actorId, jobs.actorId),
        eq(attempts.operationId, jobs.operationId),
        eq(attempts.reservationId, jobs.reservationId),
        eq(attempts.attemptId, attemptId),
        eq(attempts.outcome, "provider_unknown"),
      ),
    )
    .where(and(identity(scope), eq(jobs.reservationId, scope.reservationId)))
    .for("update", { of: jobs });
  const last = job?.state.admitted.at(-1);
  if (
    !job ||
    !last ||
    last.outcome !== "provider_unknown" ||
    job.state.version !== receipt.operationVersion ||
    !["reconciliation_pending", "cancelled", "expired"].includes(
      job.state.phase,
    )
  )
    throw new SocialPostError("SOCIAL_EVIDENCE_INVALID");
  const { state, observations, requestedModelId } = job;
  const { step, attempt } = last;
  const challenge: SocialLateChallenge = Object.freeze({
    ...locator(scope),
    reservationId: scope.reservationId,
    evidenceId: scope.evidenceId,
    requestHash: receipt.requestHash,
    inputHash: receipt.inputHash,
    settlementPolicyVersion: receipt.settlementPolicyVersion,
    operationVersion: state.version,
    lease: state.lease,
    attemptId,
    step,
    attempt,
    requestedModelId,
  });
  const proof = await verify(tx, challenge);
  if (proof === null) return null;
  const parsed = lateOutcome.safeParse(proof.outcome);
  if (
    !parsed.success ||
    !proof.binding ||
    canonical(proof.binding) !== canonical(challenge)
  )
    throw new SocialPostError("SOCIAL_EVIDENCE_INVALID");
  const outcome = parsed.data;
  const entry =
    "observation" in outcome
      ? { step, attempt, observation: outcome.observation }
      : { step, attempt };
  if (entry.observation) {
    if (
      entry.observation.modelId !== requestedModelId ||
      observations.some(
        (o) => o.observation.responseId === entry.observation?.responseId,
      )
    )
      throw new SocialPostError("SOCIAL_EVIDENCE_INVALID");
    observations.push({ step, attempt, observation: entry.observation });
  }
  const next = lateState(state, last, outcome.status, Date.now());
  const [updated] = await tx
    .update(jobs)
    .set({ state: next, observations, leaseUntil: null })
    .where(
      and(
        identity(scope),
        eq(jobs.reservationId, scope.reservationId),
        sql`${jobs.state}->>'version' = ${String(state.version)}`,
        sql`${jobs.state}->>'lease' = ${state.lease}`,
      ),
    )
    .returning({ version: sql`${jobs.state}->>'version'` });
  if (!updated) throw new SocialPostError("STALE_OPERATION");
  // Revalidate the observation (including the served model) against the
  // original receipt policy before writing a new version of that same attempt.
  await receipts.recordAttempt(tx, scope, next.version, entry);
  return receipts.issue(tx, scope, next.version);
}

async function saveOperation(
  tx: AppTx,
  job: Job,
  state: Operation,
  receipts: Services["receipts"],
  leaseUntil: number | null = null,
  source?: Source,
) {
  const id = locator(job);
  const prior = job.state;
  if (receipts && state.phase === "completed") {
    if (!source) throw new SocialPostError("INVALID_OUTPUT_PUBLICATION");
    await publish(tx, job, source, state);
  }
  const [updated] = await tx
    .update(jobs)
    .set({
      state,
      leaseUntil,
      result: job.result,
      observations: job.observations,
    })
    .where(
      and(
        identity(id),
        sql`${jobs.state}->>'version' = ${String(prior.version)}`,
        sql`${jobs.state}->>'lease' = ${prior.lease}`,
      ),
    )
    .returning({ state: jobs.state });
  if (!updated) throw new SocialPostError("STALE_OPERATION");
  if (receipts) {
    const current = state.admitted.at(-1);
    if (
      current &&
      canonical(current) !== canonical(prior.admitted.at(-1) ?? null)
    ) {
      const { step, attempt } = current;
      const entry = job.observations.find(
        (item) => item.step === step && item.attempt === attempt,
      );
      await receipts.recordAttempt(
        tx,
        id,
        state.version,
        entry ?? { step, attempt },
      );
    }
    if (!active(state) || state.phase === "reconciliation_pending")
      await receipts.issue(tx, id, state.version);
  }
  return state;
}

// Historical recovery only transitions due work. It has no dispatch or
// reservation dependencies and persists through the same receipt fence.
export async function advanceSocialWatchdog(
  tx: AppTx,
  service: ServiceCapability,
  id: SocialOperationId,
  expectedVersion: number,
  receipts: NonNullable<Services["receipts"]>,
) {
  assertServiceCapability(service, "creative.jobs.run");
  const job = await read(tx, id, true);
  if (!job || job.state.version !== expectedVersion)
    throw new SocialPostError("STALE_OPERATION");
  const now = Date.now();
  const { state, leaseUntil } = job;
  if (active(state)) {
    if (now >= state.deadline)
      return saveOperation(tx, job, stop(state, "expire", now), receipts);
    if (
      state.phase !== "reconciliation_pending" &&
      leaseUntil !== null &&
      now >= leaseUntil
    )
      return saveOperation(tx, job, uncertain(state), receipts);
  }
  return state;
}

// Advance a single stage per invocation. The caller supplies a top-level
// transaction factory so the intent transaction ends before dispatch.
export function createSocialTextRunner(services: Services) {
  const { db, model, receipts } = services;
  function clock() {
    const now = (services.now ?? Date.now)();
    if (!Number.isSafeInteger(now))
      throw new SocialPostError("INVALID_CLOCK", 500);
    return now;
  }
  async function load(
    tx: AppTx,
    key: Locator,
    request: Request,
    first: boolean,
    job?: Job,
  ) {
    const id = locator(key);
    if (!receipts) {
      const session = interactive(key);
      await requireWorkspaceInTransaction(tx, session.actor, id.workspaceId);
    }
    const source = await services.authorize(tx, id);
    if (receipts) sameOperation(id, source, request, job?.reservationId);
    else if (source.binding)
      throw new SocialPostError("SOCIAL_EVIDENCE_INVALID");
    const { context, live, work } = source;
    const preparing =
      work.purpose === "prepare" || work.purpose === "recovery_prepare";
    if (
      work.purpose !== request.purpose ||
      context.id !== request.contextId ||
      context.brief.workspaceId !== id.workspaceId ||
      (receipts && preparing !== "candidates" in context) ||
      request.use !== context.use ||
      canonical(request.target) !== canonical(context.target) ||
      (work.purpose !== "validate" &&
        (work.purpose === "recovery_prepare") !==
          (context.use === "revision_recovery"))
    )
      throw new SocialPostError("CONTEXT_USE_MISMATCH");
    if (
      (work.purpose === "validate" && work.processing !== "allowed") ||
      (work.purpose === "refine" && work.refinement.processing !== "allowed")
    )
      throw new SocialPostError("PROCESSING_NOT_PERMITTED", 422);
    if (
      !model.available(context.brief.platform, context.mode) ||
      context.modelManifestVersion !== model.manifest.version ||
      context.stagePlanVersion !== "social-text-v1"
    )
      throw new SocialPostError("MODEL_POLICY_UNAVAILABLE", 503);
    if ("signature" in context) {
      if (work.purpose === "recovery_prepare") {
        if (!source.oldLive) throw new SocialPostError("SOURCE_QUARANTINED");
        assertRecoveryTarget(
          work.current,
          work.selection,
          context,
          source.oldLive,
        );
      }
      assertLive(context, live, clock(), first && generating(work.purpose));
    }
    if (
      canonical(
        requestFor(id, context, work, model.manifest, services.pins),
      ) !== canonical(request)
    )
      throw new SocialPostError("IDEMPOTENCY_CONFLICT");
    if (
      "candidates" in context &&
      context.mode === "rag" &&
      work.purpose === "prepare"
    ) {
      const stage = services.retrieval;
      if (!stage || context.candidates.length)
        throw new SocialPostError("RETRIEVAL_UNAVAILABLE", 503);
      if (
        job?.result &&
        job.state.phase !== "completed" &&
        "preparation" in job.result &&
        job.result.candidates
      ) {
        const { candidates } = job.result;
        await stage.recheck(tx, id, context, candidates);
        return { ...source, context: { ...context, candidates } };
      }
    }
    return source;
  }
  async function held(tx: AppTx, key: Locator, reservationId: string) {
    const hold = services.receipts
      ? await services.billing.lookup(tx, locator(key))
      : await services.billing.lookup(tx, interactive(key));
    if (hold?.state !== "held" || hold.reservationId !== reservationId)
      throw new SocialPostError("RESERVATION_REQUIRED");
  }

  // The new caller has already authorized the set. An expired lock may
  // belong to a former member. Close it through the normal receipt fence,
  // without authorizing a new dispatch or returning the old job's data.
  async function expireDraftLock(
    tx: AppTx,
    workspaceId: string,
    setId: string,
  ) {
    const [prior] = await tx
      .select()
      .from(jobs)
      .where(
        and(
          eq(jobs.workspaceId, workspaceId),
          eq(jobs.setId, setId),
          sql`${jobs.state}->>'phase' in ('queued','generating','validating','reconciliation_pending')`,
        ),
      )
      .for("update");
    if (!prior) return;
    const now = clock();
    if (now < prior.state.deadline)
      throw new SocialPostError("OPERATION_CONFLICT");
    await save(tx, prior, stop(prior.state, "expire", now));
  }

  async function enqueue(
    tx: AppTx,
    key: RequestKey,
    context: Input,
    funding: Hold | string,
  ) {
    const existing = await read(tx, key);
    const source = await load(tx, key, requestOf(key), !existing);
    const { work } = source;
    if (
      signatureOf(context) !== signatureOf(source.context) ||
      (existing &&
        typeof funding !== "string" &&
        existing.reservationId !== funding.reservationId) ||
      (source.binding &&
        typeof funding === "string" &&
        source.binding.quoteId !== funding)
    )
      throw new SocialPostError("IDEMPOTENCY_CONFLICT");
    if (existing) return existing.state;
    preflightInput(model, source);
    const id = locator(key);
    const setId =
      "setId" in work
        ? work.setId
        : work.purpose === "recovery_prepare"
          ? work.current.setId
          : receipts && work.purpose === "validate"
            ? (await loadRevision(tx, id.workspaceId, work.revisionId, true))
                .revision.setId
            : null;
    if (setId !== null) await expireDraftLock(tx, id.workspaceId, setId);
    const hold =
      typeof funding === "string"
        ? await services.billing.reserve(tx, key, funding)
        : funding;
    await held(tx, key, hold.reservationId);
    const deadline = Math.min(
      clock() + 600000,
      generating(work.purpose)
        ? Date.parse(asConfirmed(context).generationAdmissionUntil ?? "")
        : Infinity,
    );
    const state: Operation = {
      id: key.operationId,
      purpose: key.purpose,
      phase: "queued",
      version: 1,
      deadline,
      lease: "",
      checks: {},
      admitted: [],
    };
    if (receipts) await attachReservation(tx, id, hold.reservationId);
    const [inserted] = await tx
      .insert(jobs)
      .values({
        ...id,
        request: requestOf(key),
        reservationId: hold.reservationId,
        setId,
        state,
      })
      .onConflictDoNothing()
      .returning({ state: jobs.state });
    if (!inserted) throw new SocialPostError("OPERATION_CONFLICT");
    return inserted.state;
  }

  function save(
    tx: AppTx,
    job: Job,
    state: Operation,
    leaseUntil: number | null = null,
    source?: Source,
  ) {
    return saveOperation(tx, job, state, receipts, leaseUntil, source);
  }

  async function claim(tx: AppTx, key: Locator) {
    if (!receipts)
      await requireWorkspaceInTransaction(
        tx,
        interactive(key).actor,
        key.workspaceId,
      );
    const job = await read(tx, key);
    if (!job) throw new SocialPostError("NOT_FOUND", 404);
    const current = job.state;
    if (!active(current)) return { state: current };
    if (clock() >= current.deadline)
      return { state: await save(tx, job, stop(current, "expire", clock())) };
    if (job.leaseUntil !== null) {
      if (clock() < job.leaseUntil) return { state: current };
      return { state: await save(tx, job, uncertain(current)) };
    }
    if (current.phase === "reconciliation_pending") return { state: current };
    const first = current.phase === "queued";
    const source = await load(tx, key, job.request, first, job);
    const [locked] = await tx
      .select({ state: jobs.state })
      .from(jobs)
      .where(identity(key))
      .for("update", { skipLocked: true });
    if (!locked || locked.state.version !== current.version)
      return { state: locked?.state ?? current };
    const now = clock();
    if (now >= current.deadline)
      return { state: await save(tx, job, stop(current, "expire", now)) };
    const state: Operation = first
      ? {
          ...current,
          deadline:
            now +
            socialStageBudget(current.purpose, source.context.mode)
              .deadlineSeconds *
              1000,
          phase:
            source.work.purpose === "validate" ? "validating" : "generating",
          checks:
            source.work.purpose === "validate"
              ? { [source.work.revisionId]: "pending" }
              : {},
        }
      : current;
    const step = nextStep(state, source, job.result);
    if (step.revisionId) {
      const context = asConfirmed(source.context);
      const findings = localChecks(context, step.body);
      if (findings.length) {
        await held(tx, key, job.reservationId);
        attachValidation(job, context, step, findings);
        return {
          state: await save(
            tx,
            job,
            checked(
              evidence(state, step.step, "local_block"),
              step.revisionId,
              "blocked",
              now,
            ),
            null,
            source,
          ),
        };
      }
    }
    try {
      if (step.revisionId)
        model.preflight.validate(
          asConfirmed(source.context),
          step.body,
          "allowed",
        );
      else if (step.kind !== "embedding") preflightInput(model, source);
    } catch (error) {
      if (!(error instanceof SocialPostError && error.status === 422))
        throw error;
      await held(tx, key, job.reservationId);
      const skipped = evidence(state, step.step, "local_preflight_failure");
      if (step.revisionId && generating(state.purpose)) {
        return {
          state: await save(
            tx,
            job,
            checked(skipped, step.revisionId, "unavailable", now),
            null,
            source,
          ),
        };
      }
      return {
        state: await save(tx, job, {
          ...skipped,
          version: state.version + 1,
          phase: "failed",
          checks: step.revisionId ? { [step.revisionId]: "unavailable" } : {},
        }),
      };
    }
    const [capacity] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(jobs)
      .where(
        and(eq(jobs.workspaceId, key.workspaceId), gt(jobs.leaseUntil, now)),
      );
    if (capacity.count >= 2) return { state: current };
    let query: string | undefined;
    if (step.kind === "embedding") {
      const { retrieval } = services;
      const { context } = source;
      if (!retrieval || !("candidates" in context))
        throw new SocialPostError("RETRIEVAL_UNAVAILABLE", 503);
      try {
        // Roll back any Dataset allowance change before committing a
        // terminal no-call receipt in the outer transaction.
        query = await tx.transaction((sp) =>
          retrieval.reserve(sp, locator(key), context),
        );
      } catch (error) {
        if (
          !first ||
          state.admitted.length !== 0 ||
          !(error instanceof SocialPostError) ||
          error.status !== 422 ||
          (error.code !== "CONTEXT_TOO_LARGE" &&
            error.code !== "INSUFFICIENT_EXAMPLES")
        )
          throw error;
        await held(tx, key, job.reservationId);
        return {
          state: await save(tx, job, {
            ...evidence(state, step.step, "local_preflight_failure"),
            version: state.version + 1,
            phase: "failed",
          }),
        };
      }
      if (!query.trim() || Array.from(query).length > 2000)
        throw new SocialPostError("INVALID_QUERY", 422);
    }
    await held(tx, key, job.reservationId);
    if (clock() >= current.deadline)
      throw new SocialPostError("DEADLINE_EXCEEDED");
    const recovery = state.admitted.some((a) => a.step === step.step);
    const claimed = admitStep(state, {
      expectedVersion: state.version,
      lease: state.lease,
      step: step.step,
      kind: step.kind,
      recovery,
      safeToRetry: recovery,
      now: clock(),
    });
    if (step.revisionId)
      claimed.checks = { ...claimed.checks, [step.revisionId]: "running" };
    claimed.lease = randomUUID();
    const leaseUntil = Math.min(now + 90000, claimed.deadline);
    await save(tx, job, claimed, leaseUntil);
    return { state: claimed, dispatch: { source, step, leaseUntil, query } };
  }
  // Invalid provider identity (including an omitted response ID) cannot prove
  // either delivery or safe recovery. Keep that submission fenced.
  function verified(job: Job, outcome: Outcome): Outcome {
    if (!receipts || !("observation" in outcome)) return outcome;
    const { manifest: m } = model;
    const kind = job.state.admitted.at(-1)?.step.split(":")[0];
    const [requested, served] =
      kind === "generator"
        ? [m.generationId, m.generationServedId]
        : kind === "checker"
          ? [m.checkerId, m.checkerServedId]
          : [m.embeddingId, m.embeddingServedId];
    const o = outcome.observation;
    if (
      !requested ||
      !served ||
      o.modelId !== requested ||
      o.servedModelId !== served ||
      !o.responseId ||
      !/^[\w.:/-]{1,200}$/.test(o.responseId) ||
      job.observations.some(
        (item) => item.observation.responseId === o.responseId,
      )
    )
      return { status: "provider_unknown" };
    return outcome;
  }

  // Late observations can settle the original attempt. They carry no right
  // to publish content or start the next stage of a pending reservation.
  async function late(
    tx: AppTx,
    job: Job,
    expected: Operation,
    outcome: Outcome,
  ) {
    const state = job.state;
    const last = state.admitted.at(-1);
    const sent = expected.admitted.at(-1);
    if (
      !receipts ||
      !last ||
      sent?.step !== last.step ||
      sent.attempt !== last.attempt ||
      expected.lease !== state.lease ||
      !["provider_unknown", "submission_intent"].includes(last.outcome) ||
      outcome.status === "provider_unknown"
    )
      return state;
    if ("observation" in outcome)
      job.observations.push({
        step: last.step,
        attempt: last.attempt,
        observation: outcome.observation,
      });
    return save(tx, job, lateState(state, last, outcome.status, clock()));
  }
  async function finish(
    key: Locator,
    expected: Operation,
    raw: Outcome,
    query?: string,
  ) {
    return db.transaction(async (tx) => {
      if (!receipts)
        await requireWorkspaceInTransaction(
          tx,
          interactive(key).actor,
          key.workspaceId,
        );
      const job = await read(tx, key);
      if (!job) throw new SocialPostError("NOT_FOUND", 404);
      const state = job.state;
      const outcome = verified(job, raw);
      const recovering = state.phase === "reconciliation_pending";
      if (
        !active(state) ||
        state.version !== expected.version ||
        state.lease !== expected.lease ||
        (receipts && recovering)
      )
        return late(tx, job, expected, outcome);
      if (
        !recovering &&
        (outcome.status === "provider_unknown" ||
          clock() >= (job.leaseUntil ?? 0))
      ) {
        if (receipts && outcome.status !== "provider_unknown")
          return late(tx, job, expected, outcome);
        return save(
          tx,
          job,
          clock() >= state.deadline
            ? stop(state, "expire", clock())
            : uncertain(state),
        );
      }
      const source = await load(tx, key, job.request, false, job);
      const locked = await read(tx, key, true);
      if (!locked) throw new SocialPostError("NOT_FOUND", 404);
      if (locked.state.version !== state.version)
        return late(tx, locked, expected, outcome);
      if (recovering) {
        job.state = {
          ...state,
          phase: Object.keys(state.checks).length ? "validating" : "generating",
          admitted: state.admitted.map((a) =>
            a.outcome === "provider_unknown"
              ? { ...a, outcome: "submission_intent" }
              : a,
          ),
        };
      }
      const step = nextStep(job.state, source, job.result);
      const embedding =
        step.kind === "embedding" && outcome.status === "response";
      let candidates: Examples | undefined;
      let failure: StageEvidence = "retrieval_unavailable";
      if (embedding) {
        if (
          !services.retrieval ||
          !query ||
          !("candidates" in source.context) ||
          !outcome.observation.servedModelId
        )
          throw new SocialPostError("RETRIEVAL_UNAVAILABLE", 503);
        const vector = outcome.value;
        if (
          Array.isArray(vector) &&
          vector.length === model.manifest.dimensions &&
          vector.every(Number.isFinite) &&
          vector.some((n) => n !== 0)
        ) {
          try {
            candidates = await services.retrieval.rank(
              tx,
              locator(key),
              source.context,
              query,
              vector,
              outcome.observation.servedModelId,
            );
            if (candidates.length < 2) failure = "insufficient_examples";
          } catch (error) {
            if (!(error instanceof SocialPostError)) throw error;
            if (error.code === "INSUFFICIENT_EXAMPLES")
              failure = "insufficient_examples";
            if (error.code === "CONTEXT_TOO_LARGE")
              failure = "context_too_large";
          }
        } else failure = "recovery_exhausted";
      }
      if (receipts) await held(tx, key, job.reservationId);
      const now = clock();
      if (
        now >= state.deadline ||
        (!recovering && now >= (job.leaseUntil ?? 0))
      ) {
        if (receipts) return late(tx, job, expected, outcome);
        return save(
          tx,
          job,
          now >= state.deadline ? stop(state, "expire", now) : uncertain(state),
        );
      }
      if (embedding) {
        const last = state.admitted.at(-1);
        if (!last) throw new SocialPostError("STALE_ATTEMPT_RESULT");
        job.observations.push({
          step: last.step,
          attempt: last.attempt,
          observation: outcome.observation,
        });
        const next = recordAttemptOutcome(state, {
          ...last,
          outcome:
            failure === "recovery_exhausted"
              ? "known_invalid_response"
              : "response",
          expectedVersion: state.version,
          lease: state.lease,
        });
        if (!candidates || candidates.length < 2 || candidates.length > 10)
          return save(tx, job, {
            ...evidence(next, step.step, failure),
            phase: "failed",
          });
        job.result = { preparation: null, candidates };
        return save(tx, job, next);
      }
      const next = applyOutcome(job, source, step, outcome, now);
      return save(tx, job, next, null, source);
    });
  }
  const port: SocialTextRunner = {
    creative_text_runner: (tx, scope) =>
      safe(async () => {
        if (!model.available()) return [];
        await tx
          .select()
          .from(jobs)
          .where(
            and(
              eq(jobs.workspaceId, scope.workspaceId),
              eq(jobs.actorId, scope.actor.userId),
            ),
          )
          .limit(0);
        return !receipts || services.retrieval
          ? (["brand_only", "rag"] as const)
          : (["brand_only"] as const);
      }),
    admit: (tx, key, context, hold) =>
      safe(() => enqueue(tx, key, context, hold)),
    lookup: (tx, key) => safe(async () => (await read(tx, key))?.state ?? null),
  };
  return {
    ...port,
    enqueue: (tx: AppTx, key: RequestKey, context: Input, quoteId: string) =>
      safe(() => enqueue(tx, key, context, quoteId)),
    pending: (tx: AppTx, scope: Scope) =>
      safe(async () => {
        const rows = await tx
          .select({ request: jobs.request })
          .from(jobs)
          .where(
            and(
              eq(jobs.workspaceId, scope.workspaceId),
              eq(jobs.actorId, scope.actor.userId),
              sql`${jobs.state}->>'phase' in ('queued','generating','validating','reconciliation_pending')`,
            ),
          );
        return rows.map((row) => ({ ...scope, ...row.request }));
      }),
    result: (tx: AppTx, key: RequestKey) =>
      safe(async (): Promise<Result | null> => {
        const job = await read(tx, key);
        if (!job?.result || (receipts && job.state.phase !== "completed"))
          return null;
        const result = job.result;
        if ("preparation" in result && !result.preparation) return null;
        await load(tx, key, job.request, false, job);
        return result;
      }),
    cancel: (tx: AppTx, key: RequestKey, version: number) =>
      safe(async () => {
        await requireWorkspaceInTransaction(tx, key.actor, key.workspaceId);
        const job = await read(tx, key, true);
        if (!job) throw new SocialPostError("NOT_FOUND", 404);
        if (!active(job.state)) return job.state;
        if (version !== job.state.version)
          throw new SocialPostError("STALE_OPERATION");
        return save(tx, job, stop(job.state, "cancel", clock()));
      }),
    runStep: (key: Locator) =>
      safe(async () => {
        const claimed = await db.transaction((tx) => claim(tx, key));
        if (!claimed.dispatch) return claimed.state;
        const { source, step, leaseUntil, query } = claimed.dispatch;
        const remaining = leaseUntil - clock();
        let outcome: Outcome;
        try {
          outcome =
            remaining > 0
              ? await dispatch(
                  model,
                  source,
                  step,
                  AbortSignal.timeout(remaining),
                  query,
                )
              : { status: "known_not_submitted" };
        } catch {
          outcome = { status: "provider_unknown" };
        }
        return finish(key, claimed.state, outcome, query);
      }),
    reconcile: (key: Locator) =>
      safe(async () => {
        const job = await db.transaction((tx) => read(tx, key));
        if (!job) throw new SocialPostError("NOT_FOUND", 404);
        const state = job.state;
        const attempt = state.admitted.at(-1);
        if (
          (!receipts && state.phase !== "reconciliation_pending") ||
          attempt?.outcome !== "provider_unknown" ||
          !services.reconcile
        )
          return state;
        if (services.receipts) {
          await services.reconcile(locator(key), state.version);
          const updated = await db.transaction((tx) => read(tx, key));
          return updated?.state ?? state;
        }
        let evidence: Outcome;
        try {
          evidence = await services.reconcile(
            interactive(key),
            attempt,
            state.lease,
          );
        } catch {
          return state;
        }
        return evidence.status === "provider_unknown"
          ? state
          : finish(key, state, evidence);
      }),
  };
}
