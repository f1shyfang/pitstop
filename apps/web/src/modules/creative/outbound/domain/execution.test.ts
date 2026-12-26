import { describe, expect, it } from "vitest";
import {
  type Attempt,
  acceptsAttemptCompletion,
  canFenceUnknown,
  decideAdmission,
  decideAttempt,
  decideObligationRecovery,
  type ExistingObligation,
} from "./execution";

const now = 200_000;
const event = (at: number, identity = "v", retry = false) => ({
  at,
  identity,
  retry,
});
const full = Array.from({ length: 10 }, (_, i) => event(now - i));
const held = [
  { jobId: "a", releaseNotBefore: now + 3_000 },
  { jobId: "b", releaseNotBefore: now + 5_000 },
];
const admission = {
  now,
  kind: "claim_review" as const,
  identity: "v",
  events: [],
  heldSlots: [],
};
describe("workspace admission decisions (caller must transact)", () => {
  it("attaches duplicates and reuses pass/block before exhausted capacity", () => {
    for (const status of ["active", "pass", "block"] as const) {
      expect(
        decideAdmission({
          ...admission,
          events: full,
          heldSlots: held,
          existing: { jobId: "old", cycle: 2, status },
        }),
      ).toEqual({
        action: status === "active" ? "attach" : "reuse",
        jobId: "old",
        cycle: 2,
      });
    }
  });
  it("shares validation defaults with context review and keeps generation separate", () => {
    for (const kind of ["context_review", "claim_review"] as const) {
      expect(
        decideAdmission({ ...admission, kind, events: full.slice(0, 9) }),
      ).toEqual({ action: "admit", cycle: 1 });
      expect(
        decideAdmission({ ...admission, kind, events: full }),
      ).toMatchObject({ action: "rate_limited" });
      expect(decideAdmission({ ...admission, kind, heldSlots: held })).toEqual({
        action: "rate_limited",
        retryAfterMs: 3_000,
      });
    }
    expect(
      decideAdmission({
        ...admission,
        kind: "generation",
        events: full.slice(0, 5),
      }),
    ).toMatchObject({ action: "rate_limited" });
    expect(
      decideAdmission({
        ...admission,
        kind: "generation",
        events: full.slice(0, 4),
      }),
    ).toEqual({ action: "admit", cycle: 1 });
  });
  it("uses a rolling minute with exact expiry and calculated retry-after", () => {
    const events = Array.from({ length: 10 }, (_, i) =>
      event(now - 59_999 + i),
    );
    expect(decideAdmission({ ...admission, events })).toEqual({
      action: "rate_limited",
      retryAfterMs: 1,
    });
    expect(decideAdmission({ ...admission, now: now + 1, events })).toEqual({
      action: "admit",
      cycle: 1,
    });
  });
  it("requires a matching failed infrastructure cycle and enforces explicit retry cooldown", () => {
    const existing = {
      status: "infrastructure_failed" as const,
      jobId: "v2",
      cycle: 2,
    };
    expect(decideAdmission({ ...admission, existing })).toEqual({
      action: "retry_required",
    });
    expect(
      decideAdmission({
        ...admission,
        existing,
        explicitRetry: { expectedFailedCycle: 1 },
      }),
    ).toEqual({ action: "not_retryable" });
    expect(
      decideAdmission({
        ...admission,
        explicitRetry: { expectedFailedCycle: 2 },
      }),
    ).toEqual({ action: "not_retryable" });
    expect(
      decideAdmission({
        ...admission,
        existing,
        explicitRetry: { expectedFailedCycle: 2 },
      }),
    ).toEqual({ action: "admit", cycle: 3 });
    expect(
      decideAdmission({
        ...admission,
        existing,
        explicitRetry: { expectedFailedCycle: 2 },
        events: [event(now - 5_000, "v", true)],
      }),
    ).toEqual({ action: "rate_limited", retryAfterMs: 55_000 });
    expect(
      decideAdmission({
        ...admission,
        existing,
        explicitRetry: { expectedFailedCycle: 2 },
        events: [event(now - 60_000, "v", true)],
      }),
    ).toEqual({ action: "admit", cycle: 3 });
  });
  it("retains expired but unfenced execution capacity", () => {
    expect(
      decideAdmission({
        ...admission,
        heldSlots: held.map((x) => ({ ...x, releaseNotBefore: now - 1 })),
      }),
    ).toEqual({ action: "rate_limited", retryAfterMs: 1 });
  });
});
const attempt = (overrides: Partial<Attempt> = {}): Attempt => ({
  ordinal: 1,
  fence: 5,
  key: "stable-key",
  deadline: now + 30_000,
  state: "dispatched",
  ...overrides,
});
describe("bounded attempts and local fences", () => {
  it("rejects a prepared fourth attempt or a retry after an unresolved or terminal result", () => {
    const prepared = attempt({ state: "prepared", ordinal: 2 });
    const decide = (attempts: Attempt[]) =>
      decideAttempt({ now, cycleStartedAt: now, attempts });
    for (const state of [
      "unknown",
      "dispatched",
      "succeeded",
      "blocked",
      "permanent_failed",
    ] as const)
      expect(() => decide([attempt({ state }), prepared])).toThrow(
        "Invalid attempt history",
      );
    const prior = [1, 2, 3].map((ordinal) =>
      attempt({ state: "transient_failed", ordinal }),
    );
    expect(() => decide([...prior, { ...prepared, ordinal: 4 }])).toThrow(
      "Invalid attempt history",
    );
    expect(decide([prior[0], prepared])).toMatchObject({
      action: "dispatch",
      ordinal: 2,
    });
  });
  it("sets thirty-second attempts and the shared 120-second overall deadline", () => {
    expect(decideAttempt({ now, cycleStartedAt: now, attempts: [] })).toEqual({
      action: "dispatch",
      ordinal: 1,
      deadline: now + 30_000,
    });
    expect(
      decideAttempt({ now: now + 119_000, cycleStartedAt: now, attempts: [] }),
    ).toEqual({ action: "dispatch", ordinal: 1, deadline: now + 120_000 });
    expect(
      decideAttempt({ now: now + 120_000, cycleStartedAt: now, attempts: [] }),
    ).toEqual({ action: "failed" });
  });
  it("never overlaps unknown dispatches and requires reconciliation/fencing before retry", () => {
    const uncertain = attempt({ state: "unknown" });
    expect(
      decideAttempt({ now, cycleStartedAt: now, attempts: [uncertain] }),
    ).toEqual({ action: "wait", until: uncertain.deadline });
    expect(
      decideAttempt({
        now: uncertain.deadline,
        cycleStartedAt: now,
        attempts: [uncertain],
      }),
    ).toEqual({ action: "reconcile" });
    expect(canFenceUnknown(uncertain, uncertain.deadline - 1)).toBe(false);
    expect(canFenceUnknown(uncertain, uncertain.deadline)).toBe(true);
    expect(
      decideAttempt({
        now: uncertain.deadline,
        cycleStartedAt: now,
        attempts: [{ ...uncertain, state: "timed_out_fenced" }],
      }),
    ).toEqual({ action: "dispatch", ordinal: 2, deadline: now + 60_000 });
  });
  it("does not reset budgets for transport retries or client reconnects", () => {
    const attempts = [1, 2, 3].map((ordinal) =>
      attempt({ ordinal, state: "transient_failed" }),
    );
    expect(decideAttempt({ now, cycleStartedAt: now, attempts })).toEqual({
      action: "failed",
    });
    expect(
      decideAttempt({
        now,
        cycleStartedAt: now,
        attempts: [attempt({ state: "transient_failed" })],
        nextAvailableAt: now + 4_000,
      }),
    ).toEqual({ action: "wait", until: now + 4_000 });
    expect(
      decideAttempt({
        now,
        cycleStartedAt: now,
        attempts: [],
        nextAvailableAt: now + 120_000,
      }),
    ).toEqual({ action: "failed" });
  });
  it("does not retry blocking verdicts or permanent failures", () => {
    for (const [state, action] of [
      ["blocked", "blocked"],
      ["permanent_failed", "failed"],
      ["succeeded", "succeeded"],
    ] as const)
      expect(
        decideAttempt({
          now,
          cycleStartedAt: now,
          attempts: [attempt({ state })],
        }),
      ).toEqual({ action });
  });
  it("reuses a prepared ordinal after a predispatch crash and fences expired preparation", () => {
    expect(
      decideAttempt({
        now,
        cycleStartedAt: now,
        attempts: [attempt({ state: "prepared" })],
      }),
    ).toEqual({ action: "dispatch", ordinal: 1, deadline: now + 30_000 });
    expect(
      decideAttempt({
        now: now + 30_000,
        cycleStartedAt: now,
        attempts: [attempt({ state: "prepared" })],
      }),
    ).toEqual({ action: "expire_and_fence" });
  });
  it("rejects late completions, mismatched keys and replaced lease fences", () => {
    const current = attempt();
    expect(
      acceptsAttemptCompletion(current, { key: current.key, fence: 5 }, now),
    ).toBe(true);
    expect(
      acceptsAttemptCompletion(current, { key: current.key, fence: 4 }, now),
    ).toBe(false);
    expect(
      acceptsAttemptCompletion(current, { key: "wrong", fence: 5 }, now),
    ).toBe(false);
    expect(
      acceptsAttemptCompletion(
        current,
        { key: current.key, fence: 5 },
        current.deadline,
      ),
    ).toBe(false);
    expect(
      acceptsAttemptCompletion(
        { ...current, state: "timed_out_fenced" },
        { key: current.key, fence: 5 },
        now,
      ),
    ).toBe(false);
  });
});
const obligation: ExistingObligation = {
  generationRequestId: "request-1",
  reservationId: "reserved-1",
  quotedAmount: 10,
  policyVersion: "p1",
  published: false,
  undeliverable: false,
  state: "reserved",
  settlementCommanded: false,
};
describe("content-free existing-obligation recovery decisions", () => {
  it("retains published charges despite subsequent deletion or membership loss", () => {
    expect(
      decideObligationRecovery({
        ...obligation,
        published: true,
        undeliverable: true,
        state: "settled",
        debitId: "debit-1",
      }),
    ).toEqual({ action: "retain_published" });
  });
  it("reconciles settle-in-flight before choosing release or exact reversal", () => {
    expect(
      decideObligationRecovery({
        ...obligation,
        undeliverable: true,
        state: "settle_in_flight",
        settlementCommanded: true,
      }),
    ).toEqual({
      action: "query_settle",
      actionKey: "outbound:request-1:settle",
    });
    expect(
      decideObligationRecovery({ ...obligation, undeliverable: true }),
    ).toEqual({
      action: "release_existing",
      actionKey: "outbound:request-1:release",
    });
    expect(
      decideObligationRecovery({
        ...obligation,
        undeliverable: true,
        state: "settled",
        debitId: "debit-1",
      }),
    ).toEqual({
      action: "reverse_exact_debit",
      actionKey: "outbound:request-1:reverse",
    });
    expect(() =>
      decideObligationRecovery({ ...obligation, state: "settled" }),
    ).toThrow("exact debit");
  });
  it("only completes previously commanded settlement and never authorizes publication", () => {
    expect(decideObligationRecovery(obligation)).toEqual({
      action: "await_authorized_finalizer",
    });
    expect(
      decideObligationRecovery({ ...obligation, settlementCommanded: true }),
    ).toEqual({
      action: "complete_existing_settle",
      actionKey: "outbound:request-1:settle",
    });
    expect(
      decideObligationRecovery({
        ...obligation,
        state: "settled",
        debitId: "debit-1",
      }),
    ).toEqual({ action: "await_authorized_finalizer" });
  });
  it("uses stable independent command keys and waits for acknowledged cleanup", () => {
    for (const [state, action, suffix] of [
      ["settle_in_flight", "query_settle", "settle"],
      ["release_in_flight", "query_release", "release"],
      ["reverse_in_flight", "query_reverse", "reverse"],
    ] as const) {
      const actual = decideObligationRecovery({
        ...obligation,
        state,
        undeliverable: true,
      });
      expect(actual).toEqual({
        action,
        actionKey: `outbound:request-1:${suffix}`,
      });
      expect(
        decideObligationRecovery({ ...obligation, state, undeliverable: true }),
      ).toEqual(actual);
    }
    for (const state of ["released", "reversed"] as const)
      expect(
        decideObligationRecovery({ ...obligation, state, undeliverable: true }),
      ).toEqual({ action: "finish_cleanup" });
  });
});
