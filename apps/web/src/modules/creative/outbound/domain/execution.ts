/** Pure decisions only. Call under the shared workspace lock and persist the
 * decision atomically. These functions grant no service or billing authority. */
export type WorkKind = "generation" | "context_review" | "claim_review";
export type AdmissionEvent = Readonly<{
  at: number;
  identity: string;
  retry: boolean;
}>;
export type HeldSlot = Readonly<{ jobId: string; releaseNotBefore: number }>;
export type ExistingReview = Readonly<{
  jobId: string;
  status: "active" | "pass" | "block" | "infrastructure_failed";
  cycle: number;
}>;
export type AdmissionDecision =
  | Readonly<{ action: "attach" | "reuse"; jobId: string; cycle: number }>
  | Readonly<{ action: "admit"; cycle: number }>
  | Readonly<{ action: "retry_required" | "not_retryable" }>
  | Readonly<{ action: "rate_limited"; retryAfterMs: number }>;
export type AdmissionLimits = Readonly<{ active: number; perMinute: number }>;
const MINUTE = 60_000;
export const validationLimits: AdmissionLimits = Object.freeze({
  active: 2,
  perMinute: 10,
});
export const generationLimits: AdmissionLimits = Object.freeze({
  active: 2,
  perMinute: 5,
});
function timestamp(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error("Invalid clock value");
}
/** Context and claim reviews MUST supply the same workspace event/held-slot pool.
 * Expired leases remain held until the caller has fenced/reconciled the worker. */
export function decideAdmission(
  input: Readonly<{
    now: number;
    kind: WorkKind;
    identity: string;
    existing?: ExistingReview;
    explicitRetry?: Readonly<{ expectedFailedCycle: number }>;
    events: readonly AdmissionEvent[];
    heldSlots: readonly HeldSlot[];
    limits?: AdmissionLimits;
  }>,
): AdmissionDecision {
  timestamp(input.now);
  const old = input.existing;
  // Attach/reuse before rate limits: repeated review never consumes admission.
  if (old?.status === "active")
    return { action: "attach", jobId: old.jobId, cycle: old.cycle };
  if (old?.status === "pass" || old?.status === "block")
    return { action: "reuse", jobId: old.jobId, cycle: old.cycle };
  if (old?.status === "infrastructure_failed" && !input.explicitRetry)
    return { action: "retry_required" };
  if (
    input.explicitRetry &&
    (old?.status !== "infrastructure_failed" ||
      old.cycle !== input.explicitRetry.expectedFailedCycle)
  )
    return { action: "not_retryable" };
  const limits =
    input.limits ??
    (input.kind === "generation" ? generationLimits : validationLimits);
  if (
    !Number.isSafeInteger(limits.active) ||
    limits.active < 1 ||
    !Number.isSafeInteger(limits.perMinute) ||
    limits.perMinute < 1
  )
    throw new Error("Invalid admission limits");
  for (const event of input.events) timestamp(event.at);
  for (const slot of input.heldSlots) timestamp(slot.releaseNotBefore);
  const recent = input.events.filter(
    (event) => event.at > input.now - MINUTE && event.at <= input.now,
  );
  const waits: number[] = [];
  if (recent.length >= limits.perMinute) {
    const sorted = recent.map((event) => event.at).sort((a, b) => a - b);
    waits.push(sorted[recent.length - limits.perMinute] + MINUTE - input.now);
  }
  if (input.heldSlots.length >= limits.active) {
    // This is only a retry hint, never permission to reclaim expired work.
    waits.push(
      Math.max(
        1,
        Math.min(...input.heldSlots.map((slot) => slot.releaseNotBefore)) -
          input.now,
      ),
    );
  }
  if (input.explicitRetry) {
    const retryEvents = recent.filter(
      (event) => event.retry && event.identity === input.identity,
    );
    if (retryEvents.length)
      waits.push(
        Math.max(...retryEvents.map((event) => event.at)) + MINUTE - input.now,
      );
  }
  if (waits.length)
    return { action: "rate_limited", retryAfterMs: Math.max(1, ...waits) };
  return { action: "admit", cycle: (old?.cycle ?? 0) + 1 };
}

export type Attempt = Readonly<{
  ordinal: number;
  fence: number;
  key: string;
  deadline: number;
  state:
    | "prepared"
    | "dispatched"
    | "unknown"
    | "transient_failed"
    | "timed_out_fenced"
    | "blocked"
    | "succeeded"
    | "permanent_failed";
}>;
export type AttemptDecision =
  | Readonly<{ action: "dispatch"; ordinal: number; deadline: number }>
  | Readonly<{ action: "wait"; until: number }>
  | Readonly<{
      action:
        | "reconcile"
        | "expire_and_fence"
        | "failed"
        | "blocked"
        | "succeeded";
    }>;
/** A prepared attempt already consumes its ordinal. Mark dispatch durably before
 * I/O. A possible dispatch must be reconciled or reach its deadline and be
 * fenced before a subsequent attempt; a reconnect cannot reset this budget. */
export function decideAttempt(
  input: Readonly<{
    now: number;
    cycleStartedAt: number;
    attempts: readonly Attempt[];
    nextAvailableAt?: number;
  }>,
): AttemptDecision {
  timestamp(input.now);
  timestamp(input.cycleStartedAt);
  const deadline = input.cycleStartedAt + 120_000;
  const attempts = [...input.attempts].sort((a, b) => a.ordinal - b.ordinal);
  if (
    attempts.some(
      (attempt, index) =>
        attempt.ordinal !== index + 1 ||
        !Number.isSafeInteger(attempt.fence) ||
        attempt.fence < 1 ||
        !attempt.key,
    )
  )
    throw new Error("Invalid attempt history");
  for (const attempt of attempts) timestamp(attempt.deadline);
  const last = attempts.at(-1);
  if (last?.state === "succeeded") return { action: "succeeded" };
  if (last?.state === "blocked") return { action: "blocked" };
  if (last?.state === "permanent_failed") return { action: "failed" };
  if (last?.state === "unknown" || last?.state === "dispatched") {
    if (input.now < last.deadline)
      return { action: "wait", until: last.deadline };
    // Resolve recorded provider evidence first; it may have finished remotely.
    return { action: "reconcile" };
  }
  if (last?.state === "prepared") {
    if (input.now >= Math.min(deadline, last.deadline))
      return { action: "expire_and_fence" };
    return {
      action: "dispatch",
      ordinal: last.ordinal,
      deadline: Math.min(deadline, last.deadline),
    };
  }
  if (input.now >= deadline || attempts.length >= 3)
    return { action: "failed" };
  if (input.nextAvailableAt !== undefined) {
    timestamp(input.nextAvailableAt);
    if (input.nextAvailableAt >= deadline) return { action: "failed" };
    if (input.now < input.nextAvailableAt)
      return { action: "wait", until: input.nextAvailableAt };
  }
  return {
    action: "dispatch",
    ordinal: attempts.length + 1,
    deadline: Math.min(deadline, input.now + 30_000),
  };
}
/** After reconciliation cannot establish an outcome, the runner may fence an
 * expired attempt. This is a local fence, not a claim of remote cancellation. */
export function canFenceUnknown(attempt: Attempt, now: number): boolean {
  timestamp(now);
  return (
    (attempt.state === "unknown" || attempt.state === "dispatched") &&
    now >= attempt.deadline
  );
}
export function acceptsAttemptCompletion(
  attempt: Attempt,
  result: Readonly<{ key: string; fence: number }>,
  now: number,
): boolean {
  timestamp(now);
  return (
    (attempt.state === "dispatched" || attempt.state === "unknown") &&
    now < attempt.deadline &&
    result.key === attempt.key &&
    result.fence === attempt.fence
  );
}

/** Content-free input loaded by a restricted shared reconciler from storage.
 * Never construct this from runner HTTP IDs/amounts. This policy cannot mint a
 * capability, access prompt payloads, reserve credits, or publish candidates. */
export type ExistingObligation = Readonly<{
  generationRequestId: string;
  reservationId: string;
  quotedAmount: number;
  policyVersion: string;
  published: boolean;
  undeliverable: boolean;
  state:
    | "reserved"
    | "settle_in_flight"
    | "settled"
    | "release_in_flight"
    | "released"
    | "reverse_in_flight"
    | "reversed";
  settlementCommanded: boolean;
  debitId?: string;
}>;
export type RecoveryDecision =
  | Readonly<{
      action:
        | "retain_published"
        | "await_authorized_finalizer"
        | "finish_cleanup";
    }>
  | Readonly<{
      action:
        | "query_settle"
        | "query_release"
        | "query_reverse"
        | "complete_existing_settle"
        | "release_existing"
        | "reverse_exact_debit";
      actionKey: string;
    }>;
export function decideObligationRecovery(
  obligation: ExistingObligation,
): RecoveryDecision {
  if (
    !obligation.generationRequestId ||
    !obligation.reservationId ||
    !obligation.policyVersion ||
    !Number.isSafeInteger(obligation.quotedAmount) ||
    obligation.quotedAmount < 0
  )
    throw new Error("Invalid existing obligation");
  const actionKey = (action: string) =>
    `outbound:${obligation.generationRequestId}:${action}`;
  if (obligation.published) return { action: "retain_published" };
  // Never race a release/reversal with an unresolved settlement command.
  if (obligation.state === "settle_in_flight")
    return { action: "query_settle", actionKey: actionKey("settle") };
  if (obligation.state === "release_in_flight")
    return { action: "query_release", actionKey: actionKey("release") };
  if (obligation.state === "reverse_in_flight")
    return { action: "query_reverse", actionKey: actionKey("reverse") };
  if (obligation.state === "released" || obligation.state === "reversed")
    return { action: "finish_cleanup" };
  if (obligation.state === "settled") {
    if (!obligation.debitId)
      throw new Error("Settled obligation requires exact debit evidence");
    return obligation.undeliverable
      ? { action: "reverse_exact_debit", actionKey: actionKey("reverse") }
      : { action: "await_authorized_finalizer" };
  }
  if (obligation.undeliverable)
    return { action: "release_existing", actionKey: actionKey("release") };
  if (obligation.settlementCommanded)
    return {
      action: "complete_existing_settle",
      actionKey: actionKey("settle"),
    };
  return { action: "await_authorized_finalizer" };
}
