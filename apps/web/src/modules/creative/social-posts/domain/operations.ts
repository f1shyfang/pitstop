import { SocialPostError } from "./contracts";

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
  // Provider and financial reconciliation are deliberately not UI phase fields.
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
// Persist the actual adapter outcome under the same lease. This is not Billing
// delivery verification; an unknown observation never becomes a safe retry.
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
