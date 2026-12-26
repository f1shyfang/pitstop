import { randomUUID } from "node:crypto";
import { and, eq, gt, sql } from "drizzle-orm";
import { bigint, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { ZodError } from "zod";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import type {
  createSocialTextModel,
  ModelManifest,
  ModelOutcome,
  ResponseObservation,
} from "../infrastructure/ai";
import {
  assertContextIntegrity,
  assertLive,
  canonical,
  hash,
  relevantExamples,
  validateCandidates,
} from "./context";
import {
  type Candidate,
  type Context,
  type ContextInput,
  type LiveContext,
  type Preparation,
  preparationSchema,
  SocialPostError,
  validationSchema,
} from "./contracts";
import {
  assertRecoveryTarget,
  type Revision,
  type Selection,
} from "./revisions";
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
  admitted: Array<{
    step: string;
    attempt: number;
    recovery: boolean;
    outcome: AttemptOutcome;
  }>;
};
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
type Work =
  | { purpose: "full"; setId: string }
  | {
      purpose: "refine";
      setId: string;
      variantId: string;
      revisionId: string;
      refinement: NonNullable<Parameters<Model["generate"]>[1]>;
    }
  | {
      purpose: "validate";
      revisionId: string;
      text: string;
      processing: "allowed";
    }
  | { purpose: "prepare" }
  | { purpose: "recovery_prepare"; current: Revision; selection: Selection };
type Source = {
  context: Context;
  live: LiveContext;
  work: Work;
  oldLive?: LiveContext;
};
type Attempt = Operation["admitted"][number];
type Outcome = ModelOutcome<unknown> | { status: "known_not_submitted" };
type Services = {
  db: Pick<AppDb, "transaction">;
  model: Model;
  // Reload the exact source and target under owner guards, including current
  // generate permission, Brand purposes, Dataset rights and revision heads.
  authorize(tx: AppTx, key: RequestKey): Promise<Source>;
  billing: {
    reserve(tx: AppTx, key: RequestKey, quoteId: string): Promise<Hold>;
    lookup(
      tx: AppTx,
      key: RequestKey,
    ): Promise<(Hold & { state: string }) | null>;
  };
  // Trusted lookup only. A timeout or missing receipt is never proof of non-submission.
  reconcile?(
    key: RequestKey,
    attempt: Attempt,
    lease: string,
  ): Promise<Outcome>;
  now?: () => number;
};

type Validation = { signature: string; findings: Finding[] };
type Variant = Candidate & { revisionId: string; validation?: Validation };
type Result =
  | { variants: Variant[] }
  | { preparation: Preparation }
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
  result: jsonb("result").$type<Result>(),
  observations: jsonb("observations")
    .$type<
      Array<{ step: string; attempt: number; observation: ResponseObservation }>
    >()
    .notNull()
    .default([]),
});
type Job = typeof jobs.$inferSelect;

function requestOf(key: RequestKey): Request {
  const { operationId, purpose, inputHash, contextId, use, target } = key;
  return { operationId, purpose, inputHash, contextId, use, target };
}

// Use the same server-built key for the quote, reservation and admission.
// The context signature covers the brief, subject, purpose grants, exact
// dependency revisions, mode, policy and model/stage-plan versions.
export function socialTextKey(
  scope: Scope,
  operationId: string,
  context: Context,
  work: Work,
  manifest: ModelManifest,
): RequestKey {
  assertContextIntegrity(context);
  const { id: contextId, use, target, signature } = context;
  const request = {
    operationId,
    purpose: work.purpose,
    contextId,
    use,
    target,
  };
  return {
    ...scope,
    ...request,
    inputHash: hash({
      ...request,
      workspaceId: scope.workspaceId,
      actorId: scope.actor.userId,
      signature,
      work,
      manifest,
      plan: limits[work.purpose],
    }),
  };
}

function identity(key: RequestKey) {
  return and(
    eq(jobs.workspaceId, key.workspaceId),
    eq(jobs.actorId, key.actor.userId),
    eq(jobs.operationId, key.operationId),
  );
}
async function read(tx: AppTx, key: RequestKey) {
  const [job] = await tx.select().from(jobs).where(identity(key));
  if (job && canonical(job.request) !== canonical(requestOf(key)))
    throw new SocialPostError("IDEMPOTENCY_CONFLICT");
  return job;
}
function fence(
  job: Pick<Job, "workspaceId" | "actorId" | "operationId" | "state">,
) {
  return and(
    eq(jobs.workspaceId, job.workspaceId),
    eq(jobs.actorId, job.actorId),
    eq(jobs.operationId, job.operationId),
    sql`${jobs.state}->>'version' = ${String(job.state.version)}`,
    sql`${jobs.state}->>'lease' = ${job.state.lease}`,
  );
}

// The new caller has already locked the workspace and authorized this set.
// Expire its overdue job even if its original actor has since left. Never
// reload that actor's inputs, return their result, or infer settlement.
async function expireDraftLock(
  tx: AppTx,
  workspaceId: string,
  setId: string,
  now: number,
) {
  const [prior] = await tx
    .select({
      workspaceId: jobs.workspaceId,
      actorId: jobs.actorId,
      operationId: jobs.operationId,
      state: jobs.state,
    })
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
  if (now < prior.state.deadline)
    throw new SocialPostError("OPERATION_CONFLICT");
  const [expired] = await tx
    .update(jobs)
    .set({
      state: stop(prior.state, "expire", now),
      leaseUntil: null,
    })
    .where(fence(prior))
    .returning({ id: jobs.operationId });
  if (!expired) throw new SocialPostError("STALE_OPERATION");
}

async function save(
  tx: AppTx,
  job: Job,
  state: Operation,
  leaseUntil: number | null = null,
) {
  const [updated] = await tx
    .update(jobs)
    .set({
      state,
      leaseUntil,
      result: job.result,
      observations: job.observations,
    })
    .where(fence(job))
    .returning({ state: jobs.state });
  if (!updated) throw new SocialPostError("STALE_OPERATION");
  return updated.state;
}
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
function nextStep(state: Operation, source: Source, result: Result | null) {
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
          context,
          work.purpose === "refine" ? work.refinement.slot : undefined,
        );
        job.result = {
          variants: candidates.map((v) => ({ ...v, revisionId: randomUUID() })),
        };
      } else if (step.revisionId) {
        const findings = modelFindings(
          context,
          step.body,
          validationSchema.parse(outcome.value),
        );
        attachValidation(job, context, step, findings);
      } else {
        const preparation = preparationSchema.parse(outcome.value);
        relevantExamples(
          { ...preparation, conflicts: [] },
          context.examples.map((e) => e.ref.id),
          context.facts.map((f) => f.ref.id),
        );
        if (
          preparation.conflicts.some((c) =>
            c.factIds.some((id) => !context.facts.some((f) => f.ref.id === id)),
          )
        )
          throw new SocialPostError("INVALID_FACT_REFERENCE", 422);
        job.result = { preparation };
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
    const exhausted = state.admitted.some(
      (a) => a.recovery && a.step.startsWith(`${step.kind}:`),
    );
    if (!exhausted)
      return step.revisionId
        ? {
            ...state,
            checks: { ...state.checks, [step.revisionId]: "pending" },
          }
        : state;
    if (step.revisionId && work.purpose !== "validate")
      return checked(state, step.revisionId, "unavailable", now);
    return {
      ...state,
      phase: "failed",
      checks: step.revisionId ? { [step.revisionId]: "unavailable" } : {},
    };
  }
  const result = job.result;
  if (!result) throw new SocialPostError("INVALID_OUTPUT_PUBLICATION");
  if ("preparation" in result)
    return terminate(state, "complete", state.version, now);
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
): Promise<Outcome> {
  const { context, work } = source;
  if (step.kind === "generator")
    return model.generate(
      context,
      work.purpose === "refine" ? work.refinement : undefined,
      signal,
    );
  if (step.revisionId)
    return model.validate(context, step.body, "allowed", signal);
  return model.prepare(preparationInput(context), signal);
}

function preparationInput(context: Context) {
  return {
    brief: context.brief,
    briefProcessing: context.briefProcessing,
    facts: context.facts,
    rules: context.rules,
    examples: context.examples.map(
      ({ relevant: _relevant, ...example }) => example,
    ),
  };
}

// A blocked local validation still produces its normal findings, without a
// model request. Generated text is checked separately once the body exists.
function preflightInput(model: Model, context: Context, work: Work) {
  switch (work.purpose) {
    case "full":
    case "refine":
      model.preflight.generate(
        context,
        work.purpose === "refine" ? work.refinement : undefined,
      );
      return;
    case "validate":
      if (!localChecks(context, work.text).length)
        model.preflight.validate(context, work.text, work.processing);
      return;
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

// The caller supplies a top-level DB transaction factory, never an open AppTx.
// One invocation advances at most one stage, so a restart can resume between
// any two checks without repeating generation or a completed sibling.
export function createSocialTextRunner(services: Services) {
  const { db, model, billing } = services;
  function clock() {
    const now = (services.now ?? Date.now)();
    if (!Number.isSafeInteger(now))
      throw new SocialPostError("INVALID_CLOCK", 500);
    return now;
  }
  async function load(tx: AppTx, key: RequestKey, first: boolean) {
    const source = await services.authorize(tx, key);
    const { context, live, work } = source;
    if (
      work.purpose !== key.purpose ||
      context.id !== key.contextId ||
      context.brief.workspaceId !== key.workspaceId ||
      key.use !== context.use ||
      canonical(key.target) !== canonical(context.target) ||
      (work.purpose !== "validate" &&
        (work.purpose === "recovery_prepare") !==
          (context.use === "revision_recovery"))
    )
      throw new SocialPostError("CONTEXT_USE_MISMATCH");
    if (work.purpose === "recovery_prepare") {
      if (!source.oldLive) throw new SocialPostError("SOURCE_QUARANTINED");
      assertRecoveryTarget(
        work.current,
        work.selection,
        context,
        source.oldLive,
      );
    }
    if (
      (work.purpose === "validate" && work.processing !== "allowed") ||
      (work.purpose === "refine" && work.refinement.processing !== "allowed")
    )
      throw new SocialPostError("PROCESSING_NOT_PERMITTED", 422);
    if (
      !model.available() ||
      context.modelManifestVersion !== model.manifest.version ||
      context.stagePlanVersion !== "social-text-v1"
    )
      throw new SocialPostError("MODEL_POLICY_UNAVAILABLE", 503);
    if (
      socialTextKey(key, key.operationId, context, work, model.manifest)
        .inputHash !== key.inputHash
    )
      throw new SocialPostError("IDEMPOTENCY_CONFLICT");
    assertLive(context, live, clock(), first && generating(key.purpose));
    if (
      first &&
      key.purpose === "prepare" &&
      (context.brief.revision !== live.briefRevision ||
        context.brief.headVersion !== live.briefHeadVersion)
    )
      throw new SocialPostError("CONTEXT_STALE");
    return source;
  }

  async function held(tx: AppTx, key: RequestKey, reservationId: string) {
    const hold = await billing.lookup(tx, key);
    if (hold?.state !== "held" || hold.reservationId !== reservationId)
      throw new SocialPostError("RESERVATION_REQUIRED");
  }

  // Identity, owner guards, Creative, then Billing. Reserve and enqueue
  // share the caller's transaction, including rollback on any conflict.
  async function enqueue(
    tx: AppTx,
    key: RequestKey,
    context: Context,
    funding: Hold | string,
  ) {
    await requireWorkspaceInTransaction(tx, key.actor, key.workspaceId);
    assertContextIntegrity(context);
    const existing = await read(tx, key);
    if (
      existing &&
      typeof funding !== "string" &&
      existing.reservationId !== funding.reservationId
    )
      throw new SocialPostError("IDEMPOTENCY_CONFLICT");
    const { work, context: authorized } = await load(tx, key, !existing);
    if (context.signature !== authorized.signature)
      throw new SocialPostError("IDEMPOTENCY_CONFLICT");
    if (existing) return existing.state;
    preflightInput(model, authorized, work);
    const setId = "setId" in work ? work.setId : null;
    if (setId !== null)
      await expireDraftLock(tx, key.workspaceId, setId, clock());
    const hold =
      typeof funding === "string"
        ? await billing.reserve(tx, key, funding)
        : funding;
    await held(tx, key, hold.reservationId);
    const deadline = Math.min(
      clock() + 600_000,
      generating(work.purpose)
        ? Date.parse(context.generationAdmissionUntil ?? "")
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
    const [inserted] = await tx
      .insert(jobs)
      .values({
        workspaceId: key.workspaceId,
        actorId: key.actor.userId,
        operationId: key.operationId,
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

  async function claim(tx: AppTx, key: RequestKey) {
    await requireWorkspaceInTransaction(tx, key.actor, key.workspaceId);
    const job = await read(tx, key);
    if (!job) throw new SocialPostError("NOT_FOUND", 404);
    const current = job.state;
    if (!active(current)) return { state: current };
    if (clock() >= current.deadline)
      return {
        state: await save(tx, job, stop(current, "expire", clock())),
      };
    if (job.leaseUntil !== null) {
      if (clock() < job.leaseUntil) return { state: current };
      // A dead worker may have sent the request even if no receipt arrived.
      return { state: await save(tx, job, uncertain(current)) };
    }
    if (current.phase === "reconciliation_pending") return { state: current };
    const first = current.phase === "queued";
    const source = await load(tx, key, first);
    const [locked] = await tx
      .select({ id: jobs.operationId })
      .from(jobs)
      .where(identity(key))
      .for("update", { skipLocked: true });
    if (!locked) return { state: current };
    await held(tx, key, job.reservationId);
    const now = clock();
    if (now >= current.deadline)
      return { state: await save(tx, job, stop(current, "expire", now)) };
    const state: Operation = first
      ? {
          ...current,
          deadline: now + (generating(key.purpose) ? 480_000 : 180_000),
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
      const findings = localChecks(source.context, step.body);
      if (findings.length) {
        attachValidation(job, source.context, step, findings);
        return {
          state: await save(
            tx,
            job,
            checked(state, step.revisionId, "blocked", now),
          ),
        };
      }
    }
    // Check the actual rendered candidate before recording submission intent.
    // A rejected checker cannot invalidate the other generated variants.
    try {
      if (step.revisionId)
        model.preflight.validate(source.context, step.body, "allowed");
      else preflightInput(model, source.context, source.work);
    } catch (error) {
      if (!(error instanceof SocialPostError && error.status === 422))
        throw error;
      if (step.revisionId && generating(state.purpose))
        return {
          state: await save(
            tx,
            job,
            checked(state, step.revisionId, "unavailable", now),
          ),
        };
      return {
        state: await save(tx, job, {
          ...state,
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
    const recovery = state.admitted.some((a) => a.step === step.step);
    const claimed = admitStep(state, {
      expectedVersion: state.version,
      lease: state.lease,
      step: step.step,
      kind: step.kind,
      recovery,
      safeToRetry: recovery,
      now,
    });
    if (step.revisionId)
      claimed.checks = { ...claimed.checks, [step.revisionId]: "running" };
    claimed.lease = randomUUID();
    const leaseUntil = Math.min(now + 90_000, claimed.deadline);
    await save(tx, job, claimed, leaseUntil);
    return { state: claimed, dispatch: { source, step, leaseUntil } };
  }

  async function finish(
    key: RequestKey,
    expected: Operation,
    outcome: Outcome,
  ) {
    return db.transaction(async (tx) => {
      await requireWorkspaceInTransaction(tx, key.actor, key.workspaceId);
      const job = await read(tx, key);
      if (!job) throw new SocialPostError("NOT_FOUND", 404);
      const state = job.state;
      if (
        !active(state) ||
        state.version !== expected.version ||
        state.lease !== expected.lease
      )
        return state;
      const recovering = state.phase === "reconciliation_pending";
      if (
        !recovering &&
        (outcome.status === "provider_unknown" ||
          clock() >= (job.leaseUntil ?? 0))
      )
        return save(
          tx,
          job,
          clock() >= state.deadline
            ? stop(state, "expire", clock())
            : uncertain(state),
        );
      const source = await load(tx, key, false);
      const now = clock();
      if (now >= state.deadline)
        return save(tx, job, stop(state, "expire", now));
      if (!recovering && now >= (job.leaseUntil ?? 0))
        return save(tx, job, uncertain(state));
      if (recovering) {
        // Resume only this exact unresolved attempt with verified evidence.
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
      return save(tx, job, applyOutcome(job, source, step, outcome, now));
    });
  }

  const port: SocialTextRunner = {
    creative_text_runner: (tx, scope) =>
      safe(async () => {
        if (!model.available()) return [];
        // Read-only schema probe, no reservations, claims or provider calls.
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
        return ["brand_only", "rag"] as const;
      }),
    admit: (tx, key, context, hold) =>
      safe(() => enqueue(tx, key, context, hold)),
    lookup: (tx, key) => safe(async () => (await read(tx, key))?.state ?? null),
  };
  return {
    ...port,
    enqueue: (tx: AppTx, key: RequestKey, context: Context, quoteId: string) =>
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
      safe(async () => {
        const job = await read(tx, key);
        if (!job?.result) return null;
        await load(tx, key, false);
        return job.result;
      }),
    cancel: (tx: AppTx, key: RequestKey, version: number) =>
      safe(async () => {
        await requireWorkspaceInTransaction(tx, key.actor, key.workspaceId);
        const job = await read(tx, key);
        if (!job) throw new SocialPostError("NOT_FOUND", 404);
        if (!active(job.state)) return job.state;
        if (version !== job.state.version)
          throw new SocialPostError("STALE_OPERATION");
        return save(tx, job, stop(job.state, "cancel", clock()));
      }),
    runStep: (key: RequestKey) =>
      safe(async () => {
        const claimed = await db.transaction((tx) => claim(tx, key));
        if (!claimed.dispatch) return claimed.state;
        const { source, step, leaseUntil } = claimed.dispatch;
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
                )
              : { status: "known_not_submitted" };
        } catch {
          outcome = { status: "provider_unknown" };
        }
        return finish(key, claimed.state, outcome);
      }),
    reconcile: (key: RequestKey) =>
      safe(async () => {
        const state = await db.transaction((tx) => port.lookup(tx, key));
        if (!state) throw new SocialPostError("NOT_FOUND", 404);
        const attempt = state.admitted.at(-1);
        if (
          state.phase !== "reconciliation_pending" ||
          attempt?.outcome !== "provider_unknown" ||
          !services.reconcile
        )
          return state;
        let evidence: Outcome;
        try {
          evidence = await services.reconcile(key, attempt, state.lease);
        } catch {
          return state;
        }
        return evidence.status === "provider_unknown"
          ? state
          : finish(key, state, evidence);
      }),
  };
}
