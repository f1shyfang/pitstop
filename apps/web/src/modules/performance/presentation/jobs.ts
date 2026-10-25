import "server-only";
import { z } from "zod";
import { identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import {
  assertServiceCapability,
  requireServiceCapability,
  type ServiceCapability,
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import {
  listRetentionWorkspaceScopes,
  listRunnableAttributionJobs,
  listRunnableSyncIds,
  lookupSyncScope,
} from "../infrastructure/repository";
import type {
  PerformanceConnectionLookupPort,
  PerformanceJobCapabilityPort,
} from "../infrastructure/worker";
import {
  runPerformanceJobsWithCapability,
  unavailablePerformanceConnections,
} from "../infrastructure/worker";

export const performanceJobAuthority: PerformanceJobCapabilityPort = {
  authorize(request) {
    return requireServiceCapability(request, "performance.jobs.run");
  },
  authorizeCli() {
    return serviceCapabilityForCli("performance.jobs.run");
  },
  async listRunnableIds(capability, limit) {
    assertServiceCapability(
      capability as ServiceCapability,
      "performance.jobs.run",
    );
    const rows = await listRunnableSyncIds(limit);
    return rows.map((row) => String(row.id));
  },
  async lookupScope(capability, runId) {
    assertServiceCapability(
      capability as ServiceCapability,
      "performance.jobs.run",
    );
    return lookupSyncScope(runId);
  },
  async listAttributionJobs(capability, limit) {
    assertServiceCapability(
      capability as ServiceCapability,
      "performance.jobs.run",
    );
    const rows = await listRunnableAttributionJobs(limit);
    return rows.map((row) => ({
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      initiatorUserId: String(row.initiator_user_id),
    }));
  },
  async listRetentionScopes(capability, limit) {
    assertServiceCapability(
      capability as ServiceCapability,
      "performance.jobs.run",
    );
    const rows = await listRetentionWorkspaceScopes(limit);
    return rows.map((row) => ({
      workspaceId: String(row.workspace_id),
      initiatorUserId: String(row.initiator_user_id),
    }));
  },
  withWorkspace<T>(
    capability: unknown,
    input: { workspaceId: string; initiatorUserId: string },
    run: (
      transaction: import("@/lib/db").AppTx,
      context: import("@/lib/jobs/service").ServiceWorkspaceContext,
    ) => Promise<T>,
  ) {
    return withServiceWorkspaceMutation(
      capability as ServiceCapability,
      input,
      "owner",
      (transaction, context) => run(transaction, context),
    );
  },
};

export const performanceJobRequestSchema = z
  .object({
    jobIds: z.array(z.string().uuid()).min(1).max(20).optional(),
    limit: z.number().int().min(1).max(20).optional(),
  })
  .strict();

export function createPerformanceJobRoute(input: {
  authority: PerformanceJobCapabilityPort;
  connections: PerformanceConnectionLookupPort;
}) {
  return identityRoute(async (request) => {
    const capability = await input.authority.authorize(request);
    const body = await readJson(request, performanceJobRequestSchema);
    return runPerformanceJobsWithCapability({
      ...input,
      capability,
      jobIds: body.jobIds,
      limit: body.limit,
    });
  });
}

export const performanceJobsHandler = createPerformanceJobRoute({
  authority: performanceJobAuthority,
  connections: unavailablePerformanceConnections(),
});

/** CLI entry point uses Identity's purpose-scoped service capability directly. */
export async function runPerformanceJobsCli(input: {
  connections: PerformanceConnectionLookupPort;
  jobIds?: readonly string[];
  limit?: number;
}) {
  const capability = serviceCapabilityForCli("performance.jobs.run");
  return runPerformanceJobsWithCapability({
    ...input,
    authority: performanceJobAuthority,
    capability,
  });
}
