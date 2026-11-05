import { describe, expect, it, vi } from "vitest";
import {
  OPENAI_BRAND_IMAGE_MODEL_KEY,
  OPENAI_BRAND_IMAGE_MODEL_VERSION,
  OPENAI_BRAND_IMAGE_RESPONSES_MODEL,
} from "./openai-brand-image-reference";
import { OpenAIGenerationProvider } from "./openai-provider";

const clientReference = "creative:job-123";
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const imageCall = {
  id: "ig_image123",
  type: "image_generation_call",
  status: "completed",
  action: "generate",
  result: jpeg.toString("base64"),
};

function response(overrides: Record<string, unknown> = {}, status = 200) {
  return new Response(
    JSON.stringify({
      id: "resp_abc123",
      status: "completed",
      background: true,
      store: true,
      model: OPENAI_BRAND_IMAGE_RESPONSES_MODEL,
      max_output_tokens: 512,
      max_tool_calls: 1,
      tool_choice: { type: "image_generation" },
      metadata: {
        creative_client_reference: clientReference,
        creative_model_version: OPENAI_BRAND_IMAGE_MODEL_VERSION,
        creative_action: "generate",
        creative_size: "1024x1024",
      },
      tools: [
        {
          type: "image_generation",
          model: OPENAI_BRAND_IMAGE_MODEL_VERSION,
          quality: "low",
          size: "1024x1024",
          output_format: "jpeg",
        },
      ],
      output: [imageCall],
      ...overrides,
    }),
    { status, headers: { "content-type": "application/json" } },
  );
}

function provider(
  fetch: typeof globalThis.fetch,
  extra: Record<string, unknown> = {},
) {
  return new OpenAIGenerationProvider({
    apiKey: "test-secret",
    manualUncertaintyReconciliation: true,
    fetch,
    ...extra,
  });
}

function mockFetch(
  implementation: typeof globalThis.fetch = async () => response(),
) {
  return vi.fn(implementation);
}

function input(overrides: Record<string, unknown> = {}) {
  return {
    operation: "image" as const,
    model: OPENAI_BRAND_IMAGE_MODEL_KEY,
    clientReference,
    prompt: "A simple orange fruit illustration",
    ...overrides,
  };
}

describe("OpenAI Responses image provider", () => {
  it("sends one forced, low-quality background image call and maps its durable output handle", async () => {
    const fetch = mockFetch();
    const instance = provider(fetch);
    expect(instance.capabilities()).toEqual([
      {
        provider: "openai",
        model: OPENAI_BRAND_IMAGE_MODEL_KEY,
        operation: "image",
      },
    ]);

    const result = await instance.submit(input());
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, request] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(request.method).toBe("POST");
    expect(new Headers(request.headers).get("authorization")).toBe(
      "Bearer test-secret",
    );
    const body = JSON.parse(String(request.body));
    expect(body).toMatchObject({
      model: OPENAI_BRAND_IMAGE_RESPONSES_MODEL,
      background: true,
      store: true,
      max_output_tokens: 512,
      metadata: {
        creative_client_reference: clientReference,
        creative_model_version: OPENAI_BRAND_IMAGE_MODEL_VERSION,
        creative_action: "generate",
        creative_size: "1024x1024",
      },
      tool_choice: { type: "image_generation" },
      max_tool_calls: 1,
      tools: [
        {
          type: "image_generation",
          model: OPENAI_BRAND_IMAGE_MODEL_VERSION,
          action: "generate",
          quality: "low",
          size: "1024x1024",
          output_format: "jpeg",
        },
      ],
    });
    expect(result.status).toBe("succeeded");
    expect(result.outputCount).toBe(1);
    expect(result.outputUrls).toEqual([
      expect.stringMatching(
        /^https:\/\/api\.openai\.com\/v1\/responses\/resp_abc123#image=ig_image123&model=gpt-6-astra&client=/,
      ),
    ]);
    expect(result.verifiedObservation).toMatchObject({
      authenticated: true,
      modelVersion: OPENAI_BRAND_IMAGE_MODEL_VERSION,
      responseId: "resp_abc123",
    });
  });

  it("maps only authenticated response identity and retains exact image-call cardinality", async () => {
    const mismatched = provider(
      mockFetch(async () => response({ model: "gpt-6.1-sol" })),
    );
    await expect(mismatched.submit(input())).resolves.toMatchObject({
      status: "unknown",
      outputUrls: [],
      errorCode: "PROVIDER_ID_MODEL_OR_REFERENCE_MISMATCH",
    });

    const duplicate = provider(
      mockFetch(async () =>
        response({ output: [imageCall, { ...imageCall, id: "ig_two" }] }),
      ),
    );
    await expect(duplicate.submit(input())).resolves.toMatchObject({
      status: "succeeded",
      outputCount: 2,
      outputUrls: [],
    });
  });

  it("does not attest from metadata if the response does not echo the pinned image tool", async () => {
    const alteredTools = [
      {
        type: "image_generation",
        model: "gpt-image-2.5-sunburst",
        action: "generate",
        quality: "low",
        size: "1024x1024",
        output_format: "jpeg",
      },
    ];
    const correct = provider(mockFetch());
    const verified = await correct.submit(input());
    for (const toolConfig of [alteredTools, undefined]) {
      const badResponse = () => response({ tools: toolConfig });
      const submit = provider(mockFetch(async () => badResponse()));
      await expect(submit.submit(input())).resolves.toMatchObject({
        status: "unknown",
        outputUrls: [],
        errorCode: "PROVIDER_ID_MODEL_OR_REFERENCE_MISMATCH",
      });

      const lookup = provider(mockFetch(async () => badResponse()));
      await expect(
        lookup.get(clientReference, "resp_abc123", 5000, {
          model: OPENAI_BRAND_IMAGE_MODEL_KEY,
          modelVersion: OPENAI_BRAND_IMAGE_MODEL_VERSION,
        }),
      ).resolves.toMatchObject({
        status: "unknown",
        errorCode: "PROVIDER_ID_MODEL_OR_REFERENCE_MISMATCH",
      });

      const artifact = provider(mockFetch(async () => badResponse()));
      await expect(
        artifact.downloadArtifact(verified.outputUrls[0]!),
      ).rejects.toThrow("PROVIDER_OUTPUT_IDENTITY_MISMATCH");
    }
  });

  it("keeps provider unavailable until uncertainty reconciliation is explicitly enabled", async () => {
    const fetch = mockFetch();
    const instance = new OpenAIGenerationProvider({
      apiKey: "test-secret",
      fetch,
    });
    expect(instance.capabilities()).toEqual([]);
    expect(instance.preflight(input())).toMatchObject({
      ok: false,
      errorCode: "MANUAL_RECONCILIATION_NOT_ENABLED",
    });
    await expect(instance.submit(input())).resolves.toMatchObject({
      status: "unknown",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("returns unknown after an ambiguous submit without automatic retry", async () => {
    const fetch = mockFetch(async () => {
      throw new Error("network reset");
    });
    const result = await provider(fetch).submit(input());
    expect(result).toMatchObject({
      status: "unknown",
      errorCode: "SUBMIT_OUTCOME_UNKNOWN",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("supports durable lookup and cancel only with an opaque response id", async () => {
    const fetch = mockFetch(async () =>
      response({ status: "in_progress", output: [] }),
    );
    const instance = provider(fetch);
    await expect(
      instance.get(clientReference, "resp_abc123", 5000, {
        model: OPENAI_BRAND_IMAGE_MODEL_KEY,
        modelVersion: OPENAI_BRAND_IMAGE_MODEL_VERSION,
      }),
    ).resolves.toMatchObject({
      status: "running",
      providerJobId: "resp_abc123",
    });
    expect(fetch.mock.calls[0]?.[0]).toBe(
      "https://api.openai.com/v1/responses/resp_abc123",
    );

    await expect(
      instance.cancel(clientReference, "resp_abc123"),
    ).resolves.toMatchObject({ status: "running" });
    expect(fetch.mock.calls[1]?.[0]).toBe(
      "https://api.openai.com/v1/responses/resp_abc123/cancel",
    );
    expect(fetch.mock.calls[1]?.[1]).toMatchObject({ method: "POST" });
    await expect(
      instance.get(clientReference, "https://attacker.invalid/id"),
    ).resolves.toMatchObject({
      status: "unknown",
    });
    expect(
      await instance.get(clientReference, "https://attacker.invalid/id"),
    ).not.toHaveProperty("providerJobId");
  });

  it("downloads only the same authenticated completed image through the OpenAI response API", async () => {
    const fetch = mockFetch();
    const instance = provider(fetch);
    const submitted = await instance.submit(input());
    const result = await instance.downloadArtifact(submitted.outputUrls[0]!);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]?.[0]).toBe(
      "https://api.openai.com/v1/responses/resp_abc123",
    );
    expect(
      new Headers(fetch.mock.calls[1]?.[1]?.headers).get("authorization"),
    ).toBe("Bearer test-secret");
    expect(result.contentType).toBe("image/jpeg");
    expect(result.bytes).toEqual(new Uint8Array(jpeg));
  });

  it("rejects modified handles, mismatched response metadata and oversized image payloads", async () => {
    const instance = provider(mockFetch());
    await expect(
      instance.downloadArtifact(
        "https://attacker.invalid/v1/responses/resp_abc123#image=ig_image123",
      ),
    ).rejects.toThrow("PROVIDER_OUTPUT_URL_NOT_ALLOWED");

    const submitted = await instance.submit(input());
    const wrongReference = provider(
      mockFetch(async () =>
        response({
          metadata: {
            creative_client_reference: "other",
            creative_model_version: OPENAI_BRAND_IMAGE_MODEL_VERSION,
          },
        }),
      ),
    );
    await expect(
      wrongReference.downloadArtifact(submitted.outputUrls[0]!),
    ).rejects.toThrow("PROVIDER_OUTPUT_IDENTITY_MISMATCH");

    const oversizedCall = {
      ...imageCall,
      result: Buffer.alloc(10 * 1024 * 1024 + 1).toString("base64"),
    };
    const oversized = provider(
      mockFetch(async () => response({ output: [oversizedCall] })),
    );
    const oversizedSubmission = await oversized.submit(input());
    await expect(
      oversized.downloadArtifact(oversizedSubmission.outputUrls[0]!),
    ).rejects.toThrow("PROVIDER_OUTPUT_TOO_LARGE_OR_INVALID");
  });

  it("validates Brand reference media before including it in the request", async () => {
    const fetch = mockFetch();
    const instance = provider(fetch);
    const brandReferenceImage = {
      assetId: "asset-1",
      version: "1",
      mime: "image/jpeg" as const,
      dataUri: `data:image/jpeg;base64,${Buffer.from("jpeg").toString("base64")}`,
    };
    expect(instance.preflight(input({ brandReferenceImage }))).toEqual({
      ok: true,
      modelVersion: OPENAI_BRAND_IMAGE_MODEL_VERSION,
    });
    await instance.submit(input({ brandReferenceImage }));
    const request = fetch.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(String(request.body));
    expect(body.input[0].content).toContainEqual({
      type: "input_image",
      image_url: brandReferenceImage.dataUri,
    });
    expect(body.tools[0].action).toBe("edit");

    const maxReferenceBytes = Buffer.alloc(750 * 1024).toString("base64");
    expect(
      instance.preflight(
        input({
          brandReferenceImage: {
            assetId: "asset-max",
            version: "1",
            mime: "image/jpeg",
            dataUri: `data:image/jpeg;base64,${maxReferenceBytes}`,
          },
        }),
      ),
    ).toMatchObject({ ok: true });
  });
});
