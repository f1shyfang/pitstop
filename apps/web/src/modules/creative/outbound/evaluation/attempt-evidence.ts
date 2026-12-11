export type PersistedAttemptEvidence = {
  id: unknown;
  ordinal: unknown;
  state: unknown;
  providerRequestId: unknown;
};

export function independentInvocationRegistry() {
  const jobs = new Set<string>();
  const attemptIds = new Set<unknown>();
  const providerIds = new Set<unknown>();
  return (jobId: string, attempts: readonly PersistedAttemptEvidence[]) => {
    if (!jobId || jobs.has(jobId))
      throw new Error("Independent provider jobs must have unique identities.");
    for (const attempt of attempts) {
      if (attemptIds.has(attempt.id))
        throw new Error(
          "Independent provider jobs reused an attempt identity.",
        );
      if (
        attempt.providerRequestId != null &&
        providerIds.has(attempt.providerRequestId)
      )
        throw new Error(
          "Independent provider jobs reused a provider invocation.",
        );
    }
    jobs.add(jobId);
    for (const attempt of attempts) {
      attemptIds.add(attempt.id);
      if (attempt.providerRequestId != null)
        providerIds.add(attempt.providerRequestId);
    }
  };
}

/** Returns the final provider invocation only for a complete successful retry sequence. */
export function successfulProviderInvocationId(input: {
  jobState: unknown;
  attemptCount: unknown;
  attempts: readonly PersistedAttemptEvidence[];
  maxAttempts?: number;
  acceptedJobStates?: readonly string[];
}): string | null {
  const maxAttempts = input.maxAttempts ?? 3;
  const acceptedJobStates = input.acceptedJobStates ?? ["succeeded"];
  const attemptCount = Number(input.attemptCount);
  const attempts = input.attempts;
  if (
    !acceptedJobStates.includes(String(input.jobState)) ||
    !Number.isInteger(maxAttempts) ||
    maxAttempts < 1 ||
    !Number.isInteger(attemptCount) ||
    attemptCount < 1 ||
    attemptCount > maxAttempts ||
    attempts.length !== attemptCount
  )
    return null;

  const attemptIds = new Set<string>();
  const providerIds = new Set<string>();
  for (const [index, attempt] of attempts.entries()) {
    const id = typeof attempt.id === "string" ? attempt.id : "";
    if (!id || attemptIds.has(id) || Number(attempt.ordinal) !== index + 1)
      return null;
    attemptIds.add(id);

    if (typeof attempt.providerRequestId === "string") {
      if (
        !attempt.providerRequestId ||
        providerIds.has(attempt.providerRequestId)
      )
        return null;
      providerIds.add(attempt.providerRequestId);
    } else if (
      attempt.providerRequestId !== null &&
      attempt.providerRequestId !== undefined
    ) {
      return null;
    }

    const final = index === attempts.length - 1;
    if (final) {
      if (
        attempt.state !== "succeeded" ||
        typeof attempt.providerRequestId !== "string"
      )
        return null;
    } else if (!(["failed", "expired"] as unknown[]).includes(attempt.state)) {
      return null;
    }
  }

  return String(attempts.at(-1)?.providerRequestId ?? "") || null;
}
