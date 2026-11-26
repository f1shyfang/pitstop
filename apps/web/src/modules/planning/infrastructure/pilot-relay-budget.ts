import { performance } from "node:perf_hooks";
export type PilotRelayBudget = Readonly<{
  deadlineAtMs: number;
  signal: AbortSignal;
  remainingMs(): number;
  dispose(): void;
}>;
/** One wall/physical cutoff for the whole capability/prepare/execute plan.
 * No per-request renewal and no backward-clock extension. */
export function createPilotRelayBudget(
  deadlineAtMs: number,
  signal?: AbortSignal,
): PilotRelayBudget {
  const at = Date.now(),
    physical = performance.now();
  const initial = Math.min(60000, deadlineAtMs - at);
  if (!Number.isFinite(initial) || initial <= 0)
    throw new Error("planning_original_deadline_exhausted");
  const physicalCutoff = physical + initial,
    wallCutoff = at + initial;
  const controller = new AbortController();
  if (signal?.aborted) controller.abort();
  else
    signal?.addEventListener("abort", () => controller.abort(), {
      once: true,
      signal: controller.signal,
    });
  const timeout = setTimeout(() => controller.abort(), Math.ceil(initial));
  timeout.unref();
  controller.signal.addEventListener("abort", () => clearTimeout(timeout), {
    once: true,
  });
  return Object.freeze({
    dispose: () => controller.abort(),
    deadlineAtMs: wallCutoff,
    signal: controller.signal,
    remainingMs() {
      const remaining = Math.min(
        wallCutoff - Date.now(),
        physicalCutoff - performance.now(),
      );
      if (controller.signal.aborted || remaining <= 0) {
        controller.abort();
        throw new Error("planning_original_deadline_exhausted");
      }
      return remaining;
    },
  });
}
