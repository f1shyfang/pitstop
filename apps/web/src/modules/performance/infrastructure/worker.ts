import type { ProviderConnection } from "./provider-adapter";
import { concreteProviderAdapters } from "./provider-adapter";
import { claimSyncBatch, finishSync, persistProviderPage } from "./repository";

export interface PerformanceConnectionLookupPort {
  /** Publishing owns connection and credential storage; this returns a short-lived capability. */
  resolve(
    workspaceId: string,
    sourceId: string,
  ): Promise<ProviderConnection | null>;
}
export interface PerformanceJobCapabilityPort {
  authorize(request: Request): unknown;
  authorizeCli(): unknown;
  withWorkspace<T>(
    capability: unknown,
    input: { workspaceId: string; initiatorUserId: string },
    run: (transaction: unknown) => Promise<T>,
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

/** Route and CLI entry points must obtain this opaque capability from Identity. */
export async function runPerformanceJobsWithCapability(input: {
  capability: unknown;
  authority: PerformanceJobCapabilityPort;
  connections: PerformanceConnectionLookupPort;
  workspaceId: string;
  initiatorUserId: string;
}) {
  const runs = await input.authority.withWorkspace(
    input.capability,
    {
      workspaceId: input.workspaceId,
      initiatorUserId: input.initiatorUserId,
    },
    (transaction) => claimSyncBatch(10, 60, transaction, input.workspaceId),
  );
  const outcomes = [];
  for (const run of runs) {
    const job = {
      workspaceId: String(run.workspace_id),
      initiatorUserId: String(run.initiator_user_id),
    };
    try {
      const connection = await input.connections.resolve(
        job.workspaceId,
        String(run.source_id),
      );
      if (!connection) throw new Error("provider_connection_unavailable");
      const adapter = adapterByPlatform.get(connection.provider);
      if (!adapter) throw new Error("provider_adapter_unavailable");
      let cursor = run.cursor as Record<string, unknown> | null;
      let pages = 0,
        status = "running";
      while (pages < 20) {
        const page = await adapter.fetchPage({
          connection,
          from: new Date(run.range_start),
          to: new Date(run.range_end),
          generation: Number(run.fetch_generation),
          cursor: typeof cursor?.value === "string" ? cursor.value : null,
          signal: AbortSignal.timeout(25_000),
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
              sanitizedError: "page_limit_reached",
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
        /* An expired lease or revoked initiator cannot overwrite another worker. */
      }
      outcomes.push({ runId: String(run.id), status: "failed", error: code });
    }
  }
  return { claimed: runs.length, outcomes };
}

export function unavailablePerformanceJobAuthority(): PerformanceJobCapabilityPort {
  return {
    async authorize() {
      throw new Error("performance_service_capability_unavailable");
    },
    async authorizeCli() {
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
