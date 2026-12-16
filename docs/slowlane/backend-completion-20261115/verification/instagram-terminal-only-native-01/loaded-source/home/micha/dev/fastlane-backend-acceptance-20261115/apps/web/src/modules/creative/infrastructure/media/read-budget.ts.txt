/** Optional distribution-read budget. Existing callers retain the storage
 * adapter's own finite cap; supplied callers can only shorten that cap. */
export type MediaReadBudget = Readonly<{
  deadlineAtMs: number;
  signal?: AbortSignal;
}>;
export async function withMediaReadBudget<T>(
  budget: MediaReadBudget | undefined,
  ownCapMs: number,
  run: (signal: AbortSignal) => Promise<T>,
  onCancel?: () => void,
  onLate?: (value: T) => void,
): Promise<T> {
  if (
    !Number.isSafeInteger(ownCapMs) ||
    ownCapMs <= 0 ||
    (budget && !Number.isSafeInteger(budget.deadlineAtMs))
  )
    throw new TypeError("Invalid private media read deadline.");
  const deadline = Math.min(
      Date.now() + ownCapMs,
      budget?.deadlineAtMs ?? Infinity,
    ),
    remaining = deadline - Date.now();
  if (budget?.signal?.aborted || remaining <= 0) {
    onCancel?.();
    throw new Error("Private media read deadline exhausted.");
  }
  const controller = new AbortController();
  let cancelled = false,
    rejectInterrupted!: (error: Error) => void;
  const interrupted = new Promise<never>((_resolve, reject) => {
    rejectInterrupted = reject;
  });
  void interrupted.catch(() => undefined);
  const cancel = () => {
    if (cancelled) return;
    cancelled = true;
    controller.abort();
    onCancel?.();
    rejectInterrupted(new Error("Private media read deadline exhausted."));
  };
  const timer = setTimeout(cancel, remaining);
  budget?.signal?.addEventListener("abort", cancel, { once: true });
  try {
    if (budget?.signal?.aborted || Date.now() >= deadline) {
      cancel();
      throw new Error("Private media read deadline exhausted.");
    }
    const pending = run(controller.signal).then((value) => {
      if (cancelled || budget?.signal?.aborted || Date.now() >= deadline) {
        onLate?.(value);
        cancel();
        throw new Error("Private media read deadline exhausted.");
      }
      return value;
    });
    return await Promise.race([pending, interrupted]);
  } finally {
    clearTimeout(timer);
    budget?.signal?.removeEventListener("abort", cancel);
  }
}
