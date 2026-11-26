import "server-only";
import { appendAudit } from "@/lib/audit";
import { type AppTx, getDb } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceCapability,
  type ServiceCapability,
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import type {
  IntelligenceBillingPort,
  ResearchType,
} from "../application/research";
import {
  createResearchWorker,
  type IntelligenceInvalidationConsumer,
  type ResearchProviderPorts,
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
import { runPilotSourceResearchBatch } from "./pilot-research-worker";
import { researchProviderConfigRevision } from "./provider-config";
import { readCompetitorAds } from "./providers/meta-ad-library";
import type { ProviderResult } from "./providers/shared";
import { searchSources } from "./providers/tavily-search";
import {
  type ClaimedResearchExecution,
  commitResearchTerminal,
  expireResearchTerminal,
} from "./research-terminal";

const repository = new IntelligenceRepository(async () => {
  throw new Error("worker_requires_trusted_service_transaction");
});

function getBillingPort(): IntelligenceBillingPort | null {
  return null;
}
function getPrivacyConsumer(): IntelligenceInvalidationConsumer | null {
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

function claimedExecution(
  workspaceId: string,
  claim: {
    id: string;
    requested_by: string;
    provider: string;
    type: string;
    reservationId: string | null;
    attempt: number;
    fencingToken: string;
  },
): ClaimedResearchExecution | null {
  if (!claim.reservationId) return null;
  return {
    workspaceId,
    jobId: claim.id,
    requestedBy: claim.requested_by,
    provider: claim.provider,
    type: claim.type as ResearchType,
    reservationId: claim.reservationId,
    attempt: claim.attempt,
    fencingToken: claim.fencingToken,
  };
}

export async function commitDiscoveredResearch(input: {
  discover: () => ReturnType<ResearchProviderPorts["discover"]>;
  commitUnknown: (
    output: Awaited<ReturnType<ResearchProviderPorts["discover"]>>,
  ) => Promise<boolean>;
}): Promise<boolean> {
  const output = await input.discover();
  return input.commitUnknown(output);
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

export function runIntelligenceWorkerWithCapabilityForTests(
  capability: ServiceCapability,
  input: WorkerRequest,
  overrides: {
    billing: IntelligenceBillingPort;
    schedulerEnabled: boolean;
    providerPorts: ResearchProviderPorts;
  },
): Promise<WorkerResult> {
  return runWithCapability(capability, input, overrides);
}

function runWithCapability(
  capability: ServiceCapability,
  input: WorkerRequest,
  overrides?: {
    billing?: IntelligenceBillingPort;
    schedulerEnabled?: boolean;
    providerPorts?: ResearchProviderPorts;
  },
): Promise<WorkerResult> {
  assertServiceCapability(capability, "intelligence.jobs.run");
  return runWorker(
    {
      async runAuthorized(options) {
        const pilot = overrides
          ? {
              jobsConsidered: 0,
              jobsClaimed: 0,
              jobsFinished: 0,
              continuation: false,
            }
          : await runPilotSourceResearchBatch(capability, options);
        const legacyLimit = options.maxJobs - pilot.jobsConsidered;
        const billing = overrides?.billing ?? getBillingPort();
        const consumer = getPrivacyConsumer();
        const schedulerEnabled =
          overrides?.schedulerEnabled ??
          process.env.INTELLIGENCE_RUNNER_ENABLED === "true";
        const outbox = await getDb().transaction((tx) =>
          repository.pendingInvalidations(
            tx as unknown as AppTxExecutor,
            options.maxOutbox,
          ),
        );
        const lifecycle = createResearchWorker({
          billing,
          consumers: consumer ?? {
            async deliver() {
              throw new IntelligenceError(
                "unavailable",
                "invalidation_consumer_not_configured",
              );
            },
          },
          providerPorts: overrides?.providerPorts ?? {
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
              const usageReferences = results
                .map((entry) => entry.result.billingUsageReference)
                .filter((value): value is string => Boolean(value));
              return {
                results,
                providerUsage: usageReferences.length
                  ? { kind: "reported", references: usageReferences }
                  : { kind: "not_reported" },
              };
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
          if (candidate.state === "running") {
            if (!candidate.billing_reference || !candidate.fencing_token)
              continue;
            await getDb().transaction(async (tx) => {
              await expireResearchTerminal({
                capability,
                tx: tx as unknown as AppTxExecutor,
                repository,
                execution: {
                  workspaceId: candidate.workspace_id,
                  jobId: candidate.id,
                  requestedBy: candidate.requested_by,
                  provider: candidate.provider,
                  type: candidate.type as ResearchType,
                  reservationId: candidate.billing_reference as string,
                  attempt: candidate.attempt,
                  fencingToken: candidate.fencing_token as string,
                },
                audit,
              });
            });
            continue;
          }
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
          } catch {}
        }

        const candidates =
          legacyLimit > 0
            ? await getDb().transaction((tx) =>
                repository.runnableResearchJobs(
                  tx as unknown as AppTxExecutor,
                  legacyLimit,
                ),
              )
            : [];
        if (!candidates.length)
          return {
            jobsClaimed: pilot.jobsClaimed,
            jobsFinished: pilot.jobsFinished,
            outboxDelivered,
            outboxPending: outbox.length - outboxDelivered,
            continuation:
              pilot.continuation ||
              (options.maxOutbox > 0 && outbox.length >= options.maxOutbox),
          };
        if (!billing || !schedulerEnabled) {
          if (!overrides)
            return {
              jobsClaimed: pilot.jobsClaimed,
              jobsFinished: pilot.jobsFinished,
              outboxDelivered,
              outboxPending: outbox.length - outboxDelivered,
              continuation: true,
            };
          throw new IntelligenceError(
            "unavailable",
            "research_execution_dependencies_unavailable",
          );
        }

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
          const execution = claimedExecution(candidate.workspace_id, claim);
          if (!execution) {
            continue;
          }
          try {
            const committed = await commitDiscoveredResearch({
              discover: () =>
                lifecycle.discover({
                  type: claim.type,
                  query: claim.query,
                  competitors: claim.competitors,
                  signal: options.signal,
                }),
              async commitUnknown({ results }) {
                const terminalized = await getDb().transaction((tx) =>
                  commitResearchTerminal({
                    capability,
                    tx: tx as unknown as AppTxExecutor,
                    repository,
                    execution,
                    currentConfigRevision: () =>
                      researchProviderConfigRevision(
                        claim.type as ResearchType,
                      ),
                    results,
                    digestSecret:
                      process.env.INTELLIGENCE_IDEMPOTENCY_HMAC_KEY ?? "",
                    audit,
                  }),
                );
                if (!terminalized.committed)
                  await getDb().transaction((tx) =>
                    expireResearchTerminal({
                      capability,
                      tx: tx as unknown as AppTxExecutor,
                      repository,
                      execution,
                      audit,
                    }),
                  );
                return terminalized.committed;
              },
            });
            if (committed) jobsFinished++;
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
            const terminalized = await getDb().transaction((tx) =>
              commitResearchTerminal({
                capability,
                tx: tx as unknown as AppTxExecutor,
                repository,
                execution,
                currentConfigRevision: () =>
                  researchProviderConfigRevision(claim.type as ResearchType),
                failureReason: safeReason,
                digestSecret:
                  process.env.INTELLIGENCE_IDEMPOTENCY_HMAC_KEY ?? "",
                audit,
              }),
            );
            if (terminalized.committed) jobsFinished++;
            else
              await getDb().transaction((tx) =>
                expireResearchTerminal({
                  capability,
                  tx: tx as unknown as AppTxExecutor,
                  repository,
                  execution,
                  audit,
                }),
              );
          }
        }
        const remaining = await getDb().transaction((tx) =>
          repository.runnableResearchJobs(tx as unknown as AppTxExecutor, 1),
        );
        return {
          jobsClaimed: jobsClaimed + pilot.jobsClaimed,
          jobsFinished: jobsFinished + pilot.jobsFinished,
          outboxDelivered,
          outboxPending: outbox.length - outboxDelivered,
          continuation:
            pilot.continuation ||
            remaining.length > 0 ||
            (options.maxOutbox > 0 && outbox.length >= options.maxOutbox),
        };
      },
    },
    input,
  );
}
