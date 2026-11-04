import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { APICallError, NoObjectGeneratedError } from "ai";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  assertScoringTransportCheckpoint,
  runScoringTransport,
  SCORING_TRANSPORT_POLICY,
  SCORING_TRANSPORT_POLICY_SHA256,
  type ScoringTransportReceipt,
  unresolvedScoringTransportReceipts,
} from "./scoring-transport";

const operation = {
  candidateId: "candidate-1",
  grader: "grader-1",
  stage: "grade" as const,
};
const httpError = (statusCode: number, requestId = "req-safe") =>
  new APICallError({
    message: "private provider message",
    url: "https://private.invalid",
    requestBodyValues: { secret: "private input" },
    statusCode,
    responseBody: "private response body",
    responseHeaders: {
      "X-Request-Id": requestId,
      authorization: "private credential",
    },
  });
const valid = { providerRequestId: "resp-valid", score: 0 };
function setup() {
  const receipts: ScoringTransportReceipt[] = [];
  const checkpoint = vi.fn(async () => {});
  const accept = vi.fn();
  const wait = vi.fn(async () => {});
  return { operation, receipts, checkpoint, accept, wait };
}

describe("audited scoring transport", () => {
  it.each([429, 503])(
    "retains HTTP %s before retry and accepts a valid zero without rerolling",
    async (status) => {
      const state = setup();
      const run = vi
        .fn()
        .mockRejectedValueOnce(httpError(status))
        .mockResolvedValue(valid);
      const checkpoints: ScoringTransportReceipt[][] = [];
      state.checkpoint.mockImplementation(async () => {
        checkpoints.push(structuredClone(state.receipts));
      });
      expect(await runScoringTransport({ ...state, run })).toEqual(valid);
      expect(run).toHaveBeenCalledTimes(2);
      expect(state.accept).toHaveBeenCalledExactlyOnceWith(valid);
      expect(state.wait).toHaveBeenCalledExactlyOnceWith(5000);
      expect(checkpoints[0]).toMatchObject([
        { outcome: "started", attempt: 1 },
      ]);
      expect(checkpoints[1]).toMatchObject([
        {
          outcome: "http_error",
          statusCode: status,
          requestId: "req-safe",
          delayMs: 5000,
          resolvedByProviderRequestId: null,
        },
      ]);
      expect(state.receipts).toMatchObject([
        {
          outcome: "http_error",
          attempt: 1,
          resolvedByProviderRequestId: "resp-valid",
        },
        {
          outcome: "completed",
          attempt: 2,
          resolvedByProviderRequestId: "resp-valid",
        },
      ]);
      expect(
        unresolvedScoringTransportReceipts(
          state.receipts,
          () => valid.providerRequestId,
        ),
      ).toBe(0);
      expect(JSON.stringify(state.receipts)).not.toMatch(
        /private|authorization|responseBody/,
      );
    },
  );

  it.each([
    ["8", 8000, true],
    ["Thu, 01 Jan 1970 00:00:12 GMT", 12000, true],
    ["20", 0, false],
    ["1.5", 0, false],
    ["-1", 0, false],
    ["tomorrow", 0, false],
    ["Fri, 01 Jan 1970 00:00:12 GMT", 0, false],
    ["Wed, 31 Dec 1969 23:59:59 GMT", 5000, true],
    ["malformed-private-retry-header", 0, false],
  ] as const)(
    "honors bounded Retry-After %s or stops",
    async (header, delay, retries) => {
      const state = setup();
      const error = new APICallError({
        message: "private overload",
        url: "https://private.invalid",
        requestBodyValues: {},
        statusCode: 503,
        responseHeaders: { "Retry-After": header },
      });
      const run = vi.fn().mockRejectedValueOnce(error).mockResolvedValue(valid);
      const promise = runScoringTransport({ ...state, run, now: () => 0 });
      if (retries) {
        await expect(promise).resolves.toEqual(valid);
        expect(state.wait).toHaveBeenCalledExactlyOnceWith(delay);
        expect(run).toHaveBeenCalledTimes(2);
      } else {
        await expect(promise).rejects.toThrow("HTTP 503");
        expect(state.wait).not.toHaveBeenCalled();
        expect(run).toHaveBeenCalledOnce();
      }
      expect(state.receipts[0]?.delayMs).toBe(delay);
      expect(JSON.stringify(state.receipts)).not.toContain("private");
    },
  );

  it("exhausts exactly three known server errors and keeps them unresolved", async () => {
    const state = setup();
    const run = vi.fn().mockRejectedValue(httpError(503));
    await expect(runScoringTransport({ ...state, run })).rejects.toThrow(
      "HTTP 503",
    );
    expect(run).toHaveBeenCalledTimes(3);
    expect(state.receipts.map((receipt) => receipt.attempt)).toEqual([1, 2, 3]);
    expect(state.receipts.map((receipt) => receipt.delayMs)).toEqual([
      5000, 15000, 0,
    ]);
    expect(
      unresolvedScoringTransportReceipts(
        state.receipts,
        () => "even-a-present-grade",
      ),
    ).toBe(3);
    await expect(runScoringTransport({ ...state, run })).rejects.toThrow(
      /cannot be redispatched/,
    );
    expect(run).toHaveBeenCalledTimes(3);
  });

  it.each([
    httpError(400),
    httpError(401),
    httpError(403),
    httpError(408),
    httpError(409),
    new Error("private network response"),
    new DOMException("private abort", "AbortError"),
    { statusCode: 503, message: "untyped fake HTTP response" },
    new NoObjectGeneratedError({
      text: "private generated output",
      response: {
        id: "resp-invalid",
        timestamp: new Date(),
        modelId: "grader",
      },
      usage: {
        inputTokens: 1,
        inputTokenDetails: {
          noCacheTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        outputTokens: 1,
        outputTokenDetails: { textTokens: 1, reasoningTokens: 0 },
        totalTokens: 2,
      },
      finishReason: "stop",
    }),
    new z.ZodError([]),
    new SyntaxError("private invalid JSON"),
  ])("does not retry terminal, unknown or parsing errors %#", async (error) => {
    const state = setup();
    const run = vi.fn().mockRejectedValue(error);
    await expect(runScoringTransport({ ...state, run })).rejects.toThrow(
      /Scoring failed/,
    );
    expect(run).toHaveBeenCalledOnce();
    expect(state.wait).not.toHaveBeenCalled();
    expect(state.accept).not.toHaveBeenCalled();
    expect(state.receipts).toHaveLength(1);
    expect(state.receipts[0]?.resolvedByProviderRequestId).toBeNull();
    expect(JSON.stringify(state.receipts)).not.toMatch(
      /private|responseBody|generated output/,
    );
  });

  it("drops unsafe request headers and never persists response or request bodies", async () => {
    const state = setup();
    const run = vi
      .fn()
      .mockRejectedValue(httpError(400, "req-safe\nprivate body"));
    await expect(runScoringTransport({ ...state, run })).rejects.toThrow(
      "HTTP 400",
    );
    expect(state.receipts[0]?.requestId).toBeNull();
    expect(JSON.stringify(state.receipts)).not.toMatch(
      /private|credential|requestBody|responseBody/,
    );
  });

  it("resumes a persisted known HTTP error without resetting the attempt budget and saves the score atomically", async () => {
    const directory = await mkdtemp(
      join(tmpdir(), "outbound-scoring-transport-"),
    );
    const path = join(directory, "checkpoint.json");
    const state = setup();
    const artifact = {
      transportPolicy: SCORING_TRANSPORT_POLICY,
      transportPolicySha256: SCORING_TRANSPORT_POLICY_SHA256,
      transportFailures: state.receipts,
      result: null as typeof valid | null,
    };
    const checkpoint = async () => {
      await writeFile(path, JSON.stringify(artifact));
      if (artifact.transportFailures.at(-1)?.outcome === "http_error")
        throw new Error("Simulated process interruption");
    };
    await expect(
      runScoringTransport({
        ...state,
        run: async () => {
          throw httpError(503);
        },
        checkpoint,
      }),
    ).rejects.toThrow("Simulated process interruption");
    const persisted = JSON.parse(await readFile(path, "utf8"));
    assertScoringTransportCheckpoint(persisted);
    const resumed = { ...persisted, result: null as typeof valid | null };
    const run = vi.fn().mockResolvedValue(valid);
    await runScoringTransport<typeof valid>({
      ...state,
      receipts: resumed.transportFailures,
      run,
      accept: (result) => {
        resumed.result = result;
      },
      checkpoint: async () => {
        await writeFile(path, JSON.stringify(resumed));
      },
    });
    const final = JSON.parse(await readFile(path, "utf8"));
    expect(run).toHaveBeenCalledOnce();
    expect(final.result).toEqual(valid);
    expect(final.transportFailures).toMatchObject([
      { attempt: 1, resolvedByProviderRequestId: "resp-valid" },
      {
        attempt: 2,
        outcome: "completed",
        resolvedByProviderRequestId: "resp-valid",
      },
    ]);
    expect(
      unresolvedScoringTransportReceipts(
        final.transportFailures,
        () => final.result.providerRequestId,
      ),
    ).toBe(0);
  });

  it.each(["started", "completed", "failed"] as const)(
    "rejects a prior %s receipt even when the latest receipt is retryable HTTP",
    async (outcome) => {
      const state = setup();
      state.receipts.push(
        {
          ...operation,
          id: randomUUID(),
          attempt: 1,
          outcome,
          statusCode: null,
          requestId: null,
          delayMs: 0,
          resolvedByProviderRequestId: null,
        },
        {
          ...operation,
          id: randomUUID(),
          attempt: 2,
          outcome: "http_error",
          statusCode: 503,
          requestId: "req-later",
          delayMs: 15000,
          resolvedByProviderRequestId: null,
        },
      );
      const run = vi.fn().mockResolvedValue(valid);
      await expect(runScoringTransport({ ...state, run })).rejects.toThrow(
        /cannot be redispatched/,
      );
      expect(run).not.toHaveBeenCalled();
      expect(state.wait).not.toHaveBeenCalled();
      expect(state.checkpoint).not.toHaveBeenCalled();
    },
  );

  it.each(["20", "1.5", "-1", "malformed-private-retry-header"])(
    "cannot resume stopped Retry-After %s",
    async (header) => {
      const state = setup();
      const error = new APICallError({
        message: "private overload",
        url: "https://private.invalid",
        requestBodyValues: {},
        statusCode: 503,
        responseHeaders: { "Retry-After": header },
      });
      const initial = vi.fn().mockRejectedValue(error);
      await expect(
        runScoringTransport({ ...state, run: initial }),
      ).rejects.toThrow("HTTP 503");
      expect(state.receipts[0]?.delayMs).toBe(0);
      const resumed = vi.fn().mockResolvedValue(valid);
      await expect(
        runScoringTransport({ ...state, run: resumed }),
      ).rejects.toThrow(/cannot be redispatched/);
      expect(resumed).not.toHaveBeenCalled();
      expect(state.wait).not.toHaveBeenCalled();
    },
  );

  it("does not redispatch an interrupted in-flight attempt", async () => {
    const state = setup();
    state.checkpoint.mockRejectedValueOnce(new Error("Stopped after write"));
    const run = vi.fn().mockResolvedValue(valid);
    await expect(runScoringTransport({ ...state, run })).rejects.toThrow(
      "Stopped after write",
    );
    await expect(runScoringTransport({ ...state, run })).rejects.toThrow(
      /cannot be redispatched/,
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("rejects legacy, changed-policy and malformed receipt checkpoints", () => {
    const compatible = {
      transportPolicy: SCORING_TRANSPORT_POLICY,
      transportPolicySha256: SCORING_TRANSPORT_POLICY_SHA256,
      transportFailures: [],
    };
    expect(() => assertScoringTransportCheckpoint(compatible)).not.toThrow();
    expect(() => assertScoringTransportCheckpoint({})).toThrow(/policy/);
    expect(() =>
      assertScoringTransportCheckpoint({
        ...compatible,
        transportPolicySha256: "wrong",
      }),
    ).toThrow(/policy/);
    expect(() =>
      assertScoringTransportCheckpoint({
        ...compatible,
        transportPolicy: { ...SCORING_TRANSPORT_POLICY, maxAttempts: 4 },
      }),
    ).toThrow(/policy/);
    expect(() =>
      assertScoringTransportCheckpoint({
        ...compatible,
        transportFailures: [{ secretBody: "private" }],
      }),
    ).toThrow();
  });
});
