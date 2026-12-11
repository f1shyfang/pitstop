import { parseErasureKeyring } from "../application/erasure";
import { createIntelligenceErasurePort } from "./erasure-repository";
import "server-only";
import { appendAudit, registerAuditActions } from "@/lib/audit";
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
import { deliverPlanningInvalidation } from "./planning-invalidation-coordinator";
import { researchProviderConfigRevision } from "./provider-config";
import { readCompetitorAds } from "./providers/meta-ad-library";
import type { ProviderResult } from "./providers/shared";
import { searchSources } from "./providers/tavily-search";
import {
  type ClaimedResearchExecution,
  commitResearchTerminal,
  expireResearchTerminal,
} from "./research-terminal";

registerAuditActions("intelligence", {
  "evidence.content_expired": {
    targetType: "evidence",
    metadata: { outcome: { kind: "enum", values: ["redacted"] } },
  },
  "insight.content_expired": {
    targetType: "insight",
    metadata: { outcome: { kind: "enum", values: ["redacted"] } },
  },
  "receipt.expired": {
    targetType: "workspace",
    metadata: { outcome: { kind: "enum", values: ["cleared"] } },
  },
  "research.query_scrubbed": {
    targetType: "research_job",
    metadata: { outcome: { kind: "enum", values: ["cleared"] } },
  },
});

const repository = new IntelligenceRepository(async () => {
  throw new Error("worker_requires_trusted_service_transaction");
}, createIntelligenceErasurePort());

function getBillingPort(): IntelligenceBillingPort | null {
  return null;
}
function getPrivacyConsumer(): IntelligenceInvalidationConsumer | null {
  return null;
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
    planningInvalidation?: typeof deliverPlanningInvalidation;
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
    planningInvalidation?: typeof deliverPlanningInvalidation;
    providerPorts?: ResearchProviderPorts;
  },
): Promise<WorkerResult> {
  assertServiceCapability(capability, "intelligence.jobs.run");
  return runWorker(
    {
      async runAuthorized(options) {
        const terminalQueriesCleared = await getDb().transaction(async (tx) => {
          assertServiceCapability(capability, "intelligence.jobs.run");
          const count = await repository.clearExpiredTerminalQueries(
            tx as unknown as AppTxExecutor,
            {
              shouldContinue() {
                assertServiceCapability(capability, "intelligence.jobs.run");
                return !options.signal.aborted && Date.now() < options.deadline;
              },
              async onCleared(workspaceId, jobId) {
                assertServiceCapability(capability, "intelligence.jobs.run");
                await appendAudit(tx, {
                  workspaceId: workspaceId as never,
                  actorUserId: null,
                  actorKind: "system",
                  action: "intelligence.research.query_scrubbed",
                  targetType: "research_job",
                  targetId: jobId,
                  metadata: { outcome: "cleared" },
                });
                assertServiceCapability(capability, "intelligence.jobs.run");
              },
            },
          );
          assertServiceCapability(capability, "intelligence.jobs.run");
          return count;
        });
        let canExpireEvidence = true;
        try {
          parseErasureKeyring(process.env.INTELLIGENCE_ERASURE_HMAC_KEYRING);
        } catch (error) {
          if (
            !(error instanceof IntelligenceError) ||
            error.code !== "unavailable" ||
            error.reason !== "erasure_keyring_unavailable"
          )
            throw error;
          // Missing privacy configuration cannot obstruct original content-free financial reconciliation.
          canExpireEvidence = false;
        }
        const retention = await getDb().transaction(async (tx) => {
          const executor = tx as unknown as AppTxExecutor;
          const shouldContinue = () => {
            assertServiceCapability(capability, "intelligence.jobs.run");
            return !options.signal.aborted && Date.now() < options.deadline;
          };
          assertServiceCapability(capability, "intelligence.jobs.run");
          const content = await repository.expireRetainedContent(executor, {
            canExpireEvidence,
            shouldContinue,
            async onExpired(workspaceId, id, kind) {
              assertServiceCapability(capability, "intelligence.jobs.run");
              await appendAudit(tx, {
                workspaceId: workspaceId as never,
                actorUserId: null,
                actorKind: "system",
                action: `intelligence.${kind}.content_expired`,
                targetType: kind,
                targetId: id,
                metadata: { outcome: "redacted" },
              });
              assertServiceCapability(capability, "intelligence.jobs.run");
            },
          });
          const ordinaryReceiptsCleared =
            await repository.clearExpiredOrdinaryReceipts(executor, {
              shouldContinue,
              async onCleared(workspaceId) {
                assertServiceCapability(capability, "intelligence.jobs.run");
                await appendAudit(tx, {
                  workspaceId: workspaceId as never,
                  actorUserId: null,
                  actorKind: "system",
                  action: "intelligence.receipt.expired",
                  targetType: "workspace",
                  targetId: workspaceId,
                  metadata: { outcome: "cleared" },
                });
                assertServiceCapability(capability, "intelligence.jobs.run");
              },
            });
          assertServiceCapability(capability, "intelligence.jobs.run");
          return { ...content, ordinaryReceiptsCleared };
        });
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
        const outbox =
          options.maxOutbox > 0 &&
          !options.signal.aborted &&
          Date.now() < options.deadline
            ? await getDb().transaction((tx) =>
                repository.pendingInvalidations(
                  tx as unknown as AppTxExecutor,
                  Math.min(options.maxOutbox, 10),
                ),
              )
            : [];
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
        // Existing-event cleanup only; new-sharing readiness remains unavailable.
        const planningInvalidation =
          overrides?.planningInvalidation ?? deliverPlanningInvalidation;
        for (const event of outbox) {
          if (options.signal.aborted || Date.now() >= options.deadline) break;
          if (event.destination !== "planning") continue;
          assertServiceCapability(capability, "intelligence.jobs.run");
          try {
            const acknowledged = await getDb().transaction((tx) =>
              planningInvalidation(tx, capability, {
                workspaceId: event.workspace_id,
                eventId: event.id,
              }),
            );
            if (acknowledged) outboxDelivered++;
          } catch {
            // The receipt/application/ACK transaction has rolled back. Persist only
            // safe retry metadata, then leave later bounded work free to progress.
            await getDb().transaction(async (tx) => {
              assertServiceCapability(capability, "intelligence.jobs.run");
              await repository.recordPlanningInvalidationFailure(
                tx as unknown as AppTxExecutor,
                event.workspace_id,
                event.id,
              );
              assertServiceCapability(capability, "intelligence.jobs.run");
            });
          }
        }
        async function summarize(work: {
          jobsClaimed: number;
          jobsFinished: number;
          continuation: boolean;
        }): Promise<WorkerResult> {
          // Include events created by any source/terminal work in this invocation.
          const summary = await getDb().transaction(async (tx) => {
            assertServiceCapability(capability, "intelligence.jobs.run");
            const result = await repository.pendingInvalidationSummary(
              tx as unknown as AppTxExecutor,
            );
            const terminalQueriesPending =
              await repository.expiredTerminalQueryCount(
                tx as unknown as AppTxExecutor,
              );
            assertServiceCapability(capability, "intelligence.jobs.run");
            const content = await repository.expiredRetainedContentSummary(
              tx as unknown as AppTxExecutor,
            );
            const expiredOrdinaryReceiptsPending =
              await repository.expiredOrdinaryReceiptCount(
                tx as unknown as AppTxExecutor,
              );
            assertServiceCapability(capability, "intelligence.jobs.run");
            return {
              ...result,
              terminalQueriesPending,
              ...content,
              expiredOrdinaryReceiptsPending,
            };
          });
          if (summary.overdue > 0)
            console.warn("intelligence.invalidation_pending_overdue", {
              pending: summary.pending,
              overdue: summary.overdue,
              oldestPendingAgeSeconds: summary.oldestPendingAgeSeconds,
            });
          return {
            ...work,
            ...retention,
            expiredEvidencePending: summary.expiredEvidencePending,
            expiredInsightsPending: summary.expiredInsightsPending,
            expiredOrdinaryReceiptsPending:
              summary.expiredOrdinaryReceiptsPending,
            terminalQueriesCleared,
            terminalQueriesPending: summary.terminalQueriesPending,
            outboxDelivered,
            outboxPending: summary.pending,
            outboxDue: summary.due,
            outboxOverdue: summary.overdue,
            outboxOldestPendingAgeSeconds: summary.oldestPendingAgeSeconds,
            continuation:
              work.continuation ||
              summary.pending > 0 ||
              summary.terminalQueriesPending > 0 ||
              summary.expiredEvidencePending > 0 ||
              summary.expiredInsightsPending > 0 ||
              summary.expiredOrdinaryReceiptsPending > 0,
          };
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
          return summarize({
            jobsClaimed: pilot.jobsClaimed,
            jobsFinished: pilot.jobsFinished,
            continuation: pilot.continuation,
          });
        if (!billing || !schedulerEnabled) {
          if (!overrides)
            return summarize({
              jobsClaimed: pilot.jobsClaimed,
              jobsFinished: pilot.jobsFinished,
              continuation: true,
            });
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
        return summarize({
          jobsClaimed: jobsClaimed + pilot.jobsClaimed,
          jobsFinished: jobsFinished + pilot.jobsFinished,
          continuation: pilot.continuation || remaining.length > 0,
        });
      },
    },
    input,
  );
}
