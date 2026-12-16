import "server-only";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { AppDb, AppTx } from "@/lib/db";

export function createInstagramCopyBudget(
  signal?: AbortSignal,
  durationMs = 50_000,
) {
  const started = performance.now(),
    deadline = Date.now() + durationMs;
  const boundedSignal = AbortSignal.any([
    AbortSignal.timeout(durationMs),
    ...(signal ? [signal] : []),
  ]);
  return {
    signal: boundedSignal,
    remaining() {
      const left = Math.floor(
        Math.min(
          deadline - Date.now(),
          durationMs - (performance.now() - started),
        ),
      );
      if (left <= 0 || boundedSignal.aborted)
        throw new IdentityError(
          "PROVIDER_UNAVAILABLE",
          "The Instagram preparation window ended. Retry the same preparation request.",
        );
      return left;
    },
  };
}
export type InstagramCopyBudget = ReturnType<typeof createInstagramCopyBudget>;

function boundedTransaction(tx: AppTx, budget: InstagramCopyBudget): AppTx {
  async function run<T>(query: () => PromiseLike<T> | T): Promise<T> {
    const left = budget.remaining();
    await tx.execute(
      sql`select set_config('statement_timeout',${String(left)},true),set_config('lock_timeout',${String(left)},true)`,
    );
    budget.remaining();
    const result = await query();
    budget.remaining();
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
            run(
              () =>
                new Promise((yes, no) => {
                  Reflect.apply(value, target, [yes, no]);
                }),
            ).then(resolve, reject);
        return (...args: unknown[]) => {
          const result = Reflect.apply(value, target, args);
          return result && typeof result === "object" ? wrap(result) : result;
        };
      },
    });
  return new Proxy(tx, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      if (property === "execute")
        return (...args: unknown[]) =>
          run(() => Reflect.apply(value, target, args));
      return (...args: unknown[]) => {
        const result = Reflect.apply(value, target, args);
        return result && typeof result === "object" ? wrap(result) : result;
      };
    },
  });
}

export async function withInstagramCopyTransaction<T>(
  db: AppDb,
  budget: InstagramCopyBudget,
  run: (tx: AppTx) => Promise<T>,
): Promise<T> {
  budget.remaining();
  let value: T;
  try {
    value = await db.transaction(async (raw) => {
      const tx = boundedTransaction(raw, budget);
      const result = await run(tx);
      await tx.execute(sql`SELECT 1`);
      budget.remaining();
      return result;
    });
  } catch (error) {
    let cause: unknown = error;
    for (let i = 0; i < 8 && cause && typeof cause === "object"; i++) {
      if ("code" in cause && (cause.code === "57014" || cause.code === "55P03"))
        throw new IdentityError(
          "PROVIDER_UNAVAILABLE",
          "The Instagram preparation could not acquire its database window. Retry the same preparation request.",
        );
      cause = "cause" in cause ? cause.cause : null;
    }
    throw error;
  }
  budget.remaining();
  return value;
}
