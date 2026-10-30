import { describe, expect, it } from "vitest";
import {
  classifyRefreshJobCleanup,
  evaluateRefreshAdmission,
  initialRefreshQueueMaxAgeMs,
  type RefreshAdmissionJob,
} from "./refresh-admission";

const now = "2026-10-26T12:00:00.000Z";
const minute = 60_000;
const hour = 60 * minute;

function job(
  id: string,
  status: RefreshAdmissionJob["status"],
  ageMs: number,
): RefreshAdmissionJob {
  return {
    id,
    status,
    createdAt: new Date(Date.parse(now) - ageMs),
  };
}

describe("evaluateRefreshAdmission", () => {
  it("returns the oldest existing queued or running job as the conflict target", () => {
    expect(
      evaluateRefreshAdmission({
        now,
        jobs: [job("run-1", "running", 0), job("queue-1", "queued", 1_000)],
      }),
    ).toEqual({
      admitted: false,
      reason: "active_job",
      existingJobId: "queue-1",
    });
  });

  it("does not apply cooldown or rolling limits at their exact boundaries", () => {
    expect(
      evaluateRefreshAdmission({ now, jobs: [job("old", "failed", minute)] }),
    ).toEqual({
      admitted: true,
    });
    expect(
      evaluateRefreshAdmission({
        now,
        jobs: Array.from({ length: 10 }, (_, index) =>
          job(`old-${index}`, "dismissed", hour),
        ),
      }),
    ).toEqual({ admitted: true });
  });

  it("blocks one millisecond inside cooldown and the rolling-window boundary", () => {
    const cooldown = evaluateRefreshAdmission({
      now,
      jobs: [job("cooldown", "failed", minute - 1)],
    });
    expect(cooldown).toMatchObject({
      admitted: false,
      blockedBy: ["cooldown"],
      retryAt: "2026-10-26T12:00:00.001Z",
      retryAfterSeconds: 1,
    });

    const rolling = evaluateRefreshAdmission({
      now,
      jobs: Array.from({ length: 10 }, (_, index) =>
        job(`rolling-${index}`, "failed", hour - 1),
      ),
    });
    expect(rolling).toMatchObject({
      admitted: false,
      blockedBy: ["rolling_window"],
      retryAt: "2026-10-26T12:00:00.001Z",
      retryAfterSeconds: 1,
    });
  });

  it("counts failed and dismissed jobs in the rolling window and reports the next DB time", () => {
    const jobs = [
      job("oldest", "failed", hour - 1_000),
      ...Array.from({ length: 9 }, (_, index) =>
        job(`dismissed-${index}`, "dismissed", hour - 2_000 - index),
      ),
    ];
    expect(evaluateRefreshAdmission({ now, jobs })).toEqual({
      admitted: false,
      reason: "rate_limited",
      blockedBy: ["rolling_window"],
      retryAt: "2026-10-26T12:00:01.000Z",
      retryAfterSeconds: 1,
    });
  });

  it("waits for enough old rows to expire when existing data exceeds the cap", () => {
    const jobs = Array.from({ length: 11 }, (_, index) =>
      job(`failed-${index}`, "failed", hour - 1_000 - index),
    );
    expect(evaluateRefreshAdmission({ now, jobs })).toEqual({
      admitted: false,
      reason: "rate_limited",
      blockedBy: ["rolling_window"],
      retryAt: "2026-10-26T12:00:01.001Z",
      retryAfterSeconds: 2,
    });
  });

  it("combines cooldown and rolling-window waits using the later eligibility time", () => {
    const jobs = [
      job("oldest", "failed", hour - 10_000),
      ...Array.from({ length: 7 }, (_, index) =>
        job(`older-${index}`, "dismissed", hour - 20_000 - index),
      ),
      job("recent-1", "failed", 20_000),
      job("recent-2", "dismissed", 10_000),
    ];
    expect(evaluateRefreshAdmission({ now, jobs })).toEqual({
      admitted: false,
      reason: "rate_limited",
      blockedBy: ["cooldown", "rolling_window"],
      retryAt: "2026-10-26T12:00:50.000Z",
      retryAfterSeconds: 50,
    });
  });

  it("ignores future-dated rows for this DB-time window", () => {
    expect(
      evaluateRefreshAdmission({
        now,
        jobs: [job("future", "failed", -minute)],
      }),
    ).toEqual({ admitted: true });
  });
});

describe("classifyRefreshJobCleanup", () => {
  it("expires a never-started queued job at the 15-minute boundary", () => {
    expect(
      classifyRefreshJobCleanup({
        now,
        initiatorIsActiveMember: true,
        job: {
          status: "queued",
          attemptCount: 0,
          createdAt: new Date(Date.parse(now) - initialRefreshQueueMaxAgeMs),
        },
      }),
    ).toEqual({ action: "fail", errorCode: "QUEUE_EXPIRED" });
  });

  it("fails a queued job when its initiator is no longer an active member", () => {
    expect(
      classifyRefreshJobCleanup({
        now,
        initiatorIsActiveMember: false,
        job: { status: "queued", attemptCount: 0, createdAt: now },
      }),
    ).toEqual({ action: "fail", errorCode: "AUTHORIZATION_LOST" });
  });

  it("does not expire an old requeued attempt and retains an authorized running lease", () => {
    expect(
      classifyRefreshJobCleanup({
        now,
        initiatorIsActiveMember: true,
        job: {
          status: "queued",
          attemptCount: 2,
          createdAt: new Date(Date.parse(now) - 2 * hour),
        },
      }),
    ).toEqual({ action: "retain" });
    expect(
      classifyRefreshJobCleanup({
        now,
        initiatorIsActiveMember: true,
        job: {
          status: "running",
          attemptCount: 1,
          createdAt: new Date(Date.parse(now) - 2 * hour),
        },
      }),
    ).toEqual({ action: "retain" });
  });

  it("requires atomic lease fencing before failing running work after member removal", () => {
    expect(
      classifyRefreshJobCleanup({
        now,
        initiatorIsActiveMember: false,
        job: {
          status: "running",
          attemptCount: 1,
          createdAt: new Date(Date.parse(now) - 2 * hour),
        },
      }),
    ).toEqual({
      action: "recover_and_fail",
      errorCode: "AUTHORIZATION_LOST",
      requiredFencing: "atomic_job_revision_and_claim_token",
    });
  });
});
