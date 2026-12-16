export class BrandMutationKeys {
  private readonly keys = new Map<
    string,
    { key: string; command: Record<string, unknown> }
  >();

  begin(
    path: string,
    method: string,
    body: Record<string, unknown>,
    expectedRevision: number,
  ): { key: string; command: Record<string, unknown> } {
    const intent = JSON.stringify([path, method, body]);
    const prior = this.keys.get(intent);
    if (prior) return prior;
    const attempt = {
      key: crypto.randomUUID(),
      command: { expectedRevision, ...body },
    };
    this.keys.set(intent, attempt);
    return attempt;
  }

  complete(
    path: string,
    method: string,
    body: Record<string, unknown>,
    key?: string,
  ): void {
    const intent = JSON.stringify([path, method, body]);
    if (key === undefined || this.keys.get(intent)?.key === key)
      this.keys.delete(intent);
  }

  clear(): void {
    this.keys.clear();
  }
}

export type CompletionToken = { workspaceKey: string; instance: number };

export function isCompletionCurrent(
  token: CompletionToken,
  workspaceKey: string,
  instance: number,
): boolean {
  return token.workspaceKey === workspaceKey && token.instance === instance;
}

export function preferNewerRevision<T extends { revision: number }>(
  current: T | null,
  incoming: T,
): T {
  return current && current.revision > incoming.revision ? current : incoming;
}

export function mutationRequestOptions(
  method: string,
  body: Record<string, unknown>,
  idempotencyKey: string,
): RequestInit {
  return {
    method,
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify(body),
  };
}

export type RefreshAdmissionFailure =
  | { kind: "active_job"; existingJobId: string }
  | { kind: "rate_limited"; retryAfterSeconds: number }
  | null;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

/** Read only the typed, safe admission details from the shared API error. */
export function refreshAdmissionFailure(
  error: unknown,
): RefreshAdmissionFailure {
  if (!error || typeof error !== "object") return null;
  const candidate = error as {
    code?: unknown;
    status?: unknown;
    fields?: unknown;
  };
  if (!candidate.fields || typeof candidate.fields !== "object") return null;
  const fields = candidate.fields as Record<string, unknown>;
  if (
    candidate.status === 409 &&
    candidate.code === "CONFLICT" &&
    typeof fields.existingJobId === "string" &&
    uuidPattern.test(fields.existingJobId)
  ) {
    return { kind: "active_job", existingJobId: fields.existingJobId };
  }
  if (candidate.status !== 429 || candidate.code !== "RATE_LIMITED")
    return null;
  const rawSeconds = fields.retryAfterSeconds;
  const seconds =
    typeof rawSeconds === "number"
      ? rawSeconds
      : typeof rawSeconds === "string" && /^\d+$/u.test(rawSeconds)
        ? Number(rawSeconds)
        : Number.NaN;
  if (!Number.isSafeInteger(seconds) || seconds < 1 || seconds > 3600)
    return null;
  return { kind: "rate_limited", retryAfterSeconds: seconds };
}

export function remainingRetrySeconds(untilMs: number, nowMs = Date.now()) {
  if (!Number.isFinite(untilMs) || !Number.isFinite(nowMs)) return 0;
  return Math.max(0, Math.ceil((untilMs - nowMs) / 1_000));
}
