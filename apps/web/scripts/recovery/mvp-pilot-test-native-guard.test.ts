import { describe, expect, it } from "vitest";
import {
  evaluateTableDisposition,
  isApprovedNativeEndpoint,
  NativeCaseLease,
  NativeDeadline,
  NativeGuardError,
  NativeOperationLedger,
} from "./mvp-pilot-test-native-guard";

describe("native guard portable controls", () => {
  it("preserves duplicate row multiplicity for exact financial images", () => {
    const disposition = {
      schema: "public",
      name: "billing_ledger",
      mode: "exact" as const,
      operations: [],
    };
    expect(
      evaluateTableDisposition(
        disposition,
        ['{"id":1}', '{"id":1}'],
        ['{"id":1}', '{"id":1}'],
        new Set(),
      ).accepted,
    ).toBe(true);
    expect(
      evaluateTableDisposition(
        disposition,
        ['{"id":1}', '{"id":1}'],
        ['{"id":1}'],
        new Set(),
      ).accepted,
    ).toBe(false);
  });

  it("requires a declared invoked source operation for permitted insertions", () => {
    const disposition = {
      schema: "public",
      name: "pilot_slots",
      mode: "preserve-predecessor" as const,
      operations: [
        {
          role: "application" as const,
          operationId: "enroll",
          sourcePath: "apps/web/src/pilot.ts",
          export: "enroll",
          fixtureIdsReceiptSha256: "a".repeat(64),
          verbs: ["insert" as const],
        },
      ],
    };
    const before = ['{"id":1}'];
    const after = ['{"id":1}', '{"id":2}'];
    expect(
      evaluateTableDisposition(disposition, before, after, new Set()).accepted,
    ).toBe(false);
    expect(
      evaluateTableDisposition(
        disposition,
        before,
        after,
        new Set(["enroll\u0000apps/web/src/pilot.ts"]),
      ).accepted,
    ).toBe(true);
    expect(
      evaluateTableDisposition(
        disposition,
        before,
        [],
        new Set(["enroll\u0000apps/web/src/pilot.ts"]),
      ).accepted,
    ).toBe(false);
  });

  it("closes detached ALS continuations at the case boundary", () => {
    const lease = new NativeCaseLease("private-case-1", 100);
    lease.assert(99);
    lease.completeCallback(99);
    expect(() => lease.assert(99)).toThrow(NativeGuardError);
    lease.assert(99, "commit");
    lease.close();
    expect(() => lease.assert(99, "commit")).toThrow(NativeGuardError);
  });

  it("expires a live case at its own monotonic deadline", () => {
    const lease = new NativeCaseLease("private-case-2", 100);
    expect(() => lease.assert(100)).toThrow(NativeGuardError);
    expect(lease.state).toBe("expired");
  });

  it("accepts only the exact literal host and port", () => {
    expect(isApprovedNativeEndpoint("127.0.0.1", 55432)).toBe(true);
    expect(isApprovedNativeEndpoint("127.0.0.1", "55432")).toBe(true);
    expect(isApprovedNativeEndpoint("localhost", 55432)).toBe(false);
    expect(isApprovedNativeEndpoint("::1", 55432)).toBe(false);
    expect(isApprovedNativeEndpoint("127.0.0.1", 5432)).toBe(false);
  });

  it("clamps the monotonic deadline to the authority wall window", () => {
    const deadline = new NativeDeadline(100, 300_000, 25_000);
    expect(deadline.deadline).toBe(25_100);
    expect(deadline.remaining(20_000)).toBe(5_100);
    expect(() => deadline.assert(25_100)).toThrow(NativeGuardError);
  });

  it("retains a single original query owner and closes registration", () => {
    const ledger = new NativeOperationLedger();
    const handler = () => undefined;
    const query = Object.assign(Promise.resolve(undefined), {
      handler,
      canceller: null,
      strings: ["select 1"],
      args: [],
      options: {},
      state: null,
      cancelled: null,
      active: false,
      executed: false,
      reject: () => undefined,
    }) as never;
    const owner = ledger.register(
      query,
      handler,
      null,
      {
        kind: "internal",
        phase: "target",
      },
      42,
    );

    expect(
      ledger.register(
        query,
        () => undefined,
        null,
        {
          kind: "ordinary",
          phase: "application",
        },
        43,
      ),
    ).toBe(owner);
    expect(ledger.snapshot()).toMatchObject([
      {
        kind: "internal",
        phase: "target",
        createdAt: 42,
        backendPid: null,
        outcome: "pending",
      },
    ]);

    ledger.close();
    expect(() =>
      ledger.register(query, handler, null, {
        kind: "internal",
        phase: "target",
      }),
    ).toThrow(NativeGuardError);
  });
});
