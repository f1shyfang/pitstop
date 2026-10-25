import { type SQL, sql } from "drizzle-orm";
import type { PlanningSqlConnection } from "./postgres-repository";

/**
 * Adapts numbered SQL statements to Drizzle placeholders while preserving the
 * caller's transaction. Callers pass the execute function from the same AppTx;
 * this helper never opens a connection or starts a transaction.
 */
export function createPlanningSqlConnection(
  execute: (statement: SQL) => Promise<unknown>,
): PlanningSqlConnection {
  return {
    async query<T>(statement: string, parameters: readonly unknown[] = []) {
      const fragments: SQL[] = [];
      const placeholder = /\$(\d+)/gu;
      let offset = 0;
      for (const match of statement.matchAll(placeholder)) {
        const index = match.index ?? 0;
        fragments.push(sql.raw(statement.slice(offset, index)));
        const parameter = parameters[Number(match[1]) - 1];
        fragments.push(sql`${parameter}`);
        offset = index + match[0].length;
      }
      fragments.push(sql.raw(statement.slice(offset)));
      const result = await execute(sql.join(fragments, sql.empty()));
      const rows = Array.isArray(result)
        ? result
        : result &&
            typeof result === "object" &&
            "rows" in result &&
            Array.isArray(result.rows)
          ? result.rows
          : Array.from(result as Iterable<T>);
      return { rows: rows as T[] };
    },
  };
}
