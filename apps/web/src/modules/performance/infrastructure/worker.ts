import type { AppTx } from "@/lib/db";
import type { ServiceWorkspaceContext } from "@/lib/jobs/service";
import type { PublishingOwnerContext } from "@/modules/publishing/application/ports";
import { performanceBillingEntitlement } from "./billing-entitlement";
import type { ProviderConnection } from "./provider-adapter";
import { concreteProviderAdapters } from "./provider-adapter";
import {
  claimAttributionJob,
  claimSyncRun,
  completeAttributionJob,
  failAttributionJob,
  finishSync,
  persistProviderPage,
  runRetentionSweep,
} from "./repository";

export interface PerformanceConnectionLookupPort {
  /** Publishing/Advertising owns connection and credential storage. Resolve inside the service tenant fence. */
  resolve(input: {
    transaction: AppTx;
    context: PublishingOwnerContext;
    sourceId: string;
  }): Promise<ProviderConnection | null>;
}
export interface PerformanceJobCapabilityPort {
  authorize(request: Request): unknown;
  authorizeCli(): unknown;
  listRunnableIds(capability: unknown, limit: number): Promise<string[]>;
  listAttributionJobs(
    capability: unknown,
    limit: number,
  ): Promise<{ id: string; workspaceId: string; initiatorUserId: string }[]>;
  listRetentionScopes(
    capability: unknown,
    limit: number,
  ): Promise<{ workspaceId: string; initiatorUserId: string }[]>;
  lookupScope(
    capability: unknown,
    runId: string,
  ): Promise<{
    workspaceId: string;
    initiatorUserId: string;
  } | null>;
  withWorkspace<T>(
    capability: unknown,
    input: { workspaceId: string; initiatorUserId: string },
    run: (transaction: AppTx, context: ServiceWorkspaceContext) => Promise<T>,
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
}) {
  const limit = input.limit ?? Math.min(input.jobIds?.length ?? 10, 20);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20)
    throw new Error("limit must be 1..20");
  const ids = input.jobIds?.length
    ? [...new Set(input.jobIds)].slice(0, limit)
    : await input.authority.listRunnableIds(input.capability, limit);
  const outcomes: {
    runId: string;
    status: string;
    pages?: number;
    error?: string;
  }[] = [];
  const deadline = Date.now() + 50_000;
  for (const runId of ids) {
    if (Date.now() >= deadline) break;
    let run: Awaited<ReturnType<typeof claimSyncRun>>;
    try {
      const scope = await input.authority.lookupScope(input.capability, runId);
      if (!scope) {
        outcomes.push({ runId, status: "not_claimable" });
        continue;
      }
      run = await input.authority.withWorkspace(
        input.capability,
        scope,
        (transaction) => claimSyncRun(runId, transaction, 60),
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
      const connection = await input.authority.withWorkspace(
        input.capability,
        job,
        async (transaction, serviceContext) => {
          const entitlement = await performanceBillingEntitlement({
            transaction,
            workspaceId: job.workspaceId,
            userId: job.initiatorUserId,
            serviceContext,
          });
          if (entitlement.decision !== "allowed")
            throw new Error("analytics_entitlement_required");
          return input.connections.resolve({
            transaction,
            context: {
              kind: "service",
              capability: serviceContext.service,
              workspace: serviceContext,
              persistedJob: {
                jobId: String(run.id),
                fence: Number(run.lease_fence),
              },
            },
            sourceId: String(run.source_id),
          });
        },
      );
      if (!connection) throw new Error("provider_connection_unavailable");
      const adapter = adapterByPlatform.get(connection.provider);
      if (!adapter) throw new Error("provider_adapter_unavailable");
      let cursor = providerCursorValue(run.cursor);
      let pages = 0;
      let status = "running";
      while (pages < 10 && Date.now() < deadline) {
        const page = await adapter.fetchPage({
          connection,
          from: new Date(run.range_start),
          to: new Date(run.range_end),
          generation: Number(run.fetch_generation),
          cursor,
          signal: AbortSignal.timeout(
            Math.min(20_000, Math.max(1, deadline - Date.now())),
          ),
        });
        const saved = await input.authority.withWorkspace(
          input.capability,
          job,
          async (transaction, serviceContext) => {
            const entitlement = await performanceBillingEntitlement({
              transaction,
              workspaceId: job.workspaceId,
              userId: job.initiatorUserId,
              serviceContext,
            });
            if (entitlement.decision !== "allowed")
              throw new Error("analytics_entitlement_required");
            return persistProviderPage({
              workspaceId: job.workspaceId,
              runId: String(run.id),
              sourceId: String(run.source_id),
              fence: Number(run.lease_fence),
              page,
              transaction,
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
        await input.authority.withWorkspace(
          input.capability,
          job,
          (transaction) =>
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
      let persistedStatus = "failed";
      try {
        const finished = await input.authority.withWorkspace(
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
            }),
        );
        persistedStatus = String(finished.status);
      } catch {
        /* Expired, revoked, or superseded runs cannot be overwritten. */
      }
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
    );
    for (const job of attributionJobs) {
      if (Date.now() >= deadline) break;
      let claimed: Record<string, unknown> | null = null;
      try {
        const scope = {
          workspaceId: job.workspaceId,
          initiatorUserId: job.initiatorUserId,
        };
        claimed = await input.authority.withWorkspace(
          input.capability,
          scope,
          (transaction) => claimAttributionJob(job.id, transaction, 60),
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
        const result = await input.authority.withWorkspace(
          input.capability,
          scope,
          (transaction) =>
            completeAttributionJob({
              workspaceId: job.workspaceId,
              id: job.id,
              fence: Number(claimedJob.fence),
              transaction,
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
            await input.authority.withWorkspace(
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
                }),
            );
          } catch {
            /* A stale or revoked worker cannot change retry state. */
          }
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
    );
    for (const scope of scopes) {
      if (Date.now() >= deadline) break;
      try {
        const sweep = await input.authority.withWorkspace(
          input.capability,
          scope,
          (transaction) =>
            runRetentionSweep({
              ...scope,
              transaction,
            }),
        );
        outcomes.push({
          runId: `retention:${scope.workspaceId}`,
          status: String(sweep.state),
        });
      } catch (error) {
        outcomes.push({
          runId: `retention:${scope.workspaceId}`,
          status: "failed",
          error: sanitizedCode(error),
        });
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
