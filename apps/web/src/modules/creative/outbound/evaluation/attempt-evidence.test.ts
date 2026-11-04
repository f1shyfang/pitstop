import { describe, expect, it } from "vitest";
import { successfulProviderInvocationId } from "./attempt-evidence";

const attempts = [
  {
    id: "attempt-1",
    ordinal: 1,
    state: "failed",
    providerRequestId: "request-1",
  },
  {
    id: "attempt-2",
    ordinal: 2,
    state: "succeeded",
    providerRequestId: "request-2",
  },
];

describe("persisted provider retry evidence", () => {
  it("accepts one recovered transient attempt and returns the final invocation", () => {
    expect(
      successfulProviderInvocationId({
        jobState: "succeeded",
        attemptCount: 2,
        attempts,
      }),
    ).toBe("request-2");
  });

  it("accepts the configured maximum of three attempts with distinct persisted invocations", () => {
    expect(
      successfulProviderInvocationId({
        jobState: "succeeded",
        attemptCount: 3,
        attempts: [
          {
            id: "attempt-1",
            ordinal: 1,
            state: "failed",
            providerRequestId: "request-1",
          },
          {
            id: "attempt-2",
            ordinal: 2,
            state: "expired",
            providerRequestId: null,
          },
          {
            id: "attempt-3",
            ordinal: 3,
            state: "succeeded",
            providerRequestId: "request-3",
          },
        ],
      }),
    ).toBe("request-3");
  });

  it("accepts a blocked validation only when block is the expected terminal outcome", () => {
    const validationAttempts = [
      { ...attempts[1], ordinal: 1, state: "succeeded" },
    ];
    expect(
      successfulProviderInvocationId({
        jobState: "blocked",
        attemptCount: 1,
        attempts: validationAttempts,
      }),
    ).toBeNull();
    expect(
      successfulProviderInvocationId({
        jobState: "blocked",
        acceptedJobStates: ["blocked"],
        attemptCount: 1,
        attempts: validationAttempts,
      }),
    ).toBe("request-2");
  });

  it.each([
    {
      name: "more than three attempts",
      patch: {
        attemptCount: 4,
        attempts: [
          attempts[0],
          {
            ...attempts[1],
            id: "attempt-2",
            ordinal: 2,
            state: "expired",
            providerRequestId: null,
          },
          {
            ...attempts[1],
            id: "attempt-3",
            ordinal: 3,
            state: "failed",
            providerRequestId: null,
          },
          { ...attempts[1], id: "attempt-4", ordinal: 4 },
        ],
      },
    },
    {
      name: "failed final attempt",
      patch: {
        attemptCount: 2,
        attempts: [attempts[0], { ...attempts[1], state: "failed" }],
      },
    },
    {
      name: "missing successful provider invocation",
      patch: {
        attemptCount: 2,
        attempts: [attempts[0], { ...attempts[1], providerRequestId: null }],
      },
    },
    {
      name: "duplicate attempt IDs",
      patch: {
        attemptCount: 2,
        attempts: [attempts[0], { ...attempts[1], id: attempts[0].id }],
      },
    },
    {
      name: "duplicate provider invocation IDs",
      patch: {
        attemptCount: 2,
        attempts: [
          attempts[0],
          { ...attempts[1], providerRequestId: attempts[0].providerRequestId },
        ],
      },
    },
    {
      name: "non-contiguous ordinals",
      patch: {
        attemptCount: 2,
        attempts: [attempts[0], { ...attempts[1], ordinal: 3 }],
      },
    },
  ])("rejects $name", ({ patch }) => {
    expect(
      successfulProviderInvocationId({
        jobState: "succeeded",
        ...patch,
      }),
    ).toBeNull();
  });
});
