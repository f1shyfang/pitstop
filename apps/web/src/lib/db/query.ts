import "server-only";
import { type SQL, type SQLChunk, sql } from "drizzle-orm";
import type { AppTx } from ".";

/** Internal owned SQL only. Values remain separate driver parameters, including
 * repeated positions, native arrays and ISO timestamps. No new connection/tx. */
export function parameterizedStatement(
  query: string,
  values: readonly unknown[],
): SQL {
  const parts: SQLChunk[] = [];
  let start = 0,
    i = 0,
    quote = "",
    dollar = "",
    line = false,
    block = 0;
  while (i < query.length) {
    const c = query[i],
      n = query[i + 1];
    if (line) {
      if (c === "\n") line = false;
      i++;
      continue;
    }
    if (block) {
      if (c === "/" && n === "*") {
        block++;
        i += 2;
      } else if (c === "*" && n === "/") {
        block--;
        i += 2;
      } else i++;
      continue;
    }
    if (dollar) {
      if (query.startsWith(dollar, i)) {
        i += dollar.length;
        dollar = "";
      } else i++;
      continue;
    }
    if (quote) {
      if (c === quote) {
        if (n === quote) i += 2;
        else {
          quote = "";
          i++;
        }
      } else i++;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      i++;
      continue;
    }
    if (c === "-" && n === "-") {
      line = true;
      i += 2;
      continue;
    }
    if (c === "/" && n === "*") {
      block = 1;
      i += 2;
      continue;
    }
    if (c === "$") {
      const tag = /^(?:\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$)/.exec(query.slice(i));
      if (tag) {
        dollar = tag[0];
        i += dollar.length;
        continue;
      }
      const match = /^\$(\d+)/.exec(query.slice(i));
      if (match) {
        const index = Number(match[1]) - 1;
        if (!Number.isSafeInteger(index) || index < 0 || index >= values.length)
          throw new Error("Invalid SQL parameter index");
        const raw = values[index];
        if (
          raw === undefined ||
          typeof raw === "function" ||
          typeof raw === "symbol"
        )
          throw new Error("Invalid SQL parameter value");
        const value = raw instanceof Date ? raw.toISOString() : raw;
        parts.push(sql.raw(query.slice(start, i)), sql.param(value));
        i += match[0].length;
        start = i;
        continue;
      }
    }
    i++;
  }
  parts.push(sql.raw(query.slice(start)));
  return sql.join(parts, sql.empty());
}
export function queryInTransaction(tx: AppTx) {
  // Projection generics describe the selected columns of owned SQL; the supplied
  // transaction is the actual AppTx, never an independent connection or cast.
  async function query<T extends Record<string, unknown>>(
    statement: string,
    params?: unknown[],
  ): Promise<T[]>;
  async function query(
    statement: string,
    params: unknown[] = [],
  ): Promise<Record<string, unknown>[]> {
    return Array.from(
      await tx.execute(parameterizedStatement(statement, params)),
    );
  }
  return { query };
}
