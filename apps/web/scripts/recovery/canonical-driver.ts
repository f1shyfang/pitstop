export const PINNED_POSTGRES_JS_VERSION = "3.4.9" as const;

export type QueryResult = Array<Record<string, unknown>>;
export type CancelableQuery = Promise<QueryResult> & { cancel?: () => void };

export interface CanonicalSession {
  query(sql: string, parameters?: readonly unknown[]): CancelableQuery;
  /** Disposal is idempotent; discard must never return an uncertain handle to a pool. */
  release(): Promise<void>;
  discard(): Promise<void>;
  cancelCurrent(): void;
}

export type DriverBudgets = {
  statementMs: number;
  inspectionMs: number;
  cleanupMs: number;
};

export class CanonicalHoldError extends Error {
  readonly outcome = "HOLD" as const;
  constructor(message: string, options?: ErrorOptions) {
    super(`Canonical installer HOLD: ${message}`, options);
    this.name = "CanonicalHoldError";
  }
}

export interface TransactionSession {
  readonly backendPid: number;
  query(
    sql: string,
    parameters?: readonly unknown[],
    inspection?: boolean,
    absoluteDeadlineAt?: number,
  ): Promise<QueryResult>;
}

export type MonotonicClock = () => number;

export type PostgresJsFactory = (
  connectionString: string,
  options: { max: 1; connect_timeout: number },
) => {
  reserve(): Promise<{
    unsafe(sql: string, parameters?: readonly unknown[]): CancelableQuery;
    release(): Promise<void> | void;
  }>;
  end(options?: { timeout?: number }): Promise<void>;
};

export function assertLocalTargetUrl(input: {
  connectionString: string;
  role: string;
  databaseName: string;
  host: string;
}): void {
  let url: URL;
  try {
    url = new URL(input.connectionString);
  } catch {
    throw new Error("canonical target URL is malformed");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const loopback = ["127.0.0.1", "::1"].includes(hostname);
  const databaseName = decodeURIComponent(url.pathname.replace(/^\//, ""));
  let role: string;
  try {
    role = decodeURIComponent(url.username);
  } catch {
    throw new Error("canonical target URL role is malformed");
  }
  const authority = hostname.includes(":")
    ? `[${hostname}]:${url.port}`
    : `${hostname}:${url.port}`;
  if (
    (url.protocol !== "postgres:" && url.protocol !== "postgresql:") ||
    !loopback ||
    authority !== input.host.toLowerCase() ||
    role !== input.role ||
    databaseName !== input.databaseName ||
    !url.port ||
    url.search !== "" ||
    url.hash !== "" ||
    databaseName.includes("/")
  )
    throw new Error(
      "canonical target URL must exactly match the granted loopback host, role, database, and explicit port",
    );
}

export async function acquirePostgresJsReservedSession(input: {
  connectionString: string;
  target: { role: string; databaseName: string; host: string };
  connectTimeoutMs: number;
  cleanupMs: number;
  verifiedPackageVersion: string;
  factory: PostgresJsFactory;
}): Promise<CanonicalSession> {
  if (input.verifiedPackageVersion !== PINNED_POSTGRES_JS_VERSION)
    throw new Error(
      `Unsupported postgres-js version: ${input.verifiedPackageVersion}`,
    );
  if (
    !input.connectionString ||
    !Number.isSafeInteger(input.connectTimeoutMs) ||
    input.connectTimeoutMs <= 0 ||
    input.connectTimeoutMs > 10_000
  )
    throw new Error(
      "postgres-js acquisition requires an explicit URL and finite connect budget within the hard cap",
    );
  assertLocalTargetUrl({
    connectionString: input.connectionString,
    ...input.target,
  });
  if (
    !Number.isSafeInteger(input.cleanupMs) ||
    input.cleanupMs <= 0 ||
    input.cleanupMs > 30_000
  )
    throw new Error(
      "postgres-js acquisition requires a finite cleanup allowance",
    );
  const root = input.factory(input.connectionString, {
    max: 1,
    connect_timeout: Math.max(1, Math.ceil(input.connectTimeoutMs / 1_000)),
  });
  const pending = Promise.resolve().then(() => root.reserve());
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reserved = await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new CanonicalHoldError(
                "postgres-js connection acquisition exceeded its finite budget",
              ),
            ),
          input.connectTimeoutMs,
        );
      }),
    ]);
    return createPostgresJsReservedSession({
      root,
      reserved,
      verifiedPackageVersion: input.verifiedPackageVersion,
    });
  } catch (error) {
    let closeError: unknown = null;
    try {
      await root.end({ timeout: 0 });
    } catch (failure) {
      closeError = failure;
    }
    let timerCleanup: ReturnType<typeof setTimeout> | undefined;
    const settled = await Promise.race([
      pending.then(
        () => true,
        () => true,
      ),
      new Promise<boolean>((resolve) => {
        timerCleanup = setTimeout(() => resolve(false), input.cleanupMs);
      }),
    ]);
    if (timerCleanup) clearTimeout(timerCleanup);
    if (!settled || closeError)
      throw new CanonicalHoldError(
        "connection acquisition did not settle cleanly after client shutdown",
        { cause: closeError ?? error },
      );
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function readPinnedBackendPid(input: {
  session: CanonicalSession;
  budgetMs: number;
  cleanupMs: number;
}): Promise<number> {
  if (!Number.isFinite(input.budgetMs) || input.budgetMs <= 0)
    throw new CanonicalHoldError(
      "no bounded time remains to inspect backend PID",
    );
  let rows: QueryResult;
  try {
    rows = await awaitWithin(
      input.session.query("SELECT pg_backend_pid() AS pid"),
      input.budgetMs,
      input.cleanupMs,
      input.session,
    );
  } catch (error) {
    await input.session.discard();
    throw new CanonicalHoldError(
      "backend PID continuity could not be established",
      { cause: error },
    );
  }
  const pid = Number(rows[0]?.pid);
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    await input.session.discard();
    throw new CanonicalHoldError("backend PID query returned an invalid value");
  }
  return pid;
}

function createPostgresJsReservedSession(input: {
  root: {
    end(options?: { timeout?: number }): Promise<void>;
  };
  reserved: {
    unsafe(sql: string, parameters?: readonly unknown[]): CancelableQuery;
    release(): Promise<void> | void;
    begin?: unknown;
  };
  verifiedPackageVersion: string;
}): CanonicalSession {
  if (input.verifiedPackageVersion !== PINNED_POSTGRES_JS_VERSION)
    throw new Error(
      `Unsupported postgres-js version: ${input.verifiedPackageVersion}`,
    );
  if (
    typeof input.reserved.unsafe !== "function" ||
    typeof input.reserved.release !== "function"
  )
    throw new Error("postgres-js reserved handle is missing unsafe/release");
  // The reserved handle has no supported begin(); every command stays on it.
  let current: CancelableQuery | null = null;
  let closed = false;
  const query = (
    sql: string,
    parameters: readonly unknown[] = [],
  ): CancelableQuery => {
    if (closed) throw new Error("Pinned postgres-js session is closed");
    const pending = input.reserved.unsafe(sql, parameters);
    current = pending;
    void pending
      .finally(() => {
        if (current === pending) current = null;
      })
      .catch(() => undefined);
    return pending;
  };
  return {
    query,
    async release() {
      if (closed) return;
      closed = true;
      await input.reserved.release();
    },
    async discard() {
      if (closed) return;
      closed = true;
      // The CLI must construct a dedicated max=1 client for this target.
      await input.root.end({ timeout: 0 });
    },
    cancelCurrent() {
      current?.cancel?.();
    },
  };
}

export async function withExplicitTransaction<T>(input: {
  session: CanonicalSession;
  budgets: DriverBudgets;
  deadlineAt: number;
  clock?: MonotonicClock;
  beforeCommit?: () => void;
  work: (transaction: TransactionSession) => Promise<T>;
}): Promise<T> {
  const clock = input.clock ?? (() => performance.now());
  const remaining = (cap: number) =>
    Math.min(cap, Math.floor(input.deadlineAt - clock()));
  const boundaryBudget = remaining(input.budgets.statementMs);
  if (boundaryBudget <= 0)
    throw new CanonicalHoldError("transaction deadline exhausted before BEGIN");
  const initialPid = await readPinnedBackendPid({
    session: input.session,
    budgetMs: remaining(input.budgets.inspectionMs),
    cleanupMs: input.budgets.cleanupMs,
  });
  let open = false;
  let callbackActive = false;
  let pendingOperation = false;
  let resolved = false;
  let currentOperation: Promise<unknown> | null = null;
  const assertLive = () => {
    if (!callbackActive || resolved)
      throw new CanonicalHoldError(
        "transaction callback used after it was closed",
      );
    if (clock() >= input.deadlineAt)
      throw new CanonicalHoldError("file deadline exhausted");
  };
  const assertPid = async (absoluteDeadlineAt?: number) => {
    assertLive();
    const observed = await readPinnedBackendPid({
      session: input.session,
      budgetMs: Math.min(
        input.budgets.inspectionMs,
        Math.floor(input.deadlineAt - clock()),
        absoluteDeadlineAt === undefined
          ? Number.POSITIVE_INFINITY
          : Math.floor(absoluteDeadlineAt - clock()),
      ),
      cleanupMs: input.budgets.cleanupMs,
    });
    if (observed !== initialPid) {
      resolved = true;
      callbackActive = false;
      await input.session.discard();
      throw new CanonicalHoldError(
        `backend PID changed from ${initialPid} to ${observed}`,
      );
    }
  };
  const execute = async (
    sql: string,
    parameters: readonly unknown[] = [],
    inspection = false,
    absoluteDeadlineAt?: number,
  ): Promise<QueryResult> => {
    assertLive();
    if (
      /^\s*(BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE\s+SAVEPOINT)\b/i.test(
        sql,
      )
    )
      throw new CanonicalHoldError(
        "nested or callback-controlled transaction boundary is forbidden",
      );
    if (pendingOperation)
      throw new CanonicalHoldError(
        "overlapping queries on the pinned session are forbidden",
      );
    const budget = Math.min(
      inspection ? input.budgets.inspectionMs : input.budgets.statementMs,
      Math.floor(input.deadlineAt - clock()),
      absoluteDeadlineAt === undefined
        ? Number.POSITIVE_INFINITY
        : Math.floor(absoluteDeadlineAt - clock()),
    );
    if (budget <= 0) throw new CanonicalHoldError("query budget exhausted");
    pendingOperation = true;
    let operation: Promise<QueryResult> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await assertPid(absoluteDeadlineAt);
      // Recheck after the PID inspection wait; no SQL is dispatched after expiry.
      const effectiveBudget = Math.min(
        inspection ? input.budgets.inspectionMs : input.budgets.statementMs,
        Math.floor(input.deadlineAt - clock()),
        absoluteDeadlineAt === undefined
          ? Number.POSITIVE_INFINITY
          : Math.floor(absoluteDeadlineAt - clock()),
      );
      if (effectiveBudget <= 0)
        throw new CanonicalHoldError("query budget exhausted after PID check");
      operation = input.session.query(sql, parameters);
      currentOperation = operation;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new CanonicalHoldError("query deadline exceeded")),
          effectiveBudget,
        );
      });
      return await Promise.race([operation, timeout]);
    } catch (error) {
      if (operation) {
        input.session.cancelCurrent();
        const settled = await settlesWithin(operation, input.budgets.cleanupMs);
        if (!settled) {
          callbackActive = false;
          resolved = true;
          await input.session.discard();
          throw new CanonicalHoldError(
            "query cancellation/settlement was not confirmed; pinned session discarded",
            { cause: error },
          );
        }
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      pendingOperation = false;
      if (currentOperation === operation) currentOperation = null;
    }
  };

  try {
    const beginBudget = remaining(input.budgets.statementMs);
    if (beginBudget <= 0)
      throw new CanonicalHoldError(
        "transaction deadline exhausted before BEGIN",
      );
    const begin = input.session.query("BEGIN");
    try {
      await awaitWithin(
        begin,
        beginBudget,
        input.budgets.cleanupMs,
        input.session,
      );
    } catch (error) {
      resolved = true;
      await input.session.discard();
      throw new CanonicalHoldError(
        "BEGIN outcome could not be confirmed; session discarded",
        { cause: error },
      );
    }
    open = true;
    callbackActive = true;
    await execute(
      "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)",
      [
        `${Math.min(input.budgets.statementMs, Math.floor(input.deadlineAt - clock()))}ms`,
        `${Math.min(input.budgets.statementMs, Math.floor(input.deadlineAt - clock()))}ms`,
      ],
    );
    const work = input.work({
      backendPid: initialPid,
      query: (sql, parameters = [], inspection = false, absoluteDeadlineAt) =>
        execute(sql, parameters, inspection, absoluteDeadlineAt),
    });
    let workTimer: ReturnType<typeof setTimeout> | undefined;
    let result: T;
    try {
      const remaining = Math.floor(input.deadlineAt - clock());
      if (remaining <= 0)
        throw new CanonicalHoldError(
          "file deadline exhausted before commit work completed",
        );
      result = await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          workTimer = setTimeout(
            () =>
              reject(
                new CanonicalHoldError(
                  "transaction callback exceeded its finite file budget",
                ),
              ),
            remaining,
          );
        }),
      ]);
    } catch (error) {
      callbackActive = false;
      work.catch(() => undefined);
      throw error;
    } finally {
      if (workTimer) clearTimeout(workTimer);
    }
    assertLive();
    await assertPid();
    input.beforeCommit?.();
    callbackActive = false;
    const commitBudget = remaining(input.budgets.statementMs);
    if (commitBudget <= 0)
      throw new CanonicalHoldError(
        "transaction deadline exhausted before COMMIT",
      );
    const commit = input.session.query("COMMIT");
    try {
      await awaitWithin(
        commit,
        commitBudget,
        input.budgets.cleanupMs,
        input.session,
      );
    } catch (error) {
      resolved = true;
      await input.session.discard();
      throw new CanonicalHoldError(
        "COMMIT outcome is uncertain; session discarded for later identity-checked inspection",
        { cause: error },
      );
    }
    open = false;
    resolved = true;
    await assertCommittedPid(input.session, initialPid, input.budgets);
    return result;
  } catch (error) {
    callbackActive = false;
    if (resolved) throw error;
    if (pendingOperation) {
      input.session.cancelCurrent();
      const settled = currentOperation
        ? await settlesWithin(currentOperation, input.budgets.cleanupMs)
        : true;
      if (!settled) {
        resolved = true;
        await input.session.discard();
        throw new CanonicalHoldError(
          "operation remained active after failure; session discarded",
          { cause: error },
        );
      }
    }
    if (open) {
      try {
        const rollbackBudget = Math.min(
          input.budgets.statementMs,
          input.budgets.cleanupMs,
          Math.floor(input.deadlineAt - clock()),
        );
        if (rollbackBudget <= 0)
          throw new CanonicalHoldError(
            "transaction deadline exhausted before ROLLBACK",
          );
        const rollback = input.session.query("ROLLBACK");
        await awaitWithin(
          rollback,
          rollbackBudget,
          input.budgets.cleanupMs,
          input.session,
        );
        open = false;
        resolved = true;
      } catch (rollbackError) {
        resolved = true;
        await input.session.discard();
        throw new CanonicalHoldError(
          "ROLLBACK acknowledgement is unknown; session discarded",
          { cause: rollbackError },
        );
      }
    } else {
      resolved = true;
    }
    throw error;
  }
}

async function awaitWithin<T>(
  operation: Promise<T>,
  budgetMs: number,
  cleanupMs: number,
  session: CanonicalSession,
): Promise<T> {
  if (!Number.isFinite(budgetMs) || budgetMs <= 0)
    throw new CanonicalHoldError(
      "no bounded time remains for transaction operation",
    );
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new CanonicalHoldError("transaction operation deadline exceeded"),
            ),
          budgetMs,
        );
      }),
    ]);
  } catch (error) {
    session.cancelCurrent();
    if (!(await settlesWithin(operation, cleanupMs))) {
      await session.discard();
      throw new CanonicalHoldError(
        "transaction operation did not settle after cancellation",
        { cause: error },
      );
    }
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function settlesWithin(
  promise: Promise<unknown>,
  timeoutMs: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then(
        () => true,
        () => true,
      ),
      new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), Math.max(1, timeoutMs));
      }),
    ]);
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function assertCommittedPid(
  session: CanonicalSession,
  expected: number,
  budgets: DriverBudgets,
): Promise<void> {
  try {
    const actual = await readPinnedBackendPid({
      session,
      budgetMs: budgets.inspectionMs,
      cleanupMs: budgets.cleanupMs,
    });
    if (actual !== expected)
      throw new Error(
        `backend PID changed after COMMIT: ${expected} to ${actual}`,
      );
  } catch (error) {
    await session.discard();
    throw new CanonicalHoldError(
      "post-COMMIT backend PID could not be verified",
      { cause: error },
    );
  }
}
