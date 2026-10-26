import { describe, expect, it } from "vitest";
import {
  acquirePostgresJsReservedSession,
  type CancelableQuery,
  CanonicalHoldError,
  type CanonicalSession,
  type QueryResult,
  readPinnedBackendPid,
  withExplicitTransaction,
} from "./canonical-driver";

function promiseRows(rows: QueryResult = []): CancelableQuery {
  return Promise.resolve(rows) as CancelableQuery;
}

function mockSession(
  options: {
    pid?: () => number;
    query?: (sql: string, parameters?: readonly unknown[]) => CancelableQuery;
  } = {},
) {
  const statements: string[] = [];
  let discarded = 0;
  let released = 0;
  let cancelled = 0;
  const session: CanonicalSession = {
    query(sql, parameters = []) {
      statements.push(sql);
      if (sql.includes("pg_backend_pid"))
        return promiseRows([{ pid: options.pid?.() ?? 91 }]);
      return options.query?.(sql, parameters) ?? promiseRows();
    },
    async release() {
      released += 1;
    },
    async discard() {
      discarded += 1;
    },
    cancelCurrent() {
      cancelled += 1;
    },
  };
  return {
    session,
    statements,
    counts: () => ({ discarded, released, cancelled }),
  };
}

const budgets = { statementMs: 100, inspectionMs: 100, cleanupMs: 10 };

describe("canonical pinned driver controls", () => {
  it("uses only the postgres-js reserved handle and never its root begin", async () => {
    const calls: string[] = [];
    const reserved = {
      begin: () => {
        throw new Error("root transaction API must not be used");
      },
      unsafe(sql: string) {
        calls.push(`reserved:${sql}`);
        return promiseRows([{ pid: 44 }]);
      },
      release() {
        calls.push("reserved.release");
      },
    };
    const session = await acquirePostgresJsReservedSession({
      connectionString: "postgres://slowlane_test@127.0.0.1:55432/fixture",
      target: {
        role: "slowlane_test",
        databaseName: "fixture",
        host: "127.0.0.1:55432",
      },
      connectTimeoutMs: 1_000,
      cleanupMs: 10,
      verifiedPackageVersion: "3.4.9",
      factory(connectionString, options) {
        expect(connectionString).toContain("127.0.0.1:55432");
        expect(options).toEqual({ max: 1, connect_timeout: 1 });
        return {
          async reserve() {
            return reserved;
          },
          async end() {
            calls.push("root.end");
          },
        };
      },
    });
    expect(
      await readPinnedBackendPid({ session, budgetMs: 100, cleanupMs: 10 }),
    ).toBe(44);
    await session.query("SELECT 1");
    await session.release();
    expect(calls).toEqual([
      "reserved:SELECT pg_backend_pid() AS pid",
      "reserved:SELECT 1",
      "reserved.release",
    ]);
  });

  it("keeps BEGIN, callback SQL, COMMIT, and PID checks on one session", async () => {
    const mock = mockSession();
    const result = await withExplicitTransaction({
      session: mock.session,
      budgets,
      deadlineAt: performance.now() + 2_000,
      work: async (tx) => {
        await tx.query("SELECT 42 AS answer");
        return "committed";
      },
    });
    expect(result).toBe("committed");
    expect(mock.statements).toContain("BEGIN");
    expect(mock.statements).toContain(
      "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)",
    );
    expect(mock.statements).toContain("SELECT 42 AS answer");
    expect(mock.statements).toContain("COMMIT");
    expect(mock.statements).not.toContain("ROLLBACK");
  });

  it("rejects transaction control from the callback and rolls back the whole file", async () => {
    const mock = mockSession();
    await expect(
      withExplicitTransaction({
        session: mock.session,
        budgets,
        deadlineAt: performance.now() + 2_000,
        work: async (tx) => {
          await tx.query("SELECT 1");
          await tx.query("COMMIT");
          return undefined;
        },
      }),
    ).rejects.toThrow(/nested or callback-controlled/);
    expect(mock.statements.at(-1)).toBe("ROLLBACK");
    expect(mock.statements).not.toContain("COMMIT");
  });

  it("rolls back a failed callback without emitting a commit", async () => {
    const mock = mockSession();
    await expect(
      withExplicitTransaction({
        session: mock.session,
        budgets,
        deadlineAt: performance.now() + 2_000,
        work: async (tx) => {
          await tx.query("SELECT 1");
          throw new Error("injected transaction failure");
        },
      }),
    ).rejects.toThrow("injected transaction failure");
    expect(mock.statements.at(-1)).toBe("ROLLBACK");
    expect(mock.statements).not.toContain("COMMIT");
  });

  it("holds and discards when COMMIT acknowledgement is uncertain", async () => {
    const mock = mockSession({
      query(sql) {
        if (sql === "COMMIT")
          return Promise.reject(
            new Error("connection lost after send"),
          ) as CancelableQuery;
        return promiseRows();
      },
    });
    await expect(
      withExplicitTransaction({
        session: mock.session,
        budgets,
        deadlineAt: performance.now() + 2_000,
        work: async () => 1,
      }),
    ).rejects.toBeInstanceOf(CanonicalHoldError);
    expect(mock.counts().discarded).toBeGreaterThan(0);
    expect(mock.statements).not.toContain("ROLLBACK");
  });

  it("blocks late callback work after the file deadline and discards an unsettled query", async () => {
    let lateQueryRejected = false;
    const mock = mockSession({
      query(sql) {
        if (sql === "SELECT hangs")
          return new Promise(() => {}) as CancelableQuery;
        return promiseRows();
      },
    });
    await expect(
      withExplicitTransaction({
        session: mock.session,
        budgets: { statementMs: 5, inspectionMs: 5, cleanupMs: 5 },
        deadlineAt: performance.now() + 60,
        work: async (tx) => {
          setTimeout(() => {
            void tx.query("SELECT late").catch(() => {
              lateQueryRejected = true;
            });
          }, 30);
          await tx.query("SELECT hangs");
          return undefined;
        },
      }),
    ).rejects.toBeInstanceOf(CanonicalHoldError);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(lateQueryRejected).toBe(true);
    expect(mock.counts().discarded).toBeGreaterThan(0);
    expect(mock.statements).not.toContain("SELECT late");
  });

  it("rejects unpinned or version-mismatched postgres-js drivers before connecting", async () => {
    let factoryCalls = 0;
    await expect(
      acquirePostgresJsReservedSession({
        connectionString: "postgres://slowlane_test@127.0.0.1:55432/fixture",
        target: {
          role: "slowlane_test",
          databaseName: "fixture",
          host: "127.0.0.1:55432",
        },
        connectTimeoutMs: 1_000,
        cleanupMs: 10,
        verifiedPackageVersion: "3.5.0",
        factory() {
          factoryCalls += 1;
          throw new Error("must not be called");
        },
      }),
    ).rejects.toThrow(/Unsupported postgres-js/);
    expect(factoryCalls).toBe(0);
  });

  it("closes its dedicated pool and holds when reserved connection acquisition does not settle", async () => {
    let closedPool = false;
    await expect(
      acquirePostgresJsReservedSession({
        connectionString: "postgres://slowlane_test@127.0.0.1:55432/fixture",
        target: {
          role: "slowlane_test",
          databaseName: "fixture",
          host: "127.0.0.1:55432",
        },
        connectTimeoutMs: 5,
        cleanupMs: 5,
        verifiedPackageVersion: "3.4.9",
        factory() {
          return {
            reserve: () => new Promise(() => {}),
            async end() {
              closedPool = true;
            },
          };
        },
      }),
    ).rejects.toBeInstanceOf(CanonicalHoldError);
    expect(closedPool).toBe(true);
  });

  it("checks the granted loopback URL before constructing the driver", async () => {
    let factoryCalls = 0;
    for (const connectionString of [
      "postgres://other@db.example:5432/prod",
      "postgres://slowlane_test@127.0.0.1:55432/fixture?host=db.example",
    ])
      await expect(
        acquirePostgresJsReservedSession({
          connectionString,
          target: {
            role: "slowlane_test",
            databaseName: "fixture",
            host: "127.0.0.1:55432",
          },
          connectTimeoutMs: 1_000,
          cleanupMs: 10,
          verifiedPackageVersion: "3.4.9",
          factory() {
            factoryCalls += 1;
            throw new Error("must not be called");
          },
        }),
      ).rejects.toThrow(/loopback host, role, database/);
    expect(factoryCalls).toBe(0);
  });

  it("rejects overlapping transaction queries before waiting on PID inspection", async () => {
    const mock = mockSession();
    let overlapped = false;
    await withExplicitTransaction({
      session: mock.session,
      budgets,
      deadlineAt: performance.now() + 2_000,
      work: async (tx) => {
        const results = await Promise.allSettled([
          tx.query("SELECT first"),
          tx.query("SELECT second"),
        ]);
        overlapped = results.some(
          (result) =>
            result.status === "rejected" &&
            /overlapping queries/.test(String(result.reason)),
        );
      },
    });
    expect(overlapped).toBe(true);
    expect(mock.statements).not.toContain("SELECT second");
  });

  it("does not dispatch BEGIN or COMMIT after the absolute deadline", async () => {
    const beforeBegin = mockSession();
    await expect(
      withExplicitTransaction({
        session: beforeBegin.session,
        budgets,
        deadlineAt: 0,
        clock: () => 1,
        work: async () => undefined,
      }),
    ).rejects.toThrow(/before BEGIN/);
    expect(beforeBegin.statements).toEqual([]);

    const beforeCommit = mockSession();
    let now = 0;
    await expect(
      withExplicitTransaction({
        session: beforeCommit.session,
        budgets,
        deadlineAt: 100,
        clock: () => now,
        beforeCommit: () => {
          now = 101;
        },
        work: async () => "done",
      }),
    ).rejects.toThrow(/before COMMIT|ROLLBACK acknowledgement/);
    expect(beforeCommit.statements).not.toContain("COMMIT");
    expect(beforeCommit.statements).not.toContain("ROLLBACK");
  });
});
