import { describe, expect, it } from "vitest";
import {
  classifyDispatchFailure,
  mayCommitCompletion,
  mayRetry,
} from "./attempt-safety";

describe("durable Guido attempt fences", () => {
  it("never retries an ambiguous dispatch without reconciliation evidence", () => {
    expect(classifyDispatchFailure("dispatch_possible")).toEqual({
      attempt: "unknown",
      request: "failed",
      error: "OUTCOME_UNKNOWN",
    });
    expect(
      mayRetry({ request: "failed", attempt: "unknown", attemptCount: 1 }),
    ).toBe(false);
    expect(
      mayRetry({
        request: "failed",
        attempt: "unknown",
        reconciliationConfirmedNoExecution: true,
        attemptCount: 1,
      }),
    ).toBe(true);
    expect(
      mayRetry({
        request: "failed",
        attempt: "confirmed_no_execution",
        attemptCount: 3,
      }),
    ).toBe(false);
  });

  it("fences completion against stale lease, cancellation, and revocation", () => {
    const active = {
      currentState: "running" as const,
      leaseMatches: true,
      leaseLive: true,
      cancelRequested: false,
      capabilityCurrent: true,
    };
    expect(mayCommitCompletion(active)).toBe(true);
    expect(mayCommitCompletion({ ...active, cancelRequested: true })).toBe(
      false,
    );
    expect(mayCommitCompletion({ ...active, capabilityCurrent: false })).toBe(
      false,
    );
    expect(mayCommitCompletion({ ...active, leaseLive: false })).toBe(false);
  });
});
