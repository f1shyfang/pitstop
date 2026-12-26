import { sql } from "drizzle-orm";
import { z } from "zod";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type {
  PilotIntelligenceCapacityEvidence,
  PilotOwnerPreparationInput,
  PilotOwnerPreparationResult,
  PilotPreparedOwnerCapacity,
  PilotPreparedOwnerCapacityView,
  PilotSealedOwnerCapacityProof,
} from "@/modules/billing/application/pilot-ports";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import {
  createAudienceOpportunityService,
  type OpportunityReadiness,
  type OpportunityReference,
} from "../application/audience-opportunities";
import { canonicalAudienceRows } from "../application/audience-set";
import {
  addPreparedCompetitor,
  type CompetitorInput,
  requestDigest,
} from "../application/commands";
import { executeIdempotently } from "../application/idempotency";
import {
  parseInsightHistoryQuery,
  readInsightHistory,
} from "../application/insight-history";
import {
  parseManualHistoryQuery,
  readManualEvidenceHistory,
} from "../application/manual-evidence-history";
import {
  competitorCommandSchema,
  reviewedCompetitorVersions,
} from "../application/pilot-research-plan";
import type { TrustedWorkspace } from "../application/ports";
import {
  canonicalScope,
  type IntelligenceBillingPort,
  type ResearchCommand,
  type ResearchType,
  validateResearchCommand,
} from "../application/research";
import { IntelligenceError } from "../domain/errors";
import { createOpportunityRepository } from "../infrastructure/audience-opportunity-repository";
import type {
  AppTxExecutor,
  IntelligenceRepository,
} from "../infrastructure/drizzle-repository";
import { failure, strictJson, success, toFailure } from "./http";

export type IntelligenceActor = {
  userId: string;
  clerkUserId: string;
  sessionId: string;
};
export type PilotOwnerTransactionResult<T> =
  | Readonly<{ kind: "pilot-owner-result-v1"; state: "completed"; value: T }>
  | Readonly<{
      kind: "pilot-owner-result-v1";
      state: "denied";
      reason: "scrubbed";
    }>;
export type IntelligencePilotOwnerWorkflowPorts = Readonly<{
  prepare(
    input: PilotOwnerPreparationInput,
  ): Promise<PilotOwnerPreparationResult>;
  inspect(prepared: PilotPreparedOwnerCapacity): PilotPreparedOwnerCapacityView;
  readEvidence(
    prepared: PilotPreparedOwnerCapacityView,
  ): Promise<PilotIntelligenceCapacityEvidence>;
  verify(
    prepared: PilotPreparedOwnerCapacity,
    evidence: PilotIntelligenceCapacityEvidence,
    actualAuditId: string,
  ): Promise<PilotSealedOwnerCapacityProof>;
  commit(
    prepared: PilotPreparedOwnerCapacity,
    proof: PilotSealedOwnerCapacityProof,
  ): Promise<Readonly<{ state: "captured" }>>;
  release(
    prepared: PilotPreparedOwnerCapacity,
    proof: PilotSealedOwnerCapacityProof,
  ): Promise<Readonly<{ state: "released" }>>;
}>;
export interface IntelligencePilotSourceRuntime {
  capabilities(): Record<
    "customer_sources" | "trend_sources",
    {
      available: boolean;
      unavailableReasons: string[];
    }
  >;
  admit(
    tx: AppTxExecutor,
    current: WorkspaceContext,
    command: ResearchCommand,
    requestKey: string,
  ): Promise<unknown>;
  requestCancellation(
    tx: AppTxExecutor,
    current: WorkspaceContext,
    jobId: string,
  ): Promise<unknown | null>;
}
export interface IntelligencePilotCompetitorRuntime
  extends Omit<IntelligencePilotSourceRuntime, "capabilities"> {
  capabilities(): { available: boolean; unavailableReasons: string[] };
}
export interface IntelligenceRuntime {
  requireActor(request: Request): Promise<IntelligenceActor>;
  withWorkspace<T>(
    actor: IntelligenceActor,
    workspaceId: string,
    required: "member" | "owner",
    run: (
      context: TrustedWorkspace,
      tx: AppTxExecutor,
      current?: WorkspaceContext,
    ) => Promise<T>,
  ): Promise<T>;
  withPilotOwnerCapacity?<T>(
    tx: AppTxExecutor,
    current: WorkspaceContext,
    run: (ports: IntelligencePilotOwnerWorkflowPorts) => Promise<T>,
  ): Promise<T>;
  guardMutation(request: Request): void;
  /** Unbound until a genuine Planning consumer is composed. */
  opportunityReadiness?: OpportunityReadiness;
  repository: IntelligenceRepository;
  pilotSources?: IntelligencePilotSourceRuntime;
  pilotCompetitors?: IntelligencePilotCompetitorRuntime;
  /** Null until the shared Billing service defines research reservation semantics. */
  billing?: IntelligenceBillingPort | null;
  researchConfigRevision?(type: ResearchType): string;
  idempotencySecret?: string;
  config: {
    metaReady: boolean;
    tavilyReady: boolean;
    analysisReady: boolean;
    workerReady: boolean;
    billingReady: boolean;
    privacyReady: boolean;
    maxCompetitors: number;
  };
  queueJob(
    tx: AppTxExecutor,
    input: {
      id: string;
      workspaceId: string;
      requestedBy: string;
      type: ResearchType;
      provider: string;
      configRevision: string;
      scopeHash: string;
      snapshots: Array<{ id: string; version: number }>;
      generation: number;
      reservationId: string;
      query?: string;
    },
  ): Promise<{ id: string; state: string; deduplicated: boolean }>;
  appendAudit(
    tx: AppTxExecutor,
    event: {
      workspaceId: string;
      actorUserId: string;
      action: string;
      targetType: string;
      targetId: string;
      outcome: string;
    },
  ): Promise<void>;
  appendAuditReturningId?(
    tx: AppTxExecutor,
    event: {
      workspaceId: string;
      actorUserId: string;
      action: string;
      targetType: string;
      targetId: string;
      outcome: string;
    },
  ): Promise<string>;
}

const competitorInput = z
  .object({
    name: z.string().trim().min(1).max(160),
    website: z.string().max(2048).nullable().optional(),
    description: z.string().max(4000).optional(),
    metaPageId: z
      .string()
      .regex(/^\d{1,32}$/u)
      .nullable()
      .optional(),
  })
  .strict();
const patchInput = competitorInput
  .partial()
  .extend({ expectedVersion: z.number().int().positive() })
  .strict();
const audienceInput = z
  .object({
    expectedSetVersion: z.number().int().positive(),
    items: z
      .array(
        z
          .object({
            id: z.string().uuid().optional(),
            clientRowKey: z.string().min(1).max(128).optional(),
            name: z.string().trim().min(1).max(160),
            description: z.string().max(4000).optional(),
          })
          .strict(),
      )
      .max(50),
  })
  .strict();
const opportunityInput = z
  .object({
    audienceId: z.string().uuid(),
    expectedAudienceVersion: z.number().int().positive(),
    insightId: z.string().uuid(),
    expectedInsightVersion: z.number().int().positive(),
  })
  .strict();
const opportunityPatch = z.discriminatedUnion("action", [
  opportunityInput
    .extend({
      action: z.literal("revalidate"),
      expectedVersion: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      action: z.literal("archive"),
      expectedVersion: z.number().int().positive(),
    })
    .strict(),
]);
const observedBoundary = z.iso
  .datetime()
  .regex(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/)
  .refine((value) => !value.startsWith("0000-"))
  .nullish();
// Validate before trimming. Preserve normal line breaks and tabs, but reject
// other controls and unpaired surrogates that cannot round-trip through storage.
const manualText = z
  .string()
  .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value.replace(/[\t\r\n]/gu, "")));
const observationText = manualText.trim().min(1).max(2000).nullish();
const period = {
  windowStart: observedBoundary,
  windowEnd: observedBoundary,
  limitations: observationText,
};
const evidenceContent = z.strictObject({
  excerpt: manualText.trim().min(1).max(10_000),
  referenceUrl: z
    .string()
    .max(2048)
    .refine((value) => !/[\p{Cc}\p{Cs}]/u.test(value))
    .nullish(),
  observedAt: z
    .string()
    .datetime()
    .refine((value) => !value.startsWith("0000-"))
    .nullish(),
  ...period,
});
const evidenceInput = evidenceContent.extend({
  kind: z.enum(["manual_customer", "trend_source"]).optional(),
  sourceClass: z.enum(["manual_review", "manual_observation"]).optional(),
});
const evidencePatch = evidenceContent.extend({
  expectedVersion: z.number().int().positive(),
});
const hypothesisDetails = {
  ...period,
  method: observationText,
  sampleCount: z.number().int().min(1).max(1_000_000).nullish(),
};
const insightSource = z
  .object({
    evidenceId: z.string().uuid(),
    revision: z.number().int().positive(),
  })
  .strict();
const insightInput = z
  .object({
    kind: z.enum(["customer", "trend"]),
    title: manualText.trim().min(1).max(200),
    body: manualText.trim().min(1).max(10_000),
    sources: z.array(insightSource).min(1).max(100),
    ...hypothesisDetails,
  })
  .strict();
const insightPatch = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("accept"),
      expectedVersion: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      action: z.literal("archive"),
      expectedVersion: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      action: z.literal("edit"),
      expectedVersion: z.number().int().positive(),
      title: manualText.trim().min(1).max(200),
      body: manualText.trim().min(1).max(10_000),
      sources: z.array(insightSource).min(1).max(100),
      ...hypothesisDetails,
    })
    .strict(),
]);
const researchInput = z
  .object({
    type: z.enum([
      "competitor_ads",
      "customer_sources",
      "trend_sources",
      "customer_analysis",
      "trends",
    ]),
    competitorIds: z.array(z.string().uuid()).max(10).optional(),
    expectedVersions: reviewedCompetitorVersions.optional(),
    query: z.string().trim().min(3).max(500).optional(),
  })
  .strict()
  .refine(
    (value) =>
      value.expectedVersions === undefined ||
      competitorCommandSchema.safeParse(value).success,
  );

function radarContinuation(request: Request) {
  const params = new URL(request.url).searchParams;
  if (!params.size || (params.size === 1 && params.get("page") === "1")) return;
  const jobId = params.get("jobId"),
    page = params.get("page");
  if (
    params.size !== 2 ||
    !jobId ||
    !z.uuid().safeParse(jobId).success ||
    !page ||
    !/^(?:[1-9]|10)$/u.test(page)
  )
    throw new IntelligenceError("validation", "invalid_radar_page");
  return { jobId: jobId.toLowerCase(), page: Number(page) };
}

function requestId(request: Request) {
  return (
    request.headers.get("x-request-id")?.slice(0, 128) || crypto.randomUUID()
  );
}
function idempotencyKey(request: Request) {
  const key = request.headers.get("idempotency-key");
  if (!key)
    throw new IntelligenceError("validation", "idempotency_key_required");
  return key;
}

function isPilotOwnerDenied(
  value: unknown,
): value is Extract<PilotOwnerTransactionResult<never>, { state: "denied" }> {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as { kind?: unknown }).kind === "pilot-owner-result-v1" &&
      (value as { state?: unknown }).state === "denied" &&
      (value as { reason?: unknown }).reason === "scrubbed",
  );
}

function isPilotOwnerCompleted<T>(
  value: unknown,
): value is Extract<PilotOwnerTransactionResult<T>, { state: "completed" }> {
  return Boolean(
    value &&
      typeof value === "object" &&
      (value as { kind?: unknown }).kind === "pilot-owner-result-v1" &&
      (value as { state?: unknown }).state === "completed" &&
      Object.hasOwn(value, "value"),
  );
}

async function authenticated<T>(
  runtime: IntelligenceRuntime | null,
  request: Request,
  workspaceId: string,
  required: "member" | "owner",
  work: (
    context: TrustedWorkspace,
    tx: AppTxExecutor,
    actor: IntelligenceActor,
    current?: WorkspaceContext,
  ) => Promise<T>,
  status = 200,
) {
  const rid = requestId(request);
  if (!runtime)
    return failure(
      "PROVIDER_UNAVAILABLE",
      "Intelligence workspace access is not configured.",
      rid,
      503,
    );
  try {
    if (request.method !== "GET") runtime.guardMutation(request);
    const actor = await runtime.requireActor(request);
    const data = await runtime.withWorkspace(
      actor,
      workspaceId,
      required,
      (context, tx, current) => work(context, tx, actor, current),
    );
    if (isPilotOwnerDenied(data))
      throw new IntelligenceError("conflict", "idempotency_receipt_redacted");
    return success(
      isPilotOwnerCompleted(data) ? data.value : data,
      rid,
      status,
    );
  } catch (error) {
    return toFailure(error, rid);
  }
}

export function createIntelligenceHandlers(
  runtime: IntelligenceRuntime | null,
) {
  const repo = runtime?.repository;
  return {
    async opportunities(
      request: Request,
      workspaceId: string,
      opportunityId?: string,
    ) {
      if (
        request.method !== "GET" &&
        request.method !== "POST" &&
        request.method !== "PATCH"
      )
        return failure("NOT_FOUND", "Not found.", requestId(request), 404);
      let input:
        | z.infer<typeof opportunityInput>
        | z.infer<typeof opportunityPatch>
        | undefined;
      if (request.method !== "GET") {
        try {
          input =
            request.method === "POST"
              ? await strictJson(request, opportunityInput)
              : await strictJson(request, opportunityPatch);
        } catch (error) {
          return toFailure(error, requestId(request));
        }
      }
      return authenticated(
        runtime,
        request,
        workspaceId,
        request.method === "GET" ? "member" : "owner",
        async (ctx, tx, actor, current) => {
          if (!repo || !runtime || !current)
            throw new IntelligenceError(
              "unavailable",
              "intelligence_composition_incomplete",
            );
          const opportunities = createAudienceOpportunityService(
            createOpportunityRepository(repo),
            runtime.opportunityReadiness,
          );
          if (request.method === "GET")
            return opportunityId
              ? opportunities.read(tx, current, opportunityId)
              : opportunities.list(tx, current);
          if (!runtime.idempotencySecret || !input)
            throw new IntelligenceError(
              "unavailable",
              "intelligence_composition_incomplete",
            );
          if (request.method === "PATCH" && !opportunityId)
            throw new IntelligenceError("not_found");
          await repo.lockWorkspace(ctx.workspaceId, tx);
          const body = input;
          const action = "action" in body ? body.action : "create";
          return executeIdempotently({
            store: createReceiptStore(repo, tx),
            key: {
              workspaceId: ctx.workspaceId,
              actorId: actor.userId,
              operation: `opportunity.${action}`,
              key: idempotencyKey(request),
            },
            body: { opportunityId: opportunityId ?? null, ...body },
            digestKey: runtime.idempotencySecret,
            execute: async (innerTx) => {
              let result: OpportunityReference;
              if (!("action" in body))
                result = await opportunities.linkAudienceOpportunity(
                  innerTx,
                  current,
                  body,
                );
              else {
                if (!opportunityId) throw new IntelligenceError("not_found");
                result =
                  body.action === "archive"
                    ? await opportunities.archiveAudienceOpportunity(
                        innerTx,
                        current,
                        {
                          opportunityId,
                          expectedVersion: body.expectedVersion,
                        },
                      )
                    : await opportunities.revalidateAudienceOpportunity(
                        innerTx,
                        current,
                        { ...body, opportunityId },
                      );
              }
              const outcome =
                action === "create"
                  ? "created"
                  : action === "archive"
                    ? "archived"
                    : "updated";
              await runtime.appendAudit(innerTx, {
                workspaceId: ctx.workspaceId,
                actorUserId: actor.userId,
                action: `opportunity.${outcome}`,
                targetType: "audience_opportunity",
                targetId: result.id,
                outcome,
              });
              const sources =
                action === "archive"
                  ? []
                  : (
                      await repo.raw(
                        innerTx,
                        sql`SELECT evidence_id FROM intelligence_insight_sources WHERE workspace_id=${ctx.workspaceId}::uuid AND insight_id=${result.insightId}::uuid`,
                      )
                    ).map((source) => String(source.evidence_id));
              return {
                result,
                receiptMetadata: {
                  id: result.id,
                  version: result.version,
                  outcome,
                },
                receiptSources: sources,
              };
            },
            saveSources: (innerTx, key, sources) =>
              repo.saveReceiptSources(innerTx, key, sources),
            replay: (innerTx, metadata) =>
              opportunities.read(innerTx, current, String(metadata.id)),
          });
        },
        request.method === "POST" ? 201 : 200,
      );
    },
    async capabilities(request: Request, workspaceId: string) {
      return authenticated(
        runtime,
        request,
        workspaceId,
        "member",
        async () => ({
          competitors: { available: true },
          audiences: { available: true },
          evidence: { available: true },
          insights: {
            available: true,
            synthesisAvailable: runtime?.config.analysisReady ?? false,
          },
          research: {
            sourceDiscovery: runtime?.pilotSources?.capabilities() ?? {
              customer_sources: {
                available: false,
                unavailableReasons: ["pilot_research_unavailable"],
              },
              trend_sources: {
                available: false,
                unavailableReasons: ["pilot_research_unavailable"],
              },
            },
            competitorAds: runtime?.pilotCompetitors?.capabilities() ?? {
              available: false,
              unavailableReasons: ["pilot_research_unavailable"],
            },
            privateClaimSharing: false,
            manualTrends: true,
            meta: runtime?.config.metaReady ?? false,
            tavily: runtime?.config.tavilyReady ?? false,
            analysis: runtime?.config.analysisReady ?? false,
            durableWorker: runtime?.config.workerReady ?? false,
            billing: runtime?.config.billingReady ?? false,
            privacy: runtime?.config.privacyReady ?? false,
            unavailableReasons: [
              ...(!runtime?.config.metaReady
                ? ["meta_research_not_configured"]
                : []),
              ...(!runtime?.config.tavilyReady
                ? ["tavily_not_configured"]
                : []),
              ...(!runtime?.config.analysisReady
                ? ["analysis_provider_not_configured"]
                : []),
              ...(!runtime?.config.workerReady
                ? ["durable_worker_not_configured"]
                : []),
              ...(!runtime?.config.billingReady
                ? ["billing_adapter_not_configured"]
                : []),
            ],
          },
        }),
      );
    },
    async radar(request: Request, workspaceId: string) {
      return authenticated(
        runtime,
        request,
        workspaceId,
        "member",
        async (ctx, tx) =>
          repo
            ? repo.radarSnapshot(
                tx,
                ctx.workspaceId,
                runtime?.pilotCompetitors
                  ? runtime.pilotCompetitors.capabilities().available
                  : Boolean(
                      runtime?.config.metaReady &&
                        runtime.config.billingReady &&
                        runtime.config.workerReady,
                    ),
                radarContinuation(request),
              )
            : null,
      );
    },
    async research(request: Request, workspaceId: string, jobId?: string) {
      if (request.method === "GET")
        return authenticated(
          runtime,
          request,
          workspaceId,
          "member",
          async (ctx, tx) => {
            if (!repo)
              throw new IntelligenceError(
                "unavailable",
                "intelligence_composition_incomplete",
              );
            if (!jobId) return repo.listResearchJobs(tx, ctx.workspaceId);
            if (!z.uuid().safeParse(jobId).success)
              throw new IntelligenceError("validation", "invalid_research_job");
            return repo.readResearchJob(tx, ctx.workspaceId, jobId);
          },
        );
      if (request.method === "POST" && jobId) {
        try {
          await strictJson(
            request,
            z.object({ action: z.literal("cancel") }).strict(),
          );
        } catch (error) {
          return toFailure(error, requestId(request));
        }
        return authenticated(
          runtime,
          request,
          workspaceId,
          "owner",
          async (ctx, tx, actor, current) => {
            if (!repo || !runtime)
              throw new IntelligenceError(
                "unavailable",
                "intelligence_composition_incomplete",
              );
            if (!z.uuid().safeParse(jobId).success)
              throw new IntelligenceError("validation", "invalid_research_job");
            const key = idempotencyKey(request);
            const pilot = runtime.pilotCompetitors ?? runtime.pilotSources;
            if (pilot && current) {
              if (!/^[\x21-\x7e]{16,128}$/u.test(key))
                throw new IntelligenceError(
                  "validation",
                  "invalid_idempotency_key",
                );
              const result = await pilot.requestCancellation(
                tx,
                current,
                jobId,
              );
              if (result !== null) return result;
            }
            if (!runtime.idempotencySecret)
              throw new IntelligenceError(
                "unavailable",
                "idempotency_digest_key_unavailable",
              );
            return executeIdempotently({
              store: createReceiptStore(repo, tx),
              key: {
                workspaceId: ctx.workspaceId,
                actorId: actor.userId,
                operation: "research.cancel",
                key,
              },
              body: { jobId, action: "cancel" },
              digestKey: runtime.idempotencySecret,
              execute: async (innerTx) => {
                const result = await repo.cancelResearchJob(
                  innerTx,
                  ctx.workspaceId,
                  jobId,
                );
                if (result.state === "cancelled")
                  await runtime.appendAudit(innerTx, {
                    workspaceId: ctx.workspaceId,
                    actorUserId: actor.userId,
                    action: "research.cancelled",
                    targetType: "research_job",
                    targetId: jobId,
                    outcome: "cancelled",
                  });
                return {
                  result,
                  receiptMetadata: { id: jobId, outcome: "cancelled" },
                };
              },
              saveSources: async (innerTx, receiptKey, sources) =>
                repo.saveReceiptSources(innerTx, receiptKey, sources),
              replay: async (innerTx) =>
                repo.researchStatus(innerTx, ctx.workspaceId, jobId),
            });
          },
        );
      }
      if (request.method !== "POST" || jobId)
        return failure("NOT_FOUND", "Not found.", requestId(request), 404);
      let command: z.infer<typeof researchInput>;
      try {
        command = await strictJson(request, researchInput);
      } catch (error) {
        return toFailure(error, requestId(request));
      }
      return authenticated(
        runtime,
        request,
        workspaceId,
        "owner",
        async (ctx, tx, actor, current) => {
          if (!repo || !runtime)
            throw new IntelligenceError(
              "unavailable",
              "intelligence_composition_incomplete",
            );
          if (command.expectedVersions && !runtime.pilotCompetitors)
            throw new IntelligenceError(
              "unavailable",
              "research_admission_unavailable",
            );
          if (runtime.pilotCompetitors && command.type === "competitor_ads") {
            if (!current)
              throw new IntelligenceError(
                "unavailable",
                "pilot_owner_unavailable",
              );
            return runtime.pilotCompetitors.admit(
              tx,
              current,
              command,
              idempotencyKey(request),
            );
          }
          if (
            runtime.pilotSources &&
            (command.type === "customer_sources" ||
              command.type === "trend_sources")
          ) {
            if (!current)
              throw new IntelligenceError(
                "unavailable",
                "pilot_owner_unavailable",
              );
            return runtime.pilotSources.admit(
              tx,
              current,
              command,
              idempotencyKey(request),
            );
          }
          if (!runtime.idempotencySecret)
            throw new IntelligenceError(
              "unavailable",
              "idempotency_digest_key_unavailable",
            );
          const key = idempotencyKey(request);
          return executeIdempotently({
            store: createReceiptStore(repo, tx),
            key: {
              workspaceId: ctx.workspaceId,
              actorId: actor.userId,
              operation: "research.create",
              key,
            },
            body: command,
            digestKey: runtime.idempotencySecret,
            execute: async (innerTx) => {
              validateResearchCommand(command, {
                ...runtime.config,
                maxCompetitors: runtime.config.maxCompetitors,
              });
              if (!runtime.config.billingReady || !runtime.billing)
                throw new IntelligenceError(
                  "unavailable",
                  "billing_adapter_not_configured",
                );
              let snapshots: Array<{ id: string; version: number }> = [];
              if (command.type === "competitor_ads")
                snapshots = await repo.researchCompetitorInputs(
                  innerTx,
                  ctx.workspaceId,
                  command.competitorIds ?? [],
                );
              const scopeHash = canonicalScope(
                command.type,
                snapshots,
                command.query,
              );
              const generation = await repo.currentGeneration(
                innerTx,
                ctx.workspaceId,
              );
              const jobId = crypto.randomUUID();
              const configRevision =
                runtime.researchConfigRevision?.(command.type) ?? "1";
              const provider =
                command.type === "competitor_ads"
                  ? "meta_ad_library"
                  : command.type.endsWith("sources")
                    ? "tavily"
                    : "analysis";
              const existing = await repo.reusableActiveResearchJob(innerTx, {
                workspaceId: ctx.workspaceId,
                type: command.type,
                scopeHash,
                snapshots,
                generation,
                configRevision,
                query: command.query,
              });
              if (existing)
                return {
                  result: {
                    id: existing.id,
                    state: existing.state,
                    deduplicated: true,
                  },
                  receiptMetadata: { id: existing.id, outcome: "queued" },
                };
              await repo.requireContentAvailable(innerTx, ctx.workspaceId);
              const reservation = await runtime.billing?.reserve(innerTx, {
                jobId,
                workspaceId: ctx.workspaceId,
                actorId: actor.userId,
                provider,
                purpose: command.type,
              });
              if (!reservation)
                throw new IntelligenceError(
                  "unavailable",
                  "billing_reservation_unavailable",
                );
              if (!reservation.billable)
                throw new IntelligenceError(
                  "unavailable",
                  "nonbillable_research_not_supported",
                );
              const queued = await runtime.queueJob(innerTx, {
                id: jobId,
                workspaceId: ctx.workspaceId,
                requestedBy: actor.userId,
                type: command.type,
                provider:
                  command.type === "competitor_ads"
                    ? "meta_ad_library"
                    : command.type.endsWith("sources")
                      ? "tavily"
                      : "analysis",
                configRevision,
                scopeHash,
                snapshots,
                generation,
                reservationId: reservation.reservationId,
                query: command.query,
              });
              if (!queued.deduplicated)
                await runtime.appendAudit(innerTx, {
                  workspaceId: ctx.workspaceId,
                  actorUserId: actor.userId,
                  action: "research.queued",
                  targetType: "research_job",
                  targetId: queued.id,
                  outcome: "queued",
                });
              return {
                result: queued,
                receiptMetadata: { id: queued.id, outcome: "queued" },
              };
            },
            saveSources: async (innerTx, receiptKey, sources) =>
              repo.saveReceiptSources(innerTx, receiptKey, sources),
            replay: async (innerTx, metadata) =>
              repo.researchStatus(
                innerTx,
                ctx.workspaceId,
                String(metadata.id),
              ),
          });
        },
        202,
      );
    },
    async listCompetitors(request: Request, workspaceId: string) {
      return authenticated(
        runtime,
        request,
        workspaceId,
        "member",
        async (ctx, tx) => {
          await repo?.lockWorkspace(ctx.workspaceId, tx);
          return repo ? repo.listCompetitors(ctx.workspaceId, tx) : [];
        },
      );
    },
    async createCompetitor(request: Request, workspaceId: string) {
      let input: CompetitorInput;
      try {
        input = await strictJson(request, competitorInput);
      } catch (error) {
        return toFailure(error, requestId(request));
      }
      return authenticated(
        runtime,
        request,
        workspaceId,
        "owner",
        async (ctx, tx, actor, current) => {
          if (
            !repo ||
            !runtime?.idempotencySecret ||
            !runtime.withPilotOwnerCapacity ||
            !runtime.appendAuditReturningId ||
            !current
          )
            throw new IntelligenceError(
              "unavailable",
              "pilot_owner_binding_unavailable",
            );
          const ownerCapacity = runtime.withPilotOwnerCapacity;
          const appendAuditReturningId = runtime.appendAuditReturningId;
          const key = idempotencyKey(request);
          if (!/^[\x21-\x7e]{16,128}$/u.test(key))
            throw new IntelligenceError(
              "validation",
              "invalid_idempotency_key",
            );
          const digest = requestDigest(input, runtime.idempotencySecret);
          const operation = "intelligence.competitor.create" as const;
          const canonicalIntent = canonicalJson({
            protocol: "intelligence-pilot-owner-v1",
            domainOperation: operation,
            requestDigest: digest,
          });
          return ownerCapacity(tx, current, async (ports) => {
            const preparation = await ports.prepare({
              domainOperation: operation,
              requestKey: key,
              canonicalIntent,
            });
            if (
              preparation.state === "blocked" &&
              preparation.reason === "scrubbed"
            )
              return {
                kind: "pilot-owner-result-v1",
                state: "denied",
                reason: "scrubbed",
              } satisfies PilotOwnerTransactionResult<never>;
            if (preparation.state === "blocked")
              throw new IntelligenceError(
                "unavailable",
                "competitor_capacity_exhausted",
              );
            if (preparation.state === "conflict")
              throw new IntelligenceError("conflict", "idempotency_key_reused");
            if (preparation.state === "replay") {
              const retained = await repo.getRetainedPilotCompetitor(
                tx,
                ctx.workspaceId,
                preparation.resourceId,
              );
              return {
                kind: "pilot-owner-result-v1",
                state: "completed",
                value: retained,
              } satisfies PilotOwnerTransactionResult<typeof retained>;
            }
            const prepared = preparation.prepared;
            const view = ports.inspect(prepared);
            const row = await addPreparedCompetitor(
              repoTransaction(repo, tx),
              ctx,
              input,
              view.resourceId,
            );
            const actualAuditId = await appendAuditReturningId(tx, {
              workspaceId: ctx.workspaceId,
              actorUserId: actor.userId,
              action: "competitor.created",
              targetType: "competitor",
              targetId: row.id,
              outcome: "created",
            });
            await repo.saveReceipt(tx, {
              workspaceId: ctx.workspaceId,
              actorId: actor.userId,
              operation: "competitor.create",
              key,
              digest,
              state: "committed",
              result: { id: row.id, version: row.version, outcome: "created" },
              expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
            });
            const evidence = await ports.readEvidence(view);
            const proof = await ports.verify(prepared, evidence, actualAuditId);
            await ports.commit(prepared, proof);
            return {
              kind: "pilot-owner-result-v1",
              state: "completed",
              value: row,
            } satisfies PilotOwnerTransactionResult<typeof row>;
          });
        },
        201,
      );
    },
    async updateCompetitor(
      request: Request,
      workspaceId: string,
      competitorId: string,
    ) {
      let input: z.infer<typeof patchInput>;
      try {
        input = await strictJson(request, patchInput);
      } catch (error) {
        return toFailure(error, requestId(request));
      }
      return authenticated(
        runtime,
        request,
        workspaceId,
        "owner",
        async (ctx, tx, actor) => {
          if (!repo || !runtime?.idempotencySecret)
            throw new IntelligenceError(
              "unavailable",
              "intelligence_composition_incomplete",
            );
          const key = idempotencyKey(request);
          const { expectedVersion, ...patch } = input;
          const receiptStore = createReceiptStore(repo, tx);
          return executeIdempotently({
            store: receiptStore,
            key: {
              workspaceId: ctx.workspaceId,
              actorId: actor.userId,
              operation: "competitor.update",
              key,
            },
            body: { competitorId, ...input },
            digestKey: runtime.idempotencySecret,
            execute: async (innerTx) => {
              const {
                cancelledResearchJobIds = [],
                cancellationRequestedJobIds = [],
                ...result
              } = await repo.patchCompetitor(
                innerTx,
                ctx.workspaceId,
                competitorId,
                expectedVersion,
                patch,
              );
              for (const jobId of cancelledResearchJobIds)
                await runtime.appendAudit(innerTx, {
                  workspaceId: ctx.workspaceId,
                  actorUserId: actor.userId,
                  action: "research.cancelled",
                  targetType: "research_job",
                  targetId: jobId,
                  outcome: "cancelled",
                });
              for (const jobId of cancellationRequestedJobIds)
                await runtime.appendAudit(innerTx, {
                  workspaceId: ctx.workspaceId,
                  actorUserId: actor.userId,
                  action: "research.cancel_requested",
                  targetType: "research_job",
                  targetId: jobId,
                  outcome: "requested",
                });
              await runtime.appendAudit(innerTx, {
                workspaceId: ctx.workspaceId,
                actorUserId: actor.userId,
                action: "competitor.updated",
                targetType: "competitor",
                targetId: competitorId,
                outcome: "updated",
              });
              return {
                result,
                receiptMetadata: {
                  id: competitorId,
                  version: expectedVersion + 1,
                  outcome: "updated",
                },
              };
            },
            saveSources: async (innerTx, receiptKey, sources) =>
              repo.saveReceiptSources(innerTx, receiptKey, sources),
            replay: async (innerTx, metadata) =>
              repo.getCompetitor(innerTx, ctx.workspaceId, String(metadata.id)),
          });
        },
      );
    },
    async archiveCompetitor(
      request: Request,
      workspaceId: string,
      competitorId: string,
    ) {
      let body: { expectedVersion: number };
      try {
        body = await strictJson(
          request,
          z
            .object({
              expectedVersion: z.number().int().positive().max(2_147_483_647),
            })
            .strict(),
        );
      } catch (error) {
        return toFailure(error, requestId(request));
      }
      return authenticated(
        runtime,
        request,
        workspaceId,
        "owner",
        async (ctx, tx, actor, current) => {
          if (
            !repo ||
            !runtime?.idempotencySecret ||
            !runtime.withPilotOwnerCapacity ||
            !runtime.appendAuditReturningId ||
            !current
          )
            throw new IntelligenceError(
              "unavailable",
              "pilot_owner_binding_unavailable",
            );
          const ownerCapacity = runtime.withPilotOwnerCapacity;
          const appendAuditReturningId = runtime.appendAuditReturningId;
          const key = idempotencyKey(request);
          if (!/^[\x21-\x7e]{16,128}$/u.test(key))
            throw new IntelligenceError(
              "validation",
              "invalid_idempotency_key",
            );
          const archiveVersion = body.expectedVersion + 1;
          if (archiveVersion > 2_147_483_647)
            throw new IntelligenceError("conflict", "version_conflict");
          const receiptBody = { competitorId, ...body };
          const digest = requestDigest(receiptBody, runtime.idempotencySecret);
          const operation = "intelligence.competitor.archive" as const;
          const canonicalIntent = canonicalJson({
            protocol: "intelligence-pilot-owner-v1",
            domainOperation: operation,
            requestDigest: digest,
            resourceId: competitorId,
            expectedResourceVersion: body.expectedVersion,
          });
          return ownerCapacity(tx, current, async (ports) => {
            const preparation = await ports.prepare({
              domainOperation: operation,
              requestKey: key,
              canonicalIntent,
            });
            if (
              preparation.state === "blocked" &&
              preparation.reason === "scrubbed"
            )
              return {
                kind: "pilot-owner-result-v1",
                state: "denied",
                reason: "scrubbed",
              } satisfies PilotOwnerTransactionResult<never>;
            if (preparation.state === "blocked")
              throw new IntelligenceError(
                "unavailable",
                "competitor_capacity_unavailable",
              );
            if (preparation.state === "conflict")
              throw new IntelligenceError("conflict", "idempotency_key_reused");
            if (preparation.state === "replay") {
              const retained = await repo.getRetainedPilotCompetitor(
                tx,
                ctx.workspaceId,
                preparation.resourceId,
              );
              return {
                kind: "pilot-owner-result-v1",
                state: "completed",
                value: {
                  id: retained.id,
                  version: retained.version,
                  archived: !retained.archivedAt ? false : true,
                },
              } satisfies PilotOwnerTransactionResult<{
                id: string;
                version: number;
                archived: boolean;
              }>;
            }
            const prepared = preparation.prepared;
            const view = ports.inspect(prepared);
            if (view.resourceId !== competitorId)
              throw new IntelligenceError("conflict", "version_conflict");
            const result = await repo.archiveCompetitor(
              tx,
              ctx.workspaceId,
              competitorId,
              body.expectedVersion,
            );
            for (const jobId of result.cancelledResearchJobIds ?? [])
              await runtime.appendAudit(tx, {
                workspaceId: ctx.workspaceId,
                actorUserId: actor.userId,
                action: "research.cancelled",
                targetType: "research_job",
                targetId: jobId,
                outcome: "cancelled",
              });
            for (const jobId of result.cancellationRequestedJobIds ?? [])
              await runtime.appendAudit(tx, {
                workspaceId: ctx.workspaceId,
                actorUserId: actor.userId,
                action: "research.cancel_requested",
                targetType: "research_job",
                targetId: jobId,
                outcome: "requested",
              });
            const actualAuditId = await appendAuditReturningId(tx, {
              workspaceId: ctx.workspaceId,
              actorUserId: actor.userId,
              action: "competitor.archived",
              targetType: "competitor",
              targetId: competitorId,
              outcome: "archived",
            });
            const response = {
              id: result.id,
              version: result.version,
              archived: true,
            };
            await repo.saveReceipt(tx, {
              workspaceId: ctx.workspaceId,
              actorId: actor.userId,
              operation: "competitor.archive",
              key,
              digest,
              state: "committed",
              result: {
                id: result.id,
                version: result.version,
                outcome: "archived",
              },
              expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
            });
            const evidence = await ports.readEvidence(view);
            const proof = await ports.verify(prepared, evidence, actualAuditId);
            await ports.release(prepared, proof);
            return {
              kind: "pilot-owner-result-v1",
              state: "completed",
              value: response,
            } satisfies PilotOwnerTransactionResult<typeof response>;
          });
        },
      );
    },
    async audiences(request: Request, workspaceId: string) {
      if (request.method === "GET")
        return authenticated(
          runtime,
          request,
          workspaceId,
          "member",
          async (ctx, tx) => {
            await repo?.lockWorkspace(ctx.workspaceId, tx);
            return repo
              ? repo.listAudiences(tx, ctx.workspaceId)
              : { setVersion: 1, items: [] };
          },
        );
      let body: z.infer<typeof audienceInput>;
      try {
        body = await strictJson(request, audienceInput);
      } catch (error) {
        return toFailure(error, requestId(request));
      }
      return authenticated(
        runtime,
        request,
        workspaceId,
        "owner",
        async (ctx, tx, actor) => {
          if (!repo || !runtime?.idempotencySecret)
            throw new IntelligenceError(
              "unavailable",
              "intelligence_composition_incomplete",
            );
          const key = idempotencyKey(request);
          const items = canonicalAudienceRows(body.items);
          const receiptStore = createReceiptStore(repo, tx);
          return executeIdempotently({
            store: receiptStore,
            key: {
              workspaceId: ctx.workspaceId,
              actorId: actor.userId,
              operation: "audiences.replace",
              key,
            },
            body: { ...body, items },
            digestKey: runtime.idempotencySecret,
            execute: async (innerTx) => {
              const saved = await repo.replaceAudiences(
                innerTx,
                ctx.workspaceId,
                body.expectedSetVersion,
                items,
              );
              await runtime.appendAudit(innerTx, {
                workspaceId: ctx.workspaceId,
                actorUserId: actor.userId,
                action: "audience.replaced",
                targetType: "audience_set",
                targetId: ctx.workspaceId,
                outcome: "replaced",
              });
              return {
                result: saved,
                receiptMetadata: {
                  setVersion: saved.setVersion,
                  audiences: saved.items.map(({ id, version }) => ({
                    id,
                    version,
                  })),
                },
              };
            },
            saveSources: async (innerTx, receiptKey, sources) =>
              repo.saveReceiptSources(innerTx, receiptKey, sources),
            replay: async (innerTx) =>
              repo.listAudiences(innerTx, ctx.workspaceId),
          });
        },
      );
    },
    async audience(request: Request, workspaceId: string, audienceId: string) {
      if (request.method !== "GET")
        return failure("NOT_FOUND", "Not found.", requestId(request), 404);
      return authenticated(
        runtime,
        request,
        workspaceId,
        "member",
        async (ctx, tx) => {
          if (!repo)
            throw new IntelligenceError(
              "unavailable",
              "intelligence_composition_incomplete",
            );
          await repo.lockWorkspace(ctx.workspaceId, tx);
          return repo.getAudience(tx, ctx.workspaceId, audienceId);
        },
      );
    },
    async evidence(request: Request, workspaceId: string, evidenceId?: string) {
      if (request.method === "GET")
        return authenticated(
          runtime,
          request,
          workspaceId,
          "member",
          async (ctx, tx, actor) => {
            await repo?.lockWorkspace(ctx.workspaceId, tx);
            const query = parseManualHistoryQuery(
              new URL(request.url).searchParams,
            );
            if (evidenceId && query)
              throw new IntelligenceError(
                "validation",
                "invalid_manual_history",
              );
            if (query) {
              if (!repo)
                throw new IntelligenceError(
                  "unavailable",
                  "intelligence_composition_incomplete",
                );
              return readManualEvidenceHistory({
                workspaceId: ctx.workspaceId,
                actorId: actor.userId,
                secret: runtime?.idempotencySecret,
                query,
                read: (page) =>
                  repo.listManualEvidenceHistory(tx, ctx.workspaceId, page),
              });
            }
            return repo
              ? evidenceId
                ? repo.getEvidence(tx, ctx.workspaceId, evidenceId)
                : repo.listEvidence(tx, ctx.workspaceId)
              : [];
          },
        );
      if (request.method === "POST") {
        let input: z.infer<typeof evidenceInput>;
        try {
          input = await strictJson(request, evidenceInput);
        } catch (error) {
          return toFailure(error, requestId(request));
        }
        return authenticated(
          runtime,
          request,
          workspaceId,
          "owner",
          async (ctx, tx, actor) => {
            if (!repo || !runtime?.idempotencySecret)
              throw new IntelligenceError(
                "unavailable",
                "intelligence_composition_incomplete",
              );
            const key = idempotencyKey(request);
            const receiptStore = createReceiptStore(repo, tx);
            return executeIdempotently({
              store: receiptStore,
              key: {
                workspaceId: ctx.workspaceId,
                actorId: actor.userId,
                operation: "evidence.create",
                key,
              },
              body: input,
              digestKey: runtime.idempotencySecret,
              execute: async (innerTx) => {
                requireManualAuthoringReady(runtime);
                const saved = await repo.createManualEvidence(
                  innerTx,
                  ctx.workspaceId,
                  input,
                );
                await runtime.appendAudit(innerTx, {
                  workspaceId: ctx.workspaceId,
                  actorUserId: actor.userId,
                  action: "evidence.created",
                  targetType: "evidence",
                  targetId: saved.id,
                  outcome: "created",
                });
                return {
                  result: saved,
                  receiptMetadata: {
                    id: saved.id,
                    version: saved.version,
                    outcome: "created",
                  },
                  receiptSources: [saved.id],
                };
              },
              saveSources: async (innerTx, receiptKey, sources) =>
                repo.saveReceiptSources(innerTx, receiptKey, sources),
              replay: async (innerTx, metadata) =>
                repo.getEvidence(innerTx, ctx.workspaceId, String(metadata.id)),
            });
          },
          201,
        );
      }
      if (!evidenceId)
        return failure("NOT_FOUND", "Not found.", requestId(request), 404);
      if (request.method === "PATCH") {
        let input: z.infer<typeof evidencePatch>;
        try {
          input = await strictJson(request, evidencePatch);
        } catch (error) {
          return toFailure(error, requestId(request));
        }
        return authenticated(
          runtime,
          request,
          workspaceId,
          "owner",
          async (ctx, tx, actor) => {
            if (!repo || !runtime?.idempotencySecret)
              throw new IntelligenceError(
                "unavailable",
                "intelligence_composition_incomplete",
              );
            const key = idempotencyKey(request);
            const { expectedVersion, ...content } = input;
            return executeIdempotently({
              store: createReceiptStore(repo, tx),
              key: {
                workspaceId: ctx.workspaceId,
                actorId: actor.userId,
                operation: "evidence.correct",
                key,
              },
              body: { evidenceId, ...input },
              digestKey: runtime.idempotencySecret,
              execute: async (innerTx) => {
                requireManualAuthoringReady(runtime);
                const saved = await repo.correctManualEvidence(
                  innerTx,
                  ctx.workspaceId,
                  evidenceId,
                  expectedVersion,
                  content,
                );
                await runtime.appendAudit(innerTx, {
                  workspaceId: ctx.workspaceId,
                  actorUserId: actor.userId,
                  action: "evidence.corrected",
                  targetType: "evidence",
                  targetId: evidenceId,
                  outcome: "corrected",
                });
                return {
                  result: saved,
                  receiptMetadata: {
                    id: evidenceId,
                    version: saved.version,
                    outcome: "updated",
                  },
                  receiptSources: [evidenceId],
                };
              },
              saveSources: async (innerTx, receiptKey, sources) =>
                repo.saveReceiptSources(innerTx, receiptKey, sources),
              replay: async (innerTx) =>
                repo.getEvidence(innerTx, ctx.workspaceId, evidenceId),
            });
          },
        );
      }
      if (request.method === "DELETE") {
        let body: { expectedVersion: number };
        try {
          body = await strictJson(
            request,
            z.object({ expectedVersion: z.number().int().positive() }).strict(),
          );
        } catch (error) {
          return toFailure(error, requestId(request));
        }
        return authenticated(
          runtime,
          request,
          workspaceId,
          "owner",
          async (ctx, tx, actor) => {
            if (!repo || !runtime?.idempotencySecret)
              throw new IntelligenceError(
                "unavailable",
                "intelligence_composition_incomplete",
              );
            const key = idempotencyKey(request);
            const result = await executeIdempotently({
              store: createReceiptStore(repo, tx),
              key: {
                workspaceId: ctx.workspaceId,
                actorId: actor.userId,
                operation: "evidence.redact",
                key,
              },
              body: { evidenceId, ...body },
              digestKey: runtime.idempotencySecret,
              execute: async (innerTx) => {
                const redacted = await repo.scrubEvidence(
                  innerTx,
                  ctx.workspaceId,
                  evidenceId,
                  body.expectedVersion,
                );
                await runtime.appendAudit(innerTx, {
                  workspaceId: ctx.workspaceId,
                  actorUserId: actor.userId,
                  action: "evidence.redacted",
                  targetType: "evidence",
                  targetId: evidenceId,
                  outcome: "redacted",
                });
                return {
                  result: { id: evidenceId, redacted: true },
                  receiptMetadata: {
                    id: evidenceId,
                    version: redacted.version,
                    outcome: "archived",
                  },
                };
              },
              saveSources: async (innerTx, receiptKey, sources) =>
                repo.saveReceiptSources(innerTx, receiptKey, sources),
              replay: async (_innerTx, metadata) =>
                removalReceipt(evidenceId, metadata),
            });
            const pendingDestinations =
              await repo.pendingEvidenceInvalidationDestinations(
                tx,
                ctx.workspaceId,
                evidenceId,
              );
            return {
              ...result,
              redacted: true,
              localComplete: true,
              pendingDestinations,
            };
          },
        );
      }
      return failure("NOT_FOUND", "Not found.", requestId(request), 404);
    },
    async insights(request: Request, workspaceId: string, insightId?: string) {
      if (request.method === "GET")
        return authenticated(
          runtime,
          request,
          workspaceId,
          "member",
          async (ctx, tx, actor) => {
            await repo?.lockWorkspace(ctx.workspaceId, tx);
            const query = parseInsightHistoryQuery(
              new URL(request.url).searchParams,
            );
            if (insightId && query)
              throw new IntelligenceError(
                "validation",
                "invalid_insight_history",
              );
            if (query) {
              if (!repo)
                throw new IntelligenceError(
                  "unavailable",
                  "intelligence_composition_incomplete",
                );
              return readInsightHistory({
                workspaceId: ctx.workspaceId,
                actorId: actor.userId,
                secret: runtime?.idempotencySecret,
                query,
                read: (page) =>
                  repo.listInsightHistory(tx, ctx.workspaceId, page),
              });
            }
            return repo
              ? insightId
                ? repo.getInsight(tx, ctx.workspaceId, insightId)
                : repo.listInsights(tx, ctx.workspaceId)
              : [];
          },
        );
      if (request.method === "POST") {
        let input: z.infer<typeof insightInput>;
        try {
          input = await strictJson(request, insightInput);
        } catch (error) {
          return toFailure(error, requestId(request));
        }
        return authenticated(
          runtime,
          request,
          workspaceId,
          "owner",
          async (ctx, tx, actor) => {
            if (!repo || !runtime?.idempotencySecret)
              throw new IntelligenceError(
                "unavailable",
                "intelligence_composition_incomplete",
              );
            const key = idempotencyKey(request);
            return executeIdempotently({
              store: createReceiptStore(repo, tx),
              key: {
                workspaceId: ctx.workspaceId,
                actorId: actor.userId,
                operation: "insight.create",
                key,
              },
              body: input,
              digestKey: runtime.idempotencySecret,
              execute: async (innerTx) => {
                requireManualAuthoringReady(runtime);
                const saved = await repo.createManualInsight(
                  innerTx,
                  ctx.workspaceId,
                  input,
                );
                await runtime.appendAudit(innerTx, {
                  workspaceId: ctx.workspaceId,
                  actorUserId: actor.userId,
                  action: "insight.created",
                  targetType: "insight",
                  targetId: String(saved.id),
                  outcome: "created",
                });
                return {
                  result: saved,
                  receiptMetadata: {
                    id: saved.id,
                    version: saved.version,
                    outcome: "created",
                  },
                  receiptSources: input.sources.map(
                    (source) => source.evidenceId,
                  ),
                };
              },
              saveSources: async (innerTx, receiptKey, sources) =>
                repo.saveReceiptSources(innerTx, receiptKey, sources),
              replay: async (innerTx, metadata) =>
                repo.getInsight(innerTx, ctx.workspaceId, String(metadata.id)),
            });
          },
          201,
        );
      }
      if (!insightId)
        return failure("NOT_FOUND", "Not found.", requestId(request), 404);
      let input: z.infer<typeof insightPatch>;
      try {
        input = await strictJson(request, insightPatch);
      } catch (error) {
        return toFailure(error, requestId(request));
      }
      return authenticated(
        runtime,
        request,
        workspaceId,
        "owner",
        async (ctx, tx, actor) => {
          if (!repo || !runtime?.idempotencySecret)
            throw new IntelligenceError(
              "unavailable",
              "intelligence_composition_incomplete",
            );
          const key = idempotencyKey(request);
          const command = input;
          const { action, expectedVersion } = command;
          const sources =
            action === "edit"
              ? command.sources.map((source) => source.evidenceId)
              : [];
          return executeIdempotently({
            store: createReceiptStore(repo, tx),
            key: {
              workspaceId: ctx.workspaceId,
              actorId: actor.userId,
              operation: `insight.${action}`,
              key,
            },
            body: { insightId, ...input },
            digestKey: runtime.idempotencySecret,
            execute: async (innerTx) => {
              if (action !== "archive") requireManualAuthoringReady(runtime);
              const saved =
                action === "accept"
                  ? await repo.acceptInsight(
                      innerTx,
                      ctx.workspaceId,
                      insightId,
                      expectedVersion,
                    )
                  : action === "archive"
                    ? await repo.archiveInsight(
                        innerTx,
                        ctx.workspaceId,
                        insightId,
                        expectedVersion,
                      )
                    : await repo.updateManualInsight(
                        innerTx,
                        ctx.workspaceId,
                        insightId,
                        expectedVersion,
                        command,
                      );
              await runtime.appendAudit(innerTx, {
                workspaceId: ctx.workspaceId,
                actorUserId: actor.userId,
                action: `insight.${action === "edit" ? "edited" : action === "accept" ? "accepted" : "archived"}`,
                targetType: "insight",
                targetId: insightId,
                outcome:
                  action === "edit"
                    ? "edited"
                    : action === "accept"
                      ? "accepted"
                      : "archived",
              });
              return {
                result: saved,
                receiptMetadata: {
                  id: insightId,
                  version: expectedVersion + 1,
                  outcome: action === "archive" ? "archived" : "updated",
                },
                receiptSources: sources,
              };
            },
            saveSources: async (innerTx, receiptKey, sourceIds) =>
              repo.saveReceiptSources(innerTx, receiptKey, sourceIds),
            replay: async (innerTx, metadata) =>
              action === "archive"
                ? removalReceipt(insightId, metadata)
                : repo.getInsight(innerTx, ctx.workspaceId, insightId),
          });
        },
      );
    },
  };
}

// A matching digest proves the command. Old receipt JSON need not follow
// the current write-time allowlist, so never spread it into a response.
function removalReceipt(
  id: string,
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  const version = metadata.version;
  if (
    metadata.id !== id ||
    metadata.outcome !== "archived" ||
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1
  )
    throw new IntelligenceError("conflict", "idempotency_key_reused");
  return { id, version, outcome: "archived" };
}

/** Only fresh manual content/acceptance needs readiness. Ordinary receipt
 * replay, scoped reads and content removal remain independent. */
function requireManualAuthoringReady(runtime: IntelligenceRuntime) {
  if (runtime.config?.privacyReady !== true)
    throw new IntelligenceError(
      "unavailable",
      "manual_authoring_privacy_unavailable",
    );
}

function repoTransaction(repo: IntelligenceRepository, tx: AppTxExecutor) {
  return Object.assign(Object.create(repo) as IntelligenceRepository, {
    lockWorkspace: (workspaceId: string) => repo.lockWorkspace(workspaceId, tx),
    listCompetitors: (workspaceId: string) =>
      repo.listCompetitors(workspaceId, tx),
    insertCompetitor: (
      workspaceId: string,
      row: Parameters<IntelligenceRepository["insertCompetitor"]>[1],
    ) => repo.insertCompetitor(workspaceId, row, tx),
  });
}

function createReceiptStore(repo: IntelligenceRepository, tx: AppTxExecutor) {
  return {
    withWorkspaceFence: async <T>(
      _workspaceId: string,
      fn: (innerTx: AppTxExecutor) => Promise<T>,
    ) => fn(tx),
    lockReceiptScope: (
      _tx: AppTxExecutor,
      key: Parameters<IntelligenceRepository["lockReceiptScope"]>[1],
    ) => repo.lockReceiptScope(tx, key),
    findReceipt: (
      _tx: AppTxExecutor,
      key: Parameters<IntelligenceRepository["findReceipt"]>[1],
      now: Date,
    ) => repo.findReceipt(tx, key, now),
    saveReceipt: (
      _tx: AppTxExecutor,
      receipt: Parameters<IntelligenceRepository["saveReceipt"]>[1],
    ) => repo.saveReceipt(tx, receipt),
  };
}
