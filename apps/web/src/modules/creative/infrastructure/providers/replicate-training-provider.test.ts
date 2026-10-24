import { describe, expect, it, vi } from "vitest";
import {
  createReplicateTrainingProviderFromEnv,
  ReplicateTrainingProvider,
} from "./replicate-training-provider";

const version = "b".repeat(64);
const datasetUrl =
  "https://media.example.test/training/persona-1.zip?token=signed";
const modelConfig = {
  key: "persona-v1",
  modelOwner: "studio-org",
  modelName: "character-model",
  modelVersion: version,
  destinationOwner: "studio-org",
  destinationName: "persona-output",
  trainingDataField: "input_images",
  allowedOptionKeys: ["steps", "captioning"],
};

function response(
  body: unknown,
  status = 200,
  headers?: HeadersInit,
): Response {
  return new Response(JSON.stringify(body), { status, headers });
}

function configured(fetchImpl: typeof fetch, token = "secret-training-token") {
  return new ReplicateTrainingProvider({
    apiToken: token,
    models: [modelConfig],
    manualUncertaintyReconciliation: true,
    allowedDatasetOrigins: ["https://media.example.test"],
    fetch: fetchImpl,
    requestTimeoutMs: 5_000,
  });
}

const request = {
  model: "persona-v1",
  clientReference: "creative-training-job-123",
  datasetUrl,
  options: { steps: 700, captioning: true },
};

describe("ReplicateTrainingProvider", () => {
  it("uses the documented training endpoint and destination/input request shape", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response({ id: "training-12345678", status: "starting" }),
      );
    const provider = configured(fetchImpl);

    expect(await provider.submit(request)).toEqual({
      provider: "replicate",
      status: "accepted",
      trainingId: "training-12345678",
      artifactUrls: [],
    });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe(
      `https://api.replicate.com/v1/models/studio-org/character-model/versions/${version}/trainings`,
    );
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer secret-training-token",
    );
    expect(JSON.parse(String(init?.body))).toEqual({
      destination: "studio-org/persona-output",
      input: { steps: 700, captioning: true, input_images: datasetUrl },
    });
  });

  it("keeps training capability unavailable without credentials, destination, version, or allowed storage origin", () => {
    const missingCredentials = createReplicateTrainingProviderFromEnv({
      CREATIVE_REPLICATE_TRAINING_MODEL_OWNER: "studio-org",
      CREATIVE_REPLICATE_TRAINING_MODEL_NAME: "character-model",
      CREATIVE_REPLICATE_TRAINING_MODEL_VERSION: version,
      CREATIVE_REPLICATE_TRAINING_DESTINATION_OWNER: "studio-org",
      CREATIVE_REPLICATE_TRAINING_DESTINATION_NAME: "persona-output",
      CREATIVE_REPLICATE_TRAINING_DATA_FIELD: "input_images",
      CREATIVE_REPLICATE_TRAINING_INPUT_ORIGINS: "https://media.example.test",
      CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION: "enabled",
    });
    const missingStorage = new ReplicateTrainingProvider({
      apiToken: "token",
      models: [modelConfig],
      manualUncertaintyReconciliation: true,
    });
    const missingModelDetails = createReplicateTrainingProviderFromEnv({
      REPLICATE_API_TOKEN: "token",
      CREATIVE_REPLICATE_TRAINING_MODEL_OWNER: "studio-org",
      CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION: "enabled",
    });

    expect(missingCredentials.capabilities()).toEqual([]);
    expect(missingStorage.capabilities()).toEqual([]);
    expect(missingModelDetails.capabilities()).toEqual([]);
    expect(configured(vi.fn<typeof fetch>()).capabilities()).toEqual([
      {
        provider: "replicate",
        model: "persona-v1",
        destination: "studio-org/persona-output",
      },
    ]);
  });

  it("does not advertise or submit when the manual reconciliation runbook gate is off", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const provider = new ReplicateTrainingProvider({
      apiToken: "token",
      models: [modelConfig],
      allowedDatasetOrigins: ["https://media.example.test"],
      fetch: fetchImpl,
    });

    expect(provider.capabilities()).toEqual([]);
    expect(await provider.submit(request)).toMatchObject({
      status: "unknown",
      errorCode: "MANUAL_RECONCILIATION_NOT_ENABLED",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("maps training states and exposes generated version/artifact candidates without claiming verification", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response({ id: "training-running-123", status: "processing" }),
      )
      .mockResolvedValueOnce(
        response({
          id: "training-success-123",
          status: "succeeded",
          output: {
            version: `studio-org/persona-output:${version}`,
            weights: "https://files.example.test/weights.tar",
          },
        }),
      )
      .mockResolvedValueOnce(
        response({ id: "training-no-id-123", status: "succeeded", output: {} }),
      )
      .mockResolvedValueOnce(
        response({
          id: "training-failed-123",
          status: "failed",
          error: "private",
        }),
      )
      .mockResolvedValueOnce(
        response({ id: "training-canceled-123", status: "canceled" }),
      );
    const provider = configured(fetchImpl);

    expect((await provider.get("job", "training-running-123")).status).toBe(
      "running",
    );
    expect(await provider.get("job", "training-success-123")).toEqual({
      provider: "replicate",
      status: "succeeded",
      trainingId: "training-success-123",
      trainedVersionId: `studio-org/persona-output:${version}`,
      artifactUrls: ["https://files.example.test/weights.tar"],
    });
    expect(await provider.get("job", "training-no-id-123")).toMatchObject({
      status: "unknown",
      errorCode: "TRAINING_ARTIFACT_ID_MISSING",
    });
    const failed = await provider.get("job", "training-failed-123");
    expect(failed).toMatchObject({
      status: "failed",
      errorCode: "PROVIDER_TRAINING_FAILED",
    });
    expect(JSON.stringify(failed)).not.toContain("private");
    expect((await provider.cancel("job", "training-canceled-123")).status).toBe(
      "canceled",
    );
    expect(fetchImpl.mock.calls[4]?.[1]?.method).toBe("POST");
    expect(fetchImpl.mock.calls[4]?.[0]).toBe(
      "https://api.replicate.com/v1/trainings/training-canceled-123/cancel",
    );
  });

  it("rejects untrusted dataset URLs and never uses browser-provided origins", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const provider = configured(fetchImpl);

    for (const unsafeUrl of [
      "http://media.example.test/training.zip",
      "https://attacker.example/training.zip",
      "https://user:pass@media.example.test/training.zip",
      "https://media.example.test.evil/training.zip",
    ]) {
      expect(
        await provider.submit({ ...request, datasetUrl: unsafeUrl }),
      ).toMatchObject({
        status: "failed",
        errorCode: "INVALID_TRAINING_INPUT",
      });
    }
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(
      await provider.submit({
        ...request,
        options: { unsupported_training_control: true },
      }),
    ).toMatchObject({
      status: "failed",
      errorCode: "INVALID_TRAINING_INPUT",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("keeps ambiguous create responses unknown with no blind retry or reference-based lookup", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new Error("socket timeout"));
    const provider = configured(fetchImpl);

    const result = await provider.submit(request);
    const lookup = await provider.get(request.clientReference);

    expect(result).toMatchObject({
      status: "unknown",
      errorCode: "TRAINING_SUBMIT_OUTCOME_UNKNOWN",
    });
    expect(lookup).toMatchObject({
      status: "unknown",
      errorCode: "LOOKUP_BY_CLIENT_REFERENCE_UNSUPPORTED",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain("socket timeout");
  });

  it("keeps server errors unknown and sanitizes definite request rejections", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(response({ error: "provider private text" }, 503))
      .mockResolvedValueOnce(response({ error: "provider private text" }, 422));
    const provider = configured(fetchImpl);

    expect(await provider.submit(request)).toMatchObject({
      status: "unknown",
      errorCode: "TRAINING_SUBMIT_OUTCOME_UNKNOWN",
    });
    const rejected = await provider.submit(request);
    expect(rejected).toMatchObject({
      status: "failed",
      errorCode: "PROVIDER_REJECTED_TRAINING_REQUEST",
    });
    expect(JSON.stringify(rejected)).not.toContain("provider private text");
  });
});
