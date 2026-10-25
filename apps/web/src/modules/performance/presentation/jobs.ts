import "server-only";
import { z } from "zod";
import { identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import {
  requireServiceCapability,
  type ServiceCapability,
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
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
  withWorkspace<T>(
    capability: unknown,
    input: { workspaceId: string; initiatorUserId: string },
    run: (transaction: unknown) => Promise<T>,
  ) {
    return withServiceWorkspaceMutation(
      capability as ServiceCapability,
      input,
      "member",
      (transaction) => run(transaction),
    );
  },
};

const jobRequestSchema = z
  .object({
    workspaceId: z.string().uuid(),
    initiatorUserId: z.string().uuid(),
  })
  .strict();

export function createPerformanceJobRoute(input: {
  authority: PerformanceJobCapabilityPort;
  connections: PerformanceConnectionLookupPort;
}) {
  return identityRoute(async (request) => {
    const capability = await input.authority.authorize(request);
    const body = await readJson(request, jobRequestSchema);
    return runPerformanceJobsWithCapability({
      ...input,
      capability,
      workspaceId: body.workspaceId,
      initiatorUserId: body.initiatorUserId,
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
  workspaceId: string;
  initiatorUserId: string;
}) {
  const capability = serviceCapabilityForCli("performance.jobs.run");
  return runPerformanceJobsWithCapability({
    ...input,
    authority: performanceJobAuthority,
    capability,
  });
}
