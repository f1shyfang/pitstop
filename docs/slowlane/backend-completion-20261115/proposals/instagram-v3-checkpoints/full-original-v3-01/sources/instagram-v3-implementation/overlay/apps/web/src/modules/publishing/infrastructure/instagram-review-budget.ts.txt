import "server-only";
import { performance } from "node:perf_hooks";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { AppDb, AppTx } from "@/lib/db";
import { INSTAGRAM_REVIEW_WINDOW_MS } from "../application/instagram-review-contract";

const expired = () =>
  new IdentityError(
    "PROVIDER_UNAVAILABLE",
    "This original Instagram review window ended. Start a fresh review; no publication was sent.",
  );
export function createInstagramReviewBudget(callerSignal?: AbortSignal) {
  if (callerSignal !== undefined && !(callerSignal instanceof AbortSignal))
    throw expired();
  const wall = Date.now(),
    physical = performance.now(),
    controller = new AbortController();
  const abort = () => controller.abort();
  callerSignal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, INSTAGRAM_REVIEW_WINDOW_MS);
  if (callerSignal?.aborted) abort();
  const remaining = () => {
    const left = Math.floor(
      INSTAGRAM_REVIEW_WINDOW_MS -
        Math.max(Date.now() - wall, performance.now() - physical),
    );
    if (!Number.isFinite(left) || left <= 0 || controller.signal.aborted)
      throw expired();
    return left;
  };
  return Object.freeze({
    deadlineAtMs: wall + INSTAGRAM_REVIEW_WINDOW_MS,
    signal: controller.signal,
    remaining,
    assert: () => void remaining(),
    close() {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", abort);
      controller.abort();
    },
  });
}
export type InstagramReviewBudget = ReturnType<
  typeof createInstagramReviewBudget
>;

/** This wrapper preserves the one original physical and wall budget on every
 * real query builder and Identity/vault await, then gates COMMIT acknowledgement. */
export async function withInstagramReviewTransaction<T>(
  db: AppDb,
  budget: InstagramReviewBudget,
  run: (tx: AppTx) => Promise<T>,
): Promise<T> {
  budget.assert();
  try {
    const result = await db.transaction(async (tx) => {
      const configure = async () => {
        const left = budget.remaining();
        await tx.execute(
          sql`SELECT set_config('statement_timeout',${String(left)},true),set_config('lock_timeout',${String(left)},true)`,
        );
        budget.assert();
      };
      const execute = async <R>(query: () => PromiseLike<R> | R) => {
        await configure();
        const value = await query();
        budget.assert();
        return value;
      };
      const wrap = (builder: object): object =>
        new Proxy(builder, {
          get(target, property) {
            const value = Reflect.get(target, property, target);
            if (typeof value !== "function") return value;
            if (property === "then")
              return (
                yes: (value: unknown) => void,
                no: (error: unknown) => void,
              ) =>
                execute(
                  () =>
                    new Promise((resolve, reject) =>
                      Reflect.apply(value, target, [resolve, reject]),
                    ),
                ).then(yes, no);
            return (...args: unknown[]) => {
              const next = Reflect.apply(value, target, args);
              return next && typeof next === "object" ? wrap(next) : next;
            };
          },
        });
      const bounded = new Proxy(tx, {
        get(target, property) {
          const value = Reflect.get(target, property, target);
          if (typeof value !== "function") return value;
          if (property === "execute")
            return (...args: unknown[]) =>
              execute(() => Reflect.apply(value, target, args));
          return (...args: unknown[]) => {
            const next = Reflect.apply(value, target, args);
            return next && typeof next === "object" ? wrap(next) : next;
          };
        },
      });
      const value = await run(bounded);
      await configure();
      return value;
    });
    budget.assert();
    return result;
  } catch (error) {
    let cause: unknown = error;
    for (
      let depth = 0;
      depth < 8 && cause && typeof cause === "object";
      depth++
    ) {
      if ("code" in cause && ["57014", "55P03"].includes(String(cause.code)))
        throw expired();
      cause = "cause" in cause ? cause.cause : null;
    }
    budget.assert();
    throw error;
  }
}
