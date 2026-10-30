/** Durable Brand refresh admission and stale-queue policy.
 *
 * Callers must evaluate this policy while holding the per-workspace serialized
 * mutation/lock, with database time supplied by that same transaction. An
 * authorized matching receipt must be returned before admission is evaluated;
 * replaying a receipt is not a new admission.
 */

export type RefreshJobStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "failed"
  | "dismissed"
  | "applied";

export type RefreshPolicyTime = Date | string;

export type RefreshAdmissionJob = {
  id: string;
  status: RefreshJobStatus;
  createdAt: RefreshPolicyTime;
};

export type RefreshAdmissionLimits = {
  cooldownMs: number;
  rollingWindowMs: number;
  maxJobsInRollingWindow: number;
};

export const defaultRefreshAdmissionLimits: Readonly<RefreshAdmissionLimits> = {
  cooldownMs: 60_000,
  rollingWindowMs: 60 * 60_000,
  maxJobsInRollingWindow: 10,
};

export type RefreshAdmissionDecision =
  | { admitted: true }
  | {
      admitted: false;
      reason: "active_job";
      existingJobId: string;
    }
  | {
      admitted: false;
      reason: "rate_limited";
      blockedBy: readonly ("cooldown" | "rolling_window")[];
      retryAfterSeconds: number;
      retryAt: string;
    };

function timestamp(value: RefreshPolicyTime, label: string): number {
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  if (!Number.isFinite(ms))
    throw new TypeError(`${label} must be a valid timestamp.`);
  return ms;
}

function compareByCreatedAt(
  a: RefreshAdmissionJob,
  b: RefreshAdmissionJob,
): number {
  return (
    timestamp(a.createdAt, "Job createdAt") -
      timestamp(b.createdAt, "Job createdAt") || a.id.localeCompare(b.id)
  );
}

/**
 * Determine whether a *new* refresh job may be admitted.
 *
 * Call only after receipt lookup and within the caller's per-workspace
 * serialization. Supply authoritative database time; this function does not
 * read a clock or persist any result. All persisted jobs, including failed and
 * dismissed jobs, consume rolling-window capacity by createdAt.
 */
export function evaluateRefreshAdmission(input: {
  now: RefreshPolicyTime;
  jobs: readonly RefreshAdmissionJob[];
  limits?: Partial<RefreshAdmissionLimits>;
}): RefreshAdmissionDecision {
  const now = timestamp(input.now, "Database now");
  const limits = { ...defaultRefreshAdmissionLimits, ...input.limits };
  if (
    !Number.isFinite(limits.cooldownMs) ||
    limits.cooldownMs < 0 ||
    !Number.isFinite(limits.rollingWindowMs) ||
    limits.rollingWindowMs <= 0 ||
    !Number.isInteger(limits.maxJobsInRollingWindow) ||
    limits.maxJobsInRollingWindow < 1
  ) {
    throw new TypeError(
      "Refresh admission limits must be positive finite values.",
    );
  }

  const active = input.jobs
    .filter((job) => job.status === "queued" || job.status === "running")
    .sort(compareByCreatedAt)[0];
  if (active) {
    return {
      admitted: false,
      reason: "active_job",
      existingJobId: active.id,
    };
  }

  const recentJobs = input.jobs
    .map((job) => ({
      job,
      createdAt: timestamp(job.createdAt, "Job createdAt"),
    }))
    .filter(({ createdAt }) => createdAt <= now);
  const cooldownCutoff = now - limits.cooldownMs;
  const rollingCutoff = now - limits.rollingWindowMs;
  const cooldownJobs = recentJobs.filter(
    ({ createdAt }) => createdAt > cooldownCutoff,
  );
  const rollingJobs = recentJobs.filter(
    ({ createdAt }) => createdAt > rollingCutoff,
  );
  const blockedBy: ("cooldown" | "rolling_window")[] = [];
  const eligibleAt: number[] = [];

  if (cooldownJobs.length > 0) {
    blockedBy.push("cooldown");
    const mostRecent = Math.max(
      ...cooldownJobs.map(({ createdAt }) => createdAt),
    );
    eligibleAt.push(mostRecent + limits.cooldownMs);
  }
  if (rollingJobs.length >= limits.maxJobsInRollingWindow) {
    blockedBy.push("rolling_window");
    const orderedTimes = rollingJobs
      .map(({ createdAt }) => createdAt)
      .sort((a, b) => a - b);
    // Over-limit data can exist during rollout or after an older race. Wait
    // until enough oldest entries expire to leave fewer than the maximum.
    const firstEligibleToExpire =
      orderedTimes.length - limits.maxJobsInRollingWindow;
    eligibleAt.push(
      orderedTimes[firstEligibleToExpire] + limits.rollingWindowMs,
    );
  }

  if (blockedBy.length === 0) return { admitted: true };

  // Both constraints may apply. A request is eligible only once every
  // constraint has cleared, so report the later authoritative DB timestamp.
  const retryAtMs = Math.max(...eligibleAt);
  return {
    admitted: false,
    reason: "rate_limited",
    blockedBy,
    retryAt: new Date(retryAtMs).toISOString(),
    retryAfterSeconds: Math.max(1, Math.ceil((retryAtMs - now) / 1_000)),
  };
}

export type RefreshCleanupJob = {
  status: RefreshJobStatus;
  attemptCount: number;
  createdAt: RefreshPolicyTime;
};

export type RefreshCleanupDecision =
  | { action: "retain" }
  | { action: "fail"; errorCode: "QUEUE_EXPIRED" | "AUTHORIZATION_LOST" }
  | {
      action: "recover_and_fail";
      errorCode: "AUTHORIZATION_LOST";
      requiredFencing: "atomic_job_revision_and_claim_token";
    };

export const initialRefreshQueueMaxAgeMs = 15 * 60_000;

/**
 * Classify cleanup using authoritative DB time and a current active-membership
 * lookup. This is only policy: the caller must perform the returned transition
 * in its authorized transaction, incrementing jobRevision and fencing the
 * claimToken. A running job with a removed initiator requires its actual atomic
 * recovery/fencing transaction before the active slot may be released.
 */
export function classifyRefreshJobCleanup(input: {
  now: RefreshPolicyTime;
  job: RefreshCleanupJob;
  initiatorIsActiveMember: boolean;
}): RefreshCleanupDecision {
  if (input.job.status !== "queued" && input.job.status !== "running")
    return { action: "retain" };

  if (!input.initiatorIsActiveMember) {
    if (input.job.status === "running") {
      return {
        action: "recover_and_fail",
        errorCode: "AUTHORIZATION_LOST",
        requiredFencing: "atomic_job_revision_and_claim_token",
      };
    }
    return { action: "fail", errorCode: "AUTHORIZATION_LOST" };
  }

  if (input.job.status === "running") return { action: "retain" };

  const ageMs =
    timestamp(input.now, "Database now") -
    timestamp(input.job.createdAt, "Job createdAt");
  if (input.job.attemptCount === 0 && ageMs >= initialRefreshQueueMaxAgeMs) {
    return { action: "fail", errorCode: "QUEUE_EXPIRED" };
  }

  return { action: "retain" };
}
