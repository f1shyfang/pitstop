export type AttemptPhase =
  | "prepared"
  | "dispatch_possible"
  | "completed"
  | "confirmed_no_execution"
  | "unknown";
export type RequestState =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "unavailable"
  | "denied"
  | "cancelled";

export function classifyDispatchFailure(
  phase: AttemptPhase,
  adapterEvidence?: "confirmed_no_execution" | "unknown",
): {
  attempt: AttemptPhase;
  request: "failed";
  error: "PROVIDER_FAILED" | "OUTCOME_UNKNOWN";
} {
  if (phase === "prepared" && adapterEvidence === "confirmed_no_execution") {
    return {
      attempt: "confirmed_no_execution",
      request: "failed",
      error: "PROVIDER_FAILED",
    };
  }
  if (adapterEvidence === "confirmed_no_execution") {
    return {
      attempt: "confirmed_no_execution",
      request: "failed",
      error: "PROVIDER_FAILED",
    };
  }
  return { attempt: "unknown", request: "failed", error: "OUTCOME_UNKNOWN" };
}

export function mayRetry(input: {
  request: RequestState;
  attempt: AttemptPhase;
  reconciliationConfirmedNoExecution?: boolean;
  attemptCount: number;
}): boolean {
  if (
    input.attemptCount >= 3 ||
    ["running", "succeeded", "cancelled"].includes(input.request)
  )
    return false;
  if (input.request === "unavailable" || input.request === "denied")
    return true;
  if (input.request !== "failed") return false;
  return (
    input.attempt === "prepared" ||
    input.attempt === "confirmed_no_execution" ||
    input.reconciliationConfirmedNoExecution === true
  );
}

export function mayCommitCompletion(input: {
  currentState: RequestState;
  leaseMatches: boolean;
  leaseLive: boolean;
  cancelRequested: boolean;
  capabilityCurrent: boolean;
}): boolean {
  return (
    input.currentState === "running" &&
    input.leaseMatches &&
    input.leaseLive &&
    !input.cancelRequested &&
    input.capabilityCurrent
  );
}
