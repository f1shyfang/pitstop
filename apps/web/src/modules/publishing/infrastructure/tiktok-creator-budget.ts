import "server-only";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { AppDb, AppTx } from "@/lib/db";

const expired = () =>
  new IdentityError(
    "PROVIDER_UNAVAILABLE",
    "The original creator review window ended. Read the latest creator details again; no video was sent.",
  );
/** One original ten-second budget covers identity, locks, provider read and the
 * immutable receipt. It is never renewed after a provider acknowledgement. */
export function createTikTokCreatorBudget(callerSignal?: AbortSignal) {
  const wall = Date.now(),
    monotonic = performance.now(),
    controller = new AbortController();
  const abort = () => controller.abort();
  callerSignal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 10_000);
  if (callerSignal?.aborted) abort();
  const remaining = () => {
    const left = Math.floor(
      10_000 - Math.max(Date.now() - wall, performance.now() - monotonic),
    );
    if (left <= 0 || controller.signal.aborted) throw expired();
    return left;
  };
  return {
    deadlineAtMs: wall + 10_000,
    signal: controller.signal,
    remaining,
    assert: () => void remaining(),
    close() {
      clearTimeout(timer);
      callerSignal?.removeEventListener("abort", abort);
      controller.abort();
    },
  };
}
export type TikTokCreatorBudget = ReturnType<typeof createTikTokCreatorBudget>;

/** Apply remaining SQL timeout before each awaited query on the same physical
 * AppTx, including shared Identity and vault builders. No nested transaction. */
export async function withTikTokCreatorTransaction<T>(
  db: AppDb,
  budget: TikTokCreatorBudget,
  run: (tx: AppTx) => Promise<T>,
): Promise<T> {
  budget.assert();
  try {
    const value = await db.transaction(async (tx) => {
      const configure = async () => {
        const left = budget.remaining();
        await tx.execute(
          sql`SELECT set_config('statement_timeout',${String(left)},true),set_config('lock_timeout',${String(left)},true)`,
        );
        budget.assert();
      };
      async function execute<R>(query: () => PromiseLike<R> | R): Promise<R> {
        await configure();
        const result = await query();
        budget.assert();
        return result;
      }
      const wrap = (builder: object): object =>
        new Proxy(builder, {
          get(target, property) {
            const value = Reflect.get(target, property, target);
            if (typeof value !== "function") return value;
            if (property === "then")
              return (
                resolve: (value: unknown) => void,
                reject: (error: unknown) => void,
              ) =>
                execute(
                  () =>
                    new Promise((yes, no) =>
                      Reflect.apply(value, target, [yes, no]),
                    ),
                ).then(resolve, reject);
            return (...args: unknown[]) => {
              const result = Reflect.apply(value, target, args);
              return result && typeof result === "object"
                ? wrap(result)
                : result;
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
            const result = Reflect.apply(value, target, args);
            return result && typeof result === "object" ? wrap(result) : result;
          };
        },
      });
      const result = await run(bounded);
      await configure(); // Remaining original timeout also covers COMMIT guards.
      return result;
    });
    budget.assert(); // A late acknowledgement never permits a fresh HTTP phase.
    return value;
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
