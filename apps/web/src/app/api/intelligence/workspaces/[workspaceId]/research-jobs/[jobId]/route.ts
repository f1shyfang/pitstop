import { getIntelligenceRuntime } from "@/modules/intelligence/infrastructure/runtime";
import { createIntelligenceHandlers } from "@/modules/intelligence/presentation/handlers";

export const runtime = "nodejs";
export const GET = async (
  request: Request,
  context: RouteContext<"/api/intelligence/workspaces/[workspaceId]/research-jobs/[jobId]">,
) => {
  const p = await context.params;
  return createIntelligenceHandlers(getIntelligenceRuntime()).research(
    request,
    p.workspaceId,
    p.jobId,
  );
};
export const POST = async (
  request: Request,
  context: RouteContext<"/api/intelligence/workspaces/[workspaceId]/research-jobs/[jobId]">,
) => {
  const p = await context.params;
  return createIntelligenceHandlers(getIntelligenceRuntime()).research(
    request,
    p.workspaceId,
    p.jobId,
  );
};
