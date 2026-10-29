import { describe, expect, it } from "vitest";
import {
  assertAllowedEnvironment,
  assertFixtureDatabaseUrl,
  type FixtureGrant,
  fixtureDatabaseUrl,
  TARGET,
} from "./mvp-pilot-test-authority";
import {
  awaitWithCancellation,
  DeadlineExceededError,
  type OperationHandle,
  remainingMs,
} from "./mvp-pilot-test-bootstrap";

const grant = {
  target: {
    ...TARGET,
    owner: TARGET.role,
    expectedOid: "70001",
    serverVersionNum: 180000,
    observedServerAddress: TARGET.host,
    observedServerPort: TARGET.port,
    postmasterStart: "2026-10-29T12:00:00.000Z",
    pgcryptoVersion: "1.3",
    pgcryptoOwner: TARGET.role,
    pgcryptoSchema: "public",
    plpgsqlVersion: "1.0",
    plpgsqlOwner: TARGET.role,
    plpgsqlSchema: "pg_catalog",
  },
} as FixtureGrant;

describe("fresh MVP pilot bootstrap guards", () => {
  it("keeps one absolute deadline and fails before work after it expires", () => {
    expect(remainingMs(1_500, 1_000, 900)).toBe(500);
    expect(remainingMs(1_500, 1_000, 200)).toBe(200);
    expect(() => remainingMs(1_000, 1_000)).toThrow(DeadlineExceededError);
  });

  it("cancels the original pending operation and preserves its late rejection", async () => {
    const lateFailure = Object.assign(new Error("late query rejection"), {
      code: "57014",
    });
    let rejectOriginal!: (error: unknown) => void;
    let cancelCalls = 0;
    const pending = new Promise<never>((_resolve, reject) => {
      rejectOriginal = reject;
    });
    const operation = Object.assign(pending, {
      cancel: () => {
        cancelCalls += 1;
        setTimeout(() => rejectOriginal(lateFailure), 2);
        return Promise.resolve();
      },
    }) as OperationHandle<never>;

    let observed: DeadlineExceededError | undefined;
    try {
      await awaitWithCancellation(
        operation,
        8,
        "portable-late-error",
        undefined,
        Date.now,
      );
    } catch (error) {
      observed = error as DeadlineExceededError;
    }

    expect(cancelCalls).toBe(1);
    expect(observed).toBeInstanceOf(DeadlineExceededError);
    expect(observed?.stage).toBe("portable-late-error");
    expect(observed?.outcome).toBe("rejected");
    expect(observed?.lateError).toBe(lateFailure);
    expect(
      (observed as DeadlineExceededError & { cancelAcknowledged?: boolean })
        .cancelAcknowledged,
    ).toBe(true);
  });

  it("holds when cancellation resolves the query late instead of treating it as success", async () => {
    let resolveOriginal!: (value: string) => void;
    let cancelCalls = 0;
    const pending = new Promise<string>((resolve) => {
      resolveOriginal = resolve;
    });
    const operation = Object.assign(pending, {
      cancel: () => {
        cancelCalls += 1;
        setTimeout(() => resolveOriginal("late success"), 2);
      },
    }) as OperationHandle<string>;
    let observed: DeadlineExceededError | undefined;
    try {
      await awaitWithCancellation(operation, 8, "portable-late-resolution");
    } catch (error) {
      observed = error as DeadlineExceededError;
    }
    expect(cancelCalls).toBe(1);
    expect(observed?.outcome).toBe("resolved");
    expect(observed?.message).toContain("original operation resolved");
    expect(
      (observed as DeadlineExceededError & { cancelAcknowledged?: boolean })
        .cancelAcknowledged,
    ).toBe(false);
  });

  it("generates and round-trips only the fixed local database tuple", () => {
    const url = fixtureDatabaseUrl(grant, "local:test/secret");
    expect(url).toContain(
      "127.0.0.1:55432/slowlane_test_mvp_pilot_fresh_20261029",
    );
    assertFixtureDatabaseUrl(url, grant, "local:test/secret");
    expect(() =>
      assertFixtureDatabaseUrl(
        "postgresql://slowlane_test@db.example/slowlane",
        grant,
      ),
    ).toThrow(/canonical generated local fixture URL/);
  });

  it("rejects inherited production or provider database configuration", () => {
    expect(() =>
      assertAllowedEnvironment({ HOME: "/actual/home" }, ["HOME"]),
    ).not.toThrow();
    expect(() =>
      assertAllowedEnvironment(
        { HOME: "/actual/home", DATABASE_URL: "postgres://example" },
        ["HOME", "DATABASE_URL"],
      ),
    ).toThrow(/forbidden/);
    expect(() =>
      assertAllowedEnvironment({ HOME: "/actual/home", PGHOST: "localhost" }, [
        "HOME",
        "PGHOST",
      ]),
    ).toThrow(/forbidden/);
  });
});
