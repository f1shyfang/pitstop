import { fenceRevokedOutboundJob } from "@/lib/jobs/outbound-revocation";
import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { IdentityError, notFound } from "@/lib/api/errors";
import { type AppDb, type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
} from "@/lib/jobs/service";
import { BillingError } from "@/modules/billing/domain/contracts";
import {
  type BillingIdentityConsumerBoundary,
  createBillingIdentityRuntime,
} from "@/modules/billing/infrastructure/identity-runtime";
import { userId, workspaceId } from "@/modules/identity/domain/ids";
import { createOutboundAdmission } from "../application/admission";
import {
  type OutboundRunnerConfig,
  runOutboundJobs,
} from "../application/runner";
import type { OutboundWorkflow } from "../presentation/handler";
import { createOutboundBillingPort } from "./billing";
import { outboundJobRepository } from "./job-repository";
import {
  createOutboundOpenAIProvider,
  OUTBOUND_PROMPT_VERSION,
  OUTBOUND_SCHEMA_VERSION,
  OUTBOUND_SETTINGS_VERSION,
  outboundGeneratorVersion,
  outboundValidatorVersion,
} from "./openai-provider";
import { outboundPersistence } from "./persistence";
import {
  OUTBOUND_RELEASE_IDENTITY,
  OUTBOUND_RELEASE_VERIFIED,
} from "./release-identity";
import { outboundJobs } from "./schema";

export { OUTBOUND_RELEASE_VERIFIED } from "./release-identity";

export const OUTBOUND_RELEASE_VERSION =
  OUTBOUND_RELEASE_IDENTITY.releaseVersion;
function isolatedAcceptance(
  environment: Readonly<Record<string, string | undefined>>,
): boolean {
  if (
    environment.NODE_ENV === "production" ||
    environment.OUTBOUND_LOCAL_ACCEPTANCE !== "true"
  )
    return false;
  try {
    const database = new URL(environment.DATABASE_URL ?? "");
    const direct = new URL(
      environment.DATABASE_URL_UNPOOLED ?? environment.DATABASE_URL ?? "",
    );
    const origin = new URL(environment.APP_ORIGIN ?? "");
    const local = (url: URL) =>
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    return (
      [database, direct].every(
        (url) =>
          local(url) &&
          ["postgres:", "postgresql:"].includes(url.protocol) &&
          /^\/outbound_test[a-z0-9_]*$/i.test(url.pathname),
      ) && local(origin)
    );
  } catch {
    return false;
  }
}
export function outboundConfiguration(
  environment: Readonly<Record<string, string | undefined>> = process.env,
) {
  const generationModel = environment.OUTBOUND_GENERATION_MODEL?.trim();
  const reviewerModel = environment.OUTBOUND_REVIEWER_MODEL?.trim();
  const key = environment.OPENAI_API_KEY?.trim();
  const localAcceptance = isolatedAcceptance(environment);
  const releaseLabelMatches =
    environment.OUTBOUND_RELEASE_VERSION ===
    OUTBOUND_RELEASE_IDENTITY.releaseVersion;
  const releaseVersionsMatch =
    OUTBOUND_PROMPT_VERSION === OUTBOUND_RELEASE_IDENTITY.promptVersion &&
    OUTBOUND_SCHEMA_VERSION === OUTBOUND_RELEASE_IDENTITY.schemaVersion &&
    OUTBOUND_SETTINGS_VERSION === OUTBOUND_RELEASE_IDENTITY.settingsVersion;
  const generatorVersion = outboundGeneratorVersion(generationModel ?? "");
  const validatorVersion = outboundValidatorVersion(reviewerModel ?? "");
  const generationIdentityMatches =
    generationModel === OUTBOUND_RELEASE_IDENTITY.generationModel &&
    generatorVersion === OUTBOUND_RELEASE_IDENTITY.generatorVersion &&
    releaseVersionsMatch;
  const reviewerIdentityMatches =
    reviewerModel === OUTBOUND_RELEASE_IDENTITY.reviewerModel &&
    validatorVersion === OUTBOUND_RELEASE_IDENTITY.validatorVersion &&
    releaseVersionsMatch;
  const verifiedReleaseLabel = OUTBOUND_RELEASE_VERIFIED && releaseLabelMatches;
  const verifiedReviewerIdentity =
    verifiedReleaseLabel && reviewerIdentityMatches;
  const reviewEnabled = Boolean(
    key && reviewerModel && (localAcceptance || verifiedReviewerIdentity),
  );
  const missing = [
    ...(!OUTBOUND_RELEASE_VERIFIED && !localAcceptance
      ? ["release_acceptance_pending"]
      : []),
    ...(!key ? ["provider_configuration"] : []),
    ...(!generationModel ? ["generation_model"] : []),
    ...(!reviewerModel ? ["reviewer_model"] : []),
    ...(!releaseLabelMatches ? ["release_verification"] : []),
    ...(!releaseVersionsMatch && !localAcceptance
      ? ["release_contract_mismatch"]
      : []),
    ...(generationModel && !generationIdentityMatches && !localAcceptance
      ? ["generation_release_identity_mismatch"]
      : []),
    ...(reviewerModel && !reviewerIdentityMatches && !localAcceptance
      ? ["reviewer_release_identity_mismatch"]
      : []),
    ...(environment.OUTBOUND_GENERATION_ENABLED !== "true"
      ? ["generation_admission_disabled"]
      : []),
  ];
  const acceptedValidatorIdentity = localAcceptance || verifiedReviewerIdentity;
  return {
    generationEnabled: missing.length === 0,
    reviewEnabled,
    missing,
    generationModel: generationModel ?? "",
    reviewerModel: reviewerModel ?? "",
    generatorVersion,
    validatorVersion: acceptedValidatorIdentity
      ? validatorVersion
      : `unverified:${validatorVersion}`,
  };
}
function modelConfig(): OutboundRunnerConfig {
  const configuration = outboundConfiguration();
  return {
    generationEnabled: configuration.generationEnabled,
    generationModelVersion: configuration.generationModel,
    generatorVersion: outboundGeneratorVersion(configuration.generationModel),
    reviewerModelVersion: configuration.reviewerModel,
    settingsVersion: OUTBOUND_SETTINGS_VERSION,
    promptVersion: OUTBOUND_PROMPT_VERSION,
    schemaVersion: OUTBOUND_SCHEMA_VERSION,
    validatorVersion: configuration.validatorVersion,
  };
}
export function createOutboundRuntime() {
  const identity = createBillingIdentityRuntime().consumer;
  const billing = createOutboundBillingPort({
    authorization: identity.authorization,
    resolveAuthorizedContext: identity.resolveAuthorizedContext,
  });
  const clock = { now: () => new Date() };
  const runner = modelConfig();
  const admission = createOutboundAdmission({
    billing,
    clock,
    config: {
      generationEnabled: runner.generationEnabled,
      generatorVersion: runner.generatorVersion,
      promptVersion: runner.promptVersion,
      schemaVersion: runner.schemaVersion,
      reviewerVersion: runner.validatorVersion,
      validatorVersion: runner.validatorVersion,
    },
  });
  const requireReviewer = () => {
    if (!outboundConfiguration().reviewEnabled)
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "Message review is not configured. Your saved work is preserved.",
      );
  };
  const mapErrors = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (error) {
      if (error instanceof BillingError) {
        const code =
          error.code === "FORBIDDEN"
            ? "FORBIDDEN"
            : error.code === "UNAUTHENTICATED"
              ? "UNAUTHENTICATED"
              : error.code === "INVALID_INPUT"
                ? "VALIDATION_ERROR"
                : error.code === "IDEMPOTENCY_CONFLICT"
                  ? "CONFLICT"
                  : "PROVIDER_UNAVAILABLE";
        throw new IdentityError(
          code,
          "Generation billing is unavailable or the quote changed. Request a new quote before retrying.",
        );
      }
      throw error;
    }
  };
  const workflow: OutboundWorkflow = {
    validatorVersion: runner.validatorVersion,
    async capabilities() {
      const { generationEnabled, reviewEnabled, missing, validatorVersion } =
        outboundConfiguration();
      return { generationEnabled, reviewEnabled, missing, validatorVersion };
    },
    contextReview(...args) {
      requireReviewer();
      return admission.contextReview(...args);
    },
    validation(...args) {
      requireReviewer();
      return admission.validation(...args);
    },
    retry(...args) {
      requireReviewer();
      return admission.retry(...args);
    },
    quote(...args) {
      return mapErrors(() => admission.quote(...args));
    },
    generation(...args) {
      return mapErrors(() => admission.generation(...args));
    },
    async job(tx, context, id) {
      const [job] = await tx
        .select({
          id: outboundJobs.id,
          kind: outboundJobs.kind,
          draftId: outboundJobs.draftId,
          requestId: outboundJobs.requestId,
          state: outboundJobs.state,
          attemptCount: outboundJobs.attemptCount,
          cycle: outboundJobs.cycle,
          deadline: outboundJobs.deadline,
          availableAt: outboundJobs.availableAt,
          disposition: outboundJobs.disposition,
        })
        .from(outboundJobs)
        .where(
          and(
            eq(outboundJobs.workspaceId, context.workspaceId),
            eq(outboundJobs.id, id),
          ),
        )
        .limit(1);
      if (!job) throw notFound();
      return job;
    },
    async validationStatus(tx, context, id) {
      return outboundPersistence(tx, context).readValidationById(id);
    },
  };
  return { workflow, billing, clock, config: runner };
}

/** Internal worker Billing authority: validates service scope and current membership on the
 * caller AppTx without depending on a Clerk request/session. User quote/reserve remains unchanged. */
export function createOutboundWorkerBillingPort(
  identity: Pick<
    BillingIdentityConsumerBoundary,
    "authorization" | "resolveServiceContext"
  >,
  capability: ServiceCapability,
) {
  assertServiceCapability(capability, "creative.jobs.run");
  return createOutboundBillingPort<AppTx>({
    authorization: identity.authorization,
    resolveAuthorizedContext: async (tx, scope) => {
      const serviceContext = await requireServiceWorkspaceInTransaction(
        tx,
        capability,
        {
          workspaceId: workspaceId(scope.workspaceId),
          initiatorUserId: userId(scope.actorId),
        },
        "member",
      );
      return identity.resolveServiceContext(tx, serviceContext);
    },
  });
}
function databaseIds(result: unknown): string[] {
  const rows = Array.isArray(result)
    ? result
    : typeof result === "object" &&
        result !== null &&
        "rows" in result &&
        Array.isArray(result.rows)
      ? result.rows
      : [];
  return rows.map((row) => {
    if (
      typeof row !== "object" ||
      row === null ||
      !("id" in row) ||
      typeof row.id !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(row.id)
    )
      throw new Error("Persisted job identifier is invalid.");
    return row.id;
  });
}
export async function discoverAuthorizedOutboundJobs(
  database: AppDb,
  capability: ServiceCapability,
  limit: 1 | 2,
  now: Date,
): Promise<string[]> {
  assertServiceCapability(capability, "creative.jobs.run");
  const observed = await database.execute(
    sql`select j.id from outbound_jobs j where j.state in ('queued','running','settling') and (j.state<>'settling' or j.disposition is distinct from 'discard_access_revoked') and not exists(select 1 from identity_memberships m where m.workspace_id=j.workspace_id and m.user_id=j.actor_id) order by j.workspace_id,j.created_at,j.id limit 20`,
  );
  const candidates = databaseIds(observed);
  for (const candidate of candidates)
    await database.transaction((tx) =>
      fenceRevokedOutboundJob(tx, capability, candidate),
    );
  const result = await database.execute(
    sql`select j.id from outbound_jobs j where j.state in ('queued','running','settling') and j.available_at<=${now.toISOString()}::timestamptz and (j.lease_until is null or j.lease_until<=${now.toISOString()}::timestamptz) and exists(select 1 from identity_memberships m where m.workspace_id=j.workspace_id and m.user_id=j.actor_id) order by j.available_at,j.created_at,j.id limit ${limit}`,
  );
  return databaseIds(result);
}

export async function executeConfiguredOutboundJobs(
  capability: ServiceCapability,
  maxJobs: 1 | 2,
  database: AppDb = getDb(),
) {
  assertServiceCapability(capability, "creative.jobs.run");
  const runtime = createOutboundRuntime();
  const workerIdentity = createBillingIdentityRuntime().consumer;
  const workerBilling = createOutboundWorkerBillingPort(
    workerIdentity,
    capability,
  );
  const configuration = outboundConfiguration();
  if (!configuration.reviewEnabled)
    throw new IdentityError(
      "PROVIDER_UNAVAILABLE",
      "Outbound reviewer is not configured.",
    );
  const providers = createOutboundOpenAIProvider({
    apiKey: process.env.OPENAI_API_KEY ?? "",
    generationModel:
      configuration.generationModel || configuration.reviewerModel,
    reviewerModel: configuration.reviewerModel,
  });
  const jobs = outboundJobRepository();
  return runOutboundJobs(
    {
      ...runtime,
      billing: workerBilling,
      generationProvider: providers.generator,
      semanticReviewer: providers.reviewer,
      jobs,
      discoverRunnableIds: (limit, now) =>
        discoverAuthorizedOutboundJobs(database, capability, limit, now),
      transactions: {
        serviceMutation: async <T>(
          jobId: string,
          run: (
            tx: AppTx,
            scope: { workspaceId: string; actorId: string },
          ) => Promise<T>,
        ) =>
          database.transaction(async (tx) => {
            assertServiceCapability(capability, "creative.jobs.run");
            const [job] = await tx
              .select({
                workspaceId: outboundJobs.workspaceId,
                initiatorUserId: outboundJobs.actorId,
              })
              .from(outboundJobs)
              .where(eq(outboundJobs.id, jobId))
              .limit(1);
            if (!job) throw notFound();
            const authorized = await requireServiceWorkspaceInTransaction(
              tx,
              capability,
              job,
              "member",
            );
            return run(tx, {
              workspaceId: authorized.workspaceId,
              actorId: authorized.initiatorUserId,
            });
          }),
      },
    },
    maxJobs,
  );
}
