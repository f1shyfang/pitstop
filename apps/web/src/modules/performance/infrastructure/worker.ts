import type { AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import type { PublishingOwnerContext } from "@/modules/publishing/application/ports";
import { performanceBillingEntitlement } from "./billing-entitlement";
import { remainingConsentJobBudget } from "./consent-job-budget";
import type { ConsentJobLocator } from "./consent-jobs";
import { performanceDate } from "./database";
import { reconcilePlanningReceipt } from "./planning-receipt-recovery";
import type { ProviderConnection } from "./provider-adapter";
import { concreteProviderAdapters } from "./provider-adapter";
import {
  claimAttributionJob,
  claimSyncRun,
  completeAttributionJob,
  failAttributionJob,
  finishSync,
  persistProviderPage,
  rotateLockedRetentionJob,
  runRetentionSweep,
} from "./repository";
import type { PinnedPerformanceSource } from "./source-connection";

export interface PerformanceConnectionLookupPort {
  /** Publishing/Advertising owns connection and credential storage. Resolve inside the service tenant fence. */
  resolve(input: {
    transaction: AppTx;
    context: PublishingOwnerContext;
    sourceId: string;
    pin?: PinnedPerformanceSource;
    deadline?: number;
  }): Promise<ProviderConnection | null>;
  verifyBinding?(input: {
    transaction: AppTx;
    context: PublishingOwnerContext;
    sourceId: string;
    pin?: PinnedPerformanceSource;
  }): Promise<boolean>;
}
export interface PerformanceJobCapabilityPort {
  authorize(request: Request): unknown;
  authorizeCli(): unknown;
  listConsentJobs(
    capability: unknown,
    limit: number,
    deadline: number,
  ): Promise<ConsentJobLocator[]>;
  runConsentJob(
    capability: unknown,
    job: ConsentJobLocator,
    deadline: number,
  ): Promise<{ state: string }>;
  listRunnableIds(
    capability: unknown,
    limit: number,
    deadline?: number,
  ): Promise<string[]>;
  listAttributionJobs(
    capability: unknown,
    limit: number,
    deadline?: number,
  ): Promise<{ id: string; workspaceId: string; initiatorUserId: string }[]>;
  listPlanningReceiptRepairs?(
    capability: unknown,
    limit: number,
    deadline: number,
  ): Promise<
    { workspaceId: string; initiatorUserId: string; decisionId: string }[]
  >;
  listRetentionScopes(
    capability: unknown,
    limit: number,
    deadline?: number,
  ): Promise<{ workspaceId: string; initiatorUserId: string }[]>;
  lookupScope(
    capability: unknown,
    runId: string,
    deadline?: number,
  ): Promise<{
    workspaceId: string;
    initiatorUserId: string;
  } | null>;
  withWorkspace<T>(
    capability: unknown,
    input: { workspaceId: string; initiatorUserId: string },
    run: (transaction: AppTx, context: ServiceWorkspaceContext) => Promise<T>,
    deadline?: number,
  ): Promise<T>;
}

const adapterByPlatform = new Map(
  concreteProviderAdapters.map((adapter) => [adapter.platform, adapter]),
);
const sanitizedCode = (error: unknown) => {
  const message = error instanceof Error ? error.message : "worker_failed";
  return /^[a-z0-9_]{1,80}$/i.test(message)
    ? message.toLowerCase()
    : "provider_failed";
};

function isLockConflict(error: unknown): boolean {
  // Drizzle wraps the PostgreSQL error in its query error.
  const causes = [error, error instanceof Error ? error.cause : null];
  return causes.some(
    (cause) =>
      cause instanceof Error && "code" in cause && cause.code === "55P03",
  );
}

export function providerCursorValue(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null && "value" in value) {
    const candidate = (value as { value?: unknown }).value;
    return typeof candidate === "string" ? candidate : null;
  }
  return null;
}

/** A persisted run ID is the only caller-selected work identity; authority comes from its stored initiator. */
export async function runPerformanceJobsWithCapability(input: {
  capability: unknown;
  authority: PerformanceJobCapabilityPort;
  connections: PerformanceConnectionLookupPort;
  jobIds?: readonly string[];
  limit?: number;
  budgetMillis?: number;
  signal?: AbortSignal;
}) {
  const limit = input.limit ?? Math.min(input.jobIds?.length ?? 10, 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20)
    throw new Error("limit must be 1..20");
  const outcomes: {
    runId: string;
    status: string;
    pages?: number;
    error?: string;
  }[] = [];
  const budgetMillis = input.budgetMillis ?? 50_000;
  if (
    !Number.isSafeInteger(budgetMillis) ||
    budgetMillis < 1 ||
    budgetMillis > 50_000
  )
    throw new Error("invalid_performance_job_budget");
  const deadline = Date.now() + budgetMillis;
  const withWorkspace: PerformanceJobCapabilityPort["withWorkspace"] = (
    capability,
    scope,
    run,
  ) => {
    remainingConsentJobBudget(deadline);
    return input.authority.withWorkspace(
      capability,
      scope,
      async (tx, context) => {
        remainingConsentJobBudget(deadline);
        const result = await run(tx, context);
        remainingConsentJobBudget(deadline);
        return result;
      },
      deadline,
    );
  };
  const privacyJobs = await input.authority.listConsentJobs(
    input.capability,
    5,
    deadline,
  );
  for (const job of privacyJobs) {
    if (Date.now() >= deadline) break;
    const runId = `consent:${job.workspaceId}:${job.generation}:${job.jobKind}`;
    try {
      const result = await input.authority.runConsentJob(
        input.capability,
        job,
        deadline,
      );
      outcomes.push({ runId, status: result.state });
    } catch (error) {
      outcomes.push({ runId, status: "failed", error: sanitizedCode(error) });
    }
  }
  const ids =
    Date.now() >= deadline
      ? []
      : input.jobIds?.length
        ? [...new Set(input.jobIds)].slice(0, limit)
        : await input.authority.listRunnableIds(
            input.capability,
            limit,
            deadline,
          );
  for (const runId of ids) {
    if (Date.now() >= deadline) break;
    let run: Awaited<ReturnType<typeof claimSyncRun>>;
    try {
      const scope = await input.authority.lookupScope(
        input.capability,
        runId,
        deadline,
      );
      if (!scope) {
        outcomes.push({ runId, status: "not_claimable" });
        continue;
      }
      run = await withWorkspace(input.capability, scope, (transaction) =>
        claimSyncRun(runId, transaction, 60, deadline),
      );
    } catch (error) {
      outcomes.push({ runId, status: "blocked", error: sanitizedCode(error) });
      continue;
    }
    if (!run) {
      outcomes.push({ runId, status: "not_claimable" });
      continue;
    }
    if (run.status === "failed") {
      outcomes.push({ runId, status: "failed", error: "retry_limit" });
      continue;
    }
    const job = {
      workspaceId: String(run.workspace_id),
      initiatorUserId: String(run.initiator_user_id),
    };
    try {
      const pin =
        run.configuration_revision !== null &&
        run.configuration_revision !== undefined &&
        typeof run.upstream_binding_revision === "string"
          ? {
              workspaceId: job.workspaceId,
              sourceId: String(run.source_id),
              configurationRevision: Number(run.configuration_revision),
              upstreamBindingRevision: run.upstream_binding_revision,
            }
          : undefined;
      const ownerContext = (
        context: ServiceWorkspaceContext,
      ): PublishingOwnerContext => ({
        kind: "service",
        capability: context.service,
        workspace: context,
        persistedJob: { jobId: String(run.id), fence: Number(run.lease_fence) },
      });
      let cursor = providerCursorValue(run.cursor);
      let pages = 0;
      let status = "running";
      while (pages < 10 && Date.now() < deadline) {
        const connection = await withWorkspace(
          input.capability,
          job,
          async (transaction, serviceContext) => {
            const entitlement = await performanceBillingEntitlement({
              transaction,
              principal: { kind: "service", context: serviceContext },
            });
            if (entitlement.decision !== "allowed")
              throw new Error("analytics_entitlement_required");
            return input.connections.resolve({
              transaction,
              context: ownerContext(serviceContext),
              sourceId: String(run.source_id),
              pin,
              deadline,
            });
          },
        );
        remainingConsentJobBudget(deadline);
        if (!connection) throw new Error("provider_connection_unavailable");
        if (
          connection.dispatchExpiresAt !== undefined &&
          Date.now() >= connection.dispatchExpiresAt
        )
          throw new Error("sync_dispatch_expired");
        const adapter = adapterByPlatform.get(connection.provider);
        if (!adapter) throw new Error("provider_adapter_unavailable");
        remainingConsentJobBudget(deadline);
        if (input.signal?.aborted) throw new Error("performance_job_aborted");
        const page = await adapter.fetchPage({
          connection,
          from: performanceDate(run.range_start),
          to: performanceDate(run.range_end),
          generation: Number(run.fetch_generation),
          cursor,
          signal: AbortSignal.any([
            AbortSignal.timeout(
              Math.min(20_000, remainingConsentJobBudget(deadline)),
            ),
            ...(input.signal ? [input.signal] : []),
          ]),
        });
        const saved = await withWorkspace(
          input.capability,
          job,
          async (transaction, serviceContext) => {
            const entitlement = await performanceBillingEntitlement({
              transaction,
              principal: { kind: "service", context: serviceContext },
            });
            if (entitlement.decision !== "allowed")
              throw new Error("analytics_entitlement_required");
            if (
              input.connections.verifyBinding &&
              !(await input.connections.verifyBinding({
                transaction,
                context: ownerContext(serviceContext),
                sourceId: String(run.source_id),
                pin,
              }))
            )
              throw new Error("source_configuration_changed");
            remainingConsentJobBudget(deadline);
            return persistProviderPage({
              workspaceId: job.workspaceId,
              runId: String(run.id),
              sourceId: String(run.source_id),
              fence: Number(run.lease_fence),
              page,
              transaction,
              deadline,
            });
          },
        );
        pages++;
        status = saved.status;
        if (!saved.nextCursor) break;
        cursor = saved.nextCursor;
      }
      if (status === "running") {
        status = "partial";
        await withWorkspace(input.capability, job, (transaction) =>
          finishSync({
            workspaceId: job.workspaceId,
            runId: String(run.id),
            fence: Number(run.lease_fence),
            status: "partial",
            sanitizedError: "runner_budget_reached",
            transaction,
          }),
        );
      }
      outcomes.push({ runId: String(run.id), status, pages });
    } catch (error) {
      const code = sanitizedCode(error);
      let persistedStatus = "blocked";
      try {
        const finished = await withWorkspace(
          input.capability,
          job,
          (transaction) =>
            finishSync({
              workspaceId: job.workspaceId,
              runId: String(run.id),
              fence: Number(run.lease_fence),
              status: "failed",
              sanitizedError: code,
              transaction,
              deadline,
            }),
        );
        persistedStatus = String(finished.status);
      } catch {}
      outcomes.push({
        runId: String(run.id),
        status: persistedStatus,
        error: code,
      });
    }
  }
  if (Date.now() < deadline) {
    const attributionJobs = await input.authority.listAttributionJobs(
      input.capability,
      5,
      deadline,
    );
    for (const job of attributionJobs) {
      if (Date.now() >= deadline) break;
      let claimed: Record<string, unknown> | null = null;
      try {
        const scope = {
          workspaceId: job.workspaceId,
          initiatorUserId: job.initiatorUserId,
        };
        claimed = await withWorkspace(input.capability, scope, (transaction) =>
          claimAttributionJob(job.id, transaction, 60, deadline),
        );
        const claimedJob = claimed;
        if (!claimedJob) {
          outcomes.push({ runId: job.id, status: "not_claimable" });
          continue;
        }
        if (claimedJob.state === "blocked") {
          outcomes.push({ runId: job.id, status: "blocked" });
          continue;
        }
        const result = await withWorkspace(
          input.capability,
          scope,
          (transaction) =>
            completeAttributionJob({
              workspaceId: job.workspaceId,
              id: job.id,
              fence: Number(claimedJob.fence),
              transaction,
              deadline,
            }),
        );
        outcomes.push({
          runId: job.id,
          status: String(result.state),
        });
      } catch (error) {
        const failedClaim = claimed;
        if (failedClaim && failedClaim.state === "running") {
          try {
            await withWorkspace(
              input.capability,
              {
                workspaceId: job.workspaceId,
                initiatorUserId: job.initiatorUserId,
              },
              (transaction) =>
                failAttributionJob({
                  workspaceId: job.workspaceId,
                  id: job.id,
                  fence: Number(failedClaim.fence),
                  attempts: Number(failedClaim.attempts),
                  transaction,
                  deadline,
                }),
            );
          } catch {}
        }
        outcomes.push({
          runId: job.id,
          status: "failed",
          error: sanitizedCode(error),
        });
      }
    }
  }
  if (Date.now() < deadline) {
    const scopes = await input.authority.listRetentionScopes(
      input.capability,
      5,
      deadline,
    );
    for (const scope of scopes) {
      if (Date.now() >= deadline) break;
      try {
        const sweep = await withWorkspace(
          input.capability,
          scope,
          (transaction) =>
            runRetentionSweep({
              ...scope,
              transaction,
              deadline,
            }),
        );
        outcomes.push({
          runId: `retention:${scope.workspaceId}`,
          status: String(sweep.state),
        });
      } catch (error) {
        if (isLockConflict(error) && Date.now() < deadline) {
          try {
            // Recheck the owner in a new transaction after rollback.
            await withWorkspace(input.capability, scope, (transaction) =>
              rotateLockedRetentionJob({ ...scope, transaction, deadline }),
            );
          } catch {
            // Even if rotation fails, the original job is still due.
          }
        }
        outcomes.push({
          runId: `retention:${scope.workspaceId}`,
          status: "failed",
          error: sanitizedCode(error),
        });
      }
    }
  }
  if (
    !input.jobIds &&
    !input.signal?.aborted &&
    Date.now() < deadline &&
    input.authority.listPlanningReceiptRepairs
  ) {
    let repairs: Awaited<
      ReturnType<typeof input.authority.listPlanningReceiptRepairs>
    > = [];
    try {
      repairs = await input.authority.listPlanningReceiptRepairs(
        input.capability,
        Math.min(5, limit),
        deadline,
      );
    } catch (error) {
      // Preserve completed outcomes even if discovery runs out of time.
      outcomes.push({
        runId: "handoff:discovery",
        status: "failed",
        error: sanitizedCode(error),
      });
    }
    for (const repair of repairs) {
      if (input.signal?.aborted || Date.now() >= deadline) break;
      const runId = `handoff:${repair.decisionId}`;
      try {
        const status = await withWorkspace(
          input.capability,
          repair,
          (transaction, context) =>
            reconcilePlanningReceipt(transaction, context, repair.decisionId),
        );
        outcomes.push({ runId, status });
      } catch (error) {
        outcomes.push({ runId, status: "failed", error: sanitizedCode(error) });
      }
    }
  }
  return {
    claimed: outcomes.filter((outcome) => outcome.status !== "not_claimable")
      .length,
    outcomes,
  };
}

export function unavailablePerformanceJobAuthority(): PerformanceJobCapabilityPort {
  return {
    async authorize() {
      throw new Error("performance_service_capability_unavailable");
    },
    async authorizeCli() {
      throw new Error("performance_service_capability_unavailable");
    },
    async listConsentJobs() {
      throw new Error("performance_service_capability_unavailable");
    },
    async runConsentJob() {
      throw new Error("performance_service_capability_unavailable");
    },
    async listRunnableIds() {
      throw new Error("performance_service_capability_unavailable");
    },
    async listAttributionJobs() {
      throw new Error("performance_service_capability_unavailable");
    },
    async listRetentionScopes() {
      throw new Error("performance_service_capability_unavailable");
    },
    async lookupScope() {
      throw new Error("performance_service_capability_unavailable");
    },
    async withWorkspace() {
      throw new Error("performance_service_capability_unavailable");
    },
  };
}
export function unavailablePerformanceConnections(): PerformanceConnectionLookupPort {
  return {
    async resolve() {
      return null;
    },
  };
}
