import { describe, expect, it, vi } from "vitest";
import { withPerformanceTx } from "./database";

describe("shared Performance transaction adapter", () => {
  it("executes repository SQL on the supplied AppTx instead of opening a private connection", async () => {
    const rows = [{ id: "bound" }];
    const transaction = { execute: vi.fn(async () => rows) };
    const result = await withPerformanceTx(
      transaction,
      (query) => query`select ${7} as value`,
    );
    expect(result).toBe(rows);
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
});
