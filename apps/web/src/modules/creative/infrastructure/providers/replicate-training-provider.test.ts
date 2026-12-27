import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  createGenerationRunner,
  type GenerationBillingPort,
  GenerationLeaseLostError,
} from "../../application/generation-jobs";
import type { CreativeSql } from "../postgres-creative-repository";
import { createPostgresGenerationRepository } from "../postgres-generation-repository";
import type { GenerationProvider } from "./contracts";
import {
  createReplicateTrainingProviderFromEnv,
  ReplicateTrainingProvider,
  type TrainingSnapshot,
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

  const env = {
    REPLICATE_API_TOKEN: "token",
    CREATIVE_REPLICATE_TRAINING_MODEL_OWNER: modelConfig.modelOwner,
    CREATIVE_REPLICATE_TRAINING_MODEL_NAME: modelConfig.modelName,
    CREATIVE_REPLICATE_TRAINING_MODEL_VERSION: version,
    CREATIVE_REPLICATE_TRAINING_DESTINATION_OWNER: modelConfig.destinationOwner,
    CREATIVE_REPLICATE_TRAINING_DESTINATION_NAME: modelConfig.destinationName,
    CREATIVE_REPLICATE_TRAINING_DATA_FIELD: modelConfig.trainingDataField,
    CREATIVE_REPLICATE_TRAINING_INPUT_ORIGINS: "https://media.example.test",
    CREATIVE_REPLICATE_MANUAL_UNCERTAINTY_RECONCILIATION: "enabled",
  };
  const model = "replicate-persona-training";

  it("advertises the configured training destination", () => {
    expect(createReplicateTrainingProviderFromEnv(env).capabilities()).toEqual([
      {
        provider: "replicate",
        model,
        destination: "studio-org/persona-output",
      },
    ]);
  });

  it.each(Object.keys(env))(
    "does not advertise or submit training without %s",
    async (missing) => {
      const fetchImpl = vi.fn<typeof fetch>();
      const provider = createReplicateTrainingProviderFromEnv(
        { ...env, [missing]: undefined },
        fetchImpl,
      );

      expect(provider.capabilities()).toEqual([]);
      const result = await provider.submit({
        model,
        datasetUrl,
        clientReference: request.clientReference,
      });
      expect(["unknown", "failed"]).toContain(result.status);
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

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

// Training admission is disabled. Seed existing work and adapt only the transport
// so the real runner and repository own every reserve, submit and retry decision.
function trainingTransport(fetchImpl: typeof fetch): GenerationProvider {
  const training = configured(fetchImpl);
  const snapshot = ({
    trainingId,
    artifactUrls,
    ...rest
  }: TrainingSnapshot) => ({
    ...rest,
    providerJobId: trainingId,
    outputUrls: artifactUrls,
  });
  return {
    id: "replicate",
    capabilities: () => [],
    submit: async ({ clientReference, model, options }) =>
      snapshot(
        await training.submit({ clientReference, model, options, datasetUrl }),
      ),
    get: async (reference, id) => snapshot(await training.get(reference, id)),
    cancel: vi.fn(),
  };
}

async function createTrainingTemplate() {
  const db = new PGlite();
  try {
    for (const path of [
      "../../../../../drizzle/0006_creative.sql",
      "../creative-claim-fence-test.sql",
    ]) {
      await db.exec(await readFile(new URL(path, import.meta.url), "utf8"));
    }
    // The legacy recovery schema has no captured-output deletion authority.
    await db.exec(`CREATE FUNCTION creative_generated_output_deletion_is_bound(uuid,uuid)
    RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT false $$`);
    return await db.dumpDataDir("none");
  } finally {
    await db.close();
  }
}

async function seedTrainingJob(db: PGlite) {
  const workspaceId = crypto.randomUUID();
  const jobId = crypto.randomUUID();
  await db.query(
    `WITH quote AS (
       INSERT INTO creative_quotes(workspace_id,actor_id,operation,input_snapshot,input_hash,billing_quote_id,expires_at)
       VALUES ($1,$2,'persona_training',$3::jsonb,repeat('a',64),'training-quote',now()+interval '1 hour')
       RETURNING *
     ), job AS (
       INSERT INTO creative_jobs(id,workspace_id,actor_id,quote_id,operation,input_snapshot,input_hash,
         idempotency_key,request_hash,provider_client_ref,execution_state,settlement_state)
       SELECT $4,workspace_id,actor_id,id,operation,input_snapshot,input_hash,
         'training-approval','request-hash',$5,'reservation_pending','reserve_pending' FROM quote
       RETURNING workspace_id,id
     )
     INSERT INTO creative_outbox(workspace_id,job_id,kind,operation_key)
     SELECT workspace_id,id,'reserve',$6 FROM job`,
    [
      workspaceId,
      crypto.randomUUID(),
      JSON.stringify({ model: request.model, options: request.options }),
      jobId,
      request.clientReference,
      `creative:${jobId}:reserve`,
    ],
  );
  const unsafe =
    (client: Pick<PGlite, "query">) =>
    async <T extends Record<string, unknown>>(
      query: string,
      values: readonly unknown[] = [],
    ) =>
      (await client.query<T>(query, [...values])).rows;
  const sql: CreativeSql = {
    unsafe: unsafe(db),
    begin: (run) => db.transaction((tx) => run({ unsafe: unsafe(tx) })),
  };
  return { sql, workspaceId, jobId };
}

describe("persona training recovery over persisted jobs", () => {
  let template: Blob;
  beforeAll(async () => {
    template = await createTrainingTemplate();
  });

  it.each([
    "a lost response",
    "lease expiry during submit",
    "acceptance",
  ] as const)(
    "keeps one reservation and one training POST across restarts after %s",
    async (outcome) => {
      // A timed-out case can still have pending queries. Never hand its
      // engine to another case or replay the schema over a partial setup.
      const db = new PGlite({ loadDataDir: template });
      onTestFinished(() => db.close());
      const { sql, jobId, workspaceId } = await seedTrainingJob(db);
      const reservationId = "training-reservation";
      const billing = {
        quote: vi.fn(),
        reserve: vi
          .fn<GenerationBillingPort["reserve"]>()
          .mockResolvedValue({ status: "unknown" }),
        lookup: vi
          .fn<GenerationBillingPort["lookup"]>()
          .mockResolvedValue({ status: "reserved", reservationId }),
        capture: vi.fn(),
        release: vi.fn(),
      };
      const trainingId = "training-12345678";
      const fetchImpl = vi.fn<typeof fetch>();
      const reserveOutput = vi.fn(async () => ({ id: "output-hold" }));
      const hasSavedId = outcome === "acceptance";
      if (hasSavedId) {
        fetchImpl
          .mockResolvedValueOnce(
            response({ id: trainingId, status: "starting" }),
          )
          .mockResolvedValueOnce(response({}, 503))
          .mockResolvedValueOnce(
            response({ id: trainingId, status: "processing" }),
          );
      } else if (outcome === "lease expiry during submit") {
        fetchImpl.mockImplementationOnce(async () => {
          // The provider accepted the POST but the worker lost its lease before saving the ID.
          await db.exec(`
            UPDATE creative_jobs SET lease_until=now()-interval '1 second';
            UPDATE creative_outbox SET lease_until=now()-interval '1 second' WHERE status='leased';
          `);
          return response({ id: trainingId, status: "starting" });
        });
      } else {
        fetchImpl.mockRejectedValueOnce(new Error("lost response"));
      }

      async function restart() {
        await db.exec(
          `UPDATE creative_outbox SET next_attempt_at=now()-interval '1 second' WHERE status='pending'`,
        );
        const repository = createPostgresGenerationRepository(sql);
        const runner = createGenerationRunner({
          repository,
          billing,
          providerFor: () => trainingTransport(fetchImpl),
          access: {
            resolveAndAuthorize: vi.fn(),
            revalidateBeforeDispatch: async () => true,
          },
          outputQuota: {
            lookup: async () => ({ state: "absent" }),
            reserve: reserveOutput,
            commit: vi.fn(),
            release: vi.fn(),
          },
          materializer: { verifyAndStore: vi.fn() },
        });
        expect((await runner.runBatch()).claimed).toBe(1);
        return repository.getJob(jobId);
      }

      expect(await restart()).toMatchObject({
        executionState: "reservation_pending",
        settlementState: "reconciling",
        reservationId: null,
      });
      const held = { reservationId, settlementState: "reserved" };
      expect(await restart()).toMatchObject({
        ...held,
        executionState: "queued",
      });
      expect(fetchImpl).not.toHaveBeenCalled();

      const submitted = {
        ...held,
        outputQuotaReservationId: "output-hold",
        providerClientRef: request.clientReference,
        executionState: hasSavedId ? "running" : "reconciling",
        providerExternalId: hasSavedId ? trainingId : null,
      };
      if (outcome === "lease expiry during submit") {
        await expect(restart()).rejects.toBeInstanceOf(
          GenerationLeaseLostError,
        );
        expect(
          await createPostgresGenerationRepository(sql).getJob(jobId),
        ).toMatchObject({
          ...submitted,
          executionState: "submitting",
        });
      } else {
        expect(await restart()).toMatchObject(submitted);
      }
      expect(await restart()).toMatchObject({
        ...submitted,
        executionState: "reconciling",
      });
      expect(await restart()).toMatchObject(submitted);

      const key = { workspaceId, idempotencyKey: `creative:${jobId}:reserve` };
      expect(billing.reserve).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining(key),
      );
      expect(billing.lookup).toHaveBeenCalledExactlyOnceWith(key);
      expect(reserveOutput).toHaveBeenCalledTimes(1);
      expect(billing.capture).not.toHaveBeenCalled();
      expect(billing.release).not.toHaveBeenCalled();
      const poll = [
        "GET",
        `https://api.replicate.com/v1/trainings/${trainingId}`,
      ];
      expect(
        fetchImpl.mock.calls.map(([url, init]) => [init?.method, url]),
      ).toEqual([
        [
          "POST",
          `https://api.replicate.com/v1/models/studio-org/character-model/versions/${version}/trainings`,
        ],
        ...(hasSavedId ? [poll, poll] : []),
      ]);
    },
  );
});
