import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import {
  analysisPayloadSchema,
  validateAnalysisSpans,
} from "@repo/datasets/analysis";
import { parseCorpus } from "@repo/datasets/corpus";
import {
  connect,
  corpusId,
  corpusStats,
  createOpenAIIntelligence,
  DatasetService,
  digest,
  importCorpus,
  indexCorpus,
  localStore,
  processAnalysisIndexJob,
  processAnalysisJob,
  queueAnalysis,
} from "@repo/datasets-infrastructure";
import { datasetConfiguration } from "@repo/env/datasets";
import type { Actor } from "../src/lib/auth/actor";

type FrozenSource = { id: string; body: string; [key: string]: unknown };
type EvaluationJob = {
  id: string;
  kind: string;
  status: string;
  inputHash?: string;
  result?: {
    model?: string;
    promptVersion?: string;
    prediction?: unknown;
  };
};
type EvaluationCheckpoint = {
  jobs: EvaluationJob[];
  models: { classifierModel: string };
};
type RunManifest = {
  scratch: string;
  database: string;
  url: string;
  port: number;
  pid: number;
  started: string;
  migrations: number;
  live_post_library: {
    enabled: boolean;
    analysis_call_limit: number;
    dataset_call_limit: number;
    embedding_model: string;
    company_allowlist_initially_empty: boolean;
  };
};
type FixtureManifest = {
  source: { sha256: string; commit: string; path: string };
};

const appRoot = resolve(import.meta.dirname, "..");
const fixtureRoot = resolve(appRoot, "test-harness/post-library-evaluation");
const corpusPath = resolve(
  appRoot,
  ".dataset-storage/X_posts_only_complete_distinct.jsonl",
);
const companyNamePattern = /rust-eze/iu;

function assertServerRuntime() {
  const args = process.execArgv;
  if (
    !args.some(
      (arg, index) =>
        arg === "--conditions=react-server" ||
        (arg === "--conditions" && args[index + 1] === "react-server"),
    )
  )
    throw new Error(
      "Run this CLI with the React server runtime loader: node --conditions=react-server --import tsx ...",
    );
}

function safeLoopbackHost(hostname: string) {
  return ["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostname);
}

async function assertOwnedRun(runPath: string) {
  const run = JSON.parse(await readFile(runPath, "utf8")) as RunManifest;
  const scratch = resolve(String(run.scratch ?? ""));
  const databaseUrl = new URL(String(run.database ?? ""));
  const appUrl = new URL(String(run.url ?? ""));
  const databasePort = Number(databaseUrl.port);
  const appPort = Number(run.port);
  const pid = Number(run.pid);
  if (
    !scratch ||
    !safeLoopbackHost(databaseUrl.hostname) ||
    !safeLoopbackHost(appUrl.hostname) ||
    databasePort < 1 ||
    appPort < 1 ||
    appPort !== Number(appUrl.port) ||
    !Number.isSafeInteger(pid) ||
    pid < 1 ||
    !run.started ||
    !run.live_post_library?.enabled ||
    Number(run.migrations) < 20 ||
    run.live_post_library.company_allowlist_initially_empty !== true
  )
    throw new Error(
      "--run must attest the live owned loopback app and database run.",
    );
  try {
    process.kill(pid, 0);
  } catch {
    throw new Error(
      "The attested run process is no longer alive; refusing a cleaned run.",
    );
  }
  const postmasterPath = resolve(scratch, "pg/postmaster.pid");
  const postmasterLines = (await readFile(postmasterPath, "utf8")).split(
    /\r?\n/u,
  );
  const postmasterPid = Number(postmasterLines[0]);
  const postmasterPort = Number(postmasterLines[3]);
  if (
    !Number.isSafeInteger(postmasterPid) ||
    postmasterPid < 1 ||
    postmasterPort !== databasePort
  )
    throw new Error(
      "The live PostgreSQL process does not match the run manifest.",
    );
  try {
    process.kill(postmasterPid, 0);
  } catch {
    throw new Error("The attested PostgreSQL process is no longer alive.");
  }
  const appResponse = await fetch(appUrl, {
    signal: AbortSignal.timeout(5000),
  });
  if (appResponse.status >= 500)
    throw new Error(
      "The owned app server is not healthy; refusing to configure a cleaned run.",
    );
  const fixturePath = resolve(scratch, "clerk-fixtures.json");
  const clerk = JSON.parse(await readFile(fixturePath, "utf8")) as {
    userId?: string;
    organizationId?: string;
  };
  if (
    !/^user_[A-Za-z0-9]+$/u.test(clerk.userId ?? "") ||
    !/^org_[A-Za-z0-9]+$/u.test(clerk.organizationId ?? "")
  )
    throw new Error(
      "The owned run has no valid real Clerk UI fixture attestation.",
    );
  const relativeScratch = relative(
    await realpath(resolve(scratch, "repo")),
    await realpath(appRoot),
  );
  if (
    relativeScratch === "" ||
    relativeScratch === ".." ||
    relativeScratch.startsWith(`..${sep}`)
  )
    throw new Error("Run the command from the owned scratch repository copy.");
  return {
    raw: run,
    scratch,
    databaseUrl: databaseUrl.toString(),
    databaseHost: databaseUrl.hostname,
    databasePort,
    databaseName: databaseUrl.pathname.replace(/^\//u, ""),
    appUrl: appUrl.toString(),
    appPort,
    pid,
    postmasterPid,
    clerkUserId: clerk.userId as string,
    clerkOrganizationId: clerk.organizationId as string,
  };
}

async function loadClassificationCache(path: string, sources: FrozenSource[]) {
  const checkpoint = JSON.parse(
    await readFile(path, "utf8"),
  ) as EvaluationCheckpoint;
  if (!Array.isArray(checkpoint.jobs) || !checkpoint.models?.classifierModel)
    throw new Error("Classification checkpoint must contain models and jobs.");
  const sourceFile = (
    await readFile(resolve(fixtureRoot, "sources.jsonl"), "utf8")
  )
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as FrozenSource);
  if (sourceFile.length !== 80)
    throw new Error(
      "Expected exactly 80 frozen model-screen classification sources.",
    );
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const jobs = checkpoint.jobs.filter((job) => job.kind === "label");
  if (jobs.some((job) => job.status === "running"))
    throw new Error(
      "Classification checkpoint still has running label jobs; wait for all 80 labels.",
    );
  if (
    jobs.length !== 80 ||
    jobs.some((job) => !["complete", "failed"].includes(job.status))
  )
    throw new Error(
      "All 80 classification checkpoint labels must have a terminal complete or failed result before setup.",
    );
  const result = new Map<
    string,
    { payload: unknown; model: string; promptVersion: string }
  >();
  const failedSourceIds = new Set<string>();
  const seenSourceIds = new Set<string>();
  const sourceHashes = new Map(
    sourceFile.map((source) => [
      source.id,
      createHash("sha256").update(JSON.stringify(source)).digest("hex"),
    ]),
  );
  for (const job of jobs) {
    const match = /^label:(.+)$/u.exec(String(job.id));
    if (!match || job.result?.model !== checkpoint.models.classifierModel)
      throw new Error(`Invalid classifier job identity/model for ${job.id}`);
    const sourceId = match[1];
    const actual = sourceById.get(sourceId);
    const sourceFileRow = sourceFile.find((source) => source.id === sourceId);
    if (
      !actual ||
      !sourceFileRow ||
      actual.body !== sourceFileRow.body ||
      job.inputHash !== sourceHashes.get(sourceId)
    )
      throw new Error(
        `Classifier checkpoint input does not match exact frozen body for ${sourceId}`,
      );
    if (seenSourceIds.has(sourceId))
      throw new Error(`Classifier checkpoint repeats source ${sourceId}`);
    seenSourceIds.add(sourceId);
    if (job.status === "failed") {
      failedSourceIds.add(sourceId);
      continue;
    }
    if (job.result?.promptVersion !== "post-analysis-v1")
      throw new Error(
        `Classifier prompt version is missing or unexpected for ${sourceId}`,
      );
    const payload = analysisPayloadSchema.parse(job.result.prediction);
    if (!validateAnalysisSpans(payload, actual.body)) {
      failedSourceIds.add(sourceId);
      continue;
    }
    result.set(sourceId, {
      payload,
      model: job.result.model,
      promptVersion: job.result.promptVersion,
    });
  }
  if (
    result.size + failedSourceIds.size !== 80 ||
    sourceFile.some(
      (source) => !result.has(source.id) && !failedSourceIds.has(source.id),
    )
  )
    throw new Error(
      "Classification checkpoint did not cover all 80 frozen source IDs with completed results or explicit failures.",
    );
  return { checkpoint, sourceFile, result, failedSourceIds };
}

async function ensureOwnedDatasetWorkspace(
  db: Awaited<ReturnType<typeof connect>>["db"],
  input: { workspaceId: string; user: string },
) {
  const workspaceId = corpusId(input.workspaceId, "post-library-pr109-corpus");
  const name = "Rust-eze post library evaluation corpus";
  await db.transaction(async (tx) => {
    const existing = await tx.query(
      "SELECT name FROM dataset_workspaces WHERE id=$1",
      [workspaceId],
    );
    if (existing.length) {
      if (existing[0].name !== name)
        throw new Error(
          "The deterministic dataset workspace ID is already owned by a different workspace.",
        );
    } else {
      await tx.query("INSERT INTO dataset_workspaces(id,name) VALUES($1,$2)", [
        workspaceId,
        name,
      ]);
    }
    const membership = await tx.query(
      "SELECT role,enabled FROM dataset_memberships WHERE workspace_id=$1 AND user_id=$2",
      [workspaceId, input.user],
    );
    if (!membership.length) {
      await tx.query(
        "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES($1,$2,'administrator')",
        [workspaceId, input.user],
      );
    } else if (
      membership[0].role !== "administrator" ||
      membership[0].enabled !== true
    ) {
      throw new Error(
        "Existing dataset membership is not enabled administrator access.",
      );
    }
  });
  return workspaceId;
}

async function bindCompanyWorkspace(
  companyWorkspaceId: string,
  datasetWorkspaceId: string,
  clerkUserId: string,
) {
  const [
    { getDb },
    { bindDatasetWorkspaceWithDb },
    { identityDatasetBindings },
    { eq, and },
    { users },
    { identityWorkspaces },
    { identityAuditEvents },
    { identityMemberships },
  ] = await Promise.all([
    import("../src/lib/db"),
    import("../src/modules/identity/application/dataset-bindings"),
    import("../src/modules/identity/infrastructure/dataset-bindings-schema"),
    import("drizzle-orm"),
    import("../src/modules/users/infrastructure/schema"),
    import("../src/modules/identity/infrastructure/schema"),
    import("../src/modules/identity/infrastructure/schema"),
    import("../src/modules/identity/infrastructure/schema"),
  ]);
  const db = getDb();
  const [company] = await db
    .select({
      workspaceId: identityWorkspaces.id,
      name: identityWorkspaces.name,
      ownerUserId: identityWorkspaces.ownerUserId,
      clerkUserId: users.clerkUserId,
      userId: users.id,
    })
    .from(identityWorkspaces)
    .innerJoin(users, eq(identityWorkspaces.ownerUserId, users.id))
    .where(eq(identityWorkspaces.id, companyWorkspaceId))
    .limit(1);
  if (
    !company ||
    company.clerkUserId !== clerkUserId ||
    !companyNamePattern.test(company.name)
  )
    throw new Error(
      "Company workspace must exist, belong to the real Clerk fixture owner, and be Rust-eze.",
    );
  const [ownerMembership] = await db
    .select({ userId: identityMemberships.userId })
    .from(identityMemberships)
    .where(
      and(
        eq(identityMemberships.workspaceId, companyWorkspaceId),
        eq(identityMemberships.userId, company.userId),
      ),
    )
    .limit(1);
  const [creationAudit] = await db
    .select({ id: identityAuditEvents.id })
    .from(identityAuditEvents)
    .where(
      and(
        eq(identityAuditEvents.targetId, companyWorkspaceId),
        eq(identityAuditEvents.action, "identity.workspace.created"),
        eq(identityAuditEvents.actorKind, "user"),
        eq(identityAuditEvents.actorUserId, company.userId),
      ),
    )
    .limit(1);
  if (ownerMembership?.userId !== company.userId || !creationAudit)
    throw new Error(
      "Company owner membership or real workspace-creation audit is missing.",
    );
  const [oldBinding] = await db
    .select()
    .from(identityDatasetBindings)
    .where(eq(identityDatasetBindings.workspaceId, companyWorkspaceId))
    .limit(1);
  if (oldBinding) {
    if (
      oldBinding.datasetWorkspaceId !== datasetWorkspaceId ||
      !oldBinding.enabled
    )
      throw new Error(
        "Company workspace already has a different dataset binding; refusing to replace it.",
      );
    return {
      version: oldBinding.version,
      reused: true,
      ownerUserId: company.userId,
    };
  }
  const actor = {
    userId: company.userId,
    clerkUserId,
    sessionId: `operator-setup:${randomUUID()}`,
  } as Actor;
  const binding = await bindDatasetWorkspaceWithDb(
    db,
    actor,
    companyWorkspaceId,
    {
      datasetWorkspaceId,
      expectedVersion: 0,
      enabled: true,
    },
  );
  return {
    version: binding.version,
    reused: false,
    ownerUserId: company.userId,
  };
}

async function verifyCompanyOwner(
  companyWorkspaceId: string,
  clerkUserId: string,
) {
  const [
    { getDb },
    { eq, and },
    { users },
    { identityWorkspaces, identityAuditEvents, identityMemberships },
  ] = await Promise.all([
    import("../src/lib/db"),
    import("drizzle-orm"),
    import("../src/modules/users/infrastructure/schema"),
    import("../src/modules/identity/infrastructure/schema"),
  ]);
  const db = getDb();
  const [company] = await db
    .select({
      id: identityWorkspaces.id,
      name: identityWorkspaces.name,
      ownerUserId: identityWorkspaces.ownerUserId,
      clerkUserId: users.clerkUserId,
    })
    .from(identityWorkspaces)
    .innerJoin(users, eq(identityWorkspaces.ownerUserId, users.id))
    .where(eq(identityWorkspaces.id, companyWorkspaceId))
    .limit(1);
  if (
    !company ||
    company.clerkUserId !== clerkUserId ||
    !companyNamePattern.test(company.name)
  )
    throw new Error(
      "Company workspace must exist, belong to the real Clerk fixture owner, and be Rust-eze.",
    );
  const [membership] = await db
    .select({ userId: identityMemberships.userId })
    .from(identityMemberships)
    .where(
      and(
        eq(identityMemberships.workspaceId, companyWorkspaceId),
        eq(identityMemberships.userId, company.ownerUserId),
      ),
    )
    .limit(1);
  const [creationAudit] = await db
    .select({ id: identityAuditEvents.id })
    .from(identityAuditEvents)
    .where(
      and(
        eq(identityAuditEvents.targetId, companyWorkspaceId),
        eq(identityAuditEvents.action, "identity.workspace.created"),
        eq(identityAuditEvents.actorKind, "user"),
        eq(identityAuditEvents.actorUserId, company.ownerUserId),
      ),
    )
    .limit(1);
  if (!membership || !creationAudit)
    throw new Error(
      "Company owner membership or real workspace-creation audit is missing.",
    );
  return { ownerUserId: company.ownerUserId, name: company.name };
}

async function writeWorkspaceAllowlist(scratch: string, workspaceId: string) {
  const file = resolve(scratch, "repo/apps/web/.env.local");
  await mkdir(resolve(file, ".."), { recursive: true });
  let current = "";
  try {
    current = await readFile(file, "utf8");
  } catch {
    /* the owned scratch copy may not have a local env file yet */
  }
  const lines = current
    .split(/\r?\n/u)
    .filter((line) => !/^\s*SOCIAL_POST_DRAFT_WORKSPACES=/u.test(line));
  lines.push(`SOCIAL_POST_DRAFT_WORKSPACES=${workspaceId}`);
  await writeFile(
    file,
    `${lines.filter((line, index) => line || index < lines.length - 1).join("\n")}\n`,
    {
      encoding: "utf8",
      mode: 0o600,
    },
  );
  return file;
}

const { values } = parseArgs({
  options: {
    run: { type: "string" },
    workspace: { type: "string" },
    "classification-checkpoint": { type: "string" },
    "activate-only": { type: "boolean", default: false },
  },
});

async function main() {
  assertServerRuntime();
  if (resolve(process.cwd()) !== appRoot)
    throw new Error(
      "Run this CLI from the owned scratch repository apps/web directory.",
    );
  if (process.env.POST_LIBRARY_EVAL_PROVIDER_OPT_IN !== "true")
    throw new Error(
      "Set POST_LIBRARY_EVAL_PROVIDER_OPT_IN=true to allow the remaining classification and embedding calls.",
    );
  if (!values.run || !values.workspace || !values["classification-checkpoint"])
    throw new Error(
      "Usage: node --conditions=react-server --import tsx scripts/post-library-corpus-setup.ts --run <run.json> --workspace <company-workspace-uuid> --classification-checkpoint <checkpoint.json>",
    );
  const companyWorkspaceId = String(values.workspace);
  if (!/^[0-9a-f-]{36}$/iu.test(companyWorkspaceId))
    throw new Error(
      "--workspace must be the company workspace UUID created in the Clerk UI.",
    );
  const run = await assertOwnedRun(resolve(String(values.run)));
  const manifest = JSON.parse(
    await readFile(resolve(fixtureRoot, "manifest.json"), "utf8"),
  ) as FixtureManifest;
  const rawCorpus = await readFile(corpusPath, "utf8");
  const sourceSha256 = createHash("sha256").update(rawCorpus).digest("hex");
  if (
    sourceSha256 !== manifest.source?.sha256 ||
    manifest.source?.commit !== "10bf1d30e634c2ad13881ac3445f6fd60a22f1b0"
  )
    throw new Error(
      "Pinned 233-source corpus bytes do not match the frozen evaluation manifest.",
    );
  const records = parseCorpus(rawCorpus);
  if (records.length !== 233)
    throw new Error(
      `Expected 233 complete X observations; found ${records.length}.`,
    );
  const frozenSources = (
    await readFile(resolve(fixtureRoot, "retrieval-corpus.jsonl"), "utf8")
  )
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((line) => JSON.parse(line) as FrozenSource);
  if (
    frozenSources.length !== 233 ||
    records.some(
      (row, index) =>
        row.postId !== frozenSources[index].id ||
        row.observed.body !== frozenSources[index].body,
    )
  )
    throw new Error(
      "Pinned corpus order, source IDs, or exact bodies differ from frozen retrieval corpus.",
    );
  const cache = await loadClassificationCache(
    resolve(String(values["classification-checkpoint"])),
    frozenSources,
  );
  const env = datasetConfiguration();
  if (!env.openAiKey || !env.classificationModel || !env.embeddingModel)
    throw new Error(
      "Set OpenAI key, DATASET_CLASSIFICATION_MODEL, and DATASET_EMBEDDING_MODEL in the caller environment.",
    );
  if (env.classificationModel !== cache.checkpoint.models.classifierModel)
    throw new Error(
      "DATASET_CLASSIFICATION_MODEL must match the completed checkpoint classifier model.",
    );
  if (env.embeddingModel !== run.raw.live_post_library.embedding_model)
    throw new Error(
      "DATASET_EMBEDDING_MODEL must match the owned run's pinned embedding model.",
    );
  if (
    run.raw.live_post_library.analysis_call_limit !== 480 ||
    run.raw.live_post_library.dataset_call_limit !== 32
  )
    throw new Error(
      "Owned run allowances do not match the approved 480 analysis / 32 dataset call caps.",
    );
  process.env.DATABASE_URL = run.databaseUrl;
  process.env.DATABASE_URL_UNPOOLED = run.databaseUrl;
  process.env.DATASET_ANALYSIS_CALL_LIMIT = "480";
  process.env.DATASET_MAX_AI_CALLS = "32";
  const connection = connect(run.databaseUrl);
  try {
    const databaseRow = await connection.db.query(
      "SELECT current_database() AS name, host(inet_server_addr()) AS address, inet_server_port() AS port",
    );
    if (
      databaseRow[0]?.name !== run.databaseName ||
      Number(databaseRow[0]?.port) !== run.databasePort ||
      !safeLoopbackHost(String(databaseRow[0]?.address ?? ""))
    ) {
      throw new Error(
        "Database connection did not reach the manifest-owned loopback database.",
      );
    }
    const company = await verifyCompanyOwner(
      companyWorkspaceId,
      run.clerkUserId,
    );
    const config = datasetConfiguration();
    const openAiKey = config.openAiKey;
    const classificationModel = config.classificationModel;
    const embeddingModel = config.embeddingModel;
    if (!openAiKey || !classificationModel || !embeddingModel)
      throw new Error(
        "OpenAI key and both pinned dataset model IDs are required.",
      );
    if (config.storage !== "local")
      throw new Error(
        "This setup writes corpus media only into the owned scratch copy; configure DATASET_STORAGE=local.",
      );
    const storageRoot = resolve(config.root);
    const relativeStorage = relative(resolve(run.scratch), storageRoot);
    if (
      relativeStorage === ".." ||
      relativeStorage.startsWith(`..${sep}`) ||
      relativeStorage === ""
    )
      throw new Error(
        "DATASET_STORAGE_ROOT must point inside the owned scratch directory.",
      );
    const storage = localStore(storageRoot);
    const ai = createOpenAIIntelligence({
      apiKey: openAiKey,
      visionId: config.visionModel ?? classificationModel,
      classificationId: classificationModel,
      embeddingId: embeddingModel,
      enabled: true,
    });
    const service = new DatasetService(
      connection.db,
      storage,
      ai,
      embeddingModel,
      32,
    );
    const actorId = run.clerkUserId;
    const datasetWorkspaceId = await ensureOwnedDatasetWorkspace(
      connection.db,
      {
        workspaceId: companyWorkspaceId,
        user: actorId,
      },
    );
    const corpusKey = "post-library-pr109-rust-eze-v1";
    const sourceRef = `git:${manifest.source.commit}:${manifest.source.path}`;
    const declaration =
      "Authorized isolated post-library evaluation setup for the Rust-eze demo. The 233 frozen X observations and patterns are imported unchanged; source claims and extracted metrics are not independently fact-verified. The Clerk UI owner created this company workspace. External model use is limited to the explicitly authorized classification and embedding run.";
    const imported = await importCorpus(service, actorId, {
      workspaceId: datasetWorkspaceId,
      key: corpusKey,
      sourceRef,
      text: rawCorpus,
      declaration,
      admit: true,
    });

    if (values["activate-only"]) {
      await bindCompanyWorkspace(
        companyWorkspaceId,
        datasetWorkspaceId,
        run.clerkUserId,
      );
      await writeWorkspaceAllowlist(run.scratch, companyWorkspaceId);
      console.log(
        JSON.stringify({
          status: "OWNED_LIBRARY_ACTIVATED",
          companyWorkspaceId,
          datasetWorkspaceId,
          imported,
        }),
      );
      return;
    }

    // importCorpus namespaces the frozen IDs to this owned dataset workspace.
    const importedId = (id: string) =>
      corpusId(datasetWorkspaceId, `${corpusKey}:${id}`);
    const cached = new Map(
      [...cache.result].map(([id, value]) => [importedId(id), value]),
    );
    const failedImportedIds = new Set(
      [...cache.failedSourceIds].map(importedId),
    );
    for (const [postId, item] of cached) {
      const [existing] = await connection.db.query(
        "SELECT a.id,a.payload,a.model,a.prompt_version FROM dataset_posts p JOIN dataset_post_analyses a ON a.workspace_id=p.workspace_id AND a.post_id=p.id AND a.revision_id=p.current_revision_id WHERE p.workspace_id=$1 AND p.id=$2 AND a.version=1",
        [datasetWorkspaceId, postId],
      );
      if (existing) {
        if (
          existing.model !== item.model ||
          existing.prompt_version !== item.promptVersion ||
          !isDeepStrictEqual(existing.payload, item.payload)
        )
          throw new Error(
            `Existing cached analysis differs from the completed checkpoint for ${postId}.`,
          );
        continue;
      }
      await connection.db.query(
        "INSERT INTO dataset_post_analyses(workspace_id,post_id,revision_id,version,payload,origin,model,prompt_version) SELECT $1,p.id,p.current_revision_id,1,$3::jsonb,'model',$4,$5 FROM dataset_posts p WHERE p.workspace_id=$1 AND p.id=$2",
        [
          datasetWorkspaceId,
          postId,
          JSON.stringify(item.payload),
          item.model,
          item.promptVersion,
        ],
      );
    }
    for (const postId of failedImportedIds) {
      const [source] = await connection.db.query(
        "SELECT p.current_revision_id,EXISTS(SELECT 1 FROM dataset_post_analyses a WHERE a.workspace_id=p.workspace_id AND a.post_id=p.id AND a.revision_id=p.current_revision_id) AS has_analysis FROM dataset_posts p WHERE p.workspace_id=$1 AND p.id=$2",
        [datasetWorkspaceId, postId],
      );
      if (!source)
        throw new Error(
          `Failed checkpoint source ${postId} is missing from the corpus.`,
        );
      if (source.has_analysis) continue;
      const [existingJob] = await connection.db.query(
        "SELECT status FROM dataset_analysis_jobs WHERE workspace_id=$1 AND post_id=$2 AND revision_id=$3",
        [datasetWorkspaceId, postId, source.current_revision_id],
      );
      if (existingJob?.status === "processing")
        throw new Error(
          `Classification job for failed checkpoint source ${postId} is already processing.`,
        );
      await connection.db.query(
        "INSERT INTO dataset_analysis_jobs(workspace_id,post_id,revision_id,requester_id,status,error) VALUES($1,$2,$3,$4,'failed',$5::jsonb) ON CONFLICT(workspace_id,post_id,revision_id) DO UPDATE SET status='failed',error=EXCLUDED.error,lease_token=NULL,lease_expires_at=NULL,updated_at=now() WHERE dataset_analysis_jobs.status IN ('pending','failed')",
        [
          datasetWorkspaceId,
          postId,
          source.current_revision_id,
          actorId,
          JSON.stringify({
            code: "CLASSIFICATION_CHECKPOINT_FAILED",
            message:
              "The completed paid checkpoint attempt returned no valid classification. Automatic retry is disabled; the source remains unclassified.",
          }),
        ],
      );
    }
    const cachedIds = [...cached.keys()];
    const missingAnalyses = await connection.db.query(
      "SELECT p.id FROM dataset_posts p WHERE p.workspace_id=$1 AND NOT EXISTS(SELECT 1 FROM dataset_post_analyses a WHERE a.workspace_id=p.workspace_id AND a.post_id=p.id AND a.revision_id=p.current_revision_id) ORDER BY p.id",
      [datasetWorkspaceId],
    );
    const remainingIds = missingAnalyses
      .map((row) => String(row.id))
      .filter((id) => !cached.has(id) && !failedImportedIds.has(id));
    const queued = await queueAnalysis(service, actorId, {
      workspaceId: datasetWorkspaceId,
      postIds: remainingIds,
    });
    const loops = Array.from({ length: 3 }, async () => {
      for (;;) {
        const didWork = await processAnalysisJob(service);
        if (!didWork) return;
      }
    });
    await Promise.all(loops);
    await queueAnalysis(service, actorId, { workspaceId: datasetWorkspaceId });
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        while (await processAnalysisIndexJob(service)) {
          /* each attempt is atomically metered */
        }
      }),
    );
    const indexed = await indexCorpus(
      service,
      actorId,
      datasetWorkspaceId,
      imported.sourceId,
      AbortSignal.timeout(5 * 60 * 1000),
    );
    const stats = await corpusStats(
      service,
      actorId,
      datasetWorkspaceId,
      imported.sourceId,
    );
    const analysisSummary = await connection.db.query(
      "SELECT count(*)::int AS analyses FROM dataset_post_analyses WHERE workspace_id=$1 AND revision_id IN (SELECT current_revision_id FROM dataset_posts WHERE workspace_id=$1)",
      [datasetWorkspaceId],
    );
    const jobCounts = await connection.db.query(
      "SELECT status,count(*)::int AS count FROM dataset_analysis_jobs WHERE workspace_id=$1 GROUP BY status ORDER BY status",
      [datasetWorkspaceId],
    );
    const allowance = await connection.db.query(
      "SELECT used,limit_calls FROM dataset_analysis_allowance WHERE workspace_id=$1",
      [datasetWorkspaceId],
    );
    const datasetBudget = await connection.db.query(
      "SELECT calls,call_limit FROM dataset_budget WHERE workspace_id=$1",
      [datasetWorkspaceId],
    );
    const indexJobCounts = await connection.db.query(
      "SELECT status,count(*)::int AS count FROM dataset_analysis_index_jobs WHERE workspace_id=$1 GROUP BY status ORDER BY status",
      [datasetWorkspaceId],
    );
    const analysisVectorCounts = await connection.db.query(
      "SELECT count(*)::int AS count FROM dataset_analysis_embeddings WHERE workspace_id=$1 AND model=$2",
      [datasetWorkspaceId, embeddingModel],
    );
    const binding = await bindCompanyWorkspace(
      companyWorkspaceId,
      datasetWorkspaceId,
      run.clerkUserId,
    );
    const envFile = await writeWorkspaceAllowlist(
      run.scratch,
      companyWorkspaceId,
    );
    const failedJobs =
      jobCounts.find((row) => row.status === "failed")?.count ?? 0;
    const evidence = {
      status:
        Number(analysisSummary[0]?.analyses) === 233 ? "complete" : "partial",
      setupMode:
        "operator setup stand-in; actual Clerk UI fixture owner and company workspace verified against application DB",
      generatedAt: new Date().toISOString(),
      run: {
        url: run.appUrl,
        appPort: run.appPort,
        databaseHost: run.databaseHost,
        databasePort: run.databasePort,
        databaseName: run.databaseName,
        ownerProcessId: run.pid,
        postgresProcessId: run.postmasterPid,
        cleaned: false,
      },
      company: {
        workspaceId: companyWorkspaceId,
        name: company.name,
        clerkUserId: run.clerkUserId,
        clerkOrganizationId: run.clerkOrganizationId,
        bindingVersion: binding.version,
        bindingReused: binding.reused,
      },
      corpus: {
        datasetWorkspaceId,
        sourceRecordingId: imported.sourceId,
        corpusKey,
        sourceCount: records.length,
        eligibleCount: Number(stats.eligible),
        indexedCount: Number(stats.indexed),
        sourceSha256,
        sourceIds: records.map((row) => row.postId),
        externalModel: "allowed for this explicitly authorized setup",
        downstreamUse: "allowed in the isolated evaluation corpus",
      },
      analysis: {
        cachedCheckpoint: resolve(String(values["classification-checkpoint"])),
        cachedCount: cachedIds.length,
        cachedSourceIds: cachedIds,
        checkpointFailedCount: cache.failedSourceIds.size,
        checkpointFailedSourceIds: [...cache.failedSourceIds],
        checkpointLabelProviderAttempts: 80,
        queuedForModel: Number(queued.queued),
        model: config.classificationModel,
        allowanceUsed: Number(allowance[0]?.used ?? 0),
        allowanceLimit: Number(allowance[0]?.limit_calls ?? 0),
        jobStatuses: jobCounts,
        analysisIndexJobStatuses: indexJobCounts,
        analysisIndexedEmbeddings: Number(analysisVectorCounts[0]?.count ?? 0),
        retrievalSemanticCoverage:
          "Legacy corpus embeddings cover the full corpus; current analysis embeddings are measured separately, with legacy fallback for unclassified sources.",
        failedOrUnclassified: 233 - Number(analysisSummary[0]?.analyses),
      },
      embeddings: {
        model: config.embeddingModel,
        indexed: indexed.indexed,
        batches: indexed.batches,
        datasetCalls: Number(datasetBudget[0]?.calls ?? 0),
        datasetCallLimit: Number(datasetBudget[0]?.call_limit ?? 0),
      },
      workspaceAllowlistFile: envFile,
      openAiKeyPersisted: false,
      brandKitChanged: false,
    };
    const evidencePath = resolve(run.scratch, "post-library-setup.json");
    await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
    });
    console.log(
      JSON.stringify(
        {
          status: evidence.status,
          workspaceId: datasetWorkspaceId,
          imported: imported.imported,
          cachedClassifications: cachedIds.length,
          modelJobsQueued: queued.queued,
          modelJobsFailed: failedJobs,
          indexed: indexed.indexed,
          embeddingBatches: indexed.batches,
          evidence: evidencePath,
          envFile,
          openAiKeyPersisted: false,
        },
        null,
        2,
      ),
    );
  } finally {
    await connection.close();
    const { closeDb } = await import("../src/lib/db");
    await closeDb();
  }
}

await main();
