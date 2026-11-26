import "server-only";

import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { remainingConsentJobBudget } from "./consent-job-budget";

export function performanceWorkerTransaction(
  tx: AppTx,
  deadline: number,
): AppTx {
  remainingConsentJobBudget(deadline);
  async function run<T>(query: () => PromiseLike<T> | T): Promise<T> {
    const remaining = remainingConsentJobBudget(deadline);
    await tx.execute(
      sql`select set_config('statement_timeout',${String(remaining)},true),set_config('lock_timeout',${String(remaining)},true)`,
    );
    remainingConsentJobBudget(deadline);
    const result = await query();
    remainingConsentJobBudget(deadline);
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
                new Promise((yes, no) =>
                  Reflect.apply(value, target, [yes, no]),
                ),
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
