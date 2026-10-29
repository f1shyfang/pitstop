import { describe, expect, it } from "vitest";
import {
  isApprovedNativeEndpoint,
  NativeDeadline,
  NativeGuardError,
  NativeOperationLedger,
} from "./mvp-pilot-test-native-guard";

describe("native guard portable controls", () => {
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
