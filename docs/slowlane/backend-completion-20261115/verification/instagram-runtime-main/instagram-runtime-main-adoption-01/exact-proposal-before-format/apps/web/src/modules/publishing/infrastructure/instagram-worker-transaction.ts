import "server-only";
import { sql } from "drizzle-orm";
import type { AppDb, AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import {
  assertPublicationBudget,
  type PublicationBudget,
  PublicationBudgetError,
} from "../application/pilot-publication-contract";
/** Every query/Identity/vault builder uses the SAME original batch budget.
 * A commit acknowledgement may arrive after expiry: return the acknowledged
 * durable phase so its executor can record genuine zero-HTTP nonsubmission.
 * No caller may dispatch before the separate post-ack original-budget gate. */
export async function withInstagramWorkerTransaction<T>(
  db: AppDb,
  capability: ServiceCapability,
  budget: PublicationBudget,
  run: (tx: AppTx) => Promise<T>,
): Promise<T> {
  assertServiceCapability(capability, "publishing.jobs.run");
  const remaining = () => Math.floor(assertPublicationBudget(budget));
  remaining();
  try {
    return await db.transaction(async (tx) => {
      const configure = async () => {
        const left = remaining();
        await tx.execute(
          sql`SELECT set_config('statement_timeout',${String(left)},true),set_config('lock_timeout',${String(left)},true)`,
        );
        remaining();
      };
      const execute = async <R>(query: () => R | PromiseLike<R>) => {
        await configure();
        const value = await query();
        remaining();
        return value;
      };
      const wrap = (builder: object): object =>
        new Proxy(builder, {
          get(target, property) {
            const value = Reflect.get(target, property, target);
            if (typeof value !== "function") return value;
            if (property === "then")
              return (yes: (v: unknown) => void, no: (e: unknown) => void) =>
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
  } catch (error) {
    let cause: unknown = error;
    for (let n = 0; n < 8 && cause && typeof cause === "object"; n++) {
      if ("code" in cause && ["57014", "55P03"].includes(String(cause.code)))
        throw new PublicationBudgetError();
      cause = "cause" in cause ? cause.cause : null;
    }
    throw error;
  }
}
