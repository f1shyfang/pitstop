import { describe, expect, it, vi } from "vitest";
import {
  createReplicateProviderFromEnv,
  ReplicateGenerationProvider,
} from "./replicate-provider";

const version = "a".repeat(64);
const request = {
  operation: "image" as const,
  model: "image-v1",
  clientReference: "creative-job-123",
  prompt: "A red bicycle in a field",
  options: { aspect_ratio: "1:1", seed: 12 },
};

function response(
  body: unknown,
  status = 200,
  headers?: HeadersInit,
): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

function configured(fetchImpl: typeof fetch, token = "secret-test-token") {
  return new ReplicateGenerationProvider({
    apiToken: token,
    models: [
      {
        key: "image-v1",
        operation: "image",
        version,
        allowedOptionKeys: ["aspect_ratio", "seed"],
      },
    ],
    manualUncertaintyReconciliation: true,
    fetch: fetchImpl,
    requestTimeoutMs: 5_000,
  });
}

describe("ReplicateGenerationProvider", () => {
  it("submits the configured immutable version to Replicate's fixed API origin", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response({ id: "pred-12345678", status: "starting" }));
    const provider = configured(fetchImpl);

    const result = await provider.submit(request);

    expect(result).toEqual({
      provider: "replicate",
      status: "accepted",
      providerJobId: "pred-12345678",
      outputUrls: [],
    });
    const firstCall = fetchImpl.mock.calls[0];
    expect(firstCall).toBeDefined();
    const [url, init] = firstCall ?? [];
    expect(url).toBe("https://api.replicate.com/v1/predictions");
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer secret-test-token",
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      version,
      input: { aspect_ratio: "1:1", seed: 12, prompt: request.prompt },
    });
  });

  it("exposes capabilities only with credentials and a valid configured model", () => {
    const missingCredentials = createReplicateProviderFromEnv({
      CREATIVE_REPLICATE_IMAGE_VERSION: version,
    });
    const configuredModel = configured(vi.fn<typeof fetch>(), "token");
    const provider = new ReplicateGenerationProvider({
      apiToken: "token",
      manualUncertaintyReconciliation: true,
      models: [
        { key: "ok", operation: "image", version },
        { key: "invalid", operation: "image", version: "latest" },
      ],
    });
    expect(missingCredentials.capabilities()).toEqual([]);
    expect(configuredModel.capabilities()).toHaveLength(1);
    expect(provider.capabilities()).toEqual([
      { provider: "replicate", model: "ok", operation: "image" },
    ]);
  });

  it("does not advertise or submit when the manual reconciliation runbook gate is off", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const provider = new ReplicateGenerationProvider({
      apiToken: "token",
      models: [{ key: "image-v1", operation: "image", version }],
      fetch: fetchImpl,
    });

    expect(provider.capabilities()).toEqual([]);
    expect(await provider.submit(request)).toMatchObject({
      status: "unknown",
      errorCode: "MANUAL_RECONCILIATION_NOT_ENABLED",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("maps running, success, failure, and cancellation states and bounds artifact URLs", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response({ id: "pred-running-123", status: "processing" }),
      )
      .mockResolvedValueOnce(
        response({
          id: "pred-success-123",
          status: "succeeded",
          output: [
            "https://files.example/result.png",
            "http://insecure.example/bad",
            "oops",
          ],
        }),
      )
      .mockResolvedValueOnce(
        response({
          id: "pred-failed-123",
          status: "failed",
          error: "secret details",
        }),
      )
      .mockResolvedValueOnce(
        response({ id: "pred-cancel-123", status: "canceled" }),
      );
    const provider = configured(fetchImpl);

    expect((await provider.get("job-ref", "pred-running-123")).status).toBe(
      "running",
    );
    expect(await provider.get("job-ref", "pred-success-123")).toEqual({
      provider: "replicate",
      status: "succeeded",
      providerJobId: "pred-success-123",
      outputUrls: ["https://files.example/result.png"],
    });
    const failed = await provider.get("job-ref", "pred-failed-123");
    expect(failed).toMatchObject({
      status: "failed",
      errorCode: "PROVIDER_GENERATION_FAILED",
    });
    expect(JSON.stringify(failed)).not.toContain("secret details");
    expect((await provider.cancel("job-ref", "pred-cancel-123")).status).toBe(
      "canceled",
    );
    expect(fetchImpl.mock.calls[3]?.[1]?.method).toBe("POST");
    expect(fetchImpl.mock.calls[3]?.[0]).toBe(
      "https://api.replicate.com/v1/predictions/pred-cancel-123/cancel",
    );
  });

  it("does not retry or claim client-reference lookup after ambiguous submit outcomes", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("socket timed out"));
    const provider = configured(fetchImpl);

    const result = await provider.submit(request);
    const lookup = await provider.get(request.clientReference);

    expect(result).toMatchObject({
      status: "unknown",
      errorCode: "SUBMIT_OUTCOME_UNKNOWN",
    });
    expect(lookup).toMatchObject({
      status: "unknown",
      errorCode: "LOOKUP_BY_CLIENT_REFERENCE_UNSUPPORTED",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain("socket timed out");
  });

  it("keeps server errors and rate limits unknown, while rejecting definite invalid requests safely", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({ error: "private provider text" }, 503))
      .mockResolvedValueOnce(
        response({ error: "private provider text" }, 429, {
          "Retry-After": "4",
        }),
      )
      .mockResolvedValueOnce(response({ error: "private provider text" }, 422));
    const provider = configured(fetchImpl);

    expect(await provider.submit(request)).toMatchObject({
      status: "unknown",
      errorCode: "SUBMIT_OUTCOME_UNKNOWN",
    });
    expect(await provider.submit(request)).toMatchObject({
      status: "unknown",
      errorCode: "SUBMIT_OUTCOME_UNKNOWN",
      retryAfterMs: 4_000,
    });
    const rejected = await provider.submit(request);
    expect(rejected).toMatchObject({
      status: "failed",
      errorCode: "PROVIDER_REJECTED_REQUEST",
    });
    expect(JSON.stringify(rejected)).not.toContain("private provider text");
  });

  it("honors configured request timeout and prevents arbitrary prompt-field/options injection", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response({ id: "pred-12345678", status: "starting" }));
    const provider = new ReplicateGenerationProvider({
      apiToken: "token",
      manualUncertaintyReconciliation: true,
      models: [
        {
          key: "image-v1",
          operation: "image",
          version,
          promptField: "text_prompt",
          allowedOptionKeys: ["aspect_ratio"],
        },
      ],
      requestTimeoutMs: 500,
      fetch: fetchImpl,
    });

    const invalid = await provider.submit({
      ...request,
      options: { input: { nested: "bad" } as never },
    });
    expect(invalid).toMatchObject({
      status: "failed",
      errorCode: "INVALID_PROVIDER_INPUT",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(
      await provider.submit({
        ...request,
        options: { unsupported_control: "1:1" },
      }),
    ).toMatchObject({
      status: "failed",
      errorCode: "INVALID_PROVIDER_INPUT",
    });
    await provider.submit({ ...request, options: { aspect_ratio: "1:1" } });
    const init = fetchImpl.mock.calls[0]?.[1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const signal = init?.signal;
    expect(signal).toBeInstanceOf(AbortSignal);
    if (signal) expect(signal.aborted).toBe(false);
    expect(JSON.parse(String(init?.body)).input).toEqual({
      aspect_ratio: "1:1",
      text_prompt: request.prompt,
    });
  });
});
