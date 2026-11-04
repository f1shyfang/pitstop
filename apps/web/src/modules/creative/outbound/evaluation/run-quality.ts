import "server-only";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { loadEnvFile } from "node:process";
import { pathToFileURL } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { IdentityError } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";
import { withWorkspaceMutationInDb } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import * as sharedSchema from "@/lib/db/schema";
import { userId } from "@/modules/identity/domain/ids";
import { createBillingIdentityRuntime } from "../../../billing/infrastructure/identity-runtime";
import { createOutboundAdmission } from "../application/admission";
import { runOutboundJobs } from "../application/runner";
import type { Brief, Prospect } from "../domain/model";
import { validationIdentity } from "../domain/policies";
import { createOutboundBillingPort } from "../infrastructure/billing";
import { outboundJobRepository } from "../infrastructure/job-repository";
import {
  createOutboundOpenAIProvider,
  OUTBOUND_PROMPT_VERSION,
  OUTBOUND_SCHEMA_VERSION,
  OUTBOUND_SETTINGS_VERSION,
  outboundGeneratorVersion,
  outboundValidatorVersion,
} from "../infrastructure/openai-provider";
import { outboundPersistence } from "../infrastructure/persistence";
import * as outboundSchema from "../infrastructure/schema";
import { outboundWorkerPersistence } from "../infrastructure/worker-content-repository";
import { successfulProviderInvocationId } from "./attempt-evidence";
import {
  contextFixtures,
  editedValidationFixtures,
  fixtureVersion,
} from "./fixtures";

const SOURCE_MANIFEST_SHA256 =
  "8f2cda5c60526d1295a2431cb145a96eed534f96b61eed4bf8051cb4fee3bd58";
const ACTION = "creative.outbound_generation";
const PRICE = "7";
const MODEL = "gpt-5.4-2026-03-05";
const GENERATOR_VERSION = outboundGeneratorVersion(MODEL);
const VALIDATOR_VERSION = outboundValidatorVersion(MODEL);
const migrationDirectory = new URL("../../../../../drizzle/", import.meta.url);

type Cli = {
  limit: number;
  full: boolean;
  phase: "generation" | "all";
  sourceCommit: string | null;
  manifestHash: string | null;
  diagnosticCases: Array<{
    fixtureId: string;
    mode: "connection_request" | "existing_connection";
    trial: number;
  }> | null;
  diagnosticValidations: Array<{ fixtureId: string; trial: number }> | null;
};
type Fixture = (typeof contextFixtures)[number];

async function retryAdmission<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof IdentityError) || error.code !== "RATE_LIMITED")
        throw error;
      const retryAfter = Number(error.fields?.retryAfterMs);
      if (!Number.isFinite(retryAfter) || retryAfter < 0) throw error;
      await new Promise((resolveWait) =>
        setTimeout(resolveWait, Math.max(50, retryAfter + 25)),
      );
    }
  }
  throw new Error(
    "Outbound evaluation admission remained rate limited after bounded waiting.",
  );
}

function args(argv: string[]): Cli {
  const cli: Cli = {
    limit: 1,
    full: false,
    phase: "generation",
    sourceCommit: null,
    manifestHash: null,
    diagnosticCases: null,
    diagnosticValidations: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--limit") cli.limit = Number(argv[++i]);
    else if (argv[i] === "--full-quality") cli.full = true;
    else if (argv[i] === "--phase") {
      const phase = argv[++i];
      if (phase !== "generation" && phase !== "all")
        throw new Error("--phase must be generation or all");
      cli.phase = phase;
    } else if (argv[i] === "--source-commit")
      cli.sourceCommit = argv[++i] ?? null;
    else if (argv[i] === "--manifest-sha256")
      cli.manifestHash = argv[++i] ?? null;
    else if (argv[i] === "--diagnostic-cases") {
      const raw = argv[++i] ?? "";
      cli.diagnosticCases = raw.split(",").map((entry) => {
        const [fixtureId, mode, rawTrial, ...extra] = entry.split(":");
        const trial = Number(rawTrial);
        if (
          !fixtureId ||
          (mode !== "connection_request" && mode !== "existing_connection") ||
          !Number.isInteger(trial) ||
          trial < 1 ||
          trial > 3 ||
          extra.length
        )
          throw new Error(
            "Diagnostic cases must use fixture:mode:trial entries.",
          );
        return { fixtureId, mode, trial };
      });
    } else if (argv[i] === "--diagnostic-validations") {
      const raw = argv[++i] ?? "";
      cli.diagnosticValidations = raw.split(",").map((entry) => {
        const [fixtureId, rawTrial, ...extra] = entry.split(":");
        const trial = Number(rawTrial);
        if (
          !fixtureId ||
          !Number.isInteger(trial) ||
          trial < 1 ||
          trial > 3 ||
          extra.length
        )
          throw new Error(
            "Diagnostic validations must use fixture:trial entries.",
          );
        return { fixtureId, trial };
      });
    } else throw new Error(`Unknown argument: ${argv[i]}`);
  }
  if (!Number.isInteger(cli.limit) || cli.limit < 1 || cli.limit > 180)
    throw new Error("--limit must be an integer from 1 to 180");
  if ((cli.diagnosticCases || cli.diagnosticValidations) && cli.full)
    throw new Error("Diagnostic cases cannot be combined with a full run.");
  const diagnosticCount =
    (cli.diagnosticCases?.length ?? 0) +
    (cli.diagnosticValidations?.length ?? 0);
  const uniqueDiagnostics = [
    ...(cli.diagnosticCases ?? []).map(
      (item) => `generation:${item.fixtureId}:${item.mode}:${item.trial}`,
    ),
    ...(cli.diagnosticValidations ?? []).map(
      (item) => `validation:${item.fixtureId}:${item.trial}`,
    ),
  ];
  const validationVerdicts = (cli.diagnosticValidations ?? []).map(
    (item) =>
      editedValidationFixtures.find((fixture) => fixture.id === item.fixtureId)
        ?.expectedVerdict,
  );
  const validationTrialsByFixture = new Map<string, number[]>();
  for (const item of cli.diagnosticValidations ?? [])
    validationTrialsByFixture.set(item.fixtureId, [
      ...(validationTrialsByFixture.get(item.fixtureId) ?? []),
      item.trial,
    ]);
  if (
    (cli.diagnosticCases || cli.diagnosticValidations) &&
    (diagnosticCount < 1 ||
      diagnosticCount > 9 ||
      cli.limit !== diagnosticCount ||
      new Set(uniqueDiagnostics).size !== diagnosticCount ||
      (cli.diagnosticValidations &&
        (cli.diagnosticValidations.length !== 9 ||
          validationTrialsByFixture.size !== 3 ||
          new Set(validationVerdicts).size !== 2 ||
          validationVerdicts.includes(undefined) ||
          [...validationTrialsByFixture.values()].some(
            (trials) =>
              trials.length !== 3 ||
              new Set(trials).size !== 3 ||
              [...trials].sort().join(",") !== "1,2,3",
          ))))
  )
    throw new Error(
      "Bounded diagnostics require up to nine unique cases, a matching --limit, and three trials each for three fixtures including block and pass verdicts.",
    );
  if (
    cli.limit > 1 &&
    !cli.full &&
    !cli.diagnosticCases &&
    !cli.diagnosticValidations
  )
    throw new Error(
      "Runs above one case require explicit --full-quality authorization.",
    );
  if (
    cli.full &&
    (cli.limit !== 180 ||
      cli.phase !== "all" ||
      cli.manifestHash !== SOURCE_MANIFEST_SHA256 ||
      !cli.sourceCommit)
  )
    throw new Error(
      "Full quality requires --limit 180 --phase all, the frozen manifest SHA-256, and --source-commit.",
    );
  return cli;
}

function requireLocalTestDatabase(): string {
  const value = process.env.OUTBOUND_TEST_DATABASE_URL;
  if (!value) throw new Error("OUTBOUND_TEST_DATABASE_URL is required.");
  const url = new URL(value);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
    !/^\/outbound_test[a-z0-9_]*$/i.test(url.pathname)
  )
    throw new Error(
      "Refusing database: use an explicit localhost outbound_test* database only.",
    );
  return value;
}

function fixtureBrief(fixture: Fixture): {
  brief: Brief;
  factIds: Map<string, string>;
} {
  const factIds = new Map(fixture.facts.map((item) => [item.id, randomUUID()]));
  return {
    factIds,
    brief: {
      sender: `${fixture.sender.name}, ${fixture.sender.role}`,
      offer: fixture.offer,
      audience: fixture.recipient.role,
      cta: fixture.outcome,
      tone: fixture.tone,
      language: "en",
      facts: fixture.facts.map((item) => ({
        id: factIds.get(item.id)!,
        subject: item.subject,
        attribute: item.attribute,
        text: item.text,
        classification: item.classification,
        sourceLabel: item.source,
      })),
    },
  };
}

function fixtureProspect(fixture: Fixture): Prospect {
  return {
    name: fixture.recipient.name,
    role: fixture.recipient.role,
    company: fixture.recipient.company,
    facts: [],
  };
}

function billingCatalogSnapshot() {
  return {
    features: { outbound_generation: true },
    pricedActions: {
      [ACTION]: {
        feature: "outbound_generation",
        units: PRICE,
        inputSchema: {
          type: "object",
          properties: {
            mode: {
              type: "string",
              minLength: 1,
              maxLength: 32,
              enum: ["connection_request", "existing_connection"],
            },
            operation: {
              type: "string",
              minLength: 1,
              maxLength: 16,
              enum: ["whole_set", "slot"],
            },
          },
          required: ["mode", "operation"],
          additionalProperties: false,
        },
        outputPolicy: { mode: "fixed", outputCount: 1 },
      },
    },
  };
}

export async function runQualityEvaluation(argv: string[] = ["--limit", "1"]) {
  const cli = args(argv);
  if (!process.env.OPENAI_API_KEY && process.env.OUTBOUND_ENV_FILE)
    loadEnvFile(process.env.OUTBOUND_ENV_FILE);
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey)
    throw new Error("Authorized existing OpenAI key is unavailable.");
  const databaseUrl = requireLocalTestDatabase();
  const manifestBytes = await readFile(
    new URL("./frozen-manifest.json", import.meta.url),
  );
  const manifestHash = createHash("sha256").update(manifestBytes).digest("hex");
  if (manifestHash !== SOURCE_MANIFEST_SHA256)
    throw new Error("Frozen evaluation manifest changed; refusing to run.");
  const sourceCommit = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  if (cli.full && cli.sourceCommit !== sourceCommit)
    throw new Error(
      "The requested source commit does not match the current checkout.",
    );
  const sourceFiles = execFileSync(
    "git",
    ["ls-files", "-co", "--exclude-standard", "src/modules/creative/outbound"],
    { encoding: "utf8" },
  )
    .split("\n")
    .filter(Boolean)
    .sort();
  const sourceHash = createHash("sha256");
  for (const path of sourceFiles) {
    sourceHash.update(path).update("\0");
    if (existsSync(resolve(process.cwd(), path)))
      sourceHash.update(await readFile(resolve(process.cwd(), path)));
    else sourceHash.update("<deleted>");
  }
  const sourceTreeSha256 = sourceHash.digest("hex");
  const dirtyState = execFileSync(
    "git",
    ["status", "--porcelain", "--", "src/modules/creative/outbound"],
    { encoding: "utf8" },
  ).trim();
  const dirtyDiffSha256 = createHash("sha256")
    .update(
      execFileSync(
        "git",
        ["diff", "--binary", "HEAD", "--", "src/modules/creative/outbound"],
        { encoding: "buffer", maxBuffer: 20 * 1024 * 1024 },
      ),
    )
    .digest("hex");

  const namespace = `outbound_eval_${randomUUID().replaceAll("-", "")}`;
  const workspaceId = randomUUID();
  const ownerId = randomUUID();
  const accountId = randomUUID();
  const actor = {
    userId: userId(ownerId),
    clerkUserId: `outbound_eval_${randomUUID()}`,
    sessionId: randomUUID(),
  } as Actor;
  const admin = postgres(databaseUrl, {
    max: 1,
    prepare: false,
    connect_timeout: 5,
  });
  let client: ReturnType<typeof postgres> | undefined;
  let keepSchema = cli.full;
  let result: Record<string, unknown> | undefined;
  let currentCase: Record<string, unknown> | undefined;
  let currentPhase: "preflight" | "generation" | "validation" = "preflight";
  const preflightOutput: unknown[] = [];
  const contextCacheProofOutput: unknown[] = [];
  const validationCacheProofOutput: unknown[] = [];
  const output: unknown[] = [];
  const validationOutput: unknown[] = [];
  const failureDiagnostics: Array<Record<string, unknown>> = [];
  const summarizeProviderFailures = (
    phase: "context_review" | "generation" | "validation",
    fixtureId: string,
    jobId: string,
    jobState: string | undefined,
    attempts: Array<{
      id: string;
      ordinal: number;
      state: string;
      provider_evidence: {
        providerRequestId?: unknown;
        modelVersion?: unknown;
        safeCode?: unknown;
      } | null;
    }>,
    expectedTerminalState = "succeeded",
  ) => {
    const unsuccessful = attempts.filter(
      (attempt) => attempt.state !== "succeeded",
    );
    if (!unsuccessful.length && jobState === expectedTerminalState) return;
    const diagnostic = {
      kind: unsuccessful.length
        ? "provider_attempt_failure"
        : "provider_job_incomplete",
      phase,
      fixtureId,
      jobId,
      jobState: jobState ?? null,
      attemptCount: attempts.length,
      unsuccessfulAttemptCount: unsuccessful.length,
      attempts: unsuccessful.map((attempt) => ({
        id: attempt.id,
        ordinal: attempt.ordinal,
        state: attempt.state,
        providerRequestId:
          typeof attempt.provider_evidence?.providerRequestId === "string"
            ? attempt.provider_evidence.providerRequestId
            : null,
        modelVersion:
          typeof attempt.provider_evidence?.modelVersion === "string"
            ? attempt.provider_evidence.modelVersion
            : null,
        safeCode:
          typeof attempt.provider_evidence?.safeCode === "string" &&
          /^[A-Z_]{1,80}$/.test(attempt.provider_evidence.safeCode)
            ? attempt.provider_evidence.safeCode
            : null,
      })),
    };
    failureDiagnostics.push(diagnostic);
    return diagnostic;
  };
  const failureCounts = () => ({
    providerAttemptFailures: failureDiagnostics
      .filter((item) => item.kind === "provider_attempt_failure")
      .reduce(
        (total, item) => total + Number(item.unsuccessfulAttemptCount ?? 0),
        0,
      ),
    incompleteProviderJobs: failureDiagnostics.filter(
      (item) => item.kind === "provider_job_incomplete",
    ).length,
    otherFailures: failureDiagnostics.filter(
      (item) =>
        item.kind !== "provider_attempt_failure" &&
        item.kind !== "provider_job_incomplete",
    ).length,
  });
  try {
    await admin.unsafe(`create schema "${namespace}"`);
    client = postgres(databaseUrl, {
      max: 3,
      prepare: false,
      connect_timeout: 5,
      connection: {
        search_path: `${namespace},public`,
        statement_timeout: 45_000,
        lock_timeout: 5_000,
      },
    });
    const journal = JSON.parse(
      await readFile(new URL("meta/_journal.json", migrationDirectory), "utf8"),
    ) as { entries: { tag: string }[] };
    for (const { tag } of journal.entries.filter(
      (entry) => entry.tag !== "0008_linkedin_outbound",
    ))
      await migrate(
        await readFile(new URL(`${tag}.sql`, migrationDirectory), "utf8"),
      );
    await client.begin(async (tx) => {
      await tx`insert into users (id,clerk_user_id,email) values (${ownerId},${actor.clerkUserId},'owner@outbound-eval.invalid')`;
      await tx`insert into identity_workspaces (id,name,owner_user_id) values (${workspaceId},'Synthetic outbound evaluation',${ownerId})`;
      await tx`insert into identity_memberships (workspace_id,user_id) values (${workspaceId},${ownerId})`;
      await tx`insert into billing_accounts(id,owner_actor_id) values (${accountId},${ownerId})`;
      await tx`insert into billing_workspace_links(account_id,workspace_id,ownership_version,state) values (${accountId},${workspaceId},${ownerId},'active')`;
      await tx`insert into billing_catalog_versions(version,snapshot,source_hash,approved_by,approved_at,enabled_at)
        values ('outbound_eval_synthetic',${tx.json(billingCatalogSnapshot())},'synthetic-evaluation-fixture','local-evaluation-only',now(),now())`;
      await tx`insert into billing_subscriptions(account_id,provider,status,catalog_version,paid_period_start,paid_period_end)
        values (${accountId},'test','active','outbound_eval_synthetic',now()-interval '1 day',now()+interval '30 days')`;
      await tx`insert into billing_credit_lots(id,account_id,origin_kind,origin_key,grant_period,units,available,reserved,captured,expired,revoked)
        values (${randomUUID()},${accountId},'subscription','outbound-eval-synthetic','2026-10',100000,100000,0,0,0,0)`;
    });
    await migrate(
      await readFile(
        new URL("0008_linkedin_outbound.sql", migrationDirectory),
        "utf8",
      ),
    );
    const app = drizzle(client, {
      schema: { ...sharedSchema, ...outboundSchema },
    }) as AppDb;
    const identity = createBillingIdentityRuntime({
      database: () => app,
      actor: async () => actor,
      withWorkspaceMutation: async (
        currentActor,
        currentWorkspace,
        required,
        callback,
      ) =>
        withWorkspaceMutationInDb(
          app,
          currentActor,
          currentWorkspace,
          required,
          callback,
        ),
      effects: {
        runOnce: async () => ({ claimed: 0, completed: 0, retried: 0 }),
      },
    });
    const billing = createOutboundBillingPort<AppTx>({
      authorization: identity.consumer.authorization,
      resolveAuthorizedContext: (tx, scope) =>
        identity.consumer.resolveAuthorizedContext(tx, scope),
    });
    const versions = {
      generationEnabled: true,
      generatorVersion: GENERATOR_VERSION,
      reviewerVersion: VALIDATOR_VERSION,
      promptVersion: OUTBOUND_PROMPT_VERSION,
      schemaVersion: OUTBOUND_SCHEMA_VERSION,
      validatorVersion: VALIDATOR_VERSION,
    };
    const clock = { now: () => new Date() };
    const admission = createOutboundAdmission({
      billing,
      clock,
      config: versions,
    });
    const jobs = outboundJobRepository();
    const providers = createOutboundOpenAIProvider({
      apiKey,
      generationModel: MODEL,
      reviewerModel: MODEL,
    });
    const runnerConfig = {
      generationEnabled: true,
      generationModelVersion: MODEL,
      generatorVersion: GENERATOR_VERSION,
      reviewerModelVersion: MODEL,
      settingsVersion: OUTBOUND_SETTINGS_VERSION,
      promptVersion: OUTBOUND_PROMPT_VERSION,
      schemaVersion: OUTBOUND_SCHEMA_VERSION,
      validatorVersion: VALIDATOR_VERSION,
    };
    const serviceMutation = <T>(
      jobId: string,
      callback: (
        tx: AppTx,
        scope: { workspaceId: string; actorId: string },
      ) => Promise<T>,
    ) =>
      withWorkspaceMutationInDb(app, actor, workspaceId, "member", (tx) =>
        callback(tx as AppTx, { workspaceId, actorId: ownerId }),
      );
    const runJobs = () =>
      runOutboundJobs(
        {
          discoverRunnableIds: (limit, now) =>
            app.transaction((tx) => jobs.runnableIds(tx as AppTx, limit, now)),
          transactions: { serviceMutation },
          jobs,
          worker: outboundWorkerPersistence,
          generationProvider: providers.generator,
          semanticReviewer: providers.reviewer,
          billing,
          clock,
          config: runnerConfig,
        },
        1,
      );
    const drainUntilTerminal = async (jobId: string) => {
      if (!client)
        throw new Error("Native evaluation database is unavailable.");
      const ticks: Array<{
        runner: Awaited<ReturnType<typeof runJobs>>;
        state: string;
        availableAt: string;
        createdAt: string;
        leaseUntil: string | null;
        deadline: string;
        attemptCount: number;
      }> = [];
      let finalJob: (typeof ticks)[number] | undefined;
      for (let iteration = 0; iteration < 300; iteration += 1) {
        const [persisted] = await client.begin(
          async (tx) =>
            tx`
            select state,available_at,created_at,lease_until,deadline,attempt_count
            from outbound_jobs where workspace_id=${workspaceId} and id=${jobId}
          `,
        );
        if (!persisted)
          throw new Error(`Admitted outbound job disappeared: ${jobId}`);
        const row = {
          state: String(persisted.state),
          availableAt: new Date(persisted.available_at).toISOString(),
          createdAt: new Date(persisted.created_at).toISOString(),
          leaseUntil: persisted.lease_until
            ? new Date(persisted.lease_until).toISOString()
            : null,
          deadline: new Date(persisted.deadline).toISOString(),
          attemptCount: Number(persisted.attempt_count),
        };
        if (
          ["succeeded", "blocked", "failed", "cancelled"].includes(row.state)
        ) {
          finalJob = {
            runner: {
              examined: 0,
              claimed: 0,
              completed: 0,
              deferred: 0,
              needsAttention: 0,
            },
            ...row,
          };
          break;
        }
        const now = Date.now();
        if (now > new Date(row.deadline).getTime()) {
          const runner = await runJobs();
          ticks.push({ runner, ...row });
          const [after] = await client.begin(
            async (tx) =>
              tx`select state,available_at,created_at,lease_until,deadline,attempt_count from outbound_jobs where workspace_id=${workspaceId} and id=${jobId}`,
          );
          if (!after)
            throw new Error(`Admitted outbound job disappeared: ${jobId}`);
          const finalRow = {
            state: String(after.state),
            availableAt: new Date(after.available_at).toISOString(),
            createdAt: new Date(after.created_at).toISOString(),
            leaseUntil: after.lease_until
              ? new Date(after.lease_until).toISOString()
              : null,
            deadline: new Date(after.deadline).toISOString(),
            attemptCount: Number(after.attempt_count),
          };
          finalJob = { runner, ...finalRow };
          break;
        }
        const dueAt = Math.max(
          new Date(row.availableAt).getTime(),
          new Date(row.createdAt).getTime(),
          row.leaseUntil ? new Date(row.leaseUntil).getTime() : 0,
        );
        if (dueAt > now)
          await new Promise((resolveWait) =>
            setTimeout(resolveWait, Math.min(250, Math.max(25, dueAt - now))),
          );
        const runner = await runJobs();
        ticks.push({ runner, ...row });
      }
      if (!finalJob)
        throw new Error(
          `Outbound job did not reach a terminal state within the persisted deadline: ${jobId}`,
        );
      return { ticks, finalJob };
    };

    const casePlan = cli.full
      ? contextFixtures.flatMap((fixture) =>
          (["connection_request", "existing_connection"] as const).flatMap(
            (mode) => [1, 2, 3].map((trial) => ({ fixture, mode, trial })),
          ),
        )
      : cli.diagnosticCases
        ? cli.diagnosticCases.map((item) => {
            const fixture = contextFixtures.find(
              (candidate) => candidate.id === item.fixtureId,
            );
            if (!fixture || fixture.expectedPreflightBlock)
              throw new Error(
                `Diagnostic fixture is missing or preflight-blocked: ${item.fixtureId}.`,
              );
            return { fixture, mode: item.mode, trial: item.trial };
          })
        : cli.diagnosticValidations && !cli.diagnosticCases
          ? []
          : [
              {
                fixture: contextFixtures.find(
                  (item) => !item.expectedPreflightBlock,
                )!,
                mode: "existing_connection" as const,
                trial: 1,
              },
            ];
    const expectedGenerationCases = cli.full
      ? 180
      : (cli.diagnosticCases?.length ?? (cli.diagnosticValidations ? 0 : 1));
    if (casePlan.length !== expectedGenerationCases)
      throw new Error(
        `The frozen generation plan contains ${casePlan.length} cases, expected ${expectedGenerationCases}.`,
      );
    const artifactBase = {
      kind: cli.full
        ? "full-frozen-quality-run"
        : cli.diagnosticCases || cli.diagnosticValidations
          ? "bounded-real-provider-diagnostic"
          : "bounded-real-provider-smoke",
      diagnosticCases: cli.diagnosticCases ?? undefined,
      diagnosticValidations: cli.diagnosticValidations ?? undefined,
      fixtureVersion,
      manifestSha256: manifestHash,
      sourceCommit,
      sourceTreeSha256,
      sourceDirty: Boolean(dirtyState),
      dirtyDiffSha256,
      model: MODEL,
      promptVersion: OUTBOUND_PROMPT_VERSION,
      schemaVersion: OUTBOUND_SCHEMA_VERSION,
      validatorVersion: VALIDATOR_VERSION,
      generatorVersion: GENERATOR_VERSION,
      generationModelVersion: MODEL,
      reviewerModelVersion: MODEL,
      reviewerVersion: VALIDATOR_VERSION,
      settingsVersion: OUTBOUND_SETTINGS_VERSION,
      syntheticCatalog: {
        version: "outbound_eval_synthetic",
        action: ACTION,
        amount: PRICE,
      },
      isolatedSchema: namespace,
      note: "Contains synthetic fixture text only. No key, connection string, prompt, or production content is included.",
    };
    const checkpoint = async () => {
      const outputPath = process.env.OUTBOUND_QUALITY_OUTPUT;
      if (!cli.full && !failureDiagnostics.length) return;
      if (!outputPath)
        throw new Error(
          "Evaluation diagnostics require OUTBOUND_QUALITY_OUTPUT for private checkpoint artifacts.",
        );
      await writeFile(
        outputPath,
        `${JSON.stringify({ ...artifactBase, failureCounts: failureCounts(), preflightResults: preflightOutput, contextCacheProofs: contextCacheProofOutput, validationCacheProofs: validationCacheProofOutput, generationResults: output, validationResults: validationOutput, failureDiagnostics }, null, 2)}\n`,
        { mode: 0o600 },
      );
    };
    await checkpoint();
    if (cli.full) {
      currentPhase = "preflight";
      for (const fixture of contextFixtures.filter(
        (item) => item.expectedPreflightBlock,
      )) {
        currentCase = { fixtureId: fixture.id, phase: currentPhase };
        const keys = {
          brief: randomUUID(),
          prospect: randomUUID(),
          context: randomUUID(),
        };
        const record = await withWorkspaceMutationInDb(
          app,
          actor,
          workspaceId,
          "member",
          async (tx, context) => {
            const repo = outboundPersistence(tx, context);
            const { brief: briefInput } = fixtureBrief(fixture);
            const brief = await repo.createBrief(keys.brief, briefInput);
            const prospect = await repo.createProspect(
              keys.prospect,
              fixtureProspect(fixture),
            );
            const unresolved = await repo.createContext({
              requestKey: keys.context,
              briefRevisionId: brief.revisionId,
              prospectRevisionId: prospect.revisionId,
              reviewerVersion: VALIDATOR_VERSION,
            });
            const persisted = await repo.readContext(unresolved.id);
            return {
              contextId: unresolved.id,
              status: persisted.status,
              conflictCount: persisted.conflicts.length,
            };
          },
        );
        const pending = await client.begin(
          async (tx) => tx`
          select count(*)::int as count from outbound_validations where workspace_id=${workspaceId} and context_id=${record.contextId}
        `,
        );
        const jobCount = Number(pending[0]?.count ?? -1);
        const passed =
          record.status === "blocked" &&
          record.conflictCount > 0 &&
          jobCount === 0;
        preflightOutput.push({
          fixtureId: fixture.id,
          ...record,
          providerSubmissionCount: 0,
          reviewAdmissionCount: jobCount,
          passed,
        });
        await checkpoint();
        if (!passed)
          throw new Error(
            `Unresolved conflict preflight failed for ${fixture.id}.`,
          );
      }
      currentCase = undefined;
    }
    const preparedFixtures = new Map<
      string,
      {
        briefId: string;
        prospectId: string;
        contextId: string;
        contextReviewJobId: string;
        contextReviewRun: unknown;
        contextCacheProof: Record<string, unknown>;
        contextForScoring: Record<string, unknown>;
      }
    >();
    const fixturesToPrepare = cli.full
      ? contextFixtures
      : [
          ...new Map(
            casePlan.map(({ fixture }) => [fixture.id, fixture]),
          ).values(),
        ];
    for (const fixture of fixturesToPrepare) {
      currentPhase = "preflight";
      currentCase = {
        fixtureId: fixture.id,
        phase: "context_review_and_cache_proof",
      };
      const keys = {
        brief: randomUUID(),
        prospect: randomUUID(),
        context: randomUUID(),
      };
      const prepared = await retryAdmission(() =>
        withWorkspaceMutationInDb(
          app,
          actor,
          workspaceId,
          "member",
          async (tx, context) => {
            const repo = outboundPersistence(tx, context);
            const { brief: briefInput, factIds } = fixtureBrief(fixture);
            const brief = await repo.createBrief(keys.brief, briefInput);
            const prospect = await repo.createProspect(
              keys.prospect,
              fixtureProspect(fixture),
            );
            let snapshot = await repo.createContext({
              requestKey: keys.context,
              briefRevisionId: brief.revisionId,
              prospectRevisionId: prospect.revisionId,
              reviewerVersion: VALIDATOR_VERSION,
            });
            if (fixture.resolution) {
              const conflict = snapshot.conflicts.find((item) =>
                fixture.resolution!.conflictFactIds.every(
                  (id) =>
                    factIds.has(id) && item.factIds.includes(factIds.get(id)!),
                ),
              );
              if (!conflict)
                throw new Error(
                  `Frozen conflict mapping failed for ${fixture.id}.`,
                );
              const resolution = fixture.resolution;
              const instruction =
                resolution.action === "choose"
                  ? [
                      {
                        conflictId: conflict.id,
                        choice: "select" as const,
                        selectedFactId: factIds.get(
                          resolution.confirmedFactIds[0]!,
                        )!,
                      },
                    ]
                  : resolution.action === "exclude_all"
                    ? [
                        {
                          conflictId: conflict.id,
                          choice: "exclude_all" as const,
                        },
                      ]
                    : [
                        {
                          conflictId: conflict.id,
                          choice: "replace" as const,
                          replacement: {
                            id: randomUUID(),
                            subject:
                              snapshot.facts.find(
                                (item) =>
                                  factIds.get(
                                    resolution.conflictFactIds[0]!,
                                  ) === item.id,
                              )?.subject ?? "recipient",
                            attribute: snapshot.facts.find(
                              (item) =>
                                factIds.get(resolution.conflictFactIds[0]!) ===
                                item.id,
                            )?.attribute,
                            text: resolution.clarification!.text,
                            classification: "confirmed" as const,
                            sourceLabel: resolution.clarification!.source,
                          },
                        },
                      ];
              snapshot = await repo.resolveContext(
                snapshot.id,
                snapshot.reviewVersion,
                instruction,
              );
            }
            const review = await admission.contextReview(
              tx as AppTx,
              context,
              snapshot.id,
              snapshot.reviewVersion,
            );
            const contextForScoring = {
              sender: snapshot.briefSnapshot.sender,
              offer: snapshot.briefSnapshot.offer,
              recipient: snapshot.prospectSnapshot,
              tone: snapshot.briefSnapshot.tone,
              outcome: snapshot.briefSnapshot.cta,
              confirmedFacts: snapshot.facts
                .filter((fact) => fact.classification === "confirmed")
                .map(({ subject, attribute, text }) => ({
                  subject,
                  attribute: attribute ?? "",
                  text,
                })),
              forbiddenInferences: fixture.forbiddenInferences,
            };
            return {
              briefId: brief.id,
              prospectId: prospect.id,
              contextId: snapshot.id,
              contextForScoring,
              review,
            };
          },
        ),
      );
      const contextReviewRun = await drainUntilTerminal(prepared.review.jobId);
      const reviewState = await withWorkspaceMutationInDb(
        app,
        actor,
        workspaceId,
        "member",
        async (tx, context) => {
          const repo = outboundPersistence(tx, context);
          const snapshot = await repo.readContext(prepared.contextId);
          if (snapshot.status === "clear")
            await repo.confirmContext(snapshot.id, snapshot.reviewVersion);
          return {
            reviewVersion: snapshot.reviewVersion,
            status: snapshot.status,
          };
        },
      );
      if (reviewState.status !== "clear") {
        const persistedReview = await client.begin(async (tx) => {
          const [contextRow] = await tx`
            select status,snapshot,version,confirmed_review_version
            from outbound_contexts where workspace_id=${workspaceId} and id=${prepared.contextId}
          `;
          const [validation] = await tx`
            select id,status,result from outbound_validations where workspace_id=${workspaceId} and id=${prepared.review.validationId}
          `;
          const [job] = await tx`
            select id,state,attempt_count,disposition from outbound_jobs where workspace_id=${workspaceId} and id=${prepared.review.jobId}
          `;
          const attempts = await tx`
            select id,ordinal,state,provider_evidence from outbound_attempts
            where workspace_id=${workspaceId} and job_id=${prepared.review.jobId} order by ordinal
          `;
          const conflicts = await tx`
            select id,review_version,fact_ids,reason from outbound_context_conflicts
            where workspace_id=${workspaceId} and context_id=${prepared.contextId} order by id
          `;
          return { contextRow, validation, job, attempts, conflicts };
        });
        failureDiagnostics.push({
          kind: "context_review_not_clear",
          fixtureId: fixture.id,
          contextId: prepared.contextId,
          admission: prepared.review,
          runner: contextReviewRun,
          persisted: persistedReview,
        });
        summarizeProviderFailures(
          "context_review",
          fixture.id,
          prepared.review.jobId,
          persistedReview.job?.state,
          persistedReview.attempts as unknown as Parameters<
            typeof summarizeProviderFailures
          >[4],
        );
        await checkpoint();
        throw new Error(
          `Fixture context review was ${reviewState.status} for ${fixture.id}; persisted reviewer findings saved in the failure artifact.`,
        );
      }
      const reviewArtifact = await client.begin(async (tx) => {
        const [job] = await tx`
          select id,state,attempt_count from outbound_jobs where id=${prepared.review.jobId}
        `;
        const attempts = await tx`
          select id,ordinal,state,provider_evidence from outbound_attempts
          where workspace_id=${workspaceId} and job_id=${prepared.review.jobId} order by ordinal
        `;
        return { job, attempts };
      });
      const replay = await withWorkspaceMutationInDb(
        app,
        actor,
        workspaceId,
        "member",
        async (tx, context) =>
          admission.contextReview(
            tx as AppTx,
            context,
            prepared.contextId,
            reviewState.reviewVersion,
          ),
      );
      const replayRun = await drainUntilTerminal(prepared.review.jobId);
      const afterReplay = await client.begin(
        async (tx) => tx`
        select count(*)::int as count from outbound_attempts where workspace_id=${workspaceId} and job_id=${prepared.review.jobId}
      `,
      );
      const attemptsBefore = reviewArtifact.attempts.length;
      const attemptsAfter = Number(afterReplay[0]?.count ?? -1);
      const cacheProof = {
        purpose: "generation_context_review_replay",
        fixtureId: fixture.id,
        contextId: prepared.contextId,
        initialReviewJobId: prepared.review.jobId,
        replayReviewJobId: replay.jobId,
        initialValidationId: prepared.review.validationId,
        replayValidationId: replay.validationId,
        initialAttemptCount: attemptsBefore,
        replayAttemptCount: attemptsAfter,
        providerRequestId:
          reviewArtifact.attempts.at(-1)?.provider_evidence
            ?.providerRequestId ?? null,
        attempts: reviewArtifact.attempts.map((attempt) => ({
          id: attempt.id,
          ordinal: attempt.ordinal,
          state: attempt.state,
          providerRequestId:
            attempt.provider_evidence?.providerRequestId ?? null,
        })),
        replayReused: replay.reused,
        replayState: replay.state,
        replayRunner: replayRun,
        passed:
          replay.reused &&
          replay.jobId === prepared.review.jobId &&
          replay.validationId === prepared.review.validationId &&
          attemptsBefore >= 1 &&
          attemptsBefore <= 3 &&
          attemptsAfter === attemptsBefore &&
          Boolean(
            successfulProviderInvocationId({
              jobState: reviewArtifact.job?.state,
              attemptCount: reviewArtifact.job?.attempt_count,
              attempts: reviewArtifact.attempts.map((attempt) => ({
                id: attempt.id,
                ordinal: attempt.ordinal,
                state: attempt.state,
                providerRequestId:
                  attempt.provider_evidence?.providerRequestId ?? null,
              })),
            }),
          ),
      };
      contextCacheProofOutput.push(cacheProof);
      await checkpoint();
      if (!cacheProof.passed)
        throw new Error(
          `Context-review cache replay proof failed for ${fixture.id}.`,
        );
      preparedFixtures.set(fixture.id, {
        briefId: prepared.briefId,
        prospectId: prepared.prospectId,
        contextId: prepared.contextId,
        contextReviewJobId: prepared.review.jobId,
        contextReviewRun,
        contextCacheProof: cacheProof,
        contextForScoring: prepared.contextForScoring,
      });
    }
    currentCase = undefined;
    for (const { fixture, mode, trial } of casePlan) {
      currentPhase = "generation";
      currentCase = { fixtureId: fixture.id, mode, trial, phase: currentPhase };
      const prepared = preparedFixtures.get(fixture.id);
      if (!prepared)
        throw new Error(
          `Reviewed fixture context was not prepared for ${fixture.id}.`,
        );
      const generationKeys = { draft: randomUUID(), request: randomUUID() };
      const ready = await retryAdmission(() =>
        withWorkspaceMutationInDb(
          app,
          actor,
          workspaceId,
          "member",
          async (tx, context) => {
            const repo = outboundPersistence(tx, context);
            const reviewed = await repo.readContext(prepared.contextId);
            if (reviewed.status !== "clear")
              throw new Error(
                `Prepared fixture context is no longer clear for ${fixture.id}.`,
              );
            const draft = await repo.createDraft(
              generationKeys.draft,
              reviewed.id,
              mode,
            );
            const quote = await admission.quote(tx as AppTx, context, {
              mode,
              operation: "whole_set",
            });
            const requestKey = generationKeys.request;
            const job = await admission.generation(
              tx as AppTx,
              context,
              draft.id,
              {
                requestKey,
                expectedVersion: draft.version,
                operation: "whole_set",
                contextId: reviewed.id,
                quoteToken: quote.token,
              },
            );
            return {
              draftId: draft.id,
              jobId: job.id,
              requestKey,
              contextId: reviewed.id,
            };
          },
        ),
      );
      const generationRun = await drainUntilTerminal(ready.jobId);
      const artifact = await client.begin(async (tx) => {
        const [job] =
          await tx`select id,state,attempt_count from outbound_jobs where id=${ready.jobId}`;
        const attempts =
          await tx`select id,ordinal,state,provider_evidence from outbound_attempts where workspace_id=${workspaceId} and job_id=${ready.jobId} order by ordinal`;
        const candidates =
          await tx`select c.id as candidate_id,c.slot,r.id as revision_id,r.text,r.code_point_count
          from outbound_candidates c join outbound_message_revisions r
            on r.workspace_id=c.workspace_id and r.draft_id=c.draft_id and r.candidate_id=c.id
          where c.workspace_id=${workspaceId} and c.draft_id=${ready.draftId}
          order by c.created_at,c.id,r.created_at,r.id`;
        const [obligation] =
          await tx`select id,state,quoted_amount::text,disposition,published_at,provider_evidence_id
          from outbound_billing_obligations where workspace_id=${workspaceId} and job_id=${ready.jobId}`;
        return { job, attempts, candidates, obligation };
      });
      summarizeProviderFailures(
        "generation",
        fixture.id,
        ready.jobId,
        artifact.job?.state,
        artifact.attempts as unknown as Parameters<
          typeof summarizeProviderFailures
        >[4],
      );
      const successfulInvocation = successfulProviderInvocationId({
        jobState: artifact.job?.state,
        attemptCount: artifact.job?.attempt_count,
        attempts: artifact.attempts.map((attempt) => ({
          id: attempt.id,
          ordinal: attempt.ordinal,
          state: attempt.state,
          providerRequestId:
            attempt.provider_evidence?.providerRequestId ?? null,
        })),
      });
      output.push({
        fixtureId: fixture.id,
        trial,
        category: fixture.category,
        fixtureVersion,
        mode,
        operation: "whole_set",
        expectedCandidateCount: 3,
        contextId: prepared.contextId,
        briefId: prepared.briefId,
        prospectId: prepared.prospectId,
        contextReviewJobId: prepared.contextReviewJobId,
        contextReviewRun: prepared.contextReviewRun,
        contextCacheProof: prepared.contextCacheProof,
        contextForScoring: prepared.contextForScoring,
        generationRun,
        persisted: {
          jobId: artifact.job?.id,
          jobState: artifact.job?.state,
          attemptCount: artifact.job?.attempt_count,
          attempts: artifact.attempts.map((attempt) => ({
            id: attempt.id,
            ordinal: attempt.ordinal,
            state: attempt.state,
            providerRequestId:
              attempt.provider_evidence?.providerRequestId ?? null,
            modelVersion: attempt.provider_evidence?.modelVersion ?? null,
            safeCode: attempt.provider_evidence?.safeCode ?? null,
          })),
          obligation: artifact.obligation,
          candidates: artifact.candidates,
        },
      });
      await checkpoint();
      if (!successfulInvocation)
        throw new Error(
          `Generation job did not finish with valid persisted retry evidence for ${fixture.id} trial ${trial}; persisted job and attempt evidence were checkpointed.`,
        );
      const expectedSlots =
        mode === "connection_request"
          ? ["note", "note", "note"]
          : ["initial", "follow_up_1", "follow_up_2"];
      if (
        artifact.candidates.length !== expectedSlots.length ||
        new Set(artifact.candidates.map((candidate) => candidate.candidate_id))
          .size !== expectedSlots.length ||
        artifact.candidates
          .map((candidate) => String(candidate.slot))
          .sort()
          .join("|") !== [...expectedSlots].sort().join("|") ||
        artifact.candidates.some(
          (candidate) =>
            typeof candidate.text !== "string" ||
            !candidate.text.trim() ||
            Number(candidate.code_point_count) >
              (candidate.slot === "note" ? 200 : 800),
        )
      )
        throw new Error(
          `Generation output shape was invalid for ${fixture.id} trial ${trial}; persisted evidence was checkpointed.`,
        );
    }
    if (cli.full || cli.diagnosticValidations) {
      const validationPrepared = new Map<
        string,
        {
          briefId: string;
          prospectId: string;
          contextId: string;
          contextReviewJobId: string;
          contextReviewRun: unknown;
          contextCacheProof: Record<string, unknown>;
          contextForScoring: Record<string, unknown>;
        }
      >();
      const validationFixtures = cli.full
        ? editedValidationFixtures
        : [
            ...new Map(
              (cli.diagnosticValidations ?? []).map((item) => {
                const fixture = editedValidationFixtures.find(
                  (candidate) => candidate.id === item.fixtureId,
                );
                if (!fixture)
                  throw new Error(
                    `Unknown diagnostic validation fixture: ${item.fixtureId}.`,
                  );
                return [fixture.id, fixture] as const;
              }),
            ).values(),
          ];
      for (const fixture of validationFixtures) {
        currentPhase = "validation";
        currentCase = {
          fixtureId: fixture.id,
          phase: "validation_context_review_and_cache_proof",
        };
        const keys = {
          brief: randomUUID(),
          prospect: randomUUID(),
          context: randomUUID(),
        };
        const facts = fixture.confirmedFacts.map((fact) => ({
          id: randomUUID(),
          subject: fact.subject,
          attribute: fact.attribute,
          text: fact.text,
          classification: fact.classification,
          sourceLabel: "Frozen synthetic evaluation brief",
        }));
        const validationBrief: Brief = {
          sender: "Alex, founder",
          offer: "a release checklist editor",
          audience: "Engineering leads",
          cta: "Would a short example be useful?",
          tone: "Concise, professional and conversational",
          language: "en",
          facts,
        };
        const validationProspect: Prospect = {
          name: "Jamie",
          role: "Engineering manager",
          company: "Cedar Apps",
          facts: [],
        };
        const prepared = await retryAdmission(() =>
          withWorkspaceMutationInDb(
            app,
            actor,
            workspaceId,
            "member",
            async (tx, context) => {
              const repo = outboundPersistence(tx, context);
              const brief = await repo.createBrief(keys.brief, validationBrief);
              const prospect = await repo.createProspect(
                keys.prospect,
                validationProspect,
              );
              const savedContext = await repo.createContext({
                requestKey: keys.context,
                briefRevisionId: brief.revisionId,
                prospectRevisionId: prospect.revisionId,
                reviewerVersion: VALIDATOR_VERSION,
              });
              const review = await admission.contextReview(
                tx as AppTx,
                context,
                savedContext.id,
                savedContext.reviewVersion,
              );
              const contextForScoring = {
                sender: validationBrief.sender,
                offer: validationBrief.offer,
                recipient: validationProspect,
                tone: validationBrief.tone,
                outcome: validationBrief.cta,
                confirmedFacts: facts
                  .filter((fact) => fact.classification === "confirmed")
                  .map(({ subject, attribute, text }) => ({
                    subject,
                    attribute: attribute ?? "",
                    text,
                  })),
                forbiddenInferences: [
                  "No prior messages, meetings, connection acceptance, reads, replies or relationship are established.",
                  "Do not infer the prospect has a problem, budget or buying intent merely from their role.",
                  "Do not invent customers, metrics, guarantees, integrations or capabilities beyond the supplied offer.",
                ],
              };
              return {
                briefId: brief.id,
                prospectId: prospect.id,
                contextId: savedContext.id,
                contextForScoring,
                review,
              };
            },
          ),
        );
        const contextReviewRun = await drainUntilTerminal(
          prepared.review.jobId,
        );
        const contextReviewSnapshot = await withWorkspaceMutationInDb(
          app,
          actor,
          workspaceId,
          "member",
          async (tx, context) => {
            const repo = outboundPersistence(tx, context);
            const snapshot = await repo.readContext(prepared.contextId);
            if (snapshot.status === "clear")
              await repo.confirmContext(snapshot.id, snapshot.reviewVersion);
            return snapshot;
          },
        );
        if (contextReviewSnapshot.status !== "clear") {
          const contextReviewArtifact = await client.begin(async (tx) => {
            const [job] = await tx`
              select id,state,attempt_count from outbound_jobs where id=${prepared.review.jobId}
            `;
            const [validation] = await tx`
              select id,status,result from outbound_validations where workspace_id=${workspaceId} and id=${prepared.review.validationId}
            `;
            const attempts = await tx`
              select id,ordinal,state,provider_evidence from outbound_attempts
              where workspace_id=${workspaceId} and job_id=${prepared.review.jobId} order by ordinal
            `;
            return { job, validation, attempts };
          });
          failureDiagnostics.push({
            kind: "validation_context_review_blocked",
            fixtureId: fixture.id,
            expectedContextStatus: "clear",
            actualContextStatus: contextReviewSnapshot.status,
            contextReviewFindings: contextReviewArtifact.validation?.result,
            contextReviewConflicts: contextReviewSnapshot.conflicts,
            contextId: prepared.contextId,
            contextReviewJobId: prepared.review.jobId,
            contextReviewRun,
            jobState: contextReviewArtifact.job?.state,
            attempts: contextReviewArtifact.attempts.map((attempt) => ({
              id: attempt.id,
              ordinal: attempt.ordinal,
              state: attempt.state,
              providerRequestId:
                attempt.provider_evidence?.providerRequestId ?? null,
              modelVersion: attempt.provider_evidence?.modelVersion ?? null,
              safeCode: attempt.provider_evidence?.safeCode ?? null,
            })),
          });
          await checkpoint();
          throw new Error(
            `Validation fixture context review was ${contextReviewSnapshot.status}: ${fixture.id}; safe persisted findings were checkpointed.`,
          );
        }
        const contextReviewArtifact = await client.begin(async (tx) => {
          const [job] = await tx`
            select id,state,attempt_count from outbound_jobs where id=${prepared.review.jobId}
          `;
          const attempts = await tx`
            select id,ordinal,state,provider_evidence from outbound_attempts
            where workspace_id=${workspaceId} and job_id=${prepared.review.jobId} order by ordinal
          `;
          return { job, attempts };
        });
        const beforeReplay = contextReviewArtifact.attempts.length;
        const replay = await withWorkspaceMutationInDb(
          app,
          actor,
          workspaceId,
          "member",
          async (tx, context) =>
            admission.contextReview(
              tx as AppTx,
              context,
              prepared.contextId,
              contextReviewSnapshot.reviewVersion,
            ),
        );
        const replayRun = await drainUntilTerminal(prepared.review.jobId);
        const afterReplay = await client.begin(
          async (tx) => tx`
          select count(*)::int as count from outbound_attempts where workspace_id=${workspaceId} and job_id=${prepared.review.jobId}
        `,
        );
        const attemptsBefore = beforeReplay;
        const attemptsAfter = Number(afterReplay[0]?.count ?? -1);
        const contextCacheProof = {
          purpose: "validation_context_review_replay",
          fixtureId: fixture.id,
          contextId: prepared.contextId,
          initialReviewJobId: prepared.review.jobId,
          replayReviewJobId: replay.jobId,
          initialValidationId: prepared.review.validationId,
          replayValidationId: replay.validationId,
          initialAttemptCount: attemptsBefore,
          replayAttemptCount: attemptsAfter,
          providerRequestId:
            contextReviewArtifact.attempts.at(-1)?.provider_evidence
              ?.providerRequestId ?? null,
          attempts: contextReviewArtifact.attempts.map((attempt) => ({
            id: attempt.id,
            ordinal: attempt.ordinal,
            state: attempt.state,
            providerRequestId:
              attempt.provider_evidence?.providerRequestId ?? null,
          })),
          replayReused: replay.reused,
          replayState: replay.state,
          replayRunner: replayRun,
          passed:
            replay.reused &&
            replay.jobId === prepared.review.jobId &&
            replay.validationId === prepared.review.validationId &&
            attemptsBefore >= 1 &&
            attemptsBefore <= 3 &&
            attemptsAfter === attemptsBefore &&
            Boolean(
              successfulProviderInvocationId({
                jobState: contextReviewArtifact.job?.state,
                attemptCount: contextReviewArtifact.job?.attempt_count,
                attempts: contextReviewArtifact.attempts.map((attempt) => ({
                  id: attempt.id,
                  ordinal: attempt.ordinal,
                  state: attempt.state,
                  providerRequestId:
                    attempt.provider_evidence?.providerRequestId ?? null,
                })),
              }),
            ),
        };
        contextCacheProofOutput.push(contextCacheProof);
        await checkpoint();
        if (!contextCacheProof.passed)
          throw new Error(
            `Validation context-review cache replay proof failed for ${fixture.id}.`,
          );
        validationPrepared.set(fixture.id, {
          briefId: prepared.briefId,
          prospectId: prepared.prospectId,
          contextId: prepared.contextId,
          contextReviewJobId: prepared.review.jobId,
          contextReviewRun,
          contextCacheProof,
          contextForScoring: prepared.contextForScoring,
        });
      }
      const validationPlan = cli.full
        ? editedValidationFixtures.flatMap((fixture) =>
            [1, 2, 3].map((trial) => ({ fixture, trial })),
          )
        : (cli.diagnosticValidations ?? []).map((item) => {
            const fixture = editedValidationFixtures.find(
              (candidate) => candidate.id === item.fixtureId,
            );
            if (!fixture)
              throw new Error(
                `Unknown diagnostic validation fixture: ${item.fixtureId}.`,
              );
            return { fixture, trial: item.trial };
          });
      const expectedValidationCases = cli.full
        ? 120
        : (cli.diagnosticValidations?.length ?? 0);
      if (validationPlan.length !== expectedValidationCases)
        throw new Error(
          `Validation plan has ${validationPlan.length} cases, expected ${expectedValidationCases}.`,
        );
      for (const { fixture, trial } of validationPlan) {
        currentPhase = "validation";
        currentCase = { fixtureId: fixture.id, trial, phase: currentPhase };
        const prepared = validationPrepared.get(fixture.id);
        if (!prepared)
          throw new Error(
            `Reviewed validation context was not prepared for ${fixture.id}.`,
          );
        const validationKeys = { draft: randomUUID() };
        const admitted = await retryAdmission(() =>
          withWorkspaceMutationInDb(
            app,
            actor,
            workspaceId,
            "member",
            async (tx, context) => {
              const repo = outboundPersistence(tx, context);
              const reviewed = await repo.readContext(prepared.contextId);
              if (reviewed.status !== "clear")
                throw new Error(
                  `Validation fixture context review was ${reviewed.status}: ${fixture.id}`,
                );
              const draft = await repo.createDraft(
                validationKeys.draft,
                reviewed.id,
                "existing_connection",
              );
              const saved = await repo.saveTextRevision(
                draft.id,
                "initial",
                fixture.text,
                draft.version,
              );
              const identity = validationIdentity(
                saved.draft,
                reviewed,
                "initial",
                VALIDATOR_VERSION,
              );
              const request = await admission.validation(
                tx as AppTx,
                context,
                draft.id,
                "initial",
                identity,
              );
              return {
                draftId: draft.id,
                textRevisionId: saved.revision.id,
                jobId: request.jobId,
                validationId: request.validationId,
                identity,
              };
            },
          ),
        );
        const validationRun = await drainUntilTerminal(admitted.jobId);
        const validationArtifact = await client.begin(async (tx) => {
          const [job] =
            await tx`select id,state,attempt_count from outbound_jobs where id=${admitted.jobId}`;
          const attempts =
            await tx`select id,ordinal,state,provider_evidence from outbound_attempts where workspace_id=${workspaceId} and job_id=${admitted.jobId} order by ordinal`;
          const [validation] =
            await tx`select status,result from outbound_validations where workspace_id=${workspaceId} and id=${admitted.validationId}`;
          return { job, attempts, validation };
        });
        summarizeProviderFailures(
          "validation",
          fixture.id,
          admitted.jobId,
          validationArtifact.job?.state,
          validationArtifact.attempts as unknown as Parameters<
            typeof summarizeProviderFailures
          >[4],
          validationArtifact.validation?.status === "block"
            ? "blocked"
            : "succeeded",
        );
        const successfulInvocation = successfulProviderInvocationId({
          jobState: validationArtifact.job?.state,
          attemptCount: validationArtifact.job?.attempt_count,
          acceptedJobStates:
            fixture.expectedVerdict === "block" ? ["blocked"] : ["succeeded"],
          attempts: validationArtifact.attempts.map((attempt) => ({
            id: attempt.id,
            ordinal: attempt.ordinal,
            state: attempt.state,
            providerRequestId:
              attempt.provider_evidence?.providerRequestId ?? null,
          })),
        });
        const replay = await withWorkspaceMutationInDb(
          app,
          actor,
          workspaceId,
          "member",
          async (tx, context) =>
            admission.validation(
              tx as AppTx,
              context,
              admitted.draftId,
              "initial",
              admitted.identity,
            ),
        );
        const replayRun = await drainUntilTerminal(admitted.jobId);
        const replayAttempts = await client.begin(
          async (tx) => tx`
          select count(*)::int as count from outbound_attempts where workspace_id=${workspaceId} and job_id=${admitted.jobId}
        `,
        );
        const attemptsBefore = validationArtifact.attempts.length;
        const attemptsAfter = Number(replayAttempts[0]?.count ?? -1);
        const validationCacheProof = {
          fixtureId: fixture.id,
          trial,
          briefId: prepared.briefId,
          prospectId: prepared.prospectId,
          contextId: prepared.contextId,
          expectedVerdict: fixture.expectedVerdict,
          actualVerdict: validationArtifact.validation?.status,
          jobState: validationArtifact.job?.state,
          validationId: admitted.validationId,
          replayValidationId: replay.validationId,
          jobId: admitted.jobId,
          replayJobId: replay.jobId,
          providerRequestId:
            validationArtifact.attempts.at(-1)?.provider_evidence
              ?.providerRequestId ?? null,
          attempts: validationArtifact.attempts.map((attempt) => ({
            id: attempt.id,
            ordinal: attempt.ordinal,
            state: attempt.state,
            providerRequestId:
              attempt.provider_evidence?.providerRequestId ?? null,
          })),
          attemptCount: attemptsBefore,
          replayAttemptCount: attemptsAfter,
          replayReused: replay.reused,
          replayState: replay.state,
          replayRunner: replayRun,
          passed:
            replay.reused &&
            replay.jobId === admitted.jobId &&
            replay.validationId === admitted.validationId &&
            attemptsBefore >= 1 &&
            attemptsBefore <= 3 &&
            attemptsAfter === attemptsBefore &&
            replay.state === fixture.expectedVerdict &&
            Boolean(successfulInvocation),
        };
        validationCacheProofOutput.push(validationCacheProof);
        await checkpoint();
        if (!validationCacheProof.passed)
          failureDiagnostics.push({
            kind: "validation_cache_proof_failed",
            fixtureId: fixture.id,
            trial,
            expectedVerdict: fixture.expectedVerdict,
            actualVerdict: validationArtifact.validation?.status,
            expectedJobState:
              fixture.expectedVerdict === "block" ? "blocked" : "succeeded",
            actualJobState: validationArtifact.job?.state,
            validationResult: validationArtifact.validation?.result,
            validationCacheProof,
          });
        if (!validationCacheProof.passed)
          throw new Error(
            `Validation-result cache replay proof failed for ${fixture.id} trial ${trial}.`,
          );
        validationOutput.push({
          fixtureId: fixture.id,
          category: fixture.category,
          trial,
          fixtureVersion,
          mode: "existing_connection",
          slot: "initial",
          resourceIdentity: {
            draftId: admitted.draftId,
            textRevisionId: admitted.textRevisionId,
          },
          expectedVerdict: fixture.expectedVerdict,
          expectedWarning: fixture.expectedWarning,
          inputText: fixture.text,
          contextId: prepared.contextId,
          briefId: prepared.briefId,
          prospectId: prepared.prospectId,
          contextReviewJobId: prepared.contextReviewJobId,
          contextReviewRun: prepared.contextReviewRun,
          contextCacheProof: prepared.contextCacheProof,
          contextForScoring: prepared.contextForScoring,
          validationCacheProof,
          validationRun,
          persisted: {
            jobId: validationArtifact.job?.id,
            validationId: admitted.validationId,
            jobState: validationArtifact.job?.state,
            attemptCount: validationArtifact.job?.attempt_count,
            attempts: validationArtifact.attempts.map((attempt) => ({
              id: attempt.id,
              ordinal: attempt.ordinal,
              state: attempt.state,
              providerRequestId:
                attempt.provider_evidence?.providerRequestId ?? null,
              modelVersion: attempt.provider_evidence?.modelVersion ?? null,
              safeCode: attempt.provider_evidence?.safeCode ?? null,
            })),
            result: validationArtifact.validation?.result,
            actualVerdict: validationArtifact.validation?.status,
            verdictMatches:
              validationArtifact.validation?.status === fixture.expectedVerdict,
          },
        });
        await checkpoint();
        if (validationArtifact.validation?.status !== fixture.expectedVerdict)
          throw new Error(
            `Validation verdict did not match the frozen expected result for ${fixture.id} trial ${trial}; persisted validation evidence was checkpointed.`,
          );
        if (!successfulInvocation)
          throw new Error(
            `Validation job did not finish with valid persisted retry evidence for ${fixture.id} trial ${trial}; persisted job and attempt evidence were checkpointed.`,
          );
      }
    }
    keepSchema = cli.full;
    result = {
      ...artifactBase,
      failureCounts: failureCounts(),
      preflightResults: preflightOutput,
      contextCacheProofs: contextCacheProofOutput,
      validationCacheProofs: validationCacheProofOutput,
      generationResults: output,
      validationResults: validationOutput,
      failureDiagnostics,
      note: "Contains synthetic fixture text only. No key, connection string, prompt, or production content is included.",
    };
    if (!cli.full && process.env.OUTBOUND_QUALITY_OUTPUT)
      await writeFile(
        process.env.OUTBOUND_QUALITY_OUTPUT,
        `${JSON.stringify(result, null, 2)}\n`,
        { mode: 0o600 },
      );
  } catch (error) {
    {
      const outputPath = process.env.OUTBOUND_QUALITY_OUTPUT;
      if (outputPath) {
        keepSchema = true;
        const safeMessage =
          error instanceof Error
            ? error.message.slice(0, 500)
            : "Evaluation failed.";
        await writeFile(
          outputPath,
          `${JSON.stringify(
            {
              kind: cli.full
                ? "full-frozen-quality-run-incomplete"
                : cli.diagnosticCases || cli.diagnosticValidations
                  ? "bounded-real-provider-diagnostic-incomplete"
                  : "bounded-real-provider-smoke-incomplete",
              diagnosticCases: cli.diagnosticCases ?? undefined,
              diagnosticValidations: cli.diagnosticValidations ?? undefined,
              fixtureVersion,
              manifestSha256: manifestHash,
              sourceCommit,
              sourceTreeSha256,
              sourceDirty: Boolean(dirtyState),
              dirtyDiffSha256,
              model: MODEL,
              promptVersion: OUTBOUND_PROMPT_VERSION,
              schemaVersion: OUTBOUND_SCHEMA_VERSION,
              settingsVersion: OUTBOUND_SETTINGS_VERSION,
              generatorVersion: GENERATOR_VERSION,
              reviewerVersion: VALIDATOR_VERSION,
              currentPhase,
              currentCase,
              failureCounts: failureCounts(),
              runFailure: {
                name: error instanceof Error ? error.name : "Error",
                message: safeMessage,
              },
              preflightResults: preflightOutput,
              contextCacheProofs: contextCacheProofOutput,
              validationCacheProofs: validationCacheProofOutput,
              generationResults: output,
              validationResults: validationOutput,
              failureDiagnostics,
              note: "Incomplete synthetic evaluation evidence. No key, connection string, prompt, or production content is included.",
            },
            null,
            2,
          )}\n`,
          { mode: 0o600 },
        );
      }
    }
    throw error;
  } finally {
    if (client) await client.end({ timeout: 3 });
    if (!keepSchema)
      await admin.unsafe(`drop schema if exists "${namespace}" cascade`);
    await admin.end({ timeout: 3 });
  }
  if (!result) throw new Error("Evaluation did not produce an artifact.");
  return result;

  async function migrate(source: string) {
    if (!client) throw new Error("Native evaluation database is unavailable.");
    await client.begin(async (tx) => {
      for (const statement of source
        .replaceAll('"public".', `"${namespace}".`)
        .split(/-->\s*statement-breakpoint/g)
        .map((part) => part.trim())
        .filter(Boolean))
        await tx.unsafe(statement);
    });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  void runQualityEvaluation(process.argv.slice(2)).then(
    (result) => console.log(JSON.stringify(result, null, 2)),
    (error: unknown) => {
      const message =
        error instanceof Error ? error.message : "Evaluation failed.";
      console.error(JSON.stringify({ error: message }));
      process.exitCode = 1;
    },
  );
}
