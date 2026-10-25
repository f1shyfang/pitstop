import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { withPerformanceTx } from "./database";

describe("Performance SQL adapter", () => {
  it("binds dates as ISO strings and decodes timestamp result columns", async () => {
    const compiled: ReturnType<PgDialect["sqlToQuery"]>[] = [];
    const transaction = {
      execute: vi.fn(async (query: Parameters<PgDialect["sqlToQuery"]>[0]) => {
        compiled.push(new PgDialect().sqlToQuery(query));
        return [{ interval_start: "2026-01-01T00:00:00.000Z" }];
      }),
    } as unknown as AppTx;
    const at = new Date("2026-01-01T00:00:00.000Z");

    const rows = await withPerformanceTx(
      transaction,
      (sql) => sql`SELECT ${at} AS interval_start`,
    );

    expect(compiled[0]?.params).toEqual([at.toISOString()]);
    expect(rows[0]?.interval_start).toEqual(at);
  });

  it("serializes uuid arrays as PostgreSQL arrays instead of adjacent scalars", async () => {
    const compiled: ReturnType<PgDialect["sqlToQuery"]>[] = [];
    const transaction = {
      execute: vi.fn(async (query: Parameters<PgDialect["sqlToQuery"]>[0]) => {
        compiled.push(new PgDialect().sqlToQuery(query));
        return [];
      }),
    } as unknown as AppTx;

    const values = [
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    ];
    for (const array of [[], [values[0]], values]) {
      await withPerformanceTx(
        transaction,
        (sql) =>
          sql`SELECT id FROM performance_sources WHERE id=ANY(${sql.array(array)}::uuid[])`,
      );
    }

    expect(compiled[0]?.sql).toContain("ANY(ARRAY[]::uuid[])");
    expect(compiled[1]?.sql).toContain("ANY(ARRAY[$1]::uuid[])");
    expect(compiled[2]?.sql).toContain("ANY(ARRAY[$1, $2]::uuid[])");
    expect(compiled.map((query) => query.params)).toEqual([
      [],
      [values[0]],
      values,
    ]);
  });

  it("binds positional arrays atomically for raw repository queries", async () => {
    const compiled: ReturnType<PgDialect["sqlToQuery"]>[] = [];
    const transaction = {
      execute: vi.fn(async (query: Parameters<PgDialect["sqlToQuery"]>[0]) => {
        compiled.push(new PgDialect().sqlToQuery(query));
        return [];
      }),
    } as unknown as AppTx;
    const ids = [
      "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    ];

    await withPerformanceTx(transaction, (sql) =>
      sql.unsafe(
        "SELECT id FROM performance_sources WHERE id=ANY($1::uuid[])",
        [ids],
      ),
    );

    expect(compiled[0]?.sql).toContain("ANY($1::uuid[])");
    expect(compiled[0]?.params).toEqual([ids]);
  });
});
