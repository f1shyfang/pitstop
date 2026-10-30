import "server-only";
import { sql as drizzleSql, type SQL } from "drizzle-orm";
import { type AppTx, getDb } from "@/lib/db";

type PerformanceCell =
  | string
  | number
  | bigint
  | boolean
  | Date
  | null
  | Record<string, unknown>
  | readonly unknown[]
  | Uint8Array;
type Rows = Record<string, PerformanceCell>[];
const timestampColumn =
  /(?:_at|_start|_end|_through|^start$|^end$|^from$|^to$|^oldest$)/i;

function normalizeRows(result: unknown): Rows {
  if (!Array.isArray(result))
    throw new TypeError("Performance query did not return a row array.");
  return result.map((row) => {
    if (typeof row !== "object" || row === null || Array.isArray(row))
      throw new TypeError("Performance query returned a malformed row.");
    const cells = Object.entries(row).map(([key, value]) => {
      const cell =
        typeof value === "string" && timestampColumn.test(key)
          ? new Date(value)
          : value;
      if (
        cell === null ||
        typeof cell === "string" ||
        typeof cell === "number" ||
        typeof cell === "bigint" ||
        typeof cell === "boolean" ||
        cell instanceof Date ||
        cell instanceof Uint8Array ||
        (typeof cell === "object" && cell !== null)
      )
        return [key, cell] as const;
      throw new TypeError(
        `Performance query returned an invalid ${key} value.`,
      );
    });
    return Object.fromEntries(cells) as Record<string, PerformanceCell>;
  });
}

export function performanceDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number")
    return new Date(value);
  throw new TypeError("Performance query returned an invalid timestamp.");
}

export function performanceString(value: unknown): string {
  if (typeof value !== "string")
    throw new TypeError("Performance query returned an invalid text value.");
  return value;
}

export function performanceBigInt(value: unknown): bigint {
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "boolean"
  )
    return BigInt(value);
  throw new TypeError("Performance query returned an invalid integer value.");
}

const encodeValue = (value: unknown) =>
  value instanceof Date ? value.toISOString() : value;
const parameter = (value: unknown) =>
  drizzleSql`${drizzleSql.param(encodeValue(value))}`;
export type PerformanceQuery = {
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<Rows>;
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

function isAppTransaction(value: unknown): value is AppTx {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { execute?: unknown }).execute === "function"
  );
}

function isSql(value: unknown): value is SQL {
  return typeof value === "object" && value !== null && "queryChunks" in value;
}

/** Uses the shared Drizzle transaction when supplied; otherwise opens one. */
export function withPerformanceTx<T>(
  transaction: unknown,
  callback: (query: PerformanceQuery) => Promise<T>,
): Promise<T> {
  if (transaction !== undefined && transaction !== null) {
    if (!isAppTransaction(transaction))
      throw new TypeError("Performance transaction must support execute.");
    return callback(queryFor(transaction));
  }
  return getDb().transaction((tx) => callback(queryFor(tx)));
}
