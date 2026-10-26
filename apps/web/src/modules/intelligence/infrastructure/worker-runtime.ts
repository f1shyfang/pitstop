import "server-only";
import { appendAudit } from "@/lib/audit";
import { type AppTx, getDb } from "@/lib/db";
import type { ServiceCapability, ServiceWorkspaceContext } from "@/lib/jobs/service";
import type { BillingTransaction } from "@/modules/billing/application/credit-ledger";
import { createBillingIdentityAuthorization, createBillingIdentityServiceContextResolver } from "@/modules/billing/infrastructure/identity-runtime";
import { createServiceResearchBillingAdapter } from "@/modules/billing/infrastructure/research-billing-adapter";
import {
  requireServiceCapability,
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import type {
  IntelligenceBillingPort,
  ResearchType,
} from "../application/research";
import { resolveIntelligenceResearchBillingEvidence } from "./research-billing-evidence";
import {
  createResearchWorker,
  type IntelligenceInvalidationConsumer,
} from "../application/research-worker";
import {
  runWorker,
  type WorkerRequest,
  type WorkerResult,
} from "../application/worker";
import { IntelligenceError } from "../domain/errors";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";
import { researchProviderConfigRevision } from "./provider-config";
import { readCompetitorAds } from "./providers/meta-ad-library";
import type { ProviderResult } from "./providers/shared";
import { searchSources } from "./providers/tavily-search";

const repository = new IntelligenceRepository(async () => {
  throw new Error("worker_requires_trusted_service_transaction");
});

function getBillingPort(
  serviceContext: ServiceWorkspaceContext,
  capability: ServiceCapability,
): IntelligenceBillingPort {
  return createServiceResearchBillingAdapter<AppTx & BillingTransaction>({
    authorization: createBillingIdentityAuthorization(),
    serviceContext,
    resolveServiceContext: createBillingIdentityServiceContextResolver(),
    resolveResearchBillingEvidence: resolveIntelligenceResearchBillingEvidence,
    serviceCapability: () => capability,
  }) as unknown as IntelligenceBillingPort;
}
function getPrivacyConsumer(): IntelligenceInvalidationConsumer | null {
  // No destination consumer is registered to acknowledge source invalidations.
  return null;
}

function auditInvalidation(
  tx: AppTxExecutor,
  workspaceId: string,
  eventId: string,
) {
  return appendAudit(tx as AppTx, {
    workspaceId: workspaceId as never,
    actorUserId: null,
    actorKind: "system",
    action: "intelligence.research.invalidation_delivered",
    targetType: "invalidation_event",
    targetId: eventId,
    metadata: { outcome: "delivered" },
  });
}

function audit(
  tx: AppTxExecutor,
  workspaceId: string,
  jobId: string,
  outcome: "succeeded" | "partial" | "failed" | "cancelled",
) {
  return appendAudit(tx as AppTx, {
    workspaceId: workspaceId as never,
    actorUserId: null,
    actorKind: "system",
    action: `intelligence.research.${outcome}`,
    targetType: "research_job",
    targetId: jobId,
    metadata: { outcome },
  });
}

export async function runIntelligenceWorker(
  request: Request,
  input: WorkerRequest,
): Promise<WorkerResult> {
  const capability = requireServiceCapability(request, "intelligence.jobs.run");
  return runWithCapability(capability, input);
}

export async function runIntelligenceWorkerFromCli(
  input: WorkerRequest,
): Promise<WorkerResult> {
  return runWithCapability(
    serviceCapabilityForCli("intelligence.jobs.run"),
    input,
  );
}

function runWithCapability(
  capability: ServiceCapability,
  input: WorkerRequest,
): Promise<WorkerResult> {
  return runWorker(
    {
      async runAuthorized(options) {
        const consumer = getPrivacyConsumer();
        const schedulerEnabled =
          process.env.INTELLIGENCE_RUNNER_ENABLED === "true";
        const outbox = await getDb().transaction((tx) =>
          repository.pendingInvalidations(
            tx as unknown as AppTxExecutor,
            options.maxOutbox,
          ),
        );
        const lifecycle = createResearchWorker({
          billing: null,
          consumers: consumer ?? {
            async deliver() {
              throw new IntelligenceError(
                "unavailable",
                "invalidation_consumer_not_configured",
              );
            },
          },
          providerPorts: {
            async discover(input) {
              let results: Array<{
                result: ProviderResult;
                target?: { id: string; version: number };
              }>;
              if (input.type === "competitor_ads") {
                results = await Promise.all(
                  input.competitors.map(async (competitor) => ({
                    target: { id: competitor.id, version: competitor.version },
                    result: await readCompetitorAds(competitor.meta_page_id, {
                      accessToken: process.env.META_AD_LIBRARY_ACCESS_TOKEN,
                      apiVersion: process.env.META_AD_LIBRARY_API_VERSION,
                      countries: process.env.META_AD_LIBRARY_COUNTRIES?.split(
                        ",",
                      )
                        .map((country) => country.trim())
                        .filter(Boolean),
                      rightsConfirmed:
                        process.env.META_AD_LIBRARY_RIGHTS_CONFIRMED === "true",
                      timeoutMs: Math.min(
                        15_000,
                        Math.max(250, options.deadline - Date.now()),
                      ),
                    }),
                  })),
                );
              } else if (
                input.type === "customer_sources" ||
                input.type === "trend_sources"
              ) {
                if (!input.query)
                  throw new IntelligenceError(
                    "validation",
                    "job_query_missing",
                  );
                results = [
                  {
                    result: await searchSources(input.query, {
                      apiKey: process.env.TAVILY_API_KEY,
                      timeoutMs: Math.min(
                        15_000,
                        Math.max(250, options.deadline - Date.now()),
                      ),
                    }),
                  },
                ];
              } else {
                throw new IntelligenceError(
                  "unavailable",
                  "analysis_provider_not_configured",
                );
              }
              const verifiedUsageReferences = results
                .map((entry) => entry.result.billingUsageReference)
                .filter((value): value is string => Boolean(value));
              return { results, verifiedUsageReferences };
            },
          },
        });

        let outboxDelivered = 0;
        if (consumer) {
          const lifecycle = createResearchWorker({
            billing: billing as IntelligenceBillingPort,
            consumers: consumer,
            providerPorts: {
              async discover() {
                throw new IntelligenceError(
                  "unavailable",
                  "provider_not_configured",
                );
              },
            },
          });
          for (const event of outbox) {
            if (options.signal.aborted || Date.now() >= options.deadline) break;
            const acknowledged = await withServiceWorkspaceMutation(
              capability,
              {
                workspaceId: event.workspace_id,
                initiatorUserId: event.owner_user_id,
              },
              "owner",
              async (tx) =>
                lifecycle.deliverAndAcknowledge({
                  tx: tx as unknown as AppTxExecutor,
                  event: {
                    id: event.id,
                    workspaceId: event.workspace_id,
                    generation: event.generation,
                    eventType: event.event_type,
                    evidenceId: event.evidence_id,
                    insightId: event.insight_id,
                    destination: event.destination,
                  },
                  acknowledge: async (receipt) => {
                    const acked = await repository.acknowledgeInvalidation(
                      tx as unknown as AppTxExecutor,
                      event.workspace_id,
                      event.id,
                      receipt,
                    );
                    if (acked)
                      await auditInvalidation(
                        tx as unknown as AppTxExecutor,
                        event.workspace_id,
                        event.id,
                      );
                    return acked;
                  },
                }),
            );
            if (acknowledged) outboxDelivered++;
          }
        }

        const expired = await getDb().transaction((tx) =>
          repository.expiredResearchJobs(
            tx as unknown as AppTxExecutor,
            options.maxJobs,
          ),
        );
        for (const candidate of expired) {
          if (options.signal.aborted || Date.now() >= options.deadline) break;
          try {
            await withServiceWorkspaceMutation(
              capability,
              {
                workspaceId: candidate.workspace_id,
                initiatorUserId: candidate.requested_by,
              },
              "owner",
              async (tx) => {
                const updated = await repository.reconcileExpiredResearchJob(
                  tx as unknown as AppTxExecutor,
                  candidate.workspace_id,
                  candidate.id,
                );
                if (updated)
                  await audit(
                    tx as unknown as AppTxExecutor,
                    candidate.workspace_id,
                    candidate.id,
                    "failed",
                  );
              },
            );
          } catch {
            // Membership loss safely leaves the stale record for operator reconciliation.
          }
        }

        const candidates = await getDb().transaction((tx) =>
          repository.runnableResearchJobs(
            tx as unknown as AppTxExecutor,
            options.maxJobs,
          ),
        );
        if (!candidates.length)
          return {
            jobsClaimed: 0,
            jobsFinished: 0,
            outboxDelivered,
            outboxPending: outbox.length - outboxDelivered,
            continuation:
              options.maxOutbox > 0 && outbox.length >= options.maxOutbox,
          };
        // Environment flags cannot stand in for reserve/capture/reconcile or a real consumer.
        if (!schedulerEnabled)
          throw new IntelligenceError(
            "unavailable",
            "research_scheduler_not_configured",
          );

        let jobsClaimed = 0;
        let jobsFinished = 0;
        for (const candidate of candidates) {
          if (options.signal.aborted || Date.now() >= options.deadline) break;
          const claim = await withServiceWorkspaceMutation(
            capability,
            {
              workspaceId: candidate.workspace_id,
              initiatorUserId: candidate.requested_by,
            },
            "owner",
            async (tx) =>
              repository.claimResearchJob(
                tx as unknown as AppTxExecutor,
                candidate.workspace_id,
                candidate.id,
                researchProviderConfigRevision(candidate.type),
              ),
          );
          if (!claim) continue;
          jobsClaimed++;
          try {
            const { results, verifiedUsageReferences } =
              await lifecycle.discover({
                type: claim.type,
                query: claim.query,
                competitors: claim.competitors,
                signal: options.signal,
              });
            if (
              verifiedUsageReferences.length !== results.length ||
              verifiedUsageReferences.some((value) => value.length > 256)
            )
              throw new IntelligenceError(
                "unavailable",
                "verified_usage_unavailable",
              );
            const committed = await withServiceWorkspaceMutation(
              capability,
              {
                workspaceId: candidate.workspace_id,
                initiatorUserId: candidate.requested_by,
              },
              "owner",
              async (tx, context) => {
                if (!claim.reservationId)
                  throw new IntelligenceError(
                    "unavailable",
                    "billing_reservation_missing",
                  );
                const settlement = createResearchWorker({
                  billing: getBillingPort(context, capability),
                  consumers: consumer ?? {
                    async deliver() {
                      throw new IntelligenceError("unavailable", "invalidation_consumer_not_configured");
                    },
                  },
                  providerPorts: { discover: lifecycle.discover },
                });
                return settlement.captureAndCommit({
                  tx: tx as unknown as AppTxExecutor,
                  reservationId: claim.reservationId,
                  usageReferences: verifiedUsageReferences,
                  isCommitted: (saved) => saved.committed,
                  commit: async () => {
                    const saved = await repository.finishResearchJob(
                      tx as unknown as AppTxExecutor,
                      {
                        workspaceId: context.workspaceId,
                        jobId: claim.id,
                        type: claim.type,
                        fencingToken: claim.fencingToken,
                        results,
                        digestSecret:
                          process.env.INTELLIGENCE_IDEMPOTENCY_HMAC_KEY ?? "",
                        billingState: "settled",
                        currentConfigRevision: researchProviderConfigRevision(
                          claim.type as ResearchType,
                        ),
                      },
                    );
                    if (saved.committed && saved.outcome)
                      await audit(
                        tx as unknown as AppTxExecutor,
                        context.workspaceId,
                        claim.id,
                        saved.outcome,
                      );
                    else if (saved.cancelled)
                      await audit(
                        tx as unknown as AppTxExecutor,
                        context.workspaceId,
                        claim.id,
                        "cancelled",
                      );
                    return saved;
                  },
                });
              },
            );
            if (committed.committed) jobsFinished++;
          } catch (error) {
            const safeReason =
              error instanceof IntelligenceError &&
              [
                "meta_transport_error",
                "meta_invalid_response",
                "meta_page_mapping_missing",
                "tavily_transport_error",
                "tavily_invalid_response",
                "provider_http_error",
                "provider_invalid_json",
                "provider_response_too_large",
                "analysis_provider_not_configured",
                "research_execution_dependencies_unavailable",
              ].includes(error.reason)
                ? error.reason
                : "provider_error";
            await withServiceWorkspaceMutation(
              capability,
              {
                workspaceId: candidate.workspace_id,
                initiatorUserId: candidate.requested_by,
              },
              "owner",
              async (tx, context) => {
                if (!claim.reservationId)
                  throw new IntelligenceError(
                    "unavailable",
                    "billing_reservation_missing",
                  );
                const settlement = createResearchWorker({
                  billing: getBillingPort(context, capability),
                  consumers: consumer ?? {
                    async deliver() {
                      throw new IntelligenceError("unavailable", "invalidation_consumer_not_configured");
                    },
                  },
                  providerPorts: { discover: lifecycle.discover },
                });
                await settlement.reconcileFailure({
                  tx: tx as unknown as AppTxExecutor,
                  reservationId: claim.reservationId,
                  markFailed: async (billingState) => {
                    const failed = await repository.failResearchJob(
                      tx as unknown as AppTxExecutor,
                      {
                        workspaceId: context.workspaceId,
                        jobId: claim.id,
                        fencingToken: claim.fencingToken,
                        reason: safeReason,
                        billingState,
                      },
                    );
                    if (failed)
                      await audit(
                        tx as unknown as AppTxExecutor,
                        context.workspaceId,
                        claim.id,
                        "failed",
                      );
                  },
                });
              },
            );
          }
        }
        const remaining = await getDb().transaction((tx) =>
          repository.runnableResearchJobs(tx as unknown as AppTxExecutor, 1),
        );
        return {
          jobsClaimed,
          jobsFinished,
          outboxDelivered,
          outboxPending: outbox.length - outboxDelivered,
          continuation:
            remaining.length > 0 ||
            (options.maxOutbox > 0 && outbox.length >= options.maxOutbox),
        };
      },
    },
    input,
  );
}
