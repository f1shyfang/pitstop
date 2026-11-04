import { createHash, randomUUID } from "node:crypto";
import { APICallError } from "ai";
import { z } from "zod";

export const SCORING_TRANSPORT_POLICY = Object.freeze({
  version: "outbound-scoring-transport-v1",
  maxAttempts: 3,
  retry: "typed-APICallError-HTTP-429-or-500-through-599-only",
  backoffMs: [5000, 15000] as readonly number[],
  sdkMaxRetries: 0,
  maxRetryAfterMs: 15000,
  retryAfter:
    "integer-seconds-or-canonical-HTTP-date-within-cap-otherwise-stop",
  resume: "all-prior-unresolved-retryable-HTTP-errors-with-valid-backoff-only",
  inFlightResume: "fail-closed",
});
export const SCORING_TRANSPORT_POLICY_SHA256 = createHash("sha256")
  .update(JSON.stringify(SCORING_TRANSPORT_POLICY))
  .digest("hex");

export type ScoringOperation = {
  candidateId: string;
  grader: string;
  stage: "grade" | "adjudication";
};
const safeId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/);
const receiptSchema = z.strictObject({
  id: z.uuid(),
  candidateId: z.string().min(1).max(200),
  grader: z.string().min(1).max(200),
  stage: z.enum(["grade", "adjudication"]),
  attempt: z.number().int().min(1).max(3),
  outcome: z.enum(["started", "http_error", "completed", "failed"]),
  statusCode: z.number().int().min(100).max(599).nullable(),
  requestId: safeId.nullable(),
  delayMs: z.number().int().min(0).max(15000),
  resolvedByProviderRequestId: safeId.nullable(),
});
export type ScoringTransportReceipt = z.infer<typeof receiptSchema>;
const operationKey = (operation: ScoringOperation) =>
  JSON.stringify([operation.candidateId, operation.grader, operation.stage]);
const retryable = (status: number | null) =>
  status === 429 || (status !== null && status >= 500 && status <= 599);
const backoff = (attempt: number) =>
  SCORING_TRANSPORT_POLICY.backoffMs[attempt - 1] ?? 0;

export function assertScoringTransportCheckpoint(input: {
  transportPolicy?: unknown;
  transportPolicySha256?: unknown;
  transportFailures?: unknown;
}): asserts input is {
  transportPolicy: typeof SCORING_TRANSPORT_POLICY;
  transportPolicySha256: string;
  transportFailures: ScoringTransportReceipt[];
} {
  if (
    JSON.stringify(input.transportPolicy) !==
      JSON.stringify(SCORING_TRANSPORT_POLICY) ||
    input.transportPolicySha256 !== SCORING_TRANSPORT_POLICY_SHA256 ||
    !Array.isArray(input.transportFailures)
  )
    throw new Error(
      "Score checkpoint transport policy is missing or incompatible.",
    );
  const groups = new Map<string, ScoringTransportReceipt[]>();
  const ids = new Set<string>();
  for (const value of input.transportFailures) {
    const receipt = receiptSchema.parse(value);
    if (ids.has(receipt.id))
      throw new Error("Duplicate scoring transport receipt identity.");
    ids.add(receipt.id);
    const key = operationKey(receipt);
    const group = groups.get(key) ?? [];
    if (receipt.attempt !== group.length + 1)
      throw new Error(
        "Score checkpoint transport attempts are not contiguous.",
      );
    group.push(receipt);
    groups.set(key, group);
  }
}

export function unresolvedScoringTransportReceipts(
  receipts: readonly ScoringTransportReceipt[],
  providerId: (operation: ScoringOperation) => string | undefined,
): number {
  try {
    assertScoringTransportCheckpoint({
      transportPolicy: SCORING_TRANSPORT_POLICY,
      transportPolicySha256: SCORING_TRANSPORT_POLICY_SHA256,
      transportFailures: receipts,
    });
  } catch {
    return Math.max(1, receipts.length);
  }
  const groups = new Map<string, ScoringTransportReceipt[]>();
  for (const receipt of receipts) {
    const key = operationKey(receipt);
    groups.set(key, [...(groups.get(key) ?? []), receipt]);
  }
  let unresolved = 0;
  for (const group of groups.values()) {
    const final = group.at(-1);
    if (!final) continue;
    const id = providerId(final);
    const complete =
      final.outcome === "completed" &&
      group.every(
        (receipt, index) =>
          receipt.attempt === index + 1 &&
          receipt.resolvedByProviderRequestId === id &&
          (receipt === final
            ? receipt.statusCode === null && receipt.delayMs === 0
            : receipt.outcome === "http_error" &&
              retryable(receipt.statusCode) &&
              receipt.attempt < 3 &&
              receipt.delayMs >= backoff(receipt.attempt) &&
              receipt.delayMs <= SCORING_TRANSPORT_POLICY.maxRetryAfterMs),
      );
    if (!id || !complete) unresolved += group.length;
  }
  return unresolved;
}

export async function runScoringTransport<
  T extends { providerRequestId: string },
>(input: {
  operation: ScoringOperation;
  receipts: ScoringTransportReceipt[];
  run: () => Promise<T>;
  accept: (result: T) => void;
  checkpoint: () => Promise<void>;
  wait?: (milliseconds: number) => Promise<void>;
  now?: () => number;
}): Promise<T> {
  assertScoringTransportCheckpoint({
    transportPolicy: SCORING_TRANSPORT_POLICY,
    transportPolicySha256: SCORING_TRANSPORT_POLICY_SHA256,
    transportFailures: input.receipts,
  });
  const key = operationKey(input.operation);
  const history = input.receipts.filter(
    (receipt) => operationKey(receipt) === key,
  );
  const last = history.at(-1);
  if (
    history.some(
      (receipt) =>
        receipt.outcome !== "http_error" ||
        !retryable(receipt.statusCode) ||
        receipt.attempt >= SCORING_TRANSPORT_POLICY.maxAttempts ||
        receipt.resolvedByProviderRequestId !== null ||
        receipt.delayMs < backoff(receipt.attempt) ||
        receipt.delayMs > SCORING_TRANSPORT_POLICY.maxRetryAfterMs,
    )
  )
    throw new Error(
      "An unresolved or completed scoring operation cannot be redispatched.",
    );
  const wait =
    input.wait ??
    ((milliseconds) =>
      new Promise((resolve) => setTimeout(resolve, milliseconds)));
  if (last) await wait(last.delayMs);
  for (
    let attempt = history.length + 1;
    attempt <= SCORING_TRANSPORT_POLICY.maxAttempts;
    attempt += 1
  ) {
    const receipt: ScoringTransportReceipt = {
      ...input.operation,
      id: randomUUID(),
      attempt,
      outcome: "started",
      statusCode: null,
      requestId: null,
      delayMs: 0,
      resolvedByProviderRequestId: null,
    };
    input.receipts.push(receipt);
    await input.checkpoint();
    let result: T;
    try {
      result = await input.run();
      if (!safeId.safeParse(result.providerRequestId).success)
        throw new Error(
          "Parsed grading response lacks a safe provider identity.",
        );
    } catch (error) {
      const status = APICallError.isInstance(error)
        ? error.statusCode
        : undefined;
      receipt.statusCode =
        Number.isInteger(status) &&
        status !== undefined &&
        status >= 100 &&
        status <= 599
          ? status
          : null;
      const requestId = APICallError.isInstance(error)
        ? Object.entries(error.responseHeaders ?? {}).find(
            ([name]) => name.toLowerCase() === "x-request-id",
          )?.[1]
        : undefined;
      receipt.requestId = safeId.safeParse(requestId).success
        ? String(requestId)
        : null;
      receipt.outcome = receipt.statusCode === null ? "failed" : "http_error";
      const retryAfter = APICallError.isInstance(error)
        ? Object.entries(error.responseHeaders ?? {}).find(
            ([name]) => name.toLowerCase() === "retry-after",
          )?.[1]
        : undefined;
      let requestedDelay = 0;
      if (retryAfter !== undefined) {
        if (/^\d+$/.test(retryAfter))
          requestedDelay = Number(retryAfter) * 1000;
        else {
          const canonicalDate =
            /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;
          const timestamp = canonicalDate.test(retryAfter)
            ? Date.parse(retryAfter)
            : Number.NaN;
          requestedDelay =
            Number.isFinite(timestamp) &&
            new Date(timestamp).toUTCString() === retryAfter
              ? timestamp - (input.now ?? Date.now)()
              : Number.NaN;
        }
      }
      const delayAllowed =
        Number.isFinite(requestedDelay) &&
        requestedDelay <= SCORING_TRANSPORT_POLICY.maxRetryAfterMs;
      const retry =
        APICallError.isInstance(error) &&
        retryable(receipt.statusCode) &&
        attempt < SCORING_TRANSPORT_POLICY.maxAttempts &&
        delayAllowed;
      receipt.delayMs = retry ? Math.max(backoff(attempt), requestedDelay) : 0;
      await input.checkpoint();
      if (!retry)
        throw new Error(
          receipt.statusCode === null
            ? "Scoring failed without a retryable HTTP response."
            : `Scoring failed with HTTP ${receipt.statusCode}.`,
        );
      await wait(receipt.delayMs);
      continue;
    }
    receipt.outcome = "completed";
    for (const item of input.receipts.filter(
      (item) => operationKey(item) === key,
    ))
      item.resolvedByProviderRequestId = result.providerRequestId;
    input.accept(result);
    await input.checkpoint();
    return result;
  }
  throw new Error("Scoring transport attempts exhausted.");
}
