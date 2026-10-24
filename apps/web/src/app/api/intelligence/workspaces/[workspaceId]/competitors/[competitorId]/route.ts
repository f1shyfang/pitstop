import { getIntelligenceRuntime } from "@/modules/intelligence/infrastructure/runtime";
import { createIntelligenceHandlers } from "@/modules/intelligence/presentation/handlers";

export const runtime = "nodejs";
export const PATCH = async (
  request: Request,
  context: RouteContext<"/api/intelligence/workspaces/[workspaceId]/competitors/[competitorId]">,
) => {
  const params = await context.params;
  return createIntelligenceHandlers(getIntelligenceRuntime()).updateCompetitor(
    request,
    params.workspaceId,
    params.competitorId,
  );
};
export const DELETE = async (
  request: Request,
  context: RouteContext<"/api/intelligence/workspaces/[workspaceId]/competitors/[competitorId]">,
) => {
  const params = await context.params;
  return createIntelligenceHandlers(getIntelligenceRuntime()).archiveCompetitor(
    request,
    params.workspaceId,
    params.competitorId,
  );
};
