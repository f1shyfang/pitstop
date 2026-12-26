import "server-only";
import { z } from "zod";
import { identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { getDb } from "@/lib/db";
import {
  assertServiceCapability,
  requireServiceCapability,
  requireServiceWorkspaceInTransaction,
  type ServiceCapability,
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import { remainingConsentJobBudget } from "../infrastructure/consent-job-budget";
import {
  listRunnableConsentJobs,
  runPersistedConsentJob,
} from "../infrastructure/consent-jobs";
import { createDefaultMetricsRuntime } from "../infrastructure/metrics-runtime";
import { listPlanningReceiptRepairs } from "../infrastructure/planning-receipt-recovery";
import {
  assertConfiguredMetricsDispatch,
  listRetentionWorkspaceScopes,
  listRunnableAttributionJobs,
  listRunnableSyncIds,
  lookupSyncScope,
} from "../infrastructure/repository";
import type {
  PerformanceConnectionLookupPort,
  PerformanceJobCapabilityPort,
} from "../infrastructure/worker";
import { runPerformanceJobsWithCapability } from "../infrastructure/worker";
import { performanceWorkerTransaction } from "../infrastructure/worker-transaction-budget";

export const performanceJobAuthority: PerformanceJobCapabilityPort = {
  authorize(request) {
    return requireServiceCapability(request, "performance.jobs.run");
  },
  authorizeCli() {
    return serviceCapabilityForCli("performance.jobs.run");
  },
  listConsentJobs(capability, limit, deadline) {
    return listRunnableConsentJobs(
      capability as ServiceCapability,
      limit,
      deadline,
    );
  },
  runConsentJob(capability, job, deadline) {
    return runPersistedConsentJob(
      capability as ServiceCapability,
      job,
      deadline,
    );
  },
  async listRunnableIds(capability, limit, deadline) {
    assertServiceCapability(
      capability as ServiceCapability,
      "performance.jobs.run",
    );
    const rows = await listRunnableSyncIds(limit, deadline);
    return rows.map((row) => String(row.id));
  },
  async lookupScope(capability, runId, deadline) {
    assertServiceCapability(
      capability as ServiceCapability,
      "performance.jobs.run",
    );
    return lookupSyncScope(runId, deadline);
  },
  async listAttributionJobs(capability, limit, deadline) {
    assertServiceCapability(
      capability as ServiceCapability,
      "performance.jobs.run",
    );
    const rows = await listRunnableAttributionJobs(limit, deadline);
    return rows.map((row) => ({
      id: String(row.id),
      workspaceId: String(row.workspace_id),
      initiatorUserId: String(row.initiator_user_id),
    }));
  },
  listPlanningReceiptRepairs(capability, limit, deadline) {
    return listPlanningReceiptRepairs(
      capability as ServiceCapability,
      limit,
      deadline,
    );
  },
  async listRetentionScopes(capability, limit, deadline) {
    assertServiceCapability(
      capability as ServiceCapability,
      "performance.jobs.run",
    );
    const rows = await listRetentionWorkspaceScopes(limit, deadline);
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
    deadline?: number,
  ) {
    if (deadline !== undefined)
      return getDb().transaction(async (original) => {
        const transaction = performanceWorkerTransaction(original, deadline);
        const context = await requireServiceWorkspaceInTransaction(
          transaction,
          capability as ServiceCapability,
          input,
          "owner",
        );
        remainingConsentJobBudget(deadline);
        const result = await run(transaction, context);
        remainingConsentJobBudget(deadline);
        return result;
      });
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
      signal: request.signal,
    });
  });
}

export function defaultPerformanceConnections(): PerformanceConnectionLookupPort {
  return {
    async resolve({ transaction, context, pin, deadline }) {
      if (context.kind !== "service" || !pin || deadline === undefined)
        return null;
      const connection =
        await createDefaultMetricsRuntime().connections.resolve({
          transaction,
          context: context.workspace,
          pin,
        });
      if (!connection) return null;
      const dispatchExpiresAt = await assertConfiguredMetricsDispatch({
        transaction,
        workspaceId: context.workspace.workspaceId,
        sourceId: pin.sourceId,
        runId: context.persistedJob.jobId,
        fence: context.persistedJob.fence,
        configurationRevision: pin.configurationRevision,
        upstreamBindingRevision: pin.upstreamBindingRevision,
        deadline,
      });
      return { ...connection, dispatchExpiresAt };
    },
    verifyBinding({ transaction, context, pin }) {
      if (context.kind !== "service" || !pin) return Promise.resolve(false);
      return createDefaultMetricsRuntime().connections.verifyBinding({
        transaction,
        context: context.workspace,
        pin,
      });
    },
  };
}
export const performanceJobsHandler = createPerformanceJobRoute({
  authority: performanceJobAuthority,
  connections: defaultPerformanceConnections(),
});

/** CLI entry point uses Identity's purpose-scoped service capability directly. */
export async function runPerformanceJobsCli(
  input: {
    connections?: PerformanceConnectionLookupPort;
    jobIds?: readonly string[];
    limit?: number;
  } = {},
) {
  const capability = serviceCapabilityForCli("performance.jobs.run");
  return runPerformanceJobsWithCapability({
    ...input,
    connections: input.connections ?? defaultPerformanceConnections(),
    authority: performanceJobAuthority,
    capability,
  });
}
