import type { AppTx } from "@/lib/db";
import type { ProviderConnection } from "./provider-adapter";
import { concreteProviderAdapters } from "./provider-adapter";
import { claimSyncRun, finishSync, persistProviderPage } from "./repository";

export interface PerformanceConnectionLookupPort {
  /** Publishing/Advertising owns connection and credential storage. Resolve inside the service tenant fence. */
  resolve(input: {
    transaction: AppTx;
    workspaceId: string;
    sourceId: string;
    initiatorUserId: string;
  }): Promise<ProviderConnection | null>;
}
export interface PerformanceJobCapabilityPort {
  authorize(request: Request): unknown;
  authorizeCli(): unknown;
  listRunnableIds(capability: unknown, limit: number): Promise<string[]>;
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
    run: (transaction: AppTx) => Promise<T>,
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
  for (const runId of ids) {
    const scope = await input.authority.lookupScope(input.capability, runId);
    if (!scope) {
      outcomes.push({ runId, status: "not_claimable" });
      continue;
    }
    const run = await input.authority.withWorkspace(
      input.capability,
      scope,
      (transaction) => claimSyncRun(runId, transaction, 60),
    );
    if (!run) {
      outcomes.push({ runId, status: "not_claimable" });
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
        (transaction) =>
          input.connections.resolve({
            transaction,
            workspaceId: job.workspaceId,
            sourceId: String(run.source_id),
            initiatorUserId: job.initiatorUserId,
          }),
      );
      if (!connection) throw new Error("provider_connection_unavailable");
      const adapter = adapterByPlatform.get(connection.provider);
      if (!adapter) throw new Error("provider_adapter_unavailable");
      let cursor = run.cursor as Record<string, unknown> | null;
      let pages = 0;
      let status = "running";
      const deadline = Date.now() + 50_000;
      while (pages < 10 && Date.now() < deadline) {
        const page = await adapter.fetchPage({
          connection,
          from: new Date(run.range_start),
          to: new Date(run.range_end),
          generation: Number(run.fetch_generation),
          cursor: typeof cursor?.value === "string" ? cursor.value : null,
          signal: AbortSignal.timeout(
            Math.min(20_000, Math.max(1, deadline - Date.now())),
          ),
        });
        const saved = await input.authority.withWorkspace(
          input.capability,
          job,
          (transaction) =>
            persistProviderPage({
              workspaceId: job.workspaceId,
              runId: String(run.id),
              sourceId: String(run.source_id),
              fence: Number(run.lease_fence),
              page,
              transaction,
            }),
        );
        pages++;
        status = saved.status;
        if (!saved.nextCursor) break;
        cursor = { value: saved.nextCursor };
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
      try {
        await input.authority.withWorkspace(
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
      } catch {
        /* Expired, revoked, or superseded runs cannot be overwritten. */
      }
      outcomes.push({ runId: String(run.id), status: "failed", error: code });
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
