import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import { withPerformanceTx } from "./database";

describe("shared Performance transaction adapter", () => {
  it("executes repository SQL on the supplied AppTx instead of opening a private connection", async () => {
    const rows = [{ id: "bound", verified_at: "2026-01-01T00:00:00.000Z" }];
    const transaction = { execute: vi.fn(async () => rows) };
    const result = await withPerformanceTx(
      transaction,
      (query) => query`select ${7} as value`,
    );
    expect(result[0].id).toBe("bound");
    expect(result[0].verified_at).toBeInstanceOf(Date);
    expect(transaction.execute).toHaveBeenCalledTimes(1);
  });

  it("reuses the same shared AppTx for nested repository transaction scopes", async () => {
    const transaction = { execute: vi.fn(async () => []) };
    await withPerformanceTx(transaction, (query) =>
      query.begin(
        "repeatable read",
        async (nested) => nested`select ${"same-transaction"}`,
      ),
    );
    expect(transaction.execute).toHaveBeenCalledTimes(1);
  });

  it("encodes Date parameters for postgres-js and restores raw timestamp columns", async () => {
    const date = new Date("2026-01-01T00:00:00.123Z");
    const execute = vi.fn(async (_query: SQL) => [
      { verified_at: date.toISOString() },
    ]);
    const transaction = {
      execute,
    };
    const rows = await withPerformanceTx(
      transaction,
      (query) => query`select ${date} as verified_at`,
    );
    const statement = execute.mock.calls[0]?.[0];
    if (!statement) throw new Error("AppTx.execute was not invoked");
    const compiled = new PgDialect().sqlToQuery(statement);
    expect(compiled.params).toContain(date.toISOString());
    expect(rows[0].verified_at).toEqual(date);
  });
});
