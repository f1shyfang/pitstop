import { describe, expect, it } from "vitest";
import {
  BrandMutationKeys,
  isCompletionCurrent,
  mutationRequestOptions,
  preferNewerRevision,
  refreshAdmissionFailure,
  remainingRetrySeconds,
} from "./mutation-request";

describe("BrandMutationKeys", () => {
  it("preserves the complete first command across a displayed revision change", () => {
    const keys = new BrandMutationKeys();
    const body = { text: "Keep it clear" };
    const firstAttempt = keys.begin("/rules", "POST", body, 3);

    const retry = keys.begin("/rules", "POST", body, 4);
    expect(retry).toEqual(firstAttempt);
    expect(retry.command).toEqual({
      expectedRevision: 3,
      text: "Keep it clear",
    });
    keys.complete("/rules", "POST", body);
    const rebased = keys.begin("/rules", "POST", body, 4);
    expect(rebased.key).not.toBe(firstAttempt.key);
    expect(rebased.command.expectedRevision).toBe(4);
  });

  it("separates different mutation intents and clears them on workspace changes", () => {
    const keys = new BrandMutationKeys();
    const first = keys.begin("/products", "POST", { name: "A" }, 0);
    const second = keys.begin("/products", "POST", { name: "B" }, 0);

    expect(second.key).not.toBe(first.key);
    keys.clear();
    expect(keys.begin("/products", "POST", { name: "A" }, 0).key).not.toBe(
      first.key,
    );
  });
});

describe("async completion scope", () => {
  it("rejects completions from another workspace or form instance", () => {
    const submitted = { workspaceKey: "workspace-a:2", instance: 7 };
    expect(isCompletionCurrent(submitted, "workspace-b:3", 7)).toBe(false);
    expect(isCompletionCurrent(submitted, "workspace-a:2", 8)).toBe(false);
    expect(isCompletionCurrent(submitted, "workspace-a:2", 7)).toBe(true);
  });
});

describe("profile revision ordering", () => {
  it("does not replace a newer displayed profile with a replayed response", () => {
    const current = { revision: 5, value: "new" };
    const replayed = { revision: 4, value: "old" };

    expect(preferNewerRevision(current, replayed)).toBe(current);
    expect(
      preferNewerRevision(current, { revision: 6, value: "latest" }).revision,
    ).toBe(6);
  });
});

describe("mutationRequestOptions", () => {
  it("sends JSON and the server-required UUID idempotency header", async () => {
    const body = { expectedRevision: 3, name: "A" };
    const request = mutationRequestOptions(
      "POST",
      body,
      "b9c6f2e2-f52f-4f06-b18c-78b807c16132",
    );
    const headers = new Headers(request.headers);

    expect(request.method).toBe("POST");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(headers.get("Idempotency-Key")).toBe(
      "b9c6f2e2-f52f-4f06-b18c-78b807c16132",
    );
    expect(JSON.parse(String(request.body))).toEqual(body);
  });
});

describe("refresh admission errors", () => {
  it("recognizes an authorized existing refresh ID from a typed conflict", () => {
    expect(
      refreshAdmissionFailure({
        code: "CONFLICT",
        status: 409,
        fields: {
          existingJobId: "f7fc6d72-093d-4c7d-9bef-1304c9dd0ac3",
        },
      }),
    ).toEqual({
      kind: "active_job",
      existingJobId: "f7fc6d72-093d-4c7d-9bef-1304c9dd0ac3",
    });
  });

  it("accepts only bounded retry timing from a typed rate limit", () => {
    expect(
      refreshAdmissionFailure({
        code: "RATE_LIMITED",
        status: 429,
        fields: { retryAfterSeconds: "60" },
      }),
    ).toEqual({ kind: "rate_limited", retryAfterSeconds: 60 });
    expect(
      refreshAdmissionFailure({
        code: "RATE_LIMITED",
        status: 429,
        fields: { retryAfterSeconds: "0" },
      }),
    ).toBeNull();
    expect(
      refreshAdmissionFailure({
        code: "RATE_LIMITED",
        status: 429,
        fields: { retryAfterSeconds: "3601" },
      }),
    ).toBeNull();
    expect(
      refreshAdmissionFailure({
        code: "CONFLICT",
        status: 409,
        fields: { existingJobId: "not-a-uuid" },
      }),
    ).toBeNull();
  });

  it("counts down without extending a retry window", () => {
    expect(remainingRetrySeconds(61_000, 1_000)).toBe(60);
    expect(remainingRetrySeconds(2_000, 2_000)).toBe(0);
    expect(remainingRetrySeconds(1_999, 2_000)).toBe(0);
  });
});

it("late completion of a previously rejected command leaves a newer attempt intact", () => {
  const keys = new BrandMutationKeys();
  const body = { text: "Keep this offer" };
  const path = "/promotion";
  const prior = keys.begin(path, "PUT", body, 1);
  keys.complete(path, "PUT", body, prior.key);
  const next = keys.begin(path, "PUT", body, 2);
  keys.complete(path, "PUT", body, prior.key);
  expect(keys.begin(path, "PUT", body, 3)).toEqual(next);
  expect(next.key).not.toBe(prior.key);
  expect(next.command.expectedRevision).toBe(2);
});
