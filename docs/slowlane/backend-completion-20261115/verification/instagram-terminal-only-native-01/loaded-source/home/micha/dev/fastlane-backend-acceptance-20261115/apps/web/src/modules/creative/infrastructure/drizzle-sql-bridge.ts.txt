import { sql as drizzleSql } from "drizzle-orm";

export function creativeSqlRows<T>(result: unknown): T[] {
  if (Array.isArray(result)) return result as T[];
  if (
    result &&
    typeof result === "object" &&
    Array.isArray((result as { rows?: unknown }).rows)
  ) {
    return (result as { rows: T[] }).rows;
  }
  if (
    result &&
    typeof (result as Iterable<T>)[Symbol.iterator] === "function"
  ) {
    return Array.from(result as Iterable<T>);
  }
  return [];
}

/** Turns the owned `$n` statements into Drizzle SQL with each value kept as one driver parameter. */
export function creativeSqlStatement(
  query: string,
  values: readonly unknown[],
) {
  const parts = query.split(/(\$\d+)/g).filter(Boolean);
  const result = parts.map((part) => {
    const match = part.match(/^\$(\d+)$/);
    if (!match) return drizzleSql.raw(part);
    const index = Number(match[1]) - 1;
    if (!Number.isInteger(index) || index < 0 || index >= values.length)
      throw new Error("Invalid Creative SQL parameter reference.");
    const value =
      values[index] instanceof Date
        ? values[index].toISOString()
        : values[index];
    return Array.isArray(value)
      ? drizzleSql.param(value)
      : drizzleSql`${value}`;
  });
  return drizzleSql.join(result, drizzleSql.empty());
}
