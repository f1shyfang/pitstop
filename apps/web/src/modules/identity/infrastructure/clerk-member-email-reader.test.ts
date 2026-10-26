import { afterEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import { createBoundedClerkMemberEmailReader } from "@/modules/identity/infrastructure/clerk-member-email-reader";

function profile(id: string, emailAddresses: unknown[]) {
  return { id, emailAddresses };
}

function address(emailAddress: string, status: string | null) {
  return { emailAddress, verification: { status } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function expectUnavailable(promise: Promise<unknown>) {
  return expect(promise).rejects.toMatchObject({
    code: "PROVIDER_UNAVAILABLE",
    message: "Invitation member verification is unavailable.",
  });
}

describe("bounded Clerk member email reader", () => {
  afterEach(() => vi.useRealTimers());

  it("matches verified primary or secondary addresses and scans every subject", async () => {
    const lookup = vi.fn(async (subject: string) =>
      subject === "subject-a"
        ? profile("subject-a", [address("other@example.test", "verified")])
        : profile("subject-b", [address(" Member@Example.Test ", "verified")]),
    );
    const read = createBoundedClerkMemberEmailReader(async () => lookup);

    await expect(
      read(["subject-a", "subject-b", "subject-b"], "member@example.test"),
    ).resolves.toBe(true);
    expect(lookup.mock.calls.map(([subject]) => subject).sort()).toEqual([
      "subject-a",
      "subject-b",
    ]);
  });

  it.each([
    ["unverified", address("member@example.test", "unverified")],
    ["missing address", address("other@example.test", "verified")],
    ["dot alias", address("m.ember@example.test", "verified")],
    ["plus alias", address("member+tag@example.test", "verified")],
    [
      "null verification",
      { emailAddress: "member@example.test", verification: null },
    ],
  ])("does not accept %s as a match", async (_label, candidate) => {
    const read = createBoundedClerkMemberEmailReader(
      async () => async (id) => profile(id, [candidate]),
    );
    await expect(read(["subject"], "member@example.test")).resolves.toBe(false);
  });

  it.each([
    ["wrong returned subject", () => profile("other", [])],
    ["deleted profile", () => null],
    ["missing address list", () => ({ id: "subject" })],
    ["malformed address", () => profile("subject", [{ emailAddress: 4 }])],
    [
      "invalid email syntax",
      () => profile("subject", [address("not-an-email", "verified")]),
    ],
    [
      "control-bearing email",
      () => profile("subject", [address("member@example.\ntest", "verified")]),
    ],
    [
      "overlong email",
      () =>
        profile("subject", [
          address(`${"a".repeat(250)}@example.test`, "verified"),
        ]),
    ],
    [
      "malformed verification",
      () => profile("subject", [{ emailAddress: "a@example.test" }]),
    ],
    [
      "unknown verification status",
      () => profile("subject", [address("a@example.test", "unknown")]),
    ],
  ])("fails closed for %s", async (_label, result) => {
    const malformedRead = createBoundedClerkMemberEmailReader(
      async () => async () => result(),
    );
    await expectUnavailable(malformedRead(["subject"], "member@example.test"));
  });

  it("sanitizes provider errors", async () => {
    const read = createBoundedClerkMemberEmailReader(async () => async () => {
      throw new Error("secret provider response");
    });
    const error = await read(["subject"], "member@example.test").catch(
      (value: unknown) => value,
    );
    expect(error).toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect((error as Error).message).not.toContain("secret provider response");
  });

  it("never exceeds four active lookups and requires the complete no-match scan", async () => {
    const pending = new Map<string, ReturnType<typeof deferred<unknown>>>();
    let active = 0;
    let maximum = 0;
    const lookup = vi.fn((subject: string) => {
      active += 1;
      maximum = Math.max(maximum, active);
      const work = deferred<unknown>();
      pending.set(subject, work);
      return work.promise.finally(() => {
        active -= 1;
      });
    });
    const read = createBoundedClerkMemberEmailReader(async () => lookup);
    const result = read(["a", "b", "c", "d", "e", "f"], "member@example.test");
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(4));
    expect(maximum).toBe(4);
    pending.get("a")?.resolve(profile("a", []));
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(5));
    pending.get("b")?.resolve(profile("b", []));
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(6));
    for (const subject of ["c", "d", "e", "f"])
      pending.get(subject)?.resolve(profile(subject, []));
    await expect(result).resolves.toBe(false);
    expect(lookup).toHaveBeenCalledTimes(6);
  });

  it("fails on any unavailable subject even after other subjects return no match", async () => {
    const lookup = vi.fn(async (subject: string) => {
      if (subject === "b") throw new Error("secret clerk detail");
      return profile(subject, []);
    });
    const read = createBoundedClerkMemberEmailReader(async () => lookup);
    const error = await read(["a", "b"], "member@example.test").catch(
      (value: unknown) => value,
    );
    expect(error).toBeInstanceOf(IdentityError);
    expect(error).toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect((error as Error).message).not.toContain("secret clerk detail");
  });

  it("bounds an individual wait, stops scheduling, and ignores a late match", async () => {
    vi.useFakeTimers();
    const request = deferred<unknown>();
    const lookup = vi.fn(() => request.promise);
    const read = createBoundedClerkMemberEmailReader(async () => lookup, {
      lookupWaitMs: 5_000,
      totalWaitMs: 10_000,
      concurrency: 1,
    });
    const result = read(["a", "b"], "member@example.test");
    const resultCheck = expectUnavailable(result);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5_000);
    await resultCheck;
    expect(lookup).toHaveBeenCalledTimes(1);
    request.resolve(profile("a", [address("member@example.test", "verified")]));
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("includes client acquisition in the overall budget and does not start late lookups", async () => {
    vi.useFakeTimers();
    const acquisition = deferred<(subject: string) => Promise<unknown>>();
    const lookup = vi.fn(async (subject: string) => profile(subject, []));
    const read = createBoundedClerkMemberEmailReader(
      () => acquisition.promise,
      { totalWaitMs: 10_000 },
    );
    const result = read(["a"], "member@example.test");
    const resultCheck = expectUnavailable(result);
    await vi.advanceTimersByTimeAsync(10_000);
    await resultCheck;
    acquisition.resolve(lookup);
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("bounds the total wait across lookup waves", async () => {
    vi.useFakeTimers();
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const lookup = vi.fn((subject: string) =>
      subject === "a" ? first.promise : second.promise,
    );
    const read = createBoundedClerkMemberEmailReader(async () => lookup, {
      lookupWaitMs: 8_000,
      totalWaitMs: 10_000,
      concurrency: 1,
    });
    const result = read(["a", "b", "c"], "member@example.test");
    const resultCheck = expectUnavailable(result);
    await vi.advanceTimersByTimeAsync(4_000);
    first.resolve(profile("a", []));
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
    await vi.advanceTimersByTimeAsync(6_000);
    await resultCheck;
    expect(lookup).toHaveBeenCalledTimes(2);
    second.resolve(profile("b", []));
    await vi.advanceTimersByTimeAsync(0);
    expect(lookup).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
