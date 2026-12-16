import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";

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
  const load = (name) => {
    switch (name) {
      case "lib/auth/workspace.ts":
        return import("@/lib/auth/workspace");
      case "lib/jobs/service.ts":
        return import("@/lib/jobs/service");
      case "modules/billing/infrastructure/identity-runtime.ts":
        return import("@/modules/billing/infrastructure/identity-runtime");
      case "modules/creative/application/generation-jobs.ts":
        return import("@/modules/creative/application/generation-jobs");
      case "modules/creative/infrastructure/app-creative-sql.ts":
        return import("@/modules/creative/infrastructure/app-creative-sql");
      case "modules/creative/infrastructure/audit.ts":
        return import("@/modules/creative/infrastructure/audit");
      case "modules/creative/infrastructure/drizzle-sql-bridge.ts":
        return import("@/modules/creative/infrastructure/drizzle-sql-bridge");
      case "modules/creative/infrastructure/generation-access.ts":
        return import("@/modules/creative/infrastructure/generation-access");
      case "modules/creative/infrastructure/generation-billing-adapter.ts":
        return import(
          "@/modules/creative/infrastructure/generation-billing-adapter"
        );
      case "modules/creative/infrastructure/generation-terminal-runtime.ts":
        return import(
          "@/modules/creative/infrastructure/generation-terminal-runtime"
        );
      case "modules/creative/infrastructure/media/r2-generated-output-storage.ts":
        return import(
          "@/modules/creative/infrastructure/media/r2-generated-output-storage"
        );
      case "modules/creative/infrastructure/output-materializer.ts":
        return import("@/modules/creative/infrastructure/output-materializer");
      case "modules/creative/infrastructure/postgres-generation-repository.ts":
        return import(
          "@/modules/creative/infrastructure/postgres-generation-repository"
        );
      case "modules/creative/infrastructure/providers/replicate-provider.ts":
        return import(
          "@/modules/creative/infrastructure/providers/replicate-provider"
        );
      default:
        throw new Error("unlisted_controlled_native_producer_import");
    }
  };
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
    { createR2GeneratedOutputStorage },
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
    load(
      "modules/creative/infrastructure/media/r2-generated-output-storage.ts",
    ),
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
  let stored;
  const storage = createR2GeneratedOutputStorage({
    bucket: "slowlane-verify-fixture",
    accountId: "0".repeat(32),
    sessionSecret: "slowlane-fixture-session-secret-0123456789",
    accessKeyId: "slowlane-fixture-access",
    secretAccessKey: "slowlane-fixture-secret",
    requestHandler: {
      async handle(request) {
        const objectPath = request.path;
        if (
          !objectPath.includes(
            `/creative/private/${workspaceId}/generated-output/`,
          ) ||
          request.hostname !== `${"0".repeat(32)}.r2.cloudflarestorage.com`
        )
          throw Error("Unexpected controlled output storage path.");
        storageRequests.push({ method: request.method, path: request.path });
        if (request.method === "PUT") {
          if (
            stored ||
            request.headers["x-amz-meta-workspace"] !== workspaceId ||
            request.headers["x-amz-meta-job"] !== jobId ||
            request.headers["x-amz-meta-sha256"] !== checksum ||
            request.headers["content-type"] !== "video/mp4" ||
            !Buffer.from(request.body).equals(bytes)
          )
            throw Error("Unexpected controlled output storage write.");
          stored = {
            filepath,
            bucket: "slowlane-verify-fixture",
            objectKey: decodeURIComponent(objectPath).replace(
              /^\/slowlane-verify-fixture\//,
              "",
            ),
            workspaceId,
            jobId,
            writeAttemptKey: request.headers["x-amz-meta-attempt"],
            sha256: checksum,
            byteSize: bytes.length,
          };
        } else if (
          !stored ||
          !["HEAD", "GET"].includes(request.method) ||
          decodeURIComponent(objectPath) !==
            `/${stored.bucket}/${stored.objectKey}`
        )
          throw Error("Unexpected controlled output verification read.");
        const etag = `"${checksum}"`;
        if (request.method === "GET" && request.headers["if-match"] !== etag)
          throw Error(
            "Controlled output verification lacks its original validator.",
          );
        return {
          response: {
            statusCode: 200,
            headers: {
              "x-amz-request-id": `fixture-${request.method.toLowerCase()}-${jobId}`,
              etag,
              "content-type": "video/mp4",
              "content-length": String(bytes.length),
              "x-amz-meta-workspace": workspaceId,
              "x-amz-meta-job": jobId,
              "x-amz-meta-attempt": stored.writeAttemptKey,
              "x-amz-meta-sha256": checksum,
            },
            body: Readable.from(request.method === "GET" ? [bytes] : []),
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
  const privateStorage = new Proxy(
    {},
    {
      get() {
        return () => {
          throw Error(
            "Legacy output storage is not part of the controlled Pilot producer.",
          );
        };
      },
    },
  );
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
      if (
        requests.length !== 2 ||
        storageRequests.map((r) => r.method).join(",") !== "PUT,HEAD,GET"
      )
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
      await writeFile(
        input.objectManifestPath,
        `${JSON.stringify([stored], null, 2)}\n`,
        { mode: 0o600, flag: "wx" },
      );
      return {
        jobId,
        quoteId: quote.quoteId,
        object,
        runs,
        requests,
        storageRequests,
        identity:
          "Native controlled Clerk session transported into production requireActor; real Identity and producer contracts. No browser or external Clerk authentication acceptance claim.",
      };
    }
    if (!result.claimed)
      throw Error("Controlled producer has no runnable original work.");
  }
  throw Error(
    "Controlled producer did not finish its genuine original allocation and capture.",
  );
}
