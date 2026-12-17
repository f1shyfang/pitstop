import type { SQL } from "drizzle-orm";
import type { AppDb } from "@/lib/db";

/**
 * Adapt the embedded driver's QueryResult to the postgres-js RowList contract
 * exposed by production AppTx.execute. Planning and Creative production
 * adapters consume that row-list directly, so keep this bridge at the test
 * driver boundary instead of teaching either adapter about PGlite results.
 */
function postgresJsAppTx(tx: object): object {
  return new Proxy(tx, {
    get(target, property) {
      if (property === "execute") {
        return async (statement: SQL) => {
          const execute = Reflect.get(target, property, target) as (
            statement: SQL,
          ) => Promise<unknown>;
          const result = await execute.call(target, statement);
          if (Array.isArray(result)) return result;
          if (
            result &&
            typeof result === "object" &&
            "rows" in result &&
            Array.isArray(result.rows)
          )
            return result.rows;
          throw new Error("PGlite returned an unsupported execute result.");
        };
      }
      return Reflect.get(target, property, target);
    },
  });
}

export function asPostgresJsTestDatabase(pgliteAppDb: AppDb): AppDb {
  return new Proxy(pgliteAppDb, {
    get(target, property, receiver) {
      if (property === "transaction") {
        return (
          work: (tx: unknown) => Promise<unknown>,
          ...options: [Parameters<AppDb["transaction"]>[1]?]
        ) =>
          Reflect.get(target, property, target).call(
            target,
            (tx: object) => work(postgresJsAppTx(tx)),
            ...options,
          );
      }
      return Reflect.get(target, property, receiver);
    },
  }) as AppDb;
}
