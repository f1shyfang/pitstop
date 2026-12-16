import "server-only";
import { sql } from "drizzle-orm";
import type { AppDb, AppTx } from "@/lib/db";
import type { PilotRelayBudget } from "./pilot-relay-budget";
/** One original budget bounds every real statement and lock wait, actual
 * Identity reauthorization and COMMIT acknowledgement. This proxy uses the
 * same real transaction; it creates no Actor/capability/settlement context. */
export async function withPilotRelayTransaction<T>(
  db: AppDb,
  budget: PilotRelayBudget,
  run: (tx: AppTx) => Promise<T>,
): Promise<T> {
  budget.remainingMs();
  const result = await db.transaction(async (tx) => {
    const configure = async () => {
      const left = Math.max(1, Math.floor(budget.remainingMs()));
      await tx.execute(
        sql`SELECT set_config('statement_timeout',${String(left)},true),set_config('lock_timeout',${String(left)},true)`,
      );
      budget.remainingMs();
    };
    const execute = async <R>(query: () => PromiseLike<R> | R) => {
      await configure();
      const value = await query();
      budget.remainingMs();
      return value;
    };
    const wrap = (target: object): object =>
      new Proxy(target, {
        get(actual, property) {
          const value = Reflect.get(actual, property, actual);
          if (typeof value !== "function") return value;
          if (property === "then")
            return (
              yes: (value: unknown) => void,
              no: (error: unknown) => void,
            ) =>
              execute(
                () =>
                  new Promise((resolve, reject) =>
                    Reflect.apply(value, actual, [resolve, reject]),
                  ),
              ).then(yes, no);
          return (...args: unknown[]) => {
            const next = Reflect.apply(value, actual, args);
            return next && typeof next === "object" ? wrap(next) : next;
          };
        },
      });
    const bounded = new Proxy(tx, {
      get(actual, property) {
        const value = Reflect.get(actual, property, actual);
        if (typeof value !== "function") return value;
        if (property === "execute")
          return (...args: unknown[]) =>
            execute(() => Reflect.apply(value, actual, args));
        return (...args: unknown[]) => {
          const next = Reflect.apply(value, actual, args);
          return next && typeof next === "object" ? wrap(next) : next;
        };
      },
    });
    const value = await run(bounded);
    await configure();
    return value;
  });
  budget.remainingMs();
  return result;
}
