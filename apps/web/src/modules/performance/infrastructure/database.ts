import "server-only";
import { sql as drizzleSql, type SQL } from "drizzle-orm";
import { type AppTx, getDb } from "@/lib/db";

// Dynamic SQL results are validated at the repository boundary; Drizzle's raw
// execute type otherwise erases column names to unknown.
// biome-ignore lint/suspicious/noExplicitAny: Driver rows are dynamically shaped; each query is narrowed by its repository operation.
type Rows = Record<string, any>[];
const timestampColumn =
  /(?:_at|_start|_end|_through|^start$|^end$|^from$|^to$|^oldest$)/i;

function normalizeRows(result: unknown): Rows {
  if (!Array.isArray(result)) return result as Rows;
  return result.map((row) => {
    if (typeof row !== "object" || row === null) return row;
    return Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        typeof value === "string" && timestampColumn.test(key)
          ? new Date(value)
          : value,
      ]),
    );
  });
}
const encodeValue = (value: unknown) =>
  value instanceof Date ? value.toISOString() : value;
const parameter = (value: unknown) =>
  drizzleSql`${drizzleSql.param(encodeValue(value))}`;
export type PerformanceQuery = {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<Rows>;
  begin<T>(callback: (query: PerformanceQuery) => Promise<T>): Promise<T>;
  begin<T>(
    options: string,
    callback: (query: PerformanceQuery) => Promise<T>,
  ): Promise<T>;
  unsafe(text: string, values?: readonly unknown[]): Promise<Rows>;
  json(value: unknown): SQL;
  array(values: readonly unknown[]): SQL;
};

function queryFor(tx: AppTx): PerformanceQuery {
  const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const fragments: SQL[] = [];
    for (let index = 0; index < strings.length; index++) {
      if (strings[index]) fragments.push(drizzleSql.raw(strings[index]));
      if (index < values.length) {
        const value = values[index];
        fragments.push(isSql(value) ? value : parameter(value));
      }
    }
    return tx
      .execute(drizzleSql.join(fragments))
      .then(normalizeRows) as unknown as Promise<Rows>;
  };
  const query = tag as unknown as PerformanceQuery;
  query.begin = (
    first: string | ((query: PerformanceQuery) => Promise<unknown>),
    second?: (query: PerformanceQuery) => Promise<unknown>,
  ) => {
    // Nested repository transactions intentionally reuse the Identity transaction.
    return (typeof first === "function" ? first : second)?.(
      query,
    ) as Promise<never>;
  };
  query.unsafe = (text: string, values: readonly unknown[] = []) => {
    const fragments: SQL[] = [];
    const token = /\$(\d+)/g;
    let offset = 0;
    for (const match of text.matchAll(token)) {
      const index = match.index ?? 0;
      if (index > offset)
        fragments.push(drizzleSql.raw(text.slice(offset, index)));
      const value = values[Number(match[1]) - 1];
      fragments.push(parameter(value));
      offset = index + match[0].length;
    }
    if (offset < text.length)
      fragments.push(drizzleSql.raw(text.slice(offset)));
    return tx
      .execute(drizzleSql.join(fragments))
      .then(normalizeRows) as unknown as Promise<Rows>;
  };
  query.json = (value: unknown) => drizzleSql`${JSON.stringify(value)}::jsonb`;
  query.array = (values: readonly unknown[]) =>
    drizzleSql`ARRAY[${drizzleSql.join(
      values.map((value) => drizzleSql`${encodeValue(value)}`),
      drizzleSql.raw(", "),
    )}]`;
  return query;
}

function isSql(value: unknown): value is SQL {
  return typeof value === "object" && value !== null && "queryChunks" in value;
}

/** Uses the shared Drizzle transaction when supplied; otherwise opens one. */
export function withPerformanceTx<T>(
  transaction: unknown,
  callback: (query: PerformanceQuery) => Promise<T>,
): Promise<T> {
  if (transaction) return callback(queryFor(transaction as AppTx));
  return getDb().transaction((tx) => callback(queryFor(tx)));
}
