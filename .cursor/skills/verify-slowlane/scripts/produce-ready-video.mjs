import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";

/** Controlled external producer setup, not a browser generation acceptance test. */
export async function produceReadyVideo(input) {
  const {
    root,
    database,
    actor,
    workspaceId,
    creativeId,
    variantId,
    bytes,
    filepath,
  } = input;
  const load = (name) =>
    import(pathToFileURL(path.join(root, "apps/web/src", name)));
  const [
    { requireWorkspaceInTransaction },
    { serviceCapabilityForCli },
    { createBillingIdentityRuntime },
    { createGenerationService, createGenerationRunner },
    { createGenerationTerminalRuntime },
    { createGenerationBillingAdapter },
    { createAppCreativeSql },
    { createPostgresGenerationRepository },
    { createPostgresGenerationAccess },
    { creativeSqlRows, creativeSqlStatement },
    { appendCreativeAudit },
    { createS3GeneratedOutputStorage },
    { createPrivateOutputMaterializer },
    { ReplicateGenerationProvider },
  ] = await Promise.all([
    load("lib/auth/workspace.ts"),
    load("lib/jobs/service.ts"),
    load("modules/billing/infrastructure/identity-runtime.ts"),
    load("modules/creative/application/generation-jobs.ts"),
    load("modules/creative/infrastructure/generation-terminal-runtime.ts"),
    load("modules/creative/infrastructure/generation-billing-adapter.ts"),
    load("modules/creative/infrastructure/app-creative-sql.ts"),
    load("modules/creative/infrastructure/postgres-generation-repository.ts"),
    load("modules/creative/infrastructure/generation-access.ts"),
    load("modules/creative/infrastructure/drizzle-sql-bridge.ts"),
    load("modules/creative/infrastructure/audit.ts"),
    load("modules/creative/infrastructure/media/generated-output-storage.ts"),
    load("modules/creative/infrastructure/output-materializer.ts"),
    load("modules/creative/infrastructure/providers/replicate-provider.ts"),
  ]);
  process.env.INTERNAL_JOB_TOKEN = `isolated-producer-${randomUUID()}-${randomUUID()}`;
  process.env.INTERNAL_JOB_SCOPES = "creative.jobs.run";
  const modelVersion = createHash("sha256")
    .update("isolated synthetic video model v1")
    .digest("hex");
  const identity = createBillingIdentityRuntime({
    database: () => database,
    actor: async () => actor,
  });
  const terminal = createGenerationTerminalRuntime({
    database,
    capability: () => serviceCapabilityForCli("creative.jobs.run"),
    billingOptions: { identity: identity.consumer },
  });
  const appSql = createAppCreativeSql();
  const repository = createPostgresGenerationRepository(appSql);
  const asCreative = async (tx) => ({
    appTx: tx,
    workspaceContext: await requireWorkspaceInTransaction(
      tx,
      actor,
      workspaceId,
      "member",
    ),
    unsafe: async (query, values = []) =>
      creativeSqlRows(await tx.execute(creativeSqlStatement(query, values))),
    audit: (event) =>
      appendCreativeAudit(tx, { ...event, workspaceId, actorId: actor.userId }),
  });
  const billing = createGenerationBillingAdapter(terminal.billing);
  const access = createPostgresGenerationAccess(appSql);
  const service = createGenerationService({
    repository,
    access,
    capabilities: {
      resolve: async () => ({ enabled: true, version: modelVersion }),
    },
    billing,
    outputAdmission: terminal.admission,
  });
  const quote = await database.transaction(async (tx) => {
    await tx.execute(
      creativeSqlStatement(
        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ",
        [],
      ),
    );
    const creative = await asCreative(tx);
    const prepared = await service.prepareQuote({
      tx: creative,
      workspaceId,
      actorId: actor.userId,
      request: {
        operation: "video",
        creativeId,
        variantId,
        formatKey: "ai",
        modeKey: "ai:video",
        model: "isolated-synthetic-video",
        prompt: "Synthetic external producer fixture. No paid generation.",
        options: {},
        inspiration: [],
        media: [],
        sets: [],
      },
    });
    return service.persistQuote(
      creative,
      await service.issueQuote(prepared, creative),
    );
  });
  if ("preparationError" in quote)
    throw Error("Controlled producer quote preparation failed.");
  const approved = await database.transaction(async (tx) =>
    service.approve({
      tx: await asCreative(tx),
      workspaceId,
      actorId: actor.userId,
      quoteId: quote.quoteId,
      approved: true,
      idempotencyKey: `fixture-producer-${variantId}`,
    }),
  );
  const jobId = approved.jobId;
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const artifactUrl = `https://fixture.replicate.delivery/${jobId}.mp4`;
  const requests = [];
  const controlledFetch = async (raw, init) => {
    const url = String(raw),
      method = init?.method ?? "GET";
    requests.push({ method, url });
    if (
      url === "https://api.replicate.com/v1/predictions" &&
      method === "POST"
    ) {
      const body = JSON.parse(init.body);
      if (body.version !== modelVersion)
        throw Error("Controlled provider model changed.");
      return Response.json({
        id: `fixture-${jobId}`,
        version: modelVersion,
        status: "succeeded",
        output: artifactUrl,
      });
    }
    if (url === artifactUrl && method === "GET")
      return new Response(bytes, { headers: { "content-type": "video/mp4" } });
    throw Error("Unexpected controlled generation HTTP request.");
  };
  const provider = new ReplicateGenerationProvider({
    apiToken: "synthetic-fixture-token",
    manualUncertaintyReconciliation: true,
    models: [
      {
        key: "isolated-synthetic-video",
        version: modelVersion,
        operation: "video",
        allowedOptionKeys: [],
      },
    ],
    fetch: controlledFetch,
  });
  const storageRequests = [];
  const storage = createS3GeneratedOutputStorage({
    bucket: "slowlane-verify-fixture",
    region: "us-east-1",
    sessionSecret: "slowlane-fixture-session-secret-0123456789",
    endpoint: "https://slowlane-fixture.invalid",
    accessKeyId: "slowlane-fixture-access",
    secretAccessKey: "slowlane-fixture-secret",
    requestHandler: {
      async handle(request) {
        if (
          request.method !== "PUT" ||
          !request.path.includes(
            `/creative/private/${workspaceId}/generated-output/`,
          ) ||
          request.headers["x-amz-meta-workspace"] !== workspaceId ||
          request.headers["x-amz-meta-sha256"] !== checksum ||
          request.headers["content-type"] !== "video/mp4"
        )
          throw Error("Unexpected controlled output storage request.");
        storageRequests.push({ method: request.method, path: request.path });
        return {
          response: {
            statusCode: 200,
            headers: {
              "x-amz-request-id": `fixture-put-${jobId}`,
              "x-amz-version-id": "fixture-object-v2",
            },
            body: Readable.from([]),
          },
        };
      },
      destroy() {},
    },
  });
  const probe = {
    async inspect(actual, mime) {
      if (mime !== "video/mp4" || !Buffer.from(actual).equals(bytes))
        throw Error("Controlled decoder received different bytes.");
      const result = spawnSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_streams",
          "-show_format",
          "-of",
          "json",
          filepath,
        ],
        {
          encoding: "utf8",
          timeout: 10000,
          maxBuffer: 1024 * 1024,
        },
      );
      if (result.error || result.status !== 0)
        throw Error("Controlled video ffprobe failed.");
      const facts = JSON.parse(result.stdout);
      const videos = facts.streams.filter((s) => s.codec_type === "video");
      const decoded = spawnSync(
        "ffmpeg",
        ["-v", "error", "-nostdin", "-i", filepath, "-f", "null", "-"],
        {
          encoding: "utf8",
          timeout: 10000,
          maxBuffer: 1024 * 1024,
        },
      );
      if (videos.length !== 1 || decoded.error || decoded.status !== 0)
        throw Error("Controlled video full decode failed.");
      return {
        kind: "video",
        mime,
        width: videos[0].width,
        height: videos[0].height,
        durationMs: Math.round(Number(facts.format.duration) * 1000),
      };
    },
  };
  const appRequire = createRequire(path.join(root, "apps/web/package.json"));
  const { createS3PrivateMediaStorage } = await load(
    "modules/creative/infrastructure/media/s3-private-storage.ts",
  );
  const { S3Client } = appRequire("@aws-sdk/client-s3");
  const privateStorage = createS3PrivateMediaStorage({
    bucket: "slowlane-verify-fixture",
    region: "us-east-1",
    sessionSecret: "slowlane-fixture-session-secret-0123456789",
    endpoint: "https://slowlane-fixture.invalid",
    accessKeyId: "slowlane-fixture-access",
    secretAccessKey: "slowlane-fixture-secret",
    client: new S3Client({
      region: "us-east-1",
      endpoint: "https://slowlane-fixture.invalid",
      credentials: {
        accessKeyId: "slowlane-fixture-access",
        secretAccessKey: "slowlane-fixture-secret",
      },
    }),
  });
  const materializer = createPrivateOutputMaterializer({
    storage: privateStorage,
    generatedOutputStorage: storage,
    probe,
  });
  const runner = createGenerationRunner({
    repository,
    billing,
    access,
    materializer,
    terminalSettlement: terminal.settlement,
    providerFor: () => provider,
    createLeaseToken: randomUUID,
  });
  const runs = [];
  for (let index = 0; index < 4; index++) {
    const due = await repository.getDueWork(25);
    if (due.some((item) => item.jobId !== jobId))
      throw Error("Unexpected unrelated fixture generation work.");
    const result = await runner.runBatch(1);
    runs.push(result);
    const job = await repository.getJob(jobId);
    if (
      job?.executionState === "output_verified" &&
      job.settlementState === "captured" &&
      job.outputQuotaState === "committed"
    ) {
      if (requests.length !== 2 || storageRequests.length !== 1)
        throw Error(
          "Controlled producer performed an unexpected effect count.",
        );
      const object = job.resultManifest?.objects?.[0];
      if (
        !object ||
        job.resultManifest.objects.length !== 1 ||
        object.checksumSha256 !== checksum
      )
        throw Error(
          "Controlled producer lacks its single original immutable output.",
        );
      return {
        jobId,
        quoteId: quote.quoteId,
        object,
        runs,
        requests,
        storageRequests,
        identity:
          "Actual browser JWT authenticated by Clerk Backend SDK, current session checked, production requireActor and membership used; standalone setup, separate from Next browser auth.",
      };
    }
    if (!result.claimed)
      throw Error("Controlled producer has no runnable original work.");
  }
  throw Error(
    "Controlled producer did not finish its genuine original allocation and capture.",
  );
}
