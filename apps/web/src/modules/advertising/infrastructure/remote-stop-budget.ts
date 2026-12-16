import "server-only";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import type { AppDb, AppTx } from "@/lib/db";

const expired = () =>
  new IdentityError(
    "PROVIDER_UNAVAILABLE",
    "The remote stop database or transport window ended. Read the recorded status before trying again.",
  );

export function createRemoteStopBudget(milliseconds = 30_000) {
  if (
    !Number.isSafeInteger(milliseconds) ||
    milliseconds < 1 ||
    milliseconds > 30_000
  )
    throw new Error("invalid_stop_invocation_budget");
  const started = performance.now(),
    wall = Date.now(),
    signal = AbortSignal.timeout(milliseconds);
  const remaining = () => {
    const left = Math.floor(
      milliseconds - Math.max(performance.now() - started, Date.now() - wall),
    );
    if (left <= 0 || signal.aborted) throw expired();
    return left;
  };
  return { signal, remaining, assert: () => void remaining() };
}
export type RemoteStopBudget = ReturnType<typeof createRemoteStopBudget>;

function boundedTransaction(tx: AppTx, clock: RemoteStopBudget) {
  async function configure() {
    const left = clock.remaining();
    await tx.execute(
      sql`select set_config('statement_timeout',${String(left)},true),set_config('lock_timeout',${String(left)},true)`,
    );
    clock.assert();
  }
  async function run<T>(query: () => PromiseLike<T> | T): Promise<T> {
    await configure();
    const result = await query();
    clock.assert();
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
  const bounded = new Proxy(tx, {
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
  return { tx: bounded, beforeCommit: configure };
}

export async function withRemoteStopTransaction<T>(
  db: AppDb,
  clock: RemoteStopBudget,
  run: (tx: AppTx) => Promise<T>,
): Promise<T> {
  clock.assert();
  let value: T;
  try {
    value = await db.transaction(async (tx) => {
      const bounded = boundedTransaction(tx, clock);
      const result = await run(bounded.tx);
      await bounded.beforeCommit();
      return result;
    });
  } catch (error) {
    let cause: unknown = error;
    for (let i = 0; i < 8 && cause && typeof cause === "object"; i++) {
      if ("code" in cause && (cause.code === "57014" || cause.code === "55P03"))
        throw expired();
      cause = "cause" in cause ? cause.cause : null;
    }
    throw error;
  }
  clock.assert();
  return value;
}
